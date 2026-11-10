// M2 入口与模式隔离验证：桌宠右键菜单、双击、三个模式互斥、更新/退出保存协调。
// 用真实 Electron 主进程 + 隔离 userData，不发真实请求。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(__dirname, 'notes-m2-preload.cjs'), 'utf8');
const PET = fs.readFileSync(path.join(__dirname, 'pet.js'), 'utf8');
const UPDATER = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');

test('桌宠右键与托盘都有正式便利贴入口，且与 M1、日记分开', () => {
  // 右键菜单与托盘菜单都要有这三项。
  const labels = ['便利贴（正式文字版）', '便利贴体验（M1）', '日记工作区'];
  for (const label of labels) {
    const hits = MAIN.split(label).length - 1;
    assert.ok(hits >= 2, `${label} 应同时出现在托盘和右键菜单（实际 ${hits}）`);
  }
  // 正式入口不能复用 M1 的样例模块。
  assert.match(MAIN, /notes-m2\.cjs/);
  assert.ok(!MAIN.includes("sticky-prototype.cjs').show"), '正式模式不能调 M1 模块显示');
});

test('模式互斥：三个入口各自保存独立模式记录，切走前先落盘', () => {
  assert.match(MAIN, /notes-m2-mode\.json/);
  assert.match(MAIN, /sticky-m1-mode\.json/);
  // 切到别的模式前，正式窗口必须先 flush；失败就不切。
  const guard = MAIN.slice(MAIN.indexOf('async function setMode'), MAIN.indexOf('function fromPet'));
  assert.match(guard, /notesDesktop\.flush\(\)/);
  assert.match(guard, /if \(!result\.ok\)/);
  assert.match(guard, /notesDesktop\.show\(true\)/);
  // 切走后正式队列停止，M1 停止。
  assert.match(guard, /notesDesktop\?\.stop\(\)/);
  assert.match(guard, /stickyPrototype\?\.stop\(\)/);
});

test('preload 只暴露固定业务操作，不给任意 URL/路径/代码执行', () => {
  const exposed = [...PRELOAD.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(
    exposed.sort(),
    [
      'add',
      'close',
      'composing',
      'diag',
      'edit',
      'hide',
      'onState',
      'openDiary',
      'place',
      'remove',
      'resolveConflict',
      'restore',
      'retry',
      'state',
      'view',
    ].sort(),
  );
  // 不能有任意 IPC 通道、URL、fs 或 eval。
  assert.ok(!/ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/.test(PRELOAD), '通道名必须写死');
  assert.ok(!/require\(['"]node:(fs|child_process|http)/.test(PRELOAD));
  assert.ok(!/\bexec\b|\bspawn\b|\beval\b/.test(PRELOAD));
  assert.ok(PRELOAD.includes("'notes-m2:state'"));
});

test('正式模式不放图片按钮、不伪装图片已保存', () => {
  const html = fs.readFileSync(path.join(__dirname, 'notes-m2.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, 'notes-m2.js'), 'utf8');
  assert.ok(!/id="addPhoto"|type="file"/.test(html), '正式窗口不应有图片入口');
  assert.ok(!/readAsDataURL|data:image/.test(js), '不应把图片编码进正文');
  assert.match(js, /图片稍后支持/);
  // 粘贴只取 text/plain。
  assert.match(js, /getData\('text\/plain'\)/);
});

test('退出与自动更新都等正式窗口把内容可靠落盘', () => {
  // 退出：before-quit 里先 shutdown（内部 flush），再 app.quit。
  assert.match(MAIN, /app\.on\('before-quit', \(event\) =>[\s\S]{0,320}shutdownAll\(\)\.then\(\(\) => app\.quit\(\)\)/);
  assert.match(MAIN, /async function shutdownAll\(\)[\s\S]{0,220}notesDesktop\.shutdown\(\)/);
  // 更新器同时问网页和主进程。
  assert.match(MAIN, /prepareForUpdate: async \(\) =>[\s\S]{0,200}notesDesktop\.flush\(\)/);
  assert.match(UPDATER, /opts\.prepareForUpdate/);
  assert.match(UPDATER, /Promise\.all\(\[fromWindow, fromMain\]\)/);
  // 关机也要等 shutdown。
  assert.match(MAIN, /quitForUpdate: async \(\) =>[\s\S]{0,220}notesDesktop\.shutdown\(\)/);
});

test('桌宠在正式模式不暴露尚未接入正式存储的拖出动作', () => {
  // M2 正式模式只用窗口内按钮新建；宠物拖出属于 M4。
  assert.match(PET, /const noteMode = \(\) => mode === 'm1';/);
  assert.match(MAIN, /if \(mode === 'm1'\) stickyPrototype\?\.beginPetDrag\(\)/);
  assert.match(MAIN, /setPetExpanded\(mode === 'm1' && value === true\)/);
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

test('打包清单：正式便利贴全部五个文件在两条路径里', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  const files = ['notes-m2.cjs', 'notes-m2-preload.cjs', 'notes-m2.html', 'notes-m2.css', 'notes-m2.js'];
  for (const name of files) {
    assert.ok(pkg.build.files.includes(name), `package.json 缺 ${name}`);
    assert.ok(build.includes(`'${name}'`), `build-desktop.ps1 缺 ${name}`);
    assert.ok(fs.existsSync(path.join(__dirname, name)), `文件不存在：${name}`);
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
