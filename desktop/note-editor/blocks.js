// 一块表格或流程在纸上占一个段落。正文里保存可读的围栏文本，行号仍按原文计算。
// 只读写文本和连线，不执行 Mermaid 指令，也不解析单元格里的 HTML。
const fence = '```';
const MAX_CELLS = 2000;
const MAX_NODES = 100;

export function newBlock(kind) {
  if (kind === 'table') return { kind, rows: Array.from({ length: 3 }, () => ['', '', '']) };
  return { kind: 'flow', direction: 'TD', nodes: [''], edges: [] };
}

function cells(line) {
  const parts = [''];
  const raw = line.trim();
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) parts[parts.length - 1] += raw[i] + raw[++i];
    else if (raw[i] === '|') parts.push('');
    else parts[parts.length - 1] += raw[i];
  }
  if (parts.length < 2) return null;
  if (!parts[0]) parts.shift();
  if (!parts.at(-1)) parts.pop();
  return parts.map(s => s.trim().replace(/\\([|\\])/g, '$1').replace(/<br\s*\/?>/gi, '\n')
    .replace(/&#32;/g, ' ').replace(/&#9;/g, '\t').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
}

function tableText(rows) {
  const row = values => '| ' + values.map(v => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\t/g, '&#9;').replace(/^ | $/g, '&#32;')
    .replace(/[\\|]/g, '\\$&').replace(/\n/g, '<br>')).join(' | ') + ' |';
  return [row(rows[0]), row(rows[0].map(() => '---')), ...rows.slice(1).map(row)].join('\n');
}

export function flowFromRows(rows) {
  const headers = rows[0].map(v => v.trim().toLowerCase().replace(/\*\*/g, ''));
  const from = headers.findIndex(s => /^(起点|来源|开始节点|源节点|from|source)$/.test(s));
  const to = headers.findIndex(s => /^(终点|去向|结束节点|目标节点|to|target)$/.test(s));
  const label = headers.findIndex(s => /^(条件|分支|连线|标签|说明|condition|label)$/.test(s));
  if (from < 0 || to < 0 || headers.length !== (label < 0 ? 2 : 3) || rows.length < 2) return null;
  const nodes = [];
  const edges = [];
  const id = text => {
    if (!nodes.includes(text)) nodes.push(text);
    return nodes.indexOf(text);
  };
  for (const row of rows.slice(1)) {
    if (!row[from] || !row[to]) return null;
    edges.push({ from: id(row[from]), to: id(row[to]), label: row[label] || '' });
    if (nodes.length > MAX_NODES || edges.length > MAX_NODES * 2) return null;
  }
  return { kind: 'flow', direction: 'TD', nodes, edges };
}

export function readTable(lines, at = 0, detectFlow = true) {
  if (!lines[at]?.includes('|') || !lines[at + 1]?.includes('-')) return null;
  const headings = cells(lines[at]);
  const sep = cells(lines[at + 1]);
  if (!headings?.length || headings.length > MAX_CELLS || headings.length !== sep?.length || !sep.every(s => /^:?-+:?$/.test(s))) return null;
  const rows = [headings];
  let end = at + 2;
  while (end < lines.length && lines[end].includes('|')) {
    const values = cells(lines[end]);
    if (!values?.length || values.length > headings.length) break;
    // 在补齐空格前检查总量，避免宽表的短行占用大量内存。
    if ((rows.length + 1) * headings.length > MAX_CELLS) return null;
    while (values.length < headings.length) values.push('');
    rows.push(values);
    end++;
  }
  const block = (detectFlow && flowFromRows(rows)) || { kind: 'table', rows };
  return { block, end };
}

// 表格软件复制来的纯文本。双引号包住的格子允许换行和制表符。
export function sheetRows(text) {
  if (!text.includes('\t')) return null;
  const rows = [[]];
  let quoted = false, value = '';
  const source = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted && ch === '"' && source[i + 1] === '"') { value += '"'; i++; }
    else if (ch === '"' && (quoted || !value)) quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\t')) {
      rows.at(-1).push(value);
      value = '';
      if (ch === '\n') rows.push([]);
    } else value += ch;
  }
  rows.at(-1).push(value);
  if (quoted || rows[0].length < 2 || rows.length * rows[0].length > MAX_CELLS
      || rows.some(row => row.length !== rows[0].length)) return null;
  return rows;
}

function encode(text) {
  return text.replace(/[&"|\n;\[\]{}()<>]/g, ch => '&#' + ch.charCodeAt(0) + ';');
}
function decode(text) {
  return text.replace(/&#(\d{1,3});/g, (_, n) => String.fromCharCode(Number(n)));
}

// 轻量语法只接受节点、方向和有向箭头。无法完整识别时整段留作文字。
export function readFlow(lines) {
  const heading = lines[0]?.trim().match(/^(?:flowchart|graph)\s+(TD|TB|LR)\s*;?$/i);
  if (!heading) return null;
  const nodes = [], edges = [], ids = new Map(), savedCells = new Map();
  const direction = heading[1].toUpperCase() === 'LR' ? 'LR' : 'TD';
  for (const line of lines.slice(1)) {
    let rest = line.trim().replace(/;$/, '');
    const cell = rest.match(/^%% doubear-grid (N\d{1,3}) (\d{1,3}) (\d{1,3})$/);
    if (cell) {
      if (savedCells.has(cell[1]) || savedCells.size >= MAX_NODES) return null;
      savedCells.set(cell[1], [+cell[2], +cell[3]]);
      continue;
    }
    let previous = null, label = '';
    while (rest) {
      const m = rest.match(/^([\p{L}\p{N}_-]+?)(?=\s|[({[]|-->|$)/u);
      if (!m) return null;
      const id = m[1];
      rest = rest.slice(id.length).trimStart();
      let name;
      const closing = { '[': ']', '(': ')', '{': '}' }[rest[0]];
      if (closing) {
        const end = rest.indexOf(closing);
        if (end < 0) return null;
        name = decode(rest.slice(1, end).replace(/^"(.*)"$/, '$1'));
        rest = rest.slice(end + 1).trimStart();
      }
      if (!ids.has(id)) { ids.set(id, nodes.length); nodes.push(name ?? id); }
      const current = ids.get(id);
      if (name != null) nodes[current] = name;
      if (previous !== null) edges.push({ from: previous, to: current, label });
      if (nodes.length > MAX_NODES || edges.length > MAX_NODES * 2) return null;
      if (!rest) break;
      const arrow = rest.match(/^-->\s*(?:\|([^|]*)\|)?\s*|^--\s+(.+?)\s+-->\s*/);
      if (!arrow) return null;
      label = decode(arrow[1] ?? arrow[2] ?? '');
      rest = rest.slice(arrow[0].length);
      if (!rest) return null;
      previous = current;
    }
  }
  if (!nodes.length) return null;
  const block = { kind: 'flow', nodes, edges, direction };
  if (savedCells.size) {
    const cells = [...ids.keys()].map(id => savedCells.get(id));
    if (cells.length !== savedCells.size || cells.some(c => !c || c.some(n => n >= MAX_NODES)) || new Set(cells.map(String)).size !== cells.length) return null;
    block.cells = cells;
  }
  return block;
}

export function blockText(block, clipboard = false) {
  if (block.kind === 'table') {
    const text = tableText(block.rows);
    return clipboard ? text : [fence + 'table', text, fence].join('\n');
  }
  const nodes = block.nodes.map((name, i) => 'N' + i + '["' + encode(name) + '"]');
  const edges = block.edges.map(e => 'N' + e.from + ' -->' + (e.label ? '|' + encode(e.label) + '|' : '') + ' N' + e.to);
  const cells = (block.cells || []).map(([x, y], i) => '%% doubear-grid N' + i + ' ' + x + ' ' + y);
  return [fence + 'mermaid', 'flowchart ' + block.direction, ...nodes, ...edges, ...cells, fence].join('\n');
}

export function readBlock(lines, at) {
  const kind = lines[at].trim().match(/^```(table|mermaid)$/i)?.[1]?.toLowerCase();
  if (!kind) return null;
  let stop = at + 1;
  while (stop < lines.length && lines[stop].trim() !== fence) stop++;
  if (stop === lines.length) return null;
  if (kind === 'table') {
    const table = readTable(lines, at + 1, false);
    return table?.end === stop ? { block: table.block, end: stop + 1 } : null;
  }
  const block = readFlow(lines.slice(at + 1, stop));
  return block ? { block, end: stop + 1 } : null;
}

// 同层兄弟并排，多条路径汇入同一点时放在最深的前驱之后。回环单独绕回。
export function flowLevels({ nodes, edges }) {
  const levels = nodes.map(() => 0);
  const incoming = nodes.map(() => 0);
  const next = nodes.map(() => []);
  for (const { from, to } of edges) { incoming[to]++; next[from].push(to); }
  const queue = nodes.map((_, i) => i).filter(i => !incoming[i]);
  const visited = new Set();
  while (visited.size < nodes.length) {
    if (!queue.length) queue.push(nodes.findIndex((_, i) => !visited.has(i)));
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of next[id]) {
      if (visited.has(target)) continue;
      levels[target] = Math.max(levels[target], levels[id] + 1);
      if (--incoming[target] === 0) queue.push(target);
    }
  }
  return levels;
}

// 第一次点方向时，将原有自动分层转成格位。平时不写格位，旧的 TD/LR 图保持原样。
export function flowCells(block) {
  if (block.cells) return block.cells;
  const used = new Map();
  return flowLevels(block).map(level => {
    const along = used.get(level) || 0;
    used.set(level, along + 1);
    return block.direction === 'LR' ? [level, along] : [along, level];
  });
}

export const flowSteps = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };

export function addFlowNode(block, from, side) {
  if (side || block.cells) {
    const [dx, dy] = flowSteps[side || (block.direction === 'LR' ? 'right' : 'down')];
    const cells = flowCells(block).map(c => c.slice());
    const [x, y] = cells[from];
    const next = [x + dx, y + dy];
    if (cells.some(([cx, cy]) => cx === next[0] && cy === next[1])) {
      // 目标被占时腾出整列/行，不重叠，也不挪开锚点。
      const axis = dx ? 0 : 1;
      const step = dx || dy;
      for (const c of cells) if ((c[axis] - next[axis]) * step >= 0) c[axis] += step;
    }
    cells.push(next);
    for (let axis = 0; axis < 2; axis++) {
      const min = Math.min(...cells.map(c => c[axis]));
      for (const c of cells) c[axis] -= min;
    }
    block.cells = cells;
  }
  const id = block.nodes.push('') - 1;
  block.edges.push({ from, to: id, label: '' });
  return id;
}

// 以全角字为单位估宽，保留换行，ASCII 大约占半格。10 是单行目标，不是正文长度上限。
export function flowTextUnits(value) {
  return Math.max(0, ...value.split('\n').map(line =>
    [...line].reduce((n, ch) => n + (/^[\x00-\xff]$/.test(ch) ? .55 : 1), 0)));
}

// 只压缩超过当下可分空间的节点，短节点省下的宽度让给长节点。
export function fitFlowWidths(widths, space, floor) {
  if (widths.reduce((total, w) => total + w, 0) <= space) return widths;
  const order = widths.map((_, i) => i).sort((a, b) => widths[a] - widths[b]);
  let rest = space;
  const result = widths.slice();
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    result[i] = Math.min(widths[i], Math.max(floor, Math.floor(rest / (order.length - k))));
    rest -= result[i];
  }
  return result;
}

export function flowWidthPlan(block, ideograph, viewportWidth, inset) {
  const levels = flowLevels(block);
  const cells = block.cells;
  const rowGroups = cells || block.direction === 'LR' ? [[]] : Array.from({ length: Math.max(...levels) + 1 }, () => []);
  block.nodes.forEach((_, i) => {
    if (cells || block.direction === 'LR') (rowGroups[0][cells ? cells[i][0] : levels[i]] ??= []).push(i);
    else rowGroups[levels[i]].push([i]);
  });
  const preferred = block.nodes.map((text, i) => Math.ceil(16 + ideograph * (.2 + Math.min(10, Math.max(4, flowTextUnits(text || (i ? '下一步' : '从这里开始')))))));
  const gap = cells ? 42 : block.direction === 'LR' ? 64 : 26;
  const result = preferred.slice();
  let span = 0;
  for (const group of rowGroups) {
    const wants = Array.from(group, ids => ids ? Math.max(...ids.map(i => preferred[i])) : 0);
    const fitted = fitFlowWidths(wants, viewportWidth - inset - gap * (wants.length - 1), 48);
    span = Math.max(span, inset + gap * (wants.length - 1) + fitted.reduce((sum, w) => sum + w, 0));
    group.forEach((ids, col) => ids.forEach(i => { result[i] = Math.min(preferred[i], fitted[col]); }));
  }
  return { widths: result, span };
}

export function canGrow(block, height, width) {
  return block.kind === 'table' ? height * width <= MAX_CELLS : block.nodes.length < MAX_NODES && block.edges.length < MAX_NODES * 2;
}
