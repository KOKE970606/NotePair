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

module.exports = { SIZES, BASE, normalizeSize, nextSize, sizePx, anchoredPosition };
