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
const officialFiles = ['official-feed.cjs', 'official-update.cjs', 'install-update.ps1'];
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

// 官方程序沿用自用版安装小纸，只传助手进程号和小熊所在位置。观察窗口没有换包权限。
function showInstallPaper(pid, work, env, bounds, reduceMotion) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width].every(Number.isFinite)) return;
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', path.join(work, 'install-update.ps1'), '-WatchPid', String(pid),
    '-X', String(Math.round(bounds.x)), '-Y', String(Math.round(bounds.y)), '-Size', String(Math.round(bounds.width))];
  if (reduceMotion) args.push('-ReduceMotion');
  const paper = spawn(ps, args, { env, cwd: work, windowsHide: true, detached: true, stdio: 'ignore' });
  paper.once('error', () => {});
  paper.unref();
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
      go(display) {
        if (!alive()) throw Error('助手已退出');
        writeTextSync(path.join(work, 'go'), token);
        if (kind && !request.watchOpen && display) {
          try { showInstallPaper(child.pid, work, env, display.petBounds(), display.reduceMotion()); }
          catch { /* 小纸不可用时由已就绪的助手继续完成安装。 */ }
        }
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
  let started = false, startedAt, next = 0, checking, applying = false, recheck = false;
  let generation = 0, requestGeneration, ready, pending, helper, automatic = false;
  let status = { phase: 'idle' };
  let lastCheck = {}, looking, blocked, lastProgress = 0;
  function inspection() {
    return { ...lastCheck, started, enabled, busy: !!(checking || looking || pending || applying) };
  }
  function problem(error) {
    if (['ENOSPC', 'EPERM', 'EACCES', 'EROFS'].includes(error?.code)) return 'disk';
    if (!kind || error?.code === 'ERR_UPDATE_VERIFY' || error instanceof SyntaxError) return 'verify';
    return 'network';
  }
  function checked(version, reason, at = now()) {
    lastCheck = { at, reason, version: version && packages.compareVersions(version, from) > 0 ? version : undefined };
  }
  // 已关闭自动更新时，菜单只查一次；自动安装、现有缓存和开关都不受影响。
  async function manualCheck() {
    if (!started || pending || applying) return;
    if (checking || looking) return checking || looking;
    if (enabled && kind) {
      next = 0;
      packages.refreshNow();
      return check();
    }
    const id = generation;
    looking = (async () => {
      try {
        const version = await (kind ? packages.peek() : packages.latestVersion(base, identity));
        if (id === generation && (!enabled || !kind)) checked(version);
      } catch (error) {
        if (id === generation && (!enabled || !kind)) checked(null, problem(error));
      }
    })().finally(() => { looking = null; });
    return looking;
  }
  function show(value) {
    if (!kind) return;
    status = value;
    try { opts.onStatus?.(value); } catch { /* 窗口重建时可重新读取当前进度。 */ }
  }
  function showUpdated() {
    const label = { phase: 'updated', version: from };
    show(label);
    setTimeout(() => { if (status === label) show({ phase: 'idle' }); }, 4000).unref();
  }
  function clearReady() {
    ready = null;
    blocked = null;
    if (status.phase !== 'idle' && status.phase !== 'updated') show({ phase: 'idle' });
  }
  function waiting(reason) {
    if (!kind || !enabled || !ready) return;
    reason ||= available() ? 'idle' : opts.waitReason?.() || 'editing';
    if (status.phase === 'ready' && status.version === ready && status.detail?.reason === reason) return;
    show({ phase: 'ready', version: ready, detail: { stage: 'waiting', reason } });
  }
  function reset() {
    pending = helper = null;
    next = now() + retryAfterMs(false);
    if (enabled && ready) waiting(blocked);
    else clearReady();
    blocked = null;
  }
  function reportFailure(error, version) {
    const reason = problem(error);
    checked(version, reason, packages.lastChecked?.() ?? now());
    // 静默查新遇到离线时只在菜单中说明。有新版的下载或安装中断，才留下包裹。
    if (kind && version) {
      ready = null;
      show({ phase: 'retry', version, detail: { stage: 'retry', reason } });
    } else clearReady();
    next = now() + retryAfterMs(false);
  }
  // 点击和主动退出只跳过闲置门槛。设置窗口、切换主机、同步、输入和保存保护照常生效。
  function safe(auto, stayClosed = false) {
    if (!enabled || !available(stayClosed)) return false;
    if (!auto) return true;
    const sinceStartMs = kind ? now() - startedAt : Infinity;
    return idleSeconds() >= autoWaitSeconds({ sinceStartMs, front: inFront() });
  }
  async function verifyBoth(to) {
    // 此处只读本机缓存。文件丢失或被替换时不能误报网络故障。
    for (const version of [from, to]) {
      try { await packages.verifiedPackage(base, identity, version); }
      catch (error) {
        if (problem(error) === 'disk') throw error;
        throw Object.assign(new Error('本地更新文件未通过校验', { cause: error }), { code: 'ERR_UPDATE_VERIFY' });
      }
    }
  }
  async function apply(to, auto, stayClosed, verified) {
    const id = generation;
    const valid = () => id === generation && ready === to && safe(auto, stayClosed);
    if (!valid()) return false;
    // 手动点击时两处包裹同步进入安装状态。自动查新期间仍允许继续工作。
    show({ phase: 'installing', version: to, detail: { stage: 'verifying' } });
    if (!verified) await verifyBoth(to);
    if (!valid()) return false;
    // 客户端要确认主机仍启用这版。单机要确认发布没有撤回或换签。
    if (packages.confirm && !await packages.confirm(to, stayClosed)) {
      if (id !== generation) return false;
      checked(null, 'changed');
      clearReady();
      return false;
    }
    if (!valid()) return false;
    automatic = auto;
    requestGeneration = id;
    pending = { base, identity, from, to, kind, pid: process.pid, exe, token: randomBytes(16).toString('hex'),
      ...(stayClosed ? { stayClosed: true } : {}) };
    if (!stayClosed) quit();
    return true;
  }
  async function scan() {
    const id = generation;
    const current = () => enabled && generation === id;
    let to;
    try {
      to = await packages.latestVersion(base, identity);
      if (!current()) return;
      checked(to, null, packages.lastChecked?.() ?? now());
      if (!to || packages.compareVersions(to, from) <= 0) return clearReady();
      if (ready !== to && status.version !== to) clearReady();
      try {
        const rejected = JSON.parse(await fsp.readFile(failed, 'utf8'));
        if (!current()) return;
        // 安装前校验失败仍可重新下载。已实际尝试安装并失败的版本不循环重装。
        if (rejected.version === to && !(kind && rejected.reason === 'verification')) {
          checked(to, 'failed', lastCheck.at);
          ready = null;
          if (kind && (status.phase !== 'retry' || status.detail.reason !== 'failed' || status.version !== to))
            show({ phase: 'retry', version: to, detail: { stage: 'retry', reason: 'failed' } });
          return;
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!current()) return;
      const progressReport = (value, detail) => {
        if (!current() || !Number.isFinite(value)) return;
        const progress = Math.floor(Math.min(1, Math.max(0, value)) * 100) / 100;
        if (status.phase === 'downloading' && status.version === to && progress === status.progress
            && status.detail?.stage === detail.stage && status.detail?.source === detail.source
            && status.detail?.rollback === detail.rollback && now() - lastProgress < 500) return;
        lastProgress = now();
        ready = null;
        show({ phase: 'downloading', version: to, progress, detail });
      };
      if (packages.preload) await packages.preload(to, progressReport,
        () => progressReport(0, { stage: 'rollback', rollback: true }));
      if (!current()) return;
      // 首次点亮和实际安装都要验包。等待空闲期间不每隔 15 秒重读两份安装器。
      const verified = !!kind && ready !== to;
      if (verified) {
        await verifyBoth(to);
        if (!current()) return;
        ready = to;
      }
      if (!applying) waiting();
      if (applying || !safe(true)) return;
      if (!kind) ready = to;
      if (!await apply(to, true, false, verified) && current() && ready) reset();
    } catch (error) {
      if (current()) reportFailure(error, to || (status.phase === 'updated' ? undefined : status.version));
    }
  }
  function check() {
    if (checking) return checking;
    if (!started || !enabled || applying || pending || now() < next || (!kind && !available())) return;
    checking = scan().finally(() => {
      checking = null;
      if (recheck) void checkNow();
    });
    return checking;
  }
  function checkNow() {
    if (!kind || !started || !enabled || pending) return;
    recheck = !!checking || applying;
    if (recheck) return;
    next = 0;
    packages.refreshNow();
    return check();
  }
  async function install(stayClosed = false) {
    if (!kind || !enabled || !ready || pending || applying || status.phase !== 'ready') return false;
    applying = true;
    const id = generation, to = ready;
    try {
      if (checking && stayClosed) {
        // 正在换源或重新下载时不让「退出」一直等待，也不接管尚未核验完的新包。
        const due = setTimeout(() => {
          if (generation !== id) return;
          generation++;
          packages.cancel();
          clearReady();
        }, 4000);
        try { await checking; } finally { clearTimeout(due); }
      } else if (checking) await checking;
      if (id !== generation || ready !== to || pending) return false;
      return await apply(to, false, stayClosed, false);
    } catch (error) {
      if (id === generation) reportFailure(error, to);
      return false;
    } finally {
      applying = false;
      if (id === generation && !pending && ready === to) reset();
      if (recheck && !pending) void checkNow();
    }
  }

  // before-quit 拦住新 CLI 写入后再检查窗口和同步队列。备份期间重新操作也取消自动切换。
  async function beforeShutdown() {
    if (!pending) return true;
    const request = pending;
    const valid = () => request === pending && requestGeneration === generation && safe(automatic, request.stayClosed);
    const step = stage => show({ phase: 'installing', version: request.to, detail: { stage } });
    const saved = async () => {
      if (!valid()) return false;
      const result = await flush();
      if (result.pending) blocked = 'sync';
      else if (!result.ok || result.crashed) blocked = 'editing';
      return result.ok && !result.crashed && result.pending === 0 && valid();
    };
    if (!valid()) return false;
    step('saving');
    if (!await saved()) return false;
    blocked = 'install';
    helper = await prepare(request);
    if (!helper.alive()) return false;
    if (!valid()) { blocked = null; return false; }
    if (kind === 'solo') step('backup');
    if (!await backup(request.to)) return false;
    // 备份时恢复输入只需要等空闲，不能报成安装失败。
    blocked = null;
    if (!await saved()) return false;
    if (!helper.alive()) { blocked = 'install'; return false; }
    step('installing');
    return true;
  }

  return {
    start(argv) {
      if (started) return;
      const arg = argv.find(s => /^--notepair-upgrade=[0-9a-f]{32}$/.test(s));
      if (arg) writeTextSync(path.join(dir, 'healthy-' + arg.split('=')[1]), from);
      started = true;
      startedAt = now();
      void cleanOldHelpers(dir).catch(() => {});
      if (!kind) { setInterval(check, 15000).unref(); return; }
      if (arg) showUpdated();
      setTimeout(check, 5000).unref();
      let online = opts.online?.();
      setInterval(() => {
        const previous = online;
        online = opts.online?.();
        if (online && previous === false) void checkNow();
        else void check();
      }, 15000).unref();
    },
    enabled: () => enabled,
    setEnabled(value) {
      if (kind === 'client') return;
      writeTextSync(preference, value ? 'on' : 'off');
      enabled = value;
      if (!enabled) {
        generation++;
        recheck = false;
        packages.cancel?.();
        clearReady();
      } else next = 0;
    },
    requested: () => !!pending,
    stayClosed: () => !!pending?.stayClosed,
    status: () => status,
    install: () => install(false),
    installOnQuit: () => install(true),
    check, checkNow, inspection, manualCheck, beforeShutdown, reset, showUpdated,
    afterStop(stopped) {
      if (!pending) return;
      if (!stopped || !enabled || requestGeneration !== generation) throw Error('未能安全关闭本机服务');
      helper.go(kind && opts.petBounds ? opts : undefined);
    },
  };
}
module.exports = { eligible, createLocalUpdate, createCoordinatedUpdate, helperModules, prepareHelper };
