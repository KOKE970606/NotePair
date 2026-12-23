// 舞台上的位置统一用全局 DIP。只在当前会话保留，绝不改写系统桌面布局。
const { GLASS, slotCoords, windowSize } = require('./tray-box-physics.cjs');

// 散放图标含两行文件名，和 tray-stage.css、pen-tray.cjs 使用的占位一致。
const ICON = { width: 78, height: 92 };

function nearest(point, size, areas) {
  let best;
  let distance = Infinity;
  for (const area of areas) {
    const x = Math.max(area.x, Math.min(Math.round(point.x), area.x + area.width - size.width));
    const y = Math.max(area.y, Math.min(Math.round(point.y), area.y + area.height - size.height));
    const d = Math.hypot(x - point.x, y - point.y);
    if (!best || d < distance) { best = { x, y }; distance = d; }
    if (!d) break;
  }
  return best;
}

// 副屏拔掉时只把盒子投影到可见工作区。接回副屏后仍用原来的存档。
function visibleBox(box, areas) {
  return { ...box, ...nearest(box, windowSize(box), areas) };
}

function boxSlots(boxes) {
  const slots = new Map();
  for (const box of boxes) box.items.forEach(({ key }, index) => {
    const slot = slotCoords(index, box.cols);
    // 舞台图标比盒内格子高 4px，解散多排时为文件名留够高度。
    const extra = Math.floor(index / box.cols) * (ICON.height - GLASS.cellH);
    slots.set(key, { x: box.x + slot.x, y: box.y + GLASS.topBar + slot.y + extra });
  });
  return slots;
}

function arrangeLoose(items, boxes, areas, previous, drop) {
  const positions = new Map();
  const obstacles = boxes.map(box => ({ ...windowSize(box), x: box.x, y: box.y }));
  const screens = areas.filter(a => a.width >= ICON.width && a.height >= ICON.height);
  if (!screens.length) return { positions, blocked: !!items.length };

  // 普通情况给盒顶伸出的图案留空。挤满时至少露出图标中心的可点击区域。
  function covered(p, tight) {
    const left = p.x + (tight ? 27 : 0), right = p.x + (tight ? 51 : ICON.width);
    const top = p.y + (tight ? 16 : 0), bottom = p.y + (tight ? 40 : ICON.height);
    return obstacles.some(b => left < b.x + b.width && right > b.x &&
      top < b.y + b.height && bottom > b.y - (tight ? 0 : 42));
  }

  // 先订下不必移动的旧位置。新图标、出盒、用户本次拖动均不得挤走原有项目。
  const pending = [], occupied = new Set();
  function place(key, p) {
    positions.set(key, p);
    occupied.add(p.x + ',' + p.y);
  }
  for (const item of items) {
    const key = item.key;
    const old = previous.get(key);
    const wanted = drop?.key === key ? drop : old || item;
    const p = nearest(wanted, ICON, screens);
    if (old && wanted === old && old.x === p.x && old.y === p.y && !covered(p, old.tight) &&
        !occupied.has(p.x + ',' + p.y)) place(key, old);
    else pending.push({ key, p });
  }
  function overlaps(p, dx, dy) {
    for (const q of positions.values()) {
      if (Math.abs(q.x - p.x) < dx && Math.abs(q.y - p.y) < dy) return true;
    }
    return false;
  }
  const displaced = [];
  for (const { key, p } of pending) {
    if (!covered(p, false) && !overlaps(p, ICON.width, ICON.height)) place(key, p);
    else displaced.push({ key, p });
  }

  // 每档只生成一次空位，逐个取走最近的点。满屏按档位缩小间距，避免反复试探。
  const steps = [[ICON.width, ICON.height], [52, 56], [26, 28], [13, 14], [13, 14, true]];
  let pool = [];
  function available(dx, dy, tight = false) {
    const result = [];
    for (const [index, a] of screens.entries()) {
      const earlier = screens.slice(0, index);
      const cols = 1 + Math.floor((a.width - ICON.width) / dx);
      const rows = 1 + Math.floor((a.height - ICON.height) / dy);
      // 两侧贴边都能落下，盒子旁只剩一列时不会漏掉最右侧的空隙。
      const gapX = cols > 1 ? (a.width - ICON.width) / (cols - 1) : dx;
      const gapY = rows > 1 ? (a.height - ICON.height) / (rows - 1) : dy;
      const xs = Array.from({ length: cols }, (_, i) => a.x + Math.round(i * gapX));
      const ys = Array.from({ length: rows }, (_, j) => a.y + Math.round(j * gapY));
      // 一个自由放置的图标最多占住相邻四个候选点，不对每格反复遍历全部图标。
      const taken = new Uint8Array(cols * rows);
      for (const p of positions.values()) {
        const u = (p.x - a.x) / gapX, v = (p.y - a.y) / gapY;
        for (let i = Math.max(0, Math.floor(u)); i <= Math.min(cols - 1, Math.ceil(u)); i++) {
          if (Math.abs(xs[i] - p.x) >= dx) continue;
          for (let j = Math.max(0, Math.floor(v)); j <= Math.min(rows - 1, Math.ceil(v)); j++) {
            if (Math.abs(ys[j] - p.y) < dy) taken[i * rows + j] = 1;
          }
        }
      }
      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          if (taken[i * rows + j]) continue;
          const x = xs[i], y = ys[j];
          if (index && earlier.some(s => x >= s.x && y >= s.y &&
              x + ICON.width <= s.x + s.width && y + ICON.height <= s.y + s.height)) continue;
          const p = { x, y };
          if (!covered(p, tight)) {
            if (tight) p.tight = true;
            result.push(p);
          }
        }
      }
    }
    return result;
  }
  for (const { key, p } of displaced) {
    while (!pool.length && steps.length) pool = available(...steps.shift());
    if (!pool.length) return { positions, blocked: true };
    let at = 0, distance = Infinity;
    for (let i = 0; i < pool.length; ++i) {
      const d = (pool[i].x - p.x) ** 2 + (pool[i].y - p.y) ** 2;
      if (d < distance) { at = i; distance = d; }
    }
    place(key, pool[at]);
    pool[at] = pool[pool.length - 1];
    pool.pop();
  }
  return { positions, blocked: false };
}

module.exports = { arrangeLoose, visibleBox, boxSlots };
