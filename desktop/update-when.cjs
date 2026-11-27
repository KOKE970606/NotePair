// 新版下好以后，什么时候自己装（用户 11-27：不想每次自己点包裹；也不能用着用着被打断）。
// 只看「多久没碰键盘鼠标」：你在用时绝不动手；离开一会儿就悄悄装上、重新打开。

/** 刚打开手账熊的这一段里下好的（多半是上次下好没装上），手停一下就装。 */
const LAUNCH_WINDOW_MS = 2 * 60 * 1000;

/**
 * 要多少秒没碰键盘鼠标才自动装。
 * - forced：这台的版本低于更新清单里的 forceUpdateBelow（旧版配不上主机了），下好就装，不等。
 * - 刚打开的两分钟里：手停 10 秒就装（刚打开时手上多半没在写东西）。
 * - 平时：3 分钟；小镇或知识库窗口在最前面时多等，可能正在看东西，15 分钟。
 */
function autoWaitSeconds({ forced = false, sinceStartMs = Infinity, front = false } = {}) {
  if (forced) return 0;
  if (sinceStartMs < LAUNCH_WINDOW_MS) return 10;
  return front ? 15 * 60 : 3 * 60;
}

/** 自动装没成（字没存好、安装小助手没起来）：隔多久再试。强制的隔得短。 */
function retryAfterMs(forced) {
  return forced ? 30 * 1000 : 2 * 60 * 1000;
}

module.exports = { autoWaitSeconds, retryAfterMs, LAUNCH_WINDOW_MS };
