// 模板展开后就是普通涂鸦板。排版只认图形上的分区和用途，用户另画的框、连线和笔迹不参与重排。
(() => {
  'use strict';

  const presets = {
    week: ['我的一周计划', ['周一', '周二', '周三', '周四', '周五', '周六', '周日', '随手记']],
    schedule: ['我的一天', ['清晨', '上午', '中午', '下午', '傍晚', '睡前']],
    list: ['分类清单', ['要买的', '要带的', '要确认的']],
    ledger: ['随手记账', ['收入', '支出']],
    journal: ['日记回顾', ['今天发生了什么', '当时的心情', '想记住的事']],
    cards: ['灵感卡片', ['想去的地方', '想尝的味道', '想一起做的事', '想画下来的景色']],
    grid: ['我的分区', ['第 1 格', '第 2 格', '第 3 格', '第 4 格']],
    quadrant: ['四象限', ['重要又紧急', '重要不紧急', '紧急不重要', '不紧急也不重要']],
    flow: ['流程图', ['开始', '满足条件吗？', '处理方式一', '处理方式二', '结束']],
  };
  const colors = ['#dfead6', '#fff0ad', '#dcecf4', '#fce2c4'];
  const tint = i => i === 7 ? '#e4dff3' : colors[i % colors.length];
  const seed = () => Math.floor(Math.random() * 2147483639) + 1;
  const id = () => globalThis.crypto.randomUUID();
  const chars = new Intl.Segmenter('zh', { granularity: 'grapheme' });
  const paperWidth = w => Math.max(460, Math.min(1080, Math.floor(w) || 960));
  // 画板、板内、模板和熊 CLI 共用图案编号。旧手账中的三只熊仍能原样打开和移动。
  const STICKER_ART = new Set([
    'notepair', 'you-flight', 'you-write', 'origami', 'spark', 'star', 'moon', 'sunrise', 'breeze',
    'day-page', 'day-box', 'post', 'tulip', 'ink', 'flight', 'daisy', 'bird-1', 'cloud', 'sun-1', 'smile-2', 'bird-2',
    'arrow-lift', 'arrow-fold', 'arrow-drop', 'arrow-loop', 'arrow-anchor', 'arrow-swoop', 'arrow-rise', 'arrow-curl', 'arrow-arrival', 'arrow-pathway',
    'arrow-left', 'arrow-up', 'arrow-right', 'arrow-down', 'arrow-up-left', 'arrow-up-right', 'arrow-down-left', 'arrow-down-right',
    'bear-pencil', 'stamp-bear', 'bear-sitting',
  ]);
  const sheets = typeof module === 'object' && module.exports ? require('./sticker-sheets.js') : globalThis.StickerSheets || [];
  const sheetIndex = new Map(sheets.map(item => [item.art, item]));
  const sheetSticker = art => sheetIndex.get(art);
  const legacyArt = [...STICKER_ART];
  for (const item of sheets) STICKER_ART.add(item.art);
  const stickerArt = Object.freeze([...STICKER_ART]);
  const retiredArt = new Set(['bear-pencil', 'stamp-bear', 'bear-sitting']);
  // 和内置图片的固有比例一致。换图、拖角、CLI 摆放不再给长字标留一整块方形的点击区。
  const stickerRatios = {
    'notepair': 868 / 264, 'you-flight': 1293 / 1217, 'you-write': 1254 / 1254,
    'origami': 360 / 300, 'spark': 222 / 195, 'star': 234 / 225,
    'moon': 288 / 264, 'sunrise': 330 / 213, 'breeze': 180 / 186,
    'day-page': 264 / 240, 'day-box': 264 / 240, 'post': 492 / 234,
    'ink': 270 / 108, 'flight': 642 / 252, 'arrow-lift': 519 / 300,
    'arrow-fold': 309 / 381, 'arrow-drop': 255 / 471, 'arrow-loop': 510 / 321,
    'arrow-anchor': 312 / 285, 'arrow-swoop': 336 / 240, 'arrow-rise': 672 / 768,
    'arrow-curl': 471 / 333, 'arrow-arrival': 540 / 204, 'arrow-pathway': 264 / 162,
  };
  for (const item of sheets) stickerRatios[item.art] = item.w / item.h;
  const newStickerArt = art => Object.hasOwn(stickerRatios, art);
  function stickerChoices(paperExtras, stickerSheets = true) {
    if (paperExtras !== false && stickerSheets && sheets.length) return sheets.map(item => item.art);
    return legacyArt.filter(art => !retiredArt.has(art) && (paperExtras !== false || !newStickerArt(art)));
  }
  function stickerSize(art, size) {
    const ratio = newStickerArt(art) ? stickerRatios[art] : 1;
    return { w: Math.round(size * Math.min(1, ratio)), h: Math.round(size / Math.max(1, ratio)) };
  }
  const USER_ART = /^u-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const STICKER_FIELDS = new Set(['kind', 'id', 'art', 'x', 'y', 'w', 'h', 'weight', 'rim', 'seed']);

  // 收藏、纸内和画板共用校验。只有画板上的贴纸携带版本，存储时再核对本人的贴纸库。
  function validSticker(s, library, board = false) {
    return s?.kind === 'sticker' && typeof s.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s.id) &&
      typeof s.art === 'string' && (STICKER_ART.has(s.art) || (USER_ART.test(s.art) &&
        (library === undefined || library.some(item => item.art === s.art)))) &&
      [s.x, s.y, s.w, s.h].every(Number.isFinite) && s.w > 0 && s.h > 0 &&
      [0, 3, 6].includes(s.weight) && typeof s.rim === 'string' && /^#[0-9a-f]{6}$/i.test(s.rim) &&
      Number.isSafeInteger(s.seed) && s.seed >= 0 &&
      (!board || (Number.isSafeInteger(s.version) && s.version > 0)) &&
      Object.keys(s).every(key => STICKER_FIELDS.has(key) || (board && key === 'version'));
  }

  function short(value, fallback) {
    if (typeof value !== 'string') return fallback;
    let result = '';
    for (const { segment } of chars.segment(value.trim().replace(/\s+/g, ' '))) {
      if (result.length + segment.length > 24) break;
      result += segment;
    }
    return result || fallback;
  }

  function dateHint(kind, day) {
    if (!['week', 'journal', 'schedule', 'ledger'].includes(kind)) return '';
    const now = new Date();
    let date = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) {
      date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    }
    const stamp = () => (date.getUTCMonth() + 1) + ' 月 ' + date.getUTCDate() + ' 日';
    if (kind !== 'week') return stamp() + '  ·  星期' + '日一二三四五六'[date.getUTCDay()];
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const monday = stamp();
    date.setUTCDate(date.getUTCDate() + 6);
    return monday + ' — ' + stamp();
  }

  // 只在渲染时折行。编辑框、原文检索和再次换纸宽都能拿到作者原本写下的换行。
  function measure(s) {
    const source = String(s.text || '').split('\n');
    const pad = s.tplRole === 'entry' ? 44 : s.tplRole === 'step' ? 26 : 12;
    let room = s.w - pad;
    if (s.accent === 'decision') {
      // 单行可以用到菱形中部最宽处，多行时给靠近上下尖角的文字留白。
      room = source.length === 1 && source[0].length * s.fontSize <= s.w * .68 ? s.w * .68 : room / 2;
    }
    const rows = [];
    let widest = 0;
    for (const paragraph of source) {
      let row = '', length = 0;
      for (const { segment } of chars.segment(paragraph)) {
        const narrow = /^[a-z0-9 .,:\-]$/.test(segment) && !/[mw]/.test(segment);
        const next = (narrow ? .66 : 1) * s.fontSize;
        if (row && length + next > room) {
          rows.push(row);
          widest = Math.max(widest, length);
          row = '';
          length = 0;
        }
        row += segment;
        length += next;
      }
      rows.push(row);
      widest = Math.max(widest, length);
    }
    const lineH = Math.round(s.fontSize * (s.kind === 'text' ? 1.38 : 1.34));
    return { rows, width: Math.ceil(widest) + pad, height: rows.length * lineH };
  }

  function lines(shape) {
    return shape.tplRole ? measure(shape).rows : String(shape.text || '').split('\n');
  }

  function shape(tplGroup, tplRole, text, fontSize, fill = '') {
    const box = ['step', 'entry', 'add'].includes(tplRole);
    const accent = { heading: 'heading', label: 'section', hint: 'summary' }[tplRole];
    return { id: id(), kind: box ? 'rect' : 'text', tplGroup, tplRole, text, fontSize, fill,
      ...(accent ? { accent } : {}), stroke: '#6f5a43', textColor: tplRole === 'hint' ? '#4a423b' : '#2a2420', seed: seed() };
  }

  function placeholder(kind, count, i) {
    if (kind === 'flow' && count !== 5) return '第 ' + (i + 1) + ' 步';
    return presets[kind][1][i] || '第 ' + (i + 1) + ' 格';
  }

  function create(spec, width) {
    const kind = spec?.kind;
    if (kind === 'favorite') return copyFavorite(spec);
    if (!Object.hasOwn(presets, kind)) throw Error('请选择涂鸦板模板');
    const [name, defaults] = presets[kind];
    const title = short(spec?.title, name);
    const custom = Array.isArray(spec?.labels) ? spec.labels : [];
    const count = custom.length >= 2 && kind !== 'week' && kind !== 'quadrant' ? Math.min(9, custom.length) : defaults.length;
    const labels = Array.from({ length: count }, (_, i) => short(custom[i], placeholder(kind, count, i)));
    const head = kind + '-0';
    const sticker = { kind: 'sticker', id: 'tpl-bear-' + id(), art: 'bear-pencil', w: 72, h: 72,
      weight: 6, rim: '#ffffff', seed: seed() };
    const shapes = [shape(head, 'heading', title, 33), sticker];
    const hint = dateHint(kind, spec?.day);
    if (hint) shapes.push(shape(head, 'hint', hint, 15));
    const edges = [];
    const nodes = labels.map((name, i) => {
      const group = kind + '-' + (i + 1);
      const node = kind === 'flow' ? shape(group, 'step', name, 18, tint(i)) : shape(group, 'label', name, 21);
      shapes.push(node);
      return node;
    });
    if (kind === 'flow') {
      const arrow = (a, b, label = '') => edges.push({ id: id(), fromId: nodes[a].id, toId: nodes[b].id,
        label, labelSize: 15, color: '#6f5a43', seed: seed(), bendX: 0, bendY: 0 });
      if (nodes.length === 5) {
        Object.assign(nodes[1], { accent: 'decision', fill: '#e4dff3' });
        arrow(0, 1);
        arrow(1, 2, '是');
        arrow(1, 3, '否');
        arrow(2, 4);
        arrow(3, 4);
      } else {
        for (let i = 1; i < nodes.length; i++) arrow(i - 1, i);
      }
    }
    return JSON.stringify(reflow({ kind: 'sketch', v: 1, title, shapes, edges, strokes: [] }, width));
  }

  function read(body) {
    let sheet = body;
    if (typeof body === 'string') {
      try { sheet = JSON.parse(body); } catch { return null; }
    }
    return Array.isArray(sheet?.shapes) ? sheet : null;
  }

  function groups(shapes) {
    const lanes = new Map();
    let kind;
    for (const s of shapes) {
      if (!s?.tplRole || typeof s.tplGroup !== 'string') continue;
      const match = /^([a-z]+)-([0-9])$/.exec(s.tplGroup);
      if (!match || !Object.hasOwn(presets, match[1])) continue;
      kind ||= match[1];
      if (match[1] !== kind) continue;
      if (!lanes.has(s.tplGroup)) lanes.set(s.tplGroup, []);
      lanes.get(s.tplGroup).push(s);
    }
    const head = lanes.get(kind + '-0') || [];
    lanes.delete(kind + '-0');
    return { kind, head, lanes: [...lanes.keys()].sort().map(key => lanes.get(key)) };
  }

  function header(shapes, head, width, pad) {
    const sticker = shapes.find(s => s.kind === 'sticker' && typeof s.id === 'string' && s.id.startsWith('tpl-bear-'));
    const left = sticker ? sticker.w + 14 : 0;
    const texts = head.filter(s => s.tplRole === 'heading' || s.tplRole === 'hint');
    // 宽度变化时跟随页眉居中。若熊已经被人挪开，后续添条目不再把它吸回标题旁。
    const oldH = texts.reduce((n, s) => n + s.h, 0);
    const moved = sticker && Number.isFinite(sticker.x) && (sticker.x + left !== texts[0]?.x ||
      sticker.y !== 48 + Math.max(0, Math.round((oldH - sticker.h) / 2)));
    let textW = 0, textH = 0;
    for (const s of texts) {
      s.w = width - 2 * pad - left;
      const size = measure(s);
      s.w = Math.max(40, Math.min(s.w, size.width));
      s.h = Math.max(24, size.height);
      s.y = textH;
      textH += s.h;
      textW = Math.max(textW, s.w);
    }
    const h = Math.max(textH, sticker?.h || 0);
    const x = Math.round((width - textW - left) / 2);
    const y = 48;
    if (sticker && !moved) Object.assign(sticker, { x, y: y + Math.round((h - sticker.h) / 2) });
    for (const s of texts) {
      s.x = x + left;
      s.y += y + Math.round((h - textH) / 2);
    }
    return y + h + (h ? 24 : 0);
  }

  function laneColumns(kind, count, width) {
    if (kind === 'journal' || count <= 1) return 1;
    if (count === 2 || count === 4 || width < 600) return 2;
    if (count === 7 || count === 8) return width >= 760 ? 4 : 2;
    return 3;
  }

  function sections(sheet, kind, lanes, width, pad, y) {
    const cols = laneColumns(kind, lanes.length, width);
    const gap = width < 600 ? 16 : width < 860 ? 20 : 26;
    const w = Math.floor((width - 2 * pad - (cols - 1) * gap) / cols);
    for (let start = 0; start < lanes.length; start += cols) {
      const row = lanes.slice(start, start + cols);
      let top = y;
      row.forEach((lane, column) => {
        const label = lane.find(s => s.tplRole === 'label');
        if (!label) return;
        Object.assign(label, { x: pad + column * (w + gap), y, w });
        label.h = Math.max(24, measure(label).height);
        top = Math.max(top, y + label.h + 9);
      });
      // 同行的首条对齐，下一排让开本行最高的一列。每组末尾只有一个真正的空输入位。
      let bottom = top;
      row.forEach((lane, column) => {
        const x = pad + column * (w + gap);
        const fill = tint(start + column);
        let pos = top, add;
        for (const s of lane) {
          if (s.tplRole === 'add' && !s.text) {
            if (add) sheet.shapes.splice(sheet.shapes.indexOf(s), 1);
            else add = s;
            continue;
          }
          if (s.tplRole !== 'entry' && s.tplRole !== 'add') continue;
          Object.assign(s, { tplRole: 'entry', x, y: pos, w });
          s.h = Math.max(43, measure(s).height + 20);
          pos += s.h + 9;
        }
        if (!add) {
          add = shape(lane[0].tplGroup, 'add', '', 16, fill);
          sheet.shapes.push(add);
        }
        Object.assign(add, { x, y: pos, w, h: 40 });
        bottom = Math.max(bottom, pos + add.h);
      });
      y = bottom + (width < 600 ? 26 : 38);
    }
  }

  // 五步模板含一处分支与合流。其他步数按连续主线折返，用户仍可自由改字、移动和重新牵线。
  function flow(lanes, width, pad, y) {
    const nodes = lanes.flat().filter(s => s.tplRole === 'step');
    const branch = nodes.length === 5 && nodes[1].accent === 'decision';
    const wide = branch && width >= 820;
    const cols = branch ? (wide ? 4 : 2) : Math.min(nodes.length, width < 660 ? 2 : 3);
    const gap = wide ? 66 : 50;
    const w = Math.min(228, Math.floor((width - pad * 2 - gap * (cols - 1)) / cols));
    const left = Math.floor((width - w * cols - gap * (cols - 1)) / 2);
    for (const node of nodes) {
      node.w = node.accent === 'decision' ? Math.max(164, w) : w;
      const h = measure(node).height;
      node.h = node.accent === 'decision' ? Math.max(92, 2 * h + 36) : Math.max(56, h + 28);
    }
    if (wide) {
      const col = [0, 1, 2, 2, 3];
      const h = Math.max(...nodes.map(s => s.h), nodes[2].h + nodes[3].h + gap);
      nodes.forEach((s, i) => {
        s.x = left + col[i] * (w + gap) + Math.floor((w - s.w) / 2);
        s.y = y + (i === 2 ? 0 : i === 3 ? h - s.h : Math.floor((h - s.h) / 2));
      });
      return;
    }
    const rows = [];
    if (branch) rows.push([nodes[0]], [nodes[1]], nodes.slice(2, 4), [nodes[4]]);
    else for (let i = 0; i < nodes.length; i += cols) rows.push(nodes.slice(i, i + cols));
    rows.forEach((row, i) => {
      const h = Math.max(...row.map(s => s.h));
      row.forEach((s, j) => {
        const column = !branch && i % 2 ? cols - j - 1 : j;
        s.x = branch && row.length === 1 ? Math.floor((width - w) / 2) : left + column * (w + gap);
        s.y = y + Math.floor((h - s.h) / 2);
      });
      y += h + gap;
    });
  }

  function reflow(body, width) {
    const original = read(body);
    if (!original) return body;
    const sheet = { ...original, shapes: original.shapes.map(s => ({ ...s })) };
    const { kind, head, lanes } = groups(sheet.shapes);
    if (!kind) return body;
    const w = paperWidth(width);
    const pad = Math.max(28, Math.round(w / 24));
    const y = header(sheet.shapes, head, w, pad);
    if (kind === 'flow') flow(lanes, w, pad, y);
    else sections(sheet, kind, lanes, w, pad, y);
    return typeof body === 'string' ? JSON.stringify(sheet) : sheet;
  }

  // 纸张在面板里的外框和里面可书写的高度分开。坐标始终按原始像素计算。
  const canvasMaxHeight = 20_000;
  function canvasBottom(body) {
    const sheet = read(body);
    if (!sheet) return 0;
    let bottom = 0;
    for (const s of sheet.shapes) if (Number.isFinite(s?.y + s?.h)) bottom = Math.max(bottom, s.y + s.h);
    if (sheet.edges?.length) {
      const centers = new Map(sheet.shapes.map(s => [s.id, s.y + s.h / 2]));
      for (const edge of sheet.edges) {
        const start = centers.get(edge.fromId) ?? edge.fromPos?.y ?? 0;
        const end = centers.get(edge.toId) ?? edge.toPos?.y ?? 0;
        bottom = Math.max(bottom, Math.max(start, end) + Math.max(0, edge.bendY || 0) / 2);
      }
    }
    for (const stroke of sheet.strokes || []) {
      for (const point of stroke.points || []) if (Number.isFinite(point[1])) bottom = Math.max(bottom, point[1]);
    }
    return Math.ceil(bottom);
  }

  function height(body) {
    const sheet = read(body);
    return sheet ? canvasBottom(sheet) + 88 : 0;
  }

  function canvasHeight(body, visibleHeight) {
    const sheet = read(body);
    const declared = Number.isSafeInteger(sheet?.canvasHeight) ? sheet.canvasHeight : 0;
    const visible = Number.isFinite(visibleHeight) ? Math.ceil(visibleHeight) : 0;
    const padding = sheet?.shapes.some(s => s?.tplRole) ? 88 : 64;
    return Math.min(canvasMaxHeight, Math.max(280, visible, declared, canvasBottom(sheet) + padding));
  }

  const BODY_LIMIT = 190_000;
  const validId = s => typeof s === 'string' && !!s.trim() && s.length <= 80;
  const color = s => s === undefined || s === '' || (typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s));
  const optional = (value, type) => value === undefined || typeof value === type;
  const number = n => Number.isFinite(n) && Number.isSafeInteger(Math.round(n));
  const pos = p => number(p?.x) && number(p?.y);
  const fields = (item, keys) => Object.keys(item).every(k => keys.includes(k));
  const sized = n => n === undefined || (number(n) && n > 0 && n <= 72);
  const seeded = n => n === undefined || (Number.isSafeInteger(n) && n >= 0);

  function validShape(s) {
    if (s.kind === 'sticker') return validSticker(s);
    if (!['text', 'rect', 'ellipse', 'dashed'].includes(s.kind) || !pos(s) ||
        !number(s.w) || !number(s.h) || s.w <= 0 || s.h <= 0 || !optional(s.text, 'string') ||
        ![s.stroke, s.fill, s.textColor].every(color) || !sized(s.fontSize) || !seeded(s.seed) ||
        !optional(s.accent, 'string') || !optional(s.sampleText, 'string') || !optional(s.highlight, 'boolean') ||
        (s.highlightColor !== undefined && !palette.ribbons.includes(s.highlightColor))) return false;
    if (s.tplRole !== undefined || s.tplGroup !== undefined) {
      if (typeof s.tplGroup !== 'string' || !/^[a-z]+-[0-9]$/.test(s.tplGroup) ||
          !['heading', 'hint', 'label', 'entry', 'add', 'step'].includes(s.tplRole) || !s.fontSize) return false;
    }
    return fields(s, ['id', 'kind', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'textColor', 'fontSize', 'text',
      'seed', 'accent', 'tplGroup', 'tplRole', 'sampleText', 'highlight', 'highlightColor']);
  }

  function validEdge(e, ids) {
    const endpoint = (key, point) => (point == null || (pos(point) && fields(point, ['x', 'y']))) &&
      (key == null || key === '' ? !!point : ids.has(key));
    return e && validId(e.id) && endpoint(e.fromId, e.fromPos) && endpoint(e.toId, e.toPos) &&
      [e.bendX, e.bendY].every(n => n === undefined || number(n)) && optional(e.label, 'string') &&
      color(e.color) && color(e.labelColor) && sized(e.labelSize) && seeded(e.seed) && optional(e.sampleLabel, 'string') &&
      fields(e, ['id', 'fromId', 'toId', 'fromPos', 'toPos', 'bendX', 'bendY', 'label', 'color', 'labelColor', 'labelSize', 'seed', 'sampleLabel']);
  }

  function validStroke(s) {
    return s && validId(s.id) && ['pen-fine', 'pen-marker', 'pen-crayon'].includes(s.preset) &&
      color(s.color) && Array.isArray(s.points) && s.points.length > 0 && s.points.every(p =>
        Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(number)) &&
      fields(s, ['id', 'preset', 'color', 'points']);
  }

  // 收藏完整的可编辑作品。照片只属于原板，连着照片的箭头也不带入收藏。
  function favorite(body, width = 640, boardHeight = 420) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    if (!raw || raw.length > BODY_LIMIT || !number(width) || !number(boardHeight) || width <= 0 || boardHeight <= 0) return null;
    const sheet = read(raw);
    if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.edges) || !Array.isArray(sheet.strokes) ||
        !optional(sheet.title, 'string')) return null;
    const shapes = [], photos = new Set(), ids = new Set();
    for (const s of sheet.shapes) {
      if (!validId(s?.id) || ids.has(s.id)) return null;
      ids.add(s.id);
      if (s.kind === 'image') photos.add(s.id);
      else if (validShape(s)) shapes.push(s);
      else return null;
    }
    const edges = sheet.edges.filter(e => !photos.has(e?.fromId) && !photos.has(e?.toId));
    const strokes = sheet.strokes;
    if (!shapes.length && !edges.length && !strokes.length) return null;
    if (!edges.every(e => validEdge(e, ids)) || !strokes.every(validStroke) ||
        [edges, strokes].some(items => new Set(items.map(item => item.id)).size !== items.length)) return null;
    const title = short(sheet.title === '草图纸' ? '' : sheet.title, '涂鸦板');
    const snapshot = JSON.stringify({ kind: 'sketch', v: 1, title, shapes, edges, strokes,
      ...(Number.isSafeInteger(sheet.canvasHeight) && sheet.canvasHeight > 0
        ? { canvasHeight: Math.min(canvasMaxHeight, sheet.canvasHeight) } : {}) });
    if (snapshot.length > BODY_LIMIT) return null;
    return { kind: 'favorite', title, body: snapshot, width, height: boardHeight };
  }

  // 收藏再铺、复制时保留模板贴纸的来源，随机部分仍逐张重发。
  function copyStickerId(sticker) {
    const prefix = sticker.id.startsWith('tpl-bear-') ? 'tpl-bear-' :
      sticker.id.startsWith('you-' + sticker.art + '-') ? 'you-' + sticker.art + '-' : '';
    return prefix + id();
  }

  function copyFavorite(spec) {
    const source = typeof spec.body === 'string' && favorite(spec.body, spec.width, spec.height);
    if (!source) throw Error('收藏的涂鸦板没有完整保存');
    const sheet = JSON.parse(source.body);
    sheet.title = short(spec.title, sheet.title);
    // 坐标、尺寸与笔迹原样保留。贴纸可能单独抽到同一天的画板，需要独立编号。
    const moved = new Map();
    for (const sticker of sheet.shapes) {
      if (sticker.kind !== 'sticker') continue;
      const next = copyStickerId(sticker);
      moved.set(sticker.id, next);
      sticker.id = next;
    }
    for (const edge of sheet.edges) {
      if (moved.has(edge.fromId)) edge.fromId = moved.get(edge.fromId);
      if (moved.has(edge.toId)) edge.toId = moved.get(edge.toId);
    }
    const body = JSON.stringify(sheet);
    if (body.length > BODY_LIMIT) throw Error('这张涂鸦板内容太多，请精简后再收藏');
    return body;
  }

  const palette = {
    ribbons: ['#ffce46', '#a4ce91', '#94c8e8', '#c6afe5', '#f5b28b'],
    text: ['#3d3228', '#884a36', '#35546a', '#395f4d', '#5d5069', '#b88414', '#ffffff'],
    ink: ['#3d3228', '#a46950', '#658095', '#63836c', '#81708d', '#e9b935'],
    fill: ['', '#fffefa', '#fff0ad', '#dfead6', '#dcecf4', '#e4dff3', '#fce2c4'],
  };
  const frameInk = (kind, fill) => kind === 'dashed' ? '#998571' : fill === '#fffefa' ? '#756452' : '#554534';
  const highlighted = s => s.highlight ?? (s.highlightColor != null || s.accent === 'heading' || s.accent === 'section');
  const canSplit = s => s.kind === 'rect' && !s.tplRole && s.accent !== 'decision';
  function columns(s, text = s.text) {
    if (!canSplit(s) || !text || /[\r\n]/.test(text)) return null;
    const parts = text.split('\t');
    return parts.length === 2 ? parts.map(part => part.trim()) : null;
  }

  // 只接管一次 Tab。已有分栏时可跳到右栏，再按一次正常移焦。
  function splitAtCaret(event, field, shape) {
    if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
        event.isComposing || event.keyCode === 229 || !canSplit(shape) || field.value.includes('\n')) return;
    const i = field.value.indexOf('\t');
    if (i >= 0 && field.selectionStart > i) return;
    event.preventDefault();
    event.stopPropagation();
    if (i >= 0) field.setSelectionRange(i + 1, i + 1);
    else field.setRangeText('\t', field.selectionEnd, field.selectionEnd, 'end');
  }

  // 只在抽新纸、铺新模板时适配可见区域。之后改变窗口不会重写手账。
  function paperSize(width, height, room, visible) {
    const maxW = Math.max(460, Math.floor(room || Infinity));
    const maxH = Math.max(280, Math.floor((visible || Infinity) - 40));
    const scale = Math.min(1, maxW / width, maxH / height);
    return { width: Math.max(460, Math.round(width * scale)), height: Math.max(280, Math.round(height * scale)) };
  }

  // 仅新抽的空白板采用横向平板比例。模板用各自的画幅，打开旧板不重新套尺寸。
  function blankSize(room, visible) {
    return paperSize(960, 720, room, visible);
  }

  function fitPaper(paper, room, visible) {
    const { width, height } = paperSize(paper.width, paper.height, room, visible);
    if (width === paper.width && height === paper.height) return paper;
    const sheet = JSON.parse(paper.body);
    // 小屏也给标题和文具条留出空间。各组件、笔迹和连线做同一次等比变换。
    const scale = Math.min(width / paper.width, height / paper.height, (height - 100) / Math.max(1, paper.height - 100));
    const dx = (width - paper.width * scale) / 2;
    const dy = (height - paper.height * scale) * .4;
    const px = n => Math.round(n * 100) / 100;
    const x = n => px(n * scale + dx), y = n => px(n * scale + dy);
    for (const s of sheet.shapes) {
      s.x = x(s.x); s.y = y(s.y);
      s.w = px(s.w * scale); s.h = px(s.h * scale);
      if (s.kind !== 'image' && s.kind !== 'sticker')
        s.fontSize = px((s.fontSize || (s.kind === 'text' ? 21 : s.kind === 'dashed' ? 16 : 18)) * scale);
    }
    for (const e of sheet.edges) {
      for (const p of [e.fromPos, e.toPos]) if (p) { p.x = x(p.x); p.y = y(p.y); }
      for (const key of ['bendX', 'bendY', 'labelSize']) if (e[key]) e[key] = px(e[key] * scale);
    }
    for (const st of sheet.strokes) for (const p of st.points) { p[0] = x(p[0]); p[1] = y(p[1]); }
    return { width, height, body: JSON.stringify(sheet) };
  }
  const api = { create, reflow, height, canvasBottom, canvasHeight, canvasMaxHeight, favorite, copyStickerId, lines,
    palette, frameInk, highlighted, canSplit, columns, splitAtCaret, paperSize, blankSize, fitPaper,
    stickerArt, newStickerArt, stickerChoices, stickerSize, sheetSticker };
  if (typeof window !== 'undefined') window.DoodleTemplates = api;
  if (typeof module === 'object' && module.exports) module.exports = { ...api, validSticker, USER_ART };
})();
