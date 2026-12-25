// 用替身执行真实入口，不能启动 Electron 或触碰已有目录。
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');

async function verifyCheck(locale, name = 'first-Ab12cD') {
  const parent = path.resolve(__dirname, '../.tmp/solo-check');
  const session = locale ? path.join(parent, name) : parent;
  const root = path.join(session, 'run-example');
  const profile = path.join(root, 'desktop');
  const paths = {}, events = [], handlers = {};
  const board = new EventEmitter();
  const app = new EventEmitter();
  let ready;
  Object.assign(app, {
    isPackaged: false, getSystemLocale: () => locale === 'zh-CN' ? 'en' : 'zh-CN',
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
      lstatSync: dir => { assert.equal(dir, session); return { isDirectory: () => true }; },
      mkdtempSync: prefix => { assert.equal(prefix, path.join(session, 'run-')); return root; },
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
      assert.equal(options.interfaceLanguage(), locale ?? 'zh-CN');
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
      argv: ['electron', '.', '--solo-check', '--user-data-dir=other',
        ...(locale ? ['--first-day-check'] : []), ...(locale === 'en' ? ['--english'] : [])],
      env: { DOUBEAR_CHECK_NODE: process.execPath, DOUBEAR_FIRST_DAY_RUN: name,
        DOUBEAR_TEST_USER_DATA: 'other', DOUBEAR_SERVER_URL: 'https://example.invalid' },
    },
  });
  await ready();
  assert.deepEqual(events, ['手账', '小镇']);
  assert.equal(handlers['town:spawn-tray-box']().ok, false);
  board.emit('ready-to-show');
  board.emit('hide');
  assert.deepEqual(events, locale ? ['手账', '小镇', '退出'] : ['手账', '小镇', '设置', '退出']);
}

test('单机检核忽略外部目录和主机，打开设置并随小镇退出', () => verifyCheck());

test('首次体验按入口指定中英文，直接进面板，不弹设置，拒绝外部目录名', async () => {
  await verifyCheck('zh-CN');
  await verifyCheck('en');
  await assert.rejects(verifyCheck('en', '../other'), /模拟新用户/);
});

test('首次体验脚本仅清理本次手账，不沿用校验目录、主机或调试参数，普通检核保持原状', async t => {
  const { checkSolo } = await import('../scripts/check-solo.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'first-day-check-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const electron = path.join(temp, 'desktop/node_modules/electron/dist/electron.exe');
  fs.mkdirSync(path.dirname(electron), { recursive: true });
  fs.writeFileSync(electron, '');
  const parent = path.join(temp, '.tmp/solo-check');
  const old = path.join(parent, 'first-ABCDEF');
  fs.mkdirSync(old, { recursive: true });
  const sessions = new Set();
  for (const lang of ['zh-CN', 'en']) {
    const flags = ['--first-day-check', ...(lang === 'en' ? ['--english'] : [])];
    const run = () => checkSolo([...flags, '--user-data-dir=other', '--inspect'], (exe, argv, { env }) => {
      assert.equal(exe, electron);
      assert.deepEqual(argv, [path.join(temp, 'desktop'), '--solo-check', ...flags]);
      assert.equal(env.DOUBEAR_CHECK_NODE, process.execPath);
      assert.equal(env.DOUBEAR_ROOT, undefined);
      assert.equal(env.DOUBEAR_SERVER_URL, undefined);
      assert.match(env.DOUBEAR_FIRST_DAY_RUN, /^first-[a-zA-Z0-9]{6}$/);
      const folder = path.join(parent, env.DOUBEAR_FIRST_DAY_RUN);
      assert.deepEqual(fs.readdirSync(folder), []);
      fs.mkdirSync(path.join(folder, 'run-123456'));
      sessions.add(folder);
      return { status: lang === 'en' ? 1 : 0 };
    }, temp);
    if (lang === 'en') assert.throws(run, /unexpectedly/);
    else run();
    assert.deepEqual(fs.readdirSync(parent), [path.basename(old)]);
  }
  assert.equal(sessions.size, 2);
  checkSolo([], (_exe, argv, { env }) => {
    assert.deepEqual(argv, [path.join(temp, 'desktop'), '--solo-check']);
    assert.equal(env.DOUBEAR_FIRST_DAY_RUN, undefined);
    return { status: 0 };
  }, temp);
  assert.deepEqual(fs.readdirSync(parent), [path.basename(old)]);
});
