import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { subscriptionAccess, type Pause } from './codex-vision.ts';
import type { FetchLike } from './gateway.ts';
import { isValidDateKey } from './notes.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings, saveWorkReports } from './settings.ts';
import { listWorkGit } from './work-git.ts';
import { createWorkSources, type WorkEvent } from './work-sources.ts';
import { dayMaterial, weekMaterial, summarizeWork, type Period, type Summary, type Report } from './work-summary.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 86400000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const offset = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const monday = (date: string) => offset(date, -((new Date(date).getUTCDay() + 6) % 7));
type State = Pause | 'running' | 'idle' | 'missing';
type Job = { date: string; kind: Period; hash: string; input?: ReturnType<typeof dayMaterial>; parts: Summary[] };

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

  function read(kind: Period, date?: string) {
    const enabled = loadSettings(root).workReports === true;
    const days = stored.all(user, 'day'), weeks = stored.all(user, 'week');
    const dates = (kind === 'day' ? days : weeks).map(row => String(row.date));
    const target = date ? (kind === 'week' ? monday(date) : date) : dates[0];
    const row = target && find.get(user, kind, target);
    return { today: today(), status: {
      enabled, state: !enabled ? 'off' : state === 'off' ? 'idle' : state,
      pending: enabled ? queue.length : 0, days: days.length, weeks: weeks.length,
    }, dates, report: row ? JSON.parse(String(row.report_json)) as Report : null };
  }

  function clear() {
    generation++;
    queue = []; scan = undefined; rescan = next = 0; lastDay = '';
    state = 'off';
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

  async function run(id: number, day: string): Promise<State> {
    const active = () => !stopped && generation === id;
    if (now() >= rescan || day !== lastDay) {
      scan ??= opts.scan ?? createWorkSources();
      const { events, roots } = await scan();
      if (!active() || !loadSettings(root).workReports) return 'off';
      const commits = await git(roots);
      if (!active() || !loadSettings(root).workReports) return 'off';
      const pending = jobs([...events, ...commits], day);
      // 长队列遇到整点检查时保留已经生成的同一份报告的片段。
      const previous = new Map(queue.map(job => [job.kind + job.date, job]));
      queue = pending.map(job => {
        const old = previous.get(job.kind + job.date);
        return old?.hash === job.hash ? old : job;
      });
      lastDay = day;
      rescan = now() + HOUR;
      if (!events.length && !commits.length && !queue.length) return 'missing';
    }
    const job = queue[0];
    if (!job) return 'idle';
    const { date, kind } = job;
    const end = kind === 'week' ? offset(date, 6) : date;
    job.input ??= weekMaterial(date, period.all(user, date, end).map(row => JSON.parse(String(row.report_json))));
    const { material, sources } = job.input;
    // 每批最多四个项目，完整报告生成前保留上一版。失败重试不会让半份内容上墙。
    const start = job.parts.length * 4;
    const batch = material.slice(start, start + 4);
    if (!batch.length) return 'retry';
    const result = await summarizeWork({ root, kind, language: reviewLanguage(db, user), material: batch, active, request });
    if (!active() || !loadSettings(root).workReports) return 'off';
    if (typeof result === 'string') {
      // 一篇总是返回坏格式也不能堵住历史。重试时先做其他日期，相关周报仍排在该日报之后。
      if (result === 'retry' && queue.length > 1) {
        queue.shift();
        queue.push(job);
        if (kind === 'day') {
          const startOfWeek = monday(date);
          const week = queue.findIndex(j => j.kind === 'week' && j.date === startOfWeek);
          if (week >= 0) queue.push(...queue.splice(week, 1));
        }
      }
      return result;
    }
    job.parts.push(result);
    if (start + batch.length < material.length) return 'running';
    const report: Report = {
      kind, date, end, updatedAt: new Date(now()).toISOString(), sources,
      summary: job.parts.map(part => part.summary).join(' '), projects: job.parts.flatMap(part => part.projects),
    };
    try { write.run(user, kind, date, job.hash, JSON.stringify(report)); }
    catch (error) { job.parts.pop(); throw error; }
    queue.shift();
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
    let result: State;
    try { result = await run(id, day); }
    catch { result = 'retry'; }
    finally { busy = false; }
    if (stopped || generation !== id) return;
    state = result;
    next = result === 'idle' || result === 'missing' ? rescan
      : now() + (result === 'limited' ? HOUR : result === 'retry' ? 15 * MINUTE : MINUTE);
  }

  return { read, setEnabled, tick, stop: () => { stopped = true; clear(); } };
}
