// 纸上表格与流程。表格、节点都用原生文本框，正文的回车、缩进和选区不接管格内输入。
import { blockText, canGrow, flowFromRows, flowLevels, readTable, sheetRows } from './blocks.js';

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

function field(parent, value, name, update) {
  const el = make('textarea', 'paper-field', parent);
  el.rows = 1;
  el.value = value;
  el.spellcheck = false;
  el.setAttribute('aria-label', name);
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
      const x = b.offsetLeft + b.parentElement.offsetLeft;
      const y = b.offsetTop + b.parentElement.offsetTop;
      return { x, y, w: b.offsetWidth, h: b.offsetHeight };
    });
    block.edges.forEach(({ from, to }, i) => {
      const a = coords[from], b = coords[to];
      let x, y, line;
      if (horizontal) {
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
    host.status('这一块已经很长了，另起一块继续写吧');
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
        const el = field(cell, value, '第' + (r + 1) + '行，第' + (c + 1) + '列', v => { values[c] = v; });
        fields.push(el);
        if (!r) el.placeholder = '列' + (c + 1);
        cell.addEventListener('click', e => { if (e.target === cell) el.focus(); });
        cell.addEventListener('contextmenu', e => host.menu(e, [
          ['下方加一行', () => addRow(r, c)],
          ['右侧加一列', () => allowed(rows.length, width + 1) && change(() => {
            rows.forEach(row => row.splice(c + 1, 0, ''));
            return r * (width + 1) + c + 1;
          })],
          rows.length > 1 && ['删去这行', () => change(() => {
            rows.splice(r, 1);
            return Math.min(r, rows.length - 1) * width + c;
          })],
          width > 1 && ['删去这列', () => change(() => {
            rows.forEach(row => row.splice(c, 1));
            return r * (width - 1) + Math.min(c, width - 2);
          })],
          flowFromRows(rows) && ['画成流程图', () => change(() => {
            block = flowFromRows(rows);
            return 0;
          })],
          ['在下方写字', () => leave()],
          ['移除表格', () => leave(true)],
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
    if (edges.some(e => levels[e.to] <= levels[e.from])) canvas.classList.add('has-loop');
    const bands = Array.from({ length: Math.max(...levels) + 1 }, () => make('span', 'paper-level', canvas));
    const add = from => {
      if (allowed()) change(() => {
        const id = nodes.push('') - 1;
        edges.push({ from, to: id, label: '' });
        return id;
      });
    };
    const remove = id => {
      if (nodes.length === 1) return leave(true);
      change(() => {
        nodes.splice(id, 1);
        block.edges = edges.filter(e => e.from !== id && e.to !== id).map(e => ({
          ...e, from: e.from > id ? e.from - 1 : e.from, to: e.to > id ? e.to - 1 : e.to,
        }));
        return Math.min(id, nodes.length - 1);
      });
    };
    const boxes = nodes.map((value, id) => {
      const prev = edges.find(e => e.to === id)?.from;
      const box = make('span', 'paper-node', bands[levels[id]]);
      box.dataset.tint = String((levels[id] + box.parentElement.children.length - 1) % 4);
      const el = field(box, value, '流程节点' + (id + 1), v => { nodes[id] = v; });
      fields.push(el);
      el.placeholder = id ? '下一步' : '从这里开始';
      el.title = 'Tab 延伸，回车分支，Shift+Tab 回到上级';
      const button = make('button', 'paper-branch', box);
      button.type = 'button';
      button.tabIndex = -1;
      button.title = '接下一步';
      button.textContent = '+';
      button.addEventListener('click', () => add(id));
      box.addEventListener('contextmenu', e => host.menu(e, [
        ['接下一步', () => add(id)],
        ['添加分支', () => add(prev ?? id)],
        [direction === 'TD' ? '横向排列' : '纵向排列', () => change(() => {
          block.direction = direction === 'TD' ? 'LR' : 'TD';
          return id;
        })],
        nodes.length > 1 && ['移除节点', () => remove(id)],
        ['在下方写字', () => leave()],
        ['移除流程图', () => leave(true)],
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
      const label = field(canvas, edge.label, '连线条件' + (i + 1), v => { edge.label = v; });
      label.classList.add('paper-condition');
      label.tabIndex = -1;
      label.placeholder = '条件';
      label.title = '填写条件';
      label.addEventListener('keydown', e => {
        if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Tab') || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        focus(e.shiftKey ? edge.from : edge.to, false);
      });
      return label;
    });
    disconnect = connect(canvas, block, boxes, labels);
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
