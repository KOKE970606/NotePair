// 和手动粘贴共用转换器。一个图表占一段，却可能占正文很多行，重点和星按原文行号存。
import { randomBytes } from 'node:crypto';
import { pasteLines } from './note-editor/markdown.js';
import { readBlock, flowLevels, flowWidthPlan } from './note-editor/blocks.js';
import { parseBody, serializeBody } from './note-body.js';
import kinds from './note-kinds.cjs';

export function unpack(note) {
  return parseBody(note.body, note.formatVersion);
}

// 行号沿用原文（对外从 1 开始），跳过图表内部。用行号和整贴版本定位，重名的事项也能分开改。
const checks = { todo: '☐', doing: '◐', done: '☑' };
export function paperTasks({ text, marks }) {
  const rows = text.split('\n'), urgent = new Set(marks.pri || []), tasks = [];
  for (let i = 0; i < rows.length; i++) {
    const block = readBlock(rows, i);
    if (block) { i = block.end - 1; continue; }
    const m = /^(?:　　)*([☐◐☑])\s?(.*)$/.exec(rows[i]);
    if (!m) continue;
    const state = m[1] === checks.done ? 'done' : m[1] === checks.doing ? 'doing' : 'todo';
    tasks.push({ line: i + 1, text: m[2], state, urgent: state !== 'done' && urgent.has(i) });
  }
  return tasks;
}

export function setPaperTask(note, { line, state, urgent }) {
  const parsed = unpack(note), task = paperTasks(parsed).find(t => t.line === line);
  if (!task) throw Error('请用 note read 核对待办的原文行号');
  if (state === undefined && urgent === undefined) throw Error('请指定待办状态或加急标记');
  if (state !== undefined && !Object.hasOwn(checks, state)) throw Error('状态可选 todo、doing 或 done');
  task.state = state ?? task.state;
  if (task.state === 'done' && urgent) throw Error('已完成的事项不能加急');
  task.urgent = task.state !== 'done' && (urgent ?? task.urgent);
  const { text, marks, images } = parsed, rows = text.split('\n'), i = line - 1;
  // 只替换一个等宽的状态字符，保留缩进、重点范围及原始正文。与手点一致，完成后取消本行加急。
  const next = rows[i].replace(/[☐◐☑]/, checks[task.state]);
  if (next === rows[i] && !!marks.pri?.includes(i) === task.urgent) return { body: note.body, task };
  rows[i] = next;
  const pri = new Set(marks.pri || []);
  if (task.urgent) pri.add(i);
  else pri.delete(i);
  if (pri.size > 5000) throw Error('这张贴的加急项已满，请先取消不再紧急的标记');
  if (pri.size) marks.pri = [...pri].sort((a, b) => a - b);
  else delete marks.pri;
  const body = serializeBody(rows.join('\n'), marks, images);
  if (text.length > 100000 || body.length > kinds.BODY_MAX) throw Error('文字或格式太多，请分几张贴');
  return { body, task };
}

// 整贴星是知识库去重的凭据。重复加星沿用原编号，不重新解析 Markdown，也不碰行星。
export function setPaperStar(note, on) {
  const { text, marks, images } = unpack(note);
  if (!!marks.starNote === on) return note.body;
  if (on) marks.starNote = randomBytes(8).toString('hex');
  else delete marks.starNote;
  const body = serializeBody(text, marks, images);
  if (text.length > 100000 || body.length > kinds.BODY_MAX) throw Error('文字或格式太多，请分几张贴');
  return body;
}

export function setPaperFlags(note, flags = {}) {
  const { text, marks, images } = unpack(note);
  let changed = false;
  for (const key of ['autoCarry', 'skipReview']) {
    if (typeof flags[key] !== 'boolean') continue;
    const next = flags[key];
    if (!!marks[key] === next) continue;
    if (next) marks[key] = true;
    else delete marks[key];
    changed = true;
  }
  if (!changed) return note.body;
  const body = serializeBody(text, marks, images);
  if (text.length > 100000 || body.length > kinds.BODY_MAX) throw Error('文字或格式太多，请分几张贴');
  return body;
}

export function writePaper(text, previous, mode = 'replace') {
  if (typeof text !== 'string' || !text.trim()) throw Error('请给我想记下的文字');
  if (text.length > kinds.BODY_MAX) throw Error('文字太长，请分几张贴');
  const old = previous && unpack(previous);
  const append = mode === 'append' && old?.text;
  const marks = append ? structuredClone(old.marks) : { v: 1, hl: {} };
  const lines = append ? old.text.split('\n') : [];
  const rows = pasteLines(text);
  if (!rows.length) throw Error('没有可写入的内容');
  for (const { line, hl } of rows) {
    if (hl.length > 1000) throw Error('同一行的重点太多');
    if (hl.length) marks.hl[lines.length] = hl;
    for (const part of line.split('\n')) lines.push(part);
  }
  if (old && !append) {
    if (old.marks.starNote) marks.starNote = old.marks.starNote;
    if (old.marks.autoCarry) marks.autoCarry = true;
    if (old.marks.skipReview) marks.skipReview = true;
    if (old.marks.copySign) marks.copySign = old.marks.copySign;
    // 改写时只迁移能准确找到的行标记。拿不准时保留原件，避免星贴错行。
    const before = old.text.split('\n');
    const positions = new Map();
    lines.forEach((line, i) => positions.set(line, positions.has(line) ? -1 : i));
    function match(i) {
      const next = before[i] === lines[i] ? +i : positions.get(before[i]);
      if (!(next >= 0)) throw Error('改写会丢失星标、折叠或急急急，请保留对应原行，或另建一张');
      return next;
    }
    for (const key of ['fold', 'pri']) if (old.marks[key]) marks[key] = old.marks[key].map(match);
    if (old.marks.star) {
      marks.star = {};
      for (const [i, star] of Object.entries(old.marks.star)) {
        const target = match(i);
        if (marks.star[target]) throw Error('两颗星不能合到同一行');
        marks.star[target] = star;
      }
    }
  }
  const result = lines.join('\n');
  const body = serializeBody(result, marks, old?.images || []);
  if (result.length > 100000 || body.length > kinds.BODY_MAX || Object.keys(marks.hl).length > 5000)
    throw Error('文字或格式太多，请分几张贴');
  return body;
}

// 按现有纸面的字号、两侧留白和表格等宽列估算。长文保留贴内滚动，不缩小字。
const clamp = (n, min, max) => Math.min(max, Math.max(min, Math.ceil(n)));
const length = s => (s.length + s.replace(/[\x00-\x7f]/g, '').length) / 2;
const wrap = (s, cols) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(length(l) / cols)), 0);

function measure(line, block) {
  if (block?.kind === 'table') {
    const cols = block.rows[0].length;
    // 等宽列给短句留整行。特别长的格子在列内折行，避免一格文字把小表拉满画板。
    let cellWidth = 154;
    for (const row of block.rows) for (const cell of row) {
      for (const line of cell.split('\n')) cellWidth = Math.max(cellWidth, 18 + Math.ceil(length(line)) * 16);
    }
    return {
      width: cols * Math.min(cellWidth, 354) + 52,
      height: w => 16 + block.rows.reduce((sum, row) => {
        const units = Math.max(1, Math.floor(((w - 48) / cols - 18) / 16));
        return sum + 14 + 26 * Math.max(...row.map(cell => wrap(cell, units)));
      }, 0),
    };
  }
  if (block?.kind === 'flow') {
    const levels = flowLevels(block);
    const { cells } = block;
    const horizontal = !cells && block.direction === 'LR';
    const loop = block.edges.some(e => cells ? e.to === e.from : levels[e.to] <= levels[e.from]);
    const inset = loop ? 76 : 38;
    const ideograph = 16;
    return {
      width: 44 + flowWidthPlan(block, ideograph, Infinity, inset).span,
      height: w => {
        const { widths } = flowWidthPlan(block, ideograph, w - 44, inset);
        const groups = [];
        block.nodes.forEach((name, i) => {
          const group = cells ? cells[i][1] : levels[i];
          const columns = Math.max(1, Math.floor((widths[i] - 16) / ideograph));
          (groups[group] ??= []).push(18 + 24 * wrap(name, columns));
        });
        if (horizontal) return 44 + (loop ? 52 : 0) +
          Math.max(...groups.map(g => g.reduce((n, v) => n + v + 26, -26)));
        const gap = cells ? 42 : 38;
        return 44 + (loop ? 52 : 0) + groups.reduce((n, g) => n + Math.max(...g) + gap, -gap);
      },
    };
  }
  const heading = line.startsWith('❖'), tape = line.startsWith('〓');
  const font = heading ? 22 : tape ? 19 : 17;
  const inset = heading ? 78 : tape ? 88 : 54;
  const units = length(line);
  return {
    width: Math.min(552, inset + units * font),
    height: w => (tape ? 29 : 0) + (heading ? 41 : tape ? 33 : 30) *
      Math.max(1, Math.ceil(units * font / Math.max(1, w - inset))),
  };
}

export function paperSize(text, room, width, height) {
  const lines = text.split('\n');
  let preferred = 298;
  const parts = [];
  for (let i = 0; i < lines.length; i++) {
    const parsed = readBlock(lines, i);
    const part = measure(lines[i], parsed?.block);
    parts.push(part);
    preferred = Math.max(preferred, part.width);
    if (parsed) i = parsed.end - 1;
  }
  const w = width ?? clamp(preferred, 220, Math.min(760, Math.max(220, room - 32)));
  return { width: w, height: height ?? clamp(parts.reduce((n, part) => n + part.height(w), 70), 180, 940) };
}

export function photoSize({ width, height }, room, w, h) {
  const ratio = width / height;
  const span = w ?? clamp((h ? h - 78 : 330) * ratio + 28, 196, Math.min(416, Math.max(196, room - 32)));
  return { width: span, height: h ?? clamp((span - 28) / ratio + 78, 140, 720) };
}

export function bounds(p, room) {
  const width = Math.min(p.width, room);
  const caption = p.labelText ? (wrap(p.labelText, Math.max(1, Math.floor((width - 36) / 14))) - 1) * 20 : 0;
  const angle = (p.rot || 0) * Math.PI / 180, scale = (p.size || 100) / 100;
  const c = Math.abs(Math.cos(angle)) * scale, s = Math.abs(Math.sin(angle)) * scale;
  const dx = Math.max(0, Math.ceil((width * c + (p.height + 2 * caption) * s - width) / 2));
  const dy = Math.max(0, Math.ceil((width * s + (p.height + 2 * caption) * c - p.height) / 2));
  return { x: Math.min(p.x, room - width) - dx, y: p.y - dy, width: width + 2 * dx, height: p.height + Math.max(2 * dy, caption + dy) };
}

// 先试指定的相邻纸张。其余优先用眼前的空位，宽贴独占一排时居中。只有手填坐标允许叠放。
export function position(size, occupied, room, options = {}, near, viewport) {
  const { width, height } = size;
  const right = room - width;
  if (right < 0) throw Error('这张纸比当前画板宽，请调小宽度');
  if (options.x !== undefined || options.y !== undefined) {
    if (!Number.isInteger(options.x) || !Number.isInteger(options.y) || options.x < 0 || options.x > right || options.y < 0 || options.y > 20000)
      throw Error('请同时给出画板内的整数 x、y 坐标');
    return { x: options.x, y: options.y };
  }
  const gap = 22;
  function fits(x, y) {
    return x >= 0 && x <= right && y >= 0 && y <= 20000 && occupied.every(p =>
      x + width + gap <= p.x || x >= p.x + p.width + gap || y + height + gap <= p.y || y >= p.y + p.height + gap);
  }
  if (near) {
    const left = Math.min(near.x, right);
    for (const [x, y] of [[near.x + near.width + gap, near.y], [near.x - gap - width, near.y],
      [left, near.y + near.height + gap], [left, near.y - height - gap]]) {
      if (fits(x, y)) return { x, y };
    }
  }
  const start = Math.min(16, right);
  const ys = new Set([24, ...occupied.map(p => p.y + p.height + gap)]);
  const top = !near && viewport ? viewport.top : 0;
  if (top > 0) ys.add(top + 24);
  // 正在翻看长画板时先从眼前往下找，末尾放满了再回用上方的空位。
  const rank = y => near ? Math.abs(y - near.y) : y >= top ? y : 20001 + top - y;
  const rows = [...ys].sort((a, b) => rank(a) - rank(b));
  const sorted = [...occupied].sort((a, b) => a.x - b.x);
  for (const y of rows) {
    if (y < 0 || y > 20000) continue;
    let x = start;
    for (const p of sorted) {
      if (p.x >= x + width + gap) break;
      if (p.y + p.height + gap > y && p.y < y + height + gap) x = Math.max(x, p.x + p.width + gap);
    }
    if (x <= right) {
      if (!near && x === start && width >= room * .6 && fits(Math.floor(right / 2), y)) x = Math.floor(right / 2);
      return { x, y };
    }
  }
  throw Error('今天的画板放不下了，请缩小纸张或指定位置');
}

// 只用本次落笔已有的几何信息。没开小镇或正在看历史时，不猜用户能否看到这张纸。
export function paperLocation(p, room, viewport) {
  const mid = (p.x + p.width / 2) / room;
  const side = mid < .36 ? '左侧' : mid > .64 ? '右侧' : '中间';
  if (!viewport) return '今天画板' + side;
  if (p.y < viewport.top) return '向上翻，' + side;
  if (p.y + Math.min(90, p.height) > viewport.top + viewport.height) return '向下翻，' + side;
  return '当前画面' + side;
}
