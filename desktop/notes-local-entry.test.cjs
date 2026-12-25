// 桌面入口的接线与手势检查。真实窗口行为由 scripts/verify-town.mjs --town 验证。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(__dirname, 'town-preload.cjs'), 'utf8');
const PET = fs.readFileSync(path.join(__dirname, 'pet.js'), 'utf8');
const UPDATER = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');

test('只有统一小镇一种形态，托盘和桌宠菜单不再有模式切换', () => {
  assert.doesNotMatch(MAIN, /unifiedTown|readMode|setMode|sticky-m1-mode|notes-m2-mode/);
  assert.match(MAIN, /languages\.text\('open'\)/);
  assert.match(fs.readFileSync(path.join(__dirname, 'language-menu.cjs'), 'utf8'), /打开面板/);
  assert.doesNotMatch(MAIN, /便利贴体验|正式文字版|日记工作区/);
  assert.doesNotMatch(PET, /\bmode\b|\btown\b/);
});

test('小镇退出账号前先完成本机落盘，登录完成后回原窗口', () => {
  const account = MAIN.slice(MAIN.indexOf('async function openTownAccount'), MAIN.indexOf('function showLoginWindow'));
  assert.match(account, /town\.flush\(\)[\s\S]*?api\/auth\/logout/);
  assert.match(account, /win\.destroy\(\);\s*town\.show\(true\)/);
});

test('正式存储不开窗口，由小镇窗口呈现', () => {
  assert.match(MAIN, /backend = createStickyNotesAdapter\(\{ notes: notesDesktop \}\)/);
  assert.match(MAIN, /backend,/);
  const core = fs.readFileSync(path.join(__dirname, 'notes-local.cjs'), 'utf8');
  assert.doesNotMatch(core, /BrowserWindow|ipcMain|headless/);
});

test('preload 只暴露固定业务操作，不给任意 URL/路径/代码执行', () => {
  const exposed = [...PRELOAD.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(
    exposed.sort(),
    [
      'add',
      'clip',
      'composition',
      'copyText',
      'cursor',
      'dayMeta',
      'dragEnd',
      'dragStart',
      'drawerPull',
      'drinks',
      'exit',
      'exportSketch',
      'onSketchProgress',
      'feel',
      'floatSize',
      'flushReady',
      'fold',
      'get',
      'hide',
      'installUpdate',
      'kbMemo',
      'keys',
      'keysStatus',
      'initial',
      'onChange',
      'hiddenDrinks',
      'letterRead',
      'letters',
      'month',
      'offerPhoto',
      'openKb',
      'openHandbook',
      'openFirstPage',
      'openPhotos',
      'openOriginal',
      'passThrough',
      'paperCopy',
      'paperCancel',
      'paperPaste',
      'paperUndo',
      'onState',
      'onFocus',
      'onFlushRequest',
      'onNotice',
      'onUpdate',
      'onKbHome',
      'onKbOriginal',
      'onLanding',
      'onMaximized',
      'onMotion',
      'onPassReset',
      'onSketchPhoto',
      'onSketchSticker',
      'patch',
      'readImage',
      'recall',
      'recycle',
      'remove',
      'reportViewport',
      'resizeBoard',
      'reveal',
      'review',
      'reuseHistory',
      'saveImage',
      'doodleCopy',
      'doodlePaste',
      'doodleTemplate',
      'templateView',
      'toggleMaximize',
      'sketchImageIn',
      'sketchImageOut',
      'spawnTrayBox',
      'stars',
      'sticker',
      'updateStatus',
      'uploadImage',
      'view',
    ].sort(),
  );
  // 不能有任意 IPC 通道、URL、fs 或 eval。
  assert.ok(!/ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/.test(PRELOAD), '通道名必须写死');
  assert.ok(!/require\(['"]node:(fs|child_process|http)/.test(PRELOAD));
  assert.ok(!/\b(exec|spawn|eval)\s*\(/.test(PRELOAD));
  assert.ok(PRELOAD.includes("'town:state'"));
  assert.ok(PRELOAD.includes("exportSketch: (id, body, locale) => ipcRenderer.invoke('town:export-sketch', id, body, locale)"));
  assert.ok(PRELOAD.includes("onSketchProgress: fn => ipcRenderer.on('town:sketch-progress', (_event, data) => fn(data))"));
  assert.ok(PRELOAD.includes("'town:doodle-template'"));
  assert.match(PRELOAD, /openHandbook: \(\) => ipcRenderer\.send\('town:open-handbook'\),/);
  assert.doesNotMatch(PRELOAD, /town:sketch-(assist|place)/);
});

test('画板相纸和草图插图都用独立资源接口，跨窗口送图走固定通道', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  // 顶部不再有文字按钮、放大镜和小镇场景图；图片靠拖进、粘贴进画板。
  assert.doesNotMatch(html, /id="(addPhoto|add|history|openMemory)"|town-closed\.png/);
  assert.match(PRELOAD, /uploadImage: data => ipcRenderer.invoke\('town:upload-image', data\)/);
  assert.match(PRELOAD, /readImage: \(assetId, noteId, srcRev\) => ipcRenderer.invoke\('town:read-image', assetId, noteId, srcRev\)/);
  assert.match(PRELOAD, /sketchImageIn: data => ipcRenderer.invoke\('town:sketch-image-in', data\)/);
  assert.match(PRELOAD, /sketchImageOut: data => ipcRenderer.invoke\('town:sketch-image-out', data\)/);
  assert.match(PRELOAD, /offerPhoto: data => ipcRenderer.invoke\('town:offer-photo', data\)/);
  assert.match(PRELOAD, /onSketchPhoto: fn => ipcRenderer.on\('town:sketch-photo', \(_event, data\) => fn\(data\)\)/);
  assert.match(PRELOAD, /sticker: data => ipcRenderer.invoke\('town:sticker', data\)/);
  assert.match(PRELOAD, /onSketchSticker: fn => ipcRenderer.on\('town:sketch-sticker', \(_event, data\) => fn\(data\)\)/);
  assert.match(PRELOAD, /cursor: \(\) => ipcRenderer.invoke\('town:cursor'\)/, '桌面贴问鼠标在哪（11-25）');
});

test('退出与自动更新都等正式窗口把内容可靠落盘', () => {
  assert.match(MAIN, /requestQuit: requestQuitFromPen/);
  assert.match(MAIN, /if \(notesDesktop && !\(await notesDesktop\.shutdown\(\)\)\.ok\) return false/);
  assert.match(MAIN, /prepareForUpdate: async \(\) =>[\s\S]{0,200}town\.flush\(\)/);
  assert.match(UPDATER, /opts\.prepareForUpdate/);
  assert.match(UPDATER, /Promise\.all\(\[fromWindow, fromMain\]\)/);
  assert.match(MAIN, /quitForUpdate: quitApp/);
});

// 用主进程的真实退出函数配合窗口和管道替身，不触发桌面或读写资料。
function quitHarness() {
  const calls = [];
  const app = new (require('node:events').EventEmitter)();
  const ctx = {
    app, quitting: false, soloCheck: false, restartRequested: false,
    userExit: false, client: false, localUpdate: null, pendingOpen: null, config: {},
    settingsWindow: null, fxLayer: null, petDrag: null, petFling: null,
    clearPetRestoreTimers() {},
    quitApp() { app.quit(); },
    pen: { settle: () => calls.push('queue'), close: () => calls.push('pipe') },
    town: {
      flush() { calls.push('window'); return { ok: true }; },
      shutdown() { calls.push('town'); },
      isVisible: () => false, show() { calls.push('show'); },
    },
    notesDesktop: { shutdown() { calls.push('draft'); return { ok: true }; } },
    desktopTray: { stop() { calls.push('tray'); } },
    keyCount: { stop() { calls.push('keys'); } },
    updater: { installOnQuit() { calls.push('update'); } },
    personal: { stop() { calls.push('solo'); } },
  };
  app.quit = () => {
    let prevented = false;
    app.emit('before-quit', { preventDefault() { prevented = true; } });
    if (!prevented) calls.push('exit');
  };
  const code = MAIN.slice(MAIN.indexOf('let quitSettled'), MAIN.indexOf('app.whenReady().then'));
  require('node:vm').runInNewContext(code, ctx);
  return { ctx, calls };
}

test('菜单退出等待正在运行的命令，重复退出不重复保存', async () => {
  const { ctx, calls } = quitHarness();
  const waiting = Promise.withResolvers();
  ctx.pen.settle = () => { calls.push('queue'); return waiting.promise; };
  ctx.app.quit();
  ctx.app.quit();
  assert.deepEqual(calls, ['queue']);
  waiting.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['queue', 'window', 'draft', 'pipe', 'tray', 'keys', 'update', 'solo', 'town', 'exit']);
});

test('命令退出不等自身。编辑中或本机存稿失败均可重试，回执发完后才正常退出', async () => {
  const { ctx, calls } = quitHarness();
  let finish;
  const quit = () => ctx.requestQuitFromPen(fn => { finish = fn; });
  const flush = ctx.town.flush, shutdown = ctx.notesDesktop.shutdown;
  ctx.town.flush = () => ({ ok: false });
  assert.equal(await quit(), false);
  ctx.town.flush = flush;
  ctx.notesDesktop.shutdown = () => ({ ok: false });
  assert.equal(await quit(), false);
  assert.equal(ctx.quitting, false);
  assert.equal(finish, undefined);
  assert.deepEqual(calls.splice(0), ['show', 'window', 'show']);
  ctx.notesDesktop.shutdown = shutdown;
  assert.equal(await quit(), true);
  assert.deepEqual(calls, ['window', 'draft', 'pipe', 'tray', 'keys', 'update', 'solo', 'town']);
  finish();
  assert.equal(calls.at(-1), 'exit');
});

test('新版下好了：点开包裹马上装；离开一会儿自己装（11-27）；不点就在退出时装', () => {
  const check = UPDATER.match(/async function checkNow\(\) \{[\s\S]*?\n  \}\n/)[0];
  assert.doesNotMatch(check, /launchInstaller|quitForUpdate/, '下载完不能绕过保存直接装');
  assert.match(check, /ready = \{ file, manifest, forced: [^\n]+\n\s*setStatus\(readyStatus\(\)\);\s*tryAutoInstall\(\)/);
  const auto = UPDATER.match(/function tryAutoInstall\(\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(auto, /idle < wait\) return;[\s\S]*install\(\)/, '自动装也走 install：先保存好再装');
  const install = UPDATER.match(/async function install\(\) \{[\s\S]*?\n  \}\n/)[0];
  assert.match(install, /await askReady\(\)[\s\S]*launchInstaller\(ready\.file, true\)[\s\S]*quitForUpdate\(\)/, '点开后先保存好、小窗摆出来，再退出');
  assert.match(UPDATER, /async function installOnQuit\(\) \{[\s\S]{0,200}launchInstaller\(ready\.file, false\)/, '退出时装，装完不重新打开');
  const shutdown = MAIN.slice(MAIN.indexOf('async function shutdownAll()'), MAIN.indexOf("app.on('before-quit'"));
  assert.match(shutdown, /notesDesktop\.shutdown\(\)\)\.ok\) return false;[\s\S]*await updater\?\.installOnQuit\(\);[\s\S]*await personal\?\.stop\(\);[\s\S]*quitSettled = true/, '确认本机稿保存完毕，才可安装更新、关闭单机服务和退出');
  // 只有桌宠和小镇画板能点开安装。
  assert.match(MAIN, /'pet:update-install', event => \(fromPet\(event\)/);
  assert.match(MAIN, /'town:update-install', event => \(fromBoard\(event\)/);
  const helper = fs.readFileSync(path.join(__dirname, 'install-update.ps1'), 'utf8');
  assert.match(helper, /\$form\.Add_Shown\(\{ Set-Shown \}\)/, '小窗摆出来才让手账熊退出');
  assert.doesNotMatch(helper, /\[Math\]::M(in|ax)\(1, /, 'PowerShell 会挑整数版本，把 0.4 截成 0');
});

test('桌宠拉贴走正式记录，颜色与小纸预告一致', () => {
  assert.ok(MAIN.includes('town?.beginPetDrag({ from, color: nextNoteColor })'));
  const core = fs.readFileSync(path.join(__dirname, 'town.cjs'), 'utf8');
  assert.match(core, /function beginPull[\s\S]*?const item = await add\(\{ color: paper, \.\.\.PULL_SIZE\b/);
  assert.ok(!core.includes('sticky-m1.json') && !core.includes('persist()'), '样例存储已移除');
});

// 执行真实桌宠脚本，用虚拟时钟在纸刚露出、仍处于双击间隔时按住。
function grabCue() {
  const events = [];
  const timers = new Map();
  let now = 1000;
  const element = () => ({
    classList: { toggle() {}, add() {}, remove() {} }, style: { removeProperty() {}, setProperty(k, v) { this[k] = v; } },
    dataset: {}, setAttribute(k, v) { this[k] = v; },
    addEventListener(type, fn) { this[type] = fn; },
    setPointerCapture() {}, getAttribute() {}, querySelector: () => element(),
    getBoundingClientRect: () => ({ left: 35, top: 50, width: 18, height: 12 }),
    offsetWidth: 18, offsetHeight: 12,
  });
  const nodes = {};
  const document = { ...element(), body: element(), getElementById: id => nodes[id] ??= element() };
  let update;
  const window = { ...element(), screenX: 100, screenY: 50, doubear: {
    onUpdate(fn) { update = fn; },
    select() {}, onClearSelection() {}, onCueColor() {},
    noteStart: () => events.push('start'), noteEnd: () => events.push('end'), toggle: () => events.push('toggle'),
  } };
  const NotePair = require('../assets/looseleaf/language.js').create('zh-CN');
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, 'board-words.js'), 'utf8'), { NotePair });
  require('node:vm').runInNewContext(PET, {
    NotePair,
    document, window, performance: { now: () => now }, matchMedia: () => ({ matches: true }),
    Image: class { decode() { return Promise.resolve(); } },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; }, clearTimeout(ms) { timers.delete(ms); },
    getComputedStyle: () => ({ getPropertyValue: () => '-4' }),
  });
  const pointer = { button: 0, pointerId: 1, screenX: 145, screenY: 105, preventDefault() {}, stopPropagation() {} };
  nodes.pet.pointerdown(pointer);
  window.pointerup(pointer);
  now += 360;
  timers.get(320)();
  assert.equal(nodes.noteCue.hidden, false);
  nodes.newNote.pointerdown(pointer);
  return { events, paper: nodes.newNote, pointer, double: () => document.dblclick({ ...pointer, target: nodes.newNote }),
    parcel: nodes.parcel, update, change: NotePair.set };
}

test('有熊换语言时只更新包裹说明，保留版本、进度和正在拖出的纸', () => {
  const { events, parcel, update, change, pointer, paper } = grabCue();
  update({ phase: 'downloading', version: '1.2.3', progress: 0.25 });
  assert.equal(parcel['aria-label'], '新版 1.2.3 正在下载');
  change('en');
  assert.equal(parcel['aria-label'], 'Downloading version 1.2.3');
  assert.equal(parcel.style['--p'], '0.25');
  update({ phase: 'ready', version: '1.2.3' });
  assert.equal(parcel['aria-label'], 'Install version 1.2.3');
  change('zh-CN');
  assert.equal(parcel['aria-label'], '新版 1.2.3，点开换上');
  assert.deepEqual(events, []);
  const moved = { ...pointer, screenX: 170 };
  paper.pointermove(moved);
  change('en');
  paper.pointerup(moved);
  assert.deepEqual(events, ['start', 'end']);
});

test('口袋小纸刚出现就能拉出，松手和丢失捕获只结算一次，随后双击事件不打开小镇', () => {
  const { events, paper, pointer, double } = grabCue();
  const moved = { ...pointer, screenX: 170 };
  paper.pointermove(moved);
  assert.deepEqual(events, ['start']);
  paper.pointerup(moved);
  paper.lostpointercapture(moved);
  double();
  assert.deepEqual(events, ['start', 'end']);
});

test('双击第二下落在口袋小纸上，轻微抖动只打开小镇', () => {
  const { events, paper, pointer, double } = grabCue();
  const jitter = { ...pointer, screenX: 148 };
  paper.pointermove(jitter);
  paper.pointerup(jitter);
  double();
  assert.deepEqual(events, ['toggle']);
});

test('主进程通信复用会话 cookie，不把凭据交给页面或本机稿', () => {
  assert.match(MAIN, /async function sessionFetch/);
  assert.match(MAIN, /session\.defaultSession\.cookies\.get/);
  assert.match(MAIN, /fetchImpl: sessionFetch/);
  const notes = fs.readFileSync(path.join(__dirname, 'notes-local.cjs'), 'utf8');
  const store = fs.readFileSync(path.join(__dirname, 'local-note-store.cjs'), 'utf8');
  // 本机恢复稿里只有正文与摆放，不写 cookie/token。
  assert.ok(!/cookie/i.test(notes), '本机模块不应出现 cookie');
  assert.ok(!/cookie/i.test(store), '本机暂存不应出现 cookie');
  assert.ok(!/doubear_user|sessionToken|authToken/i.test(notes + store), '本机模块不应接触会话凭据');
  const persistPart = store.slice(store.indexOf('function serialize'), store.indexOf('class LocalNoteStore'))
    + notes.slice(notes.indexOf('function hydrate'), notes.indexOf('function recordFromServer'));
  assert.ok(persistPart.includes('function serialize') && persistPart.includes('function hydrate'));
  assert.ok(!/token|cookie/i.test(persistPart), '落盘字段里不能带凭据');
});

test('登录仍用主机网页窗口，登录后回到小镇', () => {
  assert.ok(MAIN.includes('loadURL(config.serverUrl)'));
  assert.ok(MAIN.includes('createTown({'));
  const showWork = MAIN.slice(MAIN.indexOf('function showWork'), MAIN.indexOf('async function openTownLogin'));
  assert.match(showWork, /townLogin/);
  assert.ok(showWork.includes('town?.show'));
});

test('Windows 预组装使用应用清单，小镇与动画文件齐全', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  assert.match(build, /foreach \(\$entry in \$pkg\.build\.files\)/);
  const files = [
    'notes-local.cjs', 'town.html', 'town.js',
    'town-welcome.css', 'town-welcome.js', 'town-copy-sign.js', 'town-copy-sign.css', 'town-example.js',
    'town-drinks.js', 'town-stamps.js', 'town-calendar.js', 'town-kit.js', 'town-sheets.js', 'town-float.js', 'town-boot.js',
    'note-editor.js', 'photo-card.js',
    'fx-layer.cjs', 'fx-preload.cjs', 'fx.html', 'fx.css', 'fx.js', 'feel.json',
  ];
  for (const name of files) {
    assert.ok(pkg.build.files.includes(name), `package.json 缺 ${name}`);
  }
  assert.ok(pkg.build.files.includes('note-editor/**'));
  // 干净检出时还没有 exe，核对它的编译入口和源码。预组装再检查实际产物。
  const generated = new Map([
    ['keycount/keycount.exe', 'keycount/KeyCount.cs'],
    ['tray-helper/tray-helper.exe', 'tray-helper/TrayHelper.cs'],
  ]);
  for (const entry of pkg.build.files) {
    if (entry === 'app-config.json') continue;
    if (generated.has(entry)) {
      const script = `build-${entry.split('/')[0]}.ps1`;
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'scripts', script)));
      assert.ok(build.includes(`& (Join-Path $PSScriptRoot '${script}') -Force`));
    }
    const source = generated.get(entry) ?? entry.replace(/\/\*\*$/, '');
    assert.ok(fs.existsSync(path.join(__dirname, source)), `打包源文件不存在：${source}`);
  }
  for (const old of ['notes-m2-preload.cjs', 'notes-m2.html', 'notes-m2.css', 'notes-m2.js', 'calendar-window.cjs', 'calendar-preload.cjs']) {
    assert.ok(!pkg.build.files.includes(old));
    assert.ok(!build.includes(`'${old}'`));
  }
  // 主进程 require 的本地模块都必须在包里。
  for (const match of MAIN.matchAll(/require\('\.\/([^']+)'\)/g)) {
    const dep = match[1];
    assert.ok(
      fs.existsSync(path.join(__dirname, dep)),
      `main.cjs 依赖 ${dep} 不存在`,
    );
    assert.ok(pkg.build.files.includes(dep), `打包清单缺 main.cjs 依赖 ${dep}`);
  }
});

test('桌面舞台预加载白名单：只暴露收纳盒与图标业务方法，通道名写死', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'tray-stage-preload.cjs'), 'utf8');
  const names = [...preload.matchAll(/^\s{2}(\w+):/gm)].map((match) => match[1]).sort();
  assert.deepEqual(names, [
    'beginRename',
    'contextMenu',
    'copyItems',
    'deleteItem',
    'dissolveBox',
    'dragFile',
    'dragTarget',
    'dropExternal',
    'filePath',
    'focusWindow',
    'getFeel',
    'getState',
    'launchItem',
    'moveLoose',
    'onBlur',
    'onState',
    'pasteItems',
    'putItem',
    'removeItem',
    'renameItem',
    'setStageShape',
    'stageReady',
    'updateBox',
  ]);
  assert.match(preload, /getFeel: \(\) => ipcRenderer\.invoke\('tray:feel'\)/);
  assert.match(preload, /copyItems: \(keys\) => ipcRenderer\.invoke\('tray:copy-items', \{ keys \}\)/);
  assert.match(preload, /dragTarget: \(point\) => ipcRenderer\.invoke\('tray:drag-target', point\)/);
  assert.match(preload, /dragFile: \(key, boxId\) => ipcRenderer\.invoke\('tray:drag-file', \{ key, boxId, at: Date\.now\(\) \}\)/);
  assert.match(preload, /pasteItems: \(boxId\) => ipcRenderer\.invoke\('tray:paste-items', \{ boxId \}\)/);
  assert.match(preload, /stageReady: \(\) => ipcRenderer\.send\('tray:stage-ready'\)/);
  assert.ok(!/ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/.test(preload), '通道名必须写死');
});

test('桌面入口禁用原生遮挡检测并接通休眠/解锁恢复', () => {
  assert.match(MAIN, /appendSwitch\('disable-features',\s*'CalculateNativeWinOcclusion'\)/);
  assert.match(MAIN, /powerMonitor\.on\('resume',\s*onPowerWake\)/);
  assert.match(MAIN, /powerMonitor\.on\('unlock-screen',\s*onPowerWake\)/);
});

test('桌面小熊支持多屏原位恢复，并在 pet.json 合并保存小镇窗口位置与大小', () => {
  assert.match(MAIN, /function workAreaForSavedRect\(/);
  assert.match(MAIN, /getAllDisplays/);
  assert.match(MAIN, /const prev = readJson\(petStateFile\(\), \{\}\);[\s\S]*next\.x = bounds\.x;/);
  assert.match(MAIN, /readBounds:\s*readTownBounds,\s*saveBounds:\s*saveTownBounds/);
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
    assert.ok(MAIN.includes(`'${ev}'`), `应监听 ${ev}`);
  }
  assert.match(MAIN, /onPowerWake[\s\S]*scheduleRestorePetPosition\(\)/);
  assert.match(MAIN, /shutdownAll\(\)[\s\S]*if \(petDrag\)[\s\S]*savePetPosition\(\)/);
});

test('桌面小熊在拔屏、熄屏漂移后按期望位置归位，不覆盖已存坐标', () => {
  const vm = require('node:vm');
  const { EventEmitter } = require('node:events');
  const petSize = require('./pet-size.cjs');
  const px = petSize.petPx ?? petSize.sizePx(50);
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const secondary = { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };
  let displays = [primary, secondary];
  let saved = { x: 2200, y: 300, size: 50 };
  let writes = 0;
  let pos = [2200, 300];
  const entry = MAIN.slice(MAIN.indexOf('function workAreaForSavedRect'), MAIN.indexOf('function showWork('));
  const fake = {
    ...petSize,
    ...(typeof petSize.petPx !== 'number' ? { petScale: 50, petPx: px } : {}),
    path, __dirname,
    screen: {
      getAllDisplays: () => displays,
      getPrimaryDisplay: () => primary,
      getDisplayMatching: () => primary,
    },
    petStateFile: () => 'pet.json',
    readJson: () => saved,
    writeJson: (_, value) => { writes += 1; saved = value; },
    languages: { text: () => 'NotePair' },
    BrowserWindow: class extends EventEmitter {
      constructor(options) { super(); pos = [options.x, options.y]; }
      isDestroyed() { return false; }
      getPosition() { return [...pos]; }
      setPosition(x, y) { pos = [x, y]; }
      getBounds() { return { x: pos[0], y: pos[1], width: px, height: petSize.petHeight(px) }; }
      loadFile() {}
      setAlwaysOnTop() {}
    },
  };
  const ctx = vm.createContext(fake);
  vm.runInContext(entry + '\nlet petWin = null, petDrag = null, petFling = null, quitting = false; createPet();', ctx);
  assert.deepEqual(pos, [2200, 300]);
  // 模拟 Windows 熄屏/拔副屏后把窗口挤回主屏默认角。
  displays = [primary];
  pos = [1806, 906];
  vm.runInContext('restorePetPosition();', ctx);
  assert.deepEqual(pos, [1830, 300], '副屏断开时临时钳在主屏内且保留 y');
  assert.equal(writes, 0, '被动归位不得覆盖 pet.json');
  assert.deepEqual(saved, { x: 2200, y: 300, size: 50 });
  // 副屏恢复后按原期望坐标归位。
  displays = [primary, secondary];
  vm.runInContext('restorePetPosition();', ctx);
  assert.deepEqual(pos, [2200, 300]);
  assert.equal(writes, 0);
});

test('相纸胶带放大封顶、缩小等比，雏菊贴花已移除但旧记录可兼容', async () => {
  const theme = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(theme, /\.photo-card-face \.polaroid__tape\s*\{[^}]*width:\s*38%;[^}]*max-width:\s*92px;/);
  assert.match(theme, /\.photo-card-face \.polaroid__tape--top\s*\{[^}]*left:\s*50%;[^}]*translateX\(-50%\)/);
  assert.doesNotMatch(theme, /polaroid__flower/);
  const townHtml = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  assert.doesNotMatch(townHtml, /value="daisy"/);
  const { decoratePhoto } = await import(require('node:url').pathToFileURL(path.join(__dirname, 'photo-card.js')).href);
  const appended = [];
  decoratePhoto({ append: (el) => appended.push(el) }, { frame: 'daisy' });
  assert.equal(appended.length, 0, '旧 daisy 记录不再渲染贴花');
});

test('相纸原图飞出/飞回保持 ⋯ 展开、手账风吸附样式浮盘去角度、旋转贴纸已更新', () => {
  const townHtml = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const townJs = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const townBoot = fs.readFileSync(path.join(__dirname, 'town-boot.js'), 'utf8');
  const townCss = fs.readFileSync(path.join(__dirname, 'town.css'), 'utf8');
  assert.match(townHtml, /<aside id="photoSettings" class="photo-style-pop"[^>]*hidden/);
  assert.doesNotMatch(townHtml, /name="rot"/);
  assert.match(townHtml, /data-frame="sage-tape"/);
  assert.match(townHtml, /data-tape-layout="top"/);
  assert.match(townHtml, /data-tape-count="1"/);
  assert.match(townHtml, /data-msg="photo\.frameLabel"/);
  assert.match(townHtml, /data-msg="photo\.tapeLayoutLabel"/);
  assert.match(townHtml, /data-msg="photo\.tapeCountLabel"/);
  assert.match(townJs, /if \(name !== 'original'\) closeMenus\(\); run\(\);/);
  assert.match(townJs, /function photoFlipTransform\(/);
  assert.match(townJs, /function closeOriginal\(/);
  assert.match(townJs, /function closePhotoSettings\(/);
  assert.match(townJs, /rotate:.*#ffe178.*#4a97d2.*#e05832/);
  assert.match(townBoot, /originalPhoto'\)\?\.open[\s\S]*closeOriginal\(\); return;/);
  assert.match(townCss, /\.photo-style-pop\s*\{/);
  assert.match(townCss, /\.photo-style-pop \.pop-row\.is-disabled\s*\{/);
  assert.match(townCss, /#originalPhoto\.is-open::backdrop/);
});

test('复制签和选中复制共用一份规则，勾选框、要点、序号、缩进留着，标题和胶带的记号去掉', async () => {
  const { copyableText } = await import(require('node:url').pathToFileURL(path.join(__dirname, 'note-editor', 'shared.js')).href);
  assert.equal(
    copyableText('❖标题\n☐ 待办\n◐ ❖做到一半的标题\n　　• 要点\n1. 第一件\n〓②分段\n☑ ❖勾过的标题\n\n'),
    '标题\n☐ 待办\n◐ 做到一半的标题\n　　• 要点\n1. 第一件\n分段\n☑ 勾过的标题',
  );
  const TOWN = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const WRITE = fs.readFileSync(path.join(__dirname, 'note-editor', 'write.js'), 'utf8');
  assert.match(TOWN, /entry\.instance\.copyText\(\)/, '复制签走编辑器的 copyText');
  assert.match(WRITE, /addEventListener\('copy'/, '选中复制有自己的处理');
  assert.doesNotMatch(TOWN, /function noteCopyText/, '规则只留一份');
});
