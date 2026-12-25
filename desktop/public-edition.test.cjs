const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { startSolo, hostAddress } = require('./public-edition.cjs');

test('启动异常按设备语言显示，单机服务中断用当下语言，取消连接或正常退出不报错', async () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const setup = main.slice(main.indexOf('function setupLanguages()'), main.indexOf('const petStateFile'));
  const startup = main.slice(main.indexOf('app.whenReady().then('), main.indexOf('// 只连主机，绕过系统代理'));
  const updater = main.slice(main.indexOf('if (!solo && !client && !process.argv.includes'), main.indexOf('updater?.start();'));
  const calls = [];
  const ctx = vm.createContext({
    app: { getSystemLocale: () => 'de-DE', whenReady: () => Promise.resolve(), quit: () => calls.push('quit') },
    require, path, process: { resourcesPath: 'mock', argv: [] }, publicRoot: 'mock', gotLock: true,
    petStateFile: () => 'mock', readJson: () => ({ language: 'zh-CN' }), writeTextSync() {},
    dialog: { showErrorBox: (title, message) => calls.push([title, message]) },
    notesDesktop: { syncInterfaceLanguage() {} }, tray: null, BrowserWindow: { getAllWindows: () => [] },
    solo: true, client: false, soloCheck: false, quitting: false, config: {}, ipcMain: {}, pendingOpen: null,
    startSolo: async () => { throw Error('不应显示内部信息'); }, refreshPersonalModel() {},
    selectHost: async () => null, createUpdater: () => calls.push('updater'),
    quitApp() {}, sendUpdateStatus() {}, bearBounds() {},
  });
  const run = () => vm.runInContext(setup + startup + '\n' + updater + '\n});', ctx);
  await run();
  assert.equal(calls[0][0], 'NotePair');
  assert.match(calls[0][1], /^没能打开手账/);
  assert.equal(calls.pop(), 'quit');
  calls.length = 0;
  ctx.config.localBuild = {};
  ctx.confirmingBuild = true;
  await run();
  assert.deepEqual(calls, ['quit']);
  delete ctx.config.localBuild;
  calls.length = 0;
  ctx.readJson = () => ({});
  ctx.startSolo = async ({ onLost }) => { ctx.lost = onLost; return { url: 'mock' }; };
  await run();
  ctx.lost();
  assert.match(calls[0][1], /local service stopped.*local drafts/);
  ctx.languages.entries()[0].submenu[1].click();
  ctx.lost();
  assert.match(calls[1][1], /本机服务已停止.*本机稿/);
  ctx.quitting = true;
  ctx.lost();
  assert.equal(calls.length, 2);
  calls.length = 0;
  Object.assign(ctx, { quitting: false, solo: false, client: true });
  await run();
  assert.deepEqual(calls, ['quit']);
  ctx.selectHost = async () => { throw Error('不应显示内部信息'); };
  await run();
  assert.match(calls[1][1], /^Couldn’t open your journal/);
  assert.equal(calls[2], 'quit');
  calls.length = 0;
  ctx.selectHost = async () => 'mock';
  await run();
  assert.deepEqual(calls, []);
  ctx.client = false;
  await run();
  assert.deepEqual(calls, ['updater']);
});

test('自部署只接受主机根地址，不把账号或查询参数带在地址里', () => {
  assert.equal(hostAddress(' http://127.0.0.1:16831/ '), 'http://127.0.0.1:16831');
  assert.equal(hostAddress('https://example.com/'), 'https://example.com');
  for (const bad of ['file:///x', 'http://user:pw@example.com', 'http://example.com/admin', 'https://example.com?k=1', '随便写']) {
    assert.equal(hostAddress(bad), null);
  }
});

test('单机版独立启动、拒绝外部访问、无注册写入，重开保留账号和记录，退出关闭服务', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-solo-'));
  const launch = () => startSolo({ runtime: process.execPath, root, base: path.resolve(__dirname, '..') });
  let one = await launch();
  t.after(async () => {
    await one.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const read = async p => {
    const r = await one.fetch(one.url + p);
    assert.equal(r.status, 200);
    return r.json();
  };
  for (const p of ['/api/notes/status', '/admin', '/api/admin/settings']) {
    assert.equal((await fetch(one.url + p)).status, 404);
  }
  assert.throws(() => one.fetch('https://example.com'), /断开/);
  assert.equal((await one.fetch(one.url + '/api/auth/register', { method: 'POST' })).status, 404);
  assert.equal((await read('/api/admin/status')).solo, true);
  for (const p of ['/admin', '/assets/looseleaf/admin-words.js', '/web/admin.js']) {
    assert.equal((await one.fetch(one.url + p)).status, 200);
    assert.equal((await fetch(one.url + p)).status, 404);
  }
  assert.equal((await read('/api/admin/settings')).gateway.hasKey, false);
  const configure = body => one.fetch(one.url + '/api/admin/personal-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const gateway = { provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'example' };
  const configured = await configure({ ...gateway, apiKey: 'example-test-only' });
  assert.equal(configured.status, 200);
  const config = await configured.json();
  assert.equal(JSON.stringify(config).includes('example-test-only'), false);
  assert.ok(config.modules.flatMap(m => m.calls).every(c => c.configured && c.model.model === 'example'));
  assert.equal((await configure({ ...gateway, model: 'example2', apiKey: '' })).status, 200);
  assert.equal((await configure({ ...gateway, baseUrl: 'https://other.invalid/v1', apiKey: '' })).status, 400);
  assert.equal((await read('/api/admin/settings')).gateway.baseUrl, gateway.baseUrl);
  assert.equal((await configure({ provider: '' })).status, 200);
  assert.equal((await read('/api/admin/settings')).gateway.hasKey, false);
  await configure({ ...gateway, apiKey: 'example-test-only' });
  assert.equal((await configure({ provider: 'mock' })).status, 200);
  assert.equal((await read('/api/admin/settings')).gateway.hasKey, false);
  const { user, today } = await read('/api/notes/status');
  assert.equal(user.name, '我的手账');
  const result = await one.fetch(one.url + '/api/notes/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId: 'op-test-solo', noteId: 'note-test-solo', workDate: today,
      body: '收拾桌面', formatVersion: 1, placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 } }),
  });
  assert.equal(result.status, 200);
  const sketch = require('./pen-sketch.cjs').buildSketch({
    title: '备份前的画板', shapes: [{ id: 'test', text: '到海边去' }], edges: [],
  }, { room: 960 }).body;
  const board = await one.fetch(one.url + '/api/notes/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId: 'op-test-sketch', noteId: 'note-test-sketch', workDate: today,
      body: sketch, formatVersion: 1, placement: { x: 30, y: 400, width: 680, height: 320, color: '#ffffff', z: 2 } }),
  });
  assert.equal(board.status, 200);
  assert.equal(await one.backupForUpgrade('1.0.2'), true);
  const backups = path.join(root, 'backups');
  const release = fs.readdirSync(backups).find(s => s.endsWith('_发布前-1.0.2'));
  assert.ok(release);
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(path.join(backups, release, 'data', 'doubear.sqlite'), { readOnly: true });
  try {
    const note = copy.prepare('SELECT body FROM notes WHERE note_id=?');
    assert.equal(note.get('note-test-solo').body, '收拾桌面');
    assert.equal(note.get('note-test-sketch').body, sketch);
  } finally { copy.close(); }
  assert.equal(await one.stop(), true);
  assert.equal(await one.backupForUpgrade('1.0.3'), false);
  await assert.rejects(fetch(one.url + '/api/version'));
  one = await launch();
  assert.equal((await read('/api/notes/status')).user.id, user.id);
  const day = await read('/api/notes/day?date=' + today);
  assert.equal(day.notes.find(n => n.noteId === 'note-test-solo').body, '收拾桌面');
  assert.equal(day.notes.find(n => n.noteId === 'note-test-sketch').body, sketch);
  assert.ok(fs.existsSync(path.join(root, 'data', 'doubear.sqlite')));
});

test('设置预加载仅提供实际语言和订阅，早到的切换不丢，不把主进程事件传入页面', () => {
  const bridges = {}, ipc = {};
  const listeners = {}, sent = [];
  const controls = { hidden: true, querySelector(selector) {
    return { addEventListener(type, fn) { assert.equal(type, 'click'); listeners[selector] = fn; } };
  } };
  let ready;
  const file = 'settings-preload.cjs';
  const { build } = require('./package.json');
  assert.ok(build.files.includes(file));
  assert.ok(build.extraResources.some(entry => entry.from === '../assets/looseleaf' && entry.to === 'assets/looseleaf' && !entry.filter));
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    document: {
      getElementById(id) { assert.equal(id, 'settingsControls'); return controls; },
      documentElement: { classList: { add(name) { assert.equal(name, 'settings-window'); } } },
    },
    window: { addEventListener(event, fn) { assert.equal(event, 'DOMContentLoaded'); ready = fn; } },
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld(key, value) { bridges[key] = value; } },
        ipcRenderer: {
          send(...args) { sent.push(args); },
          sendSync(channel) { assert.equal(channel, 'language:get'); return 'en'; },
          on(channel, fn) { ipc[channel] = fn; },
        },
      };
    },
  });
  assert.deepEqual(Object.keys(bridges), ['notePairLocale']);
  const bridge = bridges.notePairLocale;
  assert.deepEqual(Object.keys(bridge), ['initial', 'onChange']);
  assert.equal(bridge.initial, 'en');
  assert.deepEqual(Object.keys(ipc), ['language:changed']);
  const received = [];
  ipc['language:changed']({ sender: 'private' }, 'zh-CN');
  bridge.onChange((...args) => received.push(args));
  assert.deepEqual(received, []);
  ready();
  assert.equal(controls.hidden, false);
  for (const action of ['minimize', 'size', 'close']) {
    const click = listeners['[data-window="' + action + '"]'];
    click({ isTrusted: false });
    click({ isTrusted: true });
  }
  assert.deepEqual(sent, ['minimize', 'size', 'close'].map(action => ['settings:window', action]));
  ipc['language:changed']({ sender: 'private' }, 'en');
  assert.deepEqual(received, [['zh-CN'], ['en']]);
});

test('设置窗口首帧按设备语言取名，沙箱、同源口令、禁止导航及成功保存刷新条件不变', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-language-'));
  const solo = await startSolo({ runtime: process.execPath, root, base: path.resolve(__dirname, '..') });
  t.after(async () => {
    await solo.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const hooks = {};
  let saved = 0;
  const partition = { webRequest: {
    onCompleted(fn) { hooks.complete = fn; }, onBeforeSendHeaders(fn) { hooks.send = fn; },
  } };
  const session = { fromPartition(name, opts) {
    assert.equal(name, 'personal-settings');
    assert.deepEqual(opts, { cache: false });
    return partition;
  } };
  class BrowserWindow {
    constructor(options) { this.options = options; }
    actions = [];
    isDestroyed() { return this.actions.includes('close'); }
    isMaximized() { return this.actions.at(-1) === 'maximize'; }
    minimize() { this.actions.push('minimize'); }
    maximize() { this.actions.push('maximize'); }
    unmaximize() { this.actions.push('unmaximize'); }
    close() { this.actions.push('close'); }
    webContents = { mainFrame: {}, ipc: { on(event, fn) { hooks[event] = fn; } },
      setWindowOpenHandler(fn) { hooks.open = fn; }, on(event, fn) { hooks[event] = fn; } };
    loadURL(url) { this.url = url; }
  }
  for (const [locale, title] of [['en', 'NotePair · My settings'], ['zh-CN', 'NotePair · 我的设置']]) {
    const win = solo.openSettings({ BrowserWindow, session, locale, onSave() { saved++; } });
    assert.equal(win.options.title, title);
    assert.equal(win.options.frame, false);
    assert.equal(win.url, solo.url + '/admin#model');
    assert.deepEqual(win.options.webPreferences, {
      session: partition, preload: path.join(__dirname, 'settings-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    });
    assert.deepEqual(hooks.open(), { action: 'deny' });
    let blocked = false;
    hooks['will-navigate']({ preventDefault() { blocked = true; } });
    assert.ok(blocked);
    const control = hooks['settings:window'];
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    control({ ...event, sender: {} }, 'close');
    control({ ...event, senderFrame: {} }, 'minimize');
    control(event, 'maximize');
    assert.deepEqual(win.actions, []);
    for (const action of ['minimize', 'size', 'size', 'close', 'size']) control(event, action);
    assert.deepEqual(win.actions, ['minimize', 'maximize', 'unmaximize', 'close']);
  }
  const send = url => new Promise(resolve => hooks.send({ url, requestHeaders: {} }, resolve));
  const url = solo.url + '/api/admin/personal-model';
  assert.deepEqual(await send('https://outside.invalid/'), { cancel: true });
  assert.deepEqual(await send(solo.url + '/api/admin/folder-sync'), { cancel: true });
  assert.deepEqual(await send(solo.url + '/api/admin/folder-sync?test=1'), { cancel: true });
  const own = await send(solo.url + '/api/admin/status');
  assert.equal((await fetch(solo.url + '/api/admin/status', { headers: own.requestHeaders })).status, 200);
  hooks.complete({ url, statusCode: 400 });
  hooks.complete({ url: solo.url + '/api/admin/settings', statusCode: 200 });
  hooks.complete({ url: 'https://outside.invalid/api/admin/personal-model', statusCode: 200 });
  assert.equal(saved, 0);
  hooks.complete({ url, statusCode: 200 });
  assert.equal(saved, 1);
  await solo.stop();
  assert.deepEqual(await send(url), { cancel: true });
});
