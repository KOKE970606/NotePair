// 只取当前纸上的文字和连线，手绘笔迹与坐标留在本地。
const { buildSketch, SAFE } = require('./pen-sketch.cjs');

function sketchOutline(paper) {
  return {
    title: paper.title,
    shapes: paper.shapes.map(({ id, text }) => ({ id, text: text || '' })),
    edges: paper.edges.map(({ fromId, toId, label }) => ({ fromId: fromId || null, toId: toId || null, label: label || '' })),
  };
}

// 先沿箭头排，从左往右或从上往下。六个框并排放不下时换成折返的两列。
function frameOnPaper(frame, room) {
  const { title, nodes, edges } = frame;
  if (!Array.isArray(nodes) || nodes.length < 2 || nodes.length > 6 || !Array.isArray(edges) || edges.length > 8) return null;
  const fills = ['#fff0ad', '#dcecf4', '#dfead6', '#fce2c4', '#e4dff3', '#dcecf4'];
  const shapes = nodes.map((text, i) => {
    const chars = [...text.trim()];
    if (!chars.length || chars.length > 18) throw Error('框里文字长度不合适');
    const count = Math.ceil(chars.length / Math.ceil(chars.length / 9));
    const lines = [];
    for (let j = 0; j < chars.length; j += count) lines.push(chars.slice(j, j + count).join(''));
    return { id: 's' + i, kind: i === 0 && chars.length <= 6 ? 'ellipse' : 'rect',
      text: lines.join('\n'), fill: fills[i], fontSize: 16, w: Math.max(124, count * 17 + 34), h: lines.length > 1 ? 78 : 68 };
  });
  const arrows = edges.map(({ from, to, label }) => ({
    fromId: shapes[from].id, toId: shapes[to].id, label, labelSize: 13,
  }));
  const width = Math.min(1080, Math.max(460, Math.floor(room)));
  function layout(items, direction) {
    const result = buildSketch({ title, shapes: items, edges: arrows, direction }, { layout: 'auto', room: width, width: Math.min(width, 640) });
    // 仅向下或向右扩纸，不把框挤到工具条上。
    const w = Math.max(result.width, ...result.sheet.shapes.map(s => s.x + s.w + SAFE.right));
    const h = Math.max(result.height, ...result.sheet.shapes.map(s => s.y + s.h + SAFE.bottom));
    if (w > width || h > 940 || result.sheet.edges.length !== edges.length) return null;
    return { body: result.body, width: w, height: h };
  }
  const horizontal = layout(shapes, 'LR');
  const vertical = layout(shapes, 'TD');
  if (horizontal && (!vertical || (horizontal.width <= 720 && !arrows.some(e => e.label?.length > 4))
    || horizontal.height < vertical.height && horizontal.width < vertical.height)) return horizontal;
  if (vertical) return vertical;
  return layout(shapes.map((s, i) => ({ ...s, col: [0, 1, 1, 0][i % 4], row: Math.floor(i / 2),
    w: Math.min(s.w, Math.floor((width - SAFE.left - SAFE.right - 56) / 2)), fontSize: 15 })), 'LR');
}

module.exports = { sketchOutline, frameOnPaper };
