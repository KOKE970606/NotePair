import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { subscriptionAccess, type Pause } from './codex-vision.ts';
import type { FetchLike } from './gateway.ts';
import { isValidDateKey } from './notes.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings, saveWorkReports } from './settings.ts';
import { listWorkGit } from './work-git.ts';
import { createWorkSources, type WorkEvent } from './work-sources.ts';
import { dayMaterial, weekMaterial, summarizeWork, type Period, type Summary, type Report, type WorkIssue } from './work-summary.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RETRY = 15 * MINUTE;
const DAY = 86400000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const offset = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const monday = (date: string) => offset(date, -((new Date(date).getUTCDay() + 6) % 7));
type State = Pause | 'running' | 'idle' | 'missing';
type Outcome = State | { issue: WorkIssue; next?: number };
type Job = {
  date: string; kind: Period; hash: string; input?: ReturnType<typeof dayMaterial>; parts: Summary[];
  retry?: { at: number; issue: WorkIssue }; size?: number;
};

export function createWorkReports(opts: {
  db: DatabaseSync; user: string; root: string; today: () => string; timezone: string;
  now?: () => number; scan?: ReturnType<typeof createWorkSources>; git?: typeof listWorkGit; request?: FetchLike;
}) {
  const { db, user, root, today, timezone, now = Date.now, git = listWorkGit, request = fetch } = opts;
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  // 原文、来源目录、聊天标识和待处理素材不入库。一个日期只有一份可见的最终结果。
  db.exec('CREATE TABLE IF NOT EXISTS work_reports (' +
    'user_id TEXT NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, input_hash TEXT NOT NULL, ' +
    'report_json TEXT NOT NULL, PRIMARY KEY(user_id, kind, date))');
  const write = db.prepare('INSERT INTO work_reports VALUES(?, ?, ?, ?, ?) ON CONFLICT(user_id,kind,date) ' +
    'DO UPDATE SET input_hash=excluded.input_hash, report_json=excluded.report_json');
  const stored = db.prepare('SELECT date,input_hash FROM work_reports WHERE user_id=? AND kind=? ORDER BY date DESC');
  const find = db.prepare('SELECT report_json FROM work_reports WHERE user_id=? AND kind=? AND date=?');
  const period = db.prepare("SELECT report_json FROM work_reports WHERE user_id=? AND kind='day' AND date BETWEEN ? AND ? ORDER BY date");
  let scan: ReturnType<typeof createWorkSources> | undefined;
  let queue: Job[] = [];
  let stopped = false, busy = false, generation = 0, next = 0, rescan = 0, lastDay = '';
  let state: State = 'off';
  let issue: WorkIssue | undefined;

  function read(kind: Period, date?: string) {
    const enabled = loadSettings(root).workReports === true;
    const days = stored.all(user, 'day'), weeks = stored.all(user, 'week');
    const dates = (kind === 'day' ? days : weeks).map(row => String(row.date));
    const target = date ? (kind === 'week' ? monday(date) : date) : dates[0];
    const row = target && find.get(user, kind, target);
    return { today: today(), status: {
      enabled, state: !enabled ? 'off' : state === 'off' ? 'idle' : state,
      pending: enabled ? queue.length : 0, days: days.length, weeks: weeks.length,
      ...(enabled && state === 'retry' && issue && { issue }),
    }, dates, report: row ? JSON.parse(String(row.report_json)) as Report : null };
  }

  function clear() {
    generation++;
    queue = []; scan = undefined; rescan = next = 0; lastDay = '';
    state = 'off'; issue = undefined;
  }

  async function setEnabled(enabled: boolean) {
    if ((loadSettings(root).workReports === true) === enabled) return;
    await saveWorkReports(root, enabled);
    clear();
  }

  // 最近的一周优先。该周有变动的日报全部写好，才合成一次周报。
  function jobs(events: WorkEvent[], through: string) {
    const oldDays = new Map(stored.all(user, 'day').map(r => [String(r.date), String(r.input_hash)]));
    const oldWeeks = new Map(stored.all(user, 'week').map(r => [String(r.date), String(r.input_hash)]));
    const byDay = new Map<string, WorkEvent[]>();
    const seen = new Set<string>();
    for (const e of events.sort((a, b) => a.time - b.time)) {
      if (!Number.isFinite(e.time) || e.time <= 0 || e.time > 8.64e15) continue;
      const date = calendar.format(e.time);
      if (date > through || !isValidDateKey(date)) continue;
      const id = digest([e.source, e.time, e.project, e.user, e.reply, e.subject]);
      if (seen.has(id)) continue;
      seen.add(id);
      if (!byDay.has(date)) byDay.set(date, []);
      byDay.get(date)!.push(e);
    }
    const changed = new Map<string, Job>();
    for (const [date, items] of byDay) {
      const input = dayMaterial(items);
      if (!input.material.length) continue;
      const hash = digest(input);
      if (oldDays.get(date) !== hash) {
        changed.set(date, { kind: 'day', date, hash, input, parts: [] });
        oldDays.set(date, hash);
      }
    }
    const weeks = new Map<string, string[]>();
    for (const key of [...oldDays.keys()].sort().reverse()) {
      const start = monday(key);
      if (!weeks.has(start)) weeks.set(start, []);
      weeks.get(start)!.push(key);
    }
    const pending: Job[] = [];
    for (const [date, keys] of weeks) {
      for (const key of keys) if (changed.has(key)) pending.push(changed.get(key)!);
      const hash = digest(keys.map(key => [key, oldDays.get(key)]));
      if (oldWeeks.get(date) !== hash) pending.push({ kind: 'week', date, hash, parts: [] });
    }
    return pending;
  }

  // 每周的日报在前、周报在后。先取未失败的报告，其余按重试时间轮转，不能仅靠挪到队尾避开整点重排。
  function pick() {
    const blocked = new Set<string>();
    let first: Job | undefined;
    for (const job of queue) {
      if (job.kind === 'week' && blocked.has(job.date)) continue;
      if (!job.retry) return job;
      if (job.kind === 'day') blocked.add(monday(job.date));
      if (!first?.retry || job.retry.at < first.retry.at) first = job;
    }
    return first;
  }

  function defer(job: Job, issue: WorkIssue): Outcome {
    job.retry = { issue, at: now() + RETRY };
    return { issue, next: now() + MINUTE };
  }

  async function run(id: number, day: string): Promise<Outcome> {
    const active = () => !stopped && generation === id;
    if (now() >= rescan || day !== lastDay) {
      scan ??= opts.scan ?? createWorkSources();
      const { events, roots } = await scan();
      if (!active() || !loadSettings(root).workReports) return 'off';
      const commits = await git(roots);
      if (!active() || !loadSettings(root).workReports) return 'off';
      const pending = jobs([...events, ...commits], day);
      // 素材未变时保留已完成的片段、分批大小和重试时间。
      const previous = new Map(queue.map(job => [job.kind + job.date, job]));
      queue = pending.map(job => {
        const old = previous.get(job.kind + job.date);
        return old?.hash === job.hash ? old : job;
      });
      lastDay = day;
      rescan = now() + HOUR;
      if (!events.length && !commits.length && !queue.length) return 'missing';
    }
    const job = pick();
    if (!job) return 'idle';
    if (job.retry && job.retry.at > now()) return { issue: job.retry.issue, next: Math.min(job.retry.at, rescan) };
    try { return await processJob(job, active); }
    catch { return defer(job, 'local'); }
  }

  async function processJob(job: Job, active: () => boolean): Promise<Outcome> {
    const { date, kind } = job;
    const end = kind === 'week' ? offset(date, 6) : date;
    job.input ??= weekMaterial(date, period.all(user, date, end).map(row => JSON.parse(String(row.report_json))));
    const { material, sources } = job.input;
    if (!material.length) { job.input = undefined; return defer(job, 'local'); }
    // 按已完成的实际项目数续写。写库失败时保留全部片段，下次只重试保存。
    const start = job.parts.reduce((n, part) => n + part.projects.length, 0);
    if (start < material.length) {
      const batch = material.slice(start, start + (job.size ?? 4));
      const result = await summarizeWork({ root, kind, language: reviewLanguage(db, user), material: batch, active, request });
      if (!active() || !loadSettings(root).workReports) return 'off';
      if (typeof result === 'string') return result;
      if ('issue' in result) {
        switch (result.issue) {
          case 'quota': return { issue: result.issue };
          case 'request': case 'timeout':
            // 整体等接口恢复，但下次先试其它日期，避免同一份大请求反复超时。
            if (result.issue === 'timeout') job.size = Math.ceil(batch.length / 2);
            job.retry = { issue: result.issue, at: now() + RETRY };
            return { issue: result.issue };
          case 'length': case 'format': case 'filtered':
            job.size = Math.ceil(batch.length / 2);
            return defer(job, result.issue);
          default: return defer(job, 'local');
        }
      }
      job.retry = undefined;
      job.parts.push(result);
      if (start + batch.length < material.length) return 'running';
    }
    const report: Report = {
      kind, date, end, updatedAt: new Date(now()).toISOString(), sources,
      summary: job.parts.map(part => part.summary).join(' '), projects: job.parts.flatMap(part => part.projects),
    };
    write.run(user, kind, date, job.hash, JSON.stringify(report));
    queue.splice(queue.indexOf(job), 1);
    return queue.length ? 'running' : 'idle';
  }

  async function tick() {
    if (busy || stopped) return;
    const settings = loadSettings(root);
    if (!settings.workReports || subscriptionAccess(settings) !== 'ready') {
      const desired = settings.workReports ? 'unavailable' : 'off';
      if (state !== desired) clear();
      state = desired;
      return;
    }
    const day = today();
    if (now() < next && !(day !== lastDay && (state === 'idle' || state === 'missing'))) return;
    const id = generation;
    busy = true;
    state = 'running';
    let result: Outcome;
    try { result = await run(id, day); }
    catch { result = { issue: 'local' }; }
    finally { busy = false; }
    if (stopped || generation !== id) return;
    if (typeof result !== 'string') {
      state = 'retry';
      issue = result.issue;
      next = result.next ?? now() + RETRY;
      return;
    }
    issue = undefined;
    state = result;
    next = result === 'idle' || result === 'missing' ? rescan
      : now() + (result === 'limited' ? HOUR : result === 'retry' ? RETRY : MINUTE);
  }

  return { read, setEnabled, tick, stop: () => { stopped = true; clear(); } };
}
