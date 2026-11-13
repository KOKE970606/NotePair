const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStickyPrototype, cleanItem, fitPosition, COLORS } = require('./sticky-prototype.cjs');

function setup(t, backend, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-m1-'));
  let date = new Date(2026, 10, 9, 23, 59);
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.bounds = { x: 200, y: 100, width: options.width, height: options.height }; this.visible = false;
      this.webContents = new EventEmitter(); this.webContents.mainFrame = {}; this.webContents.send = () => {}; this.webContents.setWindowOpenHandler = () => {};
      this.webContents.capturePage = async () => ({ toDataURL: () => 'data:image/png;base64,AA==' });
      windows.push(this);
    }
    loadFile() {} isDestroyed() { return !!this.destroyed; } show() { this.visible = true; } hide() { this.visible = false; }
    showInactive() { this.visible = true; } focus() {} isVisible() { return this.visible; }
    getBounds() { return this.bounds; } setPosition(x, y) { Object.assign(this.bounds, { x, y }); }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipc = new EventEmitter(); const handlers = new Map(); ipc.handle = (name, fn) => handlers.set(name, fn);
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  let cursor = { x: 500, y: 200 };
  const controller = createStickyPrototype({ BrowserWindow: Window, ipcMain: ipc,
    screen: { getPrimaryDisplay: () => ({ workArea: area }), getDisplayNearestPoint: () => ({ workArea: area }), getDisplayMatching: () => ({ workArea: area }), getCursorScreenPoint: () => cursor },
    root, onExit: () => {}, now: () => new Date(date), backend, ...extra,
  });
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  const get = win => handlers.get('sticky-m1:get')(event(win));
  const add = data => handlers.get('sticky-m1:add')(event(windows[0]), data);
  t.after(() => { controller.shutdown(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, windows, controller, ipc, handlers, event, get, add, cursor: value => { cursor = value; }, advance: value => { date = value; controller.checkDay(); } };
}

test('正式后端切到新的一天时收回浮窗，画板保留历史日期', async t => {
  const yesterday = '2026-11-09';
  const note = { id: 'formal-note-01', kind: 'note', day: yesterday, x: 64, y: 52, width: 300, height: 270 };
  let state = { today: yesterday, viewDate: yesterday, historyDates: [], editable: true, items: [note] };
  let publish;
  const h = setup(t, {
    snapshot: () => state,
    subscribe(listener) { publish = listener; return () => {}; },
    add: async () => note,
    holdDay() {},
  });
  h.controller.show();
  h.controller.beginPetDrag();
  await new Promise(resolve => setImmediate(resolve));
  h.controller.finishDrag();
  assert.equal(h.windows.length, 2);
  state = { today: '2026-11-10', viewDate: '2026-11-10', historyDates: [yesterday], editable: true, items: [] };
  publish(state);
  assert.ok(h.windows[1].isDestroyed());
  assert.deepEqual(h.get(h.windows[0]).detached, []);
  assert.deepEqual(h.get(h.windows[0]).historyDates, [yesterday]);
});

test('首次今天空白，旧样例在昨日；内容修改、存储和历史只读各自隔离', t => {
  const h = setup(t); h.controller.show(); const win = h.windows[0];
  const before = h.get(win); assert.equal(before.items.filter(row => row.day === before.today).length, 0);
  const note = h.add({ html: '新的想法' });
  h.ipc.emit('sticky-m1:patch', h.event(win), { id: note.id, html: '继续记录', color: COLORS[2] });
  h.controller.persist();
  const saved = JSON.parse(fs.readFileSync(path.join(h.root, 'sticky-m1.json'))).items.find(row => row.id === note.id);
  assert.equal(saved.html, '继续记录'); assert.equal(saved.day, '2026-11-09');
  h.ipc.emit('sticky-m1:view', h.event(win), '2026-11-08');
  h.ipc.emit('sticky-m1:remove', h.event(win), saved.id);
  assert.ok(h.get(win).items.some(row => row.id === saved.id));
  assert.equal(h.add({ html: '不能写历史' }), null);
});

test('外部贴只能改正文及回收；框内占位不能另写或删除同一张贴', t => {
  const h = setup(t); h.controller.show(); h.controller.beginPetDrag(); h.controller.finishDrag();
  const [board, floating] = h.windows;
  const noteId = h.get(board).detached[0]; assert.ok(noteId);
  const note = h.get(board).items.find(row => row.id === noteId);
  h.ipc.emit('sticky-m1:patch', h.event(floating), { id: noteId, html: '桌面输入', color: '#bad', x: 900 });
  assert.equal(note.html, '桌面输入'); assert.notEqual(note.x, 900);
  h.ipc.emit('sticky-m1:remove', h.event(floating), noteId);
  h.ipc.emit('sticky-m1:remove', h.event(board), noteId);
  h.ipc.emit('sticky-m1:patch', h.event(board), { id: noteId, html: '不能覆盖' });
  assert.equal(note.html, '桌面输入');
  h.controller.show(false); assert.equal(floating.isDestroyed(), false);
  h.ipc.emit('sticky-m1:recycle', h.event(floating), noteId);
  assert.equal(floating.isDestroyed(), true); assert.equal(h.get(board).detached.length, 0);
  assert.ok(h.get(board).items.some(row => row.html === '桌面输入'));
});

test('跨日收回所有桌面贴、今天空白，旧图文完整留在历史', t => {
  const h = setup(t); h.controller.show(); h.add({ html: '昨日日记' });
  h.controller.beginPetDrag(); h.controller.finishDrag();
  const floating = h.windows[1];
  h.advance(new Date(2026, 10, 10, 0, 1));
  const state = h.get(h.windows[0]);
  assert.equal(state.today, '2026-11-10'); assert.equal(state.viewDate, state.today);
  assert.equal(state.detached.length, 0); assert.equal(floating.isDestroyed(), true);
  assert.equal(state.items.filter(row => row.day === state.today).length, 0);
  assert.ok(state.items.some(row => row.html === '昨日日记' && row.day === '2026-11-09'));
});

test('午夜正在组词时等到输入完成再收回，避免关闭输入中的浮窗', t => {
  const h = setup(t); h.controller.show(); h.controller.beginPetDrag(); h.controller.finishDrag();
  const floating = h.windows[1]; const id = h.get(floating).detached[0];
  h.ipc.emit('sticky-m1:composition', h.event(floating), { id, active: true });
  h.advance(new Date(2026, 10, 10, 0, 1)); assert.equal(floating.isDestroyed(), false);
  h.ipc.emit('sticky-m1:patch', h.event(floating), { id, html: '最后的中文' });
  h.ipc.emit('sticky-m1:composition', h.event(floating), { id, active: false });
  assert.equal(floating.isDestroyed(), true);
  assert.ok(h.get(h.windows[0]).items.some(row => row.html === '最后的中文'));
});

test('IPC 拒绝未知窗口及子框架，重启文件中没有浮窗恢复状态', t => {
  const h = setup(t); h.controller.show();
  const event = h.event(h.windows[0]); event.senderFrame = {};
  assert.equal(h.handlers.get('sticky-m1:add')(event, {}), null);
  h.controller.beginPetDrag(); h.controller.finishDrag(); h.controller.persist();
  const disk = JSON.parse(fs.readFileSync(path.join(h.root, 'sticky-m1.json')));
  assert.equal(disk.detached, undefined);
  assert.equal(disk.items.some(row => row.detached), false);
  assert.equal(cleanItem({ id: '../escape' }), null);
  assert.deepEqual(fitPosition({ x: -400, y: 900 }, { width: 300, height: 270 }, { x: 0, y: 0, width: 900, height: 700 }), { x: 0, y: 430 });
});

test('跨窗口边界后创建独立浮窗，框内保留原位置；独立图片不变成桌面贴', async t => {
  const h = setup(t); h.controller.show(); const board = h.windows[0];
  const note = h.add({ x: 50, y: 60 });
  h.ipc.emit('sticky-m1:drag-start', h.event(board), { id: note.id, x: 20, y: 14 });
  h.cursor({ x: 1500, y: 600 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  assert.equal(h.get(board).detached.length, 1);
  assert.equal(note.x, 50); assert.equal(note.y, 60);
  const photo = h.add({ kind: 'photo', src: 'data:image/png;base64,AAAA' });
  h.ipc.emit('sticky-m1:drag-start', h.event(board), { id: photo.id });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(h.get(board).detached.length, 1);
});

test('M1 的运行文件同时进入两条打包路径，HTML 引用文件齐全', () => {
  const packageFiles = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'))).build.files;
  const buildScript = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  const expected = ['sticky-prototype.cjs', 'sticky-prototype-preload.cjs', 'sticky-prototype.html', 'sticky-prototype.css', 'sticky-prototype.js'];
  for (const name of expected) { assert.ok(packageFiles.includes(name), name); assert.ok(buildScript.includes(`'${name}'`), name); assert.ok(fs.existsSync(path.join(__dirname, name))); }
  const html = fs.readFileSync(path.join(__dirname, 'sticky-prototype.html'), 'utf8');
  assert.ok(html.includes('sticky-prototype.css')); assert.ok(html.includes('sticky-prototype.js'));
});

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

test('有动画层时：假纸先跟手，真实浮窗画好并落稳后才在同一位置亮出', async t => {
  const fx = fakeFx();
  const h = setup(t, undefined, { fx });
  h.controller.show();
  h.controller.beginPetDrag({ from: { x: 480, y: 190, width: 43, height: 43 }, color: COLORS[3] });
  await tickLater();
  assert.equal(fx.calls[0][0], 'start');
  assert.equal(fx.calls[0][1].color, COLORS[3]);
  const float = h.windows[1];
  assert.ok(float && !float.visible, '拖动期间真实浮窗不显示');
  assert.equal(h.get(h.windows[0]).items.at(-1).color, COLORS[3]);
  h.cursor({ x: 900, y: 400 });
  h.controller.finishDrag();
  assert.deepEqual(fx.calls.at(-1), ['release', { x: 880, y: 386, width: 300, height: 270 }]);
  float.emit('ready-to-show');
  assert.ok(!float.visible, '假纸没落稳前不换手');
  fx.settle();
  await tickLater();
  assert.ok(float.visible);
  // 窗口比纸大一圈（留给影子），所以窗口左上角在纸的左上角外侧 12px。
  assert.deepEqual({ x: float.bounds.x, y: float.bounds.y }, { x: 868, y: 374 });
  assert.deepEqual(fx.calls.at(-1), ['clear']);
  // 换手之后可以再拉一张。
  h.controller.beginPetDrag({ color: COLORS[1] });
  await tickLater();
  assert.equal(h.windows.length, 3);
});

test('有动画层时：记录没建成则假纸收回，不留浮窗', async t => {
  const fx = fakeFx();
  const state = { today: '2026-11-09', viewDate: '2026-11-09', historyDates: [], editable: true, items: [] };
  const h = setup(t, { snapshot: () => state, subscribe: () => () => {}, add: async () => null, holdDay() {} }, { fx });
  h.controller.beginPetDrag({ color: COLORS[0] });
  await tickLater();
  assert.deepEqual(fx.calls.at(-1), ['cancel']);
  assert.equal(h.windows.length, 0);
  h.controller.finishDrag();
  assert.deepEqual(fx.calls.at(-1), ['cancel']);
});

test('有动画层和桌宠时：点回收，纸先飞回小熊，假纸画出后才关浮窗，快到时小熊被压一下', async t => {
  const fx = fakeFx();
  let shown, arrived; const flights = [];
  fx.fly = data => { flights.push(data); return { shown: new Promise(r => { shown = r; }), arrived: new Promise(r => { arrived = r; }) }; };
  const reactions = [];
  const pet = { bounds: () => ({ x: 1700, y: 900, width: 135, height: 135 }), react: (...args) => reactions.push(args) };
  const h = setup(t, undefined, { fx, pet });
  h.controller.show();
  const note = h.add({ html: '带回去' });
  h.ipc.emit('sticky-m1:drag-start', h.event(h.windows[0]), { id: note.id, x: 20, y: 14 });
  h.cursor({ x: 2500, y: 300 });
  await new Promise(resolve => setTimeout(resolve, 40));
  h.controller.finishDrag();
  const float = h.windows[1];
  assert.ok(float?.visible);
  h.ipc.emit('sticky-m1:recycle', h.event(float), note.id);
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
