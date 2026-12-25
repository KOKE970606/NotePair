const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createTown, fitPosition, fitBoardBounds, originalFileName, COLORS, WATER_COLOR, SKETCH_COLOR, FLOAT_PAD } = require('./town.cjs');

/** 内存里的正式记录：只实现窗口层会调用的那几样。 */
function fakeStore({ today = '2026-11-09', addResult } = {}) {
  let serial = 0;
  const listeners = new Set();
  const store = {
    state: { today, viewDate: today, historyDates: [], editable: true, accountEditable: true },
    items: [],
    patches: [],
    removed: [],
    snapshot() { return { ...store.state, items: store.items.filter(item => item.day === store.state.viewDate) }; },
    floating: id => store.items.find(item => item.id === id && item.day === store.state.today) || null,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    publish(next) { Object.assign(store.state, next); for (const listener of listeners) listener(store.snapshot()); },
    async start() {},
    async add(seed) {
      if (addResult !== undefined) return addResult;
      if (store.state.viewDate !== store.state.today && seed.toToday !== true) return null;
      const item = { id: `note-${String(++serial).padStart(4, '0')}`, kind: seed.kind || 'note', day: store.state.today, color: seed.color || COLORS[0], x: seed.x ?? 40, y: seed.y ?? 40, width: seed.width ?? 300, height: seed.height ?? 270, body: seed.body || '' };
      store.items.push(item);
      return item;
    },
    patch(id, next, fromFloat) {
      store.patches.push({ id, next, fromFloat });
      const item = store.items.find(row => row.id === id);
      if (item) Object.assign(item, next);
      return { ok: true };
    },
    remove(id) { store.removed.push(id); store.items = store.items.filter(row => row.id !== id); },
    async flush() { return { ok: true }; },
    holdDay() {},
    view(date) { store.state.viewDate = date; store.state.editable = date === store.state.today; },
  };
  return store;
}

function fakeFx() {
  const calls = []; let settle = null;
  return {
    calls,
    settle(ok = true) { const done = settle; settle = null; done?.(ok); },
    pullStart(data) { calls.push(['start', data]); return { handoffMs: 0 }; },
    pullRelease(rect) { calls.push(['release', rect]); return new Promise(resolve => { settle = resolve; }); },
    pullClear() { calls.push(['clear']); },
    pullCancel() { calls.push(['cancel']); },
  };
}
const tickLater = () => new Promise(resolve => setTimeout(resolve, 5));

test('CLI 指定贴放主屏左侧，重复移动复用同一浮窗，版本失效不动', async t => {
  const { controller, windows, store } = setup(t);
  const item = await store.add({ body: '今天要记得的事' });
  await assert.rejects(controller.floatPaper(item.id, 'left', () => { throw Error('过期'); }), /过期/);
  assert.equal(windows.length, 0);
  const left = await controller.floatPaper(item.id, 'left', () => {});
  assert.equal(left.x, 24);
  assert.equal(left.y, 385);
  windows[0].emit('ready-to-show');
  assert.deepEqual(controller.floatBounds(item.id), left);
  const right = await controller.floatPaper(item.id, 'right', () => {});
  assert.equal(right.x, 1920 - 24 - item.width);
  assert.equal(windows.length, 1);
  assert.equal(store.items.length, 1);
  assert.equal(item.x, 40);
  assert.equal(item.y, 40);
});

function setup(t, { store = fakeStore(), fx = fakeFx(), pet = null, extra = {} } = {}) {
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.bounds = { x: 200, y: 100, width: options.width, height: options.height }; this.visible = false;
      this.webContents = new EventEmitter(); this.webContents.mainFrame = {}; this.webContents.sent = [];
      this.webContents.send = (channel, ...args) => this.webContents.sent.push([channel, ...args]);
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.capturePage = async () => ({ toDataURL: () => 'data:image/png;base64,AA==' });
      windows.push(this);
    }
    loadFile(file, options) { this.loaded = { file, options }; }
    isDestroyed() { return !!this.destroyed; } show() { this.visible = true; } hide() { this.visible = false; }
    showInactive() { this.visible = true; } focus() {} isVisible() { return this.visible; }
    isFocused() { return !!this.focused; } setAlwaysOnTop(value) { this.onTop = value; }
    getBounds() { return this.bounds; } getContentBounds() { return this.bounds; }
    setPosition(x, y) { Object.assign(this.bounds, { x, y }); }
    setBounds(next) { Object.assign(this.bounds, next); }
    destroy() { this.destroyed = true; this.emit('closed'); }
    close() { let stopped = false; this.emit('close', { preventDefault() { stopped = true; } }); if (!stopped) this.destroy(); }
  }
  const ipc = new EventEmitter(); const handlers = new Map(); ipc.handle = (name, fn) => handlers.set(name, fn);
  const copied = [];
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  let cursor = { x: 500, y: 200 };
  const controller = createTown({ BrowserWindow: Window, ipcMain: ipc,
    screen: { getPrimaryDisplay: () => ({ workArea: area }), getDisplayNearestPoint: () => ({ workArea: area }), getDisplayMatching: () => ({ workArea: area }), getCursorScreenPoint: () => cursor },
    onExit: () => {}, backend: store, fx, pet, clipboard: { writeText: text => copied.push(text) }, ...extra,
  });
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  const get = win => handlers.get('town:get')(event(win));
  const add = data => handlers.get('town:add')(event(windows[0]), data);
  t.after(() => controller.shutdown());
  return { windows, controller, ipc, handlers, event, get, add, store, fx, copied, cursor: value => { cursor = value; } };
}

/** 从小熊拉一张贴：开始、松手、假纸落稳、浮窗画好，换手完成。 */
async function pullNote(h, at = { x: 900, y: 400 }) {
  h.controller.beginPetDrag({ color: COLORS[2] });
  await tickLater();
  h.cursor(at);
  h.controller.finishDrag();
  const float = h.windows.at(-1);
  float.emit('ready-to-show');
  h.fx.settle();
  await tickLater();
  return float;
}

test('照片墙随菜单切换原生标题、离线提示和删除确认，单张与多张都默认取消', async t => {
  const language = require('./language-menu.cjs').languageMenu({ initial: 'en', save() {}, notify() {} });
  const store = fakeStore(), prompts = [];
  const dialog = { async showMessageBox(win, options) { prompts.push(options); return { response: 0 }; } };
  const h = setup(t, { store, extra: { dialog, photoText: language.t } });
  h.controller.show();
  const board = h.windows[0];
  assert.equal(h.controller.openPhotos(), false);
  assert.deepEqual(board.webContents.sent.at(-1), ['town:notice', 'Connect to your host and sign in to open Photo Wall.']);
  store.photoOwner = () => 'me';
  store.photoWall = async action => {
    assert.equal(action, 'list');
    return { status: 200, data: { ownerId: 'me', items: [{ assetId: 'a' }, { assetId: 'b' }] } };
  };
  h.controller.openPhotos();
  const wall = h.windows[1], from = h.event(wall);
  assert.equal(wall.options.title, 'NotePair · Photo Wall');
  await h.handlers.get('photos:list')(from, {});
  const purge = h.handlers.get('photos:purge');
  for (const ids of [['a'], ['a', 'b']]) assert.ok((await purge(from, ids)).data.canceled);
  assert.equal(prompts[0].message, 'Permanently delete 1 selected photo?');
  assert.equal(prompts[1].message, 'Permanently delete 2 selected photos?');
  assert.match(prompts[1].detail, /past days.*host.*cannot be undone.*backups.*Remove tag/);
  assert.deepEqual(prompts[1].buttons, ['Cancel', 'Delete permanently']);
  language.entries()[0].submenu.find(item => item.label === '简体中文').click();
  assert.ok((await purge(from, ['b'])).data.canceled);
  assert.deepEqual(prompts[2].buttons, ['取消', '永久删除']);
  for (const prompt of prompts) assert.equal(prompt.defaultId === 0 && prompt.cancelId === 0, true);
});

test('照片墙沿用列表通道传递标签、主题和日期，缺主题回执时不开放本页', async t => {
  const store = fakeStore(), calls = [];
  store.photoOwner = () => 'me';
  store.photoImage = async () => '已授权';
  const data = { ownerId: 'me', scope: 'wall', date: store.state.today, total: 1,
    items: [{ assetId: 'photo-01', workDate: store.state.today, rowVersion: 1 }] };
  store.photoWall = async (action, input) => { calls.push({ action, input }); return { status: 200, data }; };
  const h = setup(t, { store });
  h.controller.show();
  h.controller.openPhotos();
  const from = h.event(h.windows[1]);
  const call = (name, ...args) => h.handlers.get('photos:' + name)(from, ...args);
  const input = { date: data.date, tag: ['像素画'], topics: ['animals', 'plants'], cursor: 'next' };
  assert.equal((await call('list', { topics: 'plants' })).status, 403);
  assert.equal((await call('list', { ...input, limit: 900, scope: 'all', url: '忽略' })).status, 403);
  assert.deepEqual(calls, [{ action: 'list', input: { ...input, limit: 60, scope: 'wall' } }]);
  assert.equal(await call('image', 'photo-01', true), '');
  data.facets = { tags: [], topics: input.topics.map(id => ({ id, count: 1, total: 1 })) };
  assert.deepEqual((await call('list', input)).data.facets, data.facets);
  assert.equal(await call('image', 'photo-01', true), '已授权');
});

test('照片墙独立于小镇，只允许当前账号、主框架和本页图片，通过原生确认才按读到的行版删除', async t => {
  const store = fakeStore();
  const calls = [], dialogs = [];
  let owner = 'me', response = 0;
  store.photoOwner = () => owner;
  store.photoWall = async (action, data) => {
    calls.push([action, data]);
    if (action === 'list') return { status: 200, data: { ownerId: owner, scope: 'wall', date: data.date, items: [
      { assetId: 'photo-01', rowVersion: 9 }, { assetId: 'board-01', noteId: 'sketch' },
      { assetId: 'twice-01', copies: 2 }, { assetId: 'other-day', protected: true },
    ].map(item => ({ ...item, workDate: data.date })) } };
    if (action === 'purge') return { status: 200, data: { purged: true } };
    return { status: 200, data: { ok: true } };
  };
  store.photoImage = async (id, full) => id + (full ? '-full' : '-small');
  const dialog = { async showMessageBox(win, options) { dialogs.push([win, options]); return { response }; } };
  const h = setup(t, { store, extra: { dialog } });
  h.controller.show();
  const board = h.windows[0];
  h.ipc.emit('town:open-photos', h.event(board), { x: 35, y: 70 });
  h.controller.openPhotos();
  assert.equal(h.windows.length, 2);
  const win = h.windows[1];
  const from = h.event(win), call = (name, ...args) => h.handlers.get('photos:' + name)(from, ...args);
  assert.match(win.loaded.file, /photo-wall\.html$/);
  assert.equal(win.options.parent, undefined);
  assert.equal(win.options.webPreferences.sandbox, true);
  win.emit('ready-to-show');
  board.hide();
  assert.ok(win.isVisible());
  win.focused = true;
  assert.ok(h.controller.isFront());
  win.isMaximized = () => false;
  h.cursor({ x: 900, y: 430 });
  h.ipc.emit('photos:drag', from, .5, 30);
  assert.equal(win.bounds.x, 900 - win.bounds.width / 2);
  assert.equal(win.bounds.y, 400);
  for (const foreign of [h.event(board), { ...from, senderFrame: {} }]) {
    assert.equal((await h.handlers.get('photos:list')(foreign, {})).status, 403);
  }
  assert.equal(await call('image', 'photo-01'), '');
  assert.equal((await call('list', { date: '2026-11-10' })).status, 403);
  assert.equal((await call('list', { limit: 999, date: '2026-11-08' })).data.today, '2026-11-09');
  assert.equal(calls[0][1].scope, 'wall');
  assert.equal(calls[0][1].date, '2026-11-08');
  assert.equal(calls[0][1].limit, 60);
  assert.equal(await call('image', 'photo-01', true), 'photo-01-full');
  assert.equal((await call('tag', 'photo-01', '配色', 'add')).status, 200);
  assert.equal(calls.at(-1)[1].scope, 'wall');
  assert.equal(calls.at(-1)[1].date, '2026-11-08');
  for (const id of ['board-01', 'twice-01', 'other-day']) {
    assert.equal((await call('purge', [id])).status, 403);
    assert.equal((await call('purge', ['photo-01', id])).status, 403);
  }
  assert.equal((await call('tag', 'photo-01', '配色', 'purge')).status, 403);
  for (const ids of [[], ['陌生图片'], ['photo-01', 'photo-01']]) assert.equal((await call('purge', ids)).status, 403);
  assert.equal(dialogs.length, 0);
  assert.ok((await call('purge', ['photo-01'])).data.canceled);
  assert.equal(dialogs[0][0], win);
  assert.equal(dialogs[0][1].cancelId, dialogs[0][1].defaultId);
  assert.equal(calls.length, 2);
  response = 1;
  const first = call('purge', ['photo-01']);
  assert.equal((await call('purge', ['photo-01'])).status, 403);
  assert.deepEqual((await first).data.removed, ['photo-01']);
  assert.deepEqual(calls.at(-1), ['purge', { assetId: 'photo-01', baseRow: 9, scope: 'wall' }]);
  assert.equal(await call('image', 'photo-01'), '');
  await call('list', {});
  const changing = call('purge', ['photo-01']);
  owner = 'other';
  store.publish({});
  assert.equal((await changing).status, 403);
  assert.ok(win.isDestroyed());
  assert.equal(calls.filter(([name]) => name === 'purge').length, 1);
});

test('切到新的一天时收回桌面贴，画板保留历史日期', async t => {
  const h = setup(t);
  h.controller.show();
  const float = await pullNote(h);
  assert.equal(h.windows.length, 2);
  assert.ok(float.visible);
  h.store.publish({ today: '2026-11-10', viewDate: '2026-11-10', historyDates: ['2026-11-09'] });
  assert.ok(float.isDestroyed());
  assert.deepEqual(h.get(h.windows[0]).detached, []);
  assert.deepEqual(h.get(h.windows[0]).historyDates, ['2026-11-09']);
});

test('模板册仅本地排版，空板原位可撤销，非空板另放，过期及越权请求不建板', async t => {
  const h = setup(t);
  h.controller.show();
  const event = h.event(h.windows[0]);
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '草图纸', shapes: [], edges: [], strokes: [] });
  const { id } = await h.add({ color: SKETCH_COLOR, body });
  const input = { id, original: body, today: h.store.state.today, date: h.store.state.viewDate, spec: { kind: 'week' } };
  const run = (patch = {}, sender = event) => h.handlers.get('town:doodle-template')(sender, { ...input, ...patch });
  assert.equal(h.handlers.has('town:sketch-assist'), false);
  assert.equal(h.handlers.has('town:sketch-place'), false);
  const result = await run();
  assert.equal(result.inPlace, true);
  assert.ok(JSON.parse(result.body).shapes.some(s => s.tplRole === 'add'));
  assert.ok((await run({ owner: '别人' })).error);
  assert.ok((await run({ today: '2000-01-01' })).error);
  assert.ok((await run({}, { sender: {} })).error);
  h.store.items[0].body = result.body;
  assert.ok((await run()).error);
  assert.equal(h.store.items.length, 1);
  const placed = await run({ original: result.body, spec: { kind: 'grid', labels: ['早晨', '傍晚'] } });
  assert.equal(placed.id, h.store.items[1].id);
  assert.equal(h.store.items[0].body, result.body);
  assert.equal(h.store.items[1].color, SKETCH_COLOR);
  assert.ok(h.store.items[1].body.includes('傍晚'));
});

test('小熊卡片原位改字与新板使用同一排版，拒绝非法分区和过期请求', async t => {
  const h = setup(t);
  h.controller.show();
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] });
  const source = await h.add({ color: SKETCH_COLOR, body });
  const create = (spec, original = body) => h.handlers.get('town:doodle-template')(h.event(h.windows[0]), {
    id: source.id, today: h.store.state.today, date: h.store.state.viewDate, original, spec,
  });
  const spec = { kind: 'card', template: 'week', n: 3, edits: { job0a: '去看牙' } };
  for (const invalid of [{ ...spec, n: 9 }, { ...spec, template: 'grid' }, { ...spec, edits: { bad: 'x' } }]) {
    assert.ok((await create(invalid)).error);
  }
  const applied = await create(spec);
  assert.deepEqual([applied.inPlace, applied.width, applied.height], [true, 672, 716]);
  const first = JSON.parse(applied.body);
  assert.equal(first.shapes.find(s => s.id === 'job0a').text, '去看牙');
  assert.equal(first.shapes.filter(s => s.kind === 'dashed').length, 3);
  assert.ok(!first.shapes.some(s => s.tplRole));
  h.store.items[0].body = applied.body;
  assert.ok((await create(spec)).error);
  const placed = await create(spec, applied.body);
  const second = JSON.parse(h.store.items.find(item => item.id === placed.id).body);
  for (const [i, shape] of first.shapes.entries()) {
    if (shape.kind !== 'sticker') continue;
    assert.notEqual(second.shapes[i].id, shape.id);
    second.shapes[i].id = shape.id;
  }
  assert.deepEqual(second, first);
});

test('town:doodle-template 透传合法语言、缺省回退简中、拒绝非法语言且不写入', async t => {
  const h = setup(t);
  const DoodleCards = require('./doodle-cards.js');
  h.controller.show();
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] });
  const source = await h.add({ color: SKETCH_COLOR, body });
  const send = (spec, original = body) => h.handlers.get('town:doodle-template')(h.event(h.windows[0]), {
    id: source.id, today: h.store.state.today, date: h.store.state.viewDate, original, spec,
  });
  const strip = raw => {
    const s = JSON.parse(raw);
    return { ...s, shapes: s.shapes.map(p => (p.kind === 'sticker' ? { ...p, id: 'stk' } : p)) };
  };
  for (const bad of ['fr', '', null, 123]) {
    const res = await send({ kind: 'card', template: 'week', n: 3, edits: {}, locale: bad });
    assert.ok(res.error);
  }
  assert.equal(h.store.items.length, 1);

  const zh = await send({ kind: 'card', template: 'week', n: 3, edits: {} });
  assert.equal(zh.inPlace, true);
  assert.deepEqual(strip(zh.body), strip(DoodleCards.makeCard({ kind: 'week', n: 3, day: h.store.state.today }).body));

  const en = await send({ kind: 'card', template: 'week', n: 3, edits: { job0a: 'Dentist' }, locale: 'en' });
  assert.equal(en.inPlace, true);
  assert.deepEqual(
    strip(en.body),
    strip(DoodleCards.makeCard({ kind: 'week', n: 3, day: h.store.state.today, edits: { job0a: 'Dentist' }, locale: 'en' }).body),
  );
  h.store.items[0].body = en.body;
  const placed = await send({ kind: 'card', template: 'ledger', n: 2, edits: {}, locale: 'en' }, en.body);
  assert.equal(placed.ok, true);
  assert.equal(placed.inPlace, undefined);
  assert.deepEqual(
    strip(h.store.items.find(item => item.id === placed.id).body),
    strip(DoodleCards.makeCard({ kind: 'ledger', n: 2, day: h.store.state.today, locale: 'en' }).body),
  );
});

test('整张纸剪切只挪一次，复制可续贴，撤销不会带走编辑过的副本', async t => {
  const h = setup(t);
  Object.assign(h.store.state, { accountName: '小雨', templateScope: '本机小雨' });
  h.controller.show();
  const event = h.event(h.windows[0]);
  const original = await h.add({ body: '散步', x: 90, y: 8600 });
  const data = { token: '10000000-fafa-4fee-8888-111111111111', owner: '小雨', workDate: h.store.state.today };
  const copy = (cut, sender = event) => h.ipc.emit('town:paper-copy', sender, { ...data, id: original.id, cut });
  const paste = (props, sender = event) => h.handlers.get('town:paper-paste')(sender, { ...data, x: 40, y: 60, ...props });
  const undo = id => h.handlers.get('town:paper-undo')(event, { ...data, id });
  const subframe = { ...event, senderFrame: {} };
  copy(true, subframe);
  assert.equal((await paste()).ok, false);
  copy(true);
  for (const props of [{ token: '旧' }, { owner: '别人' }, { workDate: '2026-11-08' }, { y: 20001 }, { x: NaN }]) {
    assert.equal((await paste(props)).ok, false);
  }
  assert.equal((await paste({}, subframe)).ok, false);
  assert.equal(h.store.patches.length, 0);
  assert.deepEqual(await paste(), { ok: true, id: original.id, cut: true });
  assert.equal(original.y, 60);
  assert.equal((await paste()).ok, false);
  assert.equal(undo(original.id).ok, true);
  assert.deepEqual([original.x, original.y], [90, 8600]);
  copy(true);
  h.ipc.emit('town:paper-cancel', event, data.token);
  assert.equal((await paste()).ok, false);
  copy(true);
  h.store.publish({ templateScope: '另一台主机' });
  assert.equal((await paste()).ok, false);
  h.store.duplicatePaper = async (id, at, valid) => {
    assert.equal(id, original.id);
    assert.ok(valid());
    return { ok: true, id: (await h.add({ ...at, body: original.body })).id };
  };
  copy(false);
  const a = await paste(), b = await paste({ y: 78 });
  assert.ok(a.ok && b.ok && a.id !== b.id);
  assert.equal(undo(a.id).ok, false);
  assert.ok(undo(b.id).ok);
  h.store.patch(a.id, { body: '散步和喝茶' });
  assert.equal(undo(a.id).ok, false);
  assert.deepEqual(h.store.removed, [b.id]);
  h.store.patch(original.id, { body: '已经变了' });
  assert.equal((await paste()).ok, false);
});

test('涂鸦板组件复制只读原板，跨板和重复粘贴不串账号，箭头副本不再牵住原图', async t => {
  const h = setup(t);
  h.store.state.accountName = '小雨';
  h.store.state.templateScope = '本机小雨';
  h.controller.show();
  const event = h.event(h.windows[0]);
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [
    { id: 'a', kind: 'rect', text: '带上雨伞' }, { id: 'b', kind: 'image', assetId: 'original01' },
  ], edges: [{ id: 'line', fromId: 'a', toId: 'b', label: '再去' }], strokes: [] });
  const source = await h.add({ color: SKETCH_COLOR, body });
  const target = await h.add({ color: SKETCH_COLOR, body });
  const data = { token: '10000000-fafa-4fee-8888-111111111111', owner: '小雨', workDate: h.store.state.today };
  const copy = (partId, props, sender = event) => h.ipc.emit('town:doodle-copy', sender, { ...data, id: source.id, partId, ...props });
  const paste = (props, sender = event) => h.handlers.get('town:doodle-paste')(sender, { ...data, id: target.id, ...props });
  copy('a', {}, { sender: {} });
  assert.equal(await paste(), null);
  copy('a', { text: '不能由窗口指定' });
  assert.equal((await paste()).part.text, '带上雨伞');
  assert.equal(await paste({ id: null }), null);
  assert.equal((await paste()).same, false);
  assert.equal((await paste({ id: source.id })).same, true);
  assert.equal(await paste({ token: '过期' }), null);
  assert.equal(await paste({ owner: '别人' }), null);
  assert.equal(await paste({}, { sender: {} }), null);
  copy('line', { type: 'edge', start: { x: 30, y: 60 }, end: { x: 160, y: 60 } });
  const { part } = await paste();
  assert.equal(part.fromId, null);
  assert.equal(part.toId, null);
  assert.equal(part.label, '再去');
  assert.equal(part.toPos.x, 160);
  h.store.sketchImageUrl = async () => 'data:image/png;base64,example';
  copy('b');
  assert.equal((await paste({ id: null })).url, 'data:image/png;base64,example');
  assert.equal(await paste({ id: null, owner: '别人' }), null);
  assert.equal(await paste({ id: null, workDate: '2000-01-01' }), null);
  assert.equal(await paste({ id: null }, { sender: {} }), null);
  const float = await pullNote(h);
  assert.equal(await paste({ id: null }, h.event(float)), null);
  let complete;
  h.store.sketchImageUrl = () => new Promise(resolve => { complete = resolve; });
  copy('b');
  const delayed = paste();
  const delayedPhoto = paste({ id: null });
  h.store.publish({ templateScope: '另一台主机的小雨' });
  complete('data:image/png;base64,example');
  assert.equal(await delayed, null);
  assert.equal(await delayedPhoto, null);
  assert.equal(await paste(), null);
  assert.equal(source.body, body);
  assert.deepEqual(h.store.patches, []);
});

test('月历翻页先等画板交出草图最后一笔并落盘，编辑未结束时留在原页', async t => {
  const h = setup(t);
  h.controller.show();
  const board = h.windows[0], { today } = h.get(board);
  const sketch = await h.add({ color: SKETCH_COLOR });
  const yesterday = '2026-11-08';
  const turnPage = () => {
    h.ipc.emit('town:view', h.event(board), yesterday);
    assert.equal(h.store.state.viewDate, today);
    const [channel, token, editingId] = board.webContents.sent.at(-1);
    assert.equal(channel, 'town:flush-request');
    assert.equal(editingId, undefined);
    return token;
  };
  const busy = turnPage();
  h.ipc.emit('town:flush-ready', h.event(board), busy, false);
  await tickLater();
  assert.equal(h.store.state.viewDate, today);

  const saved = Promise.withResolvers();
  h.store.flush = () => saved.promise;
  const ready = turnPage();
  const body = JSON.stringify({ kind: 'sketch', v: 1, strokes: [{ points: [[1, 2], [3, 4]] }] });
  h.ipc.emit('town:patch', h.event(board), { id: sketch.id, body });
  h.ipc.emit('town:flush-ready', h.event(board), ready, true);
  await tickLater();
  assert.equal(sketch.body, body);
  assert.equal(h.store.state.viewDate, today);
  saved.resolve({ ok: true });
  await tickLater();
  assert.equal(h.store.state.viewDate, yesterday);
});

test('退出前画板和草图浮窗都要完整保存，只有单贴编辑检查才带编号', async t => {
  const h = setup(t);
  h.controller.show();
  const board = h.windows[0];
  h.get(board);
  const sketch = await h.add({ color: SKETCH_COLOR });
  const checking = h.controller.canEditPaper(sketch.id);
  const [, checkToken, checkedId] = board.webContents.sent.at(-1);
  h.ipc.emit('town:flush-ready', h.event(board), checkToken, true);
  assert.equal(await checking, true);
  assert.equal(checkedId, sketch.id);

  h.ipc.emit('town:drag-start', h.event(board), { id: sketch.id, x: 100, y: 14 });
  h.cursor({ x: 1500, y: 200 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const float = h.windows[1];
  h.get(float);
  const saving = h.controller.flush();
  const requests = [board, float].map(win => {
    const [channel, token, editingId] = win.webContents.sent.at(-1);
    h.ipc.emit('town:flush-ready', h.event(win), token, win !== float);
    return [channel, editingId];
  });
  assert.equal((await saving).ok, false, '浮窗还没存好时不能退出');
  assert.deepEqual(requests, [['town:flush-request', undefined], ['town:flush-request', undefined]]);
  const upgrade = h.controller.flushForUpgrade();
  for (const win of [board, float]) {
    const [channel, token, id, forUpgrade] = win.webContents.sent.at(-1);
    assert.deepEqual([channel, id, forUpgrade], ['town:flush-request', undefined, true]);
    h.ipc.emit('town:flush-ready', h.event(win), token, win !== float);
  }
  assert.equal((await upgrade).ok, false);
});

test('小镇看历史时仍可撕今天的浮窗，保存途中关闭不等已销毁的窗口回执', async t => {
  const h = setup(t);
  h.controller.show();
  const win = await pullNote(h);
  h.store.view('2026-11-08');
  const { items, editable } = h.get(win);
  assert.equal(editable, true);
  assert.equal(h.store.snapshot().editable, false);
  const saving = h.controller.flush();
  assert.equal(win.webContents.sent.at(-1)[0], 'town:flush-request');
  h.ipc.emit('town:remove', h.event(win), items[0].id);
  assert.deepEqual(h.store.removed, [items[0].id]);
  assert.equal(win.isDestroyed(), true);
  assert.equal((await saving).ok, true);
  assert.equal(h.store.snapshot().viewDate, '2026-11-08');
});

test('桌面贴能改正文、换色、回收和撕掉自己；不能挪位置、删别贴或从框内删占位；饮品浮窗不可撕', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const board = h.windows[0];
  const noteId = h.get(board).detached[0]; assert.ok(noteId);
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, body: '桌面输入', color: COLORS[4], x: 900 });
  assert.deepEqual(h.store.patches.at(-1), { id: noteId, next: { body: '桌面输入', color: COLORS[4] }, fromFloat: true });
  // 不认识的颜色不改，也不会被清洗成默认黄。
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, color: '#bad' });
  // 浮窗不能删别的贴；小镇画板也不能直接删已拖出的占位贴。
  h.ipc.emit('town:remove', h.event(floating), 'other-note-id');
  h.ipc.emit('town:remove', h.event(board), noteId);
  h.ipc.emit('town:patch', h.event(board), { id: noteId, body: '不能覆盖' });
  assert.deepEqual(h.store.removed, []);
  assert.equal(h.store.patches.length, 1);
  // 正常收回
  h.ipc.emit('town:recycle', h.event(floating), noteId);
  await tickLater();
  assert.equal(floating.isDestroyed(), true); assert.equal(h.get(board).detached.length, 0);
  assert.ok(h.store.items.some(row => row.body === '桌面输入'));

  // 普通便利贴浮窗可撕掉自己
  const tearNote = await h.add({ x: 80, y: 80, color: COLORS[0] });
  h.ipc.emit('town:drag-start', h.event(board), { id: tearNote.id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 260 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const noteFloat = h.windows.at(-1);
  h.ipc.emit('town:remove', h.event(noteFloat), tearNote.id);
  assert.deepEqual(h.store.removed, [tearNote.id]);
  assert.equal(noteFloat.isDestroyed(), true);
  assert.deepEqual(h.get(board).detached, []);

  // 涂鸦板浮窗可撕掉自己
  const tearSketch = await h.add({ x: 120, y: 120, color: SKETCH_COLOR });
  h.ipc.emit('town:drag-start', h.event(board), { id: tearSketch.id, x: 40, y: 14 });
  h.cursor({ x: 1520, y: 320 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const sketchFloat = h.windows.at(-1);
  h.ipc.emit('town:remove', h.event(sketchFloat), tearSketch.id);
  assert.deepEqual(h.store.removed, [tearNote.id, tearSketch.id]);
  assert.equal(sketchFloat.isDestroyed(), true);

  // 饮品一排浮窗仍不可撕
  const drink = await h.add({ x: 60, y: 220, color: WATER_COLOR, width: 380, height: 180 });
  h.ipc.emit('town:drag-start', h.event(board), { id: drink.id, x: 20, y: 14 });
  h.cursor({ x: 1540, y: 380 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const drinkFloat = h.windows.at(-1);
  h.ipc.emit('town:remove', h.event(drinkFloat), drink.id);
  assert.deepEqual(h.store.removed, [tearNote.id, tearSketch.id]);
  assert.equal(drinkFloat.isDestroyed(), false);
});

test('一键复制只认自己的窗口；喝水一排的颜色改得上，不认识的颜色不改', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const board = h.windows[0];
  const noteId = h.get(board).detached[0];
  const copy = h.handlers.get('town:copy-text');
  assert.equal(copy(h.event(board), '☐ 第一件\n　　○ 要点'), true);
  assert.equal(copy(h.event(floating), '桌面贴里复制'), true);
  assert.equal(copy({ sender: {}, senderFrame: {} }, '陌生窗口'), false);
  assert.equal(copy(h.event(board), 42), false);
  assert.equal(copy(h.event(board), 'a'.repeat(200001)), false);
  assert.deepEqual(h.copied, ['☐ 第一件\n　　○ 要点', '桌面贴里复制']);
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, color: WATER_COLOR });
  assert.deepEqual(h.store.patches.at(-1), { id: noteId, next: { color: WATER_COLOR }, fromFloat: true });
});

test('桌面贴上不挂「移出窗口可放到桌面」的拖动提示，只在小镇里挂', () => {
  const page = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const sets = [...page.matchAll(/^.*grip\.title = actionWord\('move'\).*$/gm)].map(m => m[0]);
  assert.equal(sets.length, 1);
  assert.match(sets[0], /if \(!floatId\) grip\.title =/);
});

test('拖出来的贴落在松手的地方，可以叠在别的贴上；从小熊拉出来的才排到这一列最下面', async t => {
  const h = setup(t); h.controller.show();
  const first = await h.add({ x: 60, y: 80 });
  const dropped = await h.add({ x: 90, y: 100, color: COLORS[1] });
  const water = await h.add({ x: 70, y: 90, color: WATER_COLOR, width: 380, height: 180 });
  assert.deepEqual([first.y, dropped.x, dropped.y, water.y], [80, 90, 100, 90]);
  await pullNote(h);
  const pulled = h.store.items.at(-1);
  assert.ok(pulled.y > 300, `从小熊拉出来的贴应排到下面，实际 y=${pulled.y}`);
});

test('小镇画板两边留白：桌面贴松手在留白里算落在画板最边上，留白外面不算', async t => {
  const h = setup(t); h.controller.show(); const board = h.windows[0];
  board.emit('ready-to-show');
  assert.deepEqual([board.options.width, board.options.height], [1200, 880]);
  // 窗口在屏幕 (200, 100)，画板宽度扣除两边各 64 的留白。
  const boardWidth = board.options.width - 2 * 64;
  h.ipc.emit('town:viewport', h.event(board), { x: 64, y: 112, width: boardWidth, height: 648, side: 64, scrollLeft: 0, scrollTop: 0 });
  const note = await h.add({ x: 60, y: 80 });
  const dropAt = async cursor => {
    h.ipc.emit('town:drag-start', h.event(board), { id: note.id, x: 20, y: 14 });
    h.cursor({ x: 1500, y: 500 });
    await new Promise(resolve => setTimeout(resolve, 40));
    h.controller.finishDrag();
    const float = h.windows.at(-1);
    float.emit('ready-to-show'); h.fx.settle(); await tickLater();
    h.ipc.emit('town:drag-start', h.event(float), { id: note.id, x: 20, y: 14 });
    h.cursor(cursor);
    h.ipc.emit('town:drag-end', h.event(float), true);
    await tickLater(); h.fx.settle(); await tickLater();
    return h.store.items.find(item => item.id === note.id);
  };
  const left = await dropAt({ x: 200 + 64 - 30, y: 100 + 112 + 200 });
  assert.deepEqual([left.x, left.y], [0, 186], '左边留白里松手：落在画板最左');
  const right = await dropAt({ x: 200 + 64 + boardWidth + 30, y: 100 + 112 + 200 });
  assert.deepEqual([right.x + right.width, right.y], [boardWidth, 186], '右边留白里松手：落在画板最右，右沿不出画板');
});

test('桌面上的饮品一排按内容开窗口：可以比原来的纸宽，豆子多冒出一层时窗口往上挪', async t => {
  const h = setup(t); h.controller.show(); const board = h.windows[0];
  const coffee = await h.add({ x: 50, y: 60, color: '#e6d3bf', width: 240, height: 180 });
  h.ipc.emit('town:drag-start', h.event(board), { id: coffee.id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 500 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const float = h.windows.at(-1);
  assert.equal(h.get(board).detached[0], coffee.id);
  h.ipc.emit('town:fold', h.event(float), { id: coffee.id, folded: true, width: 420, height: 70, lift: 0 });
  const first = { ...float.getBounds() };
  assert.deepEqual([first.width, first.height], [420 + 24, 70 + 24], '咖啡喝多了也不被原来 240 宽的纸裁掉');
  h.ipc.emit('town:fold', h.event(float), { id: coffee.id, folded: true, width: 420, height: 80, lift: 10 });
  assert.deepEqual([float.getBounds().y, float.getBounds().height], [first.y - 10, 80 + 24], '多冒出 10px，窗口往上挪 10px，纸不动');
});

test('IPC 拒绝未知窗口及子框架；落点夹在工作区里', t => {
  const h = setup(t); h.controller.show();
  const event = h.event(h.windows[0]); event.senderFrame = {};
  assert.equal(h.handlers.get('town:add')(event, {}), null);
  assert.deepEqual(fitPosition({ x: -400, y: 900 }, { width: 300, height: 270 }, { x: 0, y: 0, width: 900, height: 700 }), { x: 0, y: 430 });
});

test('跨窗口边界后创建独立浮窗，框内保留原位置；独立图片不变成桌面贴', async t => {
  const h = setup(t); h.controller.show(); const board = h.windows[0];
  const note = await h.add({ x: 50, y: 60 });
  h.ipc.emit('town:drag-start', h.event(board), { id: note.id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 600 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  assert.equal(h.get(board).detached.length, 1);
  assert.equal(note.x, 50); assert.equal(note.y, 60);
  const photo = await h.add({ kind: 'photo' });
  h.ipc.emit('town:drag-start', h.event(board), { id: photo.id });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(h.get(board).detached.length, 1);
});

test('小镇窗口的运行文件进入应用清单，HTML 引用文件齐全', () => {
  const packageFiles = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'))).build.files;
  const expected = [
    'town.cjs', 'town-preload.cjs', 'town.html', 'town.css', 'town.js', 'town-opening.js',
    'town-drinks.js', 'town-stamps.js', 'town-calendar.js', 'town-kit.js', 'town-sheets.js', 'town-float.js', 'town-boot.js',
  ];
  for (const name of expected) { assert.ok(packageFiles.includes(name), name); assert.ok(fs.existsSync(path.join(__dirname, name))); }
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  assert.ok(html.includes('town.css')); assert.ok(html.includes('town.js'));
});

test('拉贴：假纸先跟手，真实浮窗画好并落稳后才在同一位置亮出', async t => {
  const h = setup(t);
  h.controller.show();
  h.controller.beginPetDrag({ from: { x: 480, y: 190, width: 43, height: 43 }, color: COLORS[3] });
  await tickLater();
  assert.equal(h.fx.calls[0][0], 'start');
  assert.equal(h.fx.calls[0][1].color, COLORS[3]);
  const float = h.windows[1];
  assert.ok(float && !float.visible, '拖动期间真实浮窗不显示');
  assert.equal(h.get(h.windows[0]).items.at(-1).color, COLORS[3]);
  h.cursor({ x: 900, y: 400 });
  h.controller.finishDrag();
  assert.deepEqual(h.fx.calls.at(-1), ['release', { x: 880, y: 386, width: 300, height: 270 }]);
  float.emit('ready-to-show');
  assert.ok(!float.visible, '假纸没落稳前不换手');
  h.fx.settle();
  await tickLater();
  assert.ok(float.visible);
  // 窗口比纸大一圈（留给影子），所以窗口左上角在纸的左上角外侧 12px。
  assert.deepEqual({ x: float.bounds.x, y: float.bounds.y }, { x: 868, y: 374 });
  assert.deepEqual(h.fx.calls.at(-1), ['clear']);
  // 换手之后可以再拉一张。
  h.controller.beginPetDrag({ color: COLORS[1] });
  await tickLater();
  assert.equal(h.windows.length, 3);
});

test('历史画板只把当前页的相纸坐标交给存储，类型按画板认', t => {
  const h = setup(t);
  h.controller.show();
  const board = h.event(h.windows[0]);
  const moves = [];
  h.store.moveHistory = (...args) => moves.push(args);
  h.store.items.push({ id: 'yesterday-photo', day: '2026-11-08', kind: 'photo' },
    { id: 'today-photo', day: h.store.state.today, kind: 'photo' },
    { id: 'yesterday-note', day: '2026-11-08', kind: 'note' });
  h.store.view('2026-11-08');
  const patch = { id: 'yesterday-photo', kind: 'note', x: 140, y: 220, labelText: '改字', rot: 15, width: 900, deleted: true };
  h.ipc.emit('town:patch', board, patch);
  h.ipc.emit('town:patch', board, { ...patch, id: 'yesterday-note', kind: 'photo' });
  h.ipc.emit('town:patch', board, { ...patch, id: 'today-photo' });
  h.ipc.emit('town:patch', { ...board, senderFrame: {} }, patch);
  h.store.publish({ accountEditable: false });
  h.ipc.emit('town:patch', board, patch);
  assert.deepEqual(moves, [
    ['yesterday-photo', { x: 140, y: 220 }, 'photo'],
    ['yesterday-note', { x: 140, y: 220 }, 'note'],
  ]);
  assert.deepEqual(h.store.patches, []);
});

test('小镇留在昨天时，从熊身上抽贴仍然新建在今天，历史画板保持原样', async t => {
  const h = setup(t);
  h.controller.show();
  const board = h.windows[0];
  h.store.view('2026-11-08');
  const float = await pullNote(h);
  assert.notEqual(float, board);
  assert.ok(float.visible && h.get(float).editable);
  assert.equal(h.get(float).items[0].day, h.store.state.today);
  assert.equal(h.get(board).viewDate, '2026-11-08');
  assert.equal(h.get(board).editable, false);
  assert.deepEqual(h.get(board).items, []);
});

test('拉贴时未恢复可写账号，收回预览，不创建记录或浮窗', async t => {
  const h = setup(t);
  h.store.publish({ accountEditable: false, editable: false });
  h.controller.beginPetDrag();
  await tickLater();
  assert.deepEqual(h.fx.calls.at(-1), ['cancel']);
  assert.equal(h.store.items.length, 0);
  assert.equal(h.windows.length, 0);
});

test('拉贴：记录没建成则假纸收回，不留浮窗', async t => {
  const h = setup(t, { store: fakeStore({ addResult: null }) });
  h.controller.beginPetDrag({ color: COLORS[0] });
  await tickLater();
  assert.deepEqual(h.fx.calls.at(-1), ['cancel']);
  assert.equal(h.windows.length, 0);
  h.controller.finishDrag();
  assert.deepEqual(h.fx.calls.at(-1), ['cancel']);
});

test('点回收：纸先飞回小熊，假纸画出后才关浮窗，快到时小熊被压一下', async t => {
  const fx = fakeFx();
  let shown, arrived; const flights = [];
  fx.fly = data => { flights.push(data); return { shown: new Promise(r => { shown = r; }), arrived: new Promise(r => { arrived = r; }) }; };
  const reactions = [];
  const pet = { bounds: () => ({ x: 1700, y: 900, width: 135, height: 135 }), react: (...args) => reactions.push(args) };
  const h = setup(t, { fx, pet });
  h.controller.show();
  const note = await h.add({ body: '带回去' });
  h.ipc.emit('town:drag-start', h.event(h.windows[0]), { id: note.id, x: 20, y: 14 });
  h.cursor({ x: 2500, y: 300 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const float = h.windows[1];
  assert.ok(float?.visible);
  h.ipc.emit('town:recycle', h.event(float), note.id);
  await tickLater();
  assert.equal(flights.length, 1);
  assert.equal(flights[0].color, note.color);
  assert.deepEqual(flights[0].to, { x: 1767.5, y: 975.6 });
  assert.ok(!float.isDestroyed(), '假纸画出前真实浮窗还在');
  shown(); await tickLater();
  assert.ok(float.isDestroyed());
  assert.deepEqual(h.get(h.windows[0]).detached, []);
  arrived(); await tickLater();
  assert.deepEqual(reactions.at(-1), ['gulp']);
});

test('桌面贴折起来：窗口收成一窄条、记录不变；展开回到记录里的大小', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const noteId = h.get(h.windows[0]).detached[0];
  const before = { ...floating.bounds };
  h.ipc.emit('town:fold', h.event(floating), { id: noteId, folded: true, width: 220, height: 34 });
  assert.deepEqual({ width: floating.bounds.width, height: floating.bounds.height }, { width: 220 + 24, height: 34 + 24 }, '窗口只比那一条大一圈影子边');
  assert.deepEqual({ x: floating.bounds.x, y: floating.bounds.y }, { x: before.x, y: before.y }, '左上角不动');
  assert.equal(h.store.patches.length, 0, '折起不写进记录');
  // 折着的时候不能拖缩放角。
  h.ipc.emit('town:float-size', h.event(floating), { id: noteId, width: 500, height: 500, done: true });
  assert.equal(floating.bounds.height, 58);
  h.ipc.emit('town:fold', h.event(floating), { id: noteId, folded: false });
  assert.deepEqual({ width: floating.bounds.width, height: floating.bounds.height }, { width: 300 + 24, height: 270 + 24 });
  // 别的窗口不能替它折。
  h.ipc.emit('town:fold', h.event(h.windows[0]), { id: noteId, folded: true, width: 220, height: 34 });
  assert.equal(floating.bounds.height, 294);
});

test('拖动、缩放桌面贴前后都关掉点击穿透，免得之后点不到缩放角和右键菜单', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const noteId = h.get(h.windows[0]).detached[0];
  const ignored = [];
  floating.setIgnoreMouseEvents = value => ignored.push(value);
  h.ipc.emit('town:pass-through', h.event(floating), true);
  assert.deepEqual(ignored, [true]);
  h.ipc.emit('town:drag-start', h.event(floating), { id: noteId, x: 20, y: 14 });
  assert.equal(ignored.at(-1), false, '一开始拖就关掉');
  h.ipc.emit('town:pass-through', h.event(floating), true);
  h.cursor({ x: 700, y: 500 });
  h.ipc.emit('town:drag-end', h.event(floating), true);
  assert.equal(ignored.at(-1), false, '松手后关掉');
  assert.ok(floating.webContents.sent.some(([channel]) => channel === 'town:pass-reset'), '页面的记录也归零');
  h.ipc.emit('town:pass-through', h.event(floating), true);
  h.ipc.emit('town:float-size', h.event(floating), { id: noteId, width: 340, height: 300, done: true });
  assert.equal(ignored.at(-1), false, '缩放松手后关掉');
});

test('鼠标在哪（11-25）：只给桌面贴窗口，按窗口里的坐标回；小镇窗口不给', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const box = floating.getContentBounds();
  h.cursor({ x: box.x + 30, y: box.y + 12 });
  assert.deepEqual(h.handlers.get('town:cursor')(h.event(floating)), { x: 30, y: 12 });
  h.cursor({ x: box.x - 50, y: box.y + 400 });
  assert.deepEqual(h.handlers.get('town:cursor')(h.event(floating)), { x: -50, y: 400 }, '移出窗口也照样回，页面自己判断');
  assert.equal(h.handlers.get('town:cursor')(h.event(h.windows[0])), null, '小镇窗口不给');
});

test('桌面贴拖缩放角：窗口跟着变，松手才写回大小；超出范围被夹住', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const noteId = h.get(h.windows[0]).detached[0];
  h.ipc.emit('town:float-size', h.event(floating), { id: noteId, width: 420, height: 360, done: false });
  assert.deepEqual({ width: floating.bounds.width, height: floating.bounds.height }, { width: 444, height: 384 });
  assert.equal(h.store.patches.length, 0);
  h.ipc.emit('town:float-size', h.event(floating), { id: noteId, width: 5000, height: 10, done: true });
  assert.deepEqual(h.store.patches.at(-1), { id: noteId, next: { width: 760, height: 180 }, fromFloat: true });
  assert.deepEqual({ width: floating.bounds.width, height: floating.bounds.height }, { width: 784, height: 204 });
});

test('旧涂鸦板可补星，只认当前日期与登录账号，今天的板仍走正文保存', async t => {
  const h = setup(t);
  h.controller.show();
  const board = h.windows[0];
  const paper = await h.add({ color: SKETCH_COLOR });
  paper.formatVersion = 1;
  const calls = [];
  h.store.stars = (id, body) => calls.push([id, body]);
  const send = () => h.ipc.emit('town:stars', h.event(board), { id: paper.id, body: '{"starNote":"starboard"}' });
  send();
  assert.equal(calls.length, 0);
  h.store.publish({ today: '2026-11-10', editable: false });
  send();
  assert.deepEqual(calls, [[paper.id, '{"starNote":"starboard"}']]);
  h.store.publish({ accountEditable: false });
  send();
  h.store.publish({ accountEditable: true, viewDate: '2026-11-08' });
  send();
  assert.equal(calls.length, 1);
});

test('补星的通道：只认小镇窗口、小镇在看的那天的贴、登录着的账号；桌面贴不走这条', async t => {
  const h = setup(t); h.controller.show();
  const board = h.windows[0];
  const note = await h.add({ x: 60, y: 80 });
  const calls = [];
  h.store.stars = (id, body) => { calls.push([id, body]); return { ok: true }; };
  h.store.state.accountEditable = true;
  h.ipc.emit('town:stars', h.event(board), { id: note.id, body: '{}' });
  assert.deepEqual(calls, [[note.id, '{}']]);
  h.ipc.emit('town:stars', h.event(board), { id: 'note-not-here', body: '{}' });
  h.ipc.emit('town:stars', h.event(board), { id: note.id, body: 42 });
  const floating = await pullNote(h);
  h.ipc.emit('town:stars', h.event(floating), { id: h.get(board).detached[0], body: '{}' });
  h.store.state.accountEditable = false;
  h.ipc.emit('town:stars', h.event(board), { id: note.id, body: '{}' });
  assert.equal(calls.length, 1);
});

test('小镇、知识库在前面时桌面贴让一让（11-26）：拿着焦点时桌面贴不置顶，焦点离开就回到置顶', async t => {
  const h = setup(t); h.controller.show();
  const board = h.windows[0];
  board.visible = true;
  const floating = await pullNote(h);
  board.focused = true; board.emit('focus');
  assert.equal(floating.onTop, false, '小镇拿着焦点：桌面贴让到下面');
  assert.equal(h.controller.isFront(), true, '更新器也问得到：小镇在最前面');
  board.focused = false; board.emit('blur');
  await tickLater();
  assert.equal(floating.onTop, true, '焦点离开：桌面贴回到置顶');
  h.store.state.accountEditable = true;
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const kbWin = h.windows.at(-1);
  kbWin.visible = true; kbWin.focused = true; kbWin.emit('focus');
  assert.equal(floating.onTop, false, '知识库拿着焦点也一样');
  // 从知识库点回小镇：中间失焦那一下不让贴闪回来。
  kbWin.focused = false; kbWin.emit('blur'); board.focused = true; board.emit('focus');
  await tickLater();
  assert.equal(floating.onTop, false);
  board.focused = false; board.emit('blur'); board.visible = false; board.emit('hide');
  await tickLater();
  assert.equal(floating.onTop, true, '小镇收起：桌面贴回到置顶');
  assert.equal(h.controller.isFront(), false);
});

test('使用手册只从面板打开，收起面板仍可翻看，单独关闭重开，退出时销毁', async t => {
  const h = setup(t);
  h.controller.show();
  const board = h.windows[0];
  const open = () => h.ipc.emit('town:open-handbook', h.event(board));
  board.emit('ready-to-show');
  h.ipc.emit('town:open-handbook', { ...h.event(board), senderFrame: {} });
  assert.equal(h.windows.length, 1);
  open();
  const guide = h.windows.at(-1);
  assert.match(guide.loaded.file, /handbook[\\/]index\.html$/);
  assert.match(guide.options.webPreferences.preload, /handbook[\\/]preload\.cjs$/);
  assert.equal(guide.options.webPreferences.sandbox, true);
  assert.equal(guide.options.webPreferences.nodeIntegration, false);
  assert.equal(guide.options.parent, undefined);
  guide.emit('ready-to-show');
  guide.hide();
  open();
  assert.equal(h.windows.length, 2);
  assert.ok(guide.isVisible());
  h.ipc.emit('handbook:close', h.event(board));
  h.ipc.emit('handbook:close', { ...h.event(guide), senderFrame: {} });
  await h.controller.show(false);
  assert.equal(board.isVisible(), false);
  assert.ok(guide.isVisible() && !guide.isDestroyed());
  h.ipc.emit('handbook:close', h.event(guide));
  assert.ok(guide.isDestroyed() && !board.isDestroyed());
  h.controller.show();
  open();
  const reopened = h.windows.at(-1);
  assert.notEqual(reopened, guide);
  h.controller.shutdown();
  assert.ok(reopened.isDestroyed());
});

test('知识库窗口：只从小镇抽屉打开、只开一扇；只能问知识库那一组；原文翻回小镇；小熊头收回；退出登录跟着收', async t => {
  const h = setup(t); h.controller.show();
  const board = h.windows[0];
  h.store.state.accountEditable = true;
  const calls = [];
  h.store.kb = (method, path) => { calls.push([method, path]); return { status: 200, data: { ok: true } }; };
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const kbWin = h.windows.at(-1);
  assert.ok(kbWin.loaded.file.endsWith('kb.html'));
  assert.match(kbWin.options.webPreferences.preload, /kb-preload\.cjs$/);
  assert.equal(kbWin.options.alwaysOnTop, undefined, '普通窗口，不置顶');
  h.ipc.emit('town:open-kb', h.event(board), { x: 300, y: 300 });
  assert.equal(h.windows.filter(w => w.loaded?.file?.endsWith('kb.html')).length, 1, '只开一扇');
  const feel = h.handlers.get('town:feel');
  assert.deepEqual(feel(h.event(kbWin)), feel(h.event(board)), '知识库主框架沿用小镇的动效参数');
  assert.ok(feel(h.event(kbWin)).tear);
  assert.equal(feel({ ...h.event(kbWin), senderFrame: {} }), null, '子框架不可借用知识库窗口');
  const ask = (win, req) => h.handlers.get('kb:call')(h.event(win), req);
  assert.deepEqual(await ask(kbWin, { method: 'GET', path: '/api/notes/kb/overview' }), { status: 200, data: { ok: true } });
  assert.deepEqual(await ask(board, { method: 'GET', path: '/api/notes/kb/overview' }), { status: 400, data: {} }, '小镇窗口不能借这条');
  for (const action of ['plan', 'remove', 'remove?id=abc', 'apply']) {
    assert.equal((await ask(kbWin, { method: 'POST', path: '/api/notes/kb/' + action })).status, 400);
  }
  assert.deepEqual(calls, [['GET', '/api/notes/kb/overview']]);
  h.ipc.emit('kb:original', h.event(kbWin), { date: '2026-11-22', noteId: 'note-1234' });
  h.ipc.emit('kb:original', h.event(kbWin), { date: '坏日期' });
  assert.deepEqual(board.webContents.sent.filter(([channel]) => channel === 'town:kb-original').map(([, x]) => x), [{ date: '2026-11-22', noteId: 'note-1234' }]);
  h.ipc.emit('kb:close', h.event(board));
  assert.equal(kbWin.isDestroyed(), false, '别的窗口收不了它');
  h.ipc.emit('kb:close', h.event(kbWin));
  assert.equal(kbWin.isDestroyed(), true);
  assert.equal(feel(h.event(kbWin)), null, '已关的知识库窗口不能再读取动效参数');
  // 再开一扇，退出登录时跟着收起。
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const again = h.windows.at(-1);
  h.store.publish({ accountEditable: false });
  assert.equal(again.isDestroyed(), true);
  // 没登录不打开。
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  assert.equal(h.windows.at(-1), again);
});

test('知识库顶栏只听本窗主框架，保留抓点跨屏移动，双击还原', t => {
  const h = setup(t);
  h.controller.show();
  h.controller.openKb();
  const win = h.windows.at(-1);
  let maximized = false;
  win.maximize = () => { maximized = true; };
  win.unmaximize = () => { maximized = false; };
  win.isMaximized = () => maximized;
  const own = h.event(win);
  for (const other of [h.event(h.windows[0]), { ...own, senderFrame: {} }]) {
    h.ipc.emit('kb:drag', other, .5, 40);
    h.ipc.emit('kb:toggle-maximize', other);
    assert.equal(maximized, false);
  }
  h.ipc.emit('kb:drag', own, NaN, 40);
  h.ipc.emit('kb:drag', own, .5, 200);
  assert.equal(win.bounds.x, 200);
  h.ipc.emit('kb:toggle-maximize', own);
  assert.equal(maximized, true);
  h.ipc.emit('kb:toggle-maximize', own);
  assert.equal(maximized, false);
  for (const x of [-920, -10, 940]) {
    h.cursor({ x, y: 160 });
    h.ipc.emit('kb:drag', own, .5, 40);
    assert.equal(win.bounds.x, x - win.bounds.width / 2);
    assert.equal(win.bounds.y, 120);
  }
});

test('小熊头收回知识库（12-01）：小镇开着飞回知识库图标、那里弹一下；小镇收着飞回小熊、小熊被压一下；假纸画出后才关', async t => {
  const fx = fakeFx();
  const flights = []; const waits = [];
  fx.fly = data => { let shown, arrived; flights.push(data); waits.push({ shown: () => shown(), arrived: () => arrived() }); return { shown: new Promise(r => { shown = r; }), arrived: new Promise(r => { arrived = r; }) }; };
  const reactions = [];
  const pet = { bounds: () => ({ x: 1700, y: 900, width: 135, height: 135 }), react: (...args) => reactions.push(args) };
  const h = setup(t, { fx, pet });
  h.controller.show();
  const board = h.windows[0];
  board.emit('ready-to-show');
  assert.deepEqual(reactions.splice(0), [['board', 'open']]);
  h.store.state.accountEditable = true;
  h.ipc.emit('town:viewport', h.event(board), { x: 0, y: 112, width: 720, height: 700, scrollLeft: 0, scrollTop: 0, kbHome: { x: 40, y: 96 } });
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const kbWin = h.windows.at(-1); kbWin.visible = true;
  h.ipc.emit('kb:close', h.event(kbWin));
  await tickLater();
  assert.equal(flights.length, 1);
  assert.deepEqual(flights[0].to, { x: board.bounds.x + 40, y: board.bounds.y + 96 }, '飞回小镇里知识库图标的位置');
  assert.equal(flights[0].land, undefined, '钻进去，不是落在画板上');
  assert.equal(flights[0].drawerReturn, true, '知识库等原位截图绘制后再交接');
  assert.equal(kbWin.isDestroyed(), false, '假纸画出前真实窗口还在');
  h.ipc.emit('kb:close', h.event(kbWin));
  await tickLater();
  assert.equal(flights.length, 1, '飞着的时候再点不重复');
  waits[0].shown(); await tickLater();
  assert.equal(kbWin.isDestroyed(), true);
  waits[0].arrived(); await tickLater();
  assert.equal(board.webContents.sent.filter(([channel]) => channel === 'town:kb-home').length, 1, '知识库图标接住，弹一下');
  assert.equal(reactions.length, 0);
  // 小镇收着：飞回小熊。
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const again = h.windows.at(-1); again.visible = true;
  board.visible = false;
  h.ipc.emit('kb:close', h.event(again));
  await tickLater();
  assert.deepEqual(flights[1].to, { x: 1767.5, y: 975.6 });
  waits[1].shown(); waits[1].arrived(); await tickLater();
  assert.equal(again.isDestroyed(), true);
  assert.deepEqual(reactions.at(-1), ['gulp']);
  // 页面报来的位置不对就不要，飞回画板上沿中间。
  h.ipc.emit('town:viewport', h.event(board), { x: 0, y: 112, width: 720, height: 700, scrollLeft: 0, scrollTop: 0, kbHome: { x: '坏', y: 1 } });
  board.visible = true;
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const third = h.windows.at(-1); third.visible = true;
  h.ipc.emit('kb:close', h.event(third));
  await tickLater();
  assert.deepEqual(flights[2].to, { x: board.bounds.x + board.bounds.width / 2, y: board.bounds.y + 80 });
});

test('「找记录」「来源」都去掉了：通道都不在；翻到原件那天的通道留给知识库的「原文」，只认小镇窗口', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  for (const channel of ['town:memory', 'town:memory-open']) assert.equal(h.handlers.has(channel), false);
  for (const channel of ['town:memory-from-float', 'town:source-from-float']) assert.equal(h.ipc.listenerCount(channel), 0);
  const open = h.handlers.get('town:open-original');
  assert.equal(await open(h.event(floating), { date: '2026-11-01' }), null, '桌面贴不能让小镇翻页');
  assert.equal(await open(h.event(h.windows[0]), { date: '11-01' }), null, '日期写错不翻');
});

test('小镇里点占位上的小熊头：桌面贴落回画板原位，落稳前画板上那张先藏着', async t => {
  const fx = fakeFx();
  let shown, arrived; const flights = [];
  fx.fly = data => { flights.push(data); return { shown: new Promise(r => { shown = r; }), arrived: new Promise(r => { arrived = r; }) }; };
  const reactions = [];
  const pet = { bounds: () => ({ x: 1700, y: 900, width: 135, height: 135 }), react: (...args) => reactions.push(args) };
  const h = setup(t, { fx, pet });
  h.controller.show();
  const board = h.windows[0];
  board.emit('ready-to-show');
  h.ipc.emit('town:viewport', h.event(board), { x: 0, y: 112, width: 720, height: 700, scrollLeft: 0, scrollTop: 0 });
  const note = await h.add({ x: 60, y: 80 });
  h.ipc.emit('town:drag-start', h.event(board), { id: note.id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 300 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const float = h.windows[1];
  // 别的窗口不能替小镇拉回。
  h.ipc.emit('town:recall', h.event(float), note.id);
  await tickLater();
  assert.equal(flights.length, 0);
  h.ipc.emit('town:recall', h.event(board), note.id);
  await tickLater();
  assert.equal(flights.length, 1);
  assert.equal(flights[0].land, true);
  // 画板内容区左上角 (200, 100+112)，贴的中心在 (60+150, 80+135)。
  assert.deepEqual(flights[0].to, { x: 200 + 60 + 150, y: 100 + 112 + 80 + 135 });
  const landing = () => board.webContents.sent.filter(([channel]) => channel === 'town:landing').map(([, id, on]) => [id, on]);
  assert.deepEqual(landing(), [[note.id, true]]);
  shown(); await tickLater();
  assert.ok(float.isDestroyed());
  arrived(); await tickLater();
  assert.deepEqual(landing(), [[note.id, true], [note.id, false]]);
  assert.equal(reactions.filter(([kind]) => kind === 'gulp').length, 0, '落回画板不是钻进小熊');
});

test('独立相纸只收小镇画板上传，不允许放进普通便利贴，也不恢复旧贴内图通道', async t => {
  const h = setup(t); h.controller.show();
  const board = h.windows[0];
  const uploads = [];
  h.store.uploadImage = data => { uploads.push(data); return { ok: true }; };
  const upload = (win, data) => h.handlers.get('town:upload-image')(h.event(win), data);
  assert.deepEqual(await upload(board, { assetId: 'asset-0000aaaa', noteId: null }), { ok: true });
  assert.equal(uploads[0].noteId, null);
  assert.equal(uploads[0].workDate, h.store.state.today);
  h.store.state.accountName = '小雨';
  const paste = { assetId: 'asset-0000dddd', owner: '小雨', noteId: null, workDate: h.store.state.today };
  assert.equal((await upload(board, { ...paste, owner: '别的账号' })).ok, false);
  assert.equal((await upload(board, { ...paste, workDate: '2000-01-01' })).ok, false);
  assert.equal((await upload(board, paste)).ok, true);
  assert.equal((await upload(board, { assetId: 'asset-0000bbbb', noteId: 'note-0000photo' })).ok, false);
  const float = await pullNote(h);
  assert.equal((await upload(float, { assetId: 'asset-0000cccc', noteId: null })).ok, false);
  assert.equal(uploads.length, 2);
  assert.equal(h.handlers.has('town:release-photo'), false);
  assert.equal(h.handlers.has('town:adopt-photo'), false);
});

test('导出长图只允许当前纸面与主框架，取消另存或切换账号不写文件', async t => {
  let dialogs = 0;
  const h = setup(t, { extra: {
    dialog: { showSaveDialog: async (win, options) => {
      dialogs++;
      assert.equal(win, board);
      assert.equal(options.title, 'Export long image');
      assert.match(options.defaultPath, /-分镜\.png$/);
      if (dialogs === 1) return { canceled: true };
      h.store.state.accountName = '乙';
      return { filePath: 'unused.png' };
    } },
    writeFile: () => assert.fail('不应写入'),
  } });
  h.store.state.accountName = '甲';
  h.controller.show();
  const [board] = h.windows;
  board.emit('ready-to-show');
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '分镜', shapes: [], edges: [], strokes: [] });
  const sheet = await h.add({ color: SKETCH_COLOR, body });
  const save = (event, value = body) => h.handlers.get('town:export-sketch')(event, sheet.id, value, 'en');
  assert.equal((await save({ ...h.event(board), senderFrame: {} })).ok, false);
  assert.equal((await save(h.event(board), '旧稿')).ok, false);
  assert.equal(dialogs, 0);
  assert.equal((await save(h.event(board))).canceled, true);
  assert.equal((await save(h.event(board))).ok, false);
  assert.equal(dialogs, 2);
  assert.equal(h.windows.length, 1);
});

test('导出到电脑逐段报告进度，写完才回执文件名，重复导出与写入失败不误报', async t => {
  const { encodePng } = require('./sketch-export.cjs');
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  let diskFull = false;
  const h = setup(t, { extra: {
    dialog: { showSaveDialog: async () => ({ filePath: 'test/画稿.png' }) },
    drawSketch: async ({ onRows, scale }) => {
      assert.equal(scale, 2);
      const png = await encodePng(1, 2050, async (_, rows) => ({ bitmap: Buffer.alloc(4 * rows), stride: 4 }), onRows);
      return { png };
    },
    writeFile: async (dest, data) => {
      assert.equal(dest, 'test/画稿.png');
      assert.equal(data.toString('ascii', 1, 4), 'PNG');
      if (diskFull) throw Error('空间不足');
      entered.resolve();
      await gate.promise;
    },
  } });
  h.controller.show();
  const [board] = h.windows;
  const body = JSON.stringify({ kind: 'sketch', v: 1, shapes: [], edges: [], strokes: [], canvasHeight: 1025 });
  const sheet = await h.add({ color: SKETCH_COLOR, body });
  assert.equal(h.handlers.has('town:save-sketch-photo'), false);
  const save = () => h.handlers.get('town:export-sketch')(h.event(board), sheet.id, body, 'zh-CN');
  let completed = false;
  const pending = save().then(result => { completed = true; return result; });
  await entered.promise;
  assert.equal(completed, false);
  assert.equal((await save()).busy, true);
  assert.deepEqual(board.webContents.sent.filter(([ch]) => ch === 'town:sketch-progress')
    .map(([, p]) => [p.phase, p.done, p.total]), [
    ['render', 0, 2050], ['render', 1024, 2050], ['render', 2048, 2050], ['render', 2050, 2050], ['write', 0, 0],
  ]);
  gate.resolve();
  assert.deepEqual(await pending, { ok: true, name: '画稿.png' });
  diskFull = true;
  assert.equal((await save()).ok, false);
});

async function sketchPhotos(t) {
  const h = setup(t);
  const owner = '小山', workDate = h.store.state.today;
  h.store.state.accountName = owner;
  h.controller.show();
  const [board] = h.windows;
  board.emit('ready-to-show');
  const shape = { kind: 'image', id: '图', assetId: 'asset-paper-01', w: 180, h: 94, x: 24, y: 20 };
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '图解', shapes: [shape], edges: [], strokes: [] });
  const sheet = await h.add({ color: SKETCH_COLOR, body });
  const photo = { id: 'asset-board-01', day: workDate, kind: 'photo', x: 11, y: 22 };
  h.store.items.push(photo);
  const source = { id: sheet.id, assetId: shape.assetId, owner, workDate };
  const mime = 'image/gif', data = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const url = 'data:' + mime + ';base64,' + data;
  const input = { noteId: sheet.id, owner, workDate, name: '小山.gif', mime, data };
  const uploads = [], reads = [];
  h.store.uploadImage = async image => { uploads.push(image); return { ok: true, assetId: image.assetId }; };
  h.store.sketchImageUrl = async (id, assetId) => { reads.push([id, assetId]); return url; };
  h.store.assetUrl = async id => { reads.push([id]); return url; };
  const invoke = (win, name, ...args) => h.handlers.get('town:' + name)(h.event(win), ...args);
  const detach = async () => {
    h.ipc.emit('town:drag-start', h.event(board), { id: sheet.id, x: 48, y: 14 });
    h.cursor({ x: 1510, y: 320 });
    await new Promise(resolve => setTimeout(resolve, 40));
    h.controller.finishDrag();
    const win = h.windows[1];
    win.emit('ready-to-show');
    return win;
  };
  return { ...h, board, sheet, photo, source, input, url, uploads, reads, invoke, detach };
}

test('模板册只临时借用所属桌面涂鸦板，关窗与重载还原，期间原板不接收移动或跨窗图片', async t => {
  const h = await sketchPhotos(t);
  const win = await h.detach(), id = h.sheet.id;
  const from = h.event(win);
  const view = (open, sender = from, paper = id) => h.ipc.emit('town:template-view', sender, paper, open);
  win.setBounds({ x: 1400, y: 680, width: 484, height: 304 });
  const before = { ...win.bounds }, original = h.controller.floatBounds(id);
  const writes = h.store.patches.length;
  view(true, h.event(h.board));
  view(true, { ...from, senderFrame: {} });
  view(true, from, 'other');
  view({ width: 2000 });
  assert.deepEqual(win.bounds, before);
  view(true);
  assert.deepEqual(win.bounds, { x: 968, y: 362, width: 952, height: 678 });
  view(true);
  assert.deepEqual(h.controller.floatBounds(id), original);
  h.ipc.emit('town:float-size', from, { id, width: 700, height: 420, done: true });
  h.ipc.emit('town:fold', from, { id, folded: true });
  await assert.rejects(h.controller.floatPaper(id, 'left', () => {}));
  h.cursor({ x: 1500, y: 700 });
  assert.equal((await h.invoke(h.board, 'offer-photo', { assetId: h.photo.id, owner: h.input.owner, workDate: h.input.workDate })).ok, false);
  assert.equal(win.bounds.width, 952);
  view(false);
  view(false);
  assert.deepEqual(win.bounds, before);
  view(true);
  win.webContents.emit('did-start-loading');
  assert.deepEqual(win.bounds, before);
  assert.equal(h.store.patches.length, writes);
});

test('贴纸只能由当前账号的窗口上传与读取，换号后不返回旧账号的图片', async t => {
  const { board, input, url, handlers, event, store, invoke } = await sketchPhotos(t);
  const writes = [];
  const art = 'u-934bd9ea-7cfc-4d57-b15f-d160e98282d5';
  store.sticker = async data => { writes.push(data); return data.action === 'read' ? { ok: true, url } : { ok: true, art }; };
  const upload = { ...input, action: 'upload' };
  const call = patch => invoke(board, 'sticker', { ...upload, ...patch });
  for (const bad of [{ owner: '别人' }, { mime: 'image/svg+xml' }, { workDate: '2025-01-01' },
    { action: 'read', art: '../文件' }, { action: 'place', sticker: { kind: 'sticker', version: 0 } }]) {
    assert.equal((await call(bad)).ok, false);
  }
  assert.equal((await handlers.get('town:sticker')({ ...event(board), senderFrame: {} }, upload)).ok, false);
  assert.equal(writes.length, 0);
  assert.deepEqual(await call({}), { ok: true, art });
  assert.equal(writes[0].noteId, undefined);
  assert.deepEqual(await call({ action: 'read', art }), { ok: true, url });
  const pending = call({ action: 'read', art });
  store.publish({ accountName: '另一个账号' });
  assert.equal((await pending).ok, false);
});

test('贴纸在同窗涂鸦板拖回画板保留抓点，仍检查画板边界', async t => {
  const h = await sketchPhotos(t);
  const { board, sheet, input: { owner, workDate } } = h;
  const sticker = { kind: 'sticker', id: 'sticker-grip', art: 'np-daily-45', x: 375, y: 300,
    w: 184, h: 53, seed: 1, weight: 6, rim: '#ffffff' };
  const original = JSON.parse(sheet.body);
  original.shapes.push(sticker);
  const body = sheet.body;
  sheet.body = JSON.stringify(original);
  const moves = [];
  h.store.sticker = async move => { moves.push(move); return { ok: true }; };
  h.ipc.emit('town:viewport', h.event(board), { x: 64, y: 112, width: 1072, height: 648, scrollLeft: 0, scrollTop: 115 });
  const send = () => h.invoke(board, 'sticker', { owner, workDate, action: 'move', noteId: sheet.id,
    original: sheet.body, body, toBoard: true, sticker: { ...sticker, version: 0 } });
  h.cursor({ x: 664, y: 412 });
  assert.ok((await send()).ok);
  assert.deepEqual(moves[0].sticker, { ...sticker, version: 0 });
  h.cursor({ x: 10, y: 10 });
  assert.equal((await send()).ok, false);
  assert.equal(moves.length, 1);
});

test('贴纸在大画板与独立草图间移动，核对落点、版本、一次性凭据和原纸', async t => {
  const h = await sketchPhotos(t);
  const { board, sheet, invoke, input: { owner, workDate } } = h;
  const moves = [];
  const shape = { kind: 'sticker', id: 'sticker-01', art: 'bear-sitting', x: 45, y: 54,
    w: 96, h: 96, seed: 1, weight: 6, rim: '#ffffff' };
  const sticker = { ...shape, version: 2 };
  h.store.state.stickers = [sticker];
  h.store.sticker = async move => { moves.push(move); return { ok: true }; };
  const call = (win, action, patch) => invoke(win, 'sticker', { owner, workDate, sticker, action, ...patch });
  assert.equal((await call(board, 'place', { sticker: { ...shape, version: 1 } })).ok, false);
  h.ipc.emit('town:viewport', h.event(board), { x: 64, y: 112, width: 1072, height: 648, scrollLeft: 0, scrollTop: 115 });
  const win = await h.detach();
  assert.equal((await call(win, 'place', { remove: true })).ok, false);
  const next = JSON.parse(sheet.body);
  next.shapes.push(shape);
  const patch = { noteId: sheet.id, original: sheet.body, body: JSON.stringify(next), toBoard: false };
  assert.equal((await call(board, 'move', patch)).ok, false);
  assert.equal((await call(win, 'move', patch)).ok, false);
  h.cursor({ x: win.bounds.x + FLOAT_PAD + 37, y: win.bounds.y + FLOAT_PAD + 86 });
  assert.ok((await call(board, 'offer')).ok);
  const { token } = win.webContents.sent.find(row => row[0] === 'town:sketch-sticker')[1];
  assert.equal((await call(win, 'move', { ...patch, token, original: '旧纸' })).ok, false);
  assert.equal(moves.length, 0);
  assert.ok((await call(win, 'move', { ...patch, token })).ok);
  assert.equal((await call(win, 'move', { ...patch, token })).ok, false);
  assert.equal(moves.length, 1);
  sheet.body = patch.body;
  h.store.state.stickers = [];
  h.cursor({ x: 664, y: 412 });
  const out = { ...patch, body: patch.original, original: sheet.body, toBoard: true, sticker: { ...shape, version: 0 } };
  assert.ok((await call(win, 'move', out)).ok);
  assert.deepEqual(moves[1].sticker, { ...shape, version: 0, x: 352, y: 267 });
  assert.equal(h.uploads.length, 0);
});

test('草图图片只在纸所在的窗口读写，主进程生成编号，历史页只读，切号后丢弃迟到的读图结果', async t => {
  const { board, sheet, photo, source, input, url, uploads, reads, invoke, detach, handlers, event, store, add } = await sketchPhotos(t);
  const upload = (win, patch = {}) => invoke(win, 'upload-image', { ...input, ...patch });
  const read = (win, id = source.assetId) => invoke(win, 'read-image', id, sheet.id);
  const ordinary = await add({});
  for (const patch of [{ noteId: ordinary.id }, { owner: '别人' }, { workDate: '2026-11-08' }, { assetId: photo.id },
    { placement: { frame: 'daisy' } }, { mime: 'image/svg+xml' }, { mime: 'image/png' }, { data: '无效' },
    { data: Buffer.from('GIF89a').toString('base64') + 'A' }, { data: 'A'.repeat(12 * 1024 * 1024) }]) {
    assert.equal((await upload(board, patch)).ok, false);
  }
  assert.equal(uploads.length, 0);
  const result = await upload(board);
  assert.ok(result.ok && result.assetId);
  assert.deepEqual(uploads[0], { assetId: result.assetId, noteId: sheet.id, workDate: input.workDate,
    placement: { frame: '' }, name: input.name, mime: input.mime, data: input.data });
  const child = { ...event(board), senderFrame: {} };
  assert.equal((await handlers.get('town:upload-image')(child, input)).ok, false);
  assert.equal(await handlers.get('town:read-image')(child, source.assetId, sheet.id), '');
  assert.equal(await read(board, result.assetId), '', '已上传但还没放到纸上的图不能只凭编号读取');
  assert.equal(await read(board, photo.id), '');
  assert.equal(await invoke(board, 'read-image', source.assetId), '');
  assert.equal(reads.length, 0);
  assert.equal(await invoke(board, 'read-image', photo.id), url);
  assert.equal(await read(board), url);
  assert.deepEqual(reads.at(-1), [sheet.id, source.assetId]);
  const floating = await detach();
  assert.equal(await read(board), '');
  assert.equal((await upload(board)).ok, false);
  assert.equal(await invoke(floating, 'read-image', photo.id), '');
  assert.equal(await read(floating), url);
  store.view('2026-11-08');
  const history = { ...sheet, id: 'old-sketch', day: store.state.viewDate };
  store.items.push(history);
  assert.equal(await invoke(board, 'read-image', source.assetId, history.id), url);
  assert.equal((await upload(board, { noteId: history.id, workDate: history.day })).ok, false);
  assert.equal((await upload(floating)).ok, true, '小镇翻到昨天也可在今天的桌面草图贴图');
  const pending = read(floating);
  store.publish({ accountName: '别人' });
  assert.equal(await pending, '');
});

test('草图与画板移动同一张原图，落点使用相纸样式，不上传副本', async t => {
  const h = await sketchPhotos(t);
  const { board, source, sheet, photo } = h;
  const original = sheet.body;
  const body = JSON.stringify({ ...JSON.parse(original), shapes: [] });
  const moves = [];
  h.store.moveSketchImage = async move => { moves.push(move); return { ok: true }; };
  h.ipc.emit('town:viewport', h.event(board), { x: 64, y: 112, width: 1072, height: 648, scrollLeft: 0, scrollTop: 115 });
  const out = (win, patch = {}) => h.invoke(win, 'sketch-image-out', { ...source, original, body, ...patch });
  const floating = await h.detach();
  h.cursor({ x: 1800, y: 410 });
  assert.equal((await out(floating)).ok, false);
  h.cursor({ x: 664, y: 412 });
  for (const patch of [{ owner: '别人' }, { assetId: photo.id }, { original: '旧图' }, { body: original }]) {
    assert.equal((await out(floating, patch)).ok, false);
  }
  assert.equal((await out(board)).ok, false);
  const look = { frame: 'yellow-tape', tapeLayout: 'top-left', tapeCount: 2 };
  assert.ok((await out(floating, { look, width: 991, x: -1 })).ok);
  assert.deepEqual(moves, [{ assetId: source.assetId, owner: source.owner, workDate: source.workDate,
    noteId: sheet.id, original, body, toBoard: true, placement: {
      x: 280, y: 185, width: 240, height: 260, size: 100, rot: 0, labelDate: source.workDate, ...look,
    } }]);
  h.store.view('2026-11-08');
  assert.equal((await out(floating)).ok, false);
  assert.equal(h.uploads.length, 0);
  assert.deepEqual(h.store.patches, []);
  assert.deepEqual(h.store.removed, []);
});

test('相纸移入白纸按账号、原正文和可见相纸核对，拒绝浮窗自行挑选相纸', async t => {
  const h = await sketchPhotos(t);
  const { board, source, sheet, photo } = h;
  const moves = [];
  h.store.moveSketchImage = async move => { moves.push(move); return { ok: true }; };
  const next = JSON.parse(sheet.body);
  next.shapes.push({ ...next.shapes[0], id: '新图', assetId: photo.id });
  const data = { ...source, original: sheet.body, body: JSON.stringify(next), assetId: photo.id };
  const place = (win, patch = {}) => h.invoke(win, 'sketch-image-in', { ...data, ...patch });
  for (const patch of [{ workDate: '2025-01-01' }, { owner: '别人' }, { original: '旧图' },
    { body: sheet.body }, { assetId: source.assetId }]) assert.equal((await place(board, patch)).ok, false);
  assert.ok((await place(board)).ok);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].assetId, photo.id);
  assert.equal(moves[0].toBoard, false);
  const floating = await h.detach();
  assert.equal((await place(board)).ok, false);
  assert.equal((await place(floating)).ok, false);
  h.cursor({ x: floating.bounds.x + FLOAT_PAD + 37, y: floating.bounds.y + FLOAT_PAD + 86 });
  assert.ok((await h.invoke(board, 'offer-photo', { ...source, assetId: photo.id })).ok);
  const { token } = floating.webContents.sent.find(row => row[0] === 'town:sketch-photo')[1];
  assert.equal((await place(floating, { token: '过期' })).ok, false);
  assert.ok((await place(floating, { token })).ok);
  assert.equal((await place(floating, { token })).ok, false);
  assert.equal(moves.length, 2);
  assert.equal(h.uploads.length, 0);
});

test('大画板只把当前相纸送进鼠标落到的展开草图，跳过阴影和折起状态，异步换号后不发送', async t => {
  const h = await sketchPhotos(t);
  const { board, sheet, photo, input, url } = h;
  const win = await h.detach();
  const data = { assetId: photo.id, owner: input.owner, workDate: input.workDate };
  const offer = (patch = {}) => h.invoke(board, 'offer-photo', { ...data, ...patch });
  const sent = () => win.webContents.sent.filter(([channel]) => channel === 'town:sketch-photo');
  const left = win.bounds.x + FLOAT_PAD, top = win.bounds.y + FLOAT_PAD;
  h.cursor({ x: left - 1, y: top + 40 });
  assert.equal((await offer()).ok, false);
  h.cursor({ x: left + 31, y: top + 89 });
  assert.equal((await h.invoke(win, 'offer-photo', data)).ok, false);
  assert.equal((await offer({ assetId: h.source.assetId })).ok, false);
  assert.equal((await offer({ owner: '别人' })).ok, false);
  assert.deepEqual(await offer(), { ok: true });
  const token = sent()[0][1].token;
  assert.ok(token);
  assert.deepEqual(sent(), [['town:sketch-photo', { id: sheet.id, token, assetId: photo.id, url, x: 31, y: 89, owner: input.owner, workDate: input.workDate }]]);
  assert.equal(h.uploads.length, 0);
  assert.deepEqual(h.store.removed, []);
  h.ipc.emit('town:fold', h.event(win), { id: sheet.id, folded: true });
  assert.equal((await offer()).ok, false);
  h.ipc.emit('town:fold', h.event(win), { id: sheet.id, folded: false });
  const pending = offer();
  h.store.publish({ accountName: '别人' });
  assert.equal((await pending).ok, false);
  assert.equal(sent().length, 1);
});

test('原图保留来源名或用 NotePair，附保存日和至少三位序号，扩展名跟随真实格式', () => {
  assert.equal(originalFileName('海边.JPG', '2026-11-27', 'image/jpeg', 2), '海边-2026-11-27-002.jpg');
  assert.equal(originalFileName('猫猫.png', '2026-11-27', 'image/webp', 1000), '猫猫-2026-11-27-1000.webp');
  assert.equal(originalFileName('image.png', '2026-11-27', 'image/png'), 'NotePair-2026-11-27-001.png');
  assert.equal(originalFileName('', '2026-11-20', 'image/gif'), 'NotePair-2026-11-20-001.gif');
  assert.equal(originalFileName('a/b:c?.png', '2026-11-27', 'image/png'), 'abc-2026-11-27-001.png', '去掉文件名里不许有的字');
});

function fakeCopies(write) {
  return { now: () => new Date(2026, 11, 23, 0, 1), exists: async () => false, write };
}

test('照片墙另存历史原图，只接收本页编号，取消、换号和重入都不写文件', async t => {
  const store = fakeStore(), writes = [], reads = [], prompts = [];
  const bytes = Buffer.from([0, 255, 64, 11, 239]);
  let owner = 'me', cancel = false;
  store.photoOwner = () => owner;
  store.photoImage = async (id, full) => {
    reads.push([id, full]);
    return 'data:image/webp;base64,' + bytes.toString('base64');
  };
  store.photoWall = async () => ({ status: 200, data: { ownerId: owner, items: [
    { assetId: 'photo-01', rowVersion: 1, workDate: '2024-04-03', name: 'image.png' },
  ] } });
  const dest = path.join('D:', '相册', '收藏.webp');
  const dialog = { async showSaveDialog(win, options) {
    prompts.push({ win, options });
    return { canceled: cancel, filePath: dest };
  } };
  const ui = require('../assets/looseleaf/language.js').create('zh-CN');
  require('./photo-words.js').registerPhotoWords(ui);
  const h = setup(t, { store, extra: { dialog, photoText: ui.t, downloads: '下载', photoCopies: fakeCopies(async (file, data) => writes.push([file, data])) } });
  h.controller.show();
  h.controller.openPhotos();
  const [board, wall] = h.windows;
  const from = h.event(wall);
  const save = (event = from, id = 'photo-01') => h.handlers.get('photos:save-image')(event, id);
  assert.equal((await save()).ok, false);
  await h.handlers.get('photos:list')(from, {});
  assert.equal((await save(from, 'photo-02')).ok, false);
  assert.equal((await save(h.event(board))).ok, false);
  assert.equal((await save({ ...from, senderFrame: {} })).ok, false);
  assert.equal(reads.length, 0);
  const first = save();
  assert.equal((await save()).ok, false);
  assert.equal((await first).ok, true);
  assert.equal(prompts[0].win, wall);
  assert.equal(prompts[0].options.title, '洗一张出来');
  assert.equal(prompts[0].options.defaultPath, path.join('下载', 'NotePair-2026-12-23-001.webp'));
  assert.deepEqual(prompts[0].options.filters[0].extensions, ['webp']);
  assert.deepEqual(reads, [['photo-01', true]]);
  assert.deepEqual(writes, [[dest, bytes]]);
  cancel = true;
  ui.set('en');
  assert.equal((await save()).canceled, true);
  assert.equal(prompts[1].options.title, 'Save a copy');
  assert.equal(prompts[1].options.defaultPath, path.join('D:', '相册', 'NotePair-2026-12-23-002.webp'));
  assert.equal(originalFileName('猫猫.png', '2026-12-23', 'image/webp', 3, ui.t), '猫猫-2026-12-23-003.webp');
  assert.equal(originalFileName('', '', 'image/png', 1, ui.t), 'NotePair-Photo-001.png');
  cancel = false;
  dialog.showSaveDialog = async () => { owner = 'other'; return { filePath: dest }; };
  assert.equal((await save()).ok, false);
  assert.equal(writes.length, 1);
});

test('洗一张出来（11-27）：小镇窗口里弹另存为，写原图字节；取消不写；默认在下载，之后记住上次的文件夹', async t => {
  const store = fakeStore();
  const bytes = Buffer.from('原图的字节');
  store.items.push({ id: 'photo-1', kind: 'photo', name: '海边.jpg', day: store.state.today, x: 0, y: 0, width: 240, height: 260 });
  store.assetUrl = async id => (id === 'photo-1' ? `data:image/jpeg;base64,${bytes.toString('base64')}` : '');
  const asked = []; const written = []; let answer = { canceled: false, filePath: path.join('D:', '相册', '海边.jpg') };
  const dialog = { showSaveDialog: async (win, options) => { asked.push({ win, options }); return answer; } };
  const h = setup(t, { store, extra: { dialog, downloads: path.join('C:', '下载'), photoCopies: fakeCopies(async (file, data) => written.push([file, data])) } });
  h.controller.show();
  const save = (win, id) => h.handlers.get('town:save-image')(h.event(win), id);

  assert.deepEqual(await save(h.windows[0], 'photo-1'), { ok: true });
  assert.equal(asked[0].win, h.windows[0]);
  assert.equal(asked[0].options.defaultPath, path.join('C:', '下载', '海边-2026-12-23-001.jpg'));
  assert.equal(written[0][0], answer.filePath);
  assert.ok(Buffer.from(written[0][1]).equals(bytes), '写的是原图字节');

  answer = { canceled: true };
  assert.deepEqual(await save(h.windows[0], 'photo-1'), { ok: true, canceled: true });
  assert.equal(asked[1].options.defaultPath, path.join('D:', '相册', '海边-2026-12-23-002.jpg'), '记住上次的文件夹');
  assert.equal(written.length, 1, '取消不写');

  assert.deepEqual(await save(h.windows[0], 'nope'), { ok: false }, '认不出的图不弹');
  answer = { canceled: false, filePath: path.join('D:', '相册', 'x.jpg') };
  h.controller.show();
  const writeFailing = setup(t, { store, extra: { dialog, downloads: '', photoCopies: fakeCopies(async () => { throw new Error('满了'); }) } });
  writeFailing.controller.show();
  assert.deepEqual(await writeFailing.handlers.get('town:save-image')(writeFailing.event(writeFailing.windows[0]), 'photo-1'), { ok: false }, '没写上就回不成');
});

test('面板和照片墙共享本机日序号，跨目录、并发、重启不重号，取消不计，独占落盘不覆盖', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'photo-copies-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  const store = fakeStore();
  store.items.push({ id: 'photo-1', kind: 'photo', name: 'image.png', day: store.state.today });
  store.assetUrl = async () => 'data:image/png;base64,YQ==';
  store.photoOwner = () => 'me';
  store.photoImage = async () => 'data:image/gif;base64,Yg==';
  store.photoWall = async () => ({ status: 200, data: { ownerId: 'me', items: [
    { assetId: 'photo-02', rowVersion: 1, workDate: '2024-04-03', name: '海边.png' },
  ] } });
  let now = new Date(2026, 11, 23, 0, 1), saved, choose;
  const prompts = [];
  const dialog = { async showSaveDialog(win, { defaultPath }) {
    prompts.push(defaultPath);
    return choose ? choose(defaultPath) : { filePath: defaultPath };
  } };
  function start() {
    const photoCopies = { initial: saved, now: () => now, save: value => { saved = { ...value }; } };
    const h = setup(t, { store, extra: { dialog, downloads: dir, photoCopies } });
    h.controller.show();
    const board = () => h.handlers.get('town:save-image')(h.event(h.windows[0]), 'photo-1');
    return { h, board };
  }
  const { h, board } = start();
  h.controller.openPhotos();
  const from = h.event(h.windows[1]);
  await h.handlers.get('photos:list')(from, {});
  choose = () => ({ canceled: true });
  assert.deepEqual(await board(), { ok: true, canceled: true });
  assert.equal(saved, undefined);
  assert.equal(prompts[0], path.join(dir, 'NotePair-2026-12-23-001.png'));
  choose = file => ({ filePath: path.join(other, path.basename(file)) });
  const both = await Promise.all([board(), h.handlers.get('photos:save-image')(from, 'photo-02')]);
  assert.deepEqual(both, [{ ok: true }, { ok: true }]);
  assert.equal(prompts[1], prompts[0]);
  assert.equal(prompts[2], path.join(other, '海边-2026-12-23-002.gif'));
  assert.equal(fs.readFileSync(path.join(other, path.basename(prompts[0])), 'utf8'), 'a');
  assert.equal(fs.readFileSync(prompts[2], 'utf8'), 'b');
  assert.deepEqual(saved, { day: '2026-12-23', number: 2 });

  const again = start().board;
  const existing = path.join(dir, 'NotePair-2026-12-23-003.png');
  fs.writeFileSync(existing, 'old');
  choose = file => { fs.writeFileSync(file, 'occupied', { flag: 'wx' }); return { filePath: file }; };
  assert.deepEqual(await again(), { ok: true });
  assert.equal(prompts[3], path.join(dir, 'NotePair-2026-12-23-004.png'));
  assert.equal(fs.readFileSync(existing, 'utf8'), 'old');
  assert.equal(fs.readFileSync(prompts[3], 'utf8'), 'occupied');
  assert.equal(fs.readFileSync(path.join(dir, 'NotePair-2026-12-23-005.png'), 'utf8'), 'a');
  choose = () => ({ filePath: existing });
  assert.deepEqual(await again(), { ok: false });
  assert.equal(fs.readFileSync(existing, 'utf8'), 'old', '手动指定已有文件也不能覆盖');
  choose = file => { now = new Date(2026, 11, 24, 0, 1); return { filePath: file }; };
  assert.deepEqual(await again(), { ok: true });
  assert.deepEqual(saved, { day: '2026-12-24', number: 1 });
  assert.equal(fs.readFileSync(path.join(dir, 'NotePair-2026-12-24-001.png'), 'utf8'), 'a');
  choose = () => ({ filePath: path.join(dir, '手填') });
  assert.deepEqual(await again(), { ok: true });
  assert.equal(fs.readFileSync(path.join(dir, '手填.png'), 'utf8'), 'a');
});

test('带到今天不跳回（12-05）：历史画板拖出仍弹出桌面贴；整理卡带到今天直通 today；俏皮反馈接线齐全', async t => {
  const store = fakeStore();
  const addedSeeds = [];
  const origAdd = store.add.bind(store);
  store.add = async seed => { addedSeeds.push(seed); return origAdd(seed); };
  store.state.viewDate = '2026-11-20';
  store.reuseHistory = async () => ({
    ok: true,
    show: false,
    note: { id: 'reused-1', kind: 'note', day: store.state.today, color: '#fff0ad', x: 50, y: 50, width: 300, height: 270, body: '{}' },
  });
  const h = setup(t, { store });
  h.controller.show();
  const board = h.windows[0];
  h.cursor({ x: 300, y: 260 });
  const res = await h.handlers.get('town:reuse-history')(h.event(board), { id: 'hist-1', floating: true });
  assert.equal(res.ok, true);
  assert.equal(h.windows.length, 2, '留在历史页时拖出窗口照样弹出桌面贴');

  const added = await h.handlers.get('town:add')(h.event(board), { body: '{"version":2}', toToday: true });
  assert.ok(added);
  assert.equal(addedSeeds.at(-1).toToday, true);

  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const reviewJs = fs.readFileSync(path.join(__dirname, 'town-review.js'), 'utf8');
  assert.match(townJs, /function celebrateCarry\(/);
  assert.match(townJs, /floatText\.textContent = actionWord\('done'\)/);
  assert.match(townJs, /stamp\.textContent = actionWord\('carried'\)/);
  assert.match(reviewJs, /container: dialog\.open \? dialog : null/);
  const themeCss = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(themeCss, /\.carry-flyer/);
  assert.match(themeCss, /\.carry-float/);
  assert.match(themeCss, /\.carry-stamp/);
  assert.match(themeCss, /#backToToday \.carry-badge/);
});

test('面板以 1200×880 为下限，旧默认居中迁移，手改过的尺寸只补足不足的轴', () => {
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const left = { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } };
  const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => [primary, left] };
  const min = { minWidth: 1200, minHeight: 880 };
  assert.deepEqual(fitBoardBounds(null, screen), { width: 1200, height: 880, ...min });
  const saved = { x: -1424, y: 40, width: 848, height: 920 };
  assert.deepEqual(fitBoardBounds(saved, screen),
    { x: -1600, y: 60, width: 1200, height: 880, ...min });
  assert.deepEqual(fitBoardBounds({ ...saved, layoutVersion: 2 }, screen),
    { ...saved, width: 1200, ...min });
  const wide = { x: -1500, y: 90, width: 1200, height: 760 };
  assert.deepEqual(fitBoardBounds({ ...wide, layoutVersion: 2 }, screen),
    { ...wide, y: 30, height: 880, ...min });
  assert.deepEqual(fitBoardBounds({ ...wide, layoutVersion: 3 }, screen),
    { ...wide, height: 880, ...min });
  assert.deepEqual(fitBoardBounds({ ...wide, width: 1201, layoutVersion: 2 }, screen),
    { ...wide, width: 1201, height: 880, ...min });
});

test('小镇首次打开和旧默认尺寸换宽版时都不超出小屏工作区', () => {
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 24, width: 1024, height: 696 } }) };
  const size = { width: 1024, height: 696, minWidth: 1024, minHeight: 696 };
  assert.deepEqual(fitBoardBounds(null, screen), size);
  assert.deepEqual(fitBoardBounds({ x: 500, y: 30, width: 848, height: 920 }, screen),
    { x: 0, y: 24, ...size });
  const short = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 810 } }) };
  assert.deepEqual(fitBoardBounds(null, short), { width: 1200, height: 810, minWidth: 1200, minHeight: 810 });
});

test('小镇主窗口支持本机保存并恢复双屏位置与大小；拔掉副屏安全回主屏；知识库仍按拖出落点', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const second = { x: 1920, y: 0, width: 1920, height: 1040 };
  let displays = [{ workArea: primary }, { workArea: second }];
  const savedOnSecond = { x: 2240, y: 90, width: 920, height: 780 };
  const dualScreen = {
    getPrimaryDisplay: () => ({ workArea: primary }),
    getAllDisplays: () => displays,
    getDisplayMatching: (r) => (r.x >= 1920 ? { workArea: second } : { workArea: primary }),
  };
  assert.deepEqual(
    fitBoardBounds(savedOnSecond, dualScreen),
    { x: 2240, y: 90, width: 1200, height: 880, minWidth: 1200, minHeight: 880 },
  );

  // 拔掉副屏后安全收回到主屏工作区内
  displays = [{ workArea: primary }];
  const singleScreen = {
    getPrimaryDisplay: () => ({ workArea: primary }),
    getAllDisplays: () => displays,
    getDisplayMatching: () => ({ workArea: primary }),
  };
  assert.deepEqual(
    fitBoardBounds(savedOnSecond, singleScreen),
    { x: 720, y: 90, width: 1200, height: 880, minWidth: 1200, minHeight: 880 },
  );

  let stored = { x: 2200, y: 120, width: 880, height: 760 };
  let cursor = { x: 300, y: 260 };
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.bounds = { x: options.x ?? 200, y: options.y ?? 100, width: options.width, height: options.height };
      this.visible = false;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
      windows.push(this);
    }
    loadFile() {}
    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
    isFocused() { return false; }
    getBounds() { return this.bounds; }
    getNormalBounds() { return this.bounds; }
    getContentBounds() { return this.bounds; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipc = new EventEmitter();
  ipc.handle = () => {};
  const controller = createTown({
    BrowserWindow: Window,
    ipcMain: ipc,
    screen: {
      getPrimaryDisplay: () => ({ workArea: primary }),
      getAllDisplays: () => [{ workArea: primary }, { workArea: second }],
      getDisplayNearestPoint: () => ({ workArea: primary }),
      getDisplayMatching: () => ({ workArea: second }),
      getCursorScreenPoint: () => cursor,
    },
    onExit: () => {},
    backend: fakeStore(),
    fx: fakeFx(),
    readBounds: () => stored,
    saveBounds: (next) => { stored = next; },
  });

  controller.show(true);
  const board = windows[0];
  assert.equal(board.options.x, 2200);
  assert.equal(board.options.y, 120);
  assert.equal(board.options.width, 1200);
  assert.equal(board.options.height, 880);

  // 拖动或改大小后触发 moved / resized 立即持久化
  board.bounds = { x: 2230, y: 80, width: 1470, height: 920 };
  board.emit('moved');
  assert.deepEqual(stored, { x: 2230, y: 80, width: 1470, height: 920 });

  // 知识库窗口仍按拖出落点开，不写也不读小镇窗口记忆
  cursor = { x: 600, y: 400 };
  controller.openKb(cursor);
  const kb = windows[1];
  assert.equal(kb.options.x, 520);
  assert.equal(kb.options.y, 360);
  assert.deepEqual(stored, { x: 2230, y: 80, width: 1470, height: 920 });

  controller.shutdown();
});

// 用内存窗口区分 Windows 最大化边界和还原矩形，模拟原生事件与显示器工作区变化。
function boardSession(t) {
  let saved, cursor;
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => display, getAllDisplays: () => [display],
    getDisplayNearestPoint: () => display, getDisplayMatching: () => display,
    getCursorScreenPoint: () => cursor,
  });
  const h = setup(t, { extra: { screen, readBounds: () => saved, saveBounds: next => { saved = next; } } });
  function open(beforeReady) {
    h.controller.show();
    const win = h.windows.at(-1);
    const { x = 200, y = 80, width, height, minWidth, minHeight } = win.options;
    win.bounds = { x, y, width, height };
    win.minimum = [minWidth, minHeight];
    win.setMinimumSize = (w, h) => { win.minimum = [w, h]; };
    win.getMinimumSize = () => win.minimum;
    win.isMinimized = () => false;
    let normal;
    win.isMaximized = () => !!normal;
    win.getBounds = () => ({ ...win.bounds });
    win.getNormalBounds = () => ({ ...(normal || win.bounds) });
    win.maximize = () => {
      normal = win.getBounds();
      win.bounds = { ...display.workArea };
      win.show();
      win.emit('maximize');
    };
    win.unmaximize = () => {
      win.bounds = normal;
      normal = null;
      win.emit('unmaximize');
    };
    assert.equal(win.isVisible(), false, '首帧未就绪不能抢先显示');
    beforeReady?.(win);
    win.emit('ready-to-show');
    return win;
  }
  return { ...h, open, screen, display, saved: () => saved, cursor: (x, y) => { cursor = { x, y }; } };
}

test('面板最大化重开时保留原窗口矩形，还原后重开仍为普通窗口', t => {
  const h = boardSession(t);
  const normal = { x: 125, y: 60, width: 1490, height: 945 };
  const first = h.open();
  first.setBounds(normal);
  first.emit('resized');
  assert.deepEqual(h.saved(), normal);
  h.ipc.emit('town:toggle-maximize', h.event(first));
  assert.equal(first.isMaximized(), true);
  const reported = win => win.webContents.sent.filter(([channel]) => channel === 'town:maximized').at(-1)?.[1];
  assert.equal(reported(first), true);
  assert.deepEqual(h.saved(), { ...normal, maximized: true });
  first.destroy();
  const second = h.open(() => h.controller.show(false));
  assert.equal(second.isVisible(), false, '等待首帧时收起，最大化不能重新显示面板');
  h.ipc.emit('town:toggle-maximize', h.event(second));
  assert.equal(second.isVisible(), false);
  h.controller.show();
  assert.equal(second.isMaximized(), true);
  assert.deepEqual(second.getNormalBounds(), normal);
  assert.equal(reported(second), true);
  h.ipc.emit('town:toggle-maximize', h.event(second));
  assert.deepEqual(second.getBounds(), normal);
  assert.equal(reported(second), false);
  assert.deepEqual(h.saved(), normal);
  second.destroy();
  const third = h.open();
  assert.equal(third.isMaximized(), false);
  assert.deepEqual(third.getBounds(), normal);
});

test('面板拖四边和四角时对边固定，连续拖动不累加偏差，向内拖不小于默认大小', t => {
  const h = boardSession(t), win = h.open();
  const resize = (...args) => h.ipc.emit('town:board-resize', h.event(win), ...args);
  const original = { x: 200, y: 80, width: 1300, height: 920 };
  for (const edge of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
    win.setBounds(original);
    const dx = edge.includes('w') ? -1 : edge.includes('e') ? 1 : 0;
    const dy = edge.includes('n') ? -1 : edge.includes('s') ? 1 : 0;
    const x = dx < 0 ? 200 : dx > 0 ? 1500 : 850;
    const y = dy < 0 ? 80 : dy > 0 ? 1000 : 540;
    h.cursor(x, y);
    resize('start', edge);
    h.cursor(x + 15 * dx, y + 10 * dy);
    resize('move');
    h.cursor(x + 35 * dx, y + 20 * dy);
    resize('move');
    assert.deepEqual(win.getBounds(), {
      x: dx < 0 ? 165 : 200, y: dy < 0 ? 60 : 80,
      width: dx ? 1335 : 1300, height: dy ? 940 : 920,
    }, edge);
    h.cursor(x - 300 * dx, y - 200 * dy);
    resize('move');
    resize('end');
    h.cursor(x, y);
    resize('move');
    assert.deepEqual(win.getBounds(), {
      x: dx < 0 ? 300 : 200, y: dy < 0 ? 120 : 80,
      width: dx ? 1200 : 1300, height: dy ? 880 : 920,
    }, edge);
    assert.deepEqual(h.saved(), win.getBounds());
  }
  // 松手时仍采一次光标，拖出屏幕也不遮住任务栏。
  win.setBounds(original);
  h.cursor(1500, 1000);
  resize('start', 'se');
  h.cursor(2500, 1400);
  resize('end');
  assert.deepEqual(win.getBounds(), { x: 200, y: 80, width: 1720, height: 960 });
});

test('浮窗、子框架和未知边不能改面板，最大化时不接收拖边', async t => {
  const h = boardSession(t), win = h.open(), initial = win.getBounds();
  const note = await h.store.add({});
  await h.controller.floatPaper(note.id, 'left', () => {});
  const float = h.windows.at(-1);
  float.emit('ready-to-show');
  const drag = (event, edge) => {
    h.cursor(1400, 960);
    h.ipc.emit('town:board-resize', event, 'start', edge);
    h.cursor(1600, 1030);
    h.ipc.emit('town:board-resize', event, 'move');
    h.ipc.emit('town:board-resize', event, 'end');
  };
  for (const sender of [h.event(float), { ...h.event(win), senderFrame: {} }]) {
    h.ipc.emit('town:toggle-maximize', sender);
    assert.equal(win.isMaximized(), false);
    drag(sender, 'se');
    assert.deepEqual(win.getBounds(), initial);
  }
  drag(h.event(win), 'see');
  assert.deepEqual(win.getBounds(), initial);
  win.maximize();
  drag(h.event(win), 'nw');
  assert.deepEqual(win.getBounds(), h.display.workArea);
  assert.deepEqual(win.getNormalBounds(), initial);
});

test('工作区缩小时面板完整露出，恢复大屏后重新执行 1200×880 下限', t => {
  const h = boardSession(t), win = h.open();
  const change = area => {
    h.display.workArea = area;
    h.screen.emit('display-metrics-changed', {}, h.display, ['workArea']);
  };
  const small = { x: 0, y: 30, width: 1024, height: 684 };
  change(small);
  assert.deepEqual(win.minimum, [1024, 684]);
  assert.deepEqual(win.getBounds(), small);
  change({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(win.minimum, [1200, 880]);
  assert.ok(win.bounds.width >= 1200 && win.bounds.height >= 880);
  win.destroy();
  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) {
    assert.equal(h.screen.listenerCount(name), 0);
  }
});

async function sketchBrowser(t, start = {}) {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 790 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:/, route => route.abort());
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '长纸', canvasHeight: 20_000, edges: [], strokes: [],
    shapes: [{ id: 'start', kind: 'rect', text: 'First line', x: 100, y: 90, h: 80, w: 120, fontSize: 16, seed: 10, ...start },
      { id: 'end', kind: 'rect', text: 'Last line', x: 55, y: 19_848, h: 76, w: 125, fontSize: 16, seed: 11 }] });
  await page.addInitScript(({ body, color }) => {
    window.notePairLocale = { initial: 'zh-CN', onChange() {} };
    const today = '2026-12-22';
    window.paper = { kind: 'note', id: 'test-001', formal: true, color, body, day: today, formatVersion: 1,
      width: 550, height: 360, x: 65, y: 80 };
    const sample = { accountName: 'Demo', today, viewDate: today, timezone: 'Asia/Shanghai', accountEditable: true,
      editable: true, items: [paper], stickers: [], detached: [] };
    window.patches = [];
    window.doubearTown = new Proxy({
      get: async () => sample, dayMeta: async () => ({}), onMotion: null, passThrough: null,
      onState(fn) { window.refresh = () => fn(sample); },
      onMaximized(fn) { window.reportMaximized = fn; },
      onFlushRequest(fn) { window.canInstallUpdate = () => { window.reply = null; fn('test', undefined, true); return window.reply; }; },
      flushReady(token, ok) { if (token === 'test') window.reply = ok; },
      patch(change) { patches.push(change); Object.assign(paper, change); refresh(); return { ok: true }; },
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });
  }, { body, color: SKETCH_COLOR });
  await page.goto(require('node:url').pathToFileURL(path.join(__dirname, 'town.html')).href);
  await page.waitForSelector('.sketch-stage.has-template');
  const stage = page.locator('.sketch-stage');
  const note = page.locator('.note.is-sketch'), smaller = page.locator('.zoom-out');
  const original = await note.boundingBox();
  assert.equal(await smaller.isVisible(), false);
  return { page, stage, note, smaller, original, body, errors };
}

if (process.argv.includes('--browser')) test('左侧回形针可拖、可改一行标题、跨区扩展、跳转后直接操作、撕掉再撤销', async t => {
  const { page, errors } = await sketchBrowser(t);
  page.setDefaultTimeout(4000);
  await page.evaluate(async () => {
    const sample = await doubearTown.get();
    sample.paperClips = true;
    const trash = new Map();
    window.changes = [];
    doubearTown.clip = async b => {
      changes.push(b);
      const item = sample.items.find(p => p.id === b.id);
      if (b.action === 'create') {
        sample.items.push({ ...paper, id: 'clip-' + changes.length, x: 0, y: b.y, color: CLIP_COLOR,
          width: 220, height: 180, body: JSON.stringify({ kind: 'clip', v: 1, color: b.color, title: '' }) });
      } else if (b.action === 'edit') {
        item.body = JSON.stringify({ kind: 'clip', v: 1, color: b.color, title: b.title, autoCarry: b.autoCarry });
      } else if (b.action === 'remove') {
        trash.set(b.id, item);
        sample.items.splice(sample.items.indexOf(item), 1);
      } else if (b.action === 'restore') sample.items.push(trash.get(b.id));
      for (const m of b.moves) Object.assign(sample.items.find(p => p.id === m.id), m);
      refresh();
      return { ok: true };
    };
    refresh();
  });
  const drag = async (selector, dx, dy) => {
    const box = await page.locator(selector).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    if (selector === '.clip-nav') {
      const top = await page.evaluate(() => nodes.get(paper.id).offsetTop);
      await page.evaluate(() => refresh());
      assert.equal(await page.evaluate(() => nodes.get(paper.id).offsetTop), top, '位移中收到同步回执不闪回');
    }
    await page.mouse.up();
  };
  const view = await page.locator('#viewport').boundingBox();
  const tool = await page.locator('#clip-tool').boundingBox();
  await drag('#clip-tool', -340, view.y + 125 - tool.y - tool.height / 2);
  await page.waitForSelector('.clip-band:not(.docking) .clip-nav');
  const firstY = await page.evaluate(() => paper.y);
  assert.ok(firstY >= 180, '第一枚夹子让开已有的涂鸦板');
  assert.equal(await page.locator('.note').count(), 1);
  assert.equal(await page.locator('.clip-slip').isVisible(), false);
  assert.equal(await page.locator('.clip-more').evaluate(b => getComputedStyle(b).pointerEvents), 'none');
  const menu = async target => {
    await target.locator('.clip-nav').hover();
    await target.locator('.clip-more').click();
  };
  await menu(page.locator('.clip-band'));
  assert.equal(await page.locator('.clip-menu .clip-color').count(), 8);
  await page.locator('.clip-color[data-color="3"]').click();
  await menu(page.locator('.clip-band'));
  await page.locator('.clip-write').click();
  const input = page.locator('.clip-edit input');
  assert.equal(await page.locator('.clip-edit textarea').count(), 0);
  await input.fill('海边小记');
  assert.equal(await page.evaluate(() => canInstallUpdate()), false);
  await page.evaluate(() => NotePair.set('en'));
  assert.equal(await input.getAttribute('placeholder'), 'Add title');
  assert.equal(await input.inputValue(), '海边小记');
  await page.evaluate(() => NotePair.set('zh-CN'));
  await page.locator('.clip-pin').click();
  assert.equal(await page.locator('.clip-edit .clip-inks, .clip-edit .clip-color, .clip-edit .more').count(), 0);
  await input.press('Enter');
  assert.equal(await page.locator('.clip-title').textContent(), '海边小记');
  assert.deepEqual(await page.evaluate(() => JSON.parse(state.items.at(-1).body)),
    { kind: 'clip', v: 1, color: 3, title: '海边小记', autoCarry: true });
  await drag('.clip-nav', 1, 49);
  assert.equal(await page.evaluate(() => paper.y), firstY + 49);
  await page.evaluate(() => {
    const marker = state.items.at(-1);
    marker.y = 70;
    paper.y = 182;
    paper.height = 320;
    state.items.push({ ...marker, id: 'other', y: 550 }, { ...marker, id: 'last', y: 1450 });
    refresh();
  });
  await drag('.note.is-sketch > .grip', 0, 112);
  assert.ok(await page.evaluate(() => state.items.find(p => p.id === 'other').y >= paper.y + paper.height + 14));
  const atBottom = page.locator('.clip-nav[data-id="last"]');
  assert.equal(await atBottom.getAttribute('data-place'), 'below');
  await atBottom.click();
  const last = page.locator('.clip-band[data-id="last"]');
  await menu(last);
  const before = await page.evaluate(() => paper.y);
  await page.locator('.clip-tear').click();
  await last.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => paper.y), before);
  await page.keyboard.press('Control+z');
  await last.waitFor();
  await page.evaluate(() => { viewport.scrollTop = 0; });
  await page.waitForSelector('.clip-nav[data-id="last"][data-place="below"]');
  await atBottom.dblclick();
  await page.waitForFunction(() => viewport.scrollTop === 0);
  // 真的派发一张图片粘贴。鼠标落在夹口时不上传，放到夹后空区时相纸下方要留出下一枚夹子的位置。
  await page.evaluate(() => {
    paper.y = 980;
    state.items.find(p => p.id === 'other').y = 305;
    window.photos = [];
    doubearTown.uploadImage = async ({ placement }) => { photos.push(placement); return { ok: true }; };
    window.tryPaste = () => {
      const data = new DataTransfer();
      data.items.add(new File(['sample'], 'test.png', { type: 'image/png' }));
      board.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    };
    refresh();
  });
  await page.mouse.move(740, view.y + 110);
  await page.evaluate(() => tryPaste());
  await page.waitForFunction(() => !pendingImages.size);
  assert.equal(await page.evaluate(() => photos.length), 0);
  await page.mouse.move(740, view.y + 196);
  await page.evaluate(() => tryPaste());
  await page.waitForFunction(() => photos.length === 1);
  assert.ok(await page.evaluate(() => photos[0].y >= 154 &&
    state.items.find(p => p.id === 'other').y >= photos[0].y + photos[0].height + 14));
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('放下回形针立即起飞，先到的广播不能画出第二枚，纸和后针一起让位', async t => {
  const { page, errors } = await sketchBrowser(t);
  page.setDefaultTimeout(5000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(async () => {
    const sample = await doubearTown.get();
    sample.paperClips = true;
    const marker = { ...paper, id: 'old', x: 0, y: 476, width: 220, height: 180, color: CLIP_COLOR,
      body: JSON.stringify({ kind: 'clip', v: 1, color: 1, title: '原分区' }) };
    sample.items.push(marker);
    refresh();
    window.framesSeen = [];
    doubearTown.clip = async data => {
      const x = document.querySelector('.clip-air').getAnimations()[0];
      window.startedBeforeSave = !!x;
      const fresh = { ...marker, id: 'new', y: data.y, body: JSON.stringify({ kind: 'clip', v: 1, color: data.color, title: '' }) };
      for (const m of data.moves) Object.assign(sample.items.find(p => p.id === m.id), m);
      sample.items.push(fresh);
      refresh();
      // 模拟先收到本机稿广播，主机贴纸回执还在路上。逐帧核对可见的针和实际纸面位置。
      function sampleFrame() {
        const air = document.querySelector('.clip-air');
        const nav = document.querySelector('.clip-nav[data-id="new"]');
        framesSeen.push({
          x: air?.getBoundingClientRect().left, visible: getComputedStyle(nav).visibility === 'visible',
          top: nodes.get(paper.id).getBoundingClientRect().top - board.getBoundingClientRect().top,
          other: document.querySelector('.clip-band[data-id="old"]').getBoundingClientRect().top - board.getBoundingClientRect().top,
        });
        if (air || framesSeen.at(-1).top < paper.y - .5) requestAnimationFrame(sampleFrame);
        else window.landed = true;
      }
      sampleFrame();
      return new Promise(resolve => { window.ack = () => resolve({ ok: true, id: fresh.id }); });
    };
  });
  const tool = await page.locator('#clip-tool').boundingBox(), area = await page.locator('#viewport').boundingBox();
  await page.mouse.move(tool.x + 18, tool.y + 18);
  await page.mouse.down();
  await page.mouse.move(720, area.y + 136, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.landed);
  const frames = await page.evaluate(() => { ack(); return framesSeen; });
  assert.equal(await page.evaluate(() => startedBeforeSave), true);
  assert.ok(frames.every(f => (f.x == null) === f.visible), '有且仅有一枚针');
  assert.ok(frames.some(f => f.x > 100 && f.x < 670), '回执前已在飞');
  assert.ok(frames.some(f => f.top > 82 && f.top < 188 && f.other > 477 && f.other < 587), '一同平滑让位');
  await page.waitForFunction(() => !clipBoard.busy());
  assert.equal(await page.locator('.clip-air').count(), 0);
  assert.equal(await page.locator('.clip-nav').count(), 2);
  // 第一枚夹子落到长板的下半部，真实分界在屏外。让主机回执晚于整段飞行，期间针不能飞出窗口。
  await page.evaluate(async () => {
    const sample = await doubearTown.get();
    sample.items = [paper];
    paper.y = 80;
    paper.height = 3500;
    refresh();
    viewport.scrollTop = 1650;
    window.inFlight = [];
    doubearTown.clip = async data => {
      function track() {
        const air = document.querySelector('.clip-air');
        if (!air) return;
        inFlight.push(air.getBoundingClientRect().top);
        requestAnimationFrame(track);
      }
      track();
      return new Promise(resolve => {
        window.ackLate = () => {
          sample.items.push({ ...paper, id: 'late', y: data.y, color: CLIP_COLOR, width: 220, height: 180,
            body: JSON.stringify({ kind: 'clip', v: 1, color: data.color, title: '' }) });
          refresh();
          resolve({ ok: true, id: 'late' });
        };
      });
    };
  });
  await page.mouse.move(tool.x + 18, tool.y + 18);
  await page.mouse.down();
  await page.mouse.move(450, area.y + 410, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => viewport.scrollTop > 3000 && document.querySelector('.clip-air')?.getAnimations()[0]?.playState === 'finished');
  const positions = await page.evaluate(() => { ackLate(); return inFlight; });
  assert.ok(positions.every(y => y >= area.y && y < area.y + area.height), '自动滚动期间整枚针保持可见');
  await page.locator('.clip-nav[data-id="late"][data-place="inside"]').waitFor();
  assert.equal(await page.locator('.clip-air').count(), 0);
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('面板外框可在八个方向抓取，最大化与还原不改原稿和纸面位置', async t => {
  const { page, note, errors } = await sketchBrowser(t);
  page.setDefaultTimeout(4000);
  await page.setViewportSize({ width: 1200, height: 880 });
  await page.evaluate(() => {
    window.grabs = [];
    window.toggles = 0;
    doubearTown.resizeBoard = (action, edge) => grabs.push([action, edge || '']);
    doubearTown.toggleMaximize = () => reportMaximized(++toggles % 2 === 1);
  });
  const original = await note.boundingBox();
  const corner = page.locator('.board-window-edge[data-edge="se"] svg.ink');
  assert.equal(await page.locator('.board-window-edge svg').count(), 1);
  assert.equal(await corner.isVisible(), true);
  assert.ok(await corner.evaluate(el => el.isEqualNode(document.querySelector('.note > .resize.ink-button .ink'))),
    '面板右下角沿用纸张的双斜线');
  const mark = await corner.boundingBox();
  await page.mouse.move(mark.x + mark.width / 2, mark.y + mark.height / 2);
  await page.mouse.down();
  await page.mouse.move(1060, 760);
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => grabs.splice(0)), [['start', 'se'], ['move', ''], ['end', '']]);
  for (const side of ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']) {
    const x = side.includes('w') ? 4 : side.includes('e') ? 1195 : 620;
    const y = side.includes('n') ? 4 : side.includes('s') ? 875 : 450;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(580, 450);
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => grabs.splice(0)), [['start', side], ['move', ''], ['end', '']]);
  }
  const size = page.locator('#boardSize');
  assert.equal(await size.getAttribute('title'), '最大化窗口');
  await size.click();
  await page.setViewportSize({ width: 1660, height: 1010 });
  assert.equal(await size.locator('.restore-window').isVisible(), true);
  assert.equal(await page.locator('.board-window-edge:visible').count(), 0);
  assert.equal(await corner.isVisible(), false);
  assert.deepEqual(await note.boundingBox(), original);
  await page.evaluate(() => NotePair.set('en'));
  assert.equal(await size.getAttribute('aria-label'), 'Restore window');
  await page.locator('#bar').dblclick({ position: { x: 650, y: 25 } });
  await page.setViewportSize({ width: 1200, height: 880 });
  assert.equal(await page.locator('.board-window-edge:visible').count(), 8);
  assert.equal(await corner.isVisible(), true);
  assert.equal(await size.getAttribute('title'), 'Maximize window');
  await page.locator('#townDate').dblclick();
  assert.deepEqual(await page.evaluate(() => ({ toggles, patches })), { toggles: 2, patches: [] });
  assert.deepEqual(await note.boundingBox(), original);
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('面板三张纸按激活顺序叠放，独立贴纸盖住纸面和控件，取消选中与重绘不乱序', async t => {
  const { page, note: sketch, errors } = await sketchBrowser(t);
  page.setDefaultTimeout(5000);
  await page.evaluate(async () => {
    const sample = await doubearTown.get();
    const memo = { id: 'memo', kind: 'note', day: sample.today, formal: true, formatVersion: 1,
      color: '#fff0ad', body: '草稿', x: 20, y: 138, width: 370, height: 210 };
    sample.items.push(memo, {
      id: 'photo', kind: 'photo', day: sample.today, formal: true, srcRev: 1, x: 200, y: 98, width: 465, height: 280,
      placement: { frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, rot: 0, size: 100, labelText: '相纸' },
    });
    doubearTown.readImage = async () => new URL('assets/sketch-icon.png', location.href).href;
    doubearTown.patch = ({ id, labelText, ...changes }) => {
      const item = sample.items.find(row => row.id === id);
      if (labelText != null) item.placement.labelText = labelText;
      Object.assign(item, changes);
      refresh();
      return { ok: true };
    };
    doubearTown.add = async seed => {
      const item = { ...memo, ...seed, id: 'new', body: '' };
      sample.items.push(item);
      return item;
    };
    refresh();
  });
  const memo = page.locator('[data-id="memo"]'), photo = page.locator('.note.photo');
  const editor = memo.locator('.editor[contenteditable=true]');
  await photo.locator('.photo-image').evaluate(img => img.decode());
  await editor.waitFor();
  const board = await page.locator('#board').boundingBox();
  const at = (x, y) => [board.x + x, board.y + y];
  const center = async el => {
    const r = await el.boundingBox();
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  // 每张纸可能有很多子元素命中，同一张只记第一次。核对完整顺序，不能只记最上面一张。
  const stack = point => page.evaluate(([x, y]) => {
    const layers = document.elementsFromPoint(x, y).map(el => el.closest('.note, .board-sticker'))
      .filter(Boolean).map(el => el.dataset.id || el.dataset.stickerId);
    return [...new Set(layers)];
  }, point);
  const common = at(260, 224);
  const blank = async () => {
    await page.mouse.click(...at(750, 480));
    assert.equal(await page.locator('.note.is-selected, .board-sticker.is-open').count(), 0);
  };
  const drawId = await sketch.getAttribute('data-id');
  await editor.click({ position: { x: 30, y: 16 } });
  await page.keyboard.insertText('已写');
  assert.match(await editor.textContent(), /已写/);
  assert.equal((await stack(common))[0], 'memo');
  const more = memo.locator('.tools > .more'), handle = memo.locator(':scope > .resize');
  await more.click();
  await memo.locator('.more-menu .menu-item').first().click({ trial: true });
  await more.click();
  const oldHandle = await center(handle);
  await sketch.click({ position: { x: 28, y: 300 } });
  assert.equal((await stack(oldHandle))[0], drawId, '便利贴缩放角不能穿过上面的涂鸦板');
  await photo.locator('.polaroid__caption').focus();
  await page.keyboard.insertText('改');
  assert.match(await photo.locator('.polaroid__caption').inputValue(), /改/);
  const afterEdit = ['photo', drawId, 'memo'];
  assert.deepEqual(await stack(common), afterEdit);
  await blank();
  await page.evaluate(async () => { (await doubearTown.get()).items.reverse(); refresh(); });
  assert.deepEqual(await stack(common), afterEdit);

  // 从便利贴露出的左上沿起拖。按下就应抬起整张纸，松手后的同步回执也不改变遮挡关系。
  await page.mouse.move(...at(35, 146));
  await page.mouse.down();
  const afterDrag = ['memo', 'photo', drawId];
  assert.deepEqual(await stack(common), afterDrag);
  await page.mouse.move(...at(45, 152), { steps: 3 });
  await page.mouse.up();
  assert.equal((await memo.boundingBox()).x, board.x + 30);
  assert.deepEqual(await stack(common), afterDrag);
  const menuPoint = await center(more), corner = await center(handle);
  await page.evaluate(async ({ board, menuPoint, corner }) => {
    const sample = await doubearTown.get();
    const piece = (id, [x, y], dx) => ({ id, kind: 'sticker', version: 1, x: x - board.x - 36 + dx, y: y - board.y - 36,
      w: 72, h: 72, art: 'bear-pencil', weight: 3, rim: '#ffffff' });
    sample.stickers = [piece('left', menuPoint, -18), piece('right', menuPoint, 18), piece('corner', corner, 0)];
    doubearTown.sticker = async ({ sticker }) => {
      sample.stickers = sample.stickers.map(s => s.id === sticker.id ? { ...sticker, version: s.version + 1 } : s);
      return { ok: true };
    };
    refresh();
  }, { board, menuPoint, corner });
  // 从贴纸盖住的缩放角拖动，只能挪贴纸，便利贴尺寸不变。
  const initial = await memo.boundingBox();
  assert.equal((await stack(corner))[0], 'corner');
  await page.mouse.move(...corner);
  await page.mouse.down();
  await page.mouse.move(corner[0] - 55, corner[1] - 25, { steps: 3 });
  await page.mouse.up();
  assert.deepEqual(await memo.boundingBox(), initial);
  assert.equal((await stack(corner))[0], 'memo');
  assert.equal((await stack([corner[0] - 55, corner[1] - 25]))[0], 'corner');
  // 分别点两张贴纸露出的边，收起浮层再选中便利贴。点「⋯」所在位置应命中最后点的贴纸。
  for (const [dx, id] of [[-36, 'left'], [36, 'right']]) {
    await page.mouse.click(menuPoint[0] + dx, menuPoint[1]);
    await blank();
    await page.evaluate(() => refresh());
    await editor.click({ position: { x: 20, y: 16 } });
    assert.deepEqual(await center(more), menuPoint);
    assert.equal((await stack(menuPoint))[0], id);
    await page.mouse.click(...menuPoint);
    assert.equal(await page.locator('.board-sticker.is-open').getAttribute('data-sticker-id'), id);
    assert.equal(await memo.locator('.more-menu').isVisible(), false);
    await blank();
  }
  // 双击空白让一张新贴从左上方压过三张旧纸，仍在独立贴纸下方。
  await page.mouse.dblclick(...at(45, 50));
  const fresh = page.locator('[data-id="new"]');
  await fresh.locator('.editor:focus').waitFor();
  await blank();
  assert.deepEqual(await stack(common), ['new', ...afterDrag]);
  assert.deepEqual((await stack(menuPoint)).slice(0, 3), ['right', 'left', 'new']);

  // 同步送来新相纸时，原贴还在编辑。即使控件仍已展开，也要随整张纸一起被盖住。
  await fresh.locator('.editor').click();
  const buttons = await Promise.all(['.tools > .more', ':scope > .resize'].map(sel => center(fresh.locator(sel))));
  await page.evaluate(async () => {
    const { items } = await doubearTown.get();
    items.push({ ...items.find(item => item.kind === 'photo'), id: 'arrival', y: 40 });
    refresh();
  });
  for (const p of buttons) assert.deepEqual((await stack(p)).slice(0, 2), ['arrival', 'new']);
  await page.mouse.click(...buttons[0]);
  assert.equal(await page.locator('.note.is-selected').getAttribute('data-id'), 'arrival');
  assert.equal(await fresh.locator('.more-menu').isVisible(), false);
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('文字编辑纸按需放大、保留原稿与纯文本，仅在改好时点亮对应文字', async t => {
  const lines = Array.from({ length: 50 }, (_, i) => '• 第 ' + (i + 1) + ' 项\t核对这段计划的图稿、说明和排版。');
  const text = lines.slice(0, 6).join('\n');
  const { page, stage, note, errors } = await sketchBrowser(t, {
    kind: 'text', text, w: 428, h: 138, textColor: '#804832', highlight: true,
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    window.updates = [];
    document.addEventListener('animationstart', e => {
      if (e.animationName === 'sketch-ink-update') updates.push(e.target.parentNode.dataset.shapeId);
    });
  });
  const card = note.locator('.sketch-text-card'), field = card.locator('textarea');
  const open = async () => {
    const box = await stage.boundingBox();
    await page.mouse.dblclick(box.x + 126, box.y + 100);
    await field.waitFor({ state: 'visible' });
  };
  const fits = () => field.evaluate(el => el.scrollHeight <= el.clientHeight + 1);
  const ink = () => field.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.fontSize, style.color, style.textAlign];
  });
  assert.equal(await page.evaluate(() => canInstallUpdate()), true, '只把面板留在前台不阻止空闲安装');
  await open();
  assert.equal(await field.inputValue(), text);
  assert.equal(await fits(), true);
  assert.deepEqual(await ink(), ['15px', 'rgb(42, 36, 32)', 'left']);
  assert.ok((await card.boundingBox()).y >= (await stage.boundingBox()).y + 228);
  assert.equal(await note.locator('[data-shape-id="start"] .shape-text').isVisible(), true);
  await card.locator('[data-size="lg"]').click();
  await card.locator('.card-color-dot[data-color="#ffffff"]').click();
  assert.deepEqual(await ink(), ['15px', 'rgb(42, 36, 32)', 'left']);
  await page.keyboard.press('Escape');
  await open();
  await page.keyboard.press('Control+Enter');
  assert.deepEqual(await page.evaluate(() => [patches.length, updates]), [0, []]);
  await open();
  await field.fill(lines.slice(0, 20).join('\n'));
  assert.equal(await page.evaluate(() => canInstallUpdate()), false, '不能替用户提交编辑纸');
  assert.equal(await field.inputValue(), lines.slice(0, 20).join('\n'));
  assert.equal(await page.evaluate(() => patches.length), 0);
  assert.equal(await fits(), true);
  const centered = await card.boundingBox();
  assert.ok(Math.abs(centered.y + centered.height / 2 - 395) < 1);
  assert.ok(Math.abs(centered.x + centered.width / 2 - 550) < 1);
  await page.setViewportSize({ width: 720, height: 510 });
  await field.fill(lines.join('\n'));
  assert.equal(await fits(), false);
  const narrow = await card.boundingBox();
  assert.ok(narrow.x >= 10 && narrow.y >= 10 && narrow.x + narrow.width <= 710 && narrow.y + narrow.height <= 500);
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => patches.length === 1);
  assert.equal(await page.evaluate(() => canInstallUpdate()), true);
  assert.deepEqual(await page.evaluate(() => updates), ['start']);
  await open();
  assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.scrollTop]), [0, 0]);
  await page.keyboard.press('Control+End');
  await page.waitForFunction(() => document.querySelector('.sketch-card-textarea').scrollTop > 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => patches.length === 2);
  assert.equal(await page.evaluate(() => JSON.parse(paper.body).shapes[0].text), text);
  await page.setViewportSize({ width: 1100, height: 790 });
  await open();
  await field.fill(text + '已核对');
  const box = await stage.boundingBox();
  await page.mouse.click(box.x + 50, box.y + 120);
  await page.waitForFunction(() => patches.length === 3);
  assert.deepEqual(await page.evaluate(() => updates), ['start', 'start']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open();
  await field.fill(text);
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => patches.length === 4);
  assert.deepEqual(await page.evaluate(() => updates), ['start', 'start']);
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('涂鸦板 Ctrl 滚轮锚定原稿、左键平移，不打断文字、误选、落笔或占用撤销', async t => {
  const { page, stage, note, smaller, original, errors } = await sketchBrowser(t);
  // 在未激活的纸上滚动不抢焦点。用浏览器的 SVG 变换独立反算鼠标下的原稿点。
  const box = await stage.boundingBox();
  const x = box.x + 160, y = box.y + 130;
  const offsets = () => stage.evaluate(el => [el.scrollLeft, el.scrollTop]);
  const anchor = () => stage.evaluate((el, [x, y]) => {
    const matrix = el.querySelector('svg').getScreenCTM();
    const p = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    return [matrix.a, matrix.d, p.x, p.y];
  }, [x, y]);
  const pan = async (dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  const wheelTo = async (delta, percent) => {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(p => document.querySelector('.sketch-zoom').textContent === p + '%', percent, { timeout: 3000 });
  };
  await page.keyboard.down('Control');
  await wheelTo(-120, 110);
  const [sx, sy, px, py] = await anchor();
  assert.ok(Math.abs(sx - 1.1) < .001 && sx === sy && Math.hypot(px - 160, py - 130) < 1);
  assert.equal(await smaller.isVisible(), false);
  assert.deepEqual(await offsets(), [16, 13]);
  await pan(-24, -33);
  assert.deepEqual(await offsets(), [40, 46]);
  await pan(14, 12);
  assert.deepEqual(await offsets(), [26, 34]);
  assert.equal(await note.locator('.ui-hit-handle').count(), 0, '从图形上起拖不能误选');
  await page.keyboard.press('0');
  await page.keyboard.up('Control');
  assert.equal(await page.locator('.sketch-zoom').textContent(), '100%');
  assert.deepEqual(await note.boundingBox(), original);
  await stage.evaluate(el => el.scrollTo(0, 0));
  await page.mouse.dblclick(x, y);
  const field = note.locator('.sketch-card-textarea');
  await field.selectText();
  await page.keyboard.down('Control');
  await page.mouse.move(x + 220, y + 40);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => document.querySelector('.sketch-zoom').textContent === '110%');
  await page.mouse.down();
  await page.mouse.move(x + 220, y + 20);
  await page.mouse.up();
  await page.keyboard.up('Control');
  assert.deepEqual(await field.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 0, 10]);
  await page.keyboard.press('Escape');
  const pen = note.locator('.tool-item[data-tool="pen-fine"]');
  await pen.click();
  await page.keyboard.press('Control+0');
  await stage.evaluate(el => el.scrollTo(0, 0));
  await page.keyboard.down('Control');
  await wheelTo(-120, 110);
  await pan(-20, -30);
  assert.deepEqual(await offsets(), [36, 43]);
  assert.equal(await note.locator('.stroke-path').count(), 0);
  await pan(90, 90);
  await wheelTo(120, 100);
  assert.deepEqual(await offsets(), [0, 0], '原稿点不可达时停在纸边');
  await page.keyboard.up('Control');
  assert.deepEqual(await note.boundingBox(), original);
  assert.deepEqual(await page.evaluate(() => [patches.length, viewport.scrollTop]), [0, 0]);
  // 松开 Ctrl 后仍用原画笔。再次平移后一步撤销应直接去掉这一笔。
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 20, { steps: 4 });
  await page.mouse.up();
  assert.equal(await note.locator('.stroke-path').count(), 1);
  await page.keyboard.down('Control');
  await pan(0, -40);
  assert.deepEqual(await offsets(), [0, 40]);
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  assert.equal(await note.locator('.stroke-path').count(), 0);
  assert.deepEqual(errors, []);
});

test('面板边缘滚动上下对称，小屏缩窄触发区，低速和高速不随刷新率改变', () => {
  const source = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const rect = { left: 0, right: 1200, top: 120, bottom: 880, height: 760 };
  let top, next;
  const viewport = {
    getBoundingClientRect: () => rect, clientHeight: rect.height,
    get scrollTop() { return top; }, set scrollTop(value) { top = Math.round(value); },
  };
  const env = {
    state: { detached: [] }, viewport, board: { style: {}, offsetHeight: 6000 },
    requestAnimationFrame(fn) { next = fn; return 1; }, updateDraggedItem() {},
  };
  require('node:vm').runInNewContext(source.slice(source.indexOf('function dragScrollSpeed('), source.indexOf('function endGesture(')), env);
  const speed = (x, y, area, current = {}) => env.dragScrollSpeed(x, y, area, current);
  assert.equal(speed(200, 240, rect), 0);
  assert.equal(speed(200, 760, rect), 0);
  assert.equal(speed(200, 880, rect), 1520);
  const small = { ...rect, top: 0, bottom: 320, height: 320 };
  assert.equal(speed(200, 80, small), 0);
  assert.equal(speed(200, 40, small), -240);
  const moving = (direction, above, below) => ({ point: { direction }, paperEdges: { above, below } });
  assert.equal(speed(200, 550, rect, moving(1, 10, 270)), 570, '底边距底 60px，抓点仍距底 330px');
  assert.equal(speed(200, 450, rect, moving(-1, 270, 10)), -570, '从相纸下方抓起，上拖看纸顶');
  assert.equal(speed(200, 720, rect, moving(1, 10, 270)), 1520, '纸底越界也不超过两屏每秒');
  assert.equal(speed(200, 720, rect, moving(-1, 10, 270)), 0, '反向时不能继续向下');
  assert.equal(speed(200, 720, rect, moving(0, 10, 270)), 0, '横移时不启动');
  assert.equal(speed(-1, 720, rect, moving(1, 10, 270)), 0, '抓点离开窗口即停');
  assert.equal(speed(200, 500, rect, moving(1, 10, 2800)), 0, '超长板底在窗外，中间仍可微调');
  assert.ok(speed(200, 550, rect, moving(1, 10, 2800)) > 0);
  const compact = { ...rect, top: 0, height: 520, bottom: 520 };
  assert.ok(speed(200, 95, compact, moving(1, 10, 350)) > 0, '较小窗口中 360px 的板，底边离底 75px 即能触发');
  assert.equal(speed(200, 95, compact, moving(-1, 10, 350)), 0, '顶边离顶 85px，回拉不会误触另一端');
  const current = {};
  function move(dx, dy) {
    const direction = env.paperMoveDirection(current, dx, dy);
    current.point = { dx, dy, direction };
    return direction;
  }
  assert.equal(move(40, 2), 0);
  for (let y = 3; y <= 6; y++) assert.equal(move(40, y), y < 6 ? 0 : 1, '慢拖累积位移');
  assert.equal(move(40, 6), 1, '停在边缘持续滚动');
  assert.equal(move(40, 5), 0, '轻微反向先停');
  assert.equal(move(40, 1), -1);
  assert.equal(move(54, 0), 0, '改成横移停下');
  for (const distance of [0, 10, 60, 110, 119]) {
    const down = speed(200, rect.bottom - distance, rect);
    assert.ok(down > speed(200, rect.bottom - distance - 1, rect));
    assert.equal(speed(200, rect.top + distance, rect), -down);
    for (const hz of [30, 60, 144]) {
      top = 2000;
      env.gesture = { original: { y: 2100 }, paperEdges: { above: 10, below: 270 },
        point: { x: 200, y: rect.bottom - distance - 270, dy: 180, direction: 1 }, scrollTop: top };
      next = env.scrollWhileDragging;
      for (let frame = 0; frame <= hz; frame++) next(frame * 1000 / hz);
      assert.ok(Math.abs(top - 2000 - down) <= 1, `${hz}Hz 离边 ${distance}px，实滚 ${top - 2000}，预期 ${down}`);
    }
  }
});

if (process.argv.includes('--browser')) test('面板拖三种纸按纸底和纸顶滚动，超长板限高，横移、回拉和离开面板不误滚', async t => {
  const { page, errors } = await sketchBrowser(t);
  page.setDefaultTimeout(4000);
  const view = await page.locator('#viewport').boundingBox();
  const scroll = () => page.evaluate(() => viewport.scrollTop);
  async function stopped(reason, expected) {
    expected ??= await scroll();
    await page.evaluate(async () => {
      for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame);
    });
    assert.equal(await scroll(), expected, reason);
  }
  await page.evaluate(async () => {
    const sample = await doubearTown.get();
    const item = { formal: true, day: sample.today, x: 630, width: 280, height: 285, formatVersion: 1 };
    sample.items.push(
      { ...item, id: 'memo', kind: 'note', color: '#fff0ad', body: '清单', y: 2360 },
      { ...item, id: 'photo', kind: 'photo', srcRev: 1, y: 3350,
        placement: { rot: 0, size: 100, frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1 } },
      { ...item, id: 'tail', kind: 'note', color: '#fff0ad', body: '页尾', y: 5000 },
    );
    paper.y = 1870;
    doubearTown.readImage = async () => new URL('assets/sketch-icon.png', location.href).href;
    doubearTown.patch = change => {
      patches.push(change);
      Object.assign(sample.items.find(i => i.id === change.id), change);
      refresh();
    };
    refresh();
  });
  for (const [id, tall] of [['memo'], ['test-001'], ['photo'], ['test-001', true]]) {
    if (tall) await page.evaluate(() => { paper.height = 2400; refresh(); });
    const target = page.locator('[data-id="' + id + '"]');
    const initial = await target.evaluate(el => viewport.scrollTop = el.offsetTop - 65);
    if (id === 'test-001') await target.click({ position: { x: 41, y: 68 } });
    const box = await target.boundingBox();
    const grip = await target.locator(id === 'photo' ? '.photo-card-face' : ':scope > .grip').boundingBox();
    const x = Math.round(grip.x + grip.width / 2);
    const grab = Math.round(grip.y + (id === 'photo' ? grip.height * .55 : 12));
    const offset = grab - box.y;
    await page.mouse.move(x, grab);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => gesture?.id), id, '从上沿或照片正面抓起整张纸');
    await page.mouse.move(x + 30, grab);
    await stopped('纸顶已在上边缘，横向拖动不启动滚动', initial);
    const middle = view.y + (tall ? view.height / 2 : (view.height - box.height) / 2 + offset);
    await page.mouse.move(x, middle);
    await stopped('中间位置不滚动，不能拿长板越界的纸底直接触发', initial);

    // 普通纸先让底边抵达下方触发区，鼠标尚未接近窗口边缘。
    const down = view.y + (tall ? view.height * .62 : view.height - 75 - box.height + offset);
    assert.ok(view.y + view.height - down > 120);
    await page.mouse.move(x, down);
    await page.waitForFunction(start => viewport.scrollTop > start + 12, initial);
    await page.waitForFunction(start => viewport.scrollTop > start + 12, await scroll());
    assert.ok(Math.abs((await target.boundingBox()).y - down + offset) <= 3, id + ' 向下滚动时纸张应跟手');
    await page.mouse.move(x, down - 12);
    await stopped('小幅反向回拉时即使底边还在触发区也要停');

    const up = view.y + 74 + offset;
    if (id === 'photo') assert.ok(up - view.y > 120, '从相纸中下部拖动时应由纸顶触发');
    const beforeUp = await scroll();
    await page.mouse.move(x, up);
    await page.waitForFunction(start => viewport.scrollTop < start - 12, beforeUp);
    assert.ok(Math.abs((await target.boundingBox()).y - up + offset) <= 3, id + ' 向上滚动时纸张应跟手');
    await page.mouse.move(x, up + 12);
    await stopped('向下微调时不能继续向上滚');
    const resume = await scroll();
    await page.mouse.move(x, up);
    await page.waitForFunction(start => viewport.scrollTop < start - 12, resume);
    for (const y of [view.y - 5, middle]) {
      await page.mouse.move(x, y);
      await stopped('离开边缘应停止');
    }
    const end = await scroll();
    await page.mouse.up();
    await stopped('退回中间再松手不跳动', end);
    assert.equal(await page.evaluate(() => patches.at(-1).id), id);
  }
  // 小窗口里这张板仍能放下，抓点还在上方时，必须能由纸底向下滚。
  await page.setViewportSize({ width: 1100, height: 640 });
  const compact = await page.locator('#viewport').boundingBox();
  const start = await page.evaluate(() => {
    Object.assign(paper, { height: 360, y: 1870 });
    refresh();
    viewport.scrollTop = paper.y - 60;
    return viewport.scrollTop;
  });
  const grip = await page.locator('.is-sketch > .grip').boundingBox();
  const x = grip.x + grip.width / 2;
  const y = compact.y + compact.height - 40 - 360 + 12;
  await page.mouse.move(x, grip.y + 12);
  await page.mouse.down();
  await page.mouse.move(x, y);
  await page.waitForFunction(before => viewport.scrollTop > before + 12, start);
  await page.mouse.move(x, y - 10);
  await stopped('小窗轻微回拉不反向滚动');
  await page.mouse.up();
  assert.deepEqual(errors, []);
});

if (process.argv.includes('--browser')) test('涂鸦板缩放角可连续跨屏上下拉，板内独立滚动，最底下的字和把手可见', async t => {
  const { page, stage, note, smaller, original, body, errors } = await sketchBrowser(t);
  await note.click({ position: { x: 80, y: 80 } });
  assert.equal(await smaller.isVisible(), true);
  await smaller.click();
  await smaller.click();
  const small = await note.boundingBox();
  assert.deepEqual(small, original);
  assert.equal(await page.locator('.sketch-zoom').textContent(), '75%');
  assert.equal(await page.locator('.sketch-svg').evaluate(el => el.getBoundingClientRect().height), 15000);
  await page.mouse.move(small.x + 100, small.y + 90);
  await page.mouse.wheel(0, 240);
  await page.waitForFunction(() => document.querySelector('.sketch-stage').scrollTop > 0);
  assert.deepEqual(await note.boundingBox(), small);
  await page.evaluate(() => refresh());
  assert.deepEqual(await note.boundingBox(), small);
  await page.locator('.zoom-in').click();
  assert.equal(await page.locator('.sketch-zoom').textContent(), '90%');
  await page.locator('.sketch-zoom').click();
  assert.deepEqual(await note.boundingBox(), original);
  assert.equal(await page.evaluate(() => patches.length), 0);
  await stage.evaluate(el => { el.scrollTop = 0; });
  await page.mouse.move(small.x + 100, small.y + 90);
  await page.mouse.wheel(0, 1350);
  await page.waitForFunction(() => document.querySelector('.sketch-stage').scrollTop === 1350);
  assert.deepEqual(await page.evaluate(() => [paper.height, viewport.scrollTop]), [360, 0]);
  const drag = async (down, reached) => {
    const box = await page.locator('.is-sketch > .resize').boundingBox();
    const edge = await page.locator('#viewport').boundingBox();
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 10, edge.y + (down ? edge.height - 12 : 10), { steps: 5 });
    await page.waitForFunction(reached, null, { timeout: 5000 });
    await page.mouse.up();
  };
  await drag(true, () => gesture?.frameHeight > 1080);
  assert.equal(await stage.evaluate(el => el.scrollTop), 1350);
  await page.evaluate(() => {
    Object.assign(paper, { height: 19_620, y: 20_000 });
    refresh();
    viewport.scrollTop = viewport.scrollHeight;
  });
  await drag(true, () => gesture?.frameHeight === 20_000);
  assert.deepEqual(await page.evaluate(() => [paper.height, board.offsetHeight]), [20_000, 40_055]);
  const text = await page.locator('.sketch-stage text').filter({ hasText: 'Last line' }).first().boundingBox();
  assert.ok(text.y > 118 && text.y + text.height < 790);
  await drag(false, () => gesture?.frameHeight < 19_200);
  assert.deepEqual(await page.evaluate(() => [patches.length, paper.body]), [3, body]);
  assert.deepEqual(errors, []);
});

test('面板长涂鸦板拖出、调整浮窗和折起再展开，保留原来的外框高度', async t => {
  const h = setup(t);
  h.controller.show(true);
  const board = h.windows[0];
  const sketch = await h.add({ x: 20, y: 60, color: SKETCH_COLOR, height: 20_001 });
  assert.equal(sketch.height, 20_000);
  h.ipc.emit('town:drag-start', h.event(board), { id: sketch.id, x: 80, y: 14 });
  h.cursor({ x: 1500, y: 300 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const win = h.windows[1];
  assert.equal(win.bounds.height, 940 + 2 * FLOAT_PAD);
  win.emit('ready-to-show');
  h.ipc.emit('town:float-size', h.event(win), { id: sketch.id, width: 620, height: 360, done: true });
  assert.deepEqual(h.store.patches.at(-1), { id: sketch.id, next: { width: 620 }, fromFloat: true });
  for (const folded of [true, false]) h.ipc.emit('town:fold', h.event(win), { id: sketch.id, folded });
  assert.equal(win.bounds.height, 360 + 2 * FLOAT_PAD);
  h.ipc.emit('town:recall', h.event(board), sketch.id);
  await tickLater();
  assert.equal(h.store.floating(sketch.id).height, 20_000);
});

test('新抽空白板按横向 4:3 适配可用宽高，旧尺寸和显式画幅保持不变', async t => {
  const h = setup(t);
  h.controller.show(true);
  const board = h.windows[0];
  const add = size => h.add({ x: 40, y: 20, color: SKETCH_COLOR, ...size });
  const previous = await add({ width: 672, height: 716 });
  for (const [width, height, w, hgt] of [
    [1072, 800, 960, 720], [1072, 700, 880, 660], [620, 740, 620, 465],
    [460, 600, 460, 345], [620, 320, 460, 280],
  ]) {
    h.ipc.emit('town:viewport', h.event(board), { x: 64, y: 112, width, height, side: 64, scrollLeft: 0, scrollTop: 0 });
    const item = await add();
    assert.deepEqual([item.width, item.height], [w, hgt]);
  }
  const custom = await add({ width: 510, height: 1200 });
  assert.deepEqual([custom.width, custom.height], [510, 1200]);
  assert.deepEqual([previous.width, previous.height], [672, 716]);
  assert.equal(h.store.patches.length, 0);
});

test('草图纸有独立默认尺寸、宽高上限和 232×164 折起缩略卡', async (t) => {
  const h = setup(t);
  h.controller.show(true);
  const sketch = await h.add({ x: 80, y: 60, color: SKETCH_COLOR });
  assert.equal(sketch.width, 960);
  assert.equal(sketch.height, 720);

  const regular = await h.add({ x: 100, y: 80, color: COLORS[0], width: 1080, height: 940 });
  assert.equal(regular.width, 760);

  h.ipc.emit('town:patch', h.event(h.windows[0]), { id: sketch.id, width: 1080 });
  h.ipc.emit('town:drag-start', h.event(h.windows[0]), { id: sketch.id, x: 900, y: 14 });
  h.cursor({ x: 1500, y: 300 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const floatWin = h.windows[1];
  assert.ok(floatWin, '草图纸拖出小镇打开浮窗');
  assert.equal(floatWin.bounds.x + FLOAT_PAD + 900, 1500, '宽草图从右侧拖出也跟住抓点');
  floatWin.emit('ready-to-show');

  h.ipc.emit('town:float-size', h.event(floatWin), { id: sketch.id, width: 1200, height: 940, done: true });
  assert.deepEqual(h.store.patches.at(-1), { id: sketch.id, next: { width: 1080, height: 940 }, fromFloat: true });

  h.ipc.emit('town:fold', h.event(floatWin), { id: sketch.id, folded: true, width: 232, height: 164 });
  assert.deepEqual({ w: floatWin.bounds.width, h: floatWin.bounds.height }, { w: 232 + 24, h: 164 + 24 });
});

test('单机版未配 AI 时拦截知识库并同步浮窗状态；清空 AI 自动关闭知识库；当天不展示总结卡且隐藏打星入口', async (t) => {
  let ready = false;
  const h = setup(t, { extra: { solo: true, hasModel: () => ready } });
  h.controller.show(true);
  const board = h.windows[0];
  const note = await h.add({ x: 80, y: 60, color: COLORS[0] });
  const floatWin = await pullNote(h);

  const boardStateOff = await h.get(board);
  const floatStateOff = await h.get(floatWin);
  assert.equal(boardStateOff.solo, true);
  assert.equal(boardStateOff.aiReady, false);
  assert.equal(floatStateOff.solo, true);
  assert.equal(floatStateOff.aiReady, false);

  h.controller.openKb();
  h.ipc.emit('town:open-kb', h.event(board), { x: 40, y: 40 });
  assert.equal(h.windows.length, 2, '单机未配 AI 时不开知识库窗口');

  ready = true;
  h.controller.refreshBoard();
  assert.equal((await h.get(board)).aiReady, true);
  assert.equal((await h.get(floatWin)).aiReady, true);
  h.controller.openKb();
  assert.equal(h.windows.length, 3, '单机配好 AI 后可以打开知识库');
  const kbWin = h.windows[2];

  ready = false;
  h.controller.refreshBoard();
  assert.ok(kbWin.isDestroyed(), '单机清空 AI 后自动关闭已打开的知识库窗口');

  const kitJs = fs.readFileSync(path.join(__dirname, 'town-kit.js'), 'utf8');
  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const reviewJs = fs.readFileSync(path.join(__dirname, 'town-review.js'), 'utf8');
  const editorJs = fs.readFileSync(path.join(__dirname, 'note-editor.js'), 'utf8');
  const writeJs = fs.readFileSync(path.join(__dirname, 'note-editor', 'write.js'), 'utf8');
  assert.match(kitJs, /kitBox\.hidden\s*=\s*!isHistory\(\)\s*\|\|/, '今天和单机未配 AI 都隐藏整理盒子');
  assert.match(reviewJs, /if \(!date \|\| !isHistory\(\) \|\| !kbVisible\(\)\) return;/, '当天或单机未配 AI 禁止打开总结卡');
  assert.match(townJs, /shelfKb\.hidden\s*=\s*!next\.accountEditable\s*\|\|\s*!kbVisible\(next\)/, '单机未配 AI 隐藏知识库图标');
  assert.match(townJs, /function starEntry\(item, entries\)\s*\{\s*if \(!kbVisible\(\)\) return;/, '单机未配 AI 隐藏「⋯」里的搬进知识库');
  assert.match(townJs, /allowStar:\s*\(\)\s*=>\s*kbVisible\(\)/, '便签编辑器同步控制打星菜单');
  assert.match(editorJs, /allowStar:\s*\(\)\s*=>\s*\(allowStar \? !!allowStar\(\) : true\)/, '编辑器暴露 allowStar');
  assert.match(writeJs, /act === 'star' && app\.state\.allowStar && !app\.state\.allowStar\(\)/, '右键和斜杠菜单同步隐藏打星');
});

test('便利贴与涂鸦板纸面标记：菜单仅今天/浮窗显示，单机未配 AI 隐藏不加入整理，左上角贴纸排统一动效且涂鸦板避让标题', () => {
  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const sketchJs = fs.readFileSync(path.join(__dirname, 'town-sketch.js'), 'utf8');
  const sketchCss = fs.readFileSync(path.join(__dirname, 'town-sketch.css'), 'utf8');
  const editorJs = fs.readFileSync(path.join(__dirname, 'note-editor.js'), 'utf8');
  const writeJs = fs.readFileSync(path.join(__dirname, 'note-editor', 'write.js'), 'utf8');
  const townCss = fs.readFileSync(path.join(__dirname, 'town.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');

  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'carry-sticker.svg')), '存在 A1 晴蓝小图钉贴纸');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'skip-review-sticker.svg')), '存在 B1 整理盒✕贴纸');
  assert.match(townJs, /function flagEntries\(item, entries\)\s*\{\s*if \(isHistory\(\)\) return;/, '历史页不显示标记开关');
  assert.match(townJs, /if \(kbVisible\(\)\)\s*\{\s*const skipping = !!instance\.skipReview;/, '单机未配 AI 隐藏不加入整理');
  assert.match(townJs, /autoCarry:\s*'<g/, '注册 A1 autoCarry 图标');
  assert.match(townJs, /unautoCarry:\s*'<g/, '注册 unautoCarry 红斜线取消图标');
  assert.match(townJs, /skipReview:\s*'<path/, '注册 B1 skipReview 整理盒✕图标');
  assert.match(townJs, /unskipReview:\s*'<path/, '注册 unskipReview 干净整理盒图标');
  assert.match(townJs, /carrying \? actionWord\('stop'\) : actionWord\('carry'\)/, '菜单文案改为自动带到明天 / 不用带到明天');
  assert.doesNotMatch(townJs, /自动带到今天/, '不再出现歧义文案自动带到今天');
  assert.match(townJs, /syncNoteStickers\(node, item\);/, '渲染时同步左上角贴纸排');
  assert.doesNotMatch(townCss, /menu-item\.is-active/, '菜单取消态去掉底色和 ✓');
  assert.match(themeCss, /\.note\.is-detached > \.note-stickers,\s*\n\[data-looseleaf="board"\]\.is-folded \.note > \.note-stickers \{ display: none; \}/, '抽离与折叠时隐藏贴纸排');
  assert.match(themeCss, /\.note \.note-sticker\.is-fresh \{ animation: star-stick/, '三枚贴纸复用 star-stick 落纸动效');
  assert.match(sketchCss, /\.note\.is-sketch\[data-sticker-count="3"\] \.sketch-title-corner \{ left: 90px; max-width: calc\(50% - 116px\); \}/, '三枚贴纸时标题右移，并给中央拖动把手留出空间');
  assert.match(sketchJs, /setAutoCarry\(on\)/, '涂鸦板暴露 setAutoCarry');
  assert.match(sketchJs, /setSkipReview\(on\)/, '涂鸦板暴露 setSkipReview');
  assert.match(editorJs, /setAutoCarry\(on\)/, '便签编辑器暴露 setAutoCarry');
  assert.match(editorJs, /setSkipReview\(on\)/, '便签编辑器暴露 setSkipReview');
  assert.match(writeJs, /if \(autoCarry\) marks\.autoCarry = true;/, '序列化保留 autoCarry');
  assert.match(writeJs, /if \(skipReview\) marks\.skipReview = true;/, '序列化保留 skipReview');
});

test('桌面浮窗撕掉接线：普通贴与涂鸦板可撕，饮品一排不可撕，纸屑期仅纸屑堆接收鼠标且白纸屑有轮廓', () => {
  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const townCss = fs.readFileSync(path.join(__dirname, 'town.css'), 'utf8');
  const bootJs = fs.readFileSync(path.join(__dirname, 'town-boot.js'), 'utf8');

  assert.match(townJs, /templateSave:\s*'<path/, '注册 templateSave 收藏模板图标');
  assert.match(townJs, /entries\.push\(\['templateSave', actionWord\('favorite'\)/, '收藏为模板不再复用黄星');
  assert.match(townCss, /\.note \{[^}]*isolation: isolate;/, '每张纸独立层叠上下文防止贴纸穿透');
  assert.match(townJs, /if \(isDrink\(item\)\)\s*\{\s*if \(!floatId && !isHistory\(\)\) entries\.push\(\['tear'/, '饮品浮窗不显示撕掉');
  assert.match(townJs, /if \(!isHistory\(\)\) entries\.push\(\['tear', actionWord\('tear'\), \(\) => tearAway\(item\.id\), 'tear'\]\);/, '涂鸦板浮窗显示撕掉');
  assert.match(townJs, /if \(!floatId \|\| \(item\.kind === 'note' && !tape\)\) entries\.push\(\['tear', actionWord\('tear'\), \(\) => tearAway\(item\.id\), 'tear'\]\);/, '普通便利贴浮窗显示撕掉');
  assert.match(townJs, /is-sketch-pile/, '涂鸦板纸屑加辨识类');
  const undoPile = bootJs.indexOf('mendTorn(floatId)');
  assert.ok(undoPile >= 0 && undoPile < bootJs.indexOf('?.handleKey(event)'), '浮窗优先撤销整张撕掉，再考虑涂鸦笔迹');
  assert.match(townJs, /window\.syncFloatPass\?\.\(true\)/, '撕开时立刻切换浮窗穿透');
  assert.match(townCss, /\.tear-pile\.is-sketch-pile i \{/, '白纸屑带暖棕轮廓阴影');
  assert.match(bootJs, /if \(torn\.size\)\s*\{[\s\S]*?\.tear-pile/, '纸屑撤销期仅纸屑堆接收点击');
});

test('收藏模板：拍立得飞卡进模板按钮并播缩放 +1 自动清理，我的模板页签常驻数量', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const assistJs = fs.readFileSync(path.join(__dirname, 'town-sketch-assist.js'), 'utf8');
  const assistCss = fs.readFileSync(path.join(__dirname, 'town-sketch-assist.css'), 'utf8');

  assert.match(html, /data-page="mine"[^>]*><span data-msg="doodle\.tabMine">我的模板<\/span><span class="template-mine-count" hidden><\/span><\/button>/, '我的模板页签带常驻数字容器');
  assert.match(assistJs, /function syncMineCount\(/, '统一同步我的模板数量');
  assert.match(assistJs, /function celebrateFavorite\(/, '收藏成功播放拍立得飞入与 +1');
  assert.match(assistJs, /template-fly-card/, '创建飞入小照片卡片');
  assert.match(assistJs, /template-plus-one/, '创建美观 +1 纸丸');
  assert.match(assistJs, /flyer\.remove\(\)/, '飞入完成后自动清理照片节点');
  assert.match(assistJs, /badge\.remove\(\)/, '+1 结束后自动清理节点');
  assert.match(assistJs, /calm\.matches/, '尊重系统减少动画');
  assert.match(assistCss, /\.template-mine-count \{/, '定义我的模板数量徽标样式');
  assert.match(assistCss, /\.template-fly-card \{/, '定义拍立得飞卡样式');
  assert.match(assistCss, /\.template-plus-one \{/, '定义 +1 纸丸样式');
  assert.doesNotMatch(assistCss, /#f2a7b5/i, '非熊处不使用熊口袋粉');
});

test('R2：渲染进程崩溃不再死等 1.5s 锁死退出，且回报 crashed；跨日前置 flush 收妥浮窗编辑与待删纸条', async t => {
  let beforeRollover = null;
  const store = fakeStore();
  store.setBeforeDayRollover = (fn) => { beforeRollover = fn; };
  const h = setup(t, { store });
  h.controller.show();
  const board = h.windows[0];
  await h.get(board);

  const { id } = await h.add({ body: '浮窗待保存' });
  const floatWin = await pullNote(h);
  await h.get(floatWin);

  // 让活着的 board 正常回执 flush-ready
  const origBoardSend = board.webContents.send;
  let answerBoard = true;
  board.webContents.send = (channel, ...args) => {
    origBoardSend(channel, ...args);
    if (channel === 'town:flush-request' && answerBoard) {
      setImmediate(() => h.ipc.emit('town:flush-ready', h.event(board), args[0], true));
    }
  };

  // 1) 渲染崩溃时立即完结 flush，不等待 1.5s，且标记 crashed: true
  const start = Date.now();
  floatWin.webContents.isCrashed = () => true;
  const flushedCrash = await h.controller.flush([board, floatWin]);
  const elapsed = Date.now() - start;
  assert.equal(flushedCrash.ok, true);
  assert.equal(flushedCrash.crashed, true);
  assert.ok(elapsed < 500, `崩溃窗口 flush 不应等待超时，实际 ${elapsed}ms`);

  // 2) render-process-gone 事件应释放正在等待的 flush 请求
  answerBoard = false;
  const pendingBoardFlush = h.controller.flush([board]);
  await tickLater();
  board.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  const released = await pendingBoardFlush;
  assert.equal(released.ok, true);
  assert.equal(released.crashed, true);

  // 3) 跨日收口钩子拒绝跨账号与过期日期，允许同日执行 flush
  assert.equal((await beforeRollover({ owner: 'u-bob', fromDate: '2000-01-01', accountName: 'bob' })).ok, false);
  const okRollover = await beforeRollover({ owner: 'u-alice', fromDate: store.state.today, accountName: '' });
  assert.equal(okRollover.ok, true);

  // 4) 迟到/重复删除已删项不报错，越权历史日删除仍被拒
  const floatId = store.items.find(row => row.id !== id).id;
  h.ipc.emit('town:remove', h.event(floatWin), floatId);
  assert.deepEqual(store.removed, [floatId]);
  h.ipc.emit('town:remove', h.event(floatWin), floatId);
  assert.deepEqual(store.removed, [floatId], '重复删除应幂等忽略');
});

test('R2返工：同一窗口渲染崩溃恢复并重新就绪后必须重新执行保存与关闭检查', async t => {
  const store = fakeStore();
  const h = setup(t, { store });
  h.controller.show();
  const board = h.windows[0];
  board.emit('ready-to-show');
  await h.get(board);
  await h.add({ body: '浮窗恢复检查' });
  const floatWin = await pullNote(h);
  await h.get(floatWin);

  for (const win of [board, floatWin]) {
    let flushRequests = 0;
    let replyMode = 'false'; // 'false' | 'true'
    const origSend = win.webContents.send;
    win.webContents.send = (channel, ...args) => {
      origSend(channel, ...args);
      if (channel === 'town:flush-request') {
        flushRequests++;
        const ready = replyMode === 'true';
        setImmediate(() => h.ipc.emit('town:flush-ready', h.event(win), args[0], ready));
      }
    };

    // 1) 首次崩溃：立即放行并回报 crashed: true
    win.webContents.isCrashed = () => true;
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    const crashedFirst = await h.controller.flush([win]);
    assert.equal(crashedFirst.ok, true);
    assert.equal(crashedFirst.crashed, true);

    // 2) 同一窗口恢复并重新就绪：crashed 标志必须清除，不得再跳过 flush
    win.webContents.isCrashed = () => false;
    win.webContents.emit('did-finish-load');
    await h.get(win);

    replyMode = 'false';
    const blocked = await h.controller.flush([win]);
    assert.equal(flushRequests, 1, '恢复后必须重新发送 town:flush-request');
    assert.equal(blocked.ok, false, '恢复后渲染进程拒绝关闭时必须阻断退出');

    replyMode = 'true';
    const allowed = await h.controller.flush([win]);
    assert.equal(flushRequests, 2);
    assert.equal(allowed.ok, true);
    assert.ok(!allowed.crashed, '恢复后正常 flush 不应再标记 crashed');

    // 3) 再次崩溃仍能立即放行退出
    win.webContents.isCrashed = () => true;
    win.webContents.emit('render-process-gone', {}, { reason: 'killed' });
    const crashedAgain = await h.controller.flush([win]);
    assert.equal(crashedAgain.ok, true);
    assert.equal(crashedAgain.crashed, true);
  }
});

test('R2：shutdownAll 核心落盘通过后，后续非核心清理抛错仍继续退出；落盘失败仍阻断退出', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(mainSrc, /const logCleanup = \(label, error\) =>/);
  assert.match(mainSrc, /try \{ await desktopTray\?\.stop\(\); \} catch/);
  assert.match(mainSrc, /try \{ await updater\?\.installOnQuit\(\); \} catch/);
  assert.match(mainSrc, /if \(soloCheck \|\| \(town && !town\.isVisible\(\)\)\) town\?\.show\(true\);/);
});

test('面板首开先转身再建窗，只补尚未走完的时间。重复打开、首帧前取消和收回中重开', async t => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const reactions = [];
  const h = setup(t, { pet: { bounds: () => ({ x: 35, y: 50, width: 90, height: 110 }),
    react: (kind, action) => reactions.push([kind, action, h.windows.length]) } });
  h.controller.show(true);
  const board = h.windows[0];
  const latest = () => board.webContents.sent.filter(([name]) => name === 'town:motion').at(-1)?.[1];
  h.controller.show(true);
  assert.deepEqual(reactions, [['board', 'open', 0]]);
  assert.equal(h.controller.isVisible(), true);
  assert.equal(board.visible, false);
  assert.equal(latest(), undefined);
  now += 300;
  board.emit('ready-to-show');
  assert.equal(board.visible, true);
  assert.equal(latest().delay, 0);
  assert.equal(latest().sentAt - latest().startedAt, 300);
  h.controller.show(true);
  assert.equal(reactions.length, 1);
  const closing = h.controller.show(false);
  await tickLater();
  assert.equal(latest().kind, 'close');
  h.controller.show(true);
  await closing;
  assert.equal(latest().interrupted, true);
  assert.equal(latest().delay, 0);
  assert.equal(board.visible, true);
  board.destroy();
  h.controller.show(true);
  const second = h.windows.at(-1);
  await h.controller.show(false);
  second.emit('ready-to-show');
  assert.equal(second.visible, false);
  assert.equal(h.controller.isVisible(), false);
  h.controller.show(true);
  assert.equal(second.visible, true);
  assert.equal(h.windows.length, 2);
  second.destroy();
  h.controller.show(true);
  const third = h.windows.at(-1);
  now += 90;
  third.emit('ready-to-show');
  const duration = require('./fx-layer.cjs').readFeel().window.openDelayMs;
  assert.equal(third.webContents.sent.find(([name]) => name === 'town:motion')[1].delay, Math.max(0, duration - 90));
});

test('仅可见面板重新加载时接续纸面，退出登录主动重置画面', t => {
  const h = setup(t);
  h.controller.show(true);
  const board = h.windows[0];
  const motions = () => board.webContents.sent.filter(([ch]) => ch === 'town:motion').map(([, event]) => event.kind);
  board.emit('ready-to-show');
  board.webContents.emit('did-finish-load');
  assert.deepEqual(motions(), ['open']);
  board.webContents.emit('did-finish-load');
  assert.deepEqual(motions(), ['open', 'resume']);
  h.controller.stop();
  board.webContents.emit('did-finish-load');
  assert.deepEqual(motions(), ['open', 'resume', 'reset']);
  assert.equal(board.visible, false);
});

test('未就绪面板取消、重开和退出登录的最终意图约束迟到首帧', async t => {
  const h = setup(t);
  h.controller.show(true);
  const first = h.windows[0];
  await h.controller.show(false);
  h.controller.show(true);
  assert.equal(h.windows.length, 1);
  first.emit('ready-to-show');
  assert.equal(first.isVisible(), true);
  first.destroy();
  h.controller.show(true);
  const second = h.windows[1];
  h.controller.stop();
  second.emit('ready-to-show');
  assert.equal(second.isVisible(), false);
  second.destroy();
  h.controller.show(true);
  const third = h.windows[2];
  third.destroy();
  h.controller.show(true);
  third.emit('ready-to-show');
  assert.equal(h.windows[3].visible, false);
});

test('保存和缩回中连续收起共用一次结果，拒绝保存不隐藏，再次关窗仍实际 hide', async t => {
  const h = setup(t);
  h.controller.show();
  const win = h.windows[0];
  win.emit('ready-to-show');
  await h.get(win);
  const requests = () => win.webContents.sent.filter(([name]) => name === 'town:flush-request');
  const reply = ok => h.ipc.emit('town:flush-ready', h.event(win), requests().at(-1)[1], ok);
  const first = h.controller.show(false);
  assert.equal(h.controller.show(false), first);
  assert.equal(requests().length, 1);
  assert.equal(h.controller.isVisible(), false);
  reply(false);
  assert.equal((await first).ok, false);
  assert.equal(h.controller.isVisible(), true);
  const again = h.controller.show(false);
  reply(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(win.webContents.sent.at(-1)[1].kind, 'close');
  assert.equal(h.controller.show(false), again);
  assert.equal(requests().length, 2);
  assert.equal((await again).ok, true);
  assert.equal(win.visible, false);
});

test('R5：快速开关小镇不被迟到 flush 隐藏；连续切日丢弃过期 view 请求；撕掉先 blur 防劫持 Ctrl+Z', async t => {
  const store = fakeStore();
  let resolveFirstFlush = null;
  let flushCount = 0;
  store.flush = () => {
    flushCount += 1;
    if (flushCount === 1) return new Promise(r => { resolveFirstFlush = () => r({ ok: true }); });
    return Promise.resolve({ ok: true });
  };
  const h = setup(t, { store });
  h.controller.show(true);
  const board = h.windows[0];
  board.emit('ready-to-show');
  await h.get(board);
  const origSend = board.webContents.send;
  const motions = [];
  board.webContents.send = (ch, ...args) => {
    origSend(ch, ...args);
    if (ch === 'town:motion') motions.push(args[0].kind);
    if (ch === 'town:flush-request') setImmediate(() => h.ipc.emit('town:flush-ready', h.event(board), args[0], true));
  };

  // 快速关闭 → 立刻重开 → 迟到 flush 结束不得发 close 或隐藏窗口
  const hideP = h.controller.show(false);
  await tickLater();
  assert.equal(typeof resolveFirstFlush, 'function');
  assert.equal(h.controller.show(false), hideP);
  h.controller.show(true);
  resolveFirstFlush();
  await hideP;
  assert.equal(board.isVisible(), true);
  assert.equal(motions.includes('close'), false);

  // 连续切日 A（慢）→ B（快），最终停在 B
  let releaseA = null;
  const origView = store.view;
  const seenViews = [];
  store.view = async (date) => {
    seenViews.push(date);
    // 与 notes-local.switchDate 同序：先选日期，再等该日数据。迟到的回执不能再推一轮画面。
    origView(date);
    if (date === '2026-11-01') await new Promise(r => { releaseA = r; });
  };
  h.ipc.emit('town:view', h.event(board), '2026-11-01');
  await tickLater();
  h.ipc.emit('town:view', h.event(board), '2026-11-02');
  await tickLater();
  assert.deepEqual(seenViews, ['2026-11-01', '2026-11-02']);
  const sent = board.webContents.sent.length;
  releaseA();
  await tickLater();
  assert.equal(board.webContents.sent.length, sent);
  assert.equal(store.state.viewDate, '2026-11-02');

  // 验证源码守卫：motionSeq / foldSeq / lostpointercapture / tearAway blur
  const openingJs = fs.readFileSync(path.join(__dirname, 'town-opening.js'), 'utf8');
  const floatJs = fs.readFileSync(path.join(__dirname, 'town-float.js'), 'utf8');
  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  assert.match(openingJs, /motionSeq/);
  assert.match(floatJs, /foldSeq/);
  assert.match(floatJs, /lostpointercapture/);
  assert.match(townJs, /node\.contains\(document\.activeElement\)\) document\.activeElement\.blur\(\)/);
});

test('P3：隐藏画板期间停发重复 town:state，活着的浮窗仍收更新；重新显示立刻拿到最新状态', async t => {
  const store = fakeStore();
  await store.add({ color: '#fff3a8', body: '初始正文' });
  const h = setup(t, { store });
  h.controller.show(true);
  const board = h.windows[0];
  board.emit('ready-to-show');
  await h.get(board);
  // 模拟准备就绪后正常关闭隐藏
  board.webContents.send = ((orig) => (ch, ...args) => {
    orig(ch, ...args);
    if (ch === 'town:flush-request') setImmediate(() => h.ipc.emit('town:flush-ready', h.event(board), args[0], true));
  })(board.webContents.send);
  const boardStates = () => board.webContents.sent.filter(([ch]) => ch === 'town:state').length;

  // 拆出一张桌面贴浮窗
  h.ipc.emit('town:drag-start', h.event(board), { id: store.items[0].id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 500 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const floatWin = h.windows.at(-1);
  assert.ok(floatWin && floatWin !== board);
  floatWin.emit('ready-to-show');
  h.fx.settle();
  await tickLater();
  const floatStates = () => floatWin.webContents.sent.filter(([ch]) => ch === 'town:state').length;

  // 隐藏画板（模拟收起）
  await h.controller.show(false);
  assert.equal(board.isVisible(), false);
  const beforeBoard = boardStates();
  const beforeFloat = floatStates();

  // 隐藏期间连续触发 3 次状态广播（模拟 20s 周期同步）
  store.items[0].body = '更新1'; store.publish({});
  store.items[0].body = '更新2'; store.publish({});
  store.items[0].body = '更新3'; store.publish({});

  assert.equal(boardStates(), beforeBoard, '隐藏画板期间不得推送重复 town:state');
  assert.equal(floatStates(), beforeFloat + 3, '浮窗更新绝不得因画板隐藏而暂停');

  // 重新显示画板，立刻收到最新状态
  h.controller.show(true);
  assert.ok(boardStates() > beforeBoard);
  const latestBoardState = board.webContents.sent.filter(([ch]) => ch === 'town:state').at(-1)[1];
  assert.equal(latestBoardState.items[0].body, '更新3');
});

test('P3：LRU 相纸缓存按 (host, account) 隔离、字节预算封顶、限并发、删图/退出/切号即清、回访零重读', async () => {
  const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
  let reads = 0;
  let active = 0;
  let maxActive = 0;
  const payload = 'data:image/png;base64,' + 'A'.repeat(1000);
  const payloadBytes = Buffer.byteLength(payload, 'utf8');
  const makeAsset = (id, day) => ({
    assetId: id, noteId: null, workDate: day, name: `${id}.png`, deleted: false, rowVersion: 1,
    placement: { x: 0, y: 0, width: 100, height: 100, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' },
    status: 'saved',
  });
  let state = {
    user: { id: 'u-a', name: 'Alice' },
    templateScope: 'host-1',
    needsLogin: false,
    today: '2026-11-12',
    viewDate: '2026-11-12',
    editable: true,
    notes: [],
    assets: ['a1', 'a2', 'a3', 'a4', 'a5'].map(id => makeAsset(id, '2026-11-12')),
    history: [{ date: '2026-11-11', count: 1 }],
  };
  const listeners = new Set();
  const slowResolvers = [];
  const emitState = (next) => { for (const fn of listeners) fn(next); };
  const fakeNotes = {
    snapshot: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    start: async () => {},
    switchDate: async (d) => {
      state = {
        ...state, viewDate: d,
        assets: d === '2026-11-12'
          ? ['a1', 'a2', 'a3', 'a4', 'a5'].map(id => makeAsset(id, d))
          : [makeAsset('b1', d)],
      };
      emitState(state);
    },
    readAssetDataUrl: async (id) => {
      reads++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 8));
      if (id === 'slow-1') await new Promise(r => slowResolvers.push(r));
      active--;
      return payload;
    },
    photoWall: async (action, data) => ({ status: 200, data: { ok: true, action, ...data } }),
    saveAssetPatch: async () => ({ ok: true }),
    flush: async () => ({ ok: true, unsaved: [] }),
  };

  // 总预算放 6 张（可容纳 A 日 5 张 + B 日 1 张）
  const adapter = createStickyNotesAdapter({ notes: fakeNotes, maxCacheBytes: payloadBytes * 6, assetConcurrency: 3 });
  emitState(state);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(reads, 5, '首次打开 5 图日读 5 次');
  assert.ok(maxActive <= 3 && maxActive >= 2, `并发应受上限 3 约束且并行加速，实际=${maxActive}`);

  // 翻去 B 日再翻回 A 日：A 日 5 张全部命中缓存，0 次重读
  await adapter.view('2026-11-11');
  await new Promise(r => setTimeout(r, 40));
  assert.equal(reads, 6);
  await adapter.view('2026-11-12');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(reads, 6, '回访 5 图日应 0 次重复读取');
  assert.ok(adapter.snapshot().items.every(it => adapter.displayedPhoto(it.id, it.srcRev) === payload));

  // 永久删除立即逐出缓存
  await adapter.photoWall('purge', { assetId: 'a1' });
  assert.equal(adapter.cacheStats().entries, 5);

  // 字节预算封顶测试：预算仅容 2 张
  const tight = createStickyNotesAdapter({ notes: fakeNotes, maxCacheBytes: payloadBytes * 2, assetConcurrency: 2 });
  tight.assetUrl('a1'); tight.assetUrl('a2'); tight.assetUrl('a3');
  await new Promise(r => setTimeout(r, 60));
  assert.ok(tight.cacheStats().bytes <= payloadBytes * 2, '缓存总字节绝不能超过预算');

  // 切主机（templateScope 变）和切号立即清空，并丢弃迟到回执
  state = { ...state, assets: [makeAsset('slow-1', '2026-11-12')] };
  emitState(state);
  const lateP = adapter.assetUrl('slow-1');
  await new Promise(r => setTimeout(r, 20));
  state = { ...state, templateScope: 'host-2', user: { id: 'u-a', name: 'Alice' }, assets: [] };
  emitState(state);
  assert.equal(adapter.cacheStats().entries, 0, '切主机必须清空缓存');
  while (slowResolvers.length) slowResolvers.shift()();
  assert.equal(await lateP, '', '切主机后迟到回执必须丢弃');

  // 退出登录清空缓存
  state = { ...state, user: null, needsLogin: true, assets: [] };
  emitState(state);
  assert.equal(adapter.cacheStats().entries, 0);
  assert.equal(adapter.cacheStats().bytes, 0);
});

test('相纸先到先显示，慢图不拦首屏，同批合并通知且离页不再回填', async () => {
  const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
  const day = '2026-12-21';
  const assets = ['first', 'second', 'slow'].map(assetId => ({ assetId, workDate: day, placement: {} }));
  const state = { today: day, viewDate: day, user: { id: 'a' }, notes: [], assets };
  const incoming = [], slow = Promise.withResolvers();
  let emit;
  const url = 'data:image/png;base64,dGVzdA==';
  const store = createStickyNotesAdapter({ notes: {
    snapshot: () => state,
    subscribe: fn => { emit = fn; },
    readAssetDataUrl: async id => id === 'slow' ? slow.promise : url,
  } });
  store.subscribe(s => incoming.push(s.items.filter(i => i.srcRev).map(i => i.id)));
  emit(state);
  await store.assetUrl('second');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(incoming, [[], ['first', 'second']]);
  assert.equal(store.cacheStats().entries, 2);
  const late = store.assetUrl('slow');
  emit({ ...state, viewDate: '2026-12-20', assets: [] });
  slow.resolve(url);
  assert.equal(await late, '');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(incoming, [[], ['first', 'second'], []]);
  assert.equal(store.cacheStats().entries, 2);
});

test('画板只通知原图已就绪，编辑不重传；重载仍可读，切号同编号与移出画板立即失效', async t => {
  const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
  const day = '2026-12-21';
  const photo = { assetId: 'shared', workDate: day, placement: { labelText: '' }, rowVersion: 1 };
  const state = { today: day, viewDate: day, user: { id: 'a', name: 'A' }, templateScope: 'one',
    editable: true, notes: [], assets: [photo] };
  let emit;
  let reads = 0;
  const url = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024);
  const store = createStickyNotesAdapter({ notes: {
    snapshot: () => state,
    subscribe: listener => { emit = listener; },
    readAssetDataUrl: async () => { reads++; return url; },
    flush: async () => ({ ok: true, unsaved: [] }),
  } });
  const h = setup(t, { store });
  h.controller.show(true);
  const board = h.windows[0];
  board.emit('ready-to-show');
  const fetch = h.handlers.get('town:read-image');
  const read = rev => fetch(h.event(board), 'shared', null, rev);
  emit(state);
  await store.assetUrl('shared');
  const first = await h.get(board);
  const rev = first.items[0].srcRev;
  assert.ok(rev > 0);
  assert.ok(JSON.stringify(first).length < 3000);
  assert.equal(await read(rev), url);
  assert.equal(await fetch({ ...h.event(board), senderFrame: {} }, 'shared', null, rev), '');
  for (let i = 1; i <= 10; i++) {
    photo.placement.labelText = '改备注' + i;
    photo.rowVersion++;
    emit(state);
    const next = board.webContents.sent.filter(([name]) => name === 'town:state').at(-1)[1];
    assert.ok(JSON.stringify(next).length < 3000);
    assert.equal(next.items[0].srcRev, rev);
    assert.equal(next.items[0].placement.labelText, photo.placement.labelText);
  }
  assert.equal(await read((await h.get(board)).items[0].srcRev), url);
  assert.equal(reads, 1);
  emit({ ...state, templateScope: 'two' });
  await store.assetUrl('shared');
  const current = (await h.get(board)).items[0].srcRev;
  assert.notEqual(current, rev);
  assert.equal(await read(rev), '');
  assert.equal(await read(current), url);
  const other = { ...state, templateScope: 'two', viewDate: '2026-12-20', assets: [{ ...photo, workDate: '2026-12-20' }] };
  emit(other);
  assert.equal(await read(current), '');
  await store.assetUrl('shared');
  const history = (await h.get(board)).items[0].srcRev;
  assert.notEqual(history, current);
  assert.equal(await read(history), url);
  emit({ ...other, assets: [{ ...other.assets[0], noteId: 'board' }] });
  assert.equal(await read(history), '');
  assert.equal(reads, 3);
  board.destroy();
});

test('相纸读取尚未开始就切号，同编号旧任务不访问新账号，已清除的图片不入队', async () => {
  const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
  const day = '2026-11-11';
  const photo = { assetId: 'shared', placement: {}, workDate: day };
  const state = { today: day, viewDate: day, user: { id: 'a' }, notes: [], assets: [photo] };
  const reads = [];
  let emit;
  const store = createStickyNotesAdapter({ notes: {
    snapshot: () => state,
    subscribe: listener => { emit = listener; },
    readAssetDataUrl: async id => { reads.push(id); return 'data:image/png;base64,AAAA'; },
  } });
  emit(state);
  const oldRead = store.assetUrl('shared');
  emit({ ...state, user: { id: 'b' }, assets: [photo, { ...photo, assetId: 'removed', purged: true }] });
  assert.equal(await oldRead, '');
  assert.ok(await store.assetUrl('shared'));
  assert.deepEqual(reads, ['shared']);
  assert.deepEqual(store.snapshot().items.map(item => item.id), ['shared']);
});

test('P3返工：默认预算超额当前页不得丢图或抖动重读，且连续切页全局并发严格受限', async () => {
  const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
  const payload6k = 'data:image/png;base64,' + 'B'.repeat(6000);
  const makeAsset = (id, day) => ({
    assetId: id, noteId: null, workDate: day, name: `${id}.png`, deleted: false, rowVersion: 1,
    placement: { x: 0, y: 0, width: 100, height: 100, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' },
    status: 'saved',
  });
  const pages = {
    '2026-11-12': ['p1-a', 'p1-b', 'p1-c', 'p1-d', 'p1-e'].map(id => makeAsset(id, '2026-11-12')),
    '2026-11-11': ['p2-a', 'p2-b', 'p2-c', 'p2-d', 'p2-e'].map(id => makeAsset(id, '2026-11-11')),
    '2026-11-10': ['p3-a', 'p3-b', 'p3-c', 'p3-d', 'p3-e'].map(id => makeAsset(id, '2026-11-10')),
  };
  let state = {
    user: { id: 'u-a', name: 'Alice' },
    templateScope: 'host-1',
    needsLogin: false,
    today: '2026-11-12',
    viewDate: '2026-11-12',
    editable: true,
    notes: [],
    assets: pages['2026-11-12'],
    history: [{ date: '2026-11-11', count: 5 }, { date: '2026-11-10', count: 5 }],
  };
  let reads = 0;
  let active = 0;
  let peakActive = 0;
  const listeners = new Set();
  const emit = (next) => { for (const fn of listeners) fn(next); };
  const fakeNotes = {
    snapshot: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    start: async () => {},
    switchDate: async (d) => {
      state = { ...state, viewDate: d, assets: pages[d] || [] };
      emit(state);
    },
    readAssetDataUrl: async (id) => {
      reads++;
      active++;
      peakActive = Math.max(peakActive, active);
      await new Promise(r => setTimeout(r, 20));
      active--;
      return `${payload6k}#${id}`;
    },
    photoWall: async () => ({ status: 200, data: { ok: true } }),
    saveAssetPatch: async () => ({ ok: true }),
    flush: async () => ({ ok: true, unsaved: [] }),
  };

  // 1) 预算 24 KB 模拟默认 24 MiB，5 张各约 6 KB：当前页 5 张必须全部展示，重复广播 0 次重读
  const budget = 24 * 1024;
  const adapter = createStickyNotesAdapter({ notes: fakeNotes, maxCacheBytes: budget, assetConcurrency: 4 });
  emit(state);
  await new Promise(r => setTimeout(r, 120));
  assert.equal(reads, 5);
  const items = adapter.snapshot().items;
  assert.equal(items.length, 5);
  assert.equal(items.every(it => adapter.displayedPhoto(it.id, it.srcRev).startsWith(payload6k)), true, '当前页 5 张图片不得因预算不足轮流缺失');

  // 重复广播不得触发抖动重读
  emit({ ...state });
  emit({ ...state });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(reads, 5, '重复广播不得重读当前页已展示图片');
  assert.ok(adapter.cacheStats().bytes <= budget, '历史 LRU 缓存总字节不得突破预算');

  // 2) 在同一个适配器里让前一页的四个读取真正启动后再切页。
  // 不在任务运行中重置 active，也不让第二个独立适配器共用同一组计数器。
  assert.equal(active, 0);
  peakActive = 0;
  await adapter.view('2026-11-11');
  assert.equal(active, 4);
  await adapter.view('2026-11-12');
  await adapter.view('2026-11-10');
  await Promise.all(pages['2026-11-10'].map(photo => adapter.assetUrl(photo.assetId)));
  assert.equal(peakActive, 4, '连续快速切页中所有尚未完成的读取都计入并发限制');
  assert.equal(active, 0);
  const finalItems = adapter.snapshot().items;
  assert.equal(finalItems.length, 5);
  assert.equal(finalItems.every(it => adapter.displayedPhoto(it.id, it.srcRev).endsWith(`#${it.id}`)), true, '最终页 5 张图必须全部正确展示');
  assert.ok(adapter.cacheStats().bytes <= budget, '切页后历史缓存仍须受预算约束');
  // 切到空页后，之前 5 张超预算的当前页图不得继续常驻内存
  state = { ...state, viewDate: '2026-11-13', assets: [] };
  emit(state);
  assert.equal(adapter.cacheStats().activeEntries, 0);
  assert.ok(adapter.cacheStats().bytes <= budget, '离开页面后缓存字节不得超出预算');
});

test('P2：涂鸦板拖动合帧冲刷、延后撤销快照、笔迹层跳过与松手恢复浮条守卫', () => {
  const sketchJs = fs.readFileSync(path.join(__dirname, 'town-sketch.js'), 'utf8');
  assert.match(sketchJs, /function renderStrokes\(\)/);
  assert.match(sketchJs, /render\(\{ keepStrokes: true, dragging: true \}\)/);
  assert.match(sketchJs, /function flushPendingMove\(\)/);
  // 贴纸先补上松手位置，所有手势都要在清空交互状态和提交之前冲刷最后一帧。
  const end = sketchJs.match(/function endPointer\(release\) \{[\s\S]*?\n  \}/)[0];
  assert.match(end, /if \(release && stickerDrag\) movePointer\(release\);\s*flushPendingMove\(\);/);
  assert.ok(end.indexOf('flushPendingMove();') < end.indexOf('interaction = null;'));
  assert.ok(end.indexOf('interaction = null;') < end.indexOf('commitPointer(act, release);'));
  assert.match(sketchJs, /function toggleSnap\(e\) \{\s*if \([^)]+\) return;\s*flushPendingMove\(\);/);
  assert.match(sketchJs, /interaction\.snapshot \?\?= clone\(sheet\);/);
  assert.match(sketchJs, /act\.snapshot \?\?= clone\(sheet\);/);
  assert.match(sketchJs, /const base = act\.snapshot \|\| sheet;/);
  assert.match(sketchJs, /if \(s\.kind === 'sticker' \|\| dragging\) return;/);
});

test('P4：模板册 O(N) 编号桶布局 diff 支持缺失与重复编号，且远侧槽位延后挂载', () => {
  const assistJs = fs.readFileSync(path.join(__dirname, 'town-sketch-assist.js'), 'utf8');
  assert.match(assistJs, /function layoutKey\(el\)/);
  assert.match(assistJs, /const buckets = new Map\(\);/);
  assert.match(assistJs, /Math\.abs\(delta\) <= 0\.001 \|\| d <= 1\.5/);
  assert.match(assistJs, /function celebrateFavorite\(/);
  assert.match(assistJs, /calm\.matches/);

  // 实跑提取后的 layoutKey + updateLayout，核对缺失编号、重复编号、相同节点复用和变更节点淡入淡出
  const fnSrc = [
    assistJs.match(/function layoutKey\(el\)[\s\S]*?\n  \}/)[0],
    assistJs.match(/function updateLayout\(page, next\)[\s\S]*?\n  \}/)[0],
    'return updateLayout;',
  ].join('\n');
  const updateLayout = new Function(fnSrc)();
  const makeEl = (tag, attrs = {}, sig = '') => {
    const anims = [];
    const el = {
      tag, attrs: { ...attrs }, sig, dataset: {}, firstElementChild: null,
      getAttribute: k => (k in el.attrs ? el.attrs[k] : null),
      setAttribute: (k, v) => { el.attrs[k] = v; },
      removeAttribute: k => { delete el.attrs[k]; },
      isEqualNode: other => !!other && other.tag === el.tag && other.sig === el.sig,
      animate: frames => { const a = { frames, onfinish: null }; anims.push(a); return a; },
      remove() { el.removed = true; },
      anims,
    };
    return el;
  };
  const makeLayer = (name, children) => {
    const layer = {
      classList: [name],
      children,
      append(el) {
        const idx = layer.children.indexOf(el);
        if (idx !== -1) layer.children.splice(idx, 1);
        layer.children.push(el);
      },
    };
    return layer;
  };
  const sameA = makeEl('g', { 'data-shape-id': 'dup' }, 'v1');
  const dupOld = makeEl('g', { 'data-shape-id': 'dup' }, 'v2-old');
  const noIdSame = makeEl('g', {}, 'plain-same');
  const oldLayer = makeLayer('sketch-layer-shapes', [sameA, dupOld, noIdSame]);
  const newSameA = makeEl('g', { 'data-shape-id': 'dup' }, 'v1');
  const newDup = makeEl('g', { 'data-shape-id': 'dup' }, 'v2-new');
  const newNoId = makeEl('g', {}, 'plain-same');
  const nextLayer = makeLayer('sketch-layer-shapes', [newSameA, newDup, newNoId]);
  const page = { querySelector: () => ({ querySelectorAll: () => [], querySelector: () => ({ children: [oldLayer] }) }) };
  const next = { querySelector: sel => (sel === '.sketch-layer-shapes' ? nextLayer : null) };
  updateLayout(page, next);
  assert.ok(oldLayer.children.includes(sameA), '重复编号中未变节点必须原地复用');
  assert.ok(oldLayer.children.includes(noIdSame), '缺失编号的相同节点必须复用');
  assert.ok(oldLayer.children.includes(newDup), '变化节点必须淡入加入');
  assert.equal(dupOld.dataset.fading, '', '被替换旧节点必须标记淡出');
  assert.equal(dupOld.attrs['data-shape-id'], undefined, '淡出旧节点应清除编号属性');
});
