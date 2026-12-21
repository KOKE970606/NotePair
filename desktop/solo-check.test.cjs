// 用替身执行真实入口，不能启动 Electron 或触碰已有目录。
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('单机检核忽略外部目录和主机，使用空白手账，打开设置并随小镇退出', async () => {
  const parent = path.resolve(__dirname, '../.tmp/solo-check');
  const root = path.join(parent, 'run-example');
  const profile = path.join(root, 'desktop');
  const paths = {}, events = [], handlers = {};
  const board = new EventEmitter();
  const app = new EventEmitter();
  let ready;
  Object.assign(app, {
    isPackaged: false, getSystemLocale: () => 'zh-CN',
    setPath: (name, value) => { paths[name] = value; },
    getPath: name => paths[name],
    requestSingleInstanceLock() {
      assert.deepEqual(paths, { userData: profile, sessionData: profile });
      return true;
    },
    whenReady: () => ({ then: fn => { ready = fn; } }),
    quit: () => events.push('退出'),
  });
  const modules = {
    electron: { app, ipcMain: { on() {}, handle: (name, fn) => { handlers[name] = fn; } } },
    'node:path': path,
    'node:fs': {
      readFileSync: file => { assert.equal(file, path.join(profile, 'pet.json')); return '{}'; },
      mkdirSync: dir => assert.ok([parent, profile].includes(dir)),
      mkdtempSync: prefix => { assert.equal(prefix, path.join(parent, 'run-')); return root; },
    },
    './language-menu.cjs': require('./language-menu.cjs'),
    './pet-size.cjs': require('./pet-size.cjs'),
    './workspace-window.cjs': { registerWorkspaceControls() {} },
    './public-edition.cjs': { async startSolo({ base, runtime, root: journal }) {
      assert.equal(base, path.resolve(__dirname, '..'));
      assert.equal(runtime, process.execPath);
      assert.equal(journal, path.join(root, 'journal'));
      return {
        url: 'http://127.0.0.1:49876',
        fetch: async () => ({ ok: true, json: async () => ({ modules: [] }) }),
        openSettings() { events.push('设置'); return new EventEmitter(); },
      };
    } },
    './notes-local.cjs': { createNotesDesktop(options) {
      assert.equal(options.root, profile);
      assert.equal(options.serverUrl, 'http://127.0.0.1:49876');
      assert.equal(options.storeKey, 'doubear-solo');
      return { async start() { events.push('手账'); return true; } };
    } },
    './sticky-notes-adapter.cjs': { createStickyNotesAdapter() {} },
    './fx-layer.cjs': { createFxLayer: () => ({ warm() {} }) },
    './letter-reads.cjs': { createLetterReads() {} },
    './town.cjs': { COLORS: [], createTown({ solo }) {
      assert.equal(solo, true);
      return { show() { events.push('小镇'); }, getBoard: () => board };
    } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    __dirname, require: name => modules[name] ?? {},
    process: {
      argv: ['electron', '.', '--solo-check', '--user-data-dir=other'],
      env: { DOUBEAR_CHECK_NODE: process.execPath, DOUBEAR_TEST_USER_DATA: 'other', DOUBEAR_SERVER_URL: 'https://example.invalid' },
    },
  });
  await ready();
  assert.deepEqual(events, ['手账', '小镇']);
  assert.equal(handlers['town:spawn-tray-box']().ok, false);
  board.emit('ready-to-show');
  board.emit('hide');
  assert.deepEqual(events, ['手账', '小镇', '设置', '退出']);
});
