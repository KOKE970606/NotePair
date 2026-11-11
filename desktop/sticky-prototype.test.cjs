const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStickyPrototype, cleanItem, fitPosition, COLORS } = require('./sticky-prototype.cjs');

function setup(t, backend) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-m1-'));
  let date = new Date(2026, 10, 9, 23, 59);
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.bounds = { x: 200, y: 100, width: options.width, height: options.height }; this.visible = false;
      this.webContents = new EventEmitter(); this.webContents.mainFrame = {}; this.webContents.send = () => {}; this.webContents.setWindowOpenHandler = () => {};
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
    root, onExit: () => {}, now: () => new Date(date), backend,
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
