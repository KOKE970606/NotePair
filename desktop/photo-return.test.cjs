'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const { createTown } = require('./town.cjs');

// 走正式窗口入口。只提供内存中的账号、两扇假窗和可逐帧放行的动画层。
function setup(t) {
  const windows = [], captures = [], flights = [], events = [];
  const image = { toDataURL: () => 'data:image/png;base64,AA==' };
  class Window extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.bounds = { x: -1200, y: 50, width: options.width, height: options.height };
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {},
        send: (...args) => events.push(args),
        capturePage: async () => { captures.push(this); return image; },
      });
    }
    loadFile() { this.emit('ready-to-show'); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
    isMinimized() { return this.minimized; }
    getContentBounds() { return this.bounds; }
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 900 } }),
    getDisplayNearestPoint: () => screen.getPrimaryDisplay(), getCursorScreenPoint: () => ({ x: 20, y: 60 }) };
  const state = { today: '2026-01-10', viewDate: '2026-01-10', items: [], accountEditable: true };
  const backend = { owner: 'me', photoOwner() { return this.owner; }, snapshot: () => state,
    subscribe(fn) { this.publish = () => fn(state); return () => {}; } };
  const fx = { fly(data) {
    const shown = Promise.withResolvers(), arrived = Promise.withResolvers();
    flights.push({ data, shown: shown.resolve, arrived: arrived.resolve });
    return { shown: shown.promise, arrived: arrived.promise };
  } };
  const pet = { bounds: () => ({ x: 1100, y: 730, width: 100, height: 100 }), react: kind => events.push([kind]) };
  const town = createTown({ BrowserWindow: Window, ipcMain, backend, screen, fx, pet });
  t.after(() => town.shutdown());
  town.show();
  const panel = windows[0];
  const emit = (win, channel, ...args) => ipcMain.emit(channel, { sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args);
  const viewport = photoHome => emit(panel, 'town:viewport', { x: 0, y: 100, width: 740, height: 650, scrollLeft: 0, scrollTop: 0,
    kbHome: { x: 60, y: 152 }, photoHome });
  const open = () => { town.openPhotos(); return windows.at(-1); };
  const close = win => emit(win, 'photos:close');
  const reactions = () => events.filter(([name]) => ['town:kb-home', 'gulp'].includes(name));
  return { town, panel, viewport, open, close, captures, flights, reactions, backend, state, fx, image };
}

test('照片墙按面板上报的相纸或抽屉位置飞回，面板收起或最小化回有熊，等假纸画出再关', async t => {
  const h = setup(t);
  for (const [home, to, mode] of [
    [{ x: 126, y: 152 }, { x: -1074, y: 202 }],
    [{ x: 40, y: 76 }, { x: -1160, y: 126 }],
    [{ x: '错', y: 1 }, { x: -1200 + h.panel.bounds.width / 2, y: 130 }],
    [null, { x: 1150, y: 786 }, 'hidden'],
    [null, { x: 1150, y: 786 }, 'minimized'],
  ]) {
    h.panel.visible = mode !== 'hidden';
    h.panel.minimized = mode === 'minimized';
    h.viewport(home);
    const win = h.open(), count = h.flights.length;
    h.close(win);
    h.close(win);
    await tick();
    assert.equal(h.captures.length, count + 1);
    assert.equal(h.flights.length, count + 1);
    const flight = h.flights.at(-1);
    assert.deepEqual(flight.data, { rect: win.bounds, image: h.image.toDataURL(), color: '#fffdf8', to, drawerReturn: true });
    assert.equal(win.isDestroyed(), false);
    flight.shown();
    await tick();
    assert.equal(win.isDestroyed(), true);
    assert.equal(h.reactions().length, count);
    flight.arrived();
    await tick();
    assert.deepEqual(h.reactions().at(-1), mode ? ['gulp'] : ['town:kb-home', 'photos']);
  }
});

test('照片墙换号、权限失效或退出都立即销毁，不截图。旧截图和旧落点回执不能影响新窗', async t => {
  const h = setup(t);
  const first = h.open();
  h.backend.owner = 'other';
  h.backend.publish();
  assert.equal(first.isDestroyed(), true);
  const second = h.open();
  h.state.accountEditable = false;
  h.backend.publish();
  assert.equal(second.isDestroyed(), true);
  h.state.accountEditable = true;
  const pending = Promise.withResolvers();
  const third = h.open();
  third.webContents.capturePage = () => pending.promise;
  h.close(third);
  const fourth = h.open();
  pending.resolve(h.image);
  await tick();
  assert.equal(third.isDestroyed(), true);
  assert.equal(fourth.isDestroyed(), false);
  assert.equal(h.flights.length, 0);
  assert.equal(h.captures.length, 0);
  h.close(fourth);
  await tick();
  h.flights[0].shown();
  await tick();
  const fifth = h.open();
  h.flights[0].arrived();
  await tick();
  assert.deepEqual(h.reactions(), []);
  assert.equal(fifth.isDestroyed(), false);
  h.town.shutdown();
  assert.equal(fifth.isDestroyed(), true);
  assert.equal(h.captures.length, 1);
});

test('账号变化先于广播或发生在截图途中，都不能把旧相片交给动画层', async t => {
  const h = setup(t);
  const first = h.open();
  h.backend.owner = 'other';
  h.close(first);
  assert.equal(first.isDestroyed(), true);
  assert.equal(h.captures.length, 0);
  const second = h.open();
  const pending = Promise.withResolvers();
  second.webContents.capturePage = () => pending.promise;
  h.close(second);
  h.backend.owner = 'next';
  h.backend.publish();
  assert.equal(second.isDestroyed(), true);
  const third = h.open();
  pending.resolve(h.image);
  await tick();
  assert.equal(h.flights.length, 0);
  assert.equal(third.isDestroyed(), false);
});

test('照片墙截图失败或超时、动画层故障、窗口不可见时能关窗，迟到的图片不补飞', async t => {
  const h = setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  for (const capture of [async () => { throw Error(); }, () => pending.promise, async () => ({ toDataURL: () => 'data:,' })]) {
    const win = h.open();
    win.webContents.capturePage = capture;
    h.close(win);
    await tick();
    t.mock.timers.tick(900);
    await tick();
    assert.equal(win.isDestroyed(), true);
  }
  pending.resolve(h.image);
  await tick();
  assert.equal(h.flights.length, 0);
  const hidden = h.open();
  hidden.hide();
  h.close(hidden);
  assert.equal(hidden.isDestroyed(), true);
  assert.equal(h.captures.length, 0);
  h.fx.fly = () => { throw Error(); };
  const failed = h.open();
  h.close(failed);
  await tick();
  assert.equal(failed.isDestroyed(), true);
  assert.deepEqual(h.reactions(), []);
});
