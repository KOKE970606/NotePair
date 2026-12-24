'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const { createPhotoWall } = require('./photo-window.cjs');

const owner = 'alice', monday = '2026-01-05', friday = '2026-01-09';
const photo = { assetId: 'photo-friday', workDate: friday, noteId: null, rowVersion: 7, captionVersion: 7,
  labelText: '桥边', name: '湖面.jpg' };
const board = { ...photo, assetId: 'photo-board', noteId: 'note-sketch', captionVersion: 0, protected: true };

function page(items, date) {
  return { status: 200, data: { ownerId: owner, scope: 'wall', items, date } };
}
function saved({ assetId, workDate, noteId, baseRow, captionVersion, labelText }) {
  return { status: 200, data: { ok: true, ownerId: owner, assetId, workDate, noteId, labelText,
    rowVersion: noteId === null ? baseRow + 1 : baseRow, captionVersion: captionVersion + 1 } };
}

// 沿用 town.test.cjs 的内存窗口和主框架替身。真实预加载经 IPC 进入主进程，不加载页面或连接主机。
function setup(t, items = [photo]) {
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, send() {} });
    }
    loadFile() { this.emit('ready-to-show'); }
    show() {}
    focus() {}
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const handlers = new Map(), ipcMain = new EventEmitter(), calls = [], prompts = [];
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  const store = {
    owner, photoOwner() { return this.owner; },
    snapshot: () => ({ today: '2026-01-10', accountEditable: true, items: [] }),
    list: ({ date }) => page(items, date),
    caption: saved,
    purge: () => ({ status: 200, data: { purged: true } }),
    async photoWall(action, input) {
      calls.push([action, structuredClone(input)]);
      return this[action](input);
    },
  };
  const dialog = { async showMessageBox(win, options) { prompts.push(options); return { response: 1 }; } };
  const wall = createPhotoWall({ BrowserWindow: Window, ipcMain, store, dialog,
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) },
    options: () => ({}), attachGuards() {}, watchFront() {} });
  t.after(() => wall.close());
  wall.open({ x: 300, y: 100 });
  const win = wall.window(), sender = win.webContents, from = { sender, senderFrame: sender.mainFrame };
  const window = { addEventListener() {} }, invocations = [];
  const electron = {
    contextBridge: { exposeInMainWorld(name, api) { window[name] = api; } },
    ipcRenderer: Object.assign(new EventEmitter(), {
      sendSync: () => 'zh-CN',
      send: (channel, ...args) => ipcMain.emit(channel, from, ...args),
      invoke(channel, ...args) {
        invocations.push([channel, ...args]);
        return handlers.get(channel)(from, ...args);
      },
    }),
  };
  vm.runInNewContext(fs.readFileSync(win.options.webPreferences.preload, 'utf8'),
    { window, require(name) { assert.equal(name, 'electron'); return electron; } });
  return { api: window.doubearPhotos, from, handlers, store, wall, win, calls, prompts, invocations };
}

test('照片墙备注：预加载只传四个参数，按全墙和历史页各自的代表项写完整原文，多份保护仅限删除', async t => {
  const latest = { ...photo, protected: true, copies: 3 };
  const past = { ...latest, assetId: 'photo-monday', workDate: monday, copies: 1 };
  const { api, store, calls, invocations, prompts } = setup(t);
  store.list = ({ date }) => page([date ? past : latest], date);
  const text = '  湖边\n' + '散步。'.repeat(150) + '\n🌧  ';
  for (const [date, item] of [[undefined, latest], [monday, past]]) {
    const { assetId, workDate } = item;
    assert.equal((await api.list({ date })).status, 200);
    assert.notEqual((await api.purge([assetId])).status, 200);
    const result = await api.caption(assetId, 7, 7, text, { ownerId: 'bob', workDate: '2026-01-10', noteId: 'other' });
    assert.deepEqual(invocations.at(-1), ['photos:caption', assetId, 7, 7, text]);
    const expected = { scope: 'wall', assetId, workDate, noteId: null, baseRow: 7, captionVersion: 7, labelText: text };
    assert.deepEqual(calls.at(-1), ['caption', expected]);
    assert.deepEqual(result, saved(expected));
  }
  assert.equal(prompts.length, 0);
  assert.deepEqual(calls.map(([name]) => name), ['list', 'caption', 'list', 'caption']);
});

test('照片墙备注：只准当前窗口主框架、当前账号和本页单图，旧窗口重开后不能复用权限', async t => {
  const { api, from, handlers, store, wall, calls } = setup(t);
  const args = [photo.assetId, 7, 7, '改'];
  assert.notEqual((await api.caption(...args)).status, 200);
  await api.list({});
  const foreign = { mainFrame: {} };
  const submit = handlers.get('photos:caption');
  for (const event of [{ sender: foreign, senderFrame: foreign.mainFrame }, { ...from, senderFrame: {} }])
    assert.notEqual((await submit(event, ...args)).status, 200);
  for (const id of ['photo-elsewhere', [photo.assetId]])
    assert.notEqual((await api.caption(id, 7, 7, '改')).status, 200);
  assert.notEqual((await api.caption(photo.assetId, 7, 7, { labelText: '改' })).status, 200);
  store.owner = 'bob';
  assert.notEqual((await api.caption(...args)).status, 200);
  store.owner = owner;
  store.list = () => page([board]);
  assert.equal((await api.list({})).status, 200);
  assert.notEqual((await api.caption(...args)).status, 200);
  wall.close();
  wall.open({ x: 300, y: 100 });
  const sender = wall.window().webContents;
  await handlers.get('photos:list')({ sender, senderFrame: sender.mainFrame }, {});
  assert.notEqual((await api.caption(board.assetId, 7, 0, '旧窗')).status, 200);
  assert.deepEqual(calls.map(([name]) => name), ['list', 'list', 'list']);
});

test('照片墙备注：旧主机不给备注版则拒写，行版或备注版不符均不转发', async t => {
  const legacy = { ...photo, assetId: 'photo-legacy' };
  delete legacy.captionVersion;
  const { api, calls } = setup(t, [legacy, photo, board]);
  await api.list({});
  assert.equal((await api.caption(legacy.assetId, 7, 7, '改')).status, 501);
  for (const [id, baseRow, version] of [[photo.assetId, 6, 7], [photo.assetId, 7, 6],
    [board.assetId, 6, 0], [board.assetId, 7, 1]]) {
    assert.equal((await api.caption(id, baseRow, version, '改')).status, 409);
  }
  assert.equal(calls.length, 1);
});

test('照片墙备注：板图只增墙上备注版，原板编号和行版不变，清空后也不能永久删除', async t => {
  const { api, calls, prompts } = setup(t, [board]);
  await api.list({});
  const { assetId, workDate, noteId } = board;
  for (const [captionVersion, labelText] of [[0, '下雨前'], [1, '']]) {
    const expected = { scope: 'wall', assetId, workDate, noteId, baseRow: 7, captionVersion, labelText };
    assert.deepEqual(await api.caption(assetId, 7, captionVersion, labelText), saved(expected));
    assert.deepEqual(calls.at(-1), ['caption', expected]);
    assert.equal((await api.caption(assetId, 7, captionVersion, '旧稿')).status, 409);
  }
  assert.notEqual((await api.purge([assetId])).status, 200);
  assert.equal(prompts.length, 0);
  assert.deepEqual(calls.map(([name]) => name), ['list', 'caption', 'caption']);
});

test('照片墙备注：保存期间互斥，迟到的旧列表不能复位版本，下一次改字和删除都用新行版', async t => {
  const { api, store, win, calls, prompts } = setup(t, [photo, board]);
  const id = photo.assetId;
  await api.list({});
  const old = Promise.withResolvers(), write = Promise.withResolvers();
  store.list = () => old.promise;
  const loading = api.list({});
  store.caption = () => write.promise;
  const changing = api.caption(id, 7, 7, '下雨前');
  assert.equal(calls.at(-1)[0], 'caption');
  const receipt = saved(calls.at(-1)[1]);
  assert.notEqual((await api.caption(id, 7, 7, '重复')).status, 200);
  assert.notEqual((await api.caption(board.assetId, 7, 0, '另一张')).status, 200);
  assert.notEqual((await api.list({ date: monday })).status, 200);
  assert.notEqual((await api.purge([id])).status, 200);
  api.close();
  assert.equal(win.isDestroyed(), false);
  assert.equal(prompts.length, 0);
  assert.deepEqual(calls.map(([name]) => name), ['list', 'list', 'caption']);
  write.resolve(receipt);
  assert.deepEqual(await changing, receipt);
  old.resolve(page([photo]));
  assert.notEqual((await loading).status, 200);
  store.caption = saved;
  assert.equal((await api.caption(id, 7, 7, '旧稿')).status, 409);
  assert.equal((await api.caption(id, 8, 8, '')).data.rowVersion, 9);
  const deleting = api.purge([id]);
  assert.notEqual((await api.caption(id, 9, 9, '正在删除')).status, 200);
  assert.deepEqual((await deleting).data.removed, [id]);
  assert.deepEqual(calls.at(-1), ['purge', { scope: 'wall', assetId: id, baseRow: 9 }]);
  assert.notEqual((await api.caption(id, 9, 9, '已删除')).status, 200);
  api.close();
  assert.equal(win.isDestroyed(), true);
});

test('照片墙备注：账号切换时丢弃旧账号成功回执，不向新账号返回原文', async t => {
  const { api, store, calls } = setup(t);
  await api.list({});
  const gate = Promise.withResolvers();
  store.caption = () => gate.promise;
  const writing = api.caption(photo.assetId, 7, 7, '原账号私稿');
  assert.equal(calls.at(-1)[0], 'caption');
  store.owner = 'bob';
  gate.resolve(saved(calls.at(-1)[1]));
  const result = await writing;
  assert.notEqual(result.status, 200);
  assert.doesNotMatch(JSON.stringify(result), /原账号私稿/);
});

test('照片墙备注：冲突、离线及身份或版本不符的回执均不冒充已保存，可在原版本重试', async t => {
  const { api, store, calls } = setup(t);
  await api.list({});
  const submit = () => api.caption(photo.assetId, 7, 7, '再试');
  for (const status of [0, 409, 410, 503]) {
    store.caption = () => ({ status, data: {} });
    assert.equal((await submit()).status, status);
  }
  for (const wrong of [{ ok: false }, { ownerId: 'bob' }, { assetId: 'photo-elsewhere' }, { workDate: monday },
    { labelText: '其他稿' }, { rowVersion: 7, captionVersion: 7 },
    { noteId: board.noteId }, { rowVersion: 9 }, { captionVersion: 9 }]) {
    const before = calls.length;
    store.caption = input => {
      const receipt = saved(input);
      Object.assign(receipt.data, wrong);
      return receipt;
    };
    assert.notEqual((await submit()).status, 200, JSON.stringify(wrong));
    assert.equal(calls.length, before + 1);
  }
  store.caption = saved;
  assert.equal((await submit()).data.rowVersion, 8);
});
