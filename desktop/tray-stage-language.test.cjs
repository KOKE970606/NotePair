// 无窗口加载舞台脚本。只有虚构的项目、坐标、时钟和 IPC 回执。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');
const { groups, register, noticeId } = require('./tray-words.js');
const { COLORS, THEME_ICONS } = require('./tray-box-physics.cjs');
const { sanitizeTitle } = require('./tray-store.cjs');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const scripts = [...read('tray-stage.html').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);

test('舞台加载顺序、只读语言桥与独立业务桥，切换仅送语言代码', () => {
  assert.deepEqual(scripts, ['../assets/looseleaf/language.js', 'tray-words.js', 'tray-box-physics.cjs',
    'tray-stage-fx.js', 'tray-stage-panel.js', 'tray-stage.js']);
  const api = {}, calls = [];
  let listener;
  const ipcRenderer = {
    sendSync(name) { calls.push(name); return 'en'; },
    on(name, fn) { calls.push(name); listener = fn; },
  };
  vm.runInNewContext(read('tray-stage-preload.cjs'), {
    require(name) {
      assert.equal(name, 'electron');
      return { ipcRenderer, contextBridge: { exposeInMainWorld(key, value) { api[key] = value; } } };
    },
  });
  assert.deepEqual(Object.keys(api).sort(), ['notePairLocale', 'trayStageApi']);
  assert.deepEqual(Object.keys(api.notePairLocale).sort(), ['initial', 'onChange']);
  assert.equal(api.notePairLocale.initial, 'en');
  assert.equal(api.trayStageApi.onChange, undefined);
  let args;
  assert.equal(api.notePairLocale.onChange((...values) => { args = values; }), undefined);
  listener({ sender: '不可转交' }, 'zh-CN');
  assert.deepEqual(args, ['zh-CN']);
  assert.deepEqual(calls, ['language:get', 'language:changed']);
});

test('词典按固定 ID 对齐十色十二图，默认名一至十字，通知只接受登记过的整句', () => {
  const ui = create('zh-CN');
  register(ui);
  ui.validate();
  for (const [group, list] of [['trayColor', COLORS], ['trayIcon', THEME_ICONS], ['trayDefault', THEME_ICONS]]) {
    assert.deepEqual(Object.keys(groups[group]), list.map(({ id }) => id));
    for (const { id, name } of list) {
      assert.equal(ui.t(group + '.' + id), name + (group === 'trayDefault' ? '盒子' : ''));
    }
  }
  for (const pair of Object.values(groups.trayDefault)) {
    for (const title of pair) assert.equal(sanitizeTitle(title), title);
  }
  ui.set('en');
  for (const [group, rows] of Object.entries(groups)) {
    for (const key of Object.keys(rows)) {
      const id = group + '.' + key;
      assert.doesNotMatch(ui.t(id, { count: 0, cols: 3, rows: 2, name: 'Work Box' }), /[\p{Script=Han}{}]/u, id);
      if (group === 'trayNotice') for (const text of rows[key]) assert.equal(noticeId(text), id);
    }
  }
  assert.throws(() => ui.t('tray.grid', { cols: 3 }), /rows/);
  assert.throws(() => ui.t('tray.pasteMany'), /count/);
  assert.equal(noticeId('Box'), 'tray.unknown');
  // 主进程只豁免内部异常、诊断日志和实际写到磁盘的网页快捷方式文件名。
  const main = read('desktop-tray.cjs')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    .replace(/(?:console\.error|(?:new )?Error)\([^\n]*?\);/g, '')
    .replace(/'网页快捷方式'/g, '');
  assert.doesNotMatch(main, /\p{Script=Han}/u);
  for (const file of ['desktop-tray.cjs', 'tray-stage.js', 'tray-stage-panel.js']) {
    for (const [, id] of read(file).matchAll(/'(tray(?:Notice)?\.\w+)'/g)) {
      assert.ok(ui.t(id, { count: 1, cols: 2, rows: 2 }), file + ' ' + id);
    }
  }
});

// 仅模拟舞台用到的元素操作，不执行物理循环。语言入口、脚本依赖、事件处理都用产品代码。
function element(tag, cls = '') {
  const handlers = new Map();
  const node = {
    tagName: tag.toUpperCase(), dataset: {}, style: { setProperty() {} }, children: [],
    className: cls, isConnected: true, clientWidth: 1200, clientHeight: 800,
    setAttribute(name, value) { this[name] = value; },
    select() { this.selected = true; },
    append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } },
    appendChild(n) { this.append(n); return n; },
    remove() {
      this.isConnected = false;
      this.onRemove?.();
      this.parentElement.children = this.parentElement.children.filter(n => n !== this);
    },
    set innerHTML(value) {
      if (!value.includes('js-edit')) return;
      const crest = element('div', 'box-crest');
      crest.append(element('span', 'box-big-ico'), element('span', 'box-title-wrap'));
      this.append(crest, element('button', 'js-edit'), element('button', 'js-tear'));
    },
    set textContent(value) { this.children = []; this.text = value; },
    get textContent() { return this.text || this.children.map(n => n.textContent).join(''); },
    matches(selector) {
      if (selector === '[data-msg]') return !!this.dataset.msg;
      if (selector.endsWith(':not(.is-closing)')) return this.matches('.customize-panel') && !this.matches('.is-closing');
      return selector.split(/,\s*/).some(s => s.startsWith('.')
        ? s.slice(1).split('.').every(c => this.classList.contains(c)) : s.toUpperCase() === this.tagName);
    },
    closest(sel) { return this.matches(sel) ? this : this.parentElement?.closest(sel); },
    querySelectorAll(sel) {
      return this.children.flatMap(n => [...(n.matches(sel) ? [n] : []), ...n.querySelectorAll(sel)]);
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
    },
    removeEventListener(type, fn) { handlers.get(type).delete(fn); },
    async fire(type, props = {}) {
      for (const fn of handlers.get(type) || []) {
        await fn({ target: this, button: 0, pointerId: 7, type, clientX: 50, clientY: 100,
          stopPropagation() {}, preventDefault() {}, ...props });
      }
    },
    getBoundingClientRect() { return { left: 50, top: 90, width: 284, height: 190, right: 334, bottom: 280 }; },
    setPointerCapture(id) { this.capture = id; },
    releasePointerCapture() { this.capture = null; },
  };
  const names = () => node.className.split(/\s+/).filter(Boolean);
  node.classList = {
    contains: c => names().includes(c),
    add(...list) { node.className = [...new Set([...names(), ...list])].join(' '); },
    remove(...list) { node.className = names().filter(n => !list.includes(n)).join(' '); },
    toggle(c, on) { on ? this.add(c) : this.remove(c); },
  };
  return node;
}

test('动画层按当前语言显示拉出与松手提示，保留在途盒名、坐标和动画节点', async () => {
  const doc = element('document'), layer = element('div'), title = element('title');
  title.dataset.msg = 'drawerPull.title';
  doc.append(title, layer);
  doc.documentElement = {};
  doc.createElement = element;
  doc.getElementById = id => id === 'trayFxLayer' ? layer : element('div');
  const listeners = {}, bridges = {};
  const ipcRenderer = {
    sendSync(name) { assert.equal(name, 'language:get'); return 'en'; },
    on(name, fn) { listeners[name] = fn; },
  };
  vm.runInNewContext(read('fx-preload.cjs'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (key, value) => { bridges[key] = value; } } }),
  });
  const ctx = vm.createContext({ ...bridges, document: doc, navigator: { language: 'zh-CN' }, matchMedia: () => ({ matches: false }) });
  ctx.window = ctx;
  for (const [, file] of read('fx.html').matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(file), ctx);
  await doc.fire('DOMContentLoaded');
  assert.equal(title.textContent, 'NotePair · Animation layer');
  const change = locale => listeners['language:changed']({}, locale);
  const send = (phase, data) => listeners['fx:tray-pull']({}, { phase, ...data });
  for (const [kind, label, zh, en] of [
    ['tray-box', 'Work Box', '松手展开「Work Box」', 'Release to place “Work Box”'],
    ['tray-box', '办公盒子', '松手展开「办公盒子」', 'Release to place “办公盒子”'],
    ['kb', '', '松手打开知识库', 'Release to open the knowledge base'],
    ['photos', '', '松手打开照片墙', 'Release to open Photo Wall'],
  ]) {
    const cursor = { x: 30, y: 20 };
    send('tension', { anchor: cursor, cursor, kind, label });
    assert.equal(layer.textContent, 'Pull out…');
    change('zh-CN');
    assert.equal(layer.textContent, '拉出来…');
    send('pop', { cursor });
    assert.equal(layer.textContent, zh);
    const ghost = layer.children[0];
    send('move', { cursor: { x: 101, y: 91 } });
    change('en');
    assert.equal(layer.textContent, en);
    assert.equal(layer.children[0], ghost);
    assert.equal(ghost.style.left, '101px');
    assert.equal(ghost.style.top, '91px');
    send('end');
    change('zh-CN');
    change('en');
    assert.equal(layer.children.length, 0);
  }
});

async function stage(initial) {
  const document = element('document'), win = element('window');
  const title = element('title'), root = element('div'), icons = element('div'), layer = element('div');
  title.dataset.msg = 'tray.stage';
  root.append(icons, layer);
  document.append(title, root);
  document.documentElement = {};
  document.hasFocus = () => true;
  document.getElementById = id => ({ stage: root, deskIcons: icons, boxesLayer: layer })[id];
  document.createElement = tag => {
    const n = element(tag);
    n.focus = () => { document.activeElement = n; };
    n.onRemove = () => {
      if (document.activeElement?.parentElement === n) document.activeElement = null;
    };
    return n;
  };
  const calls = [], timers = new Map();
  let serial = 0, stateListener, language, frames = 0;
  const item = (key, name) => ({ key, name, parsePath: 'Q:\\样例\\' + name });
  const box = { id: 'one', x: -1150, y: -30, cols: 3, rows: 2, color: 'mint', icon: 'code', title: '办公盒子',
    items: ['很长的中文桌面项目名称 - 副本.lnk', 'DesktopItemWithALongName.txt', '3', '4', '5', '6'].map((name, i) => item('k' + i, name)) };
  const data = {
    ok: true, origin: { x: -1200, y: -80 }, workArea: { x: -1200, y: -80, width: 1200, height: 340 },
    boxes: [box, { ...box, id: 'two', x: -640, title: 'Box', items: [] }, { ...box, id: 'three', x: -330, title: '收纳盒', items: [] }],
    loose: [{ ...item('file', '中文混排VeryLongDesktopShortcut.lnk'), x: -810, y: 20 },
      { ...item('sys', '回收站'), x: -810, y: 120, isVirtual: true }],
  };
  const replies = {
    getState: () => structuredClone(data), dragTarget: () => 'desktop',
    beginRename: ({ parsePath }) => ({ ok: true, token: 'source', stem: path.parse(parsePath).name, directory: false }),
  };
  const api = {
    onState(fn) { stateListener = fn; }, onBlur() {},
    setStageShape(rects) { api.shape = rects; },
  };
  for (const name of ['getState', 'stageReady', 'focusWindow', 'updateBox', 'copyItems', 'pasteItems', 'deleteItem',
    'putItem', 'removeItem', 'dropExternal', 'dissolveBox', 'moveLoose', 'getFeel', 'dragTarget', 'dragFile',
    'launchItem', 'contextMenu', 'beginRename', 'renameItem']) {
    api[name] = async (...args) => {
      calls.push([name, ...args]);
      if (replies[name]) return replies[name](...args);
    };
  }
  Object.assign(win, {
    document, window: win, navigator: { language: 'zh-Hans' }, performance,
    trayStageApi: api, matchMedia: () => ({ matches: true }),
    notePairLocale: { initial, onChange(fn) { assert.equal(language, undefined); language = fn; } },
    requestAnimationFrame() { return ++frames; }, cancelAnimationFrame() {},
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  });
  const ctx = vm.createContext(win);
  for (const file of scripts) vm.runInContext(read(file), ctx, { filename: file });
  await document.fire('DOMContentLoaded');
  await new Promise(resolve => setImmediate(resolve));
  const one = sel => document.querySelector(sel), all = sel => document.querySelectorAll(sel);
  function change(locale) {
    const before = calls.length, raf = frames;
    language(locale);
    assert.equal(calls.length, before, '切语言没有触发业务调用');
    if (!one('.storage-slip')) assert.equal(frames, raf, '未唤醒物理循环');
    assert.equal(document.documentElement.lang, locale);
  }
  const key = key => win.fire('keydown', { key, ctrlKey: key.length === 1 });
  const push = notice => stateListener({ ...structuredClone(data), notice });
  return { win, document, title, one, all, data, calls, api, replies, timers, change, key, push };
}

test('散放与盒内项目交给外部应用，交接前释放捕获，拖回和拒收不改位置或归属', async () => {
  for (const [selector, key, box] of [['.desk-icon', 'file', null], ['.phys-item', 'k0', 'one']]) {
    const { win, one, calls, replies, api } = await stage('en');
    const el = one(selector);
    const pending = Promise.withResolvers();
    replies.dragTarget = () => 'external';
    replies.dragFile = () => pending.promise;
    await el.fire('pointerdown');
    await win.fire('pointermove', { clientX: 210, clientY: 210 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(el.capture, null);
    assert.equal(el.style.opacity, '');
    assert.equal(one('.drag-ghost'), null);
    assert.ok(api.shape.length);
    assert.deepEqual(calls.filter(c => c[0] === 'dragFile'), [['dragFile', key, box]]);
    const dataTransfer = { getData: () => 'Q:\\sample.txt' };
    await one('.glass-box').fire('dragover', { dataTransfer });
    assert.equal(dataTransfer.dropEffect, 'none');
    await one('.glass-box').fire('drop', { dataTransfer });
    await win.fire('pointerup', { clientX: 210, clientY: 210 });
    pending.resolve({ ok: true, copied: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.some(c => ['putItem', 'removeItem', 'moveLoose', 'dropExternal'].includes(c[0])), false);
  }
});

test('外拖没收到确认时提示检查输入框，主动取消和复制成功不提示', async () => {
  for (const outcome of ['start', 'refused', 'timeout', 'cancel', 'copy']) {
    const { win, one, replies, change } = await stage('zh-CN');
    replies.dragTarget = () => 'external';
    replies.dragFile = () => ({ ok: true, copied: outcome === 'copy', outcome });
    await one('.desk-icon').fire('pointerdown');
    await win.fire('pointermove', { clientX: 220, clientY: 210 });
    await new Promise(resolve => setImmediate(resolve));
    const slip = one('.storage-slip');
    if (outcome === 'cancel' || outcome === 'copy') assert.ok(!slip?.textContent);
    else if (outcome === 'start') assert.match(slip.textContent, /稍停/);
    else {
      assert.match(slip.textContent, /检查输入框/);
      change('en');
      assert.match(slip.textContent, /input box/);
    }
  }
});

test('外拖探测合并移动，快松、失焦、Esc、下一次手势和迟到回执不会误投', async () => {
  for (const end of ['up', 'escape', 'cancel', 'next', 'failed']) {
    const { win, one, calls, replies, key } = await stage('zh-CN');
    const probe = Promise.withResolvers(), release = Promise.withResolvers();
    replies.dragTarget = point => point ? release.promise : probe.promise;
    const el = one(end === 'up' ? '.desk-icon' : '.phys-item');
    await el.fire('pointerdown');
    for (let i = 0; i < 30; i++) await win.fire('pointermove', { clientX: 200 + i, clientY: 120 });
    assert.equal(calls.filter(c => c[0] === 'dragTarget').length, 1);
    if (end === 'cancel') await win.fire('pointercancel');
    else if (end === 'escape') await key('Escape');
    else {
      await win.fire('pointerup', { clientX: 210, clientY: 210 });
      const pos = calls.filter(c => c[0] === 'dragTarget')[1][1];
      assert.deepEqual({ ...pos }, { x: -990, y: 130 });
      if (end === 'next') await el.fire('pointerdown');
      if (end === 'failed') release.reject(Error('timeout'));
      else release.resolve(end === 'next' ? 'desktop' : 'external');
    }
    probe.resolve('external');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.some(c => ['dragFile', 'putItem', 'removeItem', 'moveLoose'].includes(c[0])), false);
  }
});

test('双语冷启动与往返，原位保留盒名、路径、草稿、选区、配色、主题与滚动', async () => {
  for (const initial of ['zh-CN', 'en']) {
    const { win, document, title, one, all, data, calls, timers, change } = await stage(initial);
    const ui = win.NotePair;
    assert.equal(ui.locale, initial);
    assert.equal(title.textContent, ui.t('tray.stage'));
    const boxes = all('.glass-box'), files = all('.ico-label, .desk-name');
    assert.equal(boxes.length, 3);
    assert.equal(boxes[0].style.left, '50px');
    assert.equal(boxes[0].style.top, '50px');
    const names = files.map(n => n.textContent);
    assert.deepEqual(names, [...data.loose, ...data.boxes[0].items].map(it => it.name));
    await one('.box-crest').fire('dblclick');
    const input = one('.slip-input'), zone = one('.zone-icon');
    assert.equal(input.value, '办公盒子');
    zone.scrollTop = 39;
    await input.fire('compositionstart');
    Object.assign(input, { value: '未提交Draft', selectionStart: 1, selectionEnd: 4, selectionDirection: 'backward' });
    await input.fire('input', { isComposing: true });
    await input.fire('keydown', { key: 'Enter', isComposing: true });
    for (const locale of [initial, initial === 'en' ? 'zh-CN' : 'en', initial]) {
      change(locale);
      assert.equal(title.textContent, ui.t('tray.stage'));
      assert.equal(one('.box-empty-tip').textContent, ui.t('tray.empty'));
      for (const [sel, key] of [['.js-edit', 'edit'], ['.js-tear', 'tear'], ['.box-resize', 'resize']]) {
        assert.equal(one(sel).title, ui.t('tray.' + key));
        assert.equal(one(sel)['aria-label'], one(sel).title);
      }
      for (const [sel, list, group] of [['.color-dot', COLORS, 'trayColor'], ['.icon-pick-btn', THEME_ICONS, 'trayIcon']]) {
        const labels = list.map(c => ui.t(group + '.' + c.id));
        assert.deepEqual(all(sel).map(n => n.title), labels);
        assert.deepEqual(all(sel).map(n => n['aria-label']), labels);
      }
      assert.equal(input.placeholder, ui.t('tray.name'));
      assert.equal(input['aria-label'], input.placeholder);
      assert.equal(input, document.activeElement);
      assert.equal(input, one('.slip-input'));
      assert.deepEqual([input.value, input.selectionStart, input.selectionEnd, input.selectionDirection],
        ['未提交Draft', 1, 4, 'backward']);
      assert.equal(one('.zone-icon').scrollTop, 39);
      assert.equal(one('.color-dot.is-picked').dataset.c, 'mint');
      assert.equal(one('.icon-pick-btn.is-picked').dataset.ic, 'code');
      assert.deepEqual(all('.box-title-wrap').map(n => n.textContent), ['办公盒子', 'Box', '收纳盒']);
      assert.deepEqual(files.map(n => n.textContent), names);
      boxes.forEach((n, i) => assert.equal(n, all('.glass-box')[i]));
      assert.equal(timers.size, 0);
      assert.equal(calls.filter(([name]) => name === 'updateBox').length, 0);
    }
    await input.fire('compositionend');
    assert.equal([...timers.values()][0].ms, 360);
    await input.fire('keydown', { key: 'Enter' });
    assert.equal(calls.at(-1)[2].title, '未提交Draft');
    input.value = ' ';
    await input.fire('input');
    await input.fire('keydown', { key: 'Enter' });
    assert.equal(calls.at(-1)[2].title, initial === 'en' ? 'Box' : '收纳盒');
  }
});

test('拖动、容量警告、框选与解除二次确认中切换不丢捕获，不重开计时', async () => {
  const { win, one, api, timers, change, calls } = await stage('en');
  for (const [target, active] of [['.box-top-bar', '.is-grabbed'], ['.desk-icon', '.drag-ghost'],
    ['.box-physics-area', '.tray-marquee'], ['.box-resize', '.grid-badge.is-warn']]) {
    const node = one(target);
    await node.fire('pointerdown');
    await win.fire('pointermove', { clientX: target === '.box-resize' ? -60 : 285, clientY: 230 });
    const before = one(active);
    assert.ok(before, active);
    if (target === '.box-resize') assert.equal(before.textContent, 'At least 6 slots');
    change('zh-CN');
    assert.equal(node.capture, 7);
    assert.equal(api.shape, null);
    assert.equal(one(active), before);
    if (target === '.box-resize') assert.equal(before.textContent, '至少需 6 格');
    change('en');
    await win.fire('pointercancel');
    assert.equal(node.capture, null);
  }
  await one('.js-tear').fire('click');
  const confirm = one('.tear-confirm-slip');
  const timer = [...timers.values()].find(t => t.ms === 3500);
  assert.equal(confirm.textContent, 'Click again to pop ✕');
  change('zh-CN');
  assert.equal(one('.tear-confirm-slip'), confirm);
  assert.match(confirm.textContent, /再点一下/);
  assert.match(confirm['aria-label'], /保留桌面项目/);
  assert.deepEqual([...timers.values()].filter(t => t.ms === 3500), [timer]);
  timer.fn();
  assert.equal(one('.tear-confirm-slip'), null);
  assert.ok(!calls.some(([name]) => name === 'dissolveBox'));
});

test('异步复制与粘贴、部分成功、未知原因和跨语言的主进程通知，不重复定时', async () => {
  const { win, one, replies, change, key, timers, push, data, calls } = await stage('zh-CN');
  const slip = () => one('.storage-slip');
  await one('.box-physics-area').fire('pointerdown');
  await win.fire('pointerup');
  await key('a');
  await key('Delete');
  assert.match(slip().textContent, /单独选中/);
  const pending = Promise.withResolvers();
  replies.copyItems = () => pending.promise;
  const copy = key('c');
  change('en');
  pending.resolve({ ok: false, reason: 'selection' });
  await copy;
  assert.match(slip().textContent, /Deselect system icons/);
  assert.deepEqual(Array.from(calls.at(-1)[1]), data.boxes[0].items.map(it => it.key));
  for (const [reason, id] of [['empty', 'pasteEmpty'], ['busy', 'pasteBusy'], ['clipboard', 'pasteClipboard'],
    ['missing', 'pasteMissing'], ['copy', 'pasteCopy'], ['unfiled', 'pasteUnfiled'], ['toString', 'paste']]) {
    replies.pasteItems = () => ({ ok: false, reason });
    await key('v');
    assert.equal(slip().textContent, groups.tray[id][1]);
  }
  for (const failed of [0, 1, 3]) {
    const old = slip();
    replies.pasteItems = () => ({ ok: true, failed, keys: ['k0'], state: structuredClone(data) });
    await key('v');
    if (!failed) { assert.equal(slip(), old); continue; }
    const current = slip(), count = timers.size;
    assert.ok(current.textContent.startsWith(failed === 1 ? '1 item couldn’t' : '3 items couldn’t'));
    change('zh-CN');
    assert.match(current.textContent, new RegExp('^' + failed + ' 项'));
    assert.equal(timers.size, count);
    assert.equal(slip(), current);
    change('en');
  }
  for (const row of Object.values(groups.trayNotice)) {
    push(row[0]);
    assert.equal(slip().textContent, row[1]);
    change('zh-CN');
    assert.equal(slip().textContent, row[0]);
    change('en');
  }
  push('内部路径 Q:\\private');
  assert.equal(slip().textContent, groups.tray.unknown[1]);
  const timer = [...timers.values()].at(-1);
  assert.equal(timer.ms, 6000);
  change('zh-CN');
  assert.equal([...timers.values()].at(-1), timer);
  timer.fn();
  assert.equal(slip(), null);
});

test('拖进、拖出与解除的异步异常只显示当前语言，系统已建快捷方式的提示不被覆盖', async () => {
  const { win, one, replies, change, timers, push, calls } = await stage('zh-CN');
  const slip = () => one('.storage-slip').textContent;
  const pending = Promise.withResolvers();
  replies.putItem = () => pending.promise;
  await one('.desk-icon').fire('pointerdown');
  await win.fire('pointermove', { clientX: 210, clientY: 210 });
  await win.fire('pointerup', { clientX: 210, clientY: 210 });
  change('en');
  pending.reject(Error('内部路径'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(slip(), groups.tray.put[1]);
  replies.removeItem = () => ({ ok: false, reason: '未知' });
  await one('.phys-item').fire('pointerdown');
  await win.fire('pointermove', { clientX: 420, clientY: 330 });
  await win.fire('pointerup', { clientX: 420, clientY: 330 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(slip(), groups.tray.remove[1]);
  const drop = () => one('.glass-box').fire('drop', { dataTransfer: { getData: () => 'Q:\\样例\\入口.lnk' } });
  replies.dropExternal = () => ({ ok: false, reason: 'resolve' });
  await drop();
  assert.equal(slip(), groups.tray.drop[1]);
  replies.dropExternal = () => {
    push(groups.trayNotice.shortcut[0]);
    return { ok: false, reason: 'storage', createdShortcuts: ['Q:\\样例\\入口.lnk'], added: 0 };
  };
  await drop();
  assert.equal(slip(), groups.trayNotice.shortcut[1]);
  replies.dissolveBox = () => { throw Error('内部路径'); };
  await one('.js-tear').fire('click');
  change('zh-CN');
  await one('.tear-confirm-slip').fire('click');
  await [...timers.values()].find(t => t.ms === 40).fn();
  assert.equal(slip(), groups.tray.dissolve[0]);
  assert.equal(calls.filter(([name]) => name === 'dissolveBox').length, 1);
});

test('回收站空满只换图，不重置选择、滚动或项目位置', async () => {
  const { win, all, one, push, data } = await stage('zh-CN');
  const bin = all('.desk-icon').find(el => el.dataset.key === 'sys');
  await bin.fire('pointerdown');
  await win.fire('pointerup');
  assert.equal(bin.classList.contains('is-selected'), true);
  const left = bin.style.left, top = bin.style.top;
  data.loose[1].iconUrl = 'file:///Q:/cache/sys-v2-full.png';
  push();
  const again = all('.desk-icon').find(el => el.dataset.key === 'sys');
  assert.equal(again, bin);
  assert.equal(again.classList.contains('is-selected'), true);
  assert.equal(again.style.left, left);
  assert.equal(again.style.top, top);
  assert.equal(again.querySelector('.desk-ico').src, 'file:///Q:/cache/sys-v2-full.png');
  assert.equal(one('.desk-name').textContent.includes('中文混排'), true);
});

test('选中后再点文字或按 F2 才改名，双击仍打开，输入法与切语言保留草稿', async () => {
  const { win, one, all, calls, replies, timers, change, key, data, push } = await stage('zh-CN');
  const icon = all('.desk-icon').find(el => el.dataset.key === 'file');
  const label = icon.querySelector('.desk-name');
  replies.launchItem = () => ({ ok: true });
  replies.renameItem = (itemKey, boxId, name) => ({ ok: true, key: 'file', state: structuredClone(data) });
  await icon.fire('pointerdown');
  await win.fire('pointerup');
  await icon.fire('pointerdown', { target: label });
  await win.fire('pointerup');
  const wait = [...timers.values()].find(timer => timer.ms === 500);
  assert.ok(wait, '已选后再点文字要等双击间隔');
  await icon.fire('dblclick');
  assert.equal([...timers.values()].includes(wait), false);
  assert.equal(calls.some(([name]) => name === 'launchItem'), true);
  await icon.fire('pointerdown', { target: label });
  await win.fire('pointerup');
  [...timers.values()].find(timer => timer.ms === 500).fn();
  await new Promise(resolve => setImmediate(resolve));
  const input = icon.querySelector('.desk-rename');
  assert.equal(input.value, '中文混排VeryLongDesktopShortcut');
  assert.equal(icon.querySelector('.desk-suffix').textContent, '.lnk');
  input.value = '新名字';
  await input.fire('compositionstart');
  await input.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(calls.some(([name]) => name === 'renameItem'), false);
  await input.fire('compositionend');
  change('en');
  assert.equal(icon.querySelector('.desk-rename').value, '新名字');
  await input.fire('keydown', { key: 'Enter' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.filter(([name]) => name === 'renameItem').at(-1).slice(1), ['file', null, '新名字', data.loose[0].parsePath, 'source']);
  await icon.fire('pointerdown');
  await win.fire('pointerup');
  await key('F2');
  assert.ok(icon.querySelector('.desk-rename'));
  await icon.querySelector('.desk-rename').fire('keydown', { key: 'Escape' });
  assert.equal(icon.querySelector('.desk-rename'), null);
  const sys = all('.desk-icon').find(el => el.dataset.key === 'sys');
  await sys.fire('pointerdown');
  await win.fire('pointerup');
  await key('F2');
  assert.equal(sys.querySelector('.desk-rename'), null);
  const cell = all('.phys-item').find(el => el.dataset.key === 'k0');
  await cell.fire('pointerdown');
  await win.fire('pointerup');
  await key('F2');
  const boxInput = cell.querySelector('.desk-rename');
  assert.ok(boxInput);
  boxInput.value = '盒内草稿';
  push();
  assert.equal(cell.querySelector('.desk-rename').value, '盒内草稿');
  await boxInput.fire('keydown', { key: 'Escape' });
});

test('系统双击间隔内、按修饰键、慢点后换选或开始拖动，不启动迟到的改名', async () => {
  const { one, win, timers, calls, data, push } = await stage('en');
  data.doubleClickMs = 730;
  push();
  const icon = one('.desk-icon'), target = one('.desk-name');
  const click = async (timeStamp, extra) => {
    await icon.fire('pointerdown', { target, timeStamp, ...extra });
    await win.fire('pointerup');
  };
  const wait = () => [...timers.values()].find(timer => timer.ms === 730);
  await click(10);
  await click(700);
  assert.equal(wait(), undefined);
  await click(1600, { shiftKey: true });
  await win.fire('keydown', { key: 'F2', ctrlKey: true });
  assert.equal(wait(), undefined);
  await click(2500);
  assert.ok(wait());
  await one('.phys-item').fire('pointerdown');
  await win.fire('pointerup');
  assert.equal(wait(), undefined);
  await click(3400);
  await click(4300);
  assert.ok(wait());
  await icon.fire('pointerdown', { target, timeStamp: 4400 });
  await win.fire('pointermove', { clientX: 150 });
  await win.fire('pointercancel');
  assert.equal(wait(), undefined);
  assert.equal(calls.some(([name]) => name === 'beginRename'), false);
});

test('身份回执迟到不丢键入，Enter 与失焦只提交一次，改名回执不抢回新选择', async () => {
  const { one, win, key, replies, calls, data, push } = await stage('en');
  const prepare = Promise.withResolvers(), submit = Promise.withResolvers();
  replies.beginRename = () => prepare.promise;
  replies.renameItem = () => submit.promise;
  await one('.desk-icon').fire('pointerdown');
  await win.fire('pointerup');
  const ready = key('F2');
  const input = one('.desk-rename');
  input.value = '新文件';
  await input.fire('keydown', { key: 'Enter' });
  await input.fire('blur');
  assert.equal(calls.some(([name]) => name === 'renameItem'), false);
  prepare.resolve({ ok: true, token: 'tracked', stem: '原文件', directory: false });
  await ready;
  await input.fire('blur');
  assert.deepEqual(calls.filter(([name]) => name === 'renameItem'),
    [['renameItem', 'file', null, '新文件', data.loose[0].parsePath, 'tracked']]);
  const other = one('.phys-item');
  await other.fire('pointerdown');
  await win.fire('pointerup');
  data.loose[0].key = 'new';
  push();
  submit.resolve({ ok: true, key: 'new', state: structuredClone(data) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(other.classList.contains('is-selected'), true);
  assert.equal(one('.desk-rename'), null);
});

test('准备失败提示，换盒、销毁和未改不写，原位换键后 Delete 只交新项目给替身', async () => {
  const { one, win, key, replies, calls, data, push } = await stage('en');
  await one('.desk-icon').fire('pointerdown');
  await win.fire('pointerup');
  replies.beginRename = () => ({ ok: false, reason: 'missing' });
  await key('F2');
  assert.equal(one('.desk-rename'), null);
  assert.equal(one('.storage-slip').textContent, groups.tray.rename[1]);
  replies.beginRename = () => ({ ok: true, token: 'abc', directory: true, stem: '文件夹.点' });
  await key('F2');
  assert.equal(one('.desk-rename').value, '文件夹.点');
  assert.equal(one('.desk-suffix'), null);
  await one('.desk-rename').fire('keydown', { key: 'Enter' });
  await key('F2');
  one('.desk-rename').value = '临时';
  data.boxes[1].items.push(data.loose.shift());
  push();
  assert.equal(one('.desk-rename'), null);
  await key('F2');
  one('.desk-rename').value = '临时';
  await win.fire('pagehide');
  assert.equal(one('.desk-rename'), null);
  assert.equal(calls.some(([name]) => name === 'renameItem'), false);
  replies.renameItem = () => {
    Object.assign(data.boxes[1].items[0], { key: 'new', parsePath: 'Q:/test/new', name: 'new' });
    push();
    return { ok: true, key: 'new', state: structuredClone(data) };
  };
  await key('F2');
  one('.desk-rename').value = 'new';
  await one('.desk-rename').fire('keydown', { key: 'Enter' });
  await new Promise(resolve => setImmediate(resolve));
  replies.deleteItem = () => ({ ok: false, reason: 'busy' });
  await key('Delete');
  assert.deepEqual(calls.find(([name]) => name === 'deleteItem'), ['deleteItem', 'Q:/test/new', 'new', 'two']);
});

test('Delete 的未删、未知及已删未存分开表达，回执不覆盖主进程专用提示', async () => {
  const { win, one, replies, change, key, push, calls, data } = await stage('en');
  await one('.phys-item').fire('pointerdown');
  await win.fire('pointerup');
  replies.deleteItem = () => ({ ok: false, reason: 'busy' });
  await key('Delete');
  assert.equal(calls.at(-1)[1], data.boxes[0].items[0].parsePath);
  assert.equal(one('.storage-slip').textContent, groups.tray.notDeleted[1]);
  replies.deleteItem = () => { throw Error('内部路径'); };
  await key('Delete');
  assert.equal(one('.storage-slip').textContent, groups.tray.checkDelete[1]);
  replies.deleteItem = () => {
    push(groups.trayNotice.recycled[1]);
    change('zh-CN');
    return { ok: false, recycled: true, reason: 'storage' };
  };
  await key('Delete');
  assert.equal(one('.storage-slip').textContent, groups.trayNotice.recycled[0]);
});
