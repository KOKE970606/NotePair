import type { DatabaseSync } from 'node:sqlite';
import { readWorkLark } from './work-lark.ts';
import type { WorkEvent } from './work-sources.ts';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const FIRST = Date.UTC(2016, 0, 1);
const VERSION = 'search-v2:';
type Cursor = { account: string; oldest: number; newest: number; span: number };
type Issue = 'partial' | 'retry' | 'unavailable';

// 已核对的连续时间段。整段处理完才前移，重启后重新拉取未完成的区间，已写片段靠主队列去重。
export function createWorkLarkSync(db: DatabaseSync, user: string, read = readWorkLark) {
  db.exec('CREATE TABLE IF NOT EXISTS work_lark_cursor (user_id TEXT PRIMARY KEY, account TEXT NOT NULL, ' +
    'oldest INTEGER NOT NULL, newest INTEGER NOT NULL, span INTEGER NOT NULL)');
  const saved = db.prepare('SELECT account,oldest,newest,span FROM work_lark_cursor WHERE user_id=?').get(user) as Cursor | undefined;
  // 旧搜索会把大写 TEXT 当作非文本，保留账号绑定但重新核对全部区间。首段处理完成再原子替换旧进度。
  // 前缀保持五列结构，回退旧版时账号校验会安全暂停，不会继续用旧规则推进新版进度。
  let cursor = saved?.account.startsWith(VERSION) ? { ...saved, account: saved.account.slice(VERSION.length) } : undefined;
  let account = cursor?.account ?? saved?.account;
  let waiting: Cursor | undefined;
  let issue: Issue | undefined, retry = 0, maxWidth = Infinity, lastCheck = 0;
  let loginChecks = 0, quickRetries = 0, recentAt = 0;
  const due = () => waiting ? recentAt : retry || (!cursor || cursor.oldest > FIRST ? 0 : lastCheck + HOUR);
  function complete() {
    if (!waiting) return;
    db.prepare('INSERT OR REPLACE INTO work_lark_cursor VALUES(?,?,?,?,?)')
      .run(user, VERSION + waiting.account, waiting.oldest, waiting.newest, waiting.span);
    cursor = waiting;
    waiting = undefined;
  }
  async function search(from: number, to: number, active: () => boolean) {
    const result = await read({ start: from, end: to, account, active })
      .catch(() => ({ events: [], issue: 'retry' as const, account: undefined }));
    if (!active()) return;
    issue = result.issue;
    if ((!issue && !result.account) || (result.account && account !== undefined && account !== result.account)) issue = 'unavailable';
    if (!issue || issue === 'partial') account ??= result.account;
    return issue ? [] : result.events.filter(e => e.source === 'lark' && e.time >= from && e.time < to);
  }
  async function collect(time: number, active: () => boolean): Promise<WorkEvent[]> {
    if (time < due() || time <= FIRST || !active()) return [];
    const end = Math.floor(time / 1000) * 1000;
    if (waiting) {
      // 旧组还在等模型或写入时，每小时只补查最近一小时和十分钟重叠。断线也不加频。
      // 此处不改连续进度。主队列去重，旧组完成后从原窗口继续补扫。
      recentAt = time + HOUR;
      return await search(Math.max(FIRST, end - HOUR - 10 * MINUTE), end, active) ?? [];
    }
    // 先向前补上关机期间的新消息，再向过去找。新消息留十分钟重叠，覆盖搜索索引的小幅延迟。
    const forward = !!cursor && end > cursor.newest && time >= lastCheck + HOUR;
    const lower = cursor?.oldest ?? Math.max(FIRST, end - DAY), upper = cursor?.newest ?? end;
    const from = forward ? Math.max(lower, upper - Math.min(10 * MINUTE, Math.floor(maxWidth / 4000) * 1000)) :
      Math.max(FIRST, (cursor ? lower : end) - Math.min(cursor?.span ?? DAY, maxWidth));
    const to = forward ? Math.min(end, from + maxWidth) : cursor ? lower : end;
    if (to <= from) { lastCheck = time; retry = 0; return []; }
    const events = await search(from, to, active);
    if (!events) return [];
    if (issue) {
      if (issue === 'partial' && to - from > 1000) {
        maxWidth = Math.max(1000, Math.floor((to - from) / 2000) * 1000);
        retry = time + MINUTE;
      } else if (issue === 'retry' && quickRetries < 3) {
        // 短暂断网先按分钟重试三次，持续失败恢复普通间隔，成功后才重新计数。
        quickRetries++;
        retry = time + MINUTE;
      } else if (account === undefined && issue === 'unavailable' && loginChecks < 10) {
        // 首次接入时给扫码登录留出时间，不让刚完成授权的人再等一轮普通重试。
        loginChecks++;
        retry = time + MINUTE;
      } else retry = time + 15 * MINUTE;
      return [];
    }
    if (to === end) lastCheck = time;
    quickRetries = 0;
    maxWidth = Infinity;
    waiting = { account: account!, oldest: forward ? lower : from, newest: Math.max(upper, to),
      span: forward ? cursor!.span : Math.min(end - FIRST, 2 * (to - from)) };
    recentAt = time + HOUR;
    retry = waiting.oldest > FIRST || (forward && to < end) ? time + MINUTE : 0;
    return events;
  }
  return {
    collect, complete, due, issue: () => issue,
    pending: () => !!waiting || !cursor || cursor.oldest > FIRST,
  };
}
