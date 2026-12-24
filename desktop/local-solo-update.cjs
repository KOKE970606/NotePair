// 本机来源不联网。官方来源另行查新，只共享空闲、保存和外部助手的切换流程。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { writeTextSync } = require('./atomic-file.cjs');
const { autoWaitSeconds, retryAfterMs } = require('./update-when.cjs');
const feed = require('./local-solo-feed.cjs');

function updatesFor(base, kind, source) {
  if (!path.isAbsolute(base)) throw Error('更新目录无效');
  let dir = base;
  for (const part of [kind === 'client' ? 'DouBearClient' : 'DouBearSolo', 'updates', ...(kind ? [source] : [])]) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!fs.lstatSync(dir).isDirectory()) throw Error('更新目录不能是链接');
  }
  return dir;
}

function eligible({ packaged, platform, arch, argv, config, exe, base, root }) {
  if (!packaged || platform !== 'win32' || arch !== 'x64' || !base || !path.isAbsolute(base)
      || config.edition !== 'solo' || !config.localBuild || Object.hasOwn(config, 'officialUpdate')
      || path.basename(exe) !== 'DouBearSolo.exe'
      || argv.some(arg => /^(--user-data-dir|--solo-check|--town-test)(=|$)/i.test(arg))
      || path.relative(path.join(base, 'DouBearSolo'), root) !== '') return false;
  try { feed.validateIdentity(config.localBuild); return true; } catch { return false; }
}

// 助手不能占着即将替换的程序目录。只清理复制的几个已知文件，保留异常现场。
const helperFiles = ['node.exe', 'local-solo-install.cjs'];
const officialFiles = ['official-feed.cjs', 'official-update.cjs'];
function helperModules(kind) {
  return [...helperFiles, ...(kind ? officialFiles : ['local-solo-feed.cjs'])];
}
async function removeCopies(work) {
  if (!(await fsp.lstat(work)).isDirectory()) return;
  for (const name of [...helperFiles, ...officialFiles, 'local-solo-feed.cjs', 'go', 'request.json', 'ready']) {
    await fsp.rm(path.join(work, name), { force: true });
  }
  await fsp.rmdir(work).catch(() => {});
}
async function cleanOldHelpers(dir) {
  for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
    if (!item.isDirectory() || !/^swap-[a-f0-9]{32}$/.test(item.name)) continue;
    const work = path.join(dir, item.name);
    if (Date.now() - (await fsp.lstat(work)).mtimeMs < 86400000) continue;
    await removeCopies(work);
  }
}

async function prepareHelper(request) {
  const { base, token, kind } = request;
  const source = kind && require('./official-feed.cjs').officialSource(request.identity);
  const work = path.join(updatesFor(base, kind, source), 'swap-' + token);
  await fsp.mkdir(work);
  for (const name of helperModules(kind)) {
    const src = path.join(name === 'node.exe' ? process.resourcesPath : __dirname, name);
    await fsp.copyFile(src, path.join(work, name), fs.constants.COPYFILE_EXCL);
  }
  writeTextSync(path.join(work, 'request.json'), JSON.stringify(request));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(NODE_|ELECTRON_)/i.test(key)) delete env[key];
  const child = spawn(path.join(work, 'node.exe'), [path.join(work, 'local-solo-install.cjs')], {
    cwd: work, env, detached: true, stdio: 'ignore', windowsHide: true,
  });
  // 配置或安装身份不符时助手会提前退出，及时移除本次复制的运行时。
  child.once('exit', () => { void removeCopies(work).catch(() => {}); });
  await once(child, 'spawn');
  child.unref();
  const alive = () => child.exitCode === null && child.signalCode === null;
  const deadline = Date.now() + 20000;
  while (alive() && Date.now() < deadline) {
    const ready = await fsp.readFile(path.join(work, 'ready'), 'utf8').catch(() => '');
    if (ready === token) return {
      alive,
      go() {
        if (!alive()) throw Error('助手已退出');
        writeTextSync(path.join(work, 'go'), token);
      },
    };
    await sleep(125);
  }
  throw Error('安装助手未就绪');
}

function createLocalUpdate(opts, packages = feed, prepare = prepareHelper) {
  return createCoordinatedUpdate(opts, packages, prepare);
}

function createCoordinatedUpdate(opts, packages, prepare = prepareHelper) {
  const { base, identity, from, exe, idleSeconds, inFront, available, quit, backup, flush, now = Date.now } = opts;
  packages.validateIdentity(identity);
  const kind = packages.kind;
  const dir = updatesFor(base, kind, kind && packages.officialSource(identity));
  const preference = path.join(dir, 'automatic');
  const failed = path.join(dir, kind ? 'failed.json' : 'failed-' + identity.source + '.json');
  let enabled;
  try { enabled = kind === 'client' || fs.readFileSync(preference, 'utf8') === 'on'; }
  catch (e) { enabled = e.code === 'ENOENT'; }
  let busy = false, next = 0, pending = null, helper = null, started = false;
  const idle = () => enabled && available() && idleSeconds() >= autoWaitSeconds({ front: inFront() });
  function reset() {
    pending = helper = null;
    next = now() + retryAfterMs(false);
  }
  async function check() {
    if (!started || !enabled || busy || pending || now() < next || (!kind && !available())) return;
    busy = true;
    try {
      const to = await packages.latestVersion(base, identity);
      if (!enabled || !to || packages.compareVersions(to, from) <= 0) return;
      try {
        const rejected = JSON.parse(await fsp.readFile(failed, 'utf8'));
        // 安装前校验失败仍可重新下载。已实际尝试安装并失败的版本不循环重装。
        if (rejected.version === to && !(kind && rejected.reason === 'verification')) return;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      // 官方包可在编辑期间先下载。下载完成、空闲且再次验过包，才能申请退出。
      if (enabled && packages.preload) await packages.preload(to);
      if (!idle()) return;
      // 缺旧包时没有安全回退路径，不能退出。
      for (const version of [from, to]) await packages.verifiedPackage(base, identity, version);
      if (packages.confirm && (!idle() || !await packages.confirm(to))) return;
      if (!idle()) return;
      pending = { base, identity, from, to, kind, pid: process.pid, exe, token: randomBytes(16).toString('hex') };
      quit();
    } catch { reset(); }
    finally { busy = false; }
  }

  // before-quit 拦住新 CLI 写入后再检查窗口和同步队列。备份期间重新操作也取消本次切换。
  async function beforeShutdown() {
    if (!pending) return true;
    const saved = async () => {
      if (!idle()) return false;
      const result = await flush();
      return result.ok && !result.crashed && result.pending === 0 && idle();
    };
    if (!await saved()) return false;
    helper = await prepare(pending);
    if (!helper.alive() || !idle() || !await backup(pending.to)) return false;
    return await saved() && helper.alive();
  }

  return {
    start(argv) {
      if (started) return;
      const arg = argv.find(s => /^--notepair-upgrade=[0-9a-f]{32}$/.test(s));
      if (arg) writeTextSync(path.join(dir, 'healthy-' + arg.split('=')[1]), from);
      started = true;
      void cleanOldHelpers(dir).catch(() => {});
      setInterval(check, 15000).unref();
    },
    enabled: () => enabled,
    setEnabled(value) {
      if (kind === 'client') return;
      writeTextSync(preference, value ? 'on' : 'off');
      enabled = value;
      if (!enabled) packages.cancel?.();
      else next = 0;
    },
    requested: () => !!pending,
    check, beforeShutdown, reset,
    afterStop(stopped) {
      if (!pending) return;
      if (!stopped || !enabled) throw Error('未能安全关闭本机服务');
      helper.go();
    },
  };
}
module.exports = { eligible, createLocalUpdate, createCoordinatedUpdate, helperModules };
