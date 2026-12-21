// 收纳盒里可单测的部分：格子、窗口留白、四周贴靠、60fps 一步物理。页面只负责画。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.trayBoxPhysics = api;
})(typeof window === 'undefined' ? null : window, function () {
  const GLASS = { cellW: 84, cellH: 88, padX: 16, topBar: 40, padBot: 14 };
  // 单窗舞台模式下盒体直接画在全屏透明舞台里，盒外不再留白框。
  const FRAME = { top: 0, side: 0, bottom: 0 };
  // 两排色豆与四排图标。舞台直接采用贴靠算法给出的尺寸。
  const PANEL = { width: 256, height: 448, gap: 14 };

  const COLORS = [
    { id: 'butter', name: '奶油黄', hex: '#fce080', rgb: '252, 224, 128', ink: '#7d470d', tone: 'light' },
    { id: 'mint', name: '薄荷绿', hex: '#b4e8b4', rgb: '180, 232, 180', ink: '#1f5a34', tone: 'light' },
    { id: 'sky', name: '晴空蓝', hex: '#aad8fa', rgb: '170, 216, 250', ink: '#194d80', tone: 'light' },
    { id: 'apricot', name: '暖杏橘', hex: '#fcc894', rgb: '252, 200, 148', ink: '#8c3d14', tone: 'light' },
    { id: 'lilac', name: '丁香紫', hex: '#d4c0f8', rgb: '212, 192, 248', ink: '#502f8a', tone: 'light' },
    { id: 'obsidian', name: '极客曜黑', hex: '#232833', rgb: '35, 40, 51', ink: '#f3f6fb', tone: 'dark' },
    { id: 'midnight', name: '深海靛蓝', hex: '#243c6a', rgb: '36, 60, 106', ink: '#eaf4ff', tone: 'dark' },
    { id: 'rose', name: '活泼粉红', hex: '#ff7eb6', rgb: '255, 126, 182', ink: '#b81d5b', tone: 'light' },
    { id: 'crimson', name: '复古绯红', hex: '#7c2537', rgb: '124, 37, 55', ink: '#ffd6de', tone: 'dark' },
    { id: 'frost', name: '极简冰白', hex: '#f4f7fb', rgb: '244, 247, 251', ink: '#252b36', tone: 'light' },
  ];

  function colorTone(id) {
    const found = COLORS.find((c) => c.id === id);
    return found ? found.tone : 'light';
  }

  const THEME_ICONS = [
    { id: 'game', name: '游戏', file: 'tray-game.png' },
    { id: 'work', name: '办公', file: 'tray-work.png' },
    { id: 'draw', name: '画图', file: 'tray-draw.png' },
    { id: 'web', name: '网页', file: 'tray-web.png' },
    { id: 'code', name: '代码', file: 'tray-code.png' },
    { id: 'music', name: '音乐', file: 'tray-music.png' },
    { id: 'galaxy', name: '日常', file: 'tray-galaxy.png' },
    { id: 'ai', name: '灵感', file: 'tray-ai.png' },
    { id: 'blackhole', name: '杂物', file: 'tray-blackhole.png' },
    { id: 'finance', name: '财经', file: 'tray-topics.webp', cell: 'left' },
    { id: 'education', name: '教育', file: 'tray-topics.webp', cell: 'center' },
    { id: 'fitness', name: '运动', file: 'tray-topics.webp', cell: 'right' },
  ];

  const FX = {
    spark: ['fx-spark-1.png', 'fx-spark-2.png', 'fx-spark-3.png', 'fx-spark-4.png'],
    bubble: ['fx-bubble-1.png', 'fx-bubble-2.png', 'fx-bubble-3.png'],
    drop: ['fx-drop-1.png', 'fx-drop-2.png', 'fx-drop-3.png'],
    bonk: ['fx-bonk-1.png', 'fx-bonk-2.png', 'fx-bonk-3.png'],
  };

  const MARKS = {
    more: '<circle class="dot" cx="5" cy="12.4" r="1.75"/><circle class="dot" cx="11.4" cy="11.6" r="1.6"/><circle class="dot" cx="17.8" cy="12.2" r="1.85"/>',
    tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
    resize: '<path class="line" d="M20 9.5 9.6 19.8M20.2 15.4 15.4 20.2"/>',
  };

  function artFiles() {
    return [...new Set(THEME_ICONS.map(icon => icon.file)), ...FX.spark, ...FX.bubble, ...FX.drop, ...FX.bonk];
  }

  function glassSize(box) {
    return {
      width: GLASS.padX * 2 + box.cols * GLASS.cellW,
      height: GLASS.topBar + box.rows * GLASS.cellH + GLASS.padBot,
    };
  }

  function windowSize(box) {
    const glass = glassSize(box);
    return {
      width: glass.width + FRAME.side * 2,
      height: glass.height + FRAME.top + FRAME.bottom,
    };
  }

  function artHref(base, file) {
    if (typeof base !== 'string' || !base || typeof file !== 'string' || !file) return '';
    const root = base.endsWith('/') ? base : `${base}/`;
    return new URL(file, root).href;
  }

  // 图集只打包一份。片段标明显示哪一格，盒顶、面板和拖动预览都使用同一地址。
  function iconHref(base, icon) {
    const url = artHref(base, icon.file);
    return url && icon.cell ? url + '#tray-' + icon.cell : url;
  }

  function slotCoords(index, cols) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    return { x: GLASS.padX + col * GLASS.cellW + 2, y: 8 + row * GLASS.cellH };
  }

  function hitSlot(relX, relY, cols, count) {
    const x = Math.max(0, relX - GLASS.padX);
    const y = Math.max(0, relY - 6);
    const col = Math.max(0, Math.min(cols - 1, Math.floor(x / GLASS.cellW)));
    const row = Math.max(0, Math.floor(y / GLASS.cellH));
    return Math.max(0, Math.min(count, row * cols + col));
  }

  function snapSize(current, raw, limits, itemCount) {
    const maxCols = Math.max(2, limits.maxCols);
    const maxRows = Math.max(2, limits.maxRows);
    let nextCols = Math.max(2, Math.min(maxCols, Math.round((raw.width - GLASS.padX * 2) / GLASS.cellW)));
    let nextRows = Math.max(2, Math.min(maxRows, Math.round((raw.height - GLASS.topBar - GLASS.padBot) / GLASS.cellH)));
    if (nextCols * nextRows < itemCount) {
      if (nextCols < current.cols) {
        const needRows = Math.ceil(itemCount / nextCols);
        if (needRows <= maxRows) nextRows = Math.max(2, needRows);
      } else if (nextRows < current.rows) {
        const needCols = Math.ceil(itemCount / nextRows);
        if (needCols <= maxCols) nextCols = Math.max(2, needCols);
      }
    }
    if (nextCols * nextRows < itemCount) {
      return { ok: false, cols: current.cols, rows: current.rows, minSlots: itemCount };
    }
    return {
      ok: true,
      cols: nextCols,
      rows: nextRows,
      grew: nextCols * nextRows >= current.cols * current.rows,
    };
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  // 玻璃在屏幕上的矩形，空间是工作区。顺序：左、右、下、上。
  function pickPanelSide(glass, space) {
    const panelW = PANEL.width;
    const gap = PANEL.gap;
    const sw = space.width;
    const sh = space.height - 44;
    const panelH = Math.min(PANEL.height, Math.max(0, sh - 22));
    const boxX = glass.x - space.x;
    const boxY = glass.y - space.y;
    const bw = glass.width;
    const bh = glass.height;
    let side;
    let px;
    let py;
    let arrowOff;
    let origin;
    if (boxX - gap - panelW >= 10) {
      side = 'left';
      px = boxX - gap - panelW;
      py = clamp(boxY + bh / 2 - panelH / 2, 12, Math.max(12, sh - panelH - 10));
      arrowOff = clamp(boxY + bh / 2 - py - 6, 18, panelH - 28);
      origin = 'right center';
    } else if (boxX + bw + gap + panelW <= sw - 10) {
      side = 'right';
      px = boxX + bw + gap;
      py = clamp(boxY + bh / 2 - panelH / 2, 12, Math.max(12, sh - panelH - 10));
      arrowOff = clamp(boxY + bh / 2 - py - 6, 18, panelH - 28);
      origin = 'left center';
    } else if (boxY + bh + gap + panelH <= sh - 6) {
      side = 'bottom';
      py = boxY + bh + gap;
      px = clamp(boxX + bw / 2 - panelW / 2, 12, Math.max(12, sw - panelW - 12));
      arrowOff = clamp(boxX + bw / 2 - px - 6, 22, panelW - 28);
      origin = 'center top';
    } else {
      side = 'top';
      py = Math.max(8, boxY - gap - panelH);
      px = clamp(boxX + bw / 2 - panelW / 2, 12, Math.max(12, sw - panelW - 12));
      arrowOff = clamp(boxX + bw / 2 - px - 6, 22, panelW - 28);
      origin = 'center bottom';
    }
    return {
      side,
      x: space.x + px,
      y: space.y + py,
      width: panelW,
      height: panelH,
      arrowOff,
      origin,
    };
  }

  function blankNode() {
    return { x: 0, vx: 0, y: 0, vy: 0, rot: 0, vrot: 0, sx: 1, sy: 1 };
  }

  function createCrest(title) {
    return {
      ico: blankNode(),
      chars: Array.from(title || '').map(() => blankNode()),
      cooldown: {},
    };
  }

  function createItem(key, index, cols) {
    const at = slotCoords(index, cols);
    return { key, x: at.x, y: at.y, vx: 0, vy: 0, rot: 0, vrot: 0, sx: 1, sy: 1 };
  }

  function targetsFor(world, cols) {
    const targets = new Map();
    let slot = 0;
    for (const key of world.order) {
      if (key === world.heldKey) continue;
      if (Number.isInteger(world.previewSlot) && slot === world.previewSlot) slot += 1;
      targets.set(key, slotCoords(slot, cols));
      slot += 1;
    }
    return targets;
  }

  function stepWorld(world, box) {
    const bonks = [];
    const targets = targetsFor(world, box.cols);
    if (world.calm) {
      world.chaos = 0;
      for (const item of world.items) {
        const tgt = targets.get(item.key);
        if (!tgt || item.key === world.heldKey) continue;
        item.x = tgt.x;
        item.y = tgt.y;
        item.vx = 0;
        item.vy = 0;
        item.vrot = 0;
        item.rot = 0;
        item.sx = 1;
        item.sy = 1;
      }
      const crest = world.crest;
      if (crest) {
        crest.ico = blankNode();
        crest.chars = crest.chars.map(() => blankNode());
      }
      return { bonks: [], active: false };
    }

    world.chaos *= world.dragging ? 0.96 : 0.90;
    const springK = world.chaos > 0.35 ? 0.018 : 0.17;
    const damp = world.chaos > 0.35 ? 0.93 : 0.78;
    const maxX = Math.max(16, world.area.width - 80);
    const maxY = Math.max(12, world.area.height - 84);
    const active = world.items.filter((item) => item.key !== world.heldKey);

    for (const item of active) {
      const tgt = targets.get(item.key);
      if (!tgt) continue;
      item.vx += (tgt.x - item.x) * springK;
      item.vy += (tgt.y - item.y) * springK;
      item.vx *= damp;
      item.vy *= damp;
      item.x += item.vx;
      item.y += item.vy;
      if (item.x < 4) { item.x = 4; item.vx = Math.abs(item.vx) * 0.72; item.vrot += item.vy * 0.18; }
      if (item.x > maxX) { item.x = maxX; item.vx = -Math.abs(item.vx) * 0.72; item.vrot -= item.vy * 0.18; }
      if (item.y < 2) { item.y = 2; item.vy = Math.abs(item.vy) * 0.72; }
      if (item.y > maxY) { item.y = maxY; item.vy = -Math.abs(item.vy) * 0.72; }
      const targetRot = Math.max(-28, Math.min(28, item.vx * 1.15));
      item.vrot = (item.vrot + (targetRot - item.rot) * 0.22) * 0.75;
      item.rot += item.vrot;
      item.sx += (1 - item.sx) * 0.18;
      item.sy += (1 - item.sy) * 0.18;
    }

    const minD = 60;
    // 同帧只取最重的一次相撞，落点对准图标之间，避开下方文件名。
    let strongest = 4.2;
    for (let i = 0; i < active.length; i += 1) {
      const pi = active[i];
      for (let j = i + 1; j < active.length; j += 1) {
        const pj = active[j];
        const dx = pj.x - pi.x;
        const dy = pj.y - pi.y;
        const dist = Math.hypot(dx, dy);
        const speed = Math.hypot(pi.vx - pj.vx, pi.vy - pj.vy);
        if (dist <= 0.01 || dist >= minD) continue;
        if (world.chaos <= 0.25 && speed <= 1.8) continue;
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = (minD - dist) * 0.52;
        pi.x -= nx * overlap;
        pi.y -= ny * overlap;
        pj.x += nx * overlap;
        pj.y += ny * overlap;
        const sepVel = (pj.vx - pi.vx) * nx + (pj.vy - pi.vy) * ny;
        if (sepVel < 0) {
          const imp = -(1 + 0.82) * sepVel * 0.5;
          pi.vx -= imp * nx;
          pi.vy -= imp * ny;
          pj.vx += imp * nx;
          pj.vy += imp * ny;
          pi.vrot -= imp * 0.55;
          pj.vrot += imp * 0.55;
          pi.sx = 0.9;
          pi.sy = 1.12;
          pj.sx = 1.12;
          pj.sy = 0.9;
          if (-sepVel > strongest) {
            strongest = -sepVel;
            bonks[0] = { x: (pi.x + pj.x) * 0.5 + 39, y: (pi.y + pj.y) * 0.5 + 27 };
          }
        }
      }
    }

    const crest = world.crest;
    const nodes = crest ? [crest.ico].concat(crest.chars) : [];
    if (crest) {
    const kX = world.chaos > 0.35 ? 0.022 : 0.20;
    const dX = world.chaos > 0.35 ? 0.92 : 0.74;
    const limitLeft = -16;
    const limitRight = Math.max(40, glassSize(box).width - 120);
    nodes.forEach((node, idx) => {
      node.vx = (node.vx + (0 - node.x) * kX) * dX;
      node.x += node.vx;
      const minAllow = limitLeft - idx * 14;
      const maxAllow = limitRight - idx * 14;
      if (node.x < minAllow) { node.x = minAllow; node.vx = Math.abs(node.vx) * 0.72; }
      if (node.x > maxAllow) { node.x = maxAllow; node.vx = -Math.abs(node.vx) * 0.72; }
      node.vy = (node.vy + (0 - node.y) * 0.24) * 0.72;
      node.y += node.vy;
      const targetRot = Math.max(-24, Math.min(24, node.vx * 1.45));
      node.vrot = (node.vrot + (targetRot - node.rot) * 0.22) * 0.76;
      node.rot += node.vrot;
      node.sx += (1 - node.sx) * 0.22;
      node.sy += (1 - node.sy) * 0.22;
    });
    if (world.chaos > 0.28) {
      const basePos = [0];
      for (let k = 0; k < crest.chars.length; k += 1) basePos.push(64 + k * 24);
      for (let i = 0; i < nodes.length - 1; i += 1) {
        const left = basePos[i] + nodes[i].x;
        const right = basePos[i + 1] + nodes[i + 1].x;
        const minGap = i === 0 ? 54 : 22;
        if (right - left < minGap) {
          const push = (minGap - (right - left)) * 0.5;
          nodes[i].x -= push;
          nodes[i + 1].x += push;
          const avgV = (nodes[i].vx + nodes[i + 1].vx) * 0.5;
          const rel = nodes[i].vx - nodes[i + 1].vx;
          if (rel > 0) {
            nodes[i].vx = avgV - rel * 0.42;
            nodes[i + 1].vx = avgV + rel * 0.42;
          }
        }
      }
    }
    }
    const alive = worldBusy(world, targets);
    if (!alive) {
      for (const item of active) {
        const tgt = targets.get(item.key);
        if (!tgt) continue;
        item.x = tgt.x;
        item.y = tgt.y;
        item.vx = 0;
        item.vy = 0;
        item.rot = 0;
        item.vrot = 0;
        item.sx = 1;
        item.sy = 1;
      }
      for (const node of nodes) {
        node.x = 0;
        node.y = 0;
        node.vx = 0;
        node.vy = 0;
        node.rot = 0;
        node.vrot = 0;
        node.sx = 1;
        node.sy = 1;
      }
    }
    return { bonks, active: alive };
  }

  function nodeHot(node, tx, ty) {
    if (Math.abs(tx - node.x) > 0.15 || Math.abs(ty - node.y) > 0.15) return true;
    if (Math.abs(node.vx) > 0.05 || Math.abs(node.vy) > 0.05) return true;
    if (Math.abs(node.rot) > 0.05 || Math.abs(node.vrot) > 0.05) return true;
    if (Math.abs(node.sx - 1) > 0.002 || Math.abs(node.sy - 1) > 0.002) return true;
    return false;
  }

  function worldBusy(world, targets) {
    if (world.chaos > 0.004) return true;
    for (const item of world.items) {
      if (item.key === world.heldKey) continue;
      const tgt = targets.get(item.key);
      if (!tgt) continue;
      if (nodeHot(item, tgt.x, tgt.y)) return true;
    }
    const crest = world.crest;
    if (!crest) return false;
    if (nodeHot(crest.ico, 0, 0)) return true;
    for (const node of crest.chars) {
      if (nodeHot(node, 0, 0)) return true;
    }
    return false;
  }

  function swipeAt(items, mx, my, dx, dy, dt) {
    const span = Math.hypot(dx, dy);
    const speed = span / Math.max(8, dt);
    if (speed < 0.24) return;
    const radius = 92;
    for (const item of items) {
      const dist = Math.hypot(item.x + 40 - mx, item.y + 42 - my);
      if (dist >= radius) continue;
      const weight = (1 - dist / radius) ** 1.45;
      const cap = Math.min(2.4, speed * 1.15);
      item.vx += (dx / Math.max(1, span)) * cap * weight * 1.6;
      item.vy += (dy / Math.max(1, span)) * cap * weight * 1.15;
      item.vrot += (dx > 0 ? 1 : -1) * weight * cap * 1.6;
      item.sx = 1 + 0.09 * weight;
      item.sy = 1 - 0.08 * weight;
    }
  }

  function crestWave(crest, key, vx, now) {
    const node = key === 'ico' ? crest.ico : crest.chars[Number(String(key).slice(1))];
    if (!node) return false;
    const last = crest.cooldown[key] || 0;
    if (now - last <= 190) return false;
    crest.cooldown[key] = now;
    node.vy = -5.6;
    node.vx += Math.max(-4, Math.min(4, vx * 3.5));
    node.vrot += (vx >= 0 ? 1 : -1) * 7.5;
    node.sx = 1.14;
    node.sy = 0.86;
    return true;
  }

  function injectImpulse(world, dvx, dvy) {
    const mag = Math.hypot(dvx, dvy);
    if (mag > 8) world.chaos = Math.min(2.6, world.chaos + (mag - 7.5) * 0.058);
    world.items.forEach((item, idx) => {
      if (item.key === world.heldKey) return;
      const jitter = (idx % 2 === 0 ? 1 : -1) * Math.min(4, mag * 0.14);
      item.vx -= dvx * 0.58 + jitter * 0.25;
      item.vy -= dvy * 0.58 - jitter * 0.25;
      if (mag > 14) item.vrot += (idx % 2 === 0 ? 1 : -1) * mag * 0.28;
    });
    const crest = world.crest;
    if (!crest) return;
    crest.ico.vx -= dvx * 0.45;
    crest.chars.forEach((node, i) => {
      node.vx -= dvx * (0.52 + (i % 3) * 0.08);
      if (mag > 14) node.vrot += (i % 2 === 0 ? 1 : -1) * mag * 0.16;
    });
  }

  return {
    GLASS,
    FRAME,
    PANEL,
    COLORS,
    colorTone,
    THEME_ICONS,
    FX,
    MARKS,
    artFiles,
    glassSize,
    windowSize,
    artHref,
    iconHref,
    slotCoords,
    hitSlot,
    snapSize,
    pickPanelSide,
    blankNode,
    createCrest,
    createItem,
    stepWorld,
    swipeAt,
    crestWave,
    injectImpulse,
  };
});
