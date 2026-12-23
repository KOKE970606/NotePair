// 在面板上重排已有纸张。默认只换位置，指定的涂鸦板可另调外框高度，不改正文。
const crypto = require('node:crypto');
const { COLORS, SKETCH_COLOR } = require('./note-kinds.cjs');
const { deriveStickerId } = require('./pen-sticker.cjs');
const { fittedSketchHeight } = require('./pen-sketch.cjs');

function readPlan(data, page, version) {
  let spec;
  try { spec = JSON.parse(data); } catch { throw Error('请提供画板排版 JSON'); }
  if (!Array.isArray(spec?.items) || spec.items.length < 2 || spec.items.length > 12 ||
      Object.keys(spec).some(k => !['items', 'arrow'].includes(k)) ||
      (spec.arrow !== undefined && typeof spec.arrow !== 'boolean'))
    throw Error('items 请给出 2 到 12 张纸，arrow 可选 true 或 false');
  const found = new Set();
  const papers = spec.items.map(item => {
    const note = page.notes.find(n => n.noteId === item?.id);
    if (!note || ![...COLORS, SKETCH_COLOR].includes(note.placement.color) ||
        Object.keys(item).some(k => !['id', 'version', 'fitHeight'].includes(k)) || found.has(item.id))
      throw Error('请核对今天的便利贴或涂鸦板编号，同一张纸只能排一次');
    if (version(note) !== item.version) throw Error('纸张有变化，请用 note list 重新核对');
    if (item.fitHeight !== undefined && (note.placement.color !== SKETCH_COLOR || typeof item.fitHeight !== 'boolean'))
      throw Error('fitHeight 仅用于涂鸦板，请传 true 或 false');
    found.add(item.id);
    return { id: item.id, version: item.version, ...note.placement,
      ...(item.fitHeight ? { fitHeight: true, height: fittedSketchHeight(note.body) } : {}) };
  });
  if (spec.arrow && papers.slice(-2).some(p => p.color !== SKETCH_COLOR))
    throw Error('箭头连接末尾两张涂鸦板，请核对顺序');
  return { papers, arrow: !!spec.arrow };
}

// 同一行放得下就并排，放不下就整组换行。两板之间留出一枚箭头，两侧间距一致。
function compose(papers, arrow, room) {
  const gap = 24, size = 64;
  const rows = [];
  const single = p => ({ width: p.width, height: p.height, entries: [{ id: p.id, x: 0, y: 0 }] });
  const groups = (arrow ? papers.slice(0, -2) : papers).map(single);
  if (arrow) {
    const [a, b] = papers.slice(-2);
    const horizontal = a.width + b.width + size + 2 * gap <= room;
    const width = horizontal ? a.width + b.width + size + 2 * gap : Math.max(a.width, b.width);
    const height = horizontal ? Math.max(a.height, b.height) : a.height + b.height + size + 2 * gap;
    const center = (w, h, offset) => horizontal ? { x: offset, y: Math.floor((height - h) / 2) }
      : { x: Math.floor((width - w) / 2), y: offset };
    const after = (horizontal ? a.width : a.height) + gap;
    groups.push({ width, height, entries: [
      { id: a.id, ...center(a.width, a.height, 0) },
      { art: horizontal ? 'arrow-right' : 'arrow-down', size, ...center(size, size, after) },
      { id: b.id, ...center(b.width, b.height, after + size + gap) },
    ] });
  }
  for (const group of groups) {
    if (group.width > room) throw Error('选中的纸比当前画板宽，请先调宽画板');
    let row = rows.at(-1);
    if (!row || row.width + gap + group.width > room) {
      row = { width: 0, height: 0, entries: [] };
      rows.push(row);
    }
    const left = row.width ? row.width + gap : 0;
    for (const entry of group.entries) row.entries.push({ ...entry, x: left + entry.x });
    row.width = left + group.width;
    row.height = Math.max(row.height, group.height);
  }
  const width = Math.max(...rows.map(r => r.width));
  const entries = [];
  let height = 0;
  for (const row of rows) {
    const offset = Math.floor((width - row.width) / 2);
    for (const item of row.entries) entries.push({ ...item, x: offset + item.x, y: height + item.y });
    height += row.height + gap;
  }
  return { width, height: height - gap, entries };
}

async function arrangeBoard(input, board, { notes, town, version, stickers, position }) {
  const { page, account, areas, room, viewport, check } = board;
  if (account.viewDate !== account.today) throw Error('请先翻回今天再排版');
  const { papers, arrow } = readPlan(input.data, page, version);
  const plan = compose(papers, arrow, room);
  const selected = new Set(papers.map(p => p.id));
  const key = 'pair-' + crypto.createHash('sha256').update(JSON.stringify(papers.slice(-2).map(p => p.id))).digest('hex').slice(0, 32);
  const arrowId = arrow && deriveStickerId(account, page.date, key);
  const existing = page.stickers?.find(s => s.id === arrowId);
  const space = [...areas].filter(([id]) => !selected.has(id)).map(([, rect]) => rect);
  for (const s of page.stickers || []) {
    if (s.id !== arrowId) space.push({ x: s.x, y: s.y, width: s.w, height: s.h });
  }
  const origin = position(plan, space, room, {}, null, viewport);
  const targets = plan.entries.map(p => ({ ...p, x: Math.round(p.x + origin.x), y: Math.round(p.y + origin.y) }));
  if (targets.some(p => p.y > 20000)) throw Error('今天的画板没有足够空间，未移动');
  const marker = targets.find(p => p.art);
  if (existing && (existing.art !== marker.art || existing.x !== marker.x || existing.y !== marker.y ||
      existing.w !== marker.size || existing.h !== marker.size))
    throw Error('这两张板已有箭头，请先核对原箭头的位置和方向');
  const ready = await Promise.all(papers.map(p => town.canEditPaper(p.id)));
  check();
  if (!ready.every(Boolean) || notes.snapshot().viewDate !== page.date || room !== Math.max(220, Math.min(20000, town.paperWidth())))
    throw Error('画板或编辑状态有变化，请先放回桌面贴并完成编辑');
  // 等所有编辑器都确认后一起复核，再同步变更位置，中途不让出执行权。
  for (const p of papers) {
    const note = notes.getNote(p.id);
    if (!note || note.deleted || ['conflict', 'unsaved'].includes(note.status) || version(note) !== p.version)
      throw Error('纸张有变化，请用 note list 重新核对');
  }
  const moves = targets.filter(p => p.id).map(({ id, x, y }) => {
    const paper = papers.find(p => p.id === id);
    return { id, patch: { x, y, ...(paper.fitHeight ? { height: paper.height } : {}) } };
  });
  for (const { id, patch } of moves) {
    const old = notes.getNote(id).placement;
    if (Object.keys(patch).some(key => old[key] !== patch[key])) notes.place(id, patch);
  }
  const { unsaved } = await notes.flush();
  check();
  const items = moves.map(({ id, patch }) => {
    const n = notes.getNote(id);
    if (!n || n.deleted || unsaved.includes(id) || ['conflict', 'unsaved'].includes(n.status) ||
        Object.keys(patch).some(key => n.placement[key] !== patch[key]))
      throw Error('未能确认所有纸张的位置，请用 note list 检查，未添加新箭头');
    return { id, ...patch, version: version(n), status: n.status };
  });
  const result = { date: page.date, items };
  if (marker) {
    try {
      const added = await stickers({ command: 'sticker add', key, ...marker }, board);
      result.arrow = added.sticker;
    } catch (error) {
      check();
      throw Error('纸张位置已保存，箭头未确认，请用 sticker list 核对。' + error.message);
    }
  }
  check();
  return result;
}

module.exports = { arrangeBoard, compose };
