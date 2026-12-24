// 随包的 Node 在独立目录里运行此文件。只换程序，不写手账、备份或注册表。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

// electron-builder 的 UUID.v5(APP_ID, ELECTRON_BUILDER_NS_UUID)。安装身份不可由请求指定。
const installations = {
  solo: { guid: '027bbebe-906e-5c8e-93e5-2e56da8b76d1', product: 'DouBearSolo', key: 'Standalone' },
  client: { guid: '89d01e45-676f-5a86-bd83-26aecabb6745', product: 'DouBearClient', key: 'Client' },
};
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function check(ok) {
  if (!ok) throw Error('安装更新条件不符');
}

// 助手不把调用端的预加载选项传给系统查询、安装器或重新打开的桌面端。
function childEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^(NODE_|ELECTRON_)/i.test(key)));
}

// 固定查询，不把文件名或请求内容拼入命令。与 x64 NSIS 的 64 位注册表视图一致。
function windowsState(kind = 'solo') {
  const { guid, product, key } = installations[kind];
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$user = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())',
    'if ($user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "elevated" }',
    "$install = 'Software\\" + guid + "'",
    "$remove = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + guid + "'",
    '$hk = [Microsoft.Win32.Registry]',
    '$record = $hk::CurrentUser.OpenSubKey($install)',
    '$uninstall = $hk::CurrentUser.OpenSubKey($remove)',
    '$pair = $hk::CurrentUser.OpenSubKey("Software\\NotePair\\' + key + '")',
    '@{',
    '  source = $(if ($pair) { $pair.GetValue("Source") })',
    '  machine = ($null -ne $hk::LocalMachine.OpenSubKey($install) -or $null -ne $hk::LocalMachine.OpenSubKey($remove))',
    '  running = ([Diagnostics.Process]::GetProcessesByName("' + product + '").Length -gt 0)',
    '  folder = $(if ($record) { $record.GetValue("InstallLocation") })',
    '  command = $(if ($uninstall) { $uninstall.GetValue("UninstallString") })',
    '  version = $(if ($uninstall) { $uninstall.GetValue("DisplayVersion") })',
    '  absent = ($null -eq $record -and $null -eq $uninstall)',
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return JSON.parse(execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: childEnv(process.env), windowsHide: true, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }));
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function start(file, args) {
  const child = spawn(file, args, { cwd: path.dirname(file), env: childEnv(process.env),
    detached: true, windowsHide: true, stdio: 'ignore' });
  await once(child, 'spawn');
  child.unref();
  return child;
}

async function waitUntil(predicate, ms) {
  const until = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() >= until) return false;
    await sleep(250);
  }
  return true;
}

async function matches(file, expected) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  check(hash.digest('hex') === expected);
}

function samePath(a, b) {
  return typeof a === 'string' && path.isAbsolute(a) && path.relative(a, b) === '';
}

function separate(a, b) {
  const outside = (root, other) => {
    const rel = path.relative(root, other);
    return path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep);
  };
  return outside(a, b) && outside(b, a);
}

async function run(request, ops) {
  const { base, identity, from, to, pid, exe, token, kind } = request;
  const { work, feed, state, wait, launch } = ops;
  const official = kind !== undefined;
  check(!official || kind === 'solo' || kind === 'client');
  const edition = kind || 'solo';
  const { product } = installations[edition];
  feed.validateIdentity(identity);
  const source = official ? feed.officialSource(identity) : identity.source;
  check(samePath(base, ops.localAppData) && /^[a-f0-9]{32}$/.test(token));
  if (!official) check(/^[a-f0-9]{64}$/.test(source));
  check(Number.isSafeInteger(pid) && pid > 0 && feed.compareVersions(to, from) > 0);
  check(path.isAbsolute(exe) && path.basename(exe) === product + '.exe' && !/["\r\n]/.test(exe));
  const folder = path.dirname(exe);
  check(separate(folder, path.join(base, 'DouBearSolo')) && separate(folder, path.join(base, 'NotePairBuilds'))
    && separate(folder, path.join(base, 'DouBearClient')) && separate(folder, work));
  const updates = path.join(base, product, 'updates', official ? source : '');
  const health = path.join(updates, 'healthy-' + token);
  const failed = path.join(updates, official ? 'failed.json' : 'failed-' + source + '.json');
  const go = path.join(work, 'go');
  const marker = (file, content) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content;
  const gone = child => child.exitCode !== null || child.signalCode !== null;
  const pkg = path.join(folder, 'resources', 'app', 'package.json');
  const config = path.join(folder, 'resources', 'app', 'app-config.json');

  // Electron 主进程退出后，渲染进程可能还在。超时只推迟本轮，不能把新版标成坏包。
  const busy = Symbol('busy');
  async function quiet() {
    let current;
    if (!await wait(() => {
      current = state();
      return current.running === false;
    }, 15000)) throw busy;
    return current;
  }

  function installed(version, s) {
    check(s.source === source && s.machine === false);
    check(s.version === version && samePath(s.folder, folder));
    const uninstall = path.join(s.folder, 'Uninstall ' + product + '.exe');
    check(s.command === '"' + uninstall + '" /currentuser' && fs.lstatSync(uninstall).isFile());
    check(samePath(fs.realpathSync.native(exe), exe) && fs.statSync(exe).isFile());
    const app = readJson(pkg);
    const cfg = readJson(config);
    check(app.version === version && app.name === product.toLowerCase() && app.productName === product && app.main === 'main.cjs');
    check(cfg.edition === edition);
    if (official) {
      check(!Object.hasOwn(cfg, 'localBuild') && feed.officialSource(cfg.officialUpdate) === source);
    } else {
      check(!Object.hasOwn(cfg, 'officialUpdate') && cfg.localBuild.source === source && cfg.localBuild.publicKey === identity.publicKey);
    }
  }

  let stage = 'verification';
  async function install(version) {
    // 验签后复制到本次专用目录，再核对将启动的副本，避免构建目录中的文件被替换。
    const spec = await feed.verifiedPackage(base, identity, version);
    check(spec.version === version);
    const file = path.join(work, 'install-' + version + '.exe');
    fs.copyFileSync(spec.file, file, fs.constants.COPYFILE_EXCL);
    let child;
    try {
      await matches(file, spec.sha256);
      const target = await quiet();
      if (version === to) installed(from, target);
      else allowRecovery(target);
      child = await launch(file, ['/S', '/currentuser', '--updated']);
      if (version === to) stage = 'install';
      if (!await wait(() => gone(child), 180000)) return false;
      const result = await quiet();
      check(child.exitCode === 0);
      installed(version, result);
      return true;
    } finally {
      if (!child || gone(child)) {
        try { fs.unlinkSync(file); } catch { /* 占用时保留临时副本。 */ }
      }
    }
  }

  function allowRecovery(s) {
    // 旧卸载器可能已经清掉了安装项。没有注册表定位时，只允许原默认路径且目录为空。
    check(s.source === source && s.machine === false);
    if (s.absent === true) {
      check(samePath(folder, path.join(base, 'Programs', product)));
      check(!fs.existsSync(folder) || fs.readdirSync(folder).length === 0);
    } else {
      check(s.version === from || s.version === to);
      installed(s.version, s);
    }
  }

  // 不在收到 go 前结束旧版。收到 go 也必须再确认旧进程已退出。
  installed(from, state());
  check(!fs.existsSync(health) && !fs.existsSync(go));
  fs.writeFileSync(path.join(work, 'ready'), token, { flag: 'wx' });
  if (!await wait(() => marker(go, token), 300000)) return 'cancelled';
  if (!await wait(() => !ops.alive(pid), 60000)) return 'busy';

  function fail(reason) {
    const tmp = failed + '.' + token;
    fs.writeFileSync(tmp, JSON.stringify({ version: to, reason }), { flag: 'wx', flush: true });
    fs.renameSync(tmp, failed);
    return reason;
  }
  try {
    installed(from, await quiet());
    await feed.verifiedPackage(base, identity, from);
    if (!await install(to)) return fail('installer-timeout');
    stage = 'startup';
    const child = await launch(exe, ['--notepair-upgrade=' + token]);
    if (!await wait(() => gone(child) || marker(health, to), 90000)) return fail('health-timeout');
    if (!gone(child) && marker(health, to)) return 'updated';
  } catch (error) {
    if (error === busy) return 'busy';
    // 只保留固定阶段名，不记录路径和异常正文。
  }

  try {
    // 能直接重开 A 就不再覆盖。必须重装时只接受同来源、同一份 A。
    const current = await quiet();
    fail(stage);
    try { installed(from, current); }
    catch {
      if (stage === 'verification') return stage;
      if (!await install(from)) return fail('recovery-timeout');
    }
    await launch(exe, []);
    return 'restored';
  } catch (error) { return error === busy ? 'busy' : fail('recovery-blocked'); }
}

if (require.main === module) {
  async function main() {
    check(process.platform === 'win32' && process.arch === 'x64');
    const request = readJson(path.join(__dirname, 'request.json'));
    const feed = request.kind === undefined ? require('./local-solo-feed.cjs')
      : require('./official-update.cjs').officialPackages(request.kind);
    await run(request, { work: __dirname, localAppData: process.env.LOCALAPPDATA,
      feed, state: () => windowsState(request.kind), wait: waitUntil, launch: start, alive });
  }
  main().catch(() => { process.exitCode = 1; });
}
module.exports = { run, childEnv };
