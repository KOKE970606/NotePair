// 桌宠大小：三档循环，右下角锚定；纯函数，方便单独验。
const SIZES = [75, 50, 100];
const BASE = 180;

function normalizeSize(value) {
  const n = Number(value);
  return SIZES.includes(n) ? n : 75;
}

function nextSize(value) {
  const i = SIZES.indexOf(normalizeSize(value));
  return SIZES[(i + 1) % SIZES.length];
}

function sizePx(percent) {
  return Math.round((BASE * normalizeSize(percent)) / 100);
}

function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}

/** 以右下角为锚缩放；夹在工作区内，不跳到屏幕另一头。 */
function anchoredPosition(pos, oldPx, newPx, area) {
  const right = pos.x + oldPx;
  const bottom = pos.y + oldPx;
  return {
    x: Math.round(clamp(right - newPx, area.x, area.x + area.width - newPx)),
    y: Math.round(clamp(bottom - newPx, area.y, area.y + area.height - newPx)),
  };
}

/** 小熊脚下留一条放计数牌：熊本身是 px×px 的正方形，窗口再往下高出这么多；牌子还会往上借熊图底下那一成空白。 */
function footPx(px) {
  // 牌子是配角：字比熊小一号（用户 11-19：缩到约 75%）；牌子上下多留些白（用户 11-20：上下间隔拉高）。50% 档至少留 20px。
  return Math.max(20, Math.round(px * 0.16));
}
/** 桌宠窗口的高：熊加脚下那条。 */
function petHeight(px) {
  return px + footPx(px);
}

module.exports = { SIZES, BASE, normalizeSize, nextSize, sizePx, anchoredPosition, footPx, petHeight };
