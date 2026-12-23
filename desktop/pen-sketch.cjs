// 涂鸦板（F27）的校验、自动纠偏与自动排版引擎。与 town-sketch.js 共用同一套尺寸、色板和结构口径。
const crypto = require('node:crypto');
const { STAR_KEY } = require('./note-kinds.cjs');
const { validSticker, USER_ART, palette, columns, frameInk, paperSize, fitPaper,
  canvasHeight, canvasBottom, canvasMaxHeight: SKETCH_MAX_H } = require('./doodle-templates.js');
const { makeCard } = require('./doodle-cards.js');

// 和桌面共用色板，兼容旧墨色及模板的三种描边。自由文字的描边也会使用字色。
const SKETCH_FILLS = palette.fill;
const OLD_INKS = ['#c2412d', '#2c4f9e', '#3b7a4b', '#df6b3c'];
const SKETCH_INKS = [...new Set([...palette.ink, ...palette.text, ...OLD_INKS, '#6f5a43', '#756452', '#554534', '#998571'])];
const SKETCH_TEXT_COLORS = [...palette.text, ...OLD_INKS, '#2a2420', '#4a423b'];
const SKETCH_PENS = ['pen-fine', 'pen-marker', 'pen-crayon'];
const SKETCH_KINDS = ['rect', 'ellipse', 'dashed', 'text'];
const SKETCH_SIZE_TIERS = {
  text: { sm: 15, md: 21, lg: 30 },
  shape: { sm: 13, md: 18, lg: 26 },
  dashed: { sm: 12, md: 16, lg: 22 },
  edge: { sm: 12, md: 16, lg: 22 },
};
const SKETCH_MIN_W = 460;
const SKETCH_MAX_W = 1080;
const SKETCH_MIN_H = 280;
// 仅限制 CLI 默认展开的高度。手动拉长或显式适配过的外框可到整张画布上限。
const SKETCH_MAX_VISIBLE_H = 940;
const SKETCH_SAVE_MAX = 190_000;
const SAFE = { left: 28, right: 28, top: 48, bottom: 64 };
const DEFAULT_SHAPE_FILL = { rect: '#fff0ad', ellipse: '#dcecf4', dashed: '', text: '' };

const FILL_ALIASES = {
  '无': '', none: '', transparent: '',
  '纸白': '#fffefa',
  '鹅黄': '#fff0ad', '浅黄': '#fff0ad', '黄': '#fff0ad', yellow: '#fff0ad',
  '嫩绿': '#dfead6', '浅绿': '#dfead6', '绿': '#dfead6', green: '#dfead6',
  '晴蓝': '#dcecf4', '浅蓝': '#dcecf4', '蓝': '#dcecf4', blue: '#dcecf4',
  '丁香': '#e4dff3', '浅紫': '#e4dff3', '紫': '#e4dff3', purple: '#e4dff3', lavender: '#e4dff3',
  '杏橘': '#fce2c4', '浅橘': '#fce2c4', '橘': '#fce2c4', '橙': '#fce2c4', orange: '#fce2c4',
};
const INK_ALIASES = {
  '陶棕': '#884a36', '灰蓝': '#35546a', '苔绿': '#395f4d', '灰紫': '#5d5069', '白色': '#ffffff', '白': '#ffffff', white: '#ffffff',
  '深棕墨': '#3d3228', '深棕': '#3d3228', '黑': '#3d3228', '深墨': '#3d3228', black: '#3d3228', brown: '#3d3228',
  '柔棕': '#6f5a43', '铅笔': '#6f5a43', '灰棕': '#6f5a43', gray: '#6f5a43', grey: '#6f5a43',
  '朱砂红': '#c2412d', '红': '#c2412d', red: '#c2412d',
  '晴蓝': '#2c4f9e', '蓝': '#2c4f9e', blue: '#2c4f9e',
  '草绿': '#3b7a4b', '绿': '#3b7a4b', green: '#3b7a4b',
  '暖橘': '#df6b3c', '橘': '#df6b3c', '橙': '#df6b3c', orange: '#df6b3c',
  '蜂蜜黄': '#e9b935', '暖金': '#e9b935', '黄': '#e9b935', '金': '#e9b935', yellow: '#e9b935', gold: '#e9b935',
};
const TEXT_ALIASES = {
  ...INK_ALIASES,
  '深棕墨': '#2a2420', '深墨': '#2a2420', '黑': '#2a2420', black: '#2a2420',
  '柔棕': '#4a423b', '灰棕': '#4a423b', gray: '#4a423b', grey: '#4a423b',
  '蜂蜜黄': '#b88414', '暖金': '#b88414', '黄': '#b88414', '金': '#b88414', yellow: '#b88414', gold: '#b88414',
};

function parseHexRgb(raw) {
  const m = String(raw || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

function nearestColor(raw, palette, fallback, aliases = {}, warnings = null, label = '颜色') {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  const low = trimmed.toLowerCase();
  if (low === '' || low === 'none' || low === 'transparent' || trimmed === '无') {
    if (palette.includes('')) return '';
    if (warnings && trimmed !== '') warnings.push(`${label} ${trimmed} 不允许为空，已改为 ${fallback}`);
    return fallback;
  }
  const hitExact = palette.find(c => c && c.toLowerCase() === low);
  if (hitExact) return hitExact;
  const alias = aliases[trimmed] ?? aliases[low];
  if (alias !== undefined) {
    if (alias === '' && palette.includes('')) return '';
    const hitAlias = palette.find(c => c && c.toLowerCase() === alias.toLowerCase());
    if (hitAlias) return hitAlias;
  }
  const rgb = parseHexRgb(trimmed);
  if (!rgb) {
    if (warnings) warnings.push(`${label} ${trimmed} 不在官方色板内，已改为 ${fallback}`);
    return fallback;
  }
  let best = fallback;
  let bestDist = Infinity;
  for (const candidate of palette) {
    const crgb = parseHexRgb(candidate);
    if (!crgb) continue;
    const d = (rgb[0] - crgb[0]) ** 2 + (rgb[1] - crgb[1]) ** 2 + (rgb[2] - crgb[2]) ** 2;
    if (d < bestDist) { bestDist = d; best = candidate; }
  }
  if (warnings && best.toLowerCase() !== low) {
    warnings.push(`${label} ${trimmed} 已映射为官方色 ${best}`);
  }
  return best;
}

function randSeed() {
  return crypto.randomInt(1, 2147483640);
}

function cleanTitle(raw, fallback = '涂鸦板') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (trimmed === '草图纸') return '涂鸦板';
  return trimmed ? trimmed.slice(0, 24) : fallback;
}

function parseSketch(raw) {
  const empty = { kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] };
  if (typeof raw !== 'string' || !raw.trim()) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      kind: 'sketch',
      v: 1,
      title: cleanTitle(parsed.title),
      shapes: Array.isArray(parsed.shapes) ? parsed.shapes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
      strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
      ...(Number.isInteger(parsed.canvasHeight) && parsed.canvasHeight >= SKETCH_MIN_H &&
        parsed.canvasHeight <= SKETCH_MAX_H ? { canvasHeight: parsed.canvasHeight } : {}),
      ...(typeof parsed.starNote === 'string' && STAR_KEY.test(parsed.starNote) ? { starNote: parsed.starNote } : {}),
      ...(parsed.autoCarry === true ? { autoCarry: true } : {}),
      ...(parsed.skipReview === true ? { skipReview: true } : {}),
    };
  } catch {
    return empty;
  }
}

function summarizeSketch(raw) {
  const s = parseSketch(raw);
  return `涂鸦板「${s.title}」· ${s.shapes.length} 图形 · ${s.edges.length} 箭头 · ${s.strokes.length} 笔迹`;
}

function sketchSearchText(raw) {
  const s = parseSketch(raw);
  const parts = [s.title];
  for (const item of s.shapes) if (typeof item?.text === 'string' && item.text.trim()) parts.push(item.text);
  for (const edge of s.edges) if (typeof edge?.label === 'string' && edge.label.trim()) parts.push(edge.label);
  return parts.join('\n');
}

function compactPoints(pts) {
  if (!Array.isArray(pts)) return [];
  const filtered = [];
  for (const pt of pts) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const x = Number(pt[0]), y = Number(pt[1]);
    const p = pt.length >= 3 && Number.isFinite(Number(pt[2])) ? Number(pt[2]) : 0.5;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    filtered.push([x, y, Math.max(0.05, Math.min(1, p))]);
  }
  if (!filtered.length) return [];
  const sparse = [filtered[0]];
  for (let i = 1; i < filtered.length - 1; i++) {
    const prev = sparse[sparse.length - 1];
    if (Math.hypot(filtered[i][0] - prev[0], filtered[i][1] - prev[1]) >= 2.5) sparse.push(filtered[i]);
  }
  if (filtered.length > 1) {
    const last = filtered[filtered.length - 1];
    const tail = sparse[sparse.length - 1];
    if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) >= 0.5 || sparse.length === 1) sparse.push(last);
  }
  return sparse.map(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100]);
}

function edgeAnchorOnShape(shape, targetX, targetY) {
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;
  const dx = targetX - cx, dy = targetY - cy;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: cx, y: cy };
  if (shape.kind === 'ellipse') {
    const rx = Math.max(10, shape.w / 2 + 4);
    const ry = Math.max(10, shape.h / 2 + 4);
    const scale = 1 / Math.hypot(dx / rx, dy / ry);
    return { x: cx + dx * scale, y: cy + dy * scale };
  }
  const hw = Math.max(10, shape.w / 2 + 4);
  const hh = Math.max(10, shape.h / 2 + 4);
  const tx = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Infinity;
  const t = shape.accent === 'decision' ? 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh) : Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t };
}

function defaultCurveOffset(p0, p2, seed) {
  const dx = p2.x - p0.x, dy = p2.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 24) return { bx: 0, by: 0 };
  const mag = Math.min(34, Math.max(14, len * 0.16));
  const sign = ((seed || 1) % 2 === 0) ? 1 : -1;
  return { bx: Math.round((-dy / len) * mag * sign), by: Math.round((dx / len) * mag * sign) };
}

function textWidthUnits(s) {
  let u = 0;
  for (const ch of String(s || '')) u += ch.charCodeAt(0) <= 0x7f ? 0.56 : 1;
  return u;
}

function resolveFontSize(kind, rawSize, rawFontSize, warnings) {
  const tiers = SKETCH_SIZE_TIERS[kind] || SKETCH_SIZE_TIERS.shape;
  if (typeof rawSize === 'string' && tiers[rawSize]) return tiers[rawSize];
  const n = Number(rawFontSize);
  if (!Number.isFinite(n)) return tiers.md;
  const min = 12;
  const max = kind === 'text' ? 72 : 40;
  const clamped = Math.max(min, Math.min(max, Math.round(n)));
  if (warnings && clamped !== Math.round(n)) warnings.push(`字号 ${rawFontSize} 超出范围，已调整为 ${clamped}`);
  return clamped;
}

function estimateShapeDims(kind, text, fontSize, rawW, rawH, warnings) {
  const lines = String(text || '').split('\n');
  const maxUnits = Math.max(2, ...lines.map(textWidthUnits));
  const fs = fontSize || (SKETCH_SIZE_TIERS[kind] || SKETCH_SIZE_TIERS.shape).md;
  let estW, estH;
  if (kind === 'text') {
    estW = Math.max(Math.round(fs * 3.8), Math.min(340, Math.ceil(maxUnits * fs + 18)));
    estH = Math.max(Math.round(fs * 1.6), Math.min(200, Math.ceil(lines.length * Math.round(fs * 1.38) + 10)));
  } else if (kind === 'dashed') {
    estW = Math.max(200, Math.min(520, Math.ceil(maxUnits * fs + 64)));
    estH = 168;
  } else if (kind === 'ellipse') {
    estW = Math.max(128, Math.min(290, Math.ceil(maxUnits * fs + 56)));
    estH = Math.max(68, Math.min(190, Math.ceil(lines.length * Math.round(fs * 1.34) + 40)));
  } else {
    estW = Math.max(112, Math.min(280, Math.ceil(maxUnits * fs + 44)));
    estH = Math.max(56, Math.min(180, Math.ceil(lines.length * Math.round(fs * 1.34) + 32)));
  }
  const minW = kind === 'text' ? 40 : 60;
  const minH = kind === 'text' ? 24 : 40;
  let w = estW, h = estH;
  if (Number.isFinite(Number(rawW))) {
    const rw = Math.round(Number(rawW));
    w = Math.max(minW, Math.min(SKETCH_MAX_W - SAFE.left - SAFE.right, rw));
    if (warnings && w !== rw) warnings.push(`图形宽度 ${rw} 超出安全区，已调整为 ${w}`);
  }
  if (Number.isFinite(Number(rawH))) {
    const rh = Math.round(Number(rawH));
    if (rh > SKETCH_MAX_H) throw Error('图形高度超过涂鸦板上限 ' + SKETCH_MAX_H);
    h = Math.max(minH, rh);
    if (warnings && h !== rh) warnings.push(`图形高度 ${rh} 超出安全区，已调整为 ${h}`);
  }
  return { w, h };
}

function nextUid(used, prefix) {
  let i = used.size + 1;
  while (used.has(`${prefix}${i}`)) i++;
  const id = `${prefix}${i}`;
  used.add(id);
  return id;
}

function isArtwork(shape) {
  return shape.kind === 'image' || shape.kind === 'sticker';
}

function normalizeShape(raw, usedIds, warnings, original, patch) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let kind = String(src.kind || 'rect').trim();
  // 只沿用这张纸上同一图形的素材。允许重排、移动和缩放，不给图片或贴纸补普通框的文字和色板。
  if (original || isArtwork({ kind }) || Object.hasOwn(src, 'assetId') || Object.hasOwn(src, 'art')) {
    if (!original || src.kind !== original.kind || src.id !== original.id || src.seed !== original.seed) {
      throw Error('请在涂鸦板上添加或更换图片和贴纸');
    }
    if (src.kind === 'sticker') {
      if (!validSticker(src) || src.art !== original.art || src.weight !== original.weight || src.rim !== original.rim) {
        throw Error('涂鸦板上的贴纸只可调整位置和尺寸');
      }
    } else if (src.assetId !== original.assetId ||
        Object.keys(src).some(key => !['kind', 'id', 'assetId', 'x', 'y', 'w', 'h', 'seed'].includes(key)) ||
        typeof src.id !== 'string' || !src.id || src.id.length > 80 ||
        typeof src.assetId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(src.assetId) ||
        ![src.x, src.y, src.w, src.h].every(Number.isFinite) || src.w <= 0 || src.h <= 0 ||
        (src.seed !== undefined && !Number.isFinite(src.seed))) throw Error('涂鸦板上的图片只可调整位置和尺寸');
    return { shape: { ...src }, meta: { hasX: true, hasY: true, group: null, col: null, row: null } };
  }
  if (!SKETCH_KINDS.includes(kind)) {
    if (warnings) warnings.push(`图形类型 ${kind} 不支持，已按圆角矩形 rect 处理`);
    kind = 'rect';
  }
  if (src.highlight !== undefined && typeof src.highlight !== 'boolean') throw Error('highlight 只能用 true 或 false');
  const ribbon = src.highlightColor?.toLowerCase?.();
  if (src.highlightColor !== undefined && !palette.ribbons.includes(ribbon))
    throw Error('highlightColor 请使用 status 返回的 sketchColors.ribbons 色值');
  // 改文字、颜色或外形时，原稿的半像素、窄框、旧墨色都保持原样。
  const keep = key => patch && !Object.hasOwn(patch, key) && Object.hasOwn(src, key);
  let id = patch ? patch.id : typeof src.id === 'string' && src.id.trim() ? src.id.trim().slice(0, 48) : '';
  if (!id || usedIds.has(id)) {
    id = nextUid(usedIds, 's');
  } else {
    usedIds.add(id);
  }
  // 普通圆角框的单行 Tab 分隔左右栏，包括正在填写、右栏还空着的行。
  const rawText = typeof src.text === 'string' ? src.text.replace(/\r/g, '') : '';
  const split = columns({ kind, accent: src.accent, tplRole: src.tplRole }, rawText);
  const text = keep('text') ? src.text : split ? rawText.replace(/ +$/, '') : rawText.trimEnd();
  const fontSize = keep('fontSize') && !src.size ? src.fontSize : resolveFontSize(kind, src.size, src.fontSize, warnings);
  const { w, h } = estimateShapeDims(kind, text, fontSize, keep('w') ? undefined : src.w, keep('h') ? undefined : src.h, warnings);
  const isNote = kind === 'text';
  let fill = '';
  if (isNote) {
    if (src.fill !== undefined && String(src.fill).trim() !== '' && String(src.fill).trim().toLowerCase() !== 'none') {
      if (warnings) warnings.push(`自由文字 ${id} 不使用填充色，已移除填充`);
    }
    fill = '';
  } else if (keep('fill')) {
    fill = src.fill;
  } else if (kind === 'rect' || kind === 'ellipse') {
    const defFill = DEFAULT_SHAPE_FILL[kind];
    fill = src.fill === undefined
      ? defFill
      : nearestColor(src.fill, SKETCH_FILLS, defFill, FILL_ALIASES, warnings, `图形 ${id} 填充色`);
  }
  const stroke = keep('stroke') ? src.stroke : nearestColor(
    src.stroke, SKETCH_INKS, isNote ? palette.text[0] : frameInk(kind, fill),
    INK_ALIASES, warnings, `图形 ${id} 线条颜色`,
  );
  const textColor = keep('textColor') ? src.textColor : src.textColor !== undefined
    ? nearestColor(src.textColor, SKETCH_TEXT_COLORS, isNote ? stroke : palette.text[0], TEXT_ALIASES, warnings, `图形 ${id} 文字颜色`)
    : (isNote ? nearestColor(stroke, SKETCH_TEXT_COLORS, palette.text[0], TEXT_ALIASES) : palette.text[0]);
  const rawX = Number(src.x);
  const rawY = Number(src.y);
  const hasX = src.x !== undefined && src.x !== null && Number.isFinite(rawX);
  const hasY = src.y !== undefined && src.y !== null && Number.isFinite(rawY);
  // 模板中的普通框和字仍可用命令编辑，保留分区，留待涂鸦板按当前宽度重新排。
  const grouped = typeof src.tplGroup === 'string' && /^[a-z]+-[0-9]$/.test(src.tplGroup) &&
    ((isNote && ['heading', 'hint', 'label'].includes(src.tplRole)) ||
      (kind === 'rect' && ['entry', 'add', 'step'].includes(src.tplRole)));
  return {
    shape: {
      id,
      kind,
      ...(grouped ? { tplGroup: src.tplGroup, tplRole: src.tplRole } : {}),
      ...((kind === 'ellipse' && src.accent === 'topic') || (kind === 'rect' && src.accent === 'decision') ||
        (isNote && ['heading', 'summary', 'section'].includes(src.accent))
        ? { accent: src.accent } : {}),
      ...(src.highlight !== undefined ? { highlight: src.highlight } : {}),
      ...(ribbon ? { highlightColor: ribbon } : {}),
      x: hasX ? rawX : 0,
      y: hasY ? rawY : 0,
      w: keep('w') ? src.w : w,
      h: keep('h') ? src.h : h,
      fill,
      stroke,
      textColor,
      fontSize,
      text,
      seed: Number.isSafeInteger(src.seed) && src.seed >= 0 ? src.seed : randSeed(),
    },
    meta: {
      hasX,
      hasY,
      group: typeof src.group === 'string' && src.group.trim() ? src.group.trim() : null,
      col: Number.isInteger(src.col) ? src.col : null,
      row: Number.isInteger(src.row) ? src.row : null,
    },
  };
}

function edgeLabel(value) {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, 60) : '';
}

function normalizeEdge(raw, usedIds, shapeMap, warnings) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fromId = typeof src.fromId === 'string' && src.fromId.trim() ? src.fromId.trim() : null;
  const toId = typeof src.toId === 'string' && src.toId.trim() ? src.toId.trim() : null;
  const fromShape = fromId ? shapeMap.get(fromId) : null;
  const toShape = toId ? shapeMap.get(toId) : null;
  const hasFromPos = src.fromPos && Number.isFinite(Number(src.fromPos.x)) && Number.isFinite(Number(src.fromPos.y));
  const hasToPos = src.toPos && Number.isFinite(Number(src.toPos.x)) && Number.isFinite(Number(src.toPos.y));
  if (fromId && !fromShape && !hasFromPos) {
    if (warnings) warnings.push(`箭头起点 ${fromId} 不存在，已忽略该连线`);
    return null;
  }
  if (toId && !toShape && !hasToPos) {
    if (warnings) warnings.push(`箭头终点 ${toId} 不存在，已忽略该连线`);
    return null;
  }
  if ((!fromShape && !hasFromPos) || (!toShape && !hasToPos)) {
    if (warnings) warnings.push('箭头缺少有效的起点或终点，已忽略');
    return null;
  }
  let id = typeof src.id === 'string' && src.id.trim() ? src.id.trim().slice(0, 48) : '';
  if (!id || usedIds.has(id)) id = nextUid(usedIds, 'e');
  else usedIds.add(id);

  const seed = Number.isSafeInteger(src.seed) && src.seed > 0 ? src.seed : randSeed();
  const fromPos = fromShape
    ? { x: Math.round(fromShape.x + fromShape.w / 2), y: Math.round(fromShape.y + fromShape.h / 2) }
    : { x: Math.round(Number(src.fromPos.x)), y: Math.round(Number(src.fromPos.y)) };
  const toPos = toShape
    ? { x: Math.round(toShape.x + toShape.w / 2), y: Math.round(toShape.y + toShape.h / 2) }
    : { x: Math.round(Number(src.toPos.x)), y: Math.round(Number(src.toPos.y)) };
  const p0 = fromShape ? edgeAnchorOnShape(fromShape, toPos.x, toPos.y) : fromPos;
  const p2 = toShape ? edgeAnchorOnShape(toShape, fromPos.x, fromPos.y) : toPos;
  const hasBend = Number.isFinite(Number(src.bendX)) && Number.isFinite(Number(src.bendY));
  const curve = hasBend
    ? { bx: Math.round(Number(src.bendX)), by: Math.round(Number(src.bendY)) }
    : defaultCurveOffset(p0, p2, seed);

  return {
    id,
    fromId: fromShape ? fromShape.id : null,
    toId: toShape ? toShape.id : null,
    fromPos,
    toPos,
    bendX: curve.bx,
    bendY: curve.by,
    color: nearestColor(src.color, SKETCH_INKS, '#3d3228', INK_ALIASES, warnings, `箭头 ${id} 颜色`),
    labelColor: nearestColor(src.labelColor, SKETCH_TEXT_COLORS, '#4a423b', TEXT_ALIASES, warnings, `箭头 ${id} 文字颜色`),
    labelSize: resolveFontSize('edge', src.labelSizeTier || src.size, src.labelSize, warnings),
    label: edgeLabel(src.label),
    seed,
  };
}

function normalizeStroke(raw, usedIds, warnings) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let preset = String(src.preset || 'pen-fine').trim();
  if (!SKETCH_PENS.includes(preset)) {
    if (warnings) warnings.push(`笔触 ${preset} 不支持，已改为 pen-fine`);
    preset = 'pen-fine';
  }
  const points = compactPoints(src.points);
  if (!points.length) return null;
  let id = typeof src.id === 'string' && src.id.trim() ? src.id.trim().slice(0, 48) : '';
  if (!id || usedIds.has(id)) id = nextUid(usedIds, 'st');
  else usedIds.add(id);
  return {
    id,
    preset,
    color: nearestColor(src.color, SKETCH_INKS, '#3d3228', INK_ALIASES, warnings, `笔迹 ${id} 颜色`),
    points,
  };
}

function boxesOverlap(a, b, gap = 16) {
  return !(a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y);
}

function autoLayoutShapes(shapeItems, rawEdges, direction, availableHeight) {
  const nodes = shapeItems.filter(it => it.shape.kind !== 'dashed');
  const groups = shapeItems.filter(it => it.shape.kind === 'dashed');
  if (!nodes.length && !groups.length) return;

  const nodeIds = new Set(nodes.map(it => it.shape.id));
  const dir = ['LR', 'TD', 'radial'].includes(direction) ? direction : 'LR';

  if (nodes.length) {
    if (dir === 'radial') {
      const centerIdx = Math.max(0, nodes.findIndex(it => it.shape.kind === 'ellipse'));
      const center = nodes[centerIdx].shape;
      const others = nodes.filter((_, idx) => idx !== centerIdx).map(it => it.shape);
      const maxW = others.reduce((m, s) => Math.max(m, s.w), 120);
      const maxH = others.reduce((m, s) => Math.max(m, s.h), 64);
      const rx = others.length ? Math.max(center.w / 2 + maxW / 2 + 58, others.length * 36) : 0;
      const ry = others.length ? Math.max(center.h / 2 + maxH / 2 + 48, others.length * 26) : 0;
      const cx = SAFE.left + rx + maxW / 2;
      const cy = SAFE.top + ry + maxH / 2;
      center.x = Math.round(cx - center.w / 2);
      center.y = Math.round(cy - center.h / 2);
      others.forEach((s, i) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / others.length;
        s.x = Math.round(cx + Math.cos(angle) * rx - s.w / 2);
        s.y = Math.round(cy + Math.sin(angle) * ry - s.h / 2);
      });
    } else if (nodes.every(it => it.meta.col !== null && it.meta.row !== null)) {
      const colWidths = new Map();
      const rowHeights = new Map();
      for (const it of nodes) {
        colWidths.set(it.meta.col, Math.max(colWidths.get(it.meta.col) || 0, it.shape.w));
        rowHeights.set(it.meta.row, Math.max(rowHeights.get(it.meta.row) || 0, it.shape.h));
      }
      const cols = [...colWidths.keys()].sort((a, b) => a - b);
      const rows = [...rowHeights.keys()].sort((a, b) => a - b);
      const colX = new Map();
      const rowY = new Map();
      let cx = SAFE.left;
      for (const c of cols) { colX.set(c, cx); cx += colWidths.get(c) + 56; }
      let cy = SAFE.top;
      for (const r of rows) { rowY.set(r, cy); cy += rowHeights.get(r) + 46; }
      for (const it of nodes) {
        it.shape.x = Math.round(colX.get(it.meta.col) + (colWidths.get(it.meta.col) - it.shape.w) / 2);
        it.shape.y = Math.round(rowY.get(it.meta.row) + (rowHeights.get(it.meta.row) - it.shape.h) / 2);
      }
    } else {
      const adj = new Map([...nodeIds].map(id => [id, []]));
      const indeg = new Map([...nodeIds].map(id => [id, 0]));
      const hasEdgeLabel = Array.isArray(rawEdges) && rawEdges.some(e => e && typeof e.label === 'string' && e.label.trim());
      for (const e of (Array.isArray(rawEdges) ? rawEdges : [])) {
        const f = e?.fromId, t = e?.toId;
        if (!nodeIds.has(f) || !nodeIds.has(t) || f === t) continue;
        adj.get(f).push(t);
        indeg.set(t, (indeg.get(t) || 0) + 1);
      }
      const layerOf = new Map([...nodeIds].map(id => [id, 0]));
      const queue = [];
      for (const it of nodes) if ((indeg.get(it.shape.id) || 0) === 0) queue.push(it.shape.id);
      const seen = new Set(queue);
      let head = 0;
      while (head < queue.length) {
        const u = queue[head++];
        const ul = layerOf.get(u) || 0;
        for (const v of adj.get(u)) {
          layerOf.set(v, Math.max(layerOf.get(v) || 0, ul + 1));
          const nextIn = (indeg.get(v) || 0) - 1;
          indeg.set(v, nextIn);
          if (nextIn <= 0 && !seen.has(v)) { seen.add(v); queue.push(v); }
        }
      }
      let tailLayer = Math.max(0, ...layerOf.values());
      for (const it of nodes) {
        if (!seen.has(it.shape.id)) {
          tailLayer += 1;
          layerOf.set(it.shape.id, tailLayer);
        }
      }
      const layers = new Map();
      for (const it of nodes) {
        const lv = layerOf.get(it.shape.id) || 0;
        if (!layers.has(lv)) layers.set(lv, []);
        layers.get(lv).push(it.shape);
      }
      const sortedKeys = [...layers.keys()].sort((a, b) => a - b);
      if (dir === 'TD') {
        let rowGap = hasEdgeLabel ? 64 : 52;
        // 仅自动换向时可稍微收紧行距，给箭头和线上的字留出空间。
        if (availableHeight != null && sortedKeys.length > 1) {
          const rows = sortedKeys.reduce((h, k) => h + Math.max(...layers.get(k).map(s => s.h)), 0);
          const gap = Math.floor((availableHeight - rows) / (sortedKeys.length - 1));
          rowGap = Math.min(rowGap, Math.max(hasEdgeLabel ? 40 : 28, gap));
        }
        const colGap = 44;
        const maxRowW = Math.max(...sortedKeys.map(k => {
          const arr = layers.get(k);
          return arr.reduce((sum, s) => sum + s.w, 0) + colGap * Math.max(0, arr.length - 1);
        }));
        let y = SAFE.top;
        for (const k of sortedKeys) {
          const arr = layers.get(k);
          const rowW = arr.reduce((sum, s) => sum + s.w, 0) + colGap * Math.max(0, arr.length - 1);
          const rowH = Math.max(...arr.map(s => s.h));
          let x = SAFE.left + Math.round((maxRowW - rowW) / 2);
          for (const s of arr) {
            s.x = x;
            s.y = y + Math.round((rowH - s.h) / 2);
            x += s.w + colGap;
          }
          y += rowH + rowGap;
        }
      } else {
        const colGap = hasEdgeLabel ? 84 : 68;
        const rowGap = 36;
        const maxColH = Math.max(...sortedKeys.map(k => {
          const arr = layers.get(k);
          return arr.reduce((sum, s) => sum + s.h, 0) + rowGap * Math.max(0, arr.length - 1);
        }));
        let x = SAFE.left;
        for (const k of sortedKeys) {
          const arr = layers.get(k);
          const colH = arr.reduce((sum, s) => sum + s.h, 0) + rowGap * Math.max(0, arr.length - 1);
          const colW = Math.max(...arr.map(s => s.w));
          let y = SAFE.top + Math.round((maxColH - colH) / 2);
          for (const s of arr) {
            s.x = x + Math.round((colW - s.w) / 2);
            s.y = y;
            y += s.h + rowGap;
          }
          x += colW + colGap;
        }
      }
    }
  }

  // 虚线分组框：包住显式声明 group 的成员，无成员则顺放在下方/右侧。
  const placedGroups = [];
  for (const gIt of groups) {
    const g = gIt.shape;
    const members = nodes.filter(it => it.meta.group === g.id).map(it => it.shape);
    if (members.length) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const m of members) {
        minX = Math.min(minX, m.x);
        minY = Math.min(minY, m.y);
        maxX = Math.max(maxX, m.x + m.w);
        maxY = Math.max(maxY, m.y + m.h);
      }
      g.x = Math.round(minX - 22);
      g.y = Math.round(minY - 44);
      g.w = Math.max(g.w, Math.round(maxX - minX + 44));
      g.h = Math.max(g.h, Math.round(maxY - minY + 66));
      for (const prev of placedGroups) {
        if (boxesOverlap(g, prev, 18)) {
          const dx = Math.round(prev.x + prev.w + 24 - g.x);
          g.x += dx;
          for (const m of members) m.x += dx;
        }
      }
      placedGroups.push(g);
    } else {
      const occupied = [...nodes.map(it => it.shape), ...placedGroups];
      const maxY = occupied.reduce((m, b) => Math.max(m, b.y + b.h), SAFE.top - 24);
      g.x = SAFE.left;
      g.y = Math.round(maxY + 24);
      placedGroups.push(g);
    }
  }
}

function contentBounds(shapes, strokes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.w);
    maxY = Math.max(maxY, s.y + s.h);
  }
  for (const st of strokes) {
    for (const [px, py] of st.points || []) {
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function shiftAll(shapes, edges, strokes, dx, dy) {
  if (!dx && !dy) return;
  for (const s of shapes) { s.x = Math.round(s.x + dx); s.y = Math.round(s.y + dy); }
  for (const e of edges) {
    if (e.fromPos) { e.fromPos.x = Math.round(e.fromPos.x + dx); e.fromPos.y = Math.round(e.fromPos.y + dy); }
    if (e.toPos) { e.toPos.x = Math.round(e.toPos.x + dx); e.toPos.y = Math.round(e.toPos.y + dy); }
  }
  for (const st of strokes) {
    st.points = st.points.map(([x, y, p]) => [Math.round((x + dx) * 10) / 10, Math.round((y + dy) * 10) / 10, p]);
  }
}

// 只量实际内容与文具留白。已续出的空纸仍留在正文，不计入这次外框排版。
function fittedSketchHeight(body) {
  const sheet = JSON.parse(body);
  if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.shapes))
    throw Error('涂鸦板内容异常，无法调整外框');
  return canvasHeight({ ...sheet, canvasHeight: undefined });
}

// 面板只摆可见外框。长纸在正文里记录逻辑高度，移动、删去底部组件时不自动裁掉留白。
function extendCanvas(sheet, visibleHeight, requested, previousHeight) {
  const bottom = canvasBottom(sheet);
  if (bottom > SKETCH_MAX_H || requested > SKETCH_MAX_H) throw Error('涂鸦板高度不能超过 ' + SKETCH_MAX_H);
  if (requested !== undefined) {
    if (requested < (sheet.canvasHeight ?? previousHeight) && requested < bottom)
      throw Error('缩短后会裁掉已有内容，请先上移底部组件或笔迹');
    delete sheet.canvasHeight;
    if (requested > visibleHeight) sheet.canvasHeight = requested;
  }
  const height = canvasHeight(sheet, visibleHeight);
  if (height > visibleHeight) sheet.canvasHeight = height;
  return height;
}

function serializeSketch(sheet, previous) {
  // 整板更新、增量更新都只沿用原星。新建与复制不从输入认领别的板的星。
  if (previous?.starNote) sheet.starNote = previous.starNote;
  // 样例原文只从原板继承，不能让一处改字把其余样例变成用户记录。
  if (previous) {
    for (const [list, field] of [['shapes', 'sampleText'], ['edges', 'sampleLabel']]) {
      const samples = new Map(previous[list].filter(s => typeof s[field] === 'string').map(s => [s.id, s[field]]));
      for (const item of sheet[list]) {
        if (!isArtwork(item) && samples.has(item.id)) item[field] = samples.get(item.id);
      }
    }
  }
  const body = JSON.stringify(sheet);
  if (body.length > SKETCH_SAVE_MAX) throw Error('涂鸦板内容或笔迹太多，请精简或拆成两张');
  return body;
}

// 与小镇共用铺纸尺寸和等比适配，已保存的手账不随窗口变化。
function buildCard(src, options) {
  if (Object.keys(src).some(key => !['edits', 'autoCarry', 'skipReview'].includes(key)))
    throw Error('模板用 edits 按编号改字，不能同时传入自由排版内容');
  const { edits = {} } = src;
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw Error('edits 应为编号和文字组成的对象');
  if (options.title !== undefined && Object.hasOwn(edits, 'main')) throw Error('标题只用 --title 或 edits.main 其中一种');
  const original = makeCard({
    kind: options.template, day: options.day, n: options.sections, locale: options.locale,
    edits: options.title === undefined ? edits : { ...edits, main: options.title },
  });
  const card = fitPaper(original, options.room, options.visibleHeight);
  const sheet = JSON.parse(card.body);
  for (const key of ['autoCarry', 'skipReview']) {
    if ((options[key] ?? src[key]) === true) sheet[key] = true;
  }
  const body = serializeSketch(sheet);
  const warnings = [];
  if (card !== original) warnings.push(`模板已等比适配到 ${card.width}×${card.height} 的涂鸦板`);
  return { body, sheet, width: card.width, height: card.height, warnings };
}

function buildSketch(rawSpec = {}, options = {}) {
  const warnings = [];
  const src = rawSpec && typeof rawSpec === 'object' ? rawSpec : {};
  if (options.template !== undefined) return buildCard(src, options);
  if (Object.hasOwn(src, 'edits')) throw Error('edits 只用于 sketch create --template，改已有涂鸦板请用 sketch patch');
  if (Object.hasOwn(src, 'align')) throw Error('局部对齐请用 sketch patch');
  const prev = options.previous ? parseSketch(options.previous) : null;
  const title = cleanTitle(options.title ?? src.title, prev?.title);

  // 只对本次传入的元素排版和抽点。原手绘可能贴着纸边，不能因改标题或重排框而挪动。
  const keepShapes = prev && !Array.isArray(src.shapes) && options.layout !== 'auto';
  const keepEdges = keepShapes && !Array.isArray(src.edges);
  const keepStrokes = prev && !Array.isArray(src.strokes);
  const rawShapes = Array.isArray(src.shapes) ? src.shapes : (options.layout === 'auto' && prev ? prev.shapes : []);
  const rawEdges = Array.isArray(src.edges) ? src.edges : (prev?.edges || []);
  const rawStrokes = Array.isArray(src.strokes) ? src.strokes : [];

  // 预留原图编号，防止普通图形自动取号时占用。整图更新漏传的图片和贴纸仍保留原叠放顺序。
  const artwork = new Map((prev?.shapes || []).filter(isArtwork).map(s => [s.id, s]));
  const usedShapeIds = new Set(artwork.keys());
  const shapeItems = rawShapes.map(s => {
    const original = artwork.get(s?.id);
    if (original) artwork.delete(original.id);
    return normalizeShape(s, usedShapeIds, warnings, original);
  });
  if (!keepShapes && artwork.size) {
    prev.shapes.forEach((s, i) => {
      if (artwork.get(s.id) === s) shapeItems.splice(i, 0, normalizeShape(s, usedShapeIds, warnings, s));
    });
  }
  const layoutMode = options.layout;
  const contentNodes = shapeItems.filter(it => it.shape.kind !== 'dashed');
  const needsAuto = layoutMode === 'auto'
    || (layoutMode !== 'none' && (contentNodes.some(it => !it.meta.hasX || !it.meta.hasY) || shapeItems.some(it => it.shape.kind === 'dashed' && (!it.meta.hasX || !it.meta.hasY))));

  const maxW = Math.min(SKETCH_MAX_W, Math.max(SKETCH_MIN_W, Number(options.room) || SKETCH_MAX_W));
  const fixedW = Number.isFinite(Number(options.width))
    ? Math.max(SKETCH_MIN_W, Math.min(maxW, Math.round(Number(options.width)))) : null;
  const requested = options.height == null ? undefined : Math.max(SKETCH_MIN_H, Math.round(options.height));
  let shapes = shapeItems.map(it => it.shape);
  if (needsAuto) {
    // 只有纯自动流程可以换向。按真实框宽和工具栏留白判断，不用步数猜。
    const canTurn = src.direction == null && rawEdges.length > 0
      && rawEdges.every(e => e?.fromId && e.toId)
      && !rawStrokes.length && !(keepStrokes && prev.strokes.length)
      && shapeItems.every(({ meta }) => !meta.hasX && !meta.hasY && meta.col == null && meta.row == null);
    const availableW = (fixedW ?? maxW) - SAFE.left - SAFE.right;
    // 仅用户显式指定的短纸会约束自动换向，沿用的旧外框不应挡住长流程向下接续。
    const availableH = (requested ?? SKETCH_MAX_H) - SAFE.top - SAFE.bottom;
    // 横排会撑大虚线分组框，试排前保留它的原始大小。
    const groups = canTurn && shapeItems.map(it => it.shape.kind === 'dashed' ? { ...it.shape } : null);
    autoLayoutShapes(shapeItems, rawEdges, src.direction);
    if (canTurn && contentBounds(shapes, [])?.w > availableW) {
      const vertical = shapeItems.map((it, i) => ({ meta: it.meta, shape: groups[i] || { ...it.shape } }));
      autoLayoutShapes(vertical, rawEdges, 'TD', availableH);
      const candidate = vertical.map(it => it.shape);
      const bounds = contentBounds(candidate, []);
      if (bounds.w <= availableW && bounds.h <= availableH) shapes = candidate;
    }
  }

  const shapeMap = new Map((keepShapes ? prev.shapes : shapes).map(s => [s.id, s]));

  const usedStrokeIds = new Set();
  const strokes = rawStrokes.map(st => normalizeStroke(st, usedStrokeIds, warnings)).filter(Boolean);

  let totalDx = 0, totalDy = 0;
  // 先保证所有内容至少落在安全区左上之内，再估画布大小并在画布内柔和居中。
  const initialBox = contentBounds(shapes, strokes);
  if (initialBox) {
    const preDx = initialBox.minX < SAFE.left ? SAFE.left - initialBox.minX : 0;
    const preDy = initialBox.minY < SAFE.top ? SAFE.top - initialBox.minY : 0;
    if (preDx || preDy) {
      shiftAll(shapes, [], strokes, preDx, preDy);
      totalDx += preDx;
      totalDy += preDy;
    }
  }

  const box = contentBounds(shapes, strokes);
  let width = fixedW ?? Math.min(maxW, Math.max(640, box ? Math.ceil(box.w + SAFE.left + SAFE.right) : 640));
  const naturalH = requested ?? options.previousHeight ?? Math.max(420, box ? Math.ceil(box.maxY + SAFE.bottom) : 420);
  let height = naturalH > SKETCH_MAX_VISIBLE_H
    ? options.previousHeight ?? paperSize(672, 716, maxW, options.visibleHeight).height
    : naturalH;

  if (!prev && !shapes.length && !strokes.length && !rawEdges.length && options.width == null && options.height == null) {
    ({ width, height } = paperSize(672, 716, maxW, options.visibleHeight));
  }
  if (warnings && Number.isFinite(Number(options.width)) && width !== Math.round(Number(options.width))) {
    warnings.push(`涂鸦板宽度 ${options.width} 超出范围，已调整为 ${width}`);
  }
  if (requested !== undefined && requested !== Math.round(options.height)) {
    warnings.push(`涂鸦板高度 ${options.height} 超出范围，已调整为 ${requested}`);
  }

  if (box) {
    const availW = Math.max(100, width - SAFE.left - SAFE.right);
    const availH = Math.max(100, height - SAFE.top - SAFE.bottom);
    if (needsAuto && box.w > availW) {
      warnings.push('自动排版超出涂鸦板安全区，请调整纸张尺寸、方向或拆成两张');
    }
    const targetMinX = SAFE.left + Math.max(0, Math.round((availW - box.w) / 2));
    const targetMinY = SAFE.top + Math.max(0, Math.round((availH - box.h) / 2));
    const dx = needsAuto ? targetMinX - box.minX : Math.min(0, width - SAFE.right - box.maxX);
    // 手工坐标按长纸绝对位置保留。自动布局在第一屏开始，超出时往下续纸。
    const dy = needsAuto ? targetMinY - box.minY : 0;
    if (dx || dy) {
      shiftAll(shapes, [], strokes, dx, dy);
      totalDx += dx;
      totalDy += dy;
    }
    const clampedBox = contentBounds(shapes, strokes);
    if (clampedBox && (clampedBox.minX < SAFE.left || clampedBox.minY < SAFE.top)) {
      const fixDx = Math.max(0, SAFE.left - clampedBox.minX);
      const fixDy = Math.max(0, SAFE.top - clampedBox.minY);
      shiftAll(shapes, [], strokes, fixDx, fixDy);
      totalDx += fixDx;
      totalDy += fixDy;
    }
  }

  // 在最终位置确定后再规范化箭头，确保 bendX/bendY 与 pos 精确对齐；自由端点同步应用整体平移。
  const usedEdgeIds = new Set();
  const edges = keepEdges ? prev.edges : rawEdges.map(rawEdge => {
    let e = rawEdge;
    if (e && typeof e === 'object' && (totalDx || totalDy) && (e.fromPos || e.toPos)) {
      e = {
        ...e,
        ...(e.fromPos && !e.fromId ? { fromPos: { x: Number(e.fromPos.x) + totalDx, y: Number(e.fromPos.y) + totalDy } } : {}),
        ...(e.toPos && !e.toId ? { toPos: { x: Number(e.toPos.x) + totalDx, y: Number(e.toPos.y) + totalDy } } : {}),
      };
    }
    return normalizeEdge(e, usedEdgeIds, shapeMap, warnings);
  }).filter(Boolean);

  const autoCarry = typeof options.autoCarry === 'boolean'
    ? options.autoCarry
    : (typeof src.autoCarry === 'boolean' ? src.autoCarry : !!prev?.autoCarry);
  const skipReview = typeof options.skipReview === 'boolean'
    ? options.skipReview
    : (typeof src.skipReview === 'boolean' ? src.skipReview : !!prev?.skipReview);
  const sheet = {
    kind: 'sketch', v: 1, title, shapes: keepShapes ? prev.shapes : shapes,
    edges, strokes: keepStrokes ? prev.strokes : strokes,
    ...(autoCarry ? { autoCarry: true } : {}),
    ...(skipReview ? { skipReview: true } : {}),
  };
  if (prev?.canvasHeight) sheet.canvasHeight = prev.canvasHeight;
  extendCanvas(sheet, height, requested, options.previousHeight);
  return { body: serializeSketch(sheet, prev), sheet, width, height, warnings };
}

function placeAddedShape(shape, shapes, group, { width = 640 }) {
  // 先接在右侧，接不下再沿已有框的下边找空位，给分组标题和边线留白。
  const left = SAFE.left + (group ? 22 : 0);
  const top = SAFE.top + (group ? 44 : 0);
  const right = width - SAFE.right - (group ? 22 : 0);
  const bottom = SKETCH_MAX_H - (group ? 22 : 0);
  if (shape.y + shape.h > bottom) throw Error('新增图形超出涂鸦板高度上限 ' + SKETCH_MAX_H);
  if (shape.x >= left && shape.y >= top && shape.x + shape.w <= right) return;
  const nodes = shapes.filter(s => s.kind !== 'dashed').sort((a, b) => a.x - b.x);
  const nextX = nodes.reduce((x, s) => Math.max(x, Math.ceil(s.x + s.w + 32)), left);
  if (nextX + shape.w <= right && top + shape.h <= bottom) return { x: nextX, y: top };
  const rows = new Set([top, ...nodes.map(s => Math.ceil(s.y + s.h + 16))]);
  for (const y of [...rows].sort((a, b) => a - b)) {
    if (y < top || y + shape.h > bottom) continue;
    let x = left;
    for (const s of nodes) {
      if (boxesOverlap({ x, y, w: shape.w, h: shape.h }, s)) x = Math.ceil(s.x + s.w + 16);
    }
    if (x + shape.w <= right) return { x, y };
  }
  throw Error('当前涂鸦板放不下新增图形，请缩小图形或另建一张');
}

// 只移动点名的组件。连线按端点编号跟随，手绘笔迹和自由端点原地保留。
function alignShapes(shapeMap, spec) {
  const { ids, mode } = spec ?? {};
  if (!['left', 'right', 'top', 'bottom', 'centerX', 'centerY', 'spaceX', 'spaceY'].includes(mode))
    throw Error('align.mode 应为 left、right、top、bottom、centerX、centerY、spaceX 或 spaceY');
  const space = mode === 'spaceX' || mode === 'spaceY';
  const min = space ? 3 : 2;
  if (!Array.isArray(ids) || ids.length < min || new Set(ids).size !== ids.length)
    throw Error(`align.ids 至少需要 ${min} 个不同的组件编号，不要重复`);
  const [axis, size] = ['left', 'right', 'centerX', 'spaceX'].includes(mode) ? ['x', 'w'] : ['y', 'h'];
  const items = ids.map(id => {
    const s = shapeMap.get(id);
    if (typeof id !== 'string' || !id || !s || !Number.isFinite(s[axis]) || !Number.isFinite(s[size]) || s[size] <= 0)
      throw Error('align.ids 里有找不到或尺寸不完整的组件');
    return s;
  });
  if (space) {
    items.sort((a, b) => a[axis] - b[axis]);
    const first = items[0], last = items.at(-1);
    const room = last[axis] + last[size] - first[axis] - items.reduce((sum, s) => sum + s[size], 0);
    if (room < 0) throw Error('首尾之间放不下这些组件，请先把两端拉开');
    const gap = room / (items.length - 1);
    let next = first[axis] + first[size] + gap;
    for (const s of items.slice(1, -1)) {
      s[axis] = next;
      next += s[size] + gap;
    }
    return;
  }
  const start = Math.min(...items.map(s => s[axis]));
  const end = Math.max(...items.map(s => s[axis] + s[size]));
  for (const s of items) {
    if (mode === 'left' || mode === 'top') s[axis] = start;
    else if (mode === 'right' || mode === 'bottom') s[axis] = end - s[size];
    else s[axis] = (start + end - s[size]) / 2;
  }
}

function applySketchPatch(existingRaw, patchSpec = {}, placement = {}, options = {}) {
  const warnings = [];
  const current = parseSketch(existingRaw);
  const src = patchSpec && typeof patchSpec === 'object' ? patchSpec : {};
  if (Object.hasOwn(src, 'edits')) throw Error('改已有涂鸦板请用 updateShapes 或 updateEdges');
  const autoCarry = typeof options.autoCarry === 'boolean'
    ? options.autoCarry
    : (typeof src.autoCarry === 'boolean' ? src.autoCarry : !!current.autoCarry);
  const skipReview = typeof options.skipReview === 'boolean'
    ? options.skipReview
    : (typeof src.skipReview === 'boolean' ? src.skipReview : !!current.skipReview);
  const sheet = {
    kind: 'sketch',
    v: 1,
    title: src.title !== undefined ? cleanTitle(src.title, current.title) : current.title,
    shapes: current.shapes.map(s => ({ ...s })),
    edges: current.edges.map(e => ({ ...e, fromPos: e.fromPos ? { ...e.fromPos } : undefined, toPos: e.toPos ? { ...e.toPos } : undefined })),
    strokes: current.strokes.map(st => ({ ...st, points: (st.points || []).map(p => [...p]) })),
    ...(autoCarry ? { autoCarry: true } : {}),
    ...(skipReview ? { skipReview: true } : {}),
  };

  if (Array.isArray(src.removeShapes) && src.removeShapes.length) {
    const rm = new Set(src.removeShapes.map(String));
    sheet.shapes = sheet.shapes.filter(s => !rm.has(s.id));
    sheet.edges = sheet.edges.filter(e => !rm.has(e.fromId) && !rm.has(e.toId));
  }
  if (Array.isArray(src.updateShapes)) {
    const usedIds = new Set(sheet.shapes.map(s => s.id));
    for (const patch of src.updateShapes) {
      if (!patch || typeof patch !== 'object' || !patch.id) continue;
      const idx = sheet.shapes.findIndex(s => s.id === patch.id);
      if (idx === -1) { warnings.push(`未找到要修改的图形 ${patch.id}`); continue; }
      const original = sheet.shapes[idx];
      const merged = { ...original, ...patch };
      if (patch.highlightColor !== undefined && patch.highlight === undefined) merged.highlight = true;
      const tempIds = new Set([...usedIds]);
      tempIds.delete(merged.id);
      const { shape } = normalizeShape(merged, tempIds, warnings, isArtwork(original) ? original : null, patch);
      if (!isArtwork(original) && shape.kind !== 'text' && !Object.hasOwn(patch, 'stroke') &&
          original.stroke === frameInk(original.kind, original.fill)) shape.stroke = frameInk(shape.kind, shape.fill);
      sheet.shapes[idx] = shape;
    }
  }
  if (Array.isArray(src.addShapes)) {
    const usedIds = new Set(sheet.shapes.map(s => s.id));
    for (const rawAdd of src.addShapes) {
      const { shape, meta } = normalizeShape(rawAdd, usedIds, warnings);
      const grp = meta.group && sheet.shapes.find(s => s.id === meta.group && s.kind === 'dashed');
      const point = placeAddedShape(shape, sheet.shapes, grp, placement);
      if (point) {
        if (meta.hasX && meta.hasY) warnings.push(`新增图形 ${shape.id} 超出纸面安全区，已另找空位`);
        Object.assign(shape, point);
      }
      sheet.shapes.push(shape);
      if (grp) {
        const right = Math.max(grp.x + grp.w, shape.x + shape.w + 22);
        const bottom = Math.max(grp.y + grp.h, shape.y + shape.h + 22);
        grp.x = Math.min(grp.x, shape.x - 22);
        grp.y = Math.min(grp.y, shape.y - 44);
        grp.w = right - grp.x;
        grp.h = bottom - grp.y;
      }
    }
  }

  if (Array.isArray(src.removeEdges) && src.removeEdges.length) {
    const rm = new Set(src.removeEdges.map(String));
    sheet.edges = sheet.edges.filter(e => !rm.has(e.id));
  }
  const shapeMap = new Map(sheet.shapes.map(s => [s.id, s]));
  if (src.align !== undefined) alignShapes(shapeMap, src.align);
  if (Array.isArray(src.updateEdges)) {
    const usedIds = new Set(sheet.edges.map(e => e.id));
    for (const patch of src.updateEdges) {
      if (!patch || typeof patch !== 'object' || !patch.id) continue;
      const idx = sheet.edges.findIndex(e => e.id === patch.id);
      if (idx === -1) { warnings.push(`未找到要修改的箭头 ${patch.id}`); continue; }
      if (typeof patch.label === 'string' && Object.keys(patch).every(k => k === 'id' || k === 'label')) {
        sheet.edges[idx].label = edgeLabel(patch.label);
        continue;
      }
      const tempIds = new Set([...usedIds]);
      tempIds.delete(patch.id);
      const nextEdge = normalizeEdge({ ...sheet.edges[idx], ...patch }, tempIds, shapeMap, warnings);
      if (nextEdge) sheet.edges[idx] = nextEdge;
    }
  }
  if (Array.isArray(src.addEdges)) {
    const usedIds = new Set(sheet.edges.map(e => e.id));
    for (const rawEdge of src.addEdges) {
      const edge = normalizeEdge(rawEdge, usedIds, shapeMap, warnings);
      if (edge) sheet.edges.push(edge);
    }
  }

  if (src.clearStrokes === true) {
    sheet.strokes = [];
  } else if (Array.isArray(src.removeStrokes) && src.removeStrokes.length) {
    const rm = new Set(src.removeStrokes.map(String));
    sheet.strokes = sheet.strokes.filter(st => !rm.has(st.id));
  }
  if (Array.isArray(src.addStrokes)) {
    const usedIds = new Set(sheet.strokes.map(st => st.id));
    for (const rawSt of src.addStrokes) {
      const st = normalizeStroke(rawSt, usedIds, warnings);
      if (st) sheet.strokes.push(st);
    }
  }

  if (current.canvasHeight) sheet.canvasHeight = current.canvasHeight;
  extendCanvas(sheet, placement.height ?? 420);
  return { body: serializeSketch(sheet, current), sheet, warnings };
}

module.exports = {
  validSticker,
  USER_ART,
  isArtwork,
  SKETCH_FILLS,
  SKETCH_INKS,
  SKETCH_TEXT_COLORS,
  SKETCH_PENS,
  SKETCH_KINDS,
  SKETCH_SIZE_TIERS,
  SKETCH_MIN_W,
  SKETCH_MAX_W,
  SKETCH_MIN_H,
  SKETCH_MAX_H,
  SKETCH_MAX_VISIBLE_H,
  fittedSketchHeight,
  canvasHeight,
  extendCanvas,
  SKETCH_SAVE_MAX,
  SAFE,
  nearestColor,
  parseSketch,
  summarizeSketch,
  sketchSearchText,
  compactPoints,
  edgeAnchorOnShape,
  defaultCurveOffset,
  buildSketch,
  applySketchPatch,
};
