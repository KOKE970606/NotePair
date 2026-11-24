/** 后台自动调模型失败后的等待：第 1～4 次之后分别再等这些分钟，第 5 次还失败就停下。每日整理和知识库寄送共用这一份。 */
export const RETRY_WAITS_MS = [1, 5, 15, 60].map((minutes) => minutes * 60_000);
export const RETRY_MAX = 5;

/** 已经失败 attempts 次之后，下一次可以自动试的时刻。到了上限返回 0，不再约下一次。 */
export function retryNextAt(now: number, attempts: number): number {
  if (attempts < 1 || attempts >= RETRY_MAX) return 0;
  return now + RETRY_WAITS_MS[attempts - 1];
}
