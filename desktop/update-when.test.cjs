const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { autoWaitSeconds, retryAfterMs, LAUNCH_WINDOW_MS } = require('./update-when.cjs');

test('新版下好后多久没碰键盘鼠标就自己装（11-27）', () => {
  assert.equal(autoWaitSeconds({ forced: true, sinceStartMs: 10 * LAUNCH_WINDOW_MS, front: true }), 0, '旧版配不上主机：下好就装');
  assert.equal(autoWaitSeconds({ sinceStartMs: 30 * 1000 }), 10, '刚打开：手停 10 秒就装');
  assert.equal(autoWaitSeconds({ sinceStartMs: LAUNCH_WINDOW_MS }), 180, '平时：3 分钟');
  assert.equal(autoWaitSeconds({ sinceStartMs: LAUNCH_WINDOW_MS, front: true }), 900, '小镇、知识库在前面：15 分钟');
  assert.equal(autoWaitSeconds(), 180);
  assert.ok(retryAfterMs(true) < retryAfterMs(false), '强制的没装成隔得短');
});

test('更新器接上了自动装、强制线；新文件进了打包清单；构建把强制线写进签名清单', () => {
  const updater = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');
  assert.match(updater, /require\('\.\/update-when\.cjs'\)/);
  assert.match(updater, /forceUpdateBelow/);
  assert.match(updater, /setInterval\(tryAutoInstall/);
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /idleSeconds: \(\) => powerMonitor\.getSystemIdleTime\(\)/);
  assert.match(main, /inFront: \(\) => town\.isFront\(\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('update-when.cjs'));
  assert.equal(typeof pkg.forceUpdateBelow, 'string');
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  assert.match(build, /\$manifest\.forceUpdateBelow = \$floor/);
});

test('签名包已就绪后的保存、重复点击、助手没启动与退出时安装（进程替身）', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');
  const helper = fs.readFileSync(path.join(__dirname, 'install-update.ps1'), 'utf8');
  assert.equal([...helper.matchAll(/Start-Process -FilePath \$Installer -ArgumentList '\/S'/g)].length, 2);
  assert.doesNotMatch(helper, /MessageBox|DrawString|\.Text\s*=/);
  // 只执行收到已就绪状态后的代码。无网络、文件和进程权限，记录交给助手的参数。
  const functions = source.slice(source.indexOf('  function askReady()'), source.indexOf('  async function checkNow()'))
    + source.slice(source.indexOf('  async function install()'), source.indexOf('  function start()'));
  function fixture() {
    const events = [];
    const ctx = {
      events, path: path.win32, __dirname: 'D:\\样例', updatesDir: 'D:\\临时目录',
      process: { execPath: 'D:\\样例\\DouBear.exe' }, fs: { rmSync() {}, existsSync: () => true },
      getWorkWindow: () => null, petBounds: () => null,
      ready: { file: 'sample', manifest: { version: '1.2.3' } }, installing: false,
      opts: { prepareForUpdate: () => true }, readyStatus: () => ({ phase: 'ready' }),
      setStatus: state => events.push(state.detail?.stage || state.phase), remember: () => events.push('remember'),
      quitForUpdate: () => events.push('quit'),
      spawnSync: (_, args) => { events.push(args.at(-1)); return { status: 0 }; },
    };
    vm.runInNewContext(functions, ctx);
    return ctx;
  }
  const ctx = fixture();
  const pending = Promise.withResolvers();
  ctx.opts.prepareForUpdate = () => pending.promise;
  const one = ctx.install();
  assert.equal(await ctx.install(), false);
  pending.resolve(false);
  assert.equal(await one, false);
  assert.deepEqual(ctx.events, ['saving', 'ready']);
  ctx.opts.prepareForUpdate = () => true;
  assert.equal(await ctx.install(), true);
  assert.deepEqual(ctx.events.slice(2,4), ['saving', 'installing']);
  assert.match(ctx.events[4], /-WindowStyle Hidden.*-AppExe "D:\\样例\\DouBear\.exe"/);
  assert.deepEqual(ctx.events.slice(5), ['remember', 'quit']);
  const failed = fixture();
  failed.spawnSync = () => ({ status: 1 });
  assert.equal(await failed.install(), false);
  assert.deepEqual(failed.events, ['saving', 'installing', 'ready']);
  const quit = fixture();
  await quit.installOnQuit();
  assert.doesNotMatch(quit.events[0], /-AppExe/);
  assert.equal(quit.events[1], 'remember');
});

test('官方安装小纸只观察这一位助手，跟随有熊位置和减少动画，不能由它执行安装或重开', () => {
  const src = fs.readFileSync(path.join(__dirname, 'local-solo-update.cjs'), 'utf8');
  const paper = fs.readFileSync(path.join(__dirname, 'install-update.ps1'), 'utf8');
  const calls = [];
  const ctx = vm.createContext({
    process: { env: { SystemRoot: 'C:\\Windows' } }, path: path.win32,
    spawn(file, args, options) {
      calls.push({ file, args, options });
      return { once() {}, unref() {} };
    },
  });
  vm.runInContext(src.slice(src.indexOf('function showInstallPaper'), src.indexOf('async function prepareHelper')), ctx);
  ctx.showInstallPaper(234, 'C:\\临时 文件夹', {}, null, false);
  assert.equal(calls.length, 0);
  for (const reduced of [true, false]) {
    ctx.showInstallPaper(234, 'C:\\临时 文件夹', {}, { x:-115.8, y:2, width:90 }, reduced);
    const {file,args,options} = calls.at(-1);
    assert.ok(path.win32.isAbsolute(file) && options.detached && options.windowsHide);
    assert.deepEqual(Array.from(args.slice(args.indexOf('-File'))), ['-File','C:\\临时 文件夹\\install-update.ps1',
      '-WatchPid','234','-X','-116','-Y','2','-Size','90', ...(reduced ? ['-ReduceMotion'] : [])]);
    assert.ok(!args.includes('-Installer') && !args.includes('-AppExe'));
  }
  assert.match(paper, /ParameterSetName = 'Observe'[^\n]+\$WatchPid/);
  assert.match(paper, /function Install-Quietly \{\s*if \(\$observe\) \{ return \}/);
  assert.match(paper, /if \(-not \$ReduceMotion\) \{ \$script:angle/);
  const observe = paper.slice(paper.indexOf("'observe' {"),paper.indexOf("'wait' {"));
  assert.match(observe, /\$watch\.HasExited/);
  assert.doesNotMatch(observe, /Start-Process|Start-App|\$Installer/);
});
