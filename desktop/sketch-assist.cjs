// 只取当前纸上的文字和连线，手绘笔迹、坐标、贴纸和图片留在本地。
const { randomInt, randomUUID } = require('node:crypto');
const { buildSketch, isArtwork, edgeAnchorOnShape, SAFE, SKETCH_MIN_W, SKETCH_MAX_W, SKETCH_MAX_H } = require('./pen-sketch.cjs');

function sketchOutline(paper) {
  const artwork = new Set(paper.shapes.filter(isArtwork).map(s => s.id));
  return {
    title: paper.title,
    shapes: paper.shapes.filter(s => !artwork.has(s.id)).map(({ id, text }) => ({ id, text: text || '' })),
    edges: paper.edges.filter(e => !artwork.has(e.fromId) && !artwork.has(e.toId)).map(({ fromId, toId, label }) => ({ fromId: fromId || null, toId: toId || null, label: label || '' })),
  };
}

const PALE = ['#dfead6', '#fff0ad', '#dcecf4', '#fce2c4'];
const BEARS = ['bear-pencil', 'stamp-bear', 'bear-sitting'];
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// 框和字一起量。小赖一个汉字占一格，西文窄些。按行平分，避免最后只剩一个字或拆开表情。
function letterWidth(ch) {
  if (/^[a-z0-9 .,:\-]$/.test(ch)) return /[mw]/.test(ch) ? .94 : .66;
  return 1;
}

function wrap(text, limit) {
  const chars = Array.from(graphemes.segment(text), part => part.segment);
  const lines = [];
  let units = chars.reduce((n, ch) => n + letterWidth(ch), 0);
  let longest = 0;
  while (chars.length) {
    const target = units / Math.max(1, Math.ceil(units / limit));
    let line = '', len = 0;
    while (chars.length) {
      const next = letterWidth(chars[0]);
      if (line && (len + next > limit || len >= target - .001)) break;
      line += chars.shift();
      len += next;
    }
    units -= len;
    lines.push(line);
    longest = Math.max(longest, len);
  }
  return { lines, longest };
}

// 熊贴纸和文字合在一起居中。长标题先稍微收字号，再和说明各自平分成行。
function paperHeader(title, summary, width, roomHeight) {
  const wide = width >= 840, narrow = width < 580;
  for (const compact of [false, true]) {
    const size = compact ? 48 : wide ? 100 : narrow ? 60 : 76;
    const gap = compact || narrow ? 12 : 18;
    const space = width - SAFE.left - SAFE.right - size - gap - 12;
    const note = (accent, text, fontSize, textColor) => {
      const { lines, longest } = wrap(text, space / fontSize);
      return { kind: 'text', id: accent, accent, text: lines.join('\n'), textColor, fontSize,
        w: Math.max(40, Math.ceil(longest * fontSize) + 12), h: Math.max(24, lines.length * Math.round(fontSize * 1.38)) };
    };
    const units = Array.from(title).reduce((n, ch) => n + letterWidth(ch), 0);
    const headingSize = compact ? 22 : Math.min(wide ? 48 : narrow ? 30 : 36, Math.max(24, Math.floor(space / units)));
    const heading = note('heading', title, headingSize, '#2a2420');
    const caption = summary && note('summary', summary, compact ? 13 : wide ? 19 : narrow ? 15 : 16, '#4a423b');
    const textH = heading.h + (caption ? caption.h + 4 : 0);
    const h = Math.max(size, textH);
    const below = Math.min(roomHeight - h, compact ? 18 : wide ? 82 : narrow ? 30 : 46);
    if (below < 16) continue;
    const x = Math.floor((width - size - gap - Math.max(heading.w, caption?.w || 0)) / 2);
    const sticker = { kind: 'sticker', id: randomUUID(), art: BEARS[randomInt(BEARS.length)],
      x, y: Math.floor((h - size) / 2), w: size, h: size, weight: 6, rim: '#ffffff', seed: randomInt(2 ** 31) };
    heading.x = x + size + gap;
    heading.y = Math.floor((h - textH) / 2);
    if (caption) {
      caption.x = heading.x;
      caption.y = heading.y + heading.h + 4;
    }
    return { texts: caption ? [heading, caption] : [heading], sticker, height: h + below };
  }
  return null;
}

function card(text, i, graph, small, maxWidth) {
  const topic = i === graph.focus, decision = graph.decisions.has(i);
  const aside = graph.loose.includes(i);
  const fontSize = (small ? 15 : 18) + (topic ? 5 : decision || aside ? -1 : 0);
  const pad = topic ? 64 : decision ? 24 : small ? 24 : 32;
  const scale = decision ? (text.length > 6 ? 1.9 : 1.6) : 1;
  const limit = Math.min(decision ? 6 : 9, (maxWidth - pad) / (fontSize * scale));
  const { lines, longest } = wrap(text, limit);
  const min = topic ? (small ? 130 : 164) : decision ? 126 : small ? 92 : 106;
  const w = Math.max(min, Math.ceil(longest * fontSize * scale + pad));
  const h = Math.round(fontSize * 1.34) * lines.length + (topic ? 60 : decision ? 66 + 12 * (lines.length - 1) : small ? 26 : 30);
  let fill = '';
  if (decision) fill = '#e4dff3';
  else if (!topic) {
    if (aside) fill = '#fff0ad';
    else if (graph.radial || !graph.active.length) fill = PALE[graph.others.indexOf(i) % PALE.length];
    else if (!graph.incoming[i].length) fill = '#dcecf4';
    else if (!graph.outgoing[i].length) fill = '#dfead6';
    else if (graph.incoming[i].length === 1 && graph.decisions.has(graph.incoming[i][0])) fill = '#fce2c4';
  }
  return {
    id: 's' + i, kind: topic ? 'ellipse' : 'rect', text: lines.join('\n'), w, h, fill, fontSize,
    stroke: aside ? '#6f5a43' : '#3d3228',
    ...(topic || decision ? { accent: topic ? 'topic' : 'decision' } : {}),
  };
}

function readGraph({ nodes, edges, focus, decisions }) {
  const ids = nodes.map((_, i) => i);
  const incoming = ids.map(() => []), outgoing = ids.map(() => []);
  for (const { from, to } of edges) {
    incoming[to].push(from);
    outgoing[from].push(to);
  }
  const active = ids.filter(i => incoming[i].length || outgoing[i].length);
  const loose = edges.length ? ids.filter(i => !active.includes(i)) : [];
  // 旧版提示词没有标记。问句、是非两条出路仍能看出条件，普通并列分支不画成判断。
  const questions = new Set(ids.filter(i => {
    if (outgoing[i].length < 2) return false;
    if (Array.isArray(decisions) && decisions.includes(i) || /[?？]$/.test(nodes[i])) return true;
    const labels = edges.filter(e => e.from === i).map(e => e.label.toLowerCase());
    return (labels.includes('是') && labels.includes('否')) || (labels.includes('yes') && labels.includes('no'));
  }));
  // 同一主旨连向所有分支时，分支之间还可以有自己的关联。
  const hub = active.find(i => !incoming[i].length && outgoing[i].length >= 2 && outgoing[i].length === active.length - 1);
  const main = ids.includes(focus) ? focus : hub;
  const topic = questions.has(main) ? undefined : main;
  const radial = topic !== undefined && (topic === hub || !edges.length);
  const others = (edges.length ? active : ids).filter(i => i !== topic);
  return { incoming, outgoing, active, loose, decisions: questions, focus: topic, radial, others };
}

// 条件的一条路只多做一步又汇入主线时，把这一步挪到判断旁，主线不用跟着拐弯。
function flowLayers({ incoming, outgoing, active }) {
  const branch = active.find(i => incoming[i].length === 1 && outgoing[i].length === 1 &&
    outgoing[incoming[i][0]].length === 2 && outgoing[incoming[i][0]].includes(outgoing[i][0]));
  const rest = new Set(active.filter(i => i !== branch));
  const layers = [];
  while (rest.size) {
    const next = [...rest].filter(i => !incoming[i].some(n => rest.has(n)));
    if (!next.length) next.push(rest.values().next().value); // 有回路时按原稿顺序接下去。
    layers.push(next);
    for (const id of next) rest.delete(id);
  }
  const align = branch !== undefined && layers.every(layer => layer.length === 1);
  if (branch !== undefined) layers.find(layer => layer.includes(incoming[branch][0])).push(branch);
  return { layers, align };
}

function rows(ids, count) {
  const result = [];
  for (let i = 0; i < ids.length; i += count) result.push(ids.slice(i, i + count));
  return result;
}

// 同一层居中对齐。横向按列，纵向按行，独立纸条用较小的行距排在主图下方。
function placeBands(shapes, bands, horizontal, gap, spacing, align = false) {
  const size = horizontal ? 'w' : 'h', cross = horizontal ? 'h' : 'w';
  const first = horizontal ? 'x' : 'y', second = horizontal ? 'y' : 'x';
  const groups = bands.map(band => band.map(id => shapes[id]));
  const spans = groups.map((group, i) => group.reduce((n, s) => n + s[cross], 0) + spacing[i] * (group.length - 1));
  const mid = align ? Math.max(...groups.map(group => group[0][cross])) / 2 : Math.max(...spans) / 2;
  let pos = 0;
  groups.forEach((group, i) => {
    const depth = Math.max(...group.map(s => s[size]));
    let offset = mid - (align ? group[0][cross] : spans[i]) / 2;
    for (const shape of group) {
      shape[first] = Math.round(pos + (depth - shape[size]) / 2);
      shape[second] = Math.round(offset);
      offset += shape[cross] + spacing[i];
    }
    pos += depth + gap[i];
  });
}

function labelWidth(label, fs) {
  return Math.max(36, label.length * fs * .95 + 14);
}

function layouts(graph, room) {
  const plans = [];
  const { others, focus, loose, active, radial } = graph;
  const columns = room < 520 ? 2 : 3;
  if (radial && others.length >= 2) {
    if (others.length === 2) plans.push({ bands: [[others[0]], [focus], [others[1]]], horizontal: true });
    const half = Math.ceil(others.length / 2);
    plans.push({ bands: [others.slice(0, half), [focus], others.slice(half)], radial: true });
  } else if (!active.length) {
    const items = focus === undefined ? others : [focus, ...others];
    plans.push({ bands: rows(items, items.length === 4 ? 2 : columns), notes: true });
  }
  if (active.length) {
    const { layers, align } = flowLayers(graph);
    plans.push({ bands: layers, horizontal: true, align });
    if (layers.length >= 4 && (align || layers.every(group => group.length === 1))) {
      const turns = rows(layers.flat(), Math.min(columns, Math.ceil(active.length / 2)));
      plans.push({ bands: turns.map((row, i) => i % 2 ? row.reverse() : row), snake: true });
    }
    plans.push({ bands: layers, align });
    // 多分支加长标签在窄纸上左右挤不下时，试着逐行摆放，仍保留每一条原箭头。
    if (layers.length < active.length) plans.push({ bands: layers.flat().map(i => [i]) });
  }
  return plans.map(plan => ({ ...plan, notesBelow: rows(loose, 2) }));
}

function position(frame, graph, plan, room, density) {
  const { bands, horizontal, align, radial, notes, snake, notesBelow } = plan;
  const small = density !== 'normal', tight = density === 'tight';
  const labelSize = small ? 12 : 15;
  const gapX = ids => Math.max(small ? 46 : 56, ...frame.edges.filter(e => ids.includes(e.from) && e.label &&
    (horizontal ? !ids.includes(e.to) : ids.includes(e.to)))
    .map(e => Math.ceil(labelWidth(e.label, labelSize)) + 42));
  const labelGap = bands.length < 5 && frame.edges.some(e => e.label.length > 6) ? 104 : tight ? 50 : 70;
  const gapY = row => frame.edges.some(e => e.label && (row.includes(e.from) || (radial && row.includes(e.to))))
    ? labelGap : radial ? 48 : 54;
  const crossGap = notes ? 32 : snake || align ? Math.max(...bands.map(gapX)) : 38;
  const shapes = frame.nodes.map((text, i) => {
    // 放射图的长标注排不开时改左右两列。先给标签留位，余下的宽度主旨略多。
    if (small && horizontal && graph.radial && graph.others.length >= 3 && !graph.loose.includes(i)) {
      const free = room - gapX([graph.focus]);
      return card(text.trim(), i, graph, small, free * (i === graph.focus ? .58 : .42));
    }
    const count = graph.loose.includes(i) ? Math.min(2, graph.loose.length) : horizontal ? 1 : bands.find(row => row.includes(i)).length;
    const space = room - (graph.loose.includes(i) ? 30 : crossGap) * (count - 1);
    const cell = graph.decisions.has(i) ? space - (count - 1) * (small ? 92 : 106) : space / count;
    return card(text.trim(), i, graph, small, Math.max(cell, 90));
  });
  // 标题和长说明挤不下时，收窄框的上下留白，仍保留字号和完整的文字。
  if (tight) for (const s of shapes) s.h = Math.max(40, s.h - 16);
  const gaps = bands.map(row => horizontal ? gapX(row) : notes ? 34 : gapY(row));
  const spacing = bands.map(row => {
    if (horizontal) return align ? gapY(row) : 40;
    if (!radial || row.length !== 2) return crossGap;
    return Math.min(190, room - shapes[row[0]].w - shapes[row[1]].w);
  });
  placeBands(shapes, bands, horizontal, gaps, spacing, align);
  if (notesBelow.length) {
    const main = graph.active.map(i => shapes[i]);
    const y = Math.max(...main.map(s => s.y + s.h)) + 52;
    const w = Math.max(...main.map(s => s.x + s.w));
    placeBands(shapes, notesBelow, false, notesBelow.map(() => 22), notesBelow.map(() => 30));
    const cards = graph.loose.map(i => shapes[i]);
    const dx = Math.min(28, Math.round((w - Math.max(...cards.map(s => s.x + s.w))) / 2));
    for (const s of cards) { s.x += dx; s.y += y; }
  }
  // 宽纸上横排的长主线连同节点、标签一起放大，连线仍按最终的框边重新计算。
  if (!small && horizontal && !graph.radial) {
    const span = bounds(shapes).w;
    const scale = Math.min(1.2, (room - 40) / span);
    if (span > 660 && scale > 1) {
      for (const s of shapes) {
        for (const key of ['x', 'y', 'w', 'h', 'fontSize']) s[key] = Math.round(s[key] * scale);
      }
      return { shapes, labelSize: Math.round(labelSize * scale) };
    }
  }
  return { shapes, labelSize };
}

function overlaps(a, b, pad) {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

function inside(s, point) {
  const x = Math.abs(2 * (point.x - s.x) / s.w - 1), y = Math.abs(2 * (point.y - s.y) / s.h - 1);
  if (s.accent === 'decision') return x + y <= 1;
  return s.kind === 'ellipse' ? x * x + y * y <= 1 : x <= 1 && y <= 1;
}

function bounds(boxes) {
  const x = Math.floor(Math.min(...boxes.map(b => b.x))), y = Math.floor(Math.min(...boxes.map(b => b.y)));
  return { x, y, w: Math.ceil(Math.max(...boxes.map(b => b.x + b.w))) - x,
    h: Math.ceil(Math.max(...boxes.map(b => b.y + b.h))) - y };
}

// 沿用画板上可拖动的二次曲线。短箭头只略弯，跳过中间一步或回指时，试另一侧或绕远一点。
function connect(edges, shapes, labelSize, room) {
  const boxes = [...shapes], arrows = [], paths = [];
  const fits = box => box.w <= room && box.h <= SKETCH_MAX_H - SAFE.top - SAFE.bottom;
  let area = bounds(boxes);
  if (!fits(area)) return null;
  for (const { from, to, label } of edges) {
    const a = shapes[from], b = shapes[to];
    const p = edgeAnchorOnShape(a, b.x + b.w / 2, b.y + b.h / 2);
    const q = edgeAnchorOnShape(b, a.x + a.w / 2, a.y + a.h / 2);
    const dx = q.x - p.x, dy = q.y - p.y, length = Math.hypot(dx, dy);
    const obstacles = boxes.filter(box => box !== a && box !== b);
    const bend = edges.some(e => e.from === to && e.to === from) ? 48 : Math.min(22, length * .12);
    let found = false;
    const candidates = [bend, -bend, 46, -46, 82, -82, 134, -134, 206, -206, 298, -298, 380, -380];
    for (const offset of candidates) {
      // 跨行的长标签可向左右让位，弯曲时不把标签推向上下两个框。
      const lateral = label.length > 4 && Math.abs(offset) >= 46 && Math.abs(dy) > 32;
      const bendX = lateral ? offset : Math.round(-dy * offset / length);
      const bendY = lateral ? 0 : Math.round(dx * offset / length);
      const point = t => ({ x: p.x + dx * t + 2 * t * (1 - t) * bendX,
        y: p.y + dy * t + 2 * t * (1 - t) * bendY, w: 0, h: 0 });
      const mid = point(.5);
      const w = labelWidth(label, labelSize), h = Math.round(labelSize * 1.45);
      const tag = { x: mid.x - w / 2, y: mid.y - h / 2, w, h };
      if (label && (boxes.some(box => overlaps(tag, box, 5)) || overlaps(tag, { ...q, w: 0, h: 0 }, 13) ||
        paths.some(pt => overlaps(tag, pt, 4)))) continue;
      const points = Array.from({ length: 49 }, (_, n) => point(n / 48));
      if (points.some(pt => inside(a, pt) || inside(b, pt) || obstacles.some(box => overlaps(pt, box, 8)))) continue;
      const next = bounds([area, ...points, ...(label ? [tag] : [])]);
      if (!fits(next)) continue;
      area = next;
      paths.push(...points);
      if (label) boxes.push(tag);
      arrows.push({ fromId: a.id, toId: b.id, bendX, bendY, label, labelSize, color: '#6f5a43' });
      found = true;
      break;
    }
    if (!found) return null;
  }
  return { arrows, area };
}

function assemblePaper(title, shapes, edges, header, width, height) {
  const { sheet } = buildSketch({ title, shapes: [...shapes, ...header.texts], edges }, { layout: 'none', width, height });
  // 预览与落笔共用本地挑选的贴纸，模型不能指定素材。
  sheet.shapes.push(header.sticker);
  return { body: JSON.stringify(sheet), width, height };
}

// 日常版式使用普通可编辑的框和文字。分组、时间按行与内容配对，落笔时不再依赖模型。
function dailyPaper(frame, available, title, summary) {
  const { nodes, layout, labels } = frame;
  const ledger = layout === 'ledger', table = layout === 'schedule' || ledger;
  const grouped = layout === 'list' || layout === 'week';
  if (layout !== 'cards' && (!Array.isArray(labels) || labels.length !== nodes.length ||
      labels.some(s => typeof s !== 'string' || s.length > 12 || /[\u0000-\u001f]/.test(s) || (!table && !s.trim())))) return null;
  const groups = grouped ? [...new Set(labels)] : [];
  if (groups.length > (layout === 'week' ? 7 : 3)) return null;
  const width = Math.min(available, table || layout === 'journal' || groups.length === 1 ? 680 : 820);
  const inner = width - SAFE.left - SAFE.right;
  const inset = width < 580 ? 4 : 18;
  const span = inner - 2 * inset, left = SAFE.left + inset;
  const narrow = width < 580;
  for (const small of [false, true]) {
    const shapes = [];
    const font = small ? 14 : narrow ? 16 : 18;
    const cell = (id, text, x, w, fill, size = font) => {
      const lines = wrap(text, (w - 26) / size).lines;
      const h = Math.max(small ? 40 : 44, lines.length * Math.round(size * 1.34) + (small ? 12 : 18));
      return { id, text: lines.join('\n'), kind: 'rect', x, w, h, fill, stroke: '#6f5a43', fontSize: size };
    };
    if (table) {
      const gap = narrow ? 9 : 12;
      const labelWidth = Math.round(span * .30);
      let y = 0;
      nodes.forEach((node, i) => {
        const label = cell('label' + i, labels[i], ledger ? left + span - labelWidth : left,
          labelWidth, ledger ? '#dfead6' : PALE[Math.floor(i * PALE.length / nodes.length)], ledger ? font : font - 1);
        const entry = cell('item' + i, node, ledger ? left : left + labelWidth + gap, span - labelWidth - gap, '');
        label.y = entry.y = y;
        label.h = entry.h = Math.max(label.h, entry.h);
        shapes.push(label, entry);
        y += entry.h + (small ? 7 : 10);
      });
    } else if (layout === 'journal') {
      let y = 0;
      const note = (id, text, size, accent, indent) => {
        const w = span - indent;
        const lines = wrap(text, (w - 16) / size).lines;
        const h = Math.max(24, lines.length * Math.round(size * 1.38));
        shapes.push({ id, kind: 'text', x: left + indent, y, w, h, text: lines.join('\n'),
          fontSize: size, textColor: accent ? '#2a2420' : '#4a423b', ...(accent && { accent: 'section' }) });
        y += h;
      };
      nodes.forEach((text, i) => {
        note('section' + i, labels[i], font + 3, true, 0);
        y += 5;
        note('item' + i, text, font, false, 12);
        y += small ? 12 : 20;
      });
    } else if (grouped) {
      // 同一天的安排共用一格，先从左到右，再到下一行。没有安排的日期不虚构内容。
      const gap = narrow ? 12 : 16;
      const cols = layout === 'list' ? groups.length : Math.min(groups.length, narrow ? 2 : groups.length === 5 || groups.length === 6 ? 3 : 4);
      const w = Math.floor((span - gap * (cols - 1)) / cols);
      let y = 0;
      for (let i = 0; i < groups.length; i += cols) {
        const row = groups.slice(i, i + cols).map((day, col) => {
          const x = left + col * (w + gap);
          const head = cell('group' + (i + col), day, x, w, PALE[(i + col) % PALE.length], font);
          if (layout === 'week') {
            head.kind = 'text';
            head.accent = 'section';
            head.h = head.text.split('\n').length * Math.round(font * 1.38);
            head.fill = '';
          }
          const items = [];
          nodes.forEach((text, index) => {
            if (labels[index] === day) items.push(cell('item' + index, text, x, w, layout === 'week' ? PALE[(i + col) % PALE.length] : '', font - 1));
          });
          return { head, items };
        });
        const headH = Math.max(...row.map(c => c.head.h));
        let bottom = y;
        for (const { head, items } of row) {
          shapes.push({ ...head, y, h: headH });
          let top = y + headH + 8;
          for (const entry of items) {
            shapes.push({ ...entry, y: top });
            top += entry.h + 8;
          }
          bottom = Math.max(bottom, top);
        }
        y = bottom + gap;
      }
    } else {
      const gap = narrow ? 14 : 22;
      const cols = nodes.length === 4 || narrow ? 2 : Math.min(3, nodes.length);
      const w = Math.floor((span - gap * (cols - 1)) / cols);
      let y = 0;
      for (let i = 0; i < nodes.length; i += cols) {
        const row = nodes.slice(i, i + cols);
        const offset = left + Math.floor((cols - row.length) * (w + gap) / 2);
        const cards = row.map((text, j) => cell('item' + (i + j), text, offset + j * (w + gap), w, PALE[(i + j) % PALE.length], font + 1));
        const h = Math.max(small ? 68 : narrow ? 82 : 100, ...cards.map(c => c.h + 22));
        for (const c of cards) shapes.push({ ...c, y, h });
        y += h + gap;
      }
    }
    const content = Math.max(...shapes.map(s => s.y + s.h));
    const chartHeight = content + SAFE.top + SAFE.bottom;
    const header = paperHeader(title, summary, width, SKETCH_MAX_H - chartHeight);
    if (!header) continue;
    const height = Math.max(420, Math.min(SKETCH_MAX_H, chartHeight + header.height + 24));
    const top = SAFE.top + Math.floor((height - chartHeight - header.height) / 2);
    for (const item of [...header.texts, header.sticker]) item.y += top;
    for (const shape of shapes) shape.y += top + header.height;
    return assemblePaper(title, shapes, [], header, width, height);
  }
  return null;
}

function frameOnPaper(frame, room) {
  const { nodes, edges } = frame;
  const title = typeof frame.title === 'string' ? frame.title.trim() : '';
  const summary = typeof frame.summary === 'string' ? frame.summary.trim() : '';
  if (!title || title.length > 24 || summary.length > 36 || /[\u0000-\u001f]/.test(title + summary)) return null;
  const daily = ['schedule', 'week', 'list', 'ledger', 'journal', 'cards'].includes(frame.layout);
  const journal = frame.layout === 'journal';
  if (!Array.isArray(nodes) || nodes.length < 2 || nodes.length > (journal ? 5 : daily ? 8 : 6) || !Array.isArray(edges) || edges.length > 8) return null;
  const valid = i => Number.isInteger(i) && i >= 0 && i < nodes.length;
  if (nodes.some(s => typeof s !== 'string' || !s.trim() || s.trim().length > (journal ? 36 : 18) || /[\u0000-\u001f]/.test(s)) ||
      edges.some(e => !e || !valid(e.from) || !valid(e.to) || e.from === e.to || typeof e.label !== 'string' || e.label.length > 10)) return null;
  const available = Math.max(SKETCH_MIN_W, Math.min(SKETCH_MAX_W, Math.floor(room) || 640));
  if (daily) return dailyPaper(frame, available, title, summary === title ? '' : summary);
  const inner = available - SAFE.left - SAFE.right;
  const graph = readGraph(frame);
  const plans = layouts(graph, inner);
  for (const density of ['normal', 'small', 'tight']) {
    for (const plan of plans) {
      const { shapes, labelSize } = position(frame, graph, plan, inner, density);
      const routes = connect(edges, shapes, labelSize, inner);
      if (!routes) continue;
      const { arrows, area } = routes;
      const width = Math.min(available, Math.max(640, area.w + SAFE.left + SAFE.right + (area.w > 660 ? 40 : 0)));
      const chartHeight = area.h + SAFE.top + SAFE.bottom;
      const header = paperHeader(title, summary !== title ? summary : '', width, SKETCH_MAX_H - chartHeight);
      if (!header) continue;
      const minHeight = chartHeight + header.height;
      const height = minHeight > 420 ? Math.min(SKETCH_MAX_H, minHeight + (width >= 840 ? 82 : 32)) : 420;
      const top = SAFE.top + Math.floor((height - minHeight) / 2);
      for (const item of [...header.texts, header.sticker]) item.y += top;
      for (const shape of shapes) {
        shape.x += SAFE.left + Math.floor((width - SAFE.left - SAFE.right - area.w) / 2) - area.x;
        shape.y += top + header.height - area.y;
      }
      return assemblePaper(title, shapes, arrows, header, width, height);
    }
  }
  return null;
}

module.exports = { sketchOutline, frameOnPaper };
