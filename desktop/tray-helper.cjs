// 桌面收纳盒的 Win32 小助手：按行收发 JSON。退出时让对方把藏过的桌面图标放回来。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { writeTextSync } = require('./atomic-file.cjs');

/** 普通指令等这么久。右键菜单要等人点，单独放宽。启动也只等这么久。 */
const REQUEST_TIMEOUT_MS = 5000;
const CONTEXT_MENU_TIMEOUT_MS = 120_000;
// 原生端在 16 秒内撤销未交付的拖动，留两秒给管道回执。
const FILE_DRAG_TIMEOUT_MS = 18_000;
const START_TIMEOUT_MS = 5000;
const QUIT_TIMEOUT_MS = 3000;
const INPUT_STATES = new Map([
  ['hide', '显隐通知发现输入子窗隐藏'], ['hidden', '复核发现输入子窗隐藏'],
  ['order', '桌面视图挡住舞台'], ['both', '输入子窗隐藏且桌面视图挡住舞台'],
  ['missing', '未找到输入子窗'], ['ready', '输入子窗可见，层级正常'],
  ['recovered', '主进程复核发现隐藏，已请求恢复输入子窗'],
  ['host-mismatch', '桌面宿主已变化，重新挂接舞台'],
  ['desktop-hidden', '桌面目录刷新时发现输入子窗隐藏，已请求恢复'],
  ['shape-hidden', '输入区域更新后发现子窗隐藏，已请求恢复'],
  ['confirmed', '主进程复查确认输入子窗可见'],
  ['unavailable', '小助手输入复核未完成'], ['available', '小助手输入复核恢复响应'],
  ['unresponsive', '舞台页面无响应'], ['responsive', '舞台页面已响应'],
  ['drag-start', '外拖未能启动'], ['drag-timeout', '外拖未及时确认'],
  ['drag-refused', '外部落点未确认复制'], ['drag-cancel', '外拖已取消或离开目标'],
  ['drag-copy', '外部窗口已确认复制'], ['drag-error', '外拖助手未能正常回复'],
]);

function hwndText(hwnd) {
  if (Buffer.isBuffer(hwnd)) {
    if (hwnd.length >= 8) return hwnd.readBigUInt64LE(0).toString();
    if (hwnd.length >= 4) return String(hwnd.readUInt32LE(0));
  }
  return String(hwnd);
}

function sweepLegacyIconCache(cacheDir) {
  try {
    if (!cacheDir || !fs.existsSync(cacheDir)) return;
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith('.png') || /-v2(?:-empty|-full)?\.png$/.test(name)) continue;
      const full = path.join(cacheDir, name);
      try {
        if (!fs.statSync(full).isFile()) continue;
        fs.unlinkSync(full);
      } catch (error) { /* 清不掉就留着，不影响启动 */ }
    }
  } catch (error) { /* 目录读不了就跳过 */ }
}

function createTrayHelper(opts) {
  const options = opts || {};
  const exe = options.exe || path.join(__dirname, 'tray-helper', 'tray-helper.exe');
  const cacheDir = options.cacheDir || path.join(os.tmpdir(), 'doubear-tray-icons');
  const spawn = options.spawn || childProcess.spawn;
  const timers = options.timers || { setTimeout, clearTimeout };

  let child = null;
  let buffer = '';
  let nextId = 1;
  let ready = false;
  let stopped = true;
  let starting = null;
  let readyWait = null;
  let startTimer = null;
  const pending = new Map();
  const exitListeners = new Set();
  const shellListeners = new Set();
  let shellFailed = false, shellChanged = false;
  let doubleClickMs = 500;

  function onExit(listener) {
    if (typeof listener !== 'function') return () => {};
    exitListeners.add(listener);
    return () => exitListeners.delete(listener);
  }

  // 只保存固定状态和时间。诊断失败不能影响桌面接管或指令回执。
  function recordInput(state) {
    const file = options.inputLog;
    if (!file || !INPUT_STATES.has(state)) return;
    try {
      const prev = fs.existsSync(file) && fs.statSync(file).size <= 16384
        ? fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-63) : [];
      prev.push(new Date().toISOString() + ' ' + INPUT_STATES.get(state));
      writeTextSync(file, prev.join('\n') + '\n');
    } catch { /* 例如目录暂时不可写 */ }
  }

  function clearStartTimer() {
    if (!startTimer) return;
    const timer = startTimer;
    startTimer = null;
    timers.clearTimeout(timer);
  }

  function rejectAll(error) {
    for (const entry of pending.values()) {
      timers.clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function onLine(line) {
    let text = line.replace(/\r$/, '').trim();
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'stage-input') {
      recordInput(msg.state);
      return;
    }
    if (msg.type === 'shell-change') {
      if (!shellListeners.size) shellChanged = true;
      for (const listener of [...shellListeners]) {
        try { listener(); } catch { /* 订阅方自行处理刷新异常 */ }
      }
      return;
    }
    if (msg.type === 'shell-watch') {
      shellFailed = msg.ok === false;
      if (!shellFailed) return;
      for (const listener of [...shellListeners]) {
        try { listener({ watch: false }); } catch { /* 订阅方自行记录限制 */ }
      }
      return;
    }
    if (msg.type === 'ready') {
      ready = true;
      clearStartTimer();
      if (readyWait) {
        const wait = readyWait;
        readyWait = null;
        wait.resolve();
      }
    }
    if (msg.id == null || !pending.has(msg.id)) return;
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    timers.clearTimeout(entry.timer);
    entry.resolve(msg);
  }

  function onData(chunk) {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      onLine(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
    }
  }

  function bind(proc) {
    shellFailed = shellChanged = false;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => { if (child === proc) onData(chunk); });
    proc.on('error', () => {});
    proc.on('exit', (code) => {
      if (child !== proc) return;
      const unexpected = !stopped;
      child = null;
      ready = false;
      buffer = '';
      clearStartTimer();
      const wait = readyWait;
      readyWait = null;
      rejectAll(new Error('helper exited'));
      if (wait) wait.reject(new Error('helper exited'));
      if (unexpected) {
        for (const listener of [...exitListeners]) {
          try { listener({ code }); } catch { /* 订阅方自行处理恢复异常 */ }
        }
      }
    });
  }

  function start() {
    sweepLegacyIconCache(cacheDir);
    if (child && ready) return Promise.resolve();
    if (starting) return starting;
    stopped = false;
    if (!exe || !fs.existsSync(exe)) return Promise.reject(new Error('tray helper missing'));
    starting = new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch (error) {
        reject(error);
        return;
      }
      child = proc;
      ready = false;
      buffer = '';
      readyWait = { resolve, reject };
      bind(proc);
      startTimer = timers.setTimeout(() => {
        startTimer = null;
        if (ready || child !== proc) return;
        const wait = readyWait;
        readyWait = null;
        try { proc.kill(); } catch { /* 已经走了 */ }
        if (wait) wait.reject(new Error('timeout'));
      }, START_TIMEOUT_MS);
    }).finally(() => { starting = null; });
    return starting;
  }

  function request(cmd, params, timeout) {
    if (!child || !child.stdin) return Promise.reject(new Error('helper exited'));
    const id = nextId;
    nextId += 1;
    const body = JSON.stringify(Object.assign({ id, cmd }, params || {}));
    return new Promise((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('timeout'));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${body}\n`);
      } catch (error) {
        pending.delete(id);
        timers.clearTimeout(timer);
        reject(error);
      }
    });
  }

  async function ensure() {
    if (stopped) throw new Error('stopped');
    if (!child || !ready) await start();
  }

  async function rpc(cmd, params, timeout) {
    await ensure();
    return request(cmd, params, timeout);
  }

  async function stop() {
    stopped = true;
    const mine = child;
    if (!mine) {
      ready = false;
      rejectAll(new Error('helper exited'));
      return;
    }
    const exited = new Promise((resolve) => {
      if (mine.exitCode != null) resolve();
      else mine.once('exit', () => resolve());
    });
    try { await request('quit', {}, QUIT_TIMEOUT_MS); } catch { /* 已经退出，或没在时限内回答 */ }
    await Promise.race([
      exited,
      new Promise((resolve) => { timers.setTimeout(resolve, QUIT_TIMEOUT_MS); }),
    ]);
    if (child === mine) {
      try { mine.kill(); } catch { /* 已经走了 */ }
      child = null;
      ready = false;
      rejectAll(new Error('helper exited'));
    }
  }

  async function listDesktopItems() {
    const msg = await rpc('list', { cacheDir }, REQUEST_TIMEOUT_MS);
    if (!msg.ok || !Array.isArray(msg.items)) throw new Error(msg.error || 'list failed');
    const seen = new Set();
    for (const item of msg.items) {
      if (typeof item?.key !== 'string' || !item.key || seen.has(item.key) ||
          typeof item.parsePath !== 'string' || !item.parsePath || typeof item.name !== 'string' ||
          !Number.isFinite(item.x) || !Number.isFinite(item.y) || typeof item.isVirtual !== 'boolean') {
        throw new Error('incomplete desktop list');
      }
      seen.add(item.key);
    }
    if (Number.isFinite(msg.doubleClickMs) && msg.doubleClickMs > 0) doubleClickMs = msg.doubleClickMs;
    return msg.items;
  }

  function onShellChange(listener) {
    if (typeof listener !== 'function') return () => {};
    shellListeners.add(listener);
    // 挂接先于主进程订阅。补发期间的失败和合并后的首次状态变化。
    if (shellFailed) listener({ watch: false });
    if (shellChanged) {
      shellChanged = false;
      listener();
    }
    return () => shellListeners.delete(listener);
  }

  function systemDoubleClickMs() {
    return doubleClickMs;
  }

  async function setDesktopVisible(visible) {
    const msg = await rpc('setDesktopVisible', { visible: !!visible }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'setDesktopVisible failed');
    return { found: !!msg.found, visible: !!msg.visible, wasVisible: msg.wasVisible };
  }

  async function attachDesktopLayer(hwnd, bounds) {
    const params = { hwnd: hwndText(hwnd) };
    if (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)) {
      params.x = Math.round(bounds.x || 0);
      params.y = Math.round(bounds.y || 0);
      params.width = Math.round(bounds.width);
      params.height = Math.round(bounds.height);
    }
    const msg = await rpc('attachDesktopLayer', params, REQUEST_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'attach failed');
    return { mode: msg.mode, hostHwnd: msg.hostHwnd };
  }

  async function detachDesktopLayer(hwnd) {
    const msg = await rpc('detachDesktopLayer', { hwnd: hwndText(hwnd) }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'detach failed');
    shellFailed = shellChanged = false;
    return { ok: true };
  }

  async function ensureStageVisible(hwnd) {
    const msg = await rpc('ensureStageVisible', { hwnd: hwndText(hwnd) }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'ensureStageVisible failed');
    const result = { legacyRestored: !!msg.legacyRestored, zRestored: !!msg.zRestored };
    if (typeof msg.inputVisible === 'boolean') result.inputVisible = msg.inputVisible;
    if (typeof msg.hostMismatch === 'boolean') result.hostMismatch = msg.hostMismatch;
    if (typeof msg.desktopVisible === 'boolean') result.desktopVisible = msg.desktopVisible;
    return result;
  }

  async function launchItem(parsePath) {
    const msg = await rpc('launch', { parsePath }, REQUEST_TIMEOUT_MS);
    return { ok: !!msg.ok, error: msg.error };
  }

  async function openContextMenu(parsePath, x, y) {
    const msg = await rpc('contextMenu', { parsePath, x, y }, CONTEXT_MENU_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'contextMenu failed');
    return { invoked: !!msg.invoked };
  }

  async function resolvePaths(paths) {
    const msg = await rpc('resolvePaths', { paths: paths || [], cacheDir }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) throw new Error(msg.error || 'resolvePaths failed');
    return msg.items || [];
  }

  async function recycleItem(parsePath) {
    const msg = await rpc('recycleItem', { parsePath }, CONTEXT_MENU_TIMEOUT_MS);
    return { ok: !!msg.ok, error: msg.error };
  }

  async function renameItem(parsePath, newName, expectedIno) {
    const msg = await rpc('renameItem', { parsePath, newName, expectedIno, cacheDir }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) return { ok: false, error: msg.error };
    const item = msg.item;
    if (!item || typeof item.key !== 'string' || typeof item.parsePath !== 'string' || typeof item.name !== 'string') {
      return { ok: false, error: 'resolve' };
    }
    return { ok: true, item };
  }

  async function copyFiles(paths) {
    const msg = await rpc('copyFiles', { paths }, REQUEST_TIMEOUT_MS);
    return { ok: !!msg.ok, error: msg.error };
  }

  // 只在舞台拖动期间检查，慢回执不能触发下一次操作。
  async function dragTarget(hwnd, point) {
    const msg = await rpc('dragTarget', { hwnd: hwndText(hwnd), ...point }, 350);
    return msg.ok && (msg.target === 'desktop' || msg.target === 'external') ? msg.target : null;
  }

  async function dragFile(hwnd, parsePath, at) {
    try {
      const msg = await rpc('dragFile', { hwnd: hwndText(hwnd), parsePath, at }, FILE_DRAG_TIMEOUT_MS);
      const result = { ok: msg.ok === true, copied: msg.ok === true && msg.copied === true };
      if (result.ok && !result.copied && ['start', 'refused', 'timeout', 'cancel'].includes(msg.outcome)) {
        result.outcome = msg.outcome;
      }
      recordInput(result.copied ? 'drag-copy' : result.outcome ? 'drag-' + result.outcome : 'drag-error');
      return result;
    } catch (error) {
      recordInput('drag-error');
      throw error;
    }
  }

  async function clipboardFiles() {
    const msg = await rpc('clipboardFiles', {}, REQUEST_TIMEOUT_MS);
    if (!msg.ok || !Array.isArray(msg.paths)) throw new Error('读取文件剪贴板失败');
    return msg.paths;
  }

  async function createShortcut(targetPath, desktopDir) {
    const msg = await rpc('createShortcut', { targetPath, desktopDir }, REQUEST_TIMEOUT_MS);
    if (!msg.ok) return { ok: false, error: msg.error };
    return { ok: true, shortcutPath: msg.shortcutPath };
  }

  return {
    start,
    stop,
    onExit,
    onShellChange,
    systemDoubleClickMs,
    listDesktopItems,
    setDesktopVisible,
    attachDesktopLayer,
    detachDesktopLayer,
    ensureStageVisible,
    recordInput,
    launchItem,
    openContextMenu,
    resolvePaths,
    copyFiles,
    dragTarget,
    dragFile,
    clipboardFiles,
    recycleItem,
    renameItem,
    createShortcut,
  };
}

/** 独立、有上限的单次补救：绝不把恢复 RPC 交回已停止的实例。 */
async function restoreDesktopOnce(opts) {
  const options = opts || {};
  const exe = options.exe || path.join(__dirname, 'tray-helper', 'tray-helper.exe');
  if (!exe || !fs.existsSync(exe)) return false;
  const helper = createTrayHelper({
    exe,
    spawn: options.spawn,
    timers: options.timers,
  });
  try {
    await helper.start();
    const res = await helper.setDesktopVisible(true);
    return !!(res.found && res.visible);
  } catch {
    return false;
  } finally {
    try { await helper.stop(); } catch { /* 补救实例退出失败不抛出 */ }
  }
}

module.exports = {
  createTrayHelper,
  restoreDesktopOnce,
  sweepLegacyIconCache,
  REQUEST_TIMEOUT_MS,
  CONTEXT_MENU_TIMEOUT_MS,
  FILE_DRAG_TIMEOUT_MS,
  START_TIMEOUT_MS,
};
