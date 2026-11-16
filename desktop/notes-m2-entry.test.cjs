// 桌面入口的静态接线检查。真实窗口行为由 scripts/verify-sticky-seg1.mjs --town 验证。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(__dirname, 'sticky-prototype-preload.cjs'), 'utf8');
const PET = fs.readFileSync(path.join(__dirname, 'pet.js'), 'utf8');
const UPDATER = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');

test('安装版固定使用统一小镇，托盘和桌宠只公开小镇入口', () => {
  assert.match(MAIN, /const unifiedTown = app\.isPackaged \|\|/);
  assert.match(MAIN, /function readMode\(\) \{\s*if \(unifiedTown\) return 'notes'/);
  const menus = [...MAIN.matchAll(/unifiedTown \? \[([\s\S]*?)\] : \[/g)].map(match => match[1]);
  assert.equal(menus.length, 2);
  for (const menu of menus) {
    assert.match(menu, /打开豆豆小镇/);
    assert.doesNotMatch(menu, /便利贴体验|正式文字版|日记工作区/);
  }
});

test('小镇退出账号前先完成本机落盘，登录完成后回原窗口', () => {
  const account = MAIN.slice(MAIN.indexOf('async function openTownAccount'), MAIN.indexOf('function attachCalendarHost'));
  assert.match(account, /stickyPrototype\.flush\(\)[\s\S]*?api\/auth\/logout/);
  assert.match(account, /win\.destroy\(\);\s*stickyPrototype\.show\(true\)/);
});

test('正式存储由既有的贴纸窗口承载，不另开第二个窗口', () => {
  // 第 1 段：正式内容挂在已验的 M1 窗口上，存储本身 headless。
  assert.match(MAIN, /headless: true/);
  assert.match(MAIN, /createStickyNotesAdapter\(\{ notes: notesDesktop \}\)/);
  assert.match(MAIN, /backend,/);
  const core = fs.readFileSync(path.join(__dirname, 'notes-m2.cjs'), 'utf8');
  assert.match(core, /if \(headless\) return;/);
});

test('preload 只暴露固定业务操作，不给任意 URL/路径/代码执行', () => {
  const exposed = [...PRELOAD.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(
    exposed.sort(),
    [
      'add',
      'calendar',
      'composition',
      'dayMeta',
      'diag',
      'dragEnd',
      'dragStart',
      'exit',
      'feel',
      'flushReady',
      'get',
      'hide',
      'memory',
      'month',
      'openMemory',
      'passThrough',
      'onState',
      'onFocus',
      'onFlushRequest',
      'onNotice',
      'patch',
      'readImage',
      'recycle',
      'releasePhoto',
      'remove',
      'reportViewport',
      'restorePhoto',
      'reveal',
      'retry',
      'review',
      'reuseHistory',
      'uploadImage',
      'view',
    ].sort(),
  );
  // 不能有任意 IPC 通道、URL、fs 或 eval。
  assert.ok(!/ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/.test(PRELOAD), '通道名必须写死');
  assert.ok(!/require\(['"]node:(fs|child_process|http)/.test(PRELOAD));
  assert.ok(!/\bexec\b|\bspawn\b|\beval\b/.test(PRELOAD));
  assert.ok(PRELOAD.includes("'sticky-m1:state'"));
});

test('正式画板图片走独立资源接口', () => {
  const html = fs.readFileSync(path.join(__dirname, 'sticky-prototype.html'), 'utf8');
  assert.match(html, /id="addPhoto"/);
  assert.match(PRELOAD, /uploadImage: data => ipcRenderer.invoke\('sticky-m1:upload-image', data\)/);
  assert.match(PRELOAD, /readImage: id => ipcRenderer.invoke\('sticky-m1:read-image', id\)/);
});

test('退出与自动更新都等正式窗口把内容可靠落盘', () => {
  assert.match(MAIN, /app\.on\('before-quit', \(event\) =>[\s\S]{0,420}if \(await shutdownAll\(\)\) app\.quit\(\)/);
  assert.match(MAIN, /if \(notesDesktop && !\(await notesDesktop\.shutdown\(\)\)\.ok\) return false/);
  assert.match(MAIN, /prepareForUpdate: async \(\) =>[\s\S]{0,200}stickyPrototype\.flush\(\)/);
  assert.match(UPDATER, /opts\.prepareForUpdate/);
  assert.match(UPDATER, /Promise\.all\(\[fromWindow, fromMain\]\)/);
  assert.match(MAIN, /quitForUpdate: quitApp/);
});

test('桌宠拉贴在正式模式走正式记录，不再只限 M1', () => {
  assert.match(MAIN, /mode === 'm1' \|\| mode === 'notes'/);
  assert.match(MAIN, /stickyPrototype\?\.beginPetDrag\(\{ from, color: nextNoteColor \}\)/);
  // 创建入口仍由已验的贴纸窗口负责，正式存储不重复建贴。
  const core = fs.readFileSync(path.join(__dirname, 'sticky-prototype.cjs'), 'utf8');
  assert.match(core, /function beginPetDrag[\s\S]{0,700}const item = await add\(\)/);
  // 有动画层时同样只建一条正式记录，颜色与小纸预告一致。
  assert.match(core, /function beginPull[\s\S]{0,1600}const item = await add\(\{ color: paper, \.\.\.PULL_SIZE \}\)/);
  assert.match(PET, /noteMode = \(\) => mode === 'm1' \|\| mode === 'notes'/);
});

test('主进程通信复用会话 cookie，不把凭据交给页面或本机稿', () => {
  assert.match(MAIN, /async function sessionFetch/);
  assert.match(MAIN, /session\.defaultSession\.cookies\.get/);
  assert.match(MAIN, /fetchImpl: sessionFetch/);
  const notes = fs.readFileSync(path.join(__dirname, 'notes-m2.cjs'), 'utf8');
  // 本机恢复稿里只有正文与摆放，不写 cookie/token（token 只用于可见性竞态判断，与凭据无关）。
  assert.ok(!/cookie/i.test(notes), '本机模块不应出现 cookie');
  assert.ok(!/doubear_user|sessionToken|authToken/i.test(notes), '本机模块不应接触会话凭据');
  const persistPart = notes.slice(notes.indexOf('function serialize'), notes.indexOf('function recordFromServer'));
  assert.ok(!/token|cookie/i.test(persistPart), '落盘字段里不能带凭据');
});

test('旧日记入口与 M1 继续可用，不被正式模式改坏', () => {
  assert.match(MAIN, /loadURL\(config\.serverUrl\)/, '旧日记工作区仍加载主机网页');
  assert.match(MAIN, /createStickyPrototype\(\{/);
  // 三个模式在 showWork 里都还接得上。
  const showWork = MAIN.slice(MAIN.indexOf('function showWork'), MAIN.indexOf('function createTray'));
  assert.match(showWork, /mode === 'm1'/);
  assert.match(showWork, /mode === 'notes'/);
});

test('打包清单：小镇、编辑器、相纸与动画层进入两条路径，旧 M2 独立窗口仅保留开发源码', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  const files = [
    'notes-m2.cjs', 'sticky-prototype.html', 'sticky-prototype.js', 'note-editor.js', 'photo-card.js',
    'fx-layer.cjs', 'fx-preload.cjs', 'fx.html', 'fx.css', 'fx.js', 'feel.json',
  ];
  for (const name of files) {
    assert.ok(pkg.build.files.includes(name), `package.json 缺 ${name}`);
    assert.ok(build.includes(`'${name}'`), `build-desktop.ps1 缺 ${name}`);
    assert.ok(fs.existsSync(path.join(__dirname, name)), `文件不存在：${name}`);
  }
  assert.ok(pkg.build.files.includes('note-editor/**'));
  for (const old of ['notes-m2-preload.cjs', 'notes-m2.html', 'notes-m2.css', 'notes-m2.js']) {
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
    assert.ok(build.includes(`'${dep}'`), `build-desktop.ps1 缺 main.cjs 依赖 ${dep}`);
  }
});
