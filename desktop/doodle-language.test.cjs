const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');

function makeNode(tag, attrs = {}) {
  const classes = new Set();
  const children = [];
  const listeners = new Map();
  const dataset = {};
  const attrsMap = { ...attrs };
  const styleProps = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    dataset,
    attrs: attrsMap,
    hidden: !!attrs.hidden,
    disabled: false,
    inert: false,
    open: false,
    value: '',
    textContent: '',
    _innerHTML: '',
    ariaLabel: '',
    children,
    parentElement: null,
    style: {
      setProperty(k, v) { styleProps.set(k, v); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
    },
    classList: {
      add(...names) { for (const n of names) if (n) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      contains(n) { return classes.has(n); },
    },
    set className(v) {
      classes.clear();
      for (const n of String(v || '').split(/\s+/).filter(Boolean)) classes.add(n);
    },
    get className() { return [...classes].join(' '); },
    set innerHTML(v) {
      node._innerHTML = String(v);
      children.length = 0;
      const m = String(v).match(/<path d="([^"]+)"/);
      if (m) {
        const pathEl = makeNode('path', { d: m[1] });
        const svgEl = makeNode('svg');
        svgEl.append(pathEl);
        node.append(svgEl);
      }
    },
    get innerHTML() { return node._innerHTML; },
    get firstChild() { return children[0] || null; },
    setAttribute(k, v) {
      attrsMap[k] = String(v);
      if (k === 'aria-label') node.ariaLabel = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return Object.hasOwn(attrsMap, k) ? attrsMap[k] : null; },
    append(...els) {
      for (const el of els) {
        if (el && typeof el === 'object') {
          el.parentElement = node;
          children.push(el);
        }
      }
    },
    replaceChildren(...els) {
      children.length = 0;
      node.append(...els);
    },
    hasChildNodes() { return children.length > 0; },
    remove() {
      if (!node.parentElement) return;
      const idx = node.parentElement.children.indexOf(node);
      if (idx >= 0) node.parentElement.children.splice(idx, 1);
      node.parentElement = null;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
    focus() { if (node._onFocus) node._onFocus(); },
    select() {},
    blur() { if (node.onblur) node.onblur(); },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (sel === 'textarea' && cur.tagName === 'TEXTAREA') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    getBoundingClientRect() { return { left: 10, top: 10, width: 120, height: 36, right: 130, bottom: 46 }; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (cur) => {
        for (const ch of cur.children) {
          if (matches(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    showModal() { node.open = true; },
    close() { node.open = false; node.dispatch('close'); },
    clientWidth: 1000,
    clientHeight: 680,
  };
  if (attrs.class) node.className = attrs.class;
  if (attrs['data-n']) node.dataset.n = String(attrs['data-n']);
  if (attrs['data-page']) node.dataset.page = String(attrs['data-page']);
  return node;
}

function matches(el, sel) {
  if (sel === 'button') return el.tagName === 'BUTTON';
  if (sel === 'text') return el.tagName === 'TEXT';
  if (sel === '.template-write') return el.classList.contains('template-write');
  if (sel === '.template-paper') return el.classList.contains('template-paper');
  if (sel === '.template-empty p') return el.tagName === 'P' && el.parentElement?.classList.contains('template-empty');
  if (sel === '[data-page]') return Object.hasOwn(el.dataset, 'page');
  if (sel === 'form button') return el.tagName === 'BUTTON' && el.parentElement?.tagName === 'FORM';
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  return el.tagName === sel.toUpperCase();
}

function makeGo() {
  const go = makeNode('button', { class: 'template-go' });
  go.append(makeNode('span', { class: 'template-action' }), makeNode('svg'), makeNode('span', { class: 'template-name' }));
  return go;
}

function createAssistEnv({ initialLocale = 'zh-CN', storage = new Map(), storageThrows = false, reduce = true } = {}) {
  const ui = create(initialLocale);
  const announcements = [];
  const applied = [];
  let storageWrites = 0;

  const dialog = makeNode('dialog', { id: 'sketchAssist' });
  const form = makeNode('form');
  const closeBtn = makeNode('button');
  form.append(closeBtn);
  const tabDaily = makeNode('button', { 'data-page': 'daily' });
  const tabMine = makeNode('button', { 'data-page': 'mine' });
  const mineCount = makeNode('span', { class: 'template-mine-count' });
  tabMine.append(mineCount);
  const graph = makeNode('div', { id: 'assistGraph' });
  const deck = makeNode('div', { id: 'templateDeck' });
  graph.append(deck);
  const status = makeNode('p', { id: 'assistStatus' });
  const footer = makeNode('footer');
  const counts = makeNode('div', { id: 'templateCounts' });
  const drop = makeNode('button', { class: 'template-remove' });
  const go = makeGo();
  footer.append(counts, drop, go);
  dialog.append(form, tabDaily, tabMine, graph, status, footer);

  const blankBody = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] });
  const fakeEditor = {
    flush: () => true,
    assistBody: () => blankBody,
  };
  const fakeStorage = {
    getItem(k) {
      if (storageThrows) throw new Error('EACCES');
      return storage.has(k) ? storage.get(k) : null;
    },
    setItem(k, v) {
      if (storageThrows) throw new Error('EACCES');
      storageWrites++;
      storage.set(k, v);
    },
  };

  const frames = new Map(), events = makeNode('window');
  let frame = 0, now = 1000;
  const advance = ms => {
    now += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const fn of callbacks) fn(now);
  };
  const sandbox = {
    NotePair: ui,
    window: null,
    globalThis: null,
    crypto: globalThis.crypto,
    Intl,
    document: {
      activeElement: null,
      getElementById: (id) => (id === 'sketchAssist' ? dialog : null),
      createElement: (tag) => {
        if (tag === 'canvas') return { getContext: () => ({ font: '', measureText: (s) => ({ width: [...s].length * 8 }) }) };
        return makeNode(tag);
      },
      body: makeNode('body'),
      querySelectorAll: () => [],
    },
    localStorage: fakeStorage,
    matchMedia: () => ({ matches: reduce }),
    requestAnimationFrame: fn => { frames.set(++frame, fn); return frame; },
    cancelAnimationFrame: id => frames.delete(id),
    performance: { now: () => now },
    ResizeObserver: class { observe() {} },
    state: {
      editable: true,
      accountEditable: true,
      accountName: 'tester',
      templateScope: 'scope-a',
      today: '2026-12-21',
      viewDate: '2026-12-21',
      items: [{ id: 'board-1', kind: 'note', color: '#ffffff', width: 672, height: 716, body: blankBody }],
    },
    sketchEditors: new Map([['board-1', fakeEditor]]),
    nodes: new Map(),
    board: makeNode('div'),
    viewport: makeNode('div'),
    floatId: null,
    isHistory: () => false,
    select: () => {},
    announce: (msg) => announcements.push(msg),
    parseSketchBody: (raw) => JSON.parse(raw),
    mountSketchEditor: (_el, paper) => {
      const sheet = JSON.parse(paper.body);
      const svg = makeNode('svg');
      const g = makeNode('g');
      const main = sheet.shapes.find((s) => s.id === 'main');
      if (main) {
        g.setAttribute('data-shape-id', main.id);
        const t = makeNode('text');
        t.textContent = main.text;
        g.append(t);
      }
      svg.append(g);
      return svg;
    },
    applyDoodleTemplate: async (item, spec) => {
      applied.push({ item, spec });
      return { id: item.id, inPlace: true };
    },
    setTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.addEventListener = events.addEventListener;

  for (const file of ['doodle-words.js', 'doodle-templates.js', 'doodle-cards.js']) {
    vm.runInNewContext(read(file), sandbox);
  }
  const sketchAssist = vm.runInNewContext(read('town-sketch-assist.js') + '\nsketchAssist;', sandbox);
  return {
    ui, sketchAssist, dialog, graph, deck, counts, drop, go, status, tabDaily, tabMine, events, advance, frames,
    action: go.querySelector('.template-action'), name: go.querySelector('.template-name'), state: sandbox.state,
    announcements, applied, storage, getWrites: () => storageWrites,
  };
}

test('模板册在 zh-CN → en → zh-CN 实时切换时保留状态、布局、改字草稿、延迟重绘且零写入', () => {
  const env = createAssistEnv({ initialLocale: 'zh-CN' });
  env.sketchAssist.open('board-1');
  assert.equal(env.deck.children[0].getAttribute('aria-label'), '周计划');
  assert.equal(env.action.textContent, '铺到这张板上');
  assert.equal(env.name.textContent, '周计划');

  // 切换到第二张（四象限）并改布局为 2
  env.deck.children[1].dispatch('click', { target: env.deck.children[1] });
  const layout2 = env.counts.querySelectorAll('button').find((b) => String(b.dataset.n) === '2');
  layout2.onclick();
  assert.equal(env.deck.children[1].getAttribute('aria-label'), '四象限');
  assert.equal(layout2.title, '左右两栏');

  // 在当前槽位打开编辑框模拟用户正在输入草稿
  const slot1 = env.deck.children[1];
  slot1.dispatch('click', { clientX: 20, clientY: 20, target: { closest: () => null } });
  const box = slot1.querySelector('.template-write');
  assert.ok(box, '应打开编辑框');
  assert.equal(box.ariaLabel, '改写文字');
  box.value = 'Keep My Draft';

  // 切换为英文：编辑中的槽位保留草稿和编辑框，其他可见文案立刻刷新，零写入零铺板
  env.ui.set('en');
  assert.equal(env.dialog.open, true);
  assert.equal(slot1.getAttribute('aria-label'), 'Priority matrix');
  assert.equal(slot1.querySelector('.template-write'), box);
  assert.equal(box.value, 'Keep My Draft');
  assert.equal(box.ariaLabel, 'Edit text');
  assert.equal(layout2.title, '2 columns');
  assert.equal(env.action.textContent, 'Use on this board');
  assert.equal(env.name.textContent, 'Priority matrix');
  assert.equal(env.applied.length, 0);
  assert.equal(env.getWrites(), 0);

  // 失焦完成编辑后，触发延迟重绘并保留用户改写
  box.blur();
  assert.equal(slot1.querySelector('.template-write'), null);
  assert.equal(slot1.preview.width, 672);
  const editedSheet = JSON.parse(slot1.preview.body);
  assert.equal(editedSheet.shapes.find((s) => s.id === 'main').text, 'Keep My Draft');
  assert.equal(editedSheet.shapes.find((s) => s.id === 'main').sampleText, 'What Comes First?');

  // 隐藏槽位应在切语言后清空并在翻页时按新语言重新渲染
  const farSlot = env.deck.children[6];
  assert.equal(farSlot.hidden, true);
  assert.equal(farSlot.hasChildNodes(), false);

  // 再切回简体中文，保持第二张和布局 2 及用户改写
  env.ui.set('zh-CN');
  assert.equal(slot1.getAttribute('aria-label'), '四象限');
  assert.equal(layout2.title, '左右两栏');
  assert.equal(env.action.textContent, '铺到这张板上');
  assert.equal(env.name.textContent, '四象限');
  const backSheet = JSON.parse(slot1.preview.body);
  assert.equal(backSheet.shapes.find((s) => s.id === 'main').text, 'Keep My Draft');
  assert.equal(backSheet.shapes.find((s) => s.id === 'main').sampleText, '摆摊前，先做什么？');
  assert.equal(env.getWrites(), 0);
  assert.equal(env.applied.length, 0);
});

test('模板册点首尾邻卡只走一格，慢拖回弹、快划吸附，切换语言不会改变位置', () => {
  const env = createAssistEnv({ reduce: false });
  const { deck, advance, events, frames, name, graph } = env;
  env.sketchAssist.open('board-1');
  const [first, second] = deck.children, last = deck.children.at(-1);
  const x = slot => Number(slot.style.transform.match(/^translate3d\(([^p]+)px/)[1]);
  const swipe = (dx, time) => {
    const ev = { target: first, pointerId: 7, button: 0, buttons: 1, clientX: 320, timeStamp: 0, preventDefault() {} };
    deck.setPointerCapture = id => assert.equal(id, 7);
    deck.dispatch('pointerdown', ev);
    deck.dispatch('pointermove', { ...ev, clientX: 320 + dx, timeStamp: time });
    assert.equal(x(first), dx);
    events.dispatch('pointerup', { ...ev, type: 'pointerup', clientX: 320 + dx, timeStamp: time + 4 });
    assert.equal(x(first), dx, '松手起点与最后一帧连续');
  };
  assert.equal(x(first), 0);
  last.dispatch('click', { target: last });
  assert.equal(x(last), -501);
  advance(170);
  assert.ok(x(last) > -501 && x(last) < 0);
  advance(500);
  assert.equal(x(last), 0);
  assert.equal(name.textContent, '流程图');
  first.dispatch('click', { target: first });
  advance(500);
  swipe(-40, 280);
  advance(500);
  assert.equal(x(first), 0);
  swipe(-40, 10);
  advance(150);
  const before = x(second);
  env.ui.set('en');
  assert.equal(x(second), before);
  advance(500);
  assert.equal(x(second), 0);
  assert.equal(name.textContent, 'Priority matrix');
  assert.equal(frames.size, 0);
  graph.dispatch('wheel', { deltaX: -75, deltaY: 1, target: deck, preventDefault() {} });
  graph.dispatch('wheel', { deltaX: -64, deltaY: 1, target: deck, preventDefault() {} });
  advance(500);
  assert.equal(name.textContent, 'Weekly plan');
  assert.equal(x(first), 0);
  assert.equal(env.getWrites(), 0);
});

test('历史页保持铺到新板，减少动画时九套预览直接到位，仅五套有布局', () => {
  const env = createAssistEnv({ initialLocale: 'en' });
  env.state.viewDate = '2026-12-20';
  env.state.editable = false;
  env.sketchAssist.open('board-1');
  assert.equal(env.action.textContent, 'Use on new board');
  const hasLayouts = [];
  for (const [i, slot] of env.deck.children.entries()) {
    assert.equal(slot.dataset.side, 0);
    assert.equal(env.name.textContent, slot.getAttribute('aria-label'));
    assert.equal(slot.querySelector('svg').getAttribute('viewBox'), '0 0 672 672');
    if (!env.counts.hidden) hasLayouts.push(i);
    env.dialog.dispatch('keydown', { key: 'ArrowRight', target: { matches: () => false }, stopPropagation() {}, preventDefault() {} });
  }
  assert.deepEqual(hasLayouts, [1, 2, 4, 5, 8]);
  assert.equal(env.frames.size, 0);
  assert.equal(env.name.textContent, 'Weekly plan');
  assert.equal(env.getWrites(), 0);
});

test('我的模板切语言不翻译收藏正文，保留二次移除确认态，空态和不可读错误正确切换', () => {
  const fav = {
    kind: 'favorite',
    title: '周计划',
    width: 672,
    height: 716,
    body: JSON.stringify({
      kind: 'sketch', v: 1, title: '周计划',
      shapes: [{ id: 'main', kind: 'text', text: '周计划', x: 10, y: 10, w: 120, h: 30, fontSize: 20 }],
      edges: [], strokes: [],
    }),
  };
  const storage = new Map([['doubear.doodle-templates.v1.scope-a', JSON.stringify([fav])]]);
  const env = createAssistEnv({ initialLocale: 'zh-CN', storage });
  env.sketchAssist.open('board-1');
  env.tabMine.onclick();
  assert.equal(env.deck.children[0].getAttribute('aria-label'), '周计划');
  assert.equal(env.deck.children[0].querySelector('svg').getAttribute('viewBox'), '0 0 672 716');

  // 进入二次移除确认态
  env.drop.onclick();
  assert.equal(env.drop.textContent, '确认移除');
  assert.equal(env.status.textContent, '只从模板册中移除，已经铺好的板会保留。');

  // 切换到英文：确认移除状态与提示保留并切换语言，但收藏名仍是「周计划」
  env.ui.set('en');
  assert.equal(env.deck.children[0].getAttribute('aria-label'), '周计划');
  assert.equal(env.name.textContent, '周计划');
  assert.equal(env.drop.textContent, 'Remove now');
  assert.equal(env.status.textContent, 'This removes the saved template. Boards you’ve made will stay as they are.');
  assert.equal(env.getWrites(), 0);

  // 空收藏态切换
  const emptyEnv = createAssistEnv({ initialLocale: 'zh-CN' });
  emptyEnv.sketchAssist.open('board-1');
  emptyEnv.tabMine.onclick();
  assert.match(emptyEnv.deck.querySelector('.template-empty p').textContent, /收藏为模板/);
  emptyEnv.ui.set('en');
  assert.match(emptyEnv.deck.querySelector('.template-empty p').textContent, /Save as template/);

  // 不可读存储错误切换
  const errEnv = createAssistEnv({ initialLocale: 'zh-CN', storageThrows: true });
  errEnv.sketchAssist.open('board-1');
  errEnv.tabMine.onclick();
  assert.match(errEnv.deck.querySelector('.template-empty p').textContent, /存储权限/);
  errEnv.ui.set('en');
  assert.match(errEnv.deck.querySelector('.template-empty p').textContent, /storage permissions/);
});

test('applyDoodleTemplate 错误映射与 .sketch-templates 按钮随语言同步', async () => {
  const ui = create('zh-CN');
  const announced = [];
  const townJs = read('town.js');
  const errStart = townJs.indexOf('const DOODLE_TEMPLATE_ERRORS');
  const errEnd = townJs.indexOf('\nfunction menuEntries', errStart);
  assert.ok(errStart > 0 && errEnd > errStart);
  const ctx = {
    NotePair: ui,
    boardWord: (k) => ui.t('board.' + k),
    announce: (m) => announced.push(m),
    sketchEditors: new Map([['s1', { flush: () => true, assistBody: () => '{}', takeFrame: () => true }]]),
    state: { today: '2026-12-21', viewDate: '2026-12-21', accountName: 'a' },
    floatId: null,
    isHistory: () => false,
    boardWidth: () => 800,
    api: {
      async doodleTemplate() { return { error: '原板或日期变了，请重新打开模板册' }; },
      async get() { return null; },
      patch() {},
    },
    render() {},
  };
  vm.runInNewContext(read('doodle-words.js'), { NotePair: ui });
  const apply = vm.runInNewContext(townJs.slice(errStart, errEnd) + '\napplyDoodleTemplate;', ctx);
  ui.set('en');
  assert.equal(await apply({ id: 's1', body: '{}', width: 672, height: 716, x: 0 }, {}), false);
  assert.equal(announced.at(-1), 'The board or date changed. Reopen YouBear’s templates.');
  ctx.api.doodleTemplate = async () => ({ error: '未知的新错误' });
  assert.equal(await apply({ id: 's1', body: '{}', width: 672, height: 716, x: 0 }, {}), false);
  assert.equal(announced.at(-1), 'Couldn’t apply this template right now. Try again later.');
});

test('go.onclick 仅对日常传 locale，键盘翻页、分类标题按布局隔离、tooLong 与 unwritable 切换刷新', async () => {
  const env = createAssistEnv({ initialLocale: 'en' });
  env.sketchAssist.open('board-1');
  // 键盘右键翻到第 2 张（quadrant）
  env.dialog.dispatch('keydown', { key: 'ArrowRight', target: { matches: () => false }, stopPropagation() {}, preventDefault() {} });
  assert.equal(env.deck.children[1].getAttribute('aria-label'), 'Priority matrix');

  // 超长提示随语言刷新
  const slot1 = env.deck.children[1];
  slot1.dispatch('click', { clientX: 20, clientY: 20, target: { closest: () => null } });
  const tooLongBox = slot1.querySelector('.template-write');
  tooLongBox.value = 'X'.repeat(501);
  tooLongBox.blur();
  assert.match(env.status.textContent, /Too long/);
  env.ui.set('zh-CN');
  assert.match(env.status.textContent, /字有些多/);
  env.ui.set('en');

  // 铺板传 locale: 'en'
  await env.go.onclick();
  assert.equal(env.applied.length, 1);
  assert.equal(env.applied[0].spec.kind, 'card');
  assert.equal(env.applied[0].spec.locale, 'en');

  // 收藏铺板不传 locale
  const fav = {
    kind: 'favorite', title: '我的板', width: 672, height: 716,
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '我的板', shapes: [{ id: 'main', kind: 'text', text: '我的板', x: 10, y: 10, w: 120, h: 30, fontSize: 20 }], edges: [], strokes: [] }),
  };
  const favStorage = new Map([['doubear.doodle-templates.v1.scope-a', JSON.stringify([fav])]]);
  const favEnv = createAssistEnv({ initialLocale: 'en', storage: favStorage });
  favEnv.sketchAssist.open('board-1');
  favEnv.tabMine.onclick();
  await favEnv.go.onclick();
  assert.equal(favEnv.applied.length, 1);
  assert.equal(favEnv.applied[0].spec.kind, 'favorite');
  assert.equal('locale' in favEnv.applied[0].spec, false);

  // 分类标题按布局 Map 独立保存，切语言与切布局都不丢
  const mapEnv = createAssistEnv({ initialLocale: 'zh-CN' });
  mapEnv.mountSketchEditor = undefined;
  const mapEnv2 = (() => {
    const ui = create('zh-CN');
    const dialog = makeNode('dialog', { id: 'sketchAssist' });
    const form = makeNode('form');
    form.append(makeNode('button'));
    const tabDaily = makeNode('button', { 'data-page': 'daily' });
    const tabMine = makeNode('button', { 'data-page': 'mine' });
    tabMine.append(makeNode('span', { class: 'template-mine-count' }));
    const graph = makeNode('div', { id: 'assistGraph' });
    const deck = makeNode('div', { id: 'templateDeck' });
    graph.append(deck);
    const status = makeNode('p', { id: 'assistStatus' });
    const footer = makeNode('footer');
    const counts = makeNode('div', { id: 'templateCounts' });
    footer.append(counts, makeNode('button', { class: 'template-remove' }), makeGo());
    dialog.append(form, tabDaily, tabMine, graph, status, footer);
    const blankBody = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] });
    const sandbox = {
      NotePair: ui, window: null, globalThis: null, crypto: globalThis.crypto, Intl,
      document: {
        activeElement: null,
        getElementById: (id) => (id === 'sketchAssist' ? dialog : null),
        createElement: (tag) => (tag === 'canvas' ? { getContext: () => ({ font: '', measureText: (s) => ({ width: [...s].length * 8 }) }) } : makeNode(tag)),
        body: makeNode('body'), querySelectorAll: () => [],
      },
      localStorage: { getItem: () => '[]', setItem() { throw new Error('ENOSPC'); } },
      matchMedia: () => ({ matches: true }),
      requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
      performance: { now: () => 1000 }, ResizeObserver: class { observe() {} },
      state: { editable: true, accountEditable: true, accountName: 't', templateScope: 's', today: '2026-12-21', viewDate: '2026-12-21',
        items: [{ id: 'b1', kind: 'note', color: '#ffffff', width: 672, height: 716, body: blankBody }] },
      sketchEditors: new Map([['b1', { flush: () => true, assistBody: () => blankBody }]]),
      nodes: new Map(), board: makeNode('div'), viewport: makeNode('div'), floatId: null,
      isHistory: () => false, select: () => {}, announce: (m) => sandbox._ann.push(m), _ann: [],
      parseSketchBody: (raw) => JSON.parse(raw),
      mountSketchEditor: (_el, paper) => {
        const sheet = JSON.parse(paper.body);
        const svg = makeNode('svg');
        const g0 = sheet.shapes.find((s) => s.id === 'group0');
        if (g0) {
          const g = makeNode('g');
          g.setAttribute('data-shape-id', g0.id);
          const t = makeNode('text');
          t.textContent = g0.text;
          g.append(t);
          svg.append(g);
        }
        return svg;
      },
      applyDoodleTemplate: async () => false,
      setTimeout,
    };
    sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.window.addEventListener = () => {};
    for (const file of ['doodle-words.js', 'doodle-templates.js', 'doodle-cards.js']) vm.runInNewContext(read(file), sandbox);
    const sa = vm.runInNewContext(read('town-sketch-assist.js') + '\nsketchAssist;', sandbox);
    return { ui, sa, dialog, deck, counts, sandbox };
  })();
  mapEnv2.sa.open('b1');
  mapEnv2.deck.children[1].dispatch('click', { target: mapEnv2.deck.children[1] });
  const slotQ = mapEnv2.deck.children[1];
  slotQ.dispatch('click', { clientX: 20, clientY: 20, target: { closest: () => null } });
  const g0Box = slotQ.querySelector('.template-write');
  g0Box.value = 'My Q4';
  g0Box.blur();
  const layout2Btn = mapEnv2.counts.querySelectorAll('button').find((b) => String(b.dataset.n) === '2');
  layout2Btn.onclick();
  mapEnv2.ui.set('en');
  assert.equal(JSON.parse(slotQ.preview.body).shapes.find((s) => s.id === 'group0').text, 'Do myself');
  const layout4Btn = mapEnv2.counts.querySelectorAll('button').find((b) => String(b.dataset.n) === '4');
  layout4Btn.onclick();
  assert.equal(JSON.parse(slotQ.preview.body).shapes.find((s) => s.id === 'group0').text, 'My Q4');
  // 显式清空也要保留
  slotQ.dispatch('click', { clientX: 20, clientY: 20, target: { closest: () => null } });
  const clearBox = slotQ.querySelector('.template-write');
  clearBox.value = '';
  clearBox.blur();
  mapEnv2.ui.set('zh-CN');
  assert.equal(JSON.parse(slotQ.preview.body).shapes.find((s) => s.id === 'group0').text, '');

  // unwritable 提示
  mapEnv2.sa.favorite('b1'); // 空板先提示空板，再试非空写入失败
  const nonEmpty = JSON.stringify({ kind: 'sketch', v: 1, title: 'T', shapes: [{ id: 'a', kind: 'rect', text: 'hi', x: 10, y: 10, w: 80, h: 40, fontSize: 18, stroke: '#352b22', textColor: '#352b22', fill: '#fffdf7', seed: 1 }], edges: [], strokes: [] });
  mapEnv2.sandbox.state.items[0].body = nonEmpty;
  mapEnv2.sandbox.sketchEditors.set('b1', { flush: () => true, assistBody: () => nonEmpty });
  mapEnv2.sandbox.dialog?.close?.();
  mapEnv2.sandbox._ann.length = 0;
  // 关闭后才可 favorite
  mapEnv2.dialog.close();
  mapEnv2.sa.favorite('b1');
  assert.match(mapEnv2.sandbox._ann.at(-1), /写入权限/);
});

test('town-sketch.js .sketch-templates 按钮随语言刷新且 dispose 后退订', () => {
  const ui = create('zh-CN');
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  vm.runInNewContext(read('doodle-words.js'), { NotePair: ui });
  const sketchJs = read('town-sketch.js');
  const start = sketchJs.indexOf('const sketchLocaleRefreshers = new Set();');
  const end = sketchJs.indexOf('\nfunction parseSketchBody', start);
  assert.ok(start > 0 && end > start);
  const ctx = { NotePair: ui };
  const api = vm.runInNewContext(sketchJs.slice(start, end) + '\n({ sketchLocaleRefreshers, syncSketchTemplateButton, sketchTemplateDockLabel });', ctx);
  const btn = makeNode('button', { class: 'sketch-templates' });
  const img = makeNode('img', { src: '../assets/looseleaf/doodle/bear-pencil.png' });
  const label = makeNode('span', { class: 'sketch-templates-label' });
  btn.append(img, label);
  const refresh = () => api.syncSketchTemplateButton(btn);
  api.sketchLocaleRefreshers.add(refresh);
  refresh();
  assert.equal(btn.getAttribute('aria-label'), '有熊模板册');
  assert.equal(label.textContent, '模板');
  assert.equal(btn.children[0], img);
  ui.set('en');
  assert.equal(btn.getAttribute('aria-label'), 'YouBear’s templates');
  assert.equal(label.textContent, 'Templates');
  assert.equal(btn.children[0], img);
  // 模拟 dispose 删除后不再更新
  api.sketchLocaleRefreshers.delete(refresh);
  ui.set('zh-CN');
  assert.equal(btn.getAttribute('aria-label'), 'YouBear’s templates');
  assert.equal(label.textContent, 'Templates');
});
