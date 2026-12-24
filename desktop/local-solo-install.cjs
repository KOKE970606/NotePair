// 随包的 Node 在独立目录里运行此文件。只换程序，不写手账、备份或注册表。
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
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

// 只从当前安装推导目录。标记不保存可执行路径或公钥，重装同一版也不能继承旧观察。
function pendingOpen({ base, exe, kind, identity }, feed) {
  check(kind === 'solo' || kind === 'client');
  const { product } = installations[kind];
  const source = feed.officialSource(identity);
  check(path.isAbsolute(base) && path.isAbsolute(exe) && path.basename(exe) === product + '.exe');
  const dir = path.join(base, product, 'updates', source);
  const file = path.join(dir, 'pending-open.json');
  function safeFile() {
    check(samePath(fs.realpathSync.native(dir), dir));
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info) check(info.isFile() && info.nlink === 1 && info.size <= 2048);
  }
  function installation() {
    check(samePath(fs.realpathSync.native(exe), exe));
    const hash = createHash('sha256').update(path.resolve(exe).toLowerCase());
    const app = path.join(path.dirname(exe), 'resources', 'app');
    for (const name of [exe, path.join(app, 'package.json'), path.join(app, 'app-config.json')]) {
      const stat = fs.lstatSync(name, { bigint: true });
      check(stat.isFile());
      hash.update([stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join(':'));
    }
    return hash.digest('hex');
  }
  function read() {
    safeFile();
    const value = readJson(file);
    check(Object.keys(value).length === 8 && value.source === source && value.kind === kind
      && value.installation === installation() && typeof value.token === 'string' && /^[a-f0-9]{32}$/.test(value.token)
      && [value.previous, value.target].every(s => typeof s === 'string' && /^[a-zA-Z0-9+/]{86}==$/.test(s))
      && feed.compareVersions(value.to, value.from) > 0);
    return value;
  }
  function matches(value) {
    try { return JSON.stringify(read()) === JSON.stringify(value); } catch { return false; }
  }
  function write(value) {
    safeFile();
    const tmp = file + '.' + randomBytes(16).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', flush: true });
    try { fs.renameSync(tmp, file); }
    catch (error) { fs.rmSync(tmp, { force: true }); throw error; }
  }
  function remove(value) {
    safeFile();
    if (fs.readFileSync(file, 'utf8') !== JSON.stringify(value)) return false;
    fs.unlinkSync(file);
    return true;
  }
  return { dir, read, matches, write, remove, installation };
}

// 手动打开时才拉起独立助手。每轮换一个随机标记，让上轮迟到的退出或确认失效。
async function watchPendingOpen(opts, prepareHelper) {
  try {
    const { base, exe, kind, identity, from: to } = opts;
    const marker = pendingOpen(opts, require('./official-feed.cjs'));
    const prior = marker.read();
    if (prior.to !== to) return null;
    const token = randomBytes(16).toString('hex');
    const active = { ...prior, token };
    marker.write(active);
    const guard = await prepareHelper({ base, exe, kind, identity, from: prior.from, to,
      token, pid: process.pid, stayClosed: true, watchOpen: true });
    if (!guard.alive() || !marker.matches(active)) return null;
    guard.go();
    let finished = false;
    return {
      healthy() {
        if (finished || !marker.matches(active)) return false;
        try { finished = marker.remove(active); } catch { return false; }
        return finished;
      },
      cancel() {
        if (finished || !marker.matches(active)) return;
        finished = true;
        // 用户主动关闭或暂时还不能登录，保留下一次确认机会。
        try { marker.write({ ...active, token: randomBytes(16).toString('hex') }); }
        catch {
          // 磁盘已满时可能写不出新标记，撤销本轮放行也能阻止错误恢复。
          const go = path.join(marker.dir, 'swap-' + token, 'go');
          try {
            if (samePath(fs.realpathSync.native(go), go) && fs.readFileSync(go, 'utf8') === token) fs.unlinkSync(go);
          } catch { /* 助手可能已经结束。 */ }
        }
      },
    };
  } catch { return null; }
}

async function run(request, ops) {
  const { base, identity, from, to, pid, exe, token, kind } = request;
  const { work, feed, state, wait, launch } = ops;
  const official = kind !== undefined;
  check(!official || kind === 'solo' || kind === 'client');
  const closed = request.stayClosed === true, watching = request.watchOpen === true;
  check(request.stayClosed === undefined || request.stayClosed === false || (official && closed));
  check(request.watchOpen === undefined || (closed && watching));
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
  const pending = closed && pendingOpen(request, feed);
  if (closed) check(samePath(work, path.join(updates, 'swap-' + token)) && samePath(fs.realpathSync.native(work), work));
  let receipt;
  const health = path.join(updates, 'healthy-' + token);
  const failed = path.join(updates, official ? 'failed.json' : 'failed-' + source + '.json');
  const go = path.join(work, 'go');
  const marker = (file, content) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content;
  const observing = () => marker(go, token) && pending.matches(receipt);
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
  let previousSignature, targetSignature;
  async function install(version) {
    // 验签后复制到本次专用目录，再核对将启动的副本，避免构建目录中的文件被替换。
    const spec = await feed.verifiedPackage(base, identity, version);
    check(spec.version === version);
    if (closed && version === from) check(spec.signature === (watching ? receipt.previous : previousSignature));
    if (version === to) targetSignature = spec.signature;
    const file = path.join(work, 'install-' + version + '.exe');
    fs.copyFileSync(spec.file, file, fs.constants.COPYFILE_EXCL);
    let child;
    try {
      await matches(file, spec.sha256);
      const target = await quiet();
      if (version === to) installed(from, target);
      else if (watching) {
        check(observing());
        installed(to, target);
      } else allowRecovery(target);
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

  // 手动打开后的观察只认已完成安装的本轮标记，再核对原缓存中两份签名包。
  const currentState = state();
  installed(watching ? to : from, currentState);
  if (watching) {
    receipt = pending.read();
    check(currentState.running === true && receipt.token === token && receipt.from === from && receipt.to === to && ops.alive(pid));
    check((await feed.verifiedPackage(base, identity, from)).signature === receipt.previous);
    check((await feed.verifiedPackage(base, identity, to)).signature === receipt.target);
    check(pending.matches(receipt));
  }
  check(!fs.existsSync(health) && !fs.existsSync(go));
  fs.writeFileSync(path.join(work, 'ready'), token, { flag: 'wx' });
  if (!await wait(() => marker(go, token), watching ? 20000 : 300000)) return 'cancelled';
  if (watching) {
    // 只在健康确认前意外退出时恢复。等待超时、断网或未登录，都不关闭程序。
    if (!await wait(() => !observing() || !ops.alive(pid), 90000)) return 'deferred';
    if (!observing() || ops.alive(pid)) return 'cancelled';
    stage = 'startup';
  } else if (!await wait(() => !ops.alive(pid), 60000)) return 'busy';

  function fail(reason) {
    const tmp = failed + '.' + token;
    fs.writeFileSync(tmp, JSON.stringify({ version: to, reason }), { flag: 'wx', flush: true });
    fs.renameSync(tmp, failed);
    return reason;
  }
  if (!watching) {
    try {
      installed(from, await quiet());
      previousSignature = (await feed.verifiedPackage(base, identity, from)).signature;
      if (!await install(to)) return fail('installer-timeout');
      stage = 'startup';
      if (closed) {
        pending.write({ kind, source, from, to, token, installation: pending.installation(),
          previous: previousSignature, target: targetSignature });
        return 'installed';
      }
      const child = await launch(exe, ['--notepair-upgrade=' + token]);
      if (!await wait(() => gone(child) || marker(health, to), 90000)) return fail('health-timeout');
      if (!gone(child) && marker(health, to)) return 'updated';
    } catch (error) {
      if (error === busy) return 'busy';
      // 只保留固定阶段名，不记录路径和异常正文。
    }
  }

  try {
    // 能直接重开 A 就不再覆盖。必须重装时只接受同来源、同一份 A。
    const current = await quiet();
    if (watching) {
      if (!observing()) return 'cancelled';
      try { installed(to, current); } catch { return 'cancelled'; }
    }
    fail(stage);
    try { installed(from, current); }
    catch {
      if (stage === 'verification') return stage;
      if (!await install(from)) return fail('recovery-timeout');
    }
    if (watching) pending.remove(receipt);
    if (!closed) await launch(exe, []);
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
module.exports = { run, childEnv, watchPendingOpen };
