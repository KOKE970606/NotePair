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
      assert.equal(shapes.length, 6);
      for (const node of shapes) {
        assert.ok(node.x >= SAFE.left && node.x + node.w <= paper.width - SAFE.right);
        assert.ok(node.y >= SAFE.top && node.y + node.h <= paper.height - SAFE.bottom);
        assert.equal(node.text.replaceAll('\n', ''), frame.nodes[0]);
      }
    }
  }
});

test('草图接笔只读选中纸的文字和连线，确认后另建可编辑草图，重复确认不重建', async t => {
  const h = setup(t);
  h.controller.show();
  const event = h.event(h.windows[0]);
  const source = { kind: 'sketch', v: 1, title: '去海边', shapes: [{ id: 'a', text: '坐车', x: 4 }],
    edges: [{ fromId: 'a', toId: null, label: '早上' }], strokes: [{ points: [[1, 2, .5]] }] };
  const body = JSON.stringify(source);
  const { id } = await h.add({ color: SKETCH_COLOR, body });
  const requests = [];
  h.store.sketchAssist = async data => {
    requests.push(data);
    return { ok: true, frame: { title: '半天', nodes: ['坐车', '拍灯塔', '寄明信片'],
      edges: [{ from: 0, to: 1, label: '' }, { from: 0, to: 2, label: '' }] } };
  };
  const run = h.handlers.get('town:sketch-assist'), place = h.handlers.get('town:sketch-place');
  const input = { id, body, prompt: '分两条路' };
  assert.ok((await run({ ...event, senderFrame: {} }, input)).error);
  assert.ok((await run(event, { ...input, body: '另一张图' })).error);
  for (const extra of [{ mode: 'journal' }, { mode: 'frame' }, { image: 'data:image/png;base64,AA==' }, { prompt: '字'.repeat(801) }]) {
    assert.ok((await run(event, { ...input, ...extra })).error);
  }
  assert.equal(requests.length, 0);
  const result = await run(event, input);
  assert.deepEqual(Object.keys(result).sort(), ['frame', 'inPlace', 'ok', 'token']);
  assert.deepEqual(requests[0], { mode: 'frame', prompt: input.prompt, sketch: {
    title: '去海边', shapes: [{ id: 'a', text: '坐车' }], edges: source.edges,
  } });
  assert.equal(h.store.items.length, 1);
  assert.equal(result.inPlace, false);
  const confirm = { token: result.token };
  assert.ok((await place(event, { ...confirm, text: '不允许改写' })).error);
  assert.ok((await place(event, { ...confirm, frame: {} })).error);
  const made = await Promise.all([place(event, confirm), place(event, confirm)]);
  assert.equal(made.filter(r => r.ok).length, 1);
  assert.equal(h.store.items.length, 2);
  assert.equal(h.store.items[0].body, body);
  const copy = h.store.items[1];
  assert.equal(copy.color, SKETCH_COLOR);
  assert.equal(copy.body, result.frame.body);
  const sketch = JSON.parse(copy.body);
  assert.equal(sketch.shapes.length, 3);
  assert.deepEqual(sketch.edges.map(e => e.toId), sketch.shapes.slice(1).map(s => s.id));
});

test('接笔遇到原图变化、切号或跨日废弃预览，历史草图重新预览后只能另放到今天', async t => {
  const h = setup(t);
  h.controller.show();
  const event = h.event(h.windows[0]);
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '灯塔', shapes: [], edges: [], strokes: [] });
  const item = await h.add({ color: SKETCH_COLOR, body });
  const run = async () => {
    const preview = await h.handlers.get('town:sketch-assist')(event, { id: item.id, body, prompt: '规划行程' });
    assert.equal(preview.ok, true);
    return preview;
  };
  const place = token => h.handlers.get('town:sketch-place')(event, { token });
  h.store.sketchAssist = async () => ({ ok: true, frame: { title: '半天', nodes: ['灯塔', '码头'], edges: [] } });
  const first = await run();
  item.body = '已经改过';
  assert.ok((await place(first.token)).error);
  item.body = body;
  const second = await run();
  h.store.publish({ accountName: '另一位' });
  assert.ok((await place(second.token)).error);
  const third = await run();
  h.store.publish({ today: '2026-11-10', editable: false });
  assert.ok((await place(third.token)).error);
  assert.equal(h.store.items.length, 1);
  const again = await run();
  assert.equal(again.inPlace, false);
  assert.equal((await place(again.token)).ok, true);
  const note = h.store.items[1];
  assert.equal(note.day, '2026-11-10');
  assert.equal(note.color, SKETCH_COLOR);
  assert.equal(note.body, again.frame.body);
  assert.equal(h.store.items[0].body, body);
  assert.equal(h.store.state.viewDate, '2026-11-09');
});

test('接笔只在今天放得下的空纸上交给原编辑器落笔，旧凭据不能重用', async t => {
  const h = setup(t);
  h.controller.show();
  const event = h.event(h.windows[0]);
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '草图纸', shapes: [], edges: [], strokes: [] });
  const { id } = await h.add({ color: SKETCH_COLOR, body });
  h.store.sketchAssist = async () => ({ ok: true, frame: { title: '出门', nodes: ['背包', '出发'], edges: [] } });
  const run = () => h.handlers.get('town:sketch-assist')(event, { id, body, prompt: '列出准备步骤' });
  const place = token => h.handlers.get('town:sketch-place')(event, { token });
  const previous = await run();
  const preview = await run();
  assert.equal(previous.inPlace, true);
  assert.equal(preview.inPlace, true);
  assert.ok((await place(previous.token)).error);
  assert.deepEqual(await place(preview.token), { ok: true, inPlace: true });
  assert.ok((await place(preview.token)).error);
  assert.equal(h.store.items.length, 1);
  assert.equal(h.store.items[0].body, body);
  assert.deepEqual(h.store.patches, []);
  h.store.items[0].width = 460;
  const small = await run();
  assert.equal(small.inPlace, false);
  assert.ok((await place(small.token)).ok);
  assert.equal(h.store.items[1].body, small.frame.body);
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

test('桌面贴能改正文和颜色、能回收，不能挪位置或删除；框内占位不能另写', async t => {
  const h = setup(t); h.controller.show();
  const floating = await pullNote(h);
  const board = h.windows[0];
  const noteId = h.get(board).detached[0]; assert.ok(noteId);
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, body: '桌面输入', color: COLORS[4], x: 900 });
  assert.deepEqual(h.store.patches.at(-1), { id: noteId, next: { body: '桌面输入', color: COLORS[4] }, fromFloat: true });
  // 不认识的颜色不改，也不会被清洗成默认黄。
  h.ipc.emit('town:patch', h.event(floating), { id: noteId, color: '#bad' });
  h.ipc.emit('town:remove', h.event(floating), noteId);
  h.ipc.emit('town:remove', h.event(board), noteId);
  h.ipc.emit('town:patch', h.event(board), { id: noteId, body: '不能覆盖' });
  assert.deepEqual(h.store.removed, []);
  assert.equal(h.store.patches.length, 1);
  h.ipc.emit('town:recycle', h.event(floating), noteId);
  await tickLater();
  assert.equal(floating.isDestroyed(), true); assert.equal(h.get(board).detached.length, 0);
  assert.ok(h.store.items.some(row => row.body === '桌面输入'));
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
  assert.deepEqual([board.options.width, board.options.height], [1200, 760]);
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

test('图片只在画板上：只收小镇窗口放到画板的图，指名放进贴、桌面贴里放图都不收；贴内图的通道没有了', async t => {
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
    { x: -1600, y: 120, width: 1200, height: 760, minWidth: 748, minHeight: 460 });
  assert.deepEqual(fitBoardBounds({ ...saved, layoutVersion: 2 }, screen),
    { ...saved, minWidth: 748, minHeight: 460 });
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
  assert.equal(sketch.width, 640);
  assert.equal(sketch.height, 420);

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
