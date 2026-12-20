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

test('照片墙独立于小镇，只允许当前账号、主框架和本页图片，通过原生确认才按读到的行版删除', async t => {
  const store = fakeStore();
  const calls = [], dialogs = [];
  let owner = 'me', response = 0;
  store.photoOwner = () => owner;
  store.photoWall = async (action, data) => {
    calls.push([action, data]);
    if (action === 'list') return { status: 200, data: { ownerId: owner, items: [{ assetId: 'photo-01', rowVersion: 9 }] } };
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
  assert.equal((await call('list', { limit: 999 })).status, 200);
  assert.equal(calls[0][1].limit, 60);
  assert.equal(await call('image', 'photo-01', true), 'photo-01-full');
  assert.equal((await call('tag', 'photo-01', '配色', 'add')).status, 200);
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
  assert.deepEqual(calls.at(-1), ['purge', { assetId: 'photo-01', baseRow: 9 }]);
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

test('接笔框架在窄画板和正常画板都留出工具栏，分支和长链能继续编辑', () => {
  const { frameOnPaper } = require('./sketch-assist.cjs');
  const { SAFE } = require('./pen-sketch.cjs');
  for (const width of [460, 620, 1072]) {
    for (const graph of ['分支', '长链', '独立']) {
      const frame = { title: graph, nodes: Array(6).fill('坐在左边沿着海岸看灯塔和老码头的橘猫'),
        edges: graph === '独立' ? [] : Array.from({ length: 5 }, (_, i) => ({ from: graph === '分支' ? 0 : i, to: i + 1, label: '下一站' })) };
      const paper = frameOnPaper(frame, width);
      assert.ok(paper.width <= width && paper.height <= 940);
      const { shapes, edges } = JSON.parse(paper.body);
      assert.equal(edges.length, frame.edges.length);
      const nodes = shapes.filter(s => !['text', 'sticker'].includes(s.kind));
      assert.equal(nodes.length, 6);
      assert.equal(shapes.filter(s => s.kind === 'sticker').length, 1);
      assert.ok(shapes.some(s => s.accent === 'heading'));
      for (const node of shapes) {
        assert.ok(node.x >= SAFE.left && node.x + node.w <= paper.width - SAFE.right);
        assert.ok(node.y >= SAFE.top && node.y + node.h <= paper.height - SAFE.bottom);
        if (nodes.includes(node)) assert.equal(node.text.replaceAll('\n', ''), frame.nodes[0]);
      }
    }
  }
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
  let complete;
  h.store.sketchImageUrl = () => new Promise(resolve => { complete = resolve; });
  copy('b');
  const delayed = paste();
  h.store.publish({ templateScope: '另一台主机的小雨' });
  complete('data:image/png;base64,example');
  assert.equal(await delayed, null);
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
  h.ipc.emit('town:copy-text', h.event(board), '☐ 第一件\n　　○ 要点');
  h.ipc.emit('town:copy-text', h.event(floating), '桌面贴里复制');
  h.ipc.emit('town:copy-text', { sender: {}, senderFrame: {} }, '陌生窗口');
  h.ipc.emit('town:copy-text', h.event(board), 42);
  assert.deepEqual(h.copied, ['☐ 第一件\n　　○ 要点', '桌面贴里复制']);
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, color: WATER_COLOR });
  assert.deepEqual(h.store.patches.at(-1), { id: noteId, next: { color: WATER_COLOR }, fromFloat: true });
});

test('桌面贴上不挂「移出窗口可放到桌面」的拖动提示，只在小镇里挂', () => {
  const page = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const sets = [...page.matchAll(/^.*grip\.title = '从这里拖动，移出窗口可放到桌面'.*$/gm)].map(m => m[0]);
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
    'town.cjs', 'town-preload.cjs', 'town.html', 'town.css', 'town.js',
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
  const ask = (win, req) => h.handlers.get('kb:call')(h.event(win), req);
  assert.deepEqual(await ask(kbWin, { method: 'GET', path: '/api/notes/kb/overview' }), { status: 200, data: { ok: true } });
  assert.deepEqual(await ask(board, { method: 'GET', path: '/api/notes/kb/overview' }), { status: 400, data: {} }, '小镇窗口不能借这条');
  assert.deepEqual(calls, [['GET', '/api/notes/kb/overview']]);
  h.ipc.emit('kb:original', h.event(kbWin), { date: '2026-11-22', noteId: 'note-1234' });
  h.ipc.emit('kb:original', h.event(kbWin), { date: '坏日期' });
  assert.deepEqual(board.webContents.sent.filter(([channel]) => channel === 'town:kb-original').map(([, x]) => x), [{ date: '2026-11-22', noteId: 'note-1234' }]);
  h.ipc.emit('kb:close', h.event(board));
  assert.equal(kbWin.isDestroyed(), false, '别的窗口收不了它');
  h.ipc.emit('kb:close', h.event(kbWin));
  assert.equal(kbWin.isDestroyed(), true);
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
  board.visible = true;
  h.store.state.accountEditable = true;
  h.ipc.emit('town:viewport', h.event(board), { x: 0, y: 112, width: 720, height: 700, scrollLeft: 0, scrollTop: 0, kbHome: { x: 40, y: 96 } });
  h.ipc.emit('town:open-kb', h.event(board), { x: 100, y: 120 });
  const kbWin = h.windows.at(-1); kbWin.visible = true;
  h.ipc.emit('kb:close', h.event(kbWin));
  await tickLater();
  assert.equal(flights.length, 1);
  assert.deepEqual(flights[0].to, { x: board.bounds.x + 40, y: board.bounds.y + 96 }, '飞回小镇里知识库图标的位置');
  assert.equal(flights[0].land, undefined, '钻进去，不是落在画板上');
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
  assert.equal((await upload(board, { assetId: 'asset-0000bbbb', noteId: 'note-0000photo' })).ok, false);
  const float = await pullNote(h);
  assert.equal((await upload(float, { assetId: 'asset-0000cccc', noteId: null })).ok, false);
  assert.equal(uploads.length, 1);
  assert.equal(h.handlers.has('town:release-photo'), false);
  assert.equal(h.handlers.has('town:adopt-photo'), false);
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

test('洗出来的原图叫什么（11-27）：用当初的名字、扩展名跟着真实格式；粘贴进来的叫「手账熊-那天」', () => {
  assert.equal(originalFileName('海边.JPG', '2026-11-27', 'image/jpeg'), '海边.jpg');
  assert.equal(originalFileName('猫猫.png', '2026-11-27', 'image/webp'), '猫猫.webp');
  assert.equal(originalFileName('image.png', '2026-11-27', 'image/png'), '手账熊-2026-11-27.png');
  assert.equal(originalFileName('', '2026-11-20', 'image/gif'), '手账熊-2026-11-20.gif');
  assert.equal(originalFileName('a/b:c?.png', '2026-11-27', 'image/png'), 'abc.png', '去掉文件名里不许有的字');
});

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
  const h = setup(t, { store, extra: { dialog, downloads: '下载', writeFile: async (file, data) => writes.push([file, data]) } });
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
  assert.equal(prompts[0].options.defaultPath, path.join('下载', '手账熊-2024-04-03.webp'));
  assert.deepEqual(reads, [['photo-01', true]]);
  assert.deepEqual(writes, [[dest, bytes]]);
  cancel = true;
  assert.equal((await save()).canceled, true);
  assert.equal(prompts[1].options.defaultPath, path.join('D:', '相册', '手账熊-2024-04-03.webp'));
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
  const h = setup(t, { store, extra: { dialog, downloads: path.join('C:', '下载'), writeFile: async (file, data) => { written.push([file, data]); } } });
  h.controller.show();
  const save = (win, id) => h.handlers.get('town:save-image')(h.event(win), id);

  assert.deepEqual(await save(h.windows[0], 'photo-1'), { ok: true });
  assert.equal(asked[0].win, h.windows[0]);
  assert.equal(asked[0].options.defaultPath, path.join('C:', '下载', '海边.jpg'));
  assert.equal(written[0][0], answer.filePath);
  assert.ok(Buffer.from(written[0][1]).equals(bytes), '写的是原图字节');

  answer = { canceled: true };
  assert.deepEqual(await save(h.windows[0], 'photo-1'), { ok: true, canceled: true });
  assert.equal(asked[1].options.defaultPath, path.join('D:', '相册', '海边.jpg'), '记住上次的文件夹');
  assert.equal(written.length, 1, '取消不写');

  assert.deepEqual(await save(h.windows[0], 'nope'), { ok: false }, '认不出的图不弹');
  answer = { canceled: false, filePath: path.join('D:', '相册', 'x.jpg') };
  h.controller.show();
  const writeFailing = setup(t, { store, extra: { dialog, downloads: '', writeFile: async () => { throw new Error('满了'); } } });
  writeFailing.controller.show();
  assert.deepEqual(await writeFailing.handlers.get('town:save-image')(writeFailing.event(writeFailing.windows[0]), 'photo-1'), { ok: false }, '没写上就回不成');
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
  assert.match(townJs, /function celebrateCarry\(/);
  assert.match(townJs, /熊叼去今天啦～/);
  assert.match(townJs, /已带去今天/);
  assert.match(townJs, /container: dialog\.open \? dialog : null/);
  const themeCss = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(themeCss, /\.carry-flyer/);
  assert.match(themeCss, /\.carry-float/);
  assert.match(themeCss, /\.carry-stamp/);
  assert.match(themeCss, /#backToToday \.carry-badge/);
});

test('小镇旧默认尺寸在原屏幕中心位置展开一次，允许手动调回竖版', () => {
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const left = { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } };
  const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => [primary, left] };
  const saved = { x: -1424, y: 40, width: 848, height: 920 };
  assert.deepEqual(fitBoardBounds(saved, screen),
    { x: -1600, y: 60, width: 1200, height: 880, minWidth: 748, minHeight: 460 });
  assert.deepEqual(fitBoardBounds({ ...saved, layoutVersion: 2 }, screen),
    { ...saved, minWidth: 748, minHeight: 460 });
  const wide = { x: -1500, y: 90, width: 1200, height: 760 };
  assert.deepEqual(fitBoardBounds({ ...wide, layoutVersion: 2 }, screen),
    { ...wide, y: 30, height: 880, minWidth: 748, minHeight: 460 });
  assert.equal(fitBoardBounds({ ...wide, layoutVersion: 3 }, screen).height, 760);
  assert.equal(fitBoardBounds({ ...wide, width: 1201, layoutVersion: 2 }, screen).height, 760);
});

test('小镇首次打开和旧默认尺寸换宽版时都不超出小屏工作区', () => {
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 24, width: 1024, height: 696 } }) };
  const size = { width: 1024, height: 696, minWidth: 748, minHeight: 460 };
  assert.deepEqual(fitBoardBounds(null, screen), size);
  assert.deepEqual(fitBoardBounds({ x: 500, y: 30, width: 848, height: 920 }, screen),
    { x: 0, y: 24, ...size });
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
    { x: 2240, y: 90, width: 920, height: 780, minWidth: 748, minHeight: 460 },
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
    { x: 1000, y: 90, width: 920, height: 780, minWidth: 748, minHeight: 460 },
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
  assert.equal(board.options.width, 880);
  assert.equal(board.options.height, 760);

  // 拖动或改大小后触发 moved / resized 立即持久化
  board.bounds = { x: 2450, y: 150, width: 960, height: 820 };
  board.emit('moved');
  assert.deepEqual(stored, { x: 2450, y: 150, width: 960, height: 820 });

  // 知识库窗口仍按拖出落点开，不写也不读小镇窗口记忆
  cursor = { x: 600, y: 400 };
  controller.openKb(cursor);
  const kb = windows[1];
  assert.equal(kb.options.x, 520);
  assert.equal(kb.options.y, 360);
  assert.deepEqual(stored, { x: 2450, y: 150, width: 960, height: 820 });

  controller.shutdown();
});

test('草图纸有独立默认尺寸、宽高上限和 232×164 折起缩略卡', async (t) => {
  const h = setup(t);
  h.controller.show(true);
  const sketch = await h.add({ x: 80, y: 60, color: SKETCH_COLOR });
  assert.equal(sketch.width, 672);
  assert.equal(sketch.height, 716);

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
  const editorJs = fs.readFileSync(path.join(__dirname, 'note-editor.js'), 'utf8');
  const writeJs = fs.readFileSync(path.join(__dirname, 'note-editor', 'write.js'), 'utf8');
  assert.match(kitJs, /kitBox\.hidden\s*=\s*!isHistory\(\)\s*\|\|/, '今天和单机未配 AI 都隐藏整理盒子');
  assert.match(townJs, /if \(!date \|\| !isHistory\(\) \|\| !kbVisible\(\)\) return;/, '当天或单机未配 AI 禁止打开总结卡');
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
  assert.match(townJs, /carrying \? '不用带到明天' : '自动带到明天'/, '菜单文案改为自动带到明天 / 不用带到明天');
  assert.doesNotMatch(townJs, /自动带到今天/, '不再出现歧义文案自动带到今天');
  assert.match(townJs, /syncNoteStickers\(node, item\);/, '渲染时同步左上角贴纸排');
  assert.doesNotMatch(townCss, /menu-item\.is-active/, '菜单取消态去掉底色和 ✓');
  assert.match(themeCss, /\.note\.is-detached > \.note-stickers,\s*\n\[data-looseleaf="board"\]\.is-folded \.note > \.note-stickers \{ display: none; \}/, '抽离与折叠时隐藏贴纸排');
  assert.match(themeCss, /\.note \.note-sticker\.is-fresh \{ animation: star-stick/, '三枚贴纸复用 star-stick 落纸动效');
  assert.match(sketchCss, /\.note\.is-sketch\[data-sticker-count="3"\] \.sketch-title-corner \{ left: 90px; \}/, '涂鸦板按贴纸数量避让标题');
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
  assert.match(townJs, /entries\.push\(\['templateSave', '收藏为模板'/, '收藏为模板不再复用黄星');
  assert.match(townCss, /\.note \{[^}]*isolation: isolate;/, '每张纸独立层叠上下文防止贴纸穿透');
  assert.match(townCss, /\.note\.menu-open \{ z-index: 35; \}/, '展开菜单时抬高当前纸张层级');
  assert.match(townJs, /if \(isDrink\(item\)\)\s*\{\s*if \(!floatId && !isHistory\(\)\) entries\.push\(\['tear'/, '饮品浮窗不显示撕掉');
  assert.match(townJs, /if \(!isHistory\(\)\) entries\.push\(\['tear', '撕掉', \(\) => tearAway\(item\.id\), 'tear'\]\);/, '涂鸦板浮窗显示撕掉');
  assert.match(townJs, /if \(!floatId \|\| \(item\.kind === 'note' && !tape\)\) entries\.push\(\['tear', '撕掉', \(\) => tearAway\(item\.id\), 'tear'\]\);/, '普通便利贴浮窗显示撕掉');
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

  assert.match(html, /data-page="mine"[^>]*>我的模板<span class="template-mine-count" hidden><\/span><\/button>/, '我的模板页签带常驻数字容器');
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
