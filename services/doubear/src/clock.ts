export type Clock = { now(): Date };

export const systemClock: Clock = { now: () => new Date() };

/** 测试与补算用：--now "2026-10-19 00:00:10" / "2026-10-19T00:00:10"。按本地时区解释。 */
export function clockFromString(s: string): Clock {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error(`时间格式不对：${s}（要 2026-10-19 00:00:10）`);
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? '0'),
    0,
  );
  return { now: () => new Date(d.getTime()) };
}

export function dateFromKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0); // 正午，避开时区边界
}
