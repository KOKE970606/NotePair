// 纸上表格与流程。表格、节点都用原生文本框，正文的回车、缩进和选区不接管格内输入。
import { addFlowNode, blockText, canGrow, flowFromRows, flowLevels, flowWidthPlan, readTable, sheetRows } from './blocks.js';

const models = new WeakMap();
export function blockSource(p, copy = false) {
  const block = models.get(p);
  return block ? blockText(block, copy) : null;
}

function make(tag, cls, parent) {
  const el = document.createElement(tag);
  el.className = cls;
  parent.append(el);
  return el;
}

// 只换属性，不重绘输入框。空表格、旧流程和新录入的原文都使用同一套规则。
const fieldsByElement = new WeakMap();
function labelField(el) {
  const spec = fieldsByElement.get(el);
  if (!spec) return;
  const { key, params } = spec;
  el.setAttribute('aria-label', NotePair.t('block.' + key, params));
  if (key === 'cell') {
    if (params.row === 1) el.placeholder = NotePair.t('block.column', params);
  } else if (key === 'step') {
    el.placeholder = NotePair.t(params.index === 1 ? 'block.startHere' : 'block.nextStep');
    el.title = NotePair.t('block.flowKeys');
  } else {
    el.placeholder = NotePair.t('block.condition');
    el.title = NotePair.t('block.enterCondition');
  }
}
if (typeof NotePair !== 'undefined') NotePair.onChange(() => {
  for (const el of document.querySelectorAll('.paper-field')) labelField(el);
});

function field(parent, value, key, params, update) {
  const el = make('textarea', 'paper-field', parent);
  el.rows = 1;
  el.value = value;
  el.spellcheck = false;
  fieldsByElement.set(el, { key, params });
  labelField(el);
  el.addEventListener('input', () => update(el.value));
  return el;
}

// 连线端点取纸面上的布局位置，字换行、贴变宽时一起重排，不依赖画板缩放比例。
function connect(canvas, block, boxes, labels) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('paper-edges');
  svg.setAttribute('aria-hidden', 'true');
  canvas.prepend(svg);
  const horizontal = block.direction === 'LR';
  const paths = block.edges.map(() => {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.append(path);
    return path;
  });
  function draw() {
    if (!canvas.isConnected) return;
    const coords = boxes.map(b => {
      const x = b.offsetLeft + (block.cells ? 0 : b.parentElement.offsetLeft);
      const y = b.offsetTop + (block.cells ? 0 : b.parentElement.offsetTop);
      return { x, y, w: b.offsetWidth, h: b.offsetHeight };
    });
    block.edges.forEach(({ from, to }, i) => {
      const a = coords[from], b = coords[to];
      let x, y, line;
      if (block.cells) {
        const [ax, ay] = block.cells[from], [bx, by] = block.cells[to];
        if (from === to) {
          const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = a.x + a.w / 2, y2 = a.y - 4;
          x = x1 + 19; y = y2 - 12;
          line = ['M', x1, y1, 'H', x, 'V', y, 'H', x2, 'V', y2, 'm -4 -5 l 4 5 4 -5'].join(' ');
        } else {
          // 同行/同列的线连对应两侧。原有跨行分支继续用原来的主轴。
          const alongX = ax !== bx && (ay === by || horizontal);
          const dx = alongX ? Math.sign(bx - ax) : 0, dy = alongX ? 0 : Math.sign(by - ay);
          const x1 = a.x + a.w * (1 + dx) / 2 + 2 * dx, y1 = a.y + a.h * (1 + dy) / 2 + 2 * dy;
          const x2 = b.x + b.w * (1 - dx) / 2 - 5 * dx, y2 = b.y + b.h * (1 - dy) / 2 - 5 * dy;
          x = (x1 + x2) / 2; y = (y1 + y2) / 2;
          const between = (v, a, b) => v > Math.min(a, b) && v < Math.max(a, b);
          const blocked = alongX
            ? ay === by && block.cells.some(([cx, cy]) => cy === ay && between(cx, ax, bx))
            : ax === bx && block.cells.some(([cx, cy]) => cx === ax && between(cy, ay, by));
          if (blocked && alongX) {
            y = Math.min(...coords.filter((_, j) => block.cells[j][1] === ay).map(c => c.y)) - 9;
            line = ['M', x1, y1, 'h', dx * 9, 'V', y, 'H', x2 - dx * 9, 'V', y2, 'H', x2].join(' ');
          } else if (blocked) {
            x = Math.min(a.x, b.x) - 12;
            line = ['M', x1, y1, 'v', dy * 9, 'H', x, 'V', y2 - dy * 9, 'H', x2, 'V', y2].join(' ');
          } else line = (alongX ? ['M', x1, y1, 'C', x, y1, x, y2, x2, y2] : ['M', x1, y1, 'C', x1, y, x2, y, x2, y2]).join(' ');
          line += ' m ' + (-5 * dx + 4 * dy) + ' ' + (-5 * dy - 4 * dx) + ' l ' + (5 * dx - 4 * dy) + ' ' +
            (5 * dy + 4 * dx) + ' ' + (-5 * dx - 4 * dy) + ' ' + (-5 * dy + 4 * dx);
        }
      } else if (horizontal) {
        const x1 = a.x + a.w + 2, y1 = a.y + a.h / 2, x2 = b.x - 5, y2 = b.y + b.h / 2;
        x = (x1 + x2) / 2; y = (y1 + y2) / 2;
        if (x2 <= x1) {
          y = Math.min(a.y, b.y) - 22;
          line = 'M ' + x1 + ' ' + y1 + ' h 9 V ' + y + ' H ' + (x2 - 9) + ' V ' + y2 + ' H ' + x2;
        } else line = ['M', x1, y1, 'C', x, y1, x, y2, x2, y2].join(' ');
        line += ' m -5 -4 l 5 4 -5 4';
      } else {
        const y1 = a.y + a.h + 2, x1 = a.x + a.w / 2, y2 = b.y - 5, x2 = b.x + b.w / 2;
        x = (x1 + x2) / 2; y = (y1 + y2) / 2;
        if (y2 <= y1) {
          x = Math.max(a.x + a.w, b.x + b.w) + 18;
          line = 'M ' + x1 + ' ' + y1 + ' v 9 H ' + x + ' V ' + (y2 - 9) + ' H ' + x2 + ' V ' + y2;
        } else line = ['M', x1, y1, 'C', x1, y, x2, y, x2, y2].join(' ');
        line += ' m -4 -5 l 4 5 4 -5';
      }
      paths[i].setAttribute('d', line);
      labels[i].style.left = x + 'px';
      labels[i].style.top = y + 'px';
    });
  }
  const observer = new ResizeObserver(draw);
  for (const box of boxes) observer.observe(box);
  observer.observe(canvas);
  return () => observer.disconnect();
}

export function mountBlock(p, block, host) {
  p.contentEditable = 'false';
  p.dataset.block = block.kind;
  models.set(p, block);
  const viewport = make('span', 'paper-scroll', p);
  let disconnect;
  let fields = [];
  function focus(index, select = true) {
    const el = fields[index];
    if (!el || !host.editable()) return;
    el.focus({ preventScroll: true });
    if (select) el.select();
    const rect = el.getBoundingClientRect(), clip = viewport.getBoundingClientRect();
    if (rect.right > clip.right) viewport.scrollLeft += rect.right - clip.right + 6;
    else if (rect.left < clip.left) viewport.scrollLeft -= clip.left - rect.left + 6;
    host.revealLine(el);
  }
  function change(action) {
    if (!host.editable()) return;
    host.boundary();
    const index = action();
    paint();
    host.boundary();
    host.layout();
    focus(index);
  }
  function leave(remove = false) {
    if (!host.editable()) return;
    host.exit(p, remove);
  }
  function allowed(h, w) {
    if (canGrow(block, h, w)) return true;
    host.status(() => NotePair.t('block.blockLimit'));
    return false;
  }
  function drawTable() {
    const { rows } = block;
    const width = rows[0].length;
    const table = make('table', 'paper-table', viewport);
    table.style.minWidth = width * 60 + 'px';
    const addRow = (r, c) => {
      if (allowed(rows.length + 1, width)) change(() => {
        rows.splice(r + 1, 0, Array(width).fill(''));
        return (r + 1) * width + c;
      });
    };
    for (const [r, values] of rows.entries()) {
      const tr = table.insertRow();
      for (const [c, value] of values.entries()) {
        const cell = make(r === 0 ? 'th' : 'td', '', tr);
        const index = r * width + c;
        const el = field(cell, value, 'cell', { row: r + 1, col: c + 1 }, v => { values[c] = v; });
        fields.push(el);
        cell.addEventListener('click', e => { if (e.target === cell) el.focus(); });
        cell.addEventListener('contextmenu', e => host.menu(e, [
          ['rowBelow', () => addRow(r, c)],
          ['columnRight', () => allowed(rows.length, width + 1) && change(() => {
            rows.forEach(row => row.splice(c + 1, 0, ''));
            return r * (width + 1) + c + 1;
          })],
          rows.length > 1 && ['deleteRow', () => change(() => {
            rows.splice(r, 1);
            return Math.min(r, rows.length - 1) * width + c;
          })],
          width > 1 && ['deleteColumn', () => change(() => {
            rows.forEach(row => row.splice(c, 1));
            return r * (width - 1) + Math.min(c, width - 2);
          })],
          flowFromRows(rows) && ['toFlow', () => change(() => {
            block = flowFromRows(rows);
            return 0;
          })],
          ['writeBelow', () => leave()],
          ['deleteTable', () => leave(true)],
        ]));
        el.addEventListener('keydown', e => {
          if (e.isComposing || !host.editable()) return;
          const tab = e.key === 'Tab';
          if (!tab && (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          const next = index + (tab ? (e.shiftKey ? -1 : 1) : width);
          if (next >= fields.length) addRow(r, tab ? 0 : c);
          else if (next < 0) host.before(p);
          else focus(next);
        });
        el.addEventListener('paste', e => {
          if (!host.editable()) return;
          const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
          const lines = text.trimEnd().split('\n');
          const table = readTable(lines, 0, false);
          const data = table?.end === lines.length ? table.block.rows : sheetRows(text);
          if (!data) return;
          e.preventDefault();
          const h = Math.max(rows.length, r + data.length);
          const w = Math.max(width, c + data[0].length);
          if (allowed(h, w)) change(() => {
            while (rows.length < h) rows.push([]);
            for (const row of rows) while (row.length < w) row.push('');
            data.forEach((row, i) => row.forEach((v, j) => { rows[r + i][c + j] = v; }));
            return r * w + c;
          });
        });
      }
    }
  }
  function drawFlow() {
    const { nodes, edges, direction } = block;
    const levels = flowLevels(block);
    const canvas = make('span', 'paper-flow', viewport);
    canvas.dataset.direction = direction;
    const { cells } = block;
    if (cells) canvas.dataset.layout = 'grid';
    if (edges.some(e => cells ? e.to === e.from : levels[e.to] <= levels[e.from])) canvas.classList.add('has-loop');
    const bands = cells ? [] : Array.from({ length: Math.max(...levels) + 1 }, () => make('span', 'paper-level', canvas));
    const add = (from, side) => {
      if (allowed()) change(() => addFlowNode(block, from, side));
    };
    const remove = id => {
      if (nodes.length === 1) return leave(true);
      change(() => {
        nodes.splice(id, 1);
        if (cells) {
          cells.splice(id, 1);
          // 删行/列最后一个节点后，不留空白格拦路。
          const axes = [0, 1].map(axis => [...new Set(cells.map(c => c[axis]))].sort((a, b) => a - b));
          block.cells = cells.map(([x, y]) => [axes[0].indexOf(x), axes[1].indexOf(y)]);
        }
        block.edges = edges.filter(e => e.from !== id && e.to !== id).map(e => ({
          ...e, from: e.from > id ? e.from - 1 : e.from, to: e.to > id ? e.to - 1 : e.to,
        }));
        return Math.min(id, nodes.length - 1);
      });
    };
    let sizeNodes;
    const boxes = nodes.map((value, id) => {
      const prev = edges.find(e => e.to === id)?.from;
      const box = make('span', 'paper-node', cells ? canvas : bands[levels[id]]);
      if (cells) {
        const [x, y] = cells[id];
        box.style.gridColumn = x + 1;
        box.style.gridRow = y + 1;
        box.dataset.tint = String((x + y) % 4);
      } else box.dataset.tint = String((levels[id] + box.parentElement.children.length - 1) % 4);
      const el = field(box, value, 'step', { index: id + 1 }, v => { nodes[id] = v; sizeNodes(); });
      fields.push(el);
      for (const side of ['up', 'right', 'down', 'left']) {
        const button = make('button', 'paper-branch', box);
        button.type = 'button';
        button.tabIndex = -1;
        button.dataset.side = side;
        button.dataset.msg = 'block.' + side + ':title block.' + side + ':aria-label';
        button.title = NotePair.t('block.' + side);
        button.setAttribute('aria-label', button.title);
        button.textContent = '+';
        button.addEventListener('click', () => add(id, side));
      }
      box.addEventListener('contextmenu', e => host.menu(e, [
        ['addStep', () => add(id)],
        ['branch', () => add(prev ?? id)],
        [cells ? 'autoLayout' : direction === 'TD' ? 'horizontal' : 'vertical', () => change(() => {
          if (cells) delete block.cells;
          else block.direction = direction === 'TD' ? 'LR' : 'TD';
          return id;
        })],
        nodes.length > 1 && ['deleteStep', () => remove(id)],
        ['writeBelow', () => leave()],
        ['deleteFlow', () => leave(true)],
      ]));
      el.addEventListener('keydown', e => {
        if (e.isComposing || !host.editable() || e.ctrlKey || e.metaKey) return;
        if (e.key === 'Tab') {
          e.preventDefault();
          if (!e.shiftKey) add(id);
          else if (prev != null) focus(prev, false);
          else host.before(p);
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          add(prev ?? id);
        } else if (e.key === 'Backspace' && !el.value && nodes.length > 1 && !edges.some(edge => edge.from === id)) {
          e.preventDefault();
          remove(id);
        }
      });
      return box;
    });
    const labels = edges.map((edge, i) => {
      const label = field(canvas, edge.label, 'conditionNumber', { index: i + 1 }, v => { edge.label = v; });
      label.classList.add('paper-condition');
      label.tabIndex = -1;
      label.addEventListener('keydown', e => {
        if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Tab') || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        focus(e.shiftKey ? edge.from : edge.to, false);
      });
      return label;
    });
    // 用节点实际字体的全角字宽度，贴纸缩放和编辑不改变这个测量口径。
    const measure = document.createElement('canvas').getContext('2d');
    sizeNodes = () => {
      const font = getComputedStyle(fields[0]);
      measure.font = [font.fontWeight, font.fontSize, font.fontFamily].join(' ');
      const ideograph = measure.measureText('水').width;
      const style = getComputedStyle(canvas);
      const inset = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const plan = flowWidthPlan(block, ideograph, viewport.clientWidth, inset);
      boxes.forEach((box, i) => {
        const width = plan.widths[i] + 'px';
        if (box.style.width !== width) box.style.width = width;
      });
    };
    sizeNodes();
    const resize = new ResizeObserver(sizeNodes);
    resize.observe(viewport);
    const connected = connect(canvas, block, boxes, labels);
    disconnect = () => { resize.disconnect(); connected(); };
    document.fonts.ready.then(() => { if (canvas.isConnected) sizeNodes(); });
  }
  function paint() {
    disconnect?.();
    fields = [];
    viewport.replaceChildren();
    models.set(p, block);
    p.dataset.block = block.kind;
    if (block.kind === 'table') drawTable();
    else drawFlow();
    for (const field of viewport.querySelectorAll('textarea')) field.readOnly = !host.editable();
  }
  p.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing || !host.editable()) return;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      leave();
    }
  });
  p.addEventListener('input', e => {
    e.stopPropagation();
    if (!e.isComposing && host.editable()) host.save();
  });
  for (const type of ['copy', 'paste', 'dblclick']) p.addEventListener(type, e => e.stopPropagation());
  paint();
  return () => focus(0);
}
