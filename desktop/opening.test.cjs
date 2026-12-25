// 只模拟窗口、屏幕和时间，不创建 Electron 实窗或触碰真实桌面。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createFxLayer, openDrawerWindow, frontDrawerWindow } = require('./fx-layer.cjs');

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const ipcMain = new EventEmitter(), events = [], windows = [];
  const anchor = { x: 260, y: 200 };
  let cursor = anchor, focused = {}, valid = true;
  class Win extends EventEmitter {
    static getFocusedWindow() { return focused; }
    constructor(options) {
      super();
      if (options.fail) throw Error('模拟创建失败');
      this.visible = false;
      this.webContents = new EventEmitter();
      this.webContents.ipc = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = (channel, data) => events.push({ channel, ...data });
      windows.push(this);
      events.push({ phase: 'create' });
    }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore) { assert.equal(ignore, true); }
    isDestroyed() { return !!this.dead; }
    destroy() { this.dead = true; this.webContents = null; this.emit('closed'); }
    loadFile(file, options) { this.loadOptions = options; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; }
    show() { this.visible = true; events.push({ phase: 'show' }); }
    showInactive() { this.visible = true; events.push({ phase: 'inactive' }); }
    moveTop() { assert.ok(this.visible); events.push({ phase: 'front' }); }
    focus() { events.push({ phase: 'focus' }); }
    setBounds(b) { this.bounds = b; }
  }
  const screen = {
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: ({ x }) => x < 0
      ? { scaleFactor: 1.5, bounds: { x: -1280, y: -100, width: 1280, height: 720 } }
      : { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  };
  const fx = createFxLayer({ BrowserWindow: Win, ipcMain, screen });
  t.after(() => fx.destroy());
  const layer = fx.warm();
  layer.webContents.emit('did-finish-load');
  const last = phase => events.findLast(e => e.phase === phase);
  function release(kind, fast) {
    cursor = anchor;
    fx.trayPullStart({ kind, anchor });
    cursor = { x: -501, y: -90 };
    if (!fast) t.mock.timers.tick(8);
    cursor = { x: -1279, y: -99 };
    const drop = fx.trayPullEnd();
    assert.deepEqual(drop, { popped: true, screenX: cursor.x, screenY: cursor.y });
  }
  function create(kind = 'kb', fail = false) {
    openDrawerWindow({
      BrowserWindow: Win, kind, point: cursor, fx, file: 'mock',
      options: { x: -1280, y: -100, width: 820, height: 600, fail },
      attach: () => {}, valid: () => valid,
    });
    return windows.at(-1);
  }
  const expanded = (id = last('unfold').id, sender = layer.webContents) => ipcMain.emit('fx:flight', { sender }, id, 'expanded');
  function present(win, senderFrame = win.webContents.mainFrame, sender = win.webContents) {
    win.webContents.ipc.emit('paper:present', { sender, senderFrame });
  }
  return { layer, release, create, expanded, present, events, last, fx, blur() { focused = null; }, logout() { valid = false; } };
}

test('抽屉窗跨屏收回时先提起透明层，复用同层也不抢焦点，浮贴维持原顺序', t => {
  const { fx, events } = setup(t);
  const rect = { x: -810, y: 0, width: 720, height: 400 }, to = { x: 40, y: 96 };
  for (const drawerReturn of [true, true, false]) {
    const before = events.length;
    fx.fly({ rect, to, drawerReturn });
    const sent = events.slice(before);
    assert.deepEqual(sent.filter(e => e.phase).map(e => e.phase).filter(p => p !== 'inactive'),
      drawerReturn ? ['front'] : []);
    assert.equal(sent.at(-1).channel, 'fx:fly');
    assert.equal(sent.at(-1).drawerReturn, drawerReturn);
    assert.deepEqual(sent.at(-1).to, { x: 1320, y: 196 });
  }
});

test('松手先投递展开再建窗，跨屏坐标保持 DIP，实窗先就绪也要等本次展开', async t => {
  const h = setup(t);
  h.release('kb');
  const win = h.create();
  assert.deepEqual(h.events.slice(-2).map(e => e.phase), ['unfold', 'create']);
  const sheet = h.last('unfold');
  assert.ok(Number.isSafeInteger(sheet.startedAt));
  assert.deepEqual(win.loadOptions, { query: { paperStart: String(sheet.startedAt) } });
  assert.deepEqual(sheet.cursor, { x: 1, y: 1 });
  assert.deepEqual(sheet.rect, { x: 0, y: 0, width: 820, height: 600 });
  assert.equal(h.last('end'), undefined);
  win.emit('ready-to-show');
  frontDrawerWindow(win);
  h.expanded(sheet.id, win.webContents);
  h.expanded(sheet.id + 1);
  await Promise.resolve();
  assert.equal(win.visible, false);
  h.expanded();
  await Promise.resolve();
  assert.deepEqual(h.events.slice(-3).map(e => e.phase || e.channel), ['show', 'focus', 'paper:present']);
  h.present(win, {});
  h.present(win, win.webContents.mainFrame, h.layer.webContents);
  assert.equal(h.last('handoff'), undefined);
  h.present(win);
  assert.equal(h.last('handoff').shown, true);
  assert.equal(win.webContents.ipc.listenerCount('paper:present'), 0);
  t.mock.timers.tick(700);
  t.mock.timers.tick(120);
  assert.equal(h.layer.visible, false);
  frontDrawerWindow(win);
  assert.equal(h.last('focus'), h.events.at(-1));
});

test('有熊包裹借用穿透动画层，保持工作区坐标，不抢焦点或打断另一屏的动效', t => {
  const { fx, layer, events } = setup(t);
  const tip = { title: '新版 0.7.3', lines: ['正在下载'], progress: 0.3 };
  const latest = () => events.findLast(event => event.channel === 'fx:parcel-tip');
  const anchor = { x: 50, y: 100, width: 90, height: 110 };
  fx.parcelTip(tip, anchor);
  assert.equal(layer.visible, true);
  assert.deepEqual(latest().anchor, anchor);
  assert.equal(events.at(-1).phase, 'inactive');
  fx.burst({ x: -1200, y: -10 });
  assert.deepEqual(latest().anchor, { ...anchor, x: 1330, y: 200 });
  assert.deepEqual(latest().area, { x: 1280, y: 100, width: 1920, height: 1080 });
  t.mock.timers.tick(1200);
  assert.equal(layer.visible, true);
  fx.burst({ x: 700, y: 120 });
  fx.parcelTip(null);
  assert.equal(latest().data, null);
  t.mock.timers.tick(150);
  assert.equal(layer.visible, true);
  t.mock.timers.tick(550);
  t.mock.timers.tick(120);
  assert.equal(layer.visible, false);
  assert.equal(events.some(e => e.phase === 'show' || e.phase === 'focus'), false);
});

test('快速甩出无需等轮询，纸先到位会保持到首帧，用户已切走只显示不抢焦点', async t => {
  const h = setup(t);
  h.release('photos', true);
  const win = h.create('photos');
  h.expanded();
  await Promise.resolve();
  t.mock.timers.tick(1500);
  assert.equal(h.layer.visible, true);
  assert.equal(win.visible, false);
  h.blur();
  win.emit('ready-to-show');
  assert.equal(win.visible, true);
  assert.ok(h.last('inactive'));
  assert.equal(h.last('focus'), undefined);
  assert.equal(h.last('handoff'), undefined);
  h.present(win);
  assert.equal(h.last('handoff').shown, true);
});

test('已有窗或未获准新开只撤预览，非拖出直开不等动画；启动失败、关闭和过期回执不留纸', async t => {
  const h = setup(t);
  h.release('kb');
  await Promise.resolve();
  assert.equal(h.events.at(-1).phase, 'end');
  const direct = h.create();
  assert.equal(direct.loadOptions, undefined);
  direct.emit('ready-to-show');
  assert.equal(direct.visible, true);
  assert.equal(h.last('unfold'), undefined);
  h.release('kb');
  assert.throws(() => h.create('kb', true), /模拟创建失败/);
  assert.equal(h.last('handoff').shown, false);
  h.release('photos');
  const win = h.create('photos');
  win.destroy();
  h.expanded();
  win.emit('ready-to-show');
  await Promise.resolve();
  assert.equal(h.last('handoff').shown, false);
  assert.equal(win.visible, false);
  h.release('photos');
  const lost = h.create('photos');
  h.logout();
  h.expanded();
  lost.emit('ready-to-show');
  await Promise.resolve();
  assert.equal(lost.dead, true);
  assert.equal(lost.visible, false);
});

test('动画丢回执仍显示就绪实窗，首帧超时则撤掉假纸和未就绪的实窗', async t => {
  const h = setup(t);
  h.release('kb');
  const live = h.create();
  live.emit('ready-to-show');
  t.mock.timers.tick(850);
  await Promise.resolve();
  assert.equal(live.visible, true);
  assert.equal(h.last('handoff'), undefined);
  t.mock.timers.tick(850);
  assert.equal(h.last('handoff').shown, true);
  assert.equal(live.webContents.ipc.listenerCount('paper:present'), 0);
  h.release('photos');
  const late = h.create('photos');
  t.mock.timers.tick(10000);
  late.emit('ready-to-show');
  await Promise.resolve();
  assert.equal(late.dead, true);
  assert.equal(late.visible, false);
  assert.equal(h.last('handoff').shown, false);
});

test('实窗等待第二帧时切换账户、关闭、崩溃或收回，结束交接且不留下监听', async t => {
  const h = setup(t);
  for (const reason of ['close', 'crash', 'fly', 'logout']) {
    h.release('kb');
    const win = h.create(), web = win.webContents;
    win.emit('ready-to-show');
    h.expanded();
    await Promise.resolve();
    assert.equal(web.ipc.listenerCount('paper:present'), 1);
    if (reason === 'close') win.destroy();
    if (reason === 'crash') web.emit('render-process-gone');
    if (reason === 'fly') win.flyingHome = true;
    if (reason === 'logout') h.logout();
    web.ipc.emit('paper:present', { sender: web, senderFrame: web.mainFrame });
    assert.equal(win.isDestroyed(), reason !== 'fly');
    assert.equal(web.ipc.listenerCount('paper:present'), 0);
    assert.equal(h.last('handoff').shown, false);
  }
  t.mock.timers.tick(12000);
  assert.equal(h.events.filter(e => e.phase === 'handoff').length, 4);
});

test('两窗预加载仅回应本窗一次请求，等 DOM 就绪及两帧，不传数据或向页面新增方法', async () => {
  for (const name of ['kb', 'photo']) {
    const ipcRenderer = new EventEmitter(), window = new EventEmitter(), frames = [], sent = [], bridges = {};
    window.addEventListener = window.once.bind(window);
    ipcRenderer.sendSync = () => 'zh-CN';
    ipcRenderer.send = (...args) => sent.push(args);
    const contextBridge = { exposeInMainWorld: (key, value) => { bridges[key] = value; } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, name + '-preload.cjs'), 'utf8'), {
      require: () => ({ ipcRenderer, contextBridge }), window, requestAnimationFrame: fn => frames.push(fn),
    });
    assert.equal(Object.keys(bridges).length, 2);
    assert.equal(Object.values(bridges).some(b => 'present' in b), false);
    if (name === 'kb') window.emit('DOMContentLoaded');
    ipcRenderer.emit('paper:present');
    ipcRenderer.emit('paper:present');
    if (name === 'photo') {
      await Promise.resolve();
      assert.equal(frames.length, 0);
      window.emit('DOMContentLoaded');
    }
    await Promise.resolve();
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual(sent, []);
    frames.shift()();
    assert.deepEqual(sent, [['paper:present']]);
    assert.equal(frames.length, 0);
  }
});
