import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { subscriptionAccess, type Pause } from './codex-vision.ts';
import { createFolderWork } from './folder-work.ts';
import type { FetchLike } from './gateway.ts';
import { isValidDateKey, type NoteStore } from './notes.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings, saveWorkJournal } from './settings.ts';
import { createWorkCaptions } from './work-captions.ts';
import { listWorkGit } from './work-git.ts';
import type { readWorkLark } from './work-lark.ts';
import { createWorkLarkSync } from './work-lark-sync.ts';
import { createWorkPaper, type WorkTopic } from './work-paper.ts';
import { cleanWorkText, localFingerprint } from './work-privacy.ts';
import { createWorkSources, type WorkEvent } from './work-sources.ts';
import { selectFragment, summarizeWork, type Material, type WorkIssue } from './work-summary.ts';

const MINUTE = 60_000, HOUR = 60 * MINUTE, RETRY = 15 * MINUTE;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type State = Pause | 'running' | 'idle' | 'missing';
type Job = {
  date: string; scope: string; lark: boolean; hashes: string[]; receipts: string[]; input: Material;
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
  lark?: typeof readWorkLark; request?: FetchLike; folderSync?: () => boolean;
}) {
  const { notes, user, root, today, timezone, now = Date.now, git = listWorkGit, request = fetch } = opts;
  const db = notes.db;
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const paper = createWorkPaper(db, notes, user);
  const captions = createWorkCaptions(db, notes, user);
  db.exec('CREATE TABLE IF NOT EXISTS work_seen (user_id TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(user_id,digest))');
  const mark = db.prepare('INSERT OR IGNORE INTO work_seen VALUES (?,?)');
  const seen = new Set(db.prepare('SELECT digest FROM work_seen WHERE user_id=?').all(user).map(r => String(r.digest)));
  // 停用后仍沿用已关联的本机原件，避免重复整理已接续的工作。不再扫描额外项目身份。
  let folder = opts.folderSync && db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_folder_projects'").get()
    ? createFolderWork(notes, user) : undefined;
  let syncing = false;
  let scan: ReturnType<typeof createWorkSources> | undefined;
  let pendingCaptions: WorkEvent[] | undefined;
  let lark: ReturnType<typeof createWorkLarkSync> | undefined;
  const queue: Job[] = [];
  let running: Promise<void> | undefined;
  let stopped = false, generation = 0, next = 0, rescan = 0, lastDay = '', empty = false;
  let closing = 0, closingLark = 0;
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
    scan = lark = pendingCaptions = undefined;
    rescan = next = 0;
    lastDay = '';
    state = 'off';
    issue = undefined;
  }
  // 关闭请求可能正在等前一次设置落盘。等待期间也不能按旧授权继续扫描或发送。
  const paused = (withLark?: boolean) => closing > 0 || (withLark && closingLark > 0);
  async function setEnabled(enabled: boolean, withLark: boolean) {
    if (!enabled) closing++;
    if (!withLark) closingLark++;
    try {
      if (await saveWorkJournal(root, enabled, withLark)) clear();
    } finally {
      if (!enabled) closing--;
      if (!withLark) closingLark--;
    }
  }

  function enqueue(events: WorkEvent[], day: string, feishu: boolean, projects?: Map<string, string>) {
    const queued = new Set(queue.flatMap(job => [...job.hashes, ...job.receipts]));
    const batches = new Map<string, Job>();
    const links = new Map<string, { scope: string; project?: string }>();
    const old = new Map<string, { scope: string; date: string; digests: string[] }>();
    for (const e of events.sort((a, b) => a.time - b.time)) {
      if ((e.source === 'lark') !== feishu || !Number.isSafeInteger(e.time) || e.time <= 0 || e.time > now()) continue;
      const date = calendar.format(e.time);
      if (date > day || !isValidDateKey(date)) continue;
      const item = selectFragment(e);
      if (!item) continue;
      const name = feishu ? 'Feishu' : cleanWorkText(e.project, 60) || item.from;
      const local = digest([feishu, e.scope || name]);
      if (!links.has(local)) {
        const project = syncing && e.scope ? feishu ? digest(['feishu-v1', e.scope]) : projects?.get(e.scope) : undefined;
        links.set(local, folder?.link(local, project) ?? { scope: local });
      }
      const { scope, project } = links.get(local)!;
      const hash = digest([local, e.time, item]);
      const receipt = project && digest(['work-seen-v1', project, date, e.time, item]);
      const key = date + scope;
      if (seen.has(hash)) {
        if (syncing && receipt && local === scope) {
          if (!old.has(key)) old.set(key, { scope, date, digests: [] });
          old.get(key)!.digests.push(receipt);
        }
        continue;
      }
      if (queued.has(hash) || receipt && (queued.has(receipt) || folder!.knows(scope, date, receipt))) continue;
      queued.add(hash);
      if (!batches.has(key)) batches.set(key, { date, scope, hashes: [], receipts: [], lark: feishu, input: { name, items: [] } });
      const job = batches.get(key)!;
      job.hashes.push(hash);
      if (receipt) { queued.add(receipt); job.receipts.push(receipt); }
      job.input.items.push(item);
    }
    if (old.size) notes.tx(() => {
      for (const group of old.values()) folder!.backfill(group.scope, group.date, group.digests);
    });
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
    const written = new Set<string>();
    for (const topic of job.ready!) paper.apply(job.date, job.scope, topic, id => written.add(id));
    notes.tx(() => {
      for (const key of job.hashes) mark.run(user, key);
      if (syncing && written.size === 1) folder!.remember([...written][0], job.receipts);
    });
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

  async function run(day: string, active: () => boolean, withLark: boolean, prepare: boolean, continuing: () => boolean) {
    if (now() >= rescan || day !== lastDay) {
      scan ??= opts.scan ?? createWorkSources();
      const { events, roots } = await scan(continuing);
      if (!active()) return;
      const projects = syncing ? new Map<string, string>() : undefined;
      const commits = await git(roots, projects, continuing);
      if (!active()) return;
      if (projects) {
        // 无目录会话的 scope 是来源和会话号的摘要。普通目录即使同名也不能据此相认。
        const local = new Set(roots.map(root => localFingerprint(resolve(root))));
        for (const e of events) if (e.scope && !local.has(e.scope) && !projects.has(e.scope))
          projects.set(e.scope, digest(['thread-v1', e.scope]));
        notes.tx(() => {
          for (const [scope, project] of projects) folder!.link(digest([false, scope]), project);
        });
      }
      enqueue([...events, ...commits], day, false, projects);
      empty = !events.length && !commits.length;
      lastDay = day;
      rescan = now() + HOUR;
      pendingCaptions = events;
    }
    // 只在第一次交换前核实旧项目和回执。复用这次扫描，等交换完成才补注、读飞书或请求模型。
    if (prepare) { state = queue.length ? 'running' : 'idle'; return; }
    if (pendingCaptions) {
      await captions.fill(pendingCaptions, day, active);
      if (!active()) return;
      pendingCaptions = undefined;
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
    // 在队列等待时，另一台电脑可能刚刚交回了完整结果。再查一次才发起模型请求。
    function needed(job: Job) {
      if (job.ready || !job.receipts.length || !job.receipts.every(k => folder!.knows(job.scope, job.date, k))) return true;
      queue.splice(queue.indexOf(job), 1);
      return false;
    }
    const first = eligible.find(needed);
    if (!first) return progress();
    const batch = [first];
    if (!first.ready && !first.single) for (const job of eligible.slice(eligible.indexOf(first) + 1)) {
      if (batch.length === 4 || job.date !== first.date) break;
      if (!job.ready && !job.single && !batch.some(other => other.scope === job.scope) && needed(job)) batch.push(job);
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

  async function advance(prepare: boolean) {
    if (stopped) return;
    const s = loadSettings(root);
    if (paused(s.workLark)) return;
    if (!s.workJournal || subscriptionAccess(s) !== 'ready') {
      const desired = s.workJournal ? 'unavailable' : 'off';
      if (state !== desired) clear();
      state = desired;
      return;
    }
    if (!s.workLark && lark) clear();
    const enabled = !!opts.folderSync?.();
    if (syncing !== enabled) {
      clear();
      syncing = enabled;
      if (syncing) folder ??= createFolderWork(notes, user);
    }
    if (prepare && (!syncing || lastDay || !folder!.unbound())) return;
    const day = today();
    if (now() < next && !(day !== lastDay && (state === 'idle' || state === 'missing'))) return;
    const id = generation;
    const continuing = () => !stopped && !paused(s.workLark) && id === generation && syncing === !!opts.folderSync?.();
    const active = () => {
      if (!continuing()) return false;
      const cur = loadSettings(root);
      return !!cur.workJournal && cur.workLark === s.workLark && subscriptionAccess(cur) === 'ready' &&
        cur.gateway.apiKey === s.gateway.apiKey && cur.gateway.baseUrl === s.gateway.baseUrl;
    };
    state = 'running';
    issue = undefined;
    try { await run(day, active, !!s.workLark, prepare, continuing); }
    catch {
      if (id === generation) { state = 'retry'; issue = 'local'; next = now() + RETRY; }
    } finally {
      if (id === generation && !active()) clear();
    }
  }

  function start(prepare: boolean) {
    return running ??= advance(prepare).finally(() => { running = undefined; });
  }
  async function prepareFolder() {
    // 开关可能在原有扫描中途打开。旧循环退出并清空未绑定队列后，再按新的授权预扫。
    if (running) await running;
    if (!stopped && opts.folderSync?.()) await start(true);
  }
  return { read, setEnabled, clearReports, tick: () => start(false), prepareFolder,
    stop: () => { stopped = true; clear(); } };
}
