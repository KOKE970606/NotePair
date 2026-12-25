const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

// 最小可用 DOM 替身：支持 selector、dataset、属性、事件与焦点保留检测。
function createMiniDom() {
  const listeners = new Map();
  let activeElement = null;
  const parseAttrs = raw => {
    const out = {};
    for (const m of raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) out[m[1]] = m[2] ?? '';
    return out;
  };
  function makeEl(tag, attrs = {}) {
    const children = [];
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const elListeners = new Map();
    const dataset = {};
    const attrsMap = {};
    const styleProps = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id: attrs.id || '',
      get hidden() { return Object.hasOwn(attrsMap, 'hidden'); },
      set hidden(v) {
        if (v) {
          attrsMap.hidden = '';
          if (activeElement && el.contains(activeElement)) activeElement = null;
        } else delete attrsMap.hidden;
      },
      contains(target) { return target === el || children.some(c => c.contains(target)); },
      disabled: Object.hasOwn(attrs, 'disabled'),
      isConnected: true,
      title: attrs.title || '',
      alt: attrs.alt || '',
      placeholder: attrs.placeholder || '',
      value: attrs.value || '',
      selectionStart: 0,
      selectionEnd: 0,
      scrollTop: 0,
      scrollLeft: 0,
      clientWidth: 640,
      clientHeight: 480,
      offsetWidth: 640,
      offsetHeight: 480,
      textContent: '',
      _innerHTML: '',
      children,
      parentElement: null,
      parentNode: null,
      dataset,
      _listeners: elListeners,
      style: {
        left: '10px', top: '10px', width: '', height: '', transform: '', backgroundColor: '', position: '', filter: '',
        setProperty(k, v) { styleProps.set(k, v); },
        removeProperty(k) { styleProps.delete(k); },
        getPropertyValue(k) { return styleProps.get(k) || ''; },
      },
      classList: {
        add(...names) { for (const n of names) if (n) classes.add(n); },
        remove(...names) { for (const n of names) classes.delete(n); },
        toggle(n, force) { const next = force === undefined ? !classes.has(n) : !!force; next ? classes.add(n) : classes.delete(n); return next; },
        contains(n) { return classes.has(n); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const n of String(v || '').split(/\s+/).filter(Boolean)) classes.add(n); },
      setAttribute(k, v) {
        const s = String(v);
        attrsMap[k] = s;
        if (k === 'id') el.id = s;
        if (k === 'title') el.title = s;
        if (k === 'alt') el.alt = s;
        if (k === 'placeholder') el.placeholder = s;
        if (k === 'class') el.className = s;
        if (k.startsWith('data-')) dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = s;
      },
      getAttribute(k) { return Object.hasOwn(attrsMap, k) ? attrsMap[k] : null; },
      hasAttribute(k) { return Object.hasOwn(attrsMap, k); },
      removeAttribute(k) { delete attrsMap[k]; },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === 'object') {
            if (n.parentElement) n.remove();
            n.parentElement = el;
            n.parentNode = el;
            children.push(n);
          }
        }
      },
      appendChild(n) { el.append(n); return n; },
      prepend(n) {
        if (n && typeof n === 'object') {
          n.parentElement = el; n.parentNode = el; children.unshift(n);
        }
      },
      replaceChildren(...nodes) { children.length = 0; el.append(...nodes); },
      remove() {
        if (!el.parentElement) return;
        const i = el.parentElement.children.indexOf(el);
        if (i >= 0) el.parentElement.children.splice(i, 1);
        el.parentElement = el.parentNode = null;
      },
      focus() { activeElement = el; },
      blur() { if (activeElement === el) activeElement = null; el.dispatch('blur'); },
      select() { el.selectionStart = 0; el.selectionEnd = el.value.length; },
      setRangeText(text, start, end) {
        el.value = el.value.slice(0, start) + text + el.value.slice(end);
        el.setSelectionRange(start + text.length, start + text.length);
      },
      setSelectionRange(a, b) { el.selectionStart = a; el.selectionEnd = b; },
      addEventListener(type, fn) {
        const list = elListeners.get(type) || [];
        list.push(fn);
        elListeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = elListeners.get(type) || [];
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatch(type, ev = {}) {
        const e = { type, target: el, stopPropagation() {}, preventDefault() {}, stopImmediatePropagation() {}, ...ev };
        let cur = el;
        while (cur) {
          for (const fn of [...(cur._listeners?.get(type) || [])]) fn(e);
          if (type === 'blur') break; // 输入框失焦不冒泡成窗口失焦。
          cur = cur.parentElement;
        }
        return e;
      },
      getBoundingClientRect: () => ({ left: 20, top: 20, right: 200, bottom: 80, width: 180, height: 60 }),
      cloneNode(deep) {
        const copy = makeEl(tag, { ...attrsMap, class: el.className });
        copy.textContent = el.textContent;
        if (deep) copy.append(...children.map(c => c.cloneNode(true)));
        return copy;
      },
      hasPointerCapture: () => false,
      showPopover() { this.popoverOpen = true; },
      hidePopover() { this.popoverOpen = false; },
      setPointerCapture() {},
      releasePointerCapture() {},
      closest(sel) {
        let cur = el;
        while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
        return null;
      },
      matches: sel => sel.split(',').some(s => matchesOne(el, s.trim())),
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const walk = cur => {
          for (const ch of cur.children) {
            if (parts.some(p => matchesDesc(ch, p, el))) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      get firstChild() { return children[0] || null; },
      get innerHTML() { return el._innerHTML; },
      set innerHTML(html) {
        el._innerHTML = String(html);
        children.length = 0;
        const stack = [el];
        const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
        let m;
        while ((m = re.exec(el._innerHTML))) {
          if (m[1]) {
            if (stack.length > 1) stack.pop();
          } else if (m[2]) {
            const tagName = m[2];
            const child = makeEl(tagName, parseAttrs(m[3] || ''));
            stack.at(-1).append(child);
            const isVoid = ['img', 'input', 'hr', 'br'].includes(tagName.toLowerCase());
            if (!m[4] && !isVoid) stack.push(child);
          } else if (m[5]) {
            const txt = m[5].trim();
            if (txt && stack.at(-1).children.length === 0) stack.at(-1).textContent += txt;
          }
        }
      },
    };
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }
  function matchesOne(el, sel) {
    if (!sel) return false;
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch && el.tagName !== tagMatch[0].toUpperCase()) return false;
    const stripped = sel.replace(/\[[^\]]*\]/g, '');
    for (const m of stripped.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(m[1])) return false;
    for (const m of stripped.matchAll(/#([\w-]+)/g)) if (el.id !== m[1]) return false;
    for (const m of sel.matchAll(/\[([\w-]+)(?:(\^=|=)"?([^\]"]+)"?)?\]/g)) {
      const [, attr, op, val] = m;
      const actual = el.hasAttribute(attr)
        ? el.getAttribute(attr)
        : attr.startsWith('data-')
          ? el.dataset[attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]
          : undefined;
      if (!op) { if (actual === undefined) return false; }
      else if (op === '=') { if (String(actual) !== val) return false; }
      else if (op === '^=') { if (!String(actual ?? '').startsWith(val)) return false; }
    }
    return true;
  }
  function matchesDesc(el, sel, scope) {
    const tokens = sel.split(/\s+/).filter(t => t !== '>');
    if (!matchesOne(el, tokens.at(-1))) return false;
    let cur = el.parentElement;
    for (let i = tokens.length - 2; i >= 0; i--) {
      while (cur && cur !== scope && !matchesOne(cur, tokens[i])) cur = cur.parentElement;
      if (!cur || cur === scope) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  const body = makeEl('body');
  const viewport = makeEl('main', { id: 'viewport' });
  const board = makeEl('div', { id: 'board' });
  const kitSticker = makeEl('button', { id: 'kitSticker' });
  viewport.append(board);
  body.append(viewport, kitSticker);
  const byId = id => (id === 'board' ? board : id === 'viewport' ? viewport : id === 'kitSticker' ? kitSticker : body.querySelector('#' + id));
  const document = {
    body,
    documentElement: makeEl('html'),
    get activeElement() { return activeElement; },
    getElementById: byId,
    createElement: tag => tag === 'canvas'
      ? { getContext: () => ({ measureText: text => ({ width: text.length * 8 }) }) }
      : makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener(type, fn) { const l = listeners.get(type) || []; l.push(fn); listeners.set(type, l); },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    elementsFromPoint: () => [],
  };
  return { document, body, board, viewport, kitSticker, makeEl };
}

test('涂鸦板空白右键按落点放入图片，右键只移除该图，撤销恢复，跨日选图失效', async () => {
  const { dom, ui, sandbox, state, api, patches } = createEnv();
  const node = dom.makeEl('div', { class: 'note is-sketch', 'data-id': 'art' });
  dom.board.append(node);
  const item = { id: 'art', kind: 'note', color: '#ffffff', width: 640, height: 480, day: state.today,
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '参考', shapes: [], edges: [], strokes: [] }) };
  state.items = [item];
  sandbox.mountSketchEditor(node, item);
  const find = s => node.querySelector(s);
  const board = sandbox.sketchEditors.get(item.id);
  const picker = find('.sketch-image-files'), insert = find('.insert-image');
  const open = () => find('.sketch-svg').dispatch('contextmenu', { clientX: 220, clientY: 180 });
  let picked = 0;
  picker.click = () => { picked++; };
  picker.files = [{ type: 'image/png', name: '参考.png', size: 3 }];
  sandbox.Image = class { naturalWidth = 120; naturalHeight = 80; async decode() {} };
  const uploads = [];
  api.uploadImage = async data => { uploads.push(data); return { ok: true, assetId: 'asset-001' }; };
  open();
  assert.equal(insert.hidden, false);
  assert.equal(find('.insert-label').textContent, '放入图片');
  insert.dispatch('click');
  assert.equal(picked, 1);
  picker.onchange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads[0].noteId, 'art');
  const shape = JSON.parse(patches.at(-1).body).shapes[0];
  assert.equal(shape.kind, 'image');
  assert.deepEqual([shape.x, shape.y, shape.w, shape.h], [140, 120, 120, 80]);
  assert.equal(find('.ctx-del').getAttribute('aria-label'), '移除图片');
  open();
  assert.equal(insert.hidden, true);
  assert.equal(find('.rclick-tear-label').textContent, '移除图片');
  ui.set('en');
  assert.equal(find('.rclick-tear-label').textContent, 'Remove image');
  find('.sketch-rclick-slip').querySelector('.menu-item').dispatch('click');
  board.flush();
  assert.deepEqual(JSON.parse(patches.at(-1).body).shapes, []);
  board.handleKey({ key: 'z', ctrlKey: true, stopPropagation() {}, preventDefault() {} });
  board.flush();
  assert.deepEqual(JSON.parse(patches.at(-1).body).shapes, [shape]);
  find('.sketch-svg').dispatch('contextmenu', { clientX: 420, clientY: 280 });
  assert.equal(insert.hidden, false);
  assert.equal(find('.insert-label').textContent, 'Insert image');
  insert.dispatch('click');
  assert.equal(picked, 2);
  state.today = '2026-12-22';
  picker.onchange();
  assert.equal(uploads.length, 1);
});

const paperOrder = read('town.js').match(/let boardOrder[\s\S]*?^}/m)[0];

function createEnv(initialLocale = 'zh-CN') {
  const dom = createMiniDom();
  const ui = create(initialLocale);
  const patches = [];
  const announced = [];
  const stickerCalls = [];
  let apiGets = 0;
  let uploads = 0;

  const state = {
    today: '2026-12-21',
    viewDate: '2026-12-21',
    editable: true,
    accountEditable: true,
    accountName: 'alice',
    templateScope: 'scope-1',
    items: [],
    detached: [],
    stickers: [],
    stickerLibrary: [{ art: 'u-57bffd04-a220-4b20-a688-81d786b601c1', name: '抱笔熊' }],
  };
  const api = {
    composition() {},
    patch: data => patches.push(data),
    sticker: async data => {
      stickerCalls.push(data);
      if (data.action === 'read') return { ok: false };
      return { ok: false, error: '纸张或账号已变化，请重新放图' };
    },
    uploadImage: async () => { uploads++; return { ok: false, error: '请使用 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片' }; },
    readImage: async () => '',
    get: async () => { apiGets++; return state; },
    onSketchSticker() {},
  };

  const sandbox = {
    NotePair: ui,
    document: dom.document,
    window: null,
    viewport: dom.viewport,
    board: dom.board,
    town: true,
    state,
    api,
    nodes: new Map(),
    floatId: null,
    isHistory: () => state.today !== state.viewDate,
    select() {},
    announce: msg => announced.push(msg),
    pendingImages: new Set(),
    kbVisible: () => false,
    SKETCH_COLOR: '#ffffff',
    STAR_KEY: /^[a-z0-9]{4,16}$/,
    boardWidth: () => 800,
    innerWidth: 1280, innerHeight: 800,
    sketchAssist: { open() {} },
    stageImages: (_k, fn, finished) => fn().finally(finished),
    readFileBase64: async () => 'AAAA',
    Image: class { constructor() { return Object.assign(dom.makeEl('img'), { decode: async () => {} }); } },
    HTMLImageElement: class { static [Symbol.hasInstance](el) { return el.tagName === 'IMG'; } },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: fn => fn?.(),
    setTimeout: () => 1,
    clearTimeout() {},
    crypto: globalThis.crypto,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Blob, Uint8Array, atob,
    addEventListener: dom.body.addEventListener, removeEventListener: dom.body.removeEventListener,
    CSS: { escape: s => s },
    render(next) { Object.assign(state, next); },
    rough: { svg: () => ({ linearPath: () => dom.makeEl('path'), path: () => dom.makeEl('path'), ellipse: () => dom.makeEl('path'), line: () => dom.makeEl('path'), circle: () => dom.makeEl('path'), rectangle: () => dom.makeEl('path') }) },
    PerfectFreehand: { getStroke: () => [] },
    DoodleTemplates: require('./doodle-templates.js'),
  };
  sandbox.window = sandbox;
  const vmCtx = vm.createContext(sandbox);
  vm.runInContext(paperOrder, vmCtx);
  for (const f of ['board-words.js', 'doodle-words.js', 'town-stickers.js', 'town-sketch.js']) {
    vm.runInContext(read(f), vmCtx);
  }
  const refs = vm.runInContext('({ townStickers, sketchEditors, sketchLocaleRefreshers, mountSketchEditor })', vmCtx);
  Object.assign(sandbox, refs);
  return { dom, ui, state, api, patches, announced, stickerCalls, sandbox, getApiGets: () => apiGets, getUploads: () => uploads };
}

test('涂鸦板标题、旧版添一件、组合输入、撤销重做、双板与销毁再挂载均随语言安全刷新', () => {
  const env = createEnv('zh-CN');
  const { dom, ui, patches, state, sandbox } = env;

  const tplBody = JSON.stringify({
    kind: 'sketch', v: 1, title: '涂鸦板',
    shapes: [
      { id: 'lbl', kind: 'text', tplRole: 'label', tplGroup: 'g1', text: '清单', x: 20, y: 20, w: 80, h: 30, fontSize: 18 },
      { id: 'add1', kind: 'rect', tplRole: 'add', tplGroup: 'g1', text: '', x: 20, y: 60, w: 120, h: 36, fontSize: 16 },
      { id: 's1', kind: 'rect', text: '周五带雨伞', x: 20, y: 120, w: 140, h: 50, fontSize: 18, fill: '#fff0ad', stroke: '#3d3228', textColor: '#3d3228', seed: 1 },
    ],
    edges: [], strokes: [],
  });
  const customBody = JSON.stringify({ kind: 'sketch', v: 1, title: '周五', shapes: [], edges: [], strokes: [] });
  const enNamedBody = JSON.stringify({ kind: 'sketch', v: 1, title: 'Sketchboard', shapes: [], edges: [], strokes: [] });

  const n1 = dom.makeEl('div', { class: 'note is-sketch', 'data-id': 'b1' });
  const n2 = dom.makeEl('div', { class: 'note is-sketch', 'data-id': 'b2' });
  const n3 = dom.makeEl('div', { class: 'note is-sketch', 'data-id': 'b3' });
  dom.board.append(n1, n2, n3);
  const item1 = { id: 'b1', kind: 'note', color: '#ffffff', width: 640, height: 480, day: state.today, body: tplBody };
  const item2 = { id: 'b2', kind: 'note', color: '#ffffff', width: 640, height: 480, day: state.today, body: customBody };
  const item3 = { id: 'b3', kind: 'note', color: '#ffffff', width: 640, height: 480, day: state.today, body: enNamedBody };
  state.items = [item1, item2, item3];

  sandbox.mountSketchEditor(n1, item1, false);
  sandbox.mountSketchEditor(n2, item2, false);
  sandbox.mountSketchEditor(n3, item3, false);
  // 与 town-boot 的顺序一致，语言回调之后用同一份旧快照再走一遍编辑器同步。
  ui.onChange(() => {
    for (const row of state.items) sandbox.sketchEditors.get(row.id)?.sync(row);
  });
  // 预览挂载不得增加刷新监听
  const beforePreview = sandbox.sketchLocaleRefreshers.size;
  for (let i = 0; i < 3; i++) {
    const svg = sandbox.mountSketchEditor(dom.makeEl('div'), { ...item1, id: 'pv-' + i }, true);
    assert.equal(svg.querySelector('.doodle-add').hasAttribute('tabindex'), false);
  }
  assert.equal(sandbox.sketchLocaleRefreshers.size, beforePreview);

  // 中文初始态
  assert.equal(n1.querySelector('.sketch-title-btn').textContent, '涂鸦板');
  assert.equal(n2.querySelector('.sketch-title-btn').textContent, '周五');
  assert.equal(n3.querySelector('.sketch-title-btn').textContent, 'Sketchboard');
  assert.equal(n1.querySelector('.doodle-add-text').textContent, '＋ 添一件');
  assert.equal(n1.querySelector('.doodle-add').getAttribute('aria-label'), '清单添一件');

  // 折起缩略卡标题也同步
  const strip = dom.makeEl('div');
  n1.append(strip);
  sandbox.sketchEditors.get('b1').renderThumb(strip);
  assert.equal(strip.querySelector('.sketch-fold-title').textContent, '涂鸦板');

  // 点开默认标题按 Esc 取消：不写入
  n1.querySelector('.sketch-title-btn').dispatch('click');
  const titleInput = n1.querySelector('.sketch-title-input');
  assert.equal(titleInput.value, '');
  assert.equal(titleInput.placeholder, '涂鸦板');
  titleInput.dispatch('keydown', { key: 'Escape' });
  titleInput.blur();
  assert.equal(patches.length, 0);

  // 切换到英文：默认标题变英文，自定义「周五」和「Sketchboard」不变，添一件分组名照录
  ui.set('en');
  assert.equal(n1.querySelector('.sketch-title-btn').textContent, 'Sketchboard');
  assert.equal(strip.querySelector('.sketch-fold-title').textContent, 'Sketchboard');
  assert.equal(n2.querySelector('.sketch-title-btn').textContent, '周五');
  assert.equal(n3.querySelector('.sketch-title-btn').textContent, 'Sketchboard');
  assert.equal(n1.querySelector('.doodle-add-text').textContent, '+ Add item');
  assert.equal(n1.querySelector('.doodle-add').getAttribute('aria-label'), 'Add item to 清单');
  assert.equal(n1.querySelector('.sketch-dock').getAttribute('aria-label'), 'Sketch toolbar');
  assert.equal(n1.querySelector('.sketch-templates-label').textContent, 'Templates');
  assert.equal(n1.querySelector('.rclick-tear-label').textContent, 'Tear off');
  assert.equal(patches.length, 0);

  assert.equal(strip.querySelector('.doodle-add-text').textContent, '+ Add item');
  for (const key of ['Enter', ' ']) {
    n1.querySelector('.doodle-add').dispatch('keydown', { key });
    const field = n1.querySelector('.sketch-card-textarea');
    assert.equal(dom.document.activeElement, field);
    assert.match(field.placeholder, /Enter/);
    ui.set('zh-CN');
    assert.equal(field.placeholder, '写一件事，回车放好…');
    field.dispatch('keydown', { key: 'Escape' });
    ui.set('en');
  }
  // 模拟在文字卡组合输入期间切换语言：原节点、焦点、选区、草稿保留且零写入
  const ta = n1.querySelector('.sketch-card-textarea');
  const card = n1.querySelector('.sketch-text-card');
  const editShape = n1.querySelector('[data-shape-id="s1"]');
  // 编辑器按纸面坐标命中图元，空白双击会新建自由文字。
  n1.querySelector('.sketch-svg').dispatch('dblclick', { target: editShape, clientX: 80, clientY: 160 });
  assert.equal(ta.value, '周五带雨伞');
  assert.equal(card.hidden, false);
  assert.equal(card.popoverOpen, true);
  ta.value = '周五带雨伞和帽子';
  ta.focus();
  ta.setSelectionRange(2, 5);
  ta.dispatch('compositionstart');
  ta.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.equal(card.popoverOpen, true);
  ui.set('zh-CN');
  assert.equal(n1.querySelector('.sketch-card-textarea'), ta);
  assert.equal(dom.document.activeElement, ta);
  assert.equal(ta.value, '周五带雨伞和帽子');
  assert.equal(ta.selectionStart, 2);
  assert.equal(ta.selectionEnd, 5);
  assert.equal(patches.length, 0);
  ta.dispatch('compositionend');

  // 提交编辑后切换并验证 Ctrl+Z / Ctrl+Y 撤销重做正常
  const editor1 = sandbox.sketchEditors.get('b1');
  ta.value = '周五带雨伞和帽子';
  ta.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.equal(card.popoverOpen, false);
  assert.ok(editor1.flush());
  assert.equal(patches.length, 1);
  assert.equal(JSON.parse(patches.at(-1).body).shapes.find(s => s.id === 's1').text, '周五带雨伞和帽子');
  ui.set('en');
  editor1.sync({ ...item1 });
  assert.equal(editor1.assistBody(), patches[0].body);
  assert.equal(editor1.handleKey({ key: 'z', ctrlKey: true, stopPropagation() {}, preventDefault() {} }), true);
  assert.ok(editor1.flush());
  assert.equal(JSON.parse(patches.at(-1).body).shapes.find(s => s.id === 's1').text, '周五带雨伞');
  editor1.sync({ ...item1, body: patches[0].body });
  assert.equal(editor1.assistBody(), patches[1].body);
  ui.set('zh-CN');
  ui.set('en');
  assert.equal(patches.length, 2);
  assert.equal(editor1.handleKey({ key: 'y', ctrlKey: true, stopPropagation() {}, preventDefault() {} }), true);
  assert.ok(editor1.flush());
  assert.equal(JSON.parse(patches.at(-1).body).shapes.find(s => s.id === 's1').text, '周五带雨伞和帽子');

  // 销毁 b1 后切换语言不再触发 b1 的刷新
  editor1.dispose();
  sandbox.sketchEditors.delete('b1');
  assert.equal(sandbox.sketchLocaleRefreshers.size, 2);
  ui.set('zh-CN');
  assert.equal(n1.querySelector('.sketch-title-btn').textContent, 'Sketchboard');
  assert.equal(n2.querySelector('.sketch-title-btn').textContent, '周五');
  assert.equal(patches.length, 3);
  const remounted = dom.makeEl('section');
  dom.board.append(remounted);
  sandbox.mountSketchEditor(remounted, item1);
  assert.equal(sandbox.sketchLocaleRefreshers.size, 3);
  ui.set('en');
  assert.equal(remounted.querySelector('.sketch-title-btn').textContent, 'Sketchboard');
  assert.equal(patches.length, 3);
});

test('已确认的旧主机不分发新图案，已有旧熊原样显示，换新版主机恢复两页图案', async () => {
  const { dom, sandbox, state, stickerCalls } = createEnv();
  const picker = dom.document.getElementById('stickerPicker');
  const count = page => picker.querySelectorAll('[data-grid="' + page + '"] [data-art]').length;
  state.stickers = [{ id: 'old', art: 'bear-pencil', w: 80, h: 80, x: 50, y: 70, weight: 0, rim: '#ffffff', version: 1 }];
  state.paperExtras = false;
  sandbox.townStickers.sync(state);
  assert.deepEqual([count('builtin'), count('arrows')], [7, 8]);
  const legacy = dom.board.querySelector('.board-sticker').firstChild;
  assert.equal(legacy.src, '../assets/looseleaf/doodle/bear-pencil.png');
  // 取候选集末尾一张，能区分新旧主机的默认随机图。
  vm.runInContext('Math.random = () => .999', sandbox);
  dom.kitSticker.dispatch('click', { detail: 0 });
  await settled();
  assert.equal(stickerCalls.at(-1).sticker.art, 'daisy');
  state.paperExtras = true;
  sandbox.townStickers.sync(state);
  assert.deepEqual([count('builtin'), count('arrows')], [21, 18]);
  assert.equal(dom.board.querySelector('.board-sticker').firstChild, legacy);
  dom.kitSticker.dispatch('click', { detail: 0 });
  await settled();
  assert.equal(stickerCalls.at(-1).sticker.art, 'origami');
});

test('贴纸选择器三页签与同名自定义贴纸，切换零写入不重置页签，面板撕掉失败按当前语言提示', async () => {
  const env = createEnv('zh-CN');
  const { dom, ui, state, sandbox, announced, stickerCalls, getApiGets } = env;
  const anchor = dom.makeEl('button');
  dom.body.append(anchor);
  const model = { id: 'stk1', art: 'arrow-up-right', weight: 3, rim: '#ffe197', version: 1 };
  let applyCalls = 0;
  sandbox.townStickers.open(anchor, () => model, async () => { applyCalls++; }, 'p1');
  const picker = dom.document.getElementById('stickerPicker');
  assert.equal(picker.getAttribute('aria-label'), '更换贴纸');
  assert.equal(picker.querySelector('[data-page="arrows"]').getAttribute('aria-pressed'), 'true');
  assert.equal(picker.querySelector('[data-art="arrow-up-right"]').getAttribute('aria-pressed'), 'true');
  assert.equal(picker.querySelector('[data-weight="3"]').getAttribute('aria-pressed'), 'true');
  assert.equal(picker.querySelector('[data-rim="#ffe197"]').getAttribute('aria-pressed'), 'true');

  // 切到「我的贴纸」，同名自定义「抱笔熊」应保留原中文名
  picker.querySelector('[data-page="mine"]').dispatch('click');
  const mineTile = picker.querySelector('[data-grid="mine"] [data-art="u-57bffd04-a220-4b20-a688-81d786b601c1"]');
  assert.equal(mineTile.getAttribute('aria-label'), '抱笔熊');

  // 切换为英文：不重置页签、不重拉图库、不保存，内置与箭头更新为英文，自定义贴纸原名保留
  const callsBefore = stickerCalls.length;
  const getsBefore = getApiGets();
  ui.set('en');
  assert.equal(picker.hidden, false);
  assert.equal(picker.getAttribute('aria-label'), 'Change sticker');
  assert.equal(picker.querySelector('[data-page="mine"]').getAttribute('aria-pressed'), 'true');
  assert.equal(picker.querySelector('[data-grid="builtin"] [data-art="you-flight"]').getAttribute('aria-label'), 'YouBear launches a plane');
  assert.equal(picker.querySelector('[data-grid="builtin"] [data-art="bear-pencil"]'), null);
  assert.equal(picker.querySelector('[data-grid="arrows"] [data-art="arrow-up-right"]').getAttribute('aria-label'), 'Up-right arrow');
  assert.equal(mineTile.getAttribute('aria-label'), '抱笔熊');
  assert.equal(picker.querySelector('.sticker-more').getAttribute('aria-label'), 'More');
  assert.equal(picker.querySelector('.sticker-tear span').textContent, 'Remove sticker');
  assert.equal(picker.querySelector('[data-weight="3"]').getAttribute('aria-pressed'), 'true');
  assert.equal(picker.querySelector('[data-rim="#ffe197"]').getAttribute('aria-pressed'), 'true');
  assert.equal(stickerCalls.length, callsBefore);
  assert.equal(getApiGets(), getsBefore);
  assert.equal(applyCalls, 0);

  // 模拟主进程中文错误：英文界面必须映射为英文，不回显主机中文
  sandbox.state.stickers = [{ ...model, x: 10, y: 10, w: 60, h: 60 }];
  sandbox.townStickers.sync(state);
  const boardStk = dom.board.querySelector('.board-sticker');
  assert.equal(boardStk.getAttribute('aria-label'), 'Change sticker');
  // 首次同步会切换账号并关闭上面的替身会话，从真实面板入口再打开。
  boardStk.dispatch('click', { detail: 0 });
  assert.equal(picker.hidden, false);
  picker.querySelector('.sticker-tear').dispatch('click');
  await new Promise(r => setImmediate(r));
  assert.equal(stickerCalls.at(-1).remove, true);
  assert.equal(announced.at(-1), 'The board or account changed. Please try again.');
  assert.doesNotMatch(announced.at(-1), /[\u4e00-\u9fff]/);
});

test('town.js 涂鸦板移动把手与撤销纸屑堆随语言刷新', () => {
  const dom = createMiniDom();
  const ui = create('zh-CN');
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  vm.runInNewContext(read('photo-words.js'), { NotePair: ui });
  vm.runInNewContext(read('doodle-words.js'), { NotePair: ui });
  const note = dom.makeEl('div', { class: 'note is-sketch' });
  const grip = dom.makeEl('div', { class: 'grip' });
  grip.setAttribute('aria-label', ui.t('sketchTools.moveSketch'));
  note.append(grip);
  const pile = dom.makeEl('button', { class: 'tear-pile is-sketch-pile', 'data-sketch-undo': '1' });
  pile.setAttribute('aria-label', ui.t('sketchTools.undoTear'));
  dom.board.append(note, pile);

  const townJs = read('town.js');
  const start = townJs.indexOf('if (typeof NotePair !== \'undefined\' && NotePair.onChange)');
  const end = townJs.indexOf('\n}', start) + 2;
  assert.ok(start > 0 && end > start);
  const helper = townJs.slice(townJs.indexOf('function localizeSketchGrip'), townJs.indexOf('function createNode(item)'));
  let history = false;
  vm.runInNewContext(helper + townJs.slice(start, end), {
    NotePair: ui,
    document: dom.document,
    photoWord: k => ui.t('photo.' + k),
    localizePhotoNode() {},
    floatId: null, isHistory: () => history, actionWord: k => ui.t('action.' + k),
  });
  ui.set('en');
  assert.equal(grip.getAttribute('aria-label'), 'Move sketchboard');
  assert.equal(pile.getAttribute('aria-label'), 'Undo sketchboard removal');
  ui.set('zh-CN');
  assert.equal(grip.getAttribute('aria-label'), '移动涂鸦板');
  assert.equal(pile.getAttribute('aria-label'), '撤销删除涂鸦板');
  assert.equal(grip.title, ui.t('action.move'));
  history = true;
  ui.set('en');
  assert.match(grip.title, /desktop copy/);
  assert.match(grip.getAttribute('aria-label'), /sketchboard out/);
});

const settled = () => new Promise(resolve => setImmediate(resolve));
function mountEnglish(sheet = {}) {
  const env = createEnv('en');
  const { dom, sandbox, state, ui } = env;
  const node = dom.makeEl('section', { class: 'note is-sketch' });
  const item = { id: 'paper', day: state.today, width: 640, height: 480, body: JSON.stringify({
    kind: 'sketch', v: 1, title: '草图纸', shapes: [], edges: [], strokes: [], ...sheet,
  }) };
  state.items.push(item);
  dom.board.append(node);
  sandbox.townStickers.sync(state);
  sandbox.mountSketchEditor(node, item);
  const editor = sandbox.sketchEditors.get(item.id);
  ui.onChange(() => { sandbox.townStickers.sync(state); editor.sync(state.items[0]); });
  return { ...env, item, editor, node, find: sel => node.querySelector(sel) };
}

// 复用实际涂鸦编辑器、菜单和进度接收代码，只替换原生对话框、文件写入与网络。
function exportFixture() {
  const env = mountEnglish({ canvasHeight: 20000 });
  const { sandbox, item, api, dom } = env;
  const calls = [];
  let progress, timer;
  api.onSketchProgress = fn => { progress = fn; };
  api.exportSketch = (...args) => new Promise(resolve => calls.push({ args, resolve }));
  Object.assign(sandbox, {
    isSketch: row => row.id === item.id, isDrink: () => false,
    starEntry() {}, flagEntries() {}, actionWord: key => key,
    setTimeout(fn, ms) { timer = { fn, ms }; return timer; },
    clearTimeout(handle) { if (handle === timer) timer = null; },
  });
  const src = read('town.js');
  vm.runInContext(src.slice(src.indexOf('const ICONS ='), src.indexOf('function iconButton')) +
    src.slice(src.indexOf('let sketchExport ='), src.indexOf('function foldEntry')), sandbox);
  const menu = () => sandbox.menuEntries(item);
  const run = () => menu().find(([key]) => key === 'exportImage')[2]();
  return { ...env, calls, run, menu, progress, timer: () => timer,
    slip: () => dom.body.querySelector('.sketch-export-status'),
    label: () => dom.body.querySelector('.sketch-export-label')?.textContent };
}

test('整板导出按实绘行数显示进度，写入不假报百分比，切语言与重复点选不重启，完成只显示文件名', async () => {
  const { calls, run, progress, timer, slip, label, item, ui, editor, dom, sandbox } = exportFixture();
  const saving = run();
  assert.equal(slip().dataset.phase, 'prepare');
  assert.equal(slip().getAttribute('role'), 'status');
  assert.deepEqual(calls[0].args, [item.id, editor.assistBody(), 'en']);
  await run();
  assert.equal(calls.length, 1);
  progress({ id: 'other', phase: 'render', done: 1024, total: 2048 });
  assert.equal(slip().dataset.phase, 'prepare');
  progress({ id: item.id, phase: 'render', done: 2048, total: 40000 });
  const percent = slip().querySelector('.sketch-export-progress');
  assert.equal(percent.textContent, '5%');
  assert.equal(slip().style.getPropertyValue('--rendered'), '5%');
  ui.set('zh-CN');
  assert.equal(label(), '正在生成长图');
  progress({ id: item.id, phase: 'write', done: 1, total: 1 });
  assert.ok(percent.hidden);
  assert.equal(percent.textContent, '');
  assert.match(label(), /写入文件/);
  assert.ok(!timer());
  dom.document.hidden = true;
  calls[0].resolve({ ok: true, name: 'C:\\private\\boards\\分镜.png' });
  await saving;
  assert.equal(label(), '已导出 分镜.png');
  assert.ok(!timer(), '窗口隐藏时保留完成纸条');
  dom.document.hidden = false;
  sandbox.timeSketchExport();
  progress({ id: item.id, phase: 'render', done: 1, total: 3 });
  assert.equal(slip().dataset.phase, 'success');
  ui.set('en');
  assert.equal(label(), 'Exported 分镜.png');
  assert.ok(timer().ms >= 4000);
  timer().fn();
  assert.equal(slip(), null);
});

test('面板、浮窗与历史涂鸦板的更多菜单保留导出，去掉放入图片与存墙入口', () => {
  const { menu, state, sandbox, item, ui } = exportFixture();
  for (const locale of ['zh-CN', 'en']) {
    ui.set(locale);
    for (const floating of [false, true]) {
      sandbox.floatId = floating ? item.id : null;
      for (const day of [state.today, '2026-12-17']) {
        state.viewDate = item.day = day;
        const entries = menu();
        assert.equal(entries.some(([key]) => key === 'insertImage' || key === 'saveSketchPhoto'), false);
        assert.ok(entries.some(([key, text]) => key === 'exportImage' && text === (locale === 'en' ? 'Export long image' : '导出长图')));
        assert.ok(entries.some(([key]) => key === 'templateSave'));
      }
    }
  }
});

test('历史板导出取消或失败，窗口或账号变化后忽略旧结果', async () => {
  const { calls, run, menu, slip, label, item, state, sandbox, ui } = exportFixture();
  state.viewDate = item.day = '2026-12-17';
  ui.set('zh-CN');
  const cancel = run();
  calls.at(-1).resolve({ canceled: true });
  await cancel;
  assert.equal(slip(), null);
  for (const errorCode of ['failed', 'changed']) {
    const saving = run();
    calls.at(-1).resolve({ errorCode });
    await saving;
    assert.equal(slip().dataset.phase, 'error');
    assert.match(label(), /[\u4e00-\u9fff]/);
    ui.set('en');
    assert.doesNotMatch(label(), /[\u4e00-\u9fff]/);
    ui.set('zh-CN');
  }
  for (const change of [{ accountName: 'other' }, { viewDate: state.today }, { templateScope: 'another' }, { items: [] }]) {
    const saving = run();
    sandbox.syncSketchExport({ ...state, ...change });
    calls.at(-1).resolve({ ok: true, name: 'private.png' });
    await saving;
    assert.equal(slip(), null);
  }
  sandbox.pendingImages.add(item.id);
  const count = calls.length;
  await run();
  assert.match(label(), /完成编辑/);
  assert.equal(calls.length, count);
  state.accountEditable = false;
  assert.ok(!menu().some(([key]) => key === 'exportImage'));
});

// 模拟 IPC 重新创建对象，以及同一个主机版本下的多次本机广播。
function pendingSketch() {
  const env = mountEnglish({ title: '最初' });
  const { editor, item, state, find } = env;
  const title = () => find('.sketch-title-btn').textContent;
  function rename(value) {
    find('.sketch-title-btn').dispatch('click');
    const input = find('.sketch-title-input');
    input.value = value;
    input.dispatch('keydown', { key: 'Enter' });
    assert.ok(editor.flush());
    return editor.assistBody();
  }
  function receive(body, revision = 3) {
    const next = { ...item, revision, body };
    state.items[0] = next;
    editor.sync(next);
  }
  const press = key => editor.handleKey({ key, ctrlKey: true, preventDefault() {}, stopPropagation() {} });
  receive(item.body);
  return { ...env, title, rename, receive, press };
}

test('发稿到回执之间重复收到旧正文副本，换语言和回执都不回退标题或清空历史', () => {
  const { item, editor, ui, patches, title, rename, receive, press } = pendingSketch();
  const edited = rename('周五');
  for (const locale of ['zh-CN', 'en']) {
    receive(item.body);
    ui.set(locale);
    assert.equal(title(), '周五');
    assert.equal(editor.assistBody(), edited);
  }
  receive(edited);
  assert.equal(patches.length, 1);
  assert.ok(press('z'));
  assert.equal(title(), '最初');
  assert.ok(press('y'));
  assert.equal(title(), '周五');
});

test('连续改稿和撤销重做期间只接受最后一稿的回执，旧版本不能盖掉新版本', () => {
  const { item, editor, patches, title, rename, receive, press } = pendingSketch();
  const one = rename('一稿');
  const two = rename('二稿');
  receive(one);
  receive(item.body);
  assert.equal(title(), '二稿');
  assert.ok(press('z') && editor.flush());
  receive(two);
  assert.equal(title(), '一稿');
  receive(one);
  assert.ok(press('y') && editor.flush());
  receive(two, 4);
  receive(one, 3);
  assert.equal(title(), '二稿');
  assert.equal(patches.length, 4);
  assert.ok(press('z'));
});

test('旧回执与真实换稿可区分，同版本新内容和更高版本恢复旧文都能正常接管', () => {
  for (const restoreOriginal of [true, false]) {
    const { item, ui, patches, title, rename, receive, press } = pendingSketch();
    rename('本机');
    ui.set('zh-CN');
    if (restoreOriginal) receive(item.body, 4);
    else receive(JSON.stringify({ ...JSON.parse(item.body), title: '另一端' }));
    assert.equal(title(), restoreOriginal ? '最初' : '另一端');
    assert.equal(press('z'), false);
    assert.equal(patches.length, 1);
  }
});

test('快速撤销回到原稿，重复的起点不能冒充最后回执', () => {
  const { item, editor, title, rename, receive, press } = pendingSketch();
  const changed = rename('新稿');
  assert.ok(press('z') && editor.flush());
  const reverted = editor.assistBody();
  assert.equal(reverted, item.body);
  receive(item.body);
  receive(changed);
  assert.equal(title(), '最初');
  receive(reverted);
  assert.ok(press('y'));
  assert.equal(title(), '新稿');
});

test('两次改名立刻撤销，首稿与最终稿相同，迟到的二稿不能覆盖或抹掉重做', () => {
  const { editor, title, rename, receive, press } = pendingSketch();
  const one = rename('一稿');
  const two = rename('二稿');
  assert.ok(press('z') && editor.flush());
  for (const body of [one, one, two, one]) {
    receive(body);
    assert.equal(title(), '一稿');
  }
  assert.ok(press('y'));
  assert.equal(title(), '二稿');
});

test('英文冷启动、草图纸哨兵、标题输入、分栏和连线不改样例，收到新稿后仍同步', () => {
  const { ui, dom, item, find, editor, patches, state } = mountEnglish({
    shapes: [{ id: 'box', kind: 'rect', x: 20, y: 60, w: 130, h: 45, text: 'Friday', sampleText: 'Friday', fontSize: 16 }],
    edges: [{ id: 'line', fromPos: { x: 40, y: 200 }, toPos: { x: 200, y: 200 }, label: 'Yes', sampleLabel: 'Yes', seed: 1 }],
  });
  const title = find('.sketch-title-btn'), input = find('.sketch-title-input');
  assert.equal(title.textContent, 'Sketchboard');
  title.dispatch('click');
  ui.set('zh-CN');
  assert.equal(input.value, '');
  assert.equal(input.placeholder, '涂鸦板');
  input.blur();
  editor.flush();
  assert.equal(editor.assistBody(), item.body);
  title.dispatch('click');
  input.value = '周五';
  input.setSelectionRange(0, 1);
  input.dispatch('compositionstart');
  ui.set('en');
  assert.equal(dom.document.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['周五', 0, 1]);
  assert.equal(editor.flush(), false);
  input.dispatch('compositionend');
  input.dispatch('keydown', { key: 'Escape' });
  editor.flush();
  assert.equal(patches.length, 0);
  title.dispatch('click');
  input.value = 'Sketchboard';
  input.dispatch('keydown', { key: 'Enter' });
  editor.flush();
  ui.set('zh-CN');
  assert.equal(title.textContent, 'Sketchboard');
  assert.equal(JSON.parse(patches[0].body).title, 'Sketchboard');
  const ta = find('.sketch-card-textarea');
  find('.sketch-svg').dispatch('dblclick', { clientX: 80, clientY: 100 });
  ta.dispatch('keydown', { key: 'Tab' });
  ta.value += '周五';
  ui.set('en');
  assert.equal(find('.column-tip').hidden, false);
  assert.match(find('.column-tip').textContent, /Tab/);
  assert.equal(ta.value, 'Friday\t周五');
  ta.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  editor.flush();
  find('.sketch-svg').dispatch('dblclick', { clientX: 120, clientY: 220 });
  assert.equal(ta.value, 'Yes');
  ta.value = '带伞';
  ui.set('zh-CN');
  assert.equal(ta.placeholder, '写一句连线说明…');
  assert.equal(find('.ribbon-bar').hidden, true);
  assert.equal(patches.length, 2);
  ta.dispatch('keydown', { key: 'Enter' });
  editor.flush();
  const saved = JSON.parse(patches[2].body);
  assert.deepEqual([saved.edges[0].label, saved.edges[0].sampleLabel], ['带伞', 'Yes']);
  assert.deepEqual([saved.shapes[0].text, saved.shapes[0].sampleText], ['Friday\t周五', 'Friday']);
  ui.set('en');
  state.items[0] = { ...item, body: JSON.stringify({ ...saved, title: '另一端' }) };
  editor.sync(state.items[0]);
  assert.equal(title.textContent, '另一端');
  assert.equal(editor.handleKey({ key: 'z', ctrlKey: true }), false);
});

test('面板点击纸面子元素只抬起所属整张纸，独立贴纸单独激活', () => {
  const { board, makeEl } = createMiniDom();
  const listener = read('town.js').match(/const raiseTarget =[\s\S]*?board\.addEventListener\('beforeinput',.*?\);/)[0];
  vm.runInNewContext(paperOrder + '\n' + listener, { board, town: true });
  const photo = makeEl('section', { class: 'note photo' });
  const sticker = makeEl('button', { class: 'board-sticker' });
  const text = makeEl('section', { class: 'note' });
  const sketch = makeEl('section', { class: 'note is-sketch' });
  const papers = [photo, sticker, text, sketch];
  board.append(...papers);
  const order = el => Number(el.style.getPropertyValue('--board-order'));
  for (const [parent, child, type] of [[photo, 'img', 'pointerdown'], [sticker, 'img', 'pointerdown'],
    [sketch, 'svg', 'focusin'], [text, 'p', 'beforeinput']]) {
    const target = makeEl(child);
    parent.append(target);
    const previous = Math.max(...papers.map(order));
    target.dispatch(type, { button: 0 });
    assert.ok(order(parent) > previous);
    assert.equal(order(target), 0);
  }
  const before = papers.map(order);
  board.dispatch('pointerdown', { button: 0 });
  assert.deepEqual(papers.map(order), before, '点空白不重排纸张');
  assert.deepEqual(board.children, papers, '抬起时不重挂节点');
});

test('纯文字四边能拉出连线，也能接线，搬动改字后仍随文字边界走', () => {
  const shapes = [
    { id: 'first', kind: 'text', text: '出发', x: 100, y: 100, w: 80, h: 40, fontSize: 20 },
    { id: 'last', kind: 'text', text: '到达', x: 400, y: 100, w: 80, h: 40, fontSize: 20 },
    { id: 'box', kind: 'rect', x: 100, y: 300, w: 80, h: 40, text: '准备' },
  ];
  const { find, editor, sandbox, dom, item } = mountEnglish({ shapes });
  sandbox.DoodleSnap = require('./doodle-snap.js');
  const svg = find('.sketch-svg');
  const point = (x, y) => ({ button: 0, pointerId: 1, clientX: x + 20, clientY: y + 20 });
  const press = key => editor.handleKey({ key, ctrlKey: true, preventDefault() {}, stopPropagation() {} });
  const edges = () => {
    assert.ok(editor.flush());
    return JSON.parse(editor.assistBody()).edges.map(e => [e.fromId, e.toId]);
  };
  const select = (x, y) => {
    svg.dispatch('pointerdown', point(x, y));
    svg.dispatch('pointerup', point(x, y));
  };
  select(140, 120);
  assert.deepEqual(svg.querySelectorAll('.ui-hit-port').map(p => p.dataset.port).sort(), ['e', 'n', 's', 'w']);
  find('[data-port="e"]').dispatch('pointerdown', point(195, 120));
  svg.dispatch('pointermove', point(440, 120));
  assert.equal(find('[data-snap-target]')?.dataset.snapTarget, 'last');
  svg.dispatch('pointerup', point(440, 120));
  assert.deepEqual(edges(), [['first', 'last']]);
  const line = () => find('.edge-hit').getAttribute('d');
  assert.match(line(), /^M 184\.0 120\.0 Q .* 396\.0 120\.0$/);
  select(140, 320);
  find('[data-port="n"]').dispatch('pointerdown', point(140, 285));
  svg.dispatch('pointerup', point(140, 120));
  const both = [['first', 'last'], ['box', 'first']];
  assert.deepEqual(edges(), both);
  svg.dispatch('pointerdown', point(140, 120));
  svg.dispatch('pointermove', point(180, 120));
  svg.dispatch('pointerup', point(180, 120));
  const moved = line();
  assert.match(moved, /^M 224\.0 120\.0 /);
  svg.dispatch('dblclick', point(180, 120));
  const input = find('.sketch-card-textarea');
  // 模拟 Chrome 关闭浮层至下一帧之间的窗口。设 hidden 不会马上释放焦点。
  Object.defineProperty(find('.sketch-text-card'), 'hidden', { value: false, writable: true });
  assert.equal(dom.document.activeElement, input);
  input.value = '出发\n到车站';
  find('.sketch-measure').offsetWidth = 94;
  input.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.notEqual(dom.document.activeElement, input);
  const edited = line();
  assert.match(edited, /^M 252\.0 /);
  press('z');
  assert.equal(line(), moved);
  press('y');
  assert.equal(line(), edited);
  assert.deepEqual(edges(), both);
  const print = sandbox.mountSketchEditor(dom.makeEl('div'), { ...item, id: 'print', body: editor.assistBody() }, true);
  assert.equal(print.querySelectorAll('.edge-group').length, 2);
  assert.equal(print.querySelector('.ui-hit-port'), null);
});

test('涂鸦板和导出预览都把图片、贴纸画在后写的字上，命中、拖动和撤销遵守同层顺序', () => {
  const shapes = [
    { id: 'photo', kind: 'image', assetId: 'photo001', x: 50, y: 60, w: 100, h: 100 },
    { id: 'arrow', kind: 'sticker', art: 'arrow-up', x: 100, y: 60, w: 100, h: 100, weight: 0, rim: '#ffffff', seed: 1 },
    { id: 'text', kind: 'text', text: '印在下面', x: 50, y: 60, w: 260, h: 100 },
  ];
  const { find, editor, sandbox, dom, item } = mountEnglish({ shapes });
  sandbox.DoodleSnap = require('./doodle-snap.js');
  const svg = find('.sketch-svg');
  const checkOrder = (root, ids) => {
    const order = root.querySelectorAll('.shape-group').map(node => node.dataset.shapeId);
    assert.deepEqual(order, ['text', ...ids]);
    const layers = root.querySelector('.sketch-viewport').children.map(layer => layer.className);
    assert.ok(layers.indexOf('sketch-layer-media') > layers.indexOf('sketch-layer-shapes'));
    assert.ok(layers.indexOf('sketch-layer-media') < layers.indexOf('sketch-layer-front'));
  };
  checkOrder(svg, ['photo', 'arrow']);
  const drag = end => {
    const event = { button: 0, pointerId: 1, clientY: 110, clientX: 95 };
    svg.dispatch('pointerdown', event);
    event.clientX += 40;
    svg.dispatch('pointermove', event);
    checkOrder(svg, ['arrow', 'photo']);
    svg.dispatch(end, event);
    assert.ok(editor.flush());
  };
  drag('pointercancel');
  checkOrder(svg, ['photo', 'arrow']);
  drag('pointerup');
  const body = editor.assistBody();
  const after = JSON.parse(body);
  assert.equal(after.shapes.find(s => s.id === 'photo').x, 90);
  assert.deepEqual(after.shapes.find(s => s.id === 'text'), shapes[2]);
  svg.dispatch('contextmenu', { clientX: 145, clientY: 105 });
  assert.equal(find('.rclick-tear-label').textContent, 'Remove image');
  const printed = sandbox.mountSketchEditor(dom.makeEl('div'), { ...item, body, id: 'print' }, true,
    new Map([['photo001', 'blob:print']]));
  checkOrder(printed, ['arrow', 'photo']);
  assert.equal(printed.querySelector('.sketch-layer-ui'), null);
  assert.equal(printed.querySelectorAll('.sketch-layer-media image').length, 2);
  assert.ok(editor.handleKey({ key: 'z', ctrlKey: true, preventDefault() {}, stopPropagation() {} }));
  assert.ok(editor.flush());
  checkOrder(svg, ['photo', 'arrow']);
  assert.deepEqual(JSON.parse(editor.assistBody()).shapes, shapes);
});

test('激活后加减只缩放板内内容，普通滚轮不接管，翻阅、平移、复原与切换语言不改稿', () => {
  const { node, find, editor, ui, patches, state } = mountEnglish({ canvasHeight: 12000 });
  const stage = find('.sketch-stage'), svg = find('.sketch-svg'), zoom = find('.sketch-zoom');
  svg.getBoundingClientRect = () => ({ left: 20 - stage.scrollLeft, top: 20 - stage.scrollTop });
  const wheel = (deltaY, ctrlKey = false) => stage.dispatch('wheel', { clientX: 220, clientY: 180, deltaY, ctrlKey });
  const key = (key, code = '') => editor.handleKey({ key, code, ctrlKey: !code, preventDefault() {}, stopPropagation() {} });
  node.closest('#viewport').getBoundingClientRect = () => ({ left: 0, top: 0, right: 960, bottom: 720 });
  // 这张长板没有横向溢出内容，复原时浏览器会把水平滚动位置限制回零。
  let scrollX = 0;
  Object.defineProperty(stage, 'scrollLeft', {
    get: () => scrollX,
    set(x) { scrollX = Math.max(0, Math.min(x, stage.clientWidth * (Number(svg.style.zoom || 1) - 1))); },
  });
  stage.scrollTop = 960;
  const smaller = find('.zoom-out'), larger = find('.zoom-in');
  node.style.width = '640px';
  node.style.height = '480px';
  const frame = () => [node.style.width, node.style.height];
  smaller.dispatch('click');
  smaller.dispatch('click');
  assert.equal(zoom.textContent, '75%');
  assert.deepEqual(frame(), ['640px', '480px']);
  assert.equal(svg.style.zoom, '0.75');
  assert.equal(stage.scrollTop, 660);
  assert.equal(editor.clientToWorld(170, 260).y, 1200);
  assert.equal(editor.clientToWorld(170, 200).x, 200);
  stage.dispatch('wheel', { deltaY: 100, preventDefault: () => assert.fail('普通滚轮应保留原生滚动') });
  assert.equal(zoom.textContent, '75%');
  node.dispatch('pointerdown');
  zoom.dispatch('click');
  larger.dispatch('click');
  larger.dispatch('click');
  wheel(-100);
  assert.equal(zoom.textContent, '125%');
  assert.equal(stage.scrollTop, 1260);
  assert.equal(stage.scrollLeft, 80);
  assert.deepEqual(frame(), ['640px', '480px']);
  assert.equal(editor.clientToWorld(340, 260).y, 1200);
  assert.equal(editor.clientToWorld(340, 260).x, 320);
  const point = editor.clientToWorld(220, 180);
  wheel(100, true);
  assert.equal(zoom.textContent, '110%');
  assert.ok(Math.abs(editor.clientToWorld(220, 180).x - point.x) < .001);
  assert.ok(Math.abs(editor.clientToWorld(220, 180).y - point.y) < .001);
  wheel(-100, true);
  assert.equal(zoom.textContent, '125%');
  ui.set('zh-CN');
  assert.match(zoom.title, /125%.*回到 100%/);
  assert.match(smaller.title, /缩小/);
  assert.match(larger.title, /放大/);
  key(' ', 'Space');
  stage.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: 220, clientY: 260 });
  stage.dispatch('pointermove', { pointerId: 3, clientX: 170, clientY: 160 });
  stage.dispatch('pointerup', { pointerId: 3 });
  assert.equal(editor.clientToWorld(340, 260).y, 1280);
  assert.equal(editor.clientToWorld(340, 260).x, 360);
  key('0');
  assert.equal(svg.style.zoom, '');
  assert.ok(!node.classList.contains('sketch-scaled'));
  for (let i = 0; i < 30; i++) key('-');
  assert.equal(zoom.textContent, '5%');
  assert.equal(smaller.disabled, true);
  for (let i = 0; i < 30; i++) key('+');
  assert.equal(zoom.textContent, '400%');
  assert.equal(larger.disabled, true);
  zoom.dispatch('click');
  assert.equal(zoom.textContent, '100%');
  state.viewDate = '2026-12-20';
  smaller.dispatch('click');
  assert.equal(zoom.textContent, '90%');
  assert.equal(editor.flush(), true);
  assert.equal(patches.length, 0);
});

test('Ctrl 平移不抢输入法，取消或丢失捕获后不粘手，也不写入撤销历史', () => {
  const { node, find, dom, editor, patches } = mountEnglish({ canvasHeight: 6000 });
  const stage = find('.sketch-stage'), title = find('.sketch-title-input');
  const p = { button: 0, ctrlKey: true, pointerId: 7, clientX: 220, clientY: 260 };
  node.dispatch('pointerdown');
  find('.sketch-title-btn').dispatch('click');
  title.dispatch('compositionstart');
  stage.dispatch('pointerdown', p);
  assert.ok(!stage.classList.contains('panning'));
  const zoom = () => stage.dispatch('wheel', { ...p, deltaY: -120 });
  zoom();
  assert.equal(editor.zoom, 1);
  assert.equal(dom.document.activeElement, title);
  title.dispatch('compositionend');
  for (const end of ['pointercancel', 'lostpointercapture']) {
    const top = stage.scrollTop;
    stage.dispatch('pointerdown', p);
    assert.ok(stage.classList.contains('panning'));
    zoom();
    assert.equal(editor.zoom, 1);
    stage.dispatch('pointermove', { ...p, clientY: 160 });
    stage.dispatch(end, p);
    assert.ok(!stage.classList.contains('panning'));
    stage.dispatch('pointermove', p);
    assert.equal(stage.scrollTop, top + 100);
    assert.equal(dom.document.activeElement, title);
  }
  assert.equal(editor.flush(), true);
  node.focus();
  assert.equal(editor.handleKey({ key: 'z', ctrlKey: true }), false);
  assert.deepEqual(patches, []);
});

test('长板缩放并平移后落笔仍用原纸坐标，不把视图比例存进手账', () => {
  const { node, find, editor } = mountEnglish({ canvasHeight: 6000 });
  const stage = find('.sketch-stage'), svg = find('.sketch-svg');
  node.dispatch('pointerdown');
  svg.getBoundingClientRect = () => ({ left: 20 - stage.scrollLeft, top: 20 - stage.scrollTop });
  const p = { button: 0, pointerId: 1, clientX: 220, clientY: 260 };
  for (let i = 0; i < 3; i++) find('.zoom-in').dispatch('click');
  assert.equal(find('.sketch-zoom').textContent, '150%');
  stage.scrollTop = 2160;
  stage.scrollLeft = 100;
  find('[data-tool="pen-marker"]').dispatch('click');
  svg.dispatch('pointerdown', p);
  svg.dispatch('pointerup', p);
  assert.ok(editor.flush());
  const saved = JSON.parse(editor.assistBody());
  assert.deepEqual(saved.strokes[0].points[0].slice(0, 2), [200, 1600]);
  assert.equal(saved.canvasHeight, 6000);
  assert.equal(saved.zoom, undefined);
});

test('长板保留原比例和纸长，滚动后按整张纸的坐标落笔，历史可滚动但不可写', () => {
  const shapes = [{ id: 'first', kind: 'rect', x: 50, y: 60, w: 130, h: 80, text: '第一格' }];
  const { find, editor, state, patches, ui } = mountEnglish({ canvasHeight: 15100, shapes });
  const stage = find('.sketch-stage'), svg = find('.sketch-svg');
  assert.equal(stage.offsetHeight, 480);
  assert.equal(svg.style.minHeight, '15100px');
  assert.equal(svg.hasAttribute('viewBox'), false);
  stage.scrollTop = 13500;
  svg.getBoundingClientRect = () => ({ left: 20, top: 20 - stage.scrollTop });
  find('[data-tool="pen-marker"]').dispatch('click');
  const stroke = () => {
    const p = { button: 0, pointerId: 1, clientX: 90, clientY: 240 };
    svg.dispatch('pointerdown', p);
    svg.dispatch('pointerup', p);
    assert.ok(editor.flush());
  };
  stroke();
  const saved = JSON.parse(editor.assistBody());
  assert.equal(saved.canvasHeight, 15100);
  assert.deepEqual(saved.shapes, shapes);
  assert.equal(saved.strokes[0].points[0][1], 13720);
  ui.set('zh-CN');
  assert.equal(stage.scrollTop, 13500);
  state.viewDate = '2026-12-20';
  stroke();
  assert.equal(patches.length, 1);
  assert.ok(stage.classList.contains('has-template'));
});

test('贴近底边拖动会滚动续纸，松手只记一步，撤销和取消能还原原尺寸', () => {
  const shape = { id: 'first', kind: 'rect', x: 50, y: 60, w: 130, h: 80, text: '第一格' };
  const { find, editor, patches, sandbox } = mountEnglish({ shapes: [shape] });
  const stage = find('.sketch-stage'), svg = find('.sketch-svg');
  sandbox.DoodleSnap = require('./doodle-snap.js');
  Object.defineProperty(svg, 'clientHeight', { get: () => parseFloat(svg.style.minHeight) || 480 });
  svg.getBoundingClientRect = () => ({ left: 20, top: 20 - stage.scrollTop });
  const frames = new Map();
  let seq = 0;
  sandbox.requestAnimationFrame = callback => { frames.set(++seq, callback); return seq; };
  sandbox.cancelAnimationFrame = id => frames.delete(id);
  function move(end) {
    stage.scrollTop = 0;
    const pointer = { button: 0, pointerId: 2, clientX: 100, clientY: 120 };
    svg.dispatch('pointerdown', pointer);
    pointer.clientY = 483;
    svg.dispatch('pointermove', pointer);
    for (let n = 1; n <= 10; n++) for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(n * 16);
    }
    assert.ok(stage.scrollTop > 0);
    svg.dispatch(end, pointer);
    assert.equal(frames.size, 0);
    assert.ok(editor.flush());
  }
  move('pointercancel');
  assert.equal(patches.length, 0);
  assert.equal(svg.clientHeight, 480);
  move('pointerup');
  const saved = JSON.parse(editor.assistBody());
  assert.ok(saved.shapes[0].y > 480);
  assert.equal(saved.shapes[0].h, shape.h);
  assert.ok(saved.canvasHeight > saved.shapes[0].y + shape.h);
  assert.equal(svg.clientHeight, saved.canvasHeight);
  assert.ok(editor.handleKey({ key: 'z', ctrlKey: true, preventDefault() {}, stopPropagation() {} }));
  assert.ok(editor.flush());
  assert.equal(svg.clientHeight, 480);
  assert.deepEqual(JSON.parse(editor.assistBody()).shapes, [shape]);
});

test('切换保留画笔、墨色、形状预览和滚动，拖动取消不写入', () => {
  const { find, ui, dom, editor, patches, node } = mountEnglish();
  const stage = find('.sketch-stage'), pen = find('[data-tool="pen-marker"]'), ink = node.querySelectorAll('.ink-dot')[3];
  pen.dispatch('click');
  ink.dispatch('click');
  stage.scrollTop = 46;
  const cursor = stage.style.getPropertyValue('--cur-tool');
  ui.set('zh-CN');
  assert.ok(cursor && pen.classList.contains('is-active') && ink.classList.contains('is-active'));
  assert.equal(stage.style.getPropertyValue('--cur-tool'), cursor);
  assert.equal(ink.title, '松绿');
  assert.equal(stage.scrollTop, 46);
  for (const [sel, n] of [['.size-btn', 3], ['.card-color-dot', 7], ['.ribbon-dot', 6], ['.fill-dot', 7], ['.ink-dot', 6], ['[data-frame]', 4], ['.tool-item', 8]]) {
    const buttons = node.querySelectorAll(sel);
    assert.equal(buttons.length, n);
    for (const btn of buttons) assert.ok(btn.title && btn.title === btn.getAttribute('aria-label'));
  }
  find('[data-tool="rect"]').dispatch('pointerdown', { button: 0, clientX: 5, clientY: 5 });
  dom.body.dispatch('pointermove', { clientX: 75, clientY: 70 });
  const ghost = dom.body.querySelector('.sketch-drag-ghost');
  assert.equal(ghost.textContent, '圆角框');
  ui.set('en');
  assert.equal(ghost.textContent, 'Rounded box');
  dom.body.dispatch('pointercancel');
  assert.equal(dom.body.querySelector('.sketch-drag-ghost'), null);
  editor.flush();
  assert.equal(patches.length, 0);
});

test('面板与板内都能换图、改边、撕掉，切换时保留图源和正在拖动的贴纸，历史只读', async () => {
  const { ui, dom, state, sandbox, api, editor, find, patches, stickerCalls } = mountEnglish();
  const panel = dom.document.getElementById('stickerPicker');
  const click = async sel => { panel.querySelector(sel).dispatch('click'); await settled(); };
  const mine = state.stickerLibrary[0].art;
  api.sticker = async data => {
    stickerCalls.push(data);
    if (data.action === 'read') return { ok: true, url: 'data:image/png;base64,AAAA' };
    assert.equal(data.action, 'place');
    state.stickers = data.remove ? [] : [{ ...data.sticker, version: data.sticker.version + 1 }];
    sandbox.townStickers.sync(state);
    return { ok: true };
  };
  dom.kitSticker.dispatch('click', { detail: 0 });
  await settled();
  assert.equal(panel.hidden, false);
  await click('[data-art="notepair"]');
  const original = state.stickers[0];
  assert.deepEqual([original.w, original.h], [184, 56]);
  await click('[data-page="arrows"]');
  await click('[data-art="arrow-rise"]');
  assert.ok(state.stickers[0].h > state.stickers[0].w);
  await click('[data-art="arrow-up-right"]');
  await click('[data-weight="0"]');
  assert.equal(state.stickers[0].weight, 0);
  await click('[data-rim="#ffe197"]');
  assert.equal(state.stickers[0].weight, 3);
  await click('[data-weight="6"]');
  const piece = dom.board.querySelector('.board-sticker');
  const image = piece.firstChild, before = stickerCalls.length;
  assert.match(decodeURIComponent(image.src), /rotate\(-45 48 48\)/);
  assert.equal(state.stickers[0].seed, original.seed);
  assert.equal(state.stickers[0].id, original.id);
  ui.set('zh-CN');
  assert.equal(piece.firstChild, image);
  assert.equal(stickerCalls.length, before);
  assert.equal(panel.querySelector('[data-art="arrow-up-right"]').getAttribute('aria-pressed'), 'true');
  await click('[data-page="mine"]');
  await click('[data-art="' + mine + '"]');
  const picture = piece.firstChild;
  assert.equal(picture.src, 'blob:x');
  piece.dispatch('pointerdown', { button: 0, pointerId: 5, clientX: 50, clientY: 50 });
  dom.body.dispatch('pointermove', { pointerId: 5, clientX: 90, clientY: 90 });
  const ghost = dom.body.querySelector('.sticker-ghost');
  assert.ok(ghost);
  const count = stickerCalls.length;
  ui.set('en');
  assert.equal(dom.body.querySelector('.sticker-ghost'), ghost);
  dom.body.dispatch('pointercancel', { pointerId: 5 });
  assert.equal(dom.body.querySelector('.sticker-ghost'), null);
  assert.equal(piece.firstChild, picture);
  assert.equal(stickerCalls.length, count);
  piece.dispatch('click', { detail: 0 });
  await click('.sticker-tear');
  assert.equal(state.stickers.length, 0);
  assert.equal(state.stickerLibrary[0].art, mine);

  find('[data-tool="sticker"]').dispatch('click', { detail: 0 });
  assert.equal(panel.hidden, false);
  await click('[data-page="arrows"]');
  await click('[data-art="arrow-down-left"]');
  await click('[data-weight="3"]');
  editor.flush();
  const shape = JSON.parse(patches.at(-1).body).shapes[0];
  assert.equal(shape.art, 'arrow-down-left');
  assert.equal(shape.weight, 3);
  const arrow = find('.shape-group image');
  assert.match(decodeURIComponent(arrow.getAttribute('href')), /rotate\(135 48 48\)/);
  const n = patches.length;
  ui.set('zh-CN');
  assert.equal(patches.length, n);
  assert.equal(find('.shape-group image'), arrow);
  assert.equal(panel.hidden, false);
  await click('[data-page="mine"]');
  await click('[data-art="' + mine + '"]');
  editor.flush();
  assert.equal(JSON.parse(patches.at(-1).body).shapes[0].art, mine);
  assert.equal(stickerCalls.filter(d => d.action === 'read').length, 1);
  await click('.sticker-tear');
  editor.flush();
  assert.equal(JSON.parse(patches.at(-1).body).shapes.length, 0);
  assert.equal(state.stickerLibrary[0].name, '抱笔熊');

  state.viewDate = '2026-12-20';
  state.editable = false;
  state.stickers = [original];
  sandbox.townStickers.sync(state);
  const calls = [patches.length, stickerCalls.length];
  ui.set('en');
  assert.equal(dom.kitSticker.hidden, true);
  dom.board.querySelector('.board-sticker').dispatch('click', { detail: 0 });
  find('[data-tool="sticker"]').dispatch('click', { detail: 0 });
  editor.flush();
  assert.equal(panel.hidden, true);
  assert.deepEqual([patches.length, stickerCalls.length], calls);
});

test('异步读图、导入与跨板移动按完成时的语言提示，未知异常不回显', async () => {
  const { ui, dom, api, editor, state, sandbox, announced, patches, stickerCalls, getApiGets, getUploads } = mountEnglish();
  const art = state.stickerLibrary[0].art;
  const model = { kind: 'sticker', id: 'my-sticker', art, x: 40, y: 60, w: 60, h: 60, seed: 2, weight: 3, rim: '#ffffff', version: 2 };
  state.stickers = [model];
  sandbox.townStickers.sync(state);
  ui.set('zh-CN');
  await settled();
  const image = dom.board.querySelector('.board-sticker img');
  assert.equal(image.alt, '暂不可用');
  ui.set('en');
  assert.equal(image.alt, 'Unavailable');
  assert.equal(stickerCalls.length, 1);
  assert.deepEqual([patches.length, getApiGets(), getUploads()], [0, 0, 0]);
  api.sticker = async data => {
    stickerCalls.push(data);
    return { ok: false, error: data.action === 'move' ? '请先更新主机，再使用贴纸' : '内部异常' };
  };
  editor.acceptSticker(model, { x: 100, y: 120 });
  await settled();
  assert.equal(stickerCalls.at(-1).action, 'move');
  assert.equal(announced.at(-1), 'Update the host to use stickers.');
  assert.equal(JSON.parse(editor.assistBody()).shapes.length, 0);
  dom.board.querySelector('.board-sticker').dispatch('click', { detail: 0 });
  const input = dom.document.querySelector('#stickerPicker input');
  input.files = [{ type: 'image/tiff', size: 10 }, { type: 'image/jpeg', size: 8388609 }, { type: 'image/png', size: 8388608, name: '抱笔熊' }];
  input.dispatch('change');
  await settled();
  assert.equal(stickerCalls.filter(d => d.action === 'upload').length, 1);
  assert.equal(stickerCalls.at(-1).name, '抱笔熊');
  assert.deepEqual(announced.slice(-3), [ui.t('stickers.invalidImage'), ui.t('stickers.invalidImage'), ui.t('stickers.uploadFailed')]);
  assert.equal(sandbox.townStickers.stickerError('constructor', 'moveFailed'), ui.t('stickers.moveFailed'));
  assert.equal(patches.length, 0);
});
