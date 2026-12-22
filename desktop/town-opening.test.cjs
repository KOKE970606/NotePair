const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { create } = require('../assets/looseleaf/language.js');
const read = file => fs.readFileSync(require.resolve('./' + file), 'utf8');
const empty = { accountEditable: true, items: [] };
const pending = { accountEditable: false, items: [], needsLogin: false };

// 真实 preload、开合与读取接线，模拟 Electron 首帧、主进程快照及动画时钟。
function setup(t, { calm = true, note = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const bridge = {}, ipc = new EventEmitter(), initial = Promise.withResolvers();
  ipc.sendSync = () => 'zh-CN';
  ipc.invoke = async name => name === 'town:get' ? initial.promise : {};
  ipc.send = name => ipc.emit(name);
  vm.runInNewContext(read('town-preload.cjs'), {
    require: () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld: (id, value) => { bridge[id] = value; } } }),
  });
  const attrs = new Set(['data-town-start']), events = {}, runs = [];
  const card = {
    classList: new Set(), style: {},
    setAttribute(name) { attrs.add(name); },
    hasAttribute(name) { return attrs.has(name); },
    removeAttribute(name) { attrs.delete(name); },
    animate(frames) {
      const done = Promise.withResolvers();
      const run = { frames, finished: done.promise, finish: done.resolve, cancel: done.reject };
      runs.push(run);
      return run;
    },
  };
  const el = () => ({
    style: {}, dataset: {}, children: [],
    setAttribute(name, value) { this[name] = value; },
    append(node) { this.children.push(node); },
    replaceChildren(...nodes) { this.children = nodes; },
  });
  const loading = el(), hide = {}, unavailable = { hidden: true, querySelector: () => hide };
  const ui = create('zh-CN');
  const page = vm.createContext({
    Date, URLSearchParams, setTimeout, clearTimeout,
    window: bridge, api: bridge.doubearTown, NotePair: ui, matchMedia: () => ({ matches: calm }),
    location: { search: note ? '?note=demo' : '?town=1' },
    document: {
      body: card, createElement: el, addEventListener: (name, fn) => { events[name] = fn; },
      getElementById: id => ({ townLoading: loading, townUnavailable: unavailable })[id],
    },
    state: null, floatId: null, render(next) { page.state = next; },
    getComputedStyle: () => ({ opacity: '.6', transform: 'scale(.8)' }),
  });
  function start() {
    for (const file of ['board-words.js', 'paper-loading.js', 'town-opening.js']) vm.runInContext(read(file), page);
    const boot = read('town-boot.js');
    vm.runInContext(boot.slice(boot.indexOf('function receiveTownState'), boot.indexOf('api.onFocus(')), page);
    return vm.runInContext(boot.slice(boot.indexOf('const initialSession'), boot.indexOf('// 切换语言不重载')), page);
  }
  return {
    start, card, attrs, ui, initial, unavailable, hide, ipc, runs, page,
    move: (kind, opts) => ipc.emit('town:motion', {}, { kind, startedAt: Date.now(), sentAt: Date.now(), ...opts }),
    push: next => ipc.emit('town:state', {}, next),
    tick: ms => t.mock.timers.tick(ms),
    label: () => loading.children[0]?.textContent,
    hidden() { page.document.visibilityState = 'hidden'; events.visibilitychange(); },
  };
}

test('面板首帧先透明，等待脚本早于大模块，桌面贴不接管开合', t => {
  const html = read('town.html'), css = read('town.css');
  assert.match(html, /<body [^>]*data-town-start/);
  assert.match(css, /body\[data-town-start\] \{ opacity: 0;/);
  assert.match(css, /html \{ background-image: linear-gradient\(transparent, transparent\)/);
  const positions = ['board-words.js', 'paper-loading.js', 'town-opening.js', 'town.js', 'town-boot.js']
    .map(name => html.indexOf('src="' + name + '"'));
  assert.ok(positions.every((pos, i) => pos > 0 && (!i || pos > positions[i - 1])));
  const h = setup(t, { note: true });
  h.start();
  assert.equal(h.attrs.size, 0);
  h.move('open');
  h.tick(10000);
  assert.equal(h.card.style.opacity, undefined);
  assert.equal(h.label(), undefined);
  assert.ok(h.unavailable.hidden);
});

test('预加载先收开窗，慢读从发出意图计时；身份未定不冒充空白页，减少动画可切语言', t => {
  const h = setup(t);
  h.move('open');
  h.tick(80);
  h.start();
  h.push(pending);
  h.tick(29);
  assert.equal(h.label(), undefined);
  h.tick(1);
  assert.equal(h.label(), '正在摊开手账…');
  h.ui.set('en');
  assert.equal(h.label(), 'Opening your journal…');
  assert.equal(h.runs.length, 0);
  h.push(empty);
  assert.equal(h.label(), undefined);
  assert.equal(h.attrs.size, 0);
  h.tick(10000);
  assert.ok(h.unavailable.hidden);
});

test('先推送再初读、快速热开均不闪等待，复用窗口换号隔离旧回执', async t => {
  const h = setup(t);
  const ready = h.start();
  h.push(empty);
  h.move('open');
  h.initial.resolve(pending);
  await ready;
  assert.equal(h.page.state, empty);
  h.move('close');
  assert.equal(h.card.style.opacity, '0');
  h.move('open');
  h.tick(500);
  assert.equal(h.label(), undefined);
  h.move('reset');
  h.push(empty);
  h.move('open');
  h.tick(110);
  assert.ok(h.label());
  h.push({ ...pending, needsLogin: true });
  assert.equal(h.attrs.size, 0);
  assert.equal(h.label(), undefined);
});

test('迟到的旧账号初读不能替新账号结束等待', async t => {
  const h = setup(t);
  const ready = h.start();
  h.move('open');
  h.move('reset');
  h.move('open');
  h.initial.resolve(empty);
  await ready;
  h.tick(110);
  assert.ok(h.label());
  assert.equal(h.page.state, null);
  h.push({ ...pending, error: 'offline' });
  assert.equal(h.label(), undefined);
});

test('提前收起只接末次意图，打断时续接当前帧，隐藏后不露上次动画', async t => {
  const h = setup(t, { calm: false });
  h.move('open');
  h.move('close');
  h.start();
  h.tick(1600);
  assert.equal(h.card.style.opacity, '0');
  assert.equal(h.runs.length, 0);
  h.move('open', { sentAt: Date.now() - 80, delay: 100 });
  h.tick(19);
  assert.equal(h.runs.length, 0);
  h.tick(1);
  assert.equal(h.runs.length, 1);
  h.move('close');
  h.move('open', { interrupted: true });
  assert.equal(h.runs.at(-1).frames[0].opacity, .6);
  h.runs.at(-1).finish();
  await Promise.resolve();
  assert.equal(h.card.style.opacity, '');
  h.move('close');
  h.hidden();
  h.tick(10000);
  assert.equal(h.card.style.opacity, '0');
  assert.equal(h.label(), undefined);
  assert.ok(h.unavailable.hidden);
});

for (const reason of ['null', 'reject', 'timeout']) {
  test('可见窗口重载不重播开合，首读异常可收起，迟到快照可恢复 ' + reason, async t => {
    const h = setup(t, { calm: false });
    const ready = h.start();
    h.move('resume');
    assert.equal(h.card.style.opacity, '');
    assert.equal(h.runs.length, 0);
    let hidden = 0;
    h.ipc.on('town:hide', () => hidden++);
    if (reason === 'reject') h.initial.reject(new Error('offline'));
    else h.initial.resolve(reason === 'null' ? null : pending);
    await ready;
    if (reason === 'timeout') h.tick(8000);
    assert.equal(h.unavailable.hidden, false);
    h.hide.onclick();
    assert.equal(hidden, 1);
    h.push(empty);
    assert.ok(h.unavailable.hidden);
    assert.equal(h.attrs.size, 0);
  });
}
