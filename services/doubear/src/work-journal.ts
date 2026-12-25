import { createHash } from 'node:crypto';
import { subscriptionAccess, type Pause } from './codex-vision.ts';
import type { FetchLike } from './gateway.ts';
import { isValidDateKey, type NoteStore } from './notes.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings, saveWorkJournal } from './settings.ts';
import { createWorkCaptions } from './work-captions.ts';
import { listWorkGit } from './work-git.ts';
import type { readWorkLark } from './work-lark.ts';
import { createWorkLarkSync } from './work-lark-sync.ts';
import { createWorkPaper, type WorkTopic } from './work-paper.ts';
import { cleanWorkText } from './work-privacy.ts';
import { createWorkSources, type WorkEvent } from './work-sources.ts';
import { selectFragment, summarizeWork, type Material, type WorkIssue } from './work-summary.ts';

const MINUTE = 60_000, HOUR = 60 * MINUTE, RETRY = 15 * MINUTE;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type State = Pause | 'running' | 'idle' | 'missing';
type Job = {
  date: string; scope: string; lark: boolean; hashes: string[]; input: Material;
  retry?: { at: number; issue: WorkIssue }; single?: boolean; ready?: WorkTopic[];
};

// 同一项目在一天内的大量追问只取节选。优先保留纠正、决策和进度，再从其余材料均匀取样。
function excerpts(items: Material['items']) {
  if (items.length <= 12) return items;
  const keep = new Set([0, items.length - 2, items.length - 1]);
  for (let i = items.length - 3; i > 0 && keep.size < 9; i--) {
    const item = items[i];
    if (/改成|改为|不对|不要|决定|确认|暂缓|原因|已完成|通过|正在|已修|instead|approved|finished|started|changed|decided|passed/i
      .test([item.ask, item.answer, item.subject].join(' '))) keep.add(i);
  }
  const rest = items.map((_, i) => i).filter(i => !keep.has(i));
  const n = 12 - keep.size;
  for (let i = 0; i < n; i++) keep.add(rest[Math.floor((i + .5) * rest.length / n)]);
  return [...keep].sort((a, b) => a - b).map(i => items[i]);
}

export function createWorkJournal(opts: {
  notes: NoteStore; user: string; root: string; today: () => string; timezone: string;
  now?: () => number; scan?: ReturnType<typeof createWorkSources>; git?: typeof listWorkGit;
  lark?: typeof readWorkLark; request?: FetchLike;
}) {
  const { notes, user, root, today, timezone, now = Date.now, git = listWorkGit, request = fetch } = opts;
  const db = notes.db;
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const paper = createWorkPaper(db, notes, user);
  const captions = createWorkCaptions(db, notes, user);
  db.exec('CREATE TABLE IF NOT EXISTS work_seen (user_id TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(user_id,digest))');
  const mark = db.prepare('INSERT OR IGNORE INTO work_seen VALUES (?,?)');
  const seen = new Set(db.prepare('SELECT digest FROM work_seen WHERE user_id=?').all(user).map(r => String(r.digest)));
  let scan: ReturnType<typeof createWorkSources> | undefined;
  let lark: ReturnType<typeof createWorkLarkSync> | undefined;
  const queue: Job[] = [];
  let stopped = false, busy = false, generation = 0, next = 0, rescan = 0, lastDay = '', empty = false;
  let state: State = 'off', issue: WorkIssue | undefined;

  // 兼容旧库只做计数和按明确数量清理。从不新建旧表、不读报告内容、不碰日历整理。
  function legacy() {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_reports'").get();
    if (!exists) return { days: 0, weeks: 0 };
    const counts = db.prepare("SELECT COUNT(*) FILTER(WHERE kind='day') AS days,COUNT(*) FILTER(WHERE kind='week') AS weeks " +
      'FROM work_reports WHERE user_id=?').get(user)!;
    return { days: Number(counts.days), weeks: Number(counts.weeks) };
  }
  function clearReports(days: number, weeks: number) {
    return notes.tx(() => {
      const actual = legacy();
      if (actual.days !== days || actual.weeks !== weeks) return false;
      if (days || weeks) {
        const out = db.prepare("DELETE FROM work_reports WHERE user_id=? AND kind IN ('day','week')").run(user);
        if (out.changes !== days + weeks) throw Error('旧报告清理数量不符');
      }
      return true;
    });
  }
  function read() {
    const s = loadSettings(root);
    const enabled = !!s.workJournal;
    return { today: today(), legacy: legacy(), status: {
      enabled, lark: !!s.workLark, state: !enabled ? 'off' : state === 'off' ? 'idle' : state,
      pending: enabled ? queue.length + Number(!!lark?.pending()) : 0, ...paper.counts(), captions: captions.count(),
      ...(enabled && issue && { issue }), ...(s.workLark && lark?.issue() && { larkIssue: lark.issue() }),
    } };
  }
  function clear() {
    generation++;
    queue.length = 0;
    scan = lark = undefined;
    rescan = next = 0;
    lastDay = '';
    state = 'off';
    issue = undefined;
  }
  async function setEnabled(enabled: boolean, withLark: boolean) {
    const s = loadSettings(root);
    if (!!s.workJournal === enabled && !!s.workLark === withLark) return;
    await saveWorkJournal(root, enabled, withLark);
    clear();
  }

  function enqueue(events: WorkEvent[], day: string, feishu: boolean) {
    const queued = new Set(queue.flatMap(job => job.hashes));
    const batches = new Map<string, Job>();
    for (const e of events.sort((a, b) => a.time - b.time)) {
      if ((e.source === 'lark') !== feishu || !Number.isSafeInteger(e.time) || e.time <= 0 || e.time > now()) continue;
      const date = calendar.format(e.time);
      if (date > day || !isValidDateKey(date)) continue;
      const item = selectFragment(e);
      if (!item) continue;
      const name = feishu ? 'Feishu' : cleanWorkText(e.project, 60) || item.from;
      const scope = digest([feishu, e.scope || name]);
      const hash = digest([scope, e.time, item]);
      if (seen.has(hash) || queued.has(hash)) continue;
      queued.add(hash);
      const key = date + scope;
      if (!batches.has(key)) batches.set(key, { date, scope, hashes: [], lark: feishu, input: { name, items: [] } });
      const job = batches.get(key)!;
      job.hashes.push(hash);
      job.input.items.push(item);
    }
    for (const job of batches.values()) {
      job.input.items = excerpts(job.input.items);
      queue.push(job);
    }
    queue.sort((a, b) => a.date.localeCompare(b.date));
  }

  function material(job: Job): Material {
    // 复用任务名称时，只能提示本批脱敏材料里本来就有的词。绝不把手写贴或旧正文作为上下文发送。
    const texts = job.input.items.flatMap(e => [e.ask, e.answer, e.subject]);
    const context = paper.hints(job.date, job.scope).flatMap(h => [h.title, ...h.labels])
      .filter(word => word.length >= 2 && texts.some(t => t?.includes(word))).slice(0, 12);
    return { ...job.input, context };
  }
  function write(job: Job) {
    for (const topic of job.ready!) paper.apply(job.date, job.scope, topic);
    notes.tx(() => { for (const key of job.hashes) mark.run(user, key); });
    for (const key of job.hashes) seen.add(key);
    queue.splice(queue.indexOf(job), 1);
  }
  function defer(job: Job, why: WorkIssue) {
    job.retry = { at: now() + RETRY, issue: why };
    job.single = true;
  }
  function progress() {
    if (lark && !queue.some(job => job.lark)) lark.complete();
    const pending = queue.filter(j => j.retry && j.retry.at > now());
    const ready = queue.length > pending.length;
    issue = pending[0]?.retry?.issue;
    state = ready ? 'running' : issue ? 'retry' : empty && !seen.size ? 'missing' : 'idle';
    next = ready ? now() + MINUTE : Math.min(rescan, lark?.due() ?? Infinity, ...pending.map(j => j.retry!.at));
  }

  async function run(day: string, active: () => boolean, withLark: boolean) {
    if (now() >= rescan || day !== lastDay) {
      scan ??= opts.scan ?? createWorkSources();
      const { events, roots } = await scan();
      if (!active()) return;
      const commits = await git(roots);
      if (!active()) return;
      enqueue([...events, ...commits], day, false);
      empty = !events.length && !commits.length;
      lastDay = day;
      rescan = now() + HOUR;
      await captions.fill(events, day, active);
      if (!active()) return;
    }
    if (withLark) {
      lark ??= createWorkLarkSync(db, user, opts.lark);
      const incoming = await lark.collect(now(), active);
      if (!active()) return;
      enqueue(incoming, day, true);
    }
    // 新材料优先。旧任务按重试时间轮转，防止最早的一批反复失败，永远占住队首。
    const eligible = queue.filter(job => !job.retry || job.retry.at <= now())
      .sort((a, b) => (a.retry?.at ?? 0) - (b.retry?.at ?? 0));
    const first = eligible[0];
    if (!first) return progress();
    const batch = [first];
    if (!first.ready && !first.single) for (const job of eligible.slice(1)) {
      if (batch.length === 4 || job.date !== first.date) break;
      if (!job.ready && !job.single && !batch.some(other => other.scope === job.scope)) batch.push(job);
    }
    if (!first.ready) {
      const language = reviewLanguage(db, user);
      const result = await summarizeWork({ root, language, material: batch.map(material), active, request });
      if (!active()) return;
      if (reviewLanguage(db, user) !== language) return progress();
      if (typeof result === 'string') {
        state = result;
        next = now() + (result === 'limited' ? HOUR : RETRY);
        return;
      }
      if ('issue' in result) {
        for (const job of batch) defer(job, result.issue);
        // 订阅或频率受限时整个队列退避。单批失败只推迟自身，下一轮仍检查其他项目。
        if (['quota', 'auth', 'rate'].includes(result.issue)) {
          state = 'retry';
          issue = result.issue;
          next = now() + RETRY;
          return;
        }
        return progress();
      }
      batch.forEach((job, i) => { job.ready = result[i]; });
    }
    for (const job of batch) {
      try { write(job); }
      catch { defer(job, 'local'); }
    }
    progress();
  }

  async function tick() {
    if (busy || stopped) return;
    const s = loadSettings(root);
    if (!s.workJournal || subscriptionAccess(s) !== 'ready') {
      const desired = s.workJournal ? 'unavailable' : 'off';
      if (state !== desired) clear();
      state = desired;
      return;
    }
    if (!s.workLark && lark) clear();
    const day = today();
    if (now() < next && !(day !== lastDay && (state === 'idle' || state === 'missing'))) return;
    const id = generation;
    const active = () => {
      if (stopped || id !== generation) return false;
      const cur = loadSettings(root);
      return !!cur.workJournal && cur.workLark === s.workLark && subscriptionAccess(cur) === 'ready' &&
        cur.gateway.apiKey === s.gateway.apiKey && cur.gateway.baseUrl === s.gateway.baseUrl;
    };
    busy = true;
    state = 'running';
    issue = undefined;
    try { await run(day, active, !!s.workLark); }
    catch {
      if (id === generation) { state = 'retry'; issue = 'local'; next = now() + RETRY; }
    } finally {
      if (id === generation && !active()) clear();
      busy = false;
    }
  }

  return { read, setEnabled, clearReports, tick, stop: () => { stopped = true; clear(); } };
}
