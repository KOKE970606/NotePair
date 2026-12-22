// 桌面收纳盒编排：没有盒子时不碰原生桌面；有盒子才藏起图标层、打开单扇统一桌面舞台窗。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const physics = require('./tray-box-physics.cjs');
const { create } = require('../assets/looseleaf/language.js');
const trayWords = require('./tray-words.js');
const { readFeel } = require('./fx-layer.cjs');
const { sweepLegacyIconCache, restoreDesktopOnce } = require('./tray-helper.cjs');
const { pasteFiles } = require('./tray-copy.cjs');
const { trayPlanner } = require('./pen-tray.cjs');

function boxSize(box) {
  return physics.windowSize(box);
}

function createDesktopTray(opts) {
  if (!opts || !opts.trayStore || !opts.trayHelper || !opts.BrowserWindow || !opts.ipcMain) {
    throw new Error('desktop tray missing deps');
  }
  if (typeof opts.workArea !== 'function' && !opts.workArea && !opts.screen) {
    throw new Error('desktop tray missing work area');
  }
  const trayStore = opts.trayStore;
  const trayHelper = opts.trayHelper;
  const TrayWin = opts.BrowserWindow;
  const ipcMain = opts.ipcMain;
  const fxLayer = opts.fxLayer || null;
  const canOpenKb = opts.canOpenKb || (() => false);
  const openWindow = { kb: opts.onOpenKb, photos: opts.onOpenPhotos };
  const getTownWin = opts.getTownWin || (() => null);
  const assetsDir = opts.assetsDir || '';
  const workArea = opts.workArea;
  const desktopArea = opts.desktopArea;
  const interfaceLanguage = opts.interfaceLanguage || (() => 'zh-CN');
  const ui = create(interfaceLanguage());
  trayWords.register(ui);
  function text(id) {
    ui.set(interfaceLanguage());
    return ui.t(id);
  }
  function defaultName(icon) {
    return text('trayDefault.' + (physics.THEME_ICONS.some(item => item.id === icon) ? icon : 'work'));
  }

  const known = new Map();
  const positions = new Map();
  let stageWin = null;
  let allDesktopItems = [];
  let loose = [];
  let lastSpawn = null;
  let fxToken = 0;
  let spawnSeq = 0;
  let drawerPull = null;
  let restoreDue = false;
  let stopping = false;
  let generation = 0;
  let refreshSeq = 0;
  let layerQueue = Promise.resolve();
  let signalReady = null;
  let cancelLoading = null;
  let deleting = false;
  let pasting = false;
  let dropping = false;
  let draggingFile = false;
  let stateSeq = 0;
  let wired = false;
  let liveSync = false;
  let desktopTimer = null;
  let displayTimer = null;
  let wakeTimer = null;
  let inputWatch = null;
  let stageFocusable = false;
  let stageShape;
  let appliedShape = '';
  const wakeDelayMs = Number.isFinite(opts.wakeDelayMs) ? Math.max(0, opts.wakeDelayMs) : 500;
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
  const rescueDesktopIcons = typeof opts.rescueDesktopIcons === 'function'
    ? opts.rescueDesktopIcons
    : () => restoreDesktopOnce({ exe: opts.helperExe });
  const desktopWatchers = [];
  const screenHandlers = [];
  let unsubHelperExit = null;
  const helperCrashTimes = [];

  function areaRect() {
    if (typeof workArea === 'function') return workArea();
    if (workArea) return workArea;
    return opts.screen.getPrimaryDisplay().workArea;
  }

  function desktopRect() {
    if (typeof desktopArea === 'function') return desktopArea();
    if (desktopArea) return desktopArea;
    return areaRect();
  }

  function fromScreenPoint(x, y) {
    if (opts.screen && typeof opts.screen.screenToDipPoint === 'function') {
      return opts.screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) });
    }
    return { x, y };
  }

  function toScreenPoint(x, y) {
    if (opts.screen && typeof opts.screen.dipToScreenPoint === 'function') {
      return opts.screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) });
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  function physicalDesktopBounds(rect) {
    const tl = toScreenPoint(rect.x, rect.y);
    const br = toScreenPoint(rect.x + rect.width, rect.y + rect.height);
    return {
      x: tl.x,
      y: tl.y,
      width: Math.max(1, br.x - tl.x),
      height: Math.max(1, br.y - tl.y),
    };
  }

  function allWorkAreas() {
    const displays = opts.screen && typeof opts.screen.getAllDisplays === 'function' ? opts.screen.getAllDisplays() : [];
    if (displays.length) return displays.map((d) => d.workArea).filter(Boolean);
    return [areaRect()];
  }

  function artBase() {
    if (!assetsDir) return '';
    return pathToFileURL(assetsDir).href;
  }

  function prefs(file) {
    return {
      preload: path.join(__dirname, file),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    };
  }

  function owns(win, event) {
    return !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  }

  function isTown(event) {
    return owns(getTownWin(), event);
  }

  function isStage(event) {
    return owns(stageWin, event);
  }

  function remember(item) {
    if (!item || typeof item.key !== 'string' || !item.key) return;
    known.set(item.key, item);
  }

  function viewItem(item) {
    const over = positions.get(item.key);
    const pt = over || fromScreenPoint(item.x, item.y);
    const iconPath = typeof item.iconPath === 'string' ? item.iconPath : '';
    return {
      key: item.key,
      name: item.name,
      parsePath: item.parsePath,
      isVirtual: item.isVirtual === true,
      x: pt.x,
      y: pt.y,
      iconUrl: iconPath ? pathToFileURL(iconPath).href : '',
    };
  }

  function presentBoxes() {
    return trayStore.listBoxes().map((box) => ({
      ...box,
      items: box.items.map((item) => {
        const extra = known.get(item.key);
        const iconPath = extra && typeof extra.iconPath === 'string' ? extra.iconPath : '';
        return { ...item, iconUrl: iconPath ? pathToFileURL(iconPath).href : '' };
      }),
    }));
  }

  function stagePayload() {
    const rect = desktopRect();
    return {
      stateSeq: ++stateSeq,
      boxes: presentBoxes(),
      loose,
      origin: { x: rect.x, y: rect.y },
      workArea: areaRect(),
      workAreas: allWorkAreas(),
      artBaseUrl: artBase(),
      spawn: lastSpawn,
    };
  }

  function sendStageState(notice) {
    if (!stageWin || stageWin.isDestroyed()) return;
    stageWin.webContents.send('tray:state', { ...stagePayload(), notice });
  }

  // 布局编辑有即时预览。没能落盘就回推上一版，避免用户看到未保存的改动。
  function rejectedChange(result) {
    const notice = result.recycled ? text('trayNotice.recycled')
      : result.reason === 'storage' ? text('trayNotice.storage') : undefined;
    sendStageState(notice);
    return result;
  }

  function guard(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('close', (event) => { event.preventDefault(); });
  }

  function destroyWin(win) {
    if (!win || win.isDestroyed()) return;
    win.destroy();
  }

  function rebuildLoose() {
    const keep = new Set(allDesktopItems.map((item) => item.key));
    for (const box of trayStore.listBoxes()) {
      for (const item of box.items) keep.add(item.key);
    }
    for (const key of known.keys()) if (!keep.has(key)) known.delete(key);
    for (const key of positions.keys()) if (!keep.has(key)) positions.delete(key);
    loose = trayStore.looseDesktopItems(allDesktopItems).map(viewItem);
  }

  async function refreshLoose() {
    const seq = ++refreshSeq;
    const all = await trayHelper.listDesktopItems();
    if (seq !== refreshSeq) return;
    allDesktopItems = all;
    for (const item of all) remember(item);
    rebuildLoose();
  }

  function openStage() {
    const rect = desktopRect();
    const win = new TrayWin({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      enableLargerThanScreen: true,
      show: false,
      title: text('tray.window'),
      webPreferences: prefs('tray-stage-preload.cjs'),
    });
    guard(win);
    stageFocusable = false;
    stageShape = undefined;
    appliedShape = '';
    // 不透明度设为比全不透明低一档，让 Windows 保持分层，避免鼠标进出时切换桌面合成方式。
    win.setOpacity(254 / 255);
    for (const event of ['unresponsive', 'responsive']) {
      win.on(event, () => {
        if (win === stageWin) trayHelper.recordInput?.(event);
      });
    }
    win.on('blur', () => {
      if (!win.isDestroyed()) win.webContents.send('tray:blur');
    });
    const failed = () => {
      if (win === stageWin) void restoreNativeDesktop();
    };
    win.webContents.on('render-process-gone', failed);
    win.webContents.on('did-fail-load', (_event, _code, _msg, _url, main) => {
      if (main) failed();
    });
    win.on('closed', failed);
    return win;
  }

  async function attachStage(win, turn, initial) {
    const rect = desktopRect();
    // Windows 初建透明窗时可能只给一屏，固定尺寸又会锁住这个宽度。
    // 先让 Electron 按所有屏的工作区更新窗口尺寸约束，再交给小助手挂到桌面。
    win.setBounds(rect);
    await trayHelper.attachDesktopLayer(win.getNativeWindowHandle(), physicalDesktopBounds(rect));
    if (turn !== generation || win.isDestroyed()) return false;
    if (initial && !stageShape?.length) throw new Error('桌面舞台缺少输入区域');
    applyStageShape(win, true);
    if (initial) win.show();
    if (turn !== generation || win.isDestroyed()) return false;
    if (win.isVisible?.() === false) throw new Error('桌面舞台未显示');
    // 挂接成功不代表实际画布足够宽。缺了一屏时不能再隐藏系统图标。
    const actual = win.getBounds();
    if (actual.width + 1 < rect.width || actual.height + 1 < rect.height) {
      throw new Error(`桌面舞台只有 ${actual.width}×${actual.height}，需要 ${rect.width}×${rect.height}`);
    }
    sendStageState();
    return true;
  }

  // 系统图标只能串行切换。恢复先取消尚在加载的舞台，再等正在执行的系统调用收尾。
  function queueLayer(task) {
    const result = layerQueue.then(task);
    layerQueue = result.catch(() => {});
    return result;
  }

  async function loadStage(win) {
    let timer;
    const painted = new Promise((resolve) => win.once('ready-to-show', resolve));
    const ready = new Promise((resolve) => { signalReady = resolve; });
    const cancelled = new Promise((resolve, reject) => {
      cancelLoading = () => resolve(false);
      timer = setTimeout(() => reject(new Error('桌面舞台加载超时')), 15000);
    });
    try {
      const loaded = win.loadFile(path.join(__dirname, 'tray-stage.html'));
      return await Promise.race([Promise.all([loaded, painted, ready]).then(() => true), cancelled]);
    } finally {
      clearTimeout(timer);
      signalReady = null;
      cancelLoading = null;
    }
  }

  function bringUpLayer() {
    const turn = generation;
    return queueLayer(async () => {
      if (turn !== generation || stopping) return false;
      if (liveSync && stageWin && !stageWin.isDestroyed()) {
        sendStageState();
        return true;
      }
      try {
        await trayHelper.start();
        if (turn !== generation) return false;
        await refreshLoose();
        if (turn !== generation) return false;
        const win = stageWin = openStage();
        if (!await loadStage(win) || turn !== generation) return false;
        if (!await attachStage(win, turn, true)) return false;
        const pending = restoreDue;
        restoreDue = true;
        const result = await trayHelper.setDesktopVisible(false);
        if (!result.found || result.visible || result.wasVisible === false) restoreDue = pending;
        if (!result.found || result.visible) throw new Error('未能接管桌面图标');
        if (turn !== generation) return false;
        ensureLiveSync();
        return true;
      } catch (error) {
        await releaseLayer();
        throw error;
      }
    });
  }

  function placeAt(screenX, screenY, size) {
    const rect = desktopRect();
    const maxX = Math.max(rect.x, rect.x + rect.width - size.width);
    const maxY = Math.max(rect.y, rect.y + rect.height - size.height);
    return {
      x: Math.round(Math.min(Math.max(rect.x, screenX - size.width / 2), maxX)),
      y: Math.round(Math.min(Math.max(rect.y, screenY - size.height / 2), maxY)),
    };
  }

  async function spawnBox(point) {
    wire();
    if (stopping) return { ok: false, reason: 'stopping' };
    const probe = boxSize({ cols: 3, rows: 2 });
    const at = placeAt(point.screenX, point.screenY, probe);
    const title = typeof point.title === 'string' && point.title.trim() ? point.title : defaultName(point.icon);
    const created = trayStore.createBox({ x: at.x, y: at.y, icon: point.icon, color: point.color, title });
    if (!created.ok) return rejectedChange(created);
    const hadLayer = liveSync;
    if (point.justSpawned !== false) lastSpawn = { id: created.box.id, token: ++fxToken };
    let ready = false;
    try {
      ready = await bringUpLayer();
    } catch (error) {
      if (!hadLayer && !liveSync) trayStore.dissolveBox(created.box.id);
      throw error;
    }
    if (!ready) {
      if (!hadLayer && !liveSync) trayStore.dissolveBox(created.box.id);
      return { ok: false, reason: 'cancelled' };
    }
    if (fxLayer && point.justSpawned !== false) {
      fxLayer.burst({
        kind: 'sparks',
        x: created.box.x + 48,
        y: created.box.y + 10,
        artBaseUrl: artBase(),
      });
    }
    return created;
  }

  async function spawnAtDefault() {
    const rect = areaRect();
    const n = trayStore.listBoxes().length;
    return spawnBox({ screenX: rect.x + 260 + (n % 5) * 32, screenY: rect.y + 220 + (n % 5) * 28 });
  }

  async function dissolve(id, dissolveOpts) {
    const result = trayStore.dissolveBox(id);
    if (!result.ok) return result;
    if (result.remainingCount === 0) {
      const restored = await restoreNativeDesktop();
      if (!restored && stageWin && !stageWin.isDestroyed()) {
        rebuildLoose();
        sendStageState(text('trayNotice.restore'));
      }
    } else {
      rebuildLoose();
      if (!dissolveOpts || !dissolveOpts.silent) sendStageState();
    }
    return result;
  }

  function normalizeDir(dir) {
    return path.resolve(String(dir || '')).replace(/[\\/]+$/, '').toLowerCase();
  }

  function desktopWatchList() {
    if (Object.prototype.hasOwnProperty.call(opts, 'watchDesktop')) {
      return Array.isArray(opts.watchDesktop) ? opts.watchDesktop.filter((dir) => typeof dir === 'string' && dir) : [];
    }
    const found = [];
    if (opts.app && typeof opts.app.getPath === 'function') {
      try { found.push(opts.app.getPath('desktop')); } catch (error) { /* 拿不到系统桌面目录就跳过 */ }
    }
    try { found.push(path.join(os.homedir(), 'Desktop')); } catch (error) { /* 静默 */ }
    const pub = process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : '';
    if (pub && fs.existsSync(pub)) found.push(pub);
    const uniq = [];
    for (const dir of found) if (dir && !uniq.some((u) => normalizeDir(u) === normalizeDir(dir))) uniq.push(dir);
    return uniq;
  }

  function primaryDesktopDir() {
    const list = desktopWatchList();
    for (const dir of list) {
      if (dir && fs.existsSync(dir)) return dir;
    }
    return list[0] || '';
  }

  function isInDesktopDir(filePath) {
    if (typeof filePath !== 'string' || !filePath) return false;
    const parent = normalizeDir(path.dirname(filePath));
    return desktopWatchList().some((dir) => normalizeDir(dir) === parent);
  }

  function createUrlShortcut(url, desktopDir) {
    if (!desktopDir || !fs.existsSync(desktopDir)) return '';
    let host = '网页快捷方式';
    try {
      const parsed = new URL(url);
      host = parsed.hostname.replace(/^www\./i, '') || '网页快捷方式';
    } catch {}
    const base = host.replace(/[<>:"/\\|?*]/g, '_').trim() || '网页快捷方式';
    let target = path.join(desktopDir, `${base}.url`);
    let n = 2;
    while (fs.existsSync(target)) {
      target = path.join(desktopDir, `${base} (${n}).url`);
      n += 1;
    }
    fs.writeFileSync(target, `[InternetShortcut]\r\nURL=${url}\r\n`, 'utf8');
    return target;
  }

  function applyStageShape(win, force = false) {
    // Electron 的空数组表示整窗。只有主动拖动或打开面板时才允许接住空白处。
    const regions = [];
    if (stageShape !== null) {
      const { width, height } = win.getBounds();
      for (const r of stageShape) {
        const x = Math.max(0, Math.floor(r.x));
        const y = Math.max(0, Math.floor(r.y));
        const right = Math.min(width, Math.ceil(r.x + r.width));
        const bottom = Math.min(height, Math.ceil(r.y + r.height));
        if (right > x && bottom > y) regions.push({ x, y, width: right - x, height: bottom - y });
      }
      if (!regions.length) regions.push({ x: -1, y: -1, width: 1, height: 1 });
    }
    const key = JSON.stringify(regions);
    if (force || key !== appliedShape) {
      win.setShape(regions);
      appliedShape = key;
      if (win === stageWin) inputWatch?.afterChange('shape');
    }
  }

  // 下载时一次文件落地可能经历多次写入、改名和图标重排。临时文件温和合并抖动，落地后切回常规窗口，始终保证最终扫描和输入检查。
  function watchDesktopChanges(win, input) {
    let reading = false, changed = false;
    const active = () => liveSync && !stopping && stageWin === win && !win.isDestroyed();
    const isTempFile = (name) => typeof name === 'string' && /\.(crdownload|tmp|part)$/i.test(name);
    const schedule = (filename) => {
      if (!active()) return;
      changed = true;
      if (reading) return;
      const delayMs = isTempFile(filename) ? 850 : 400;
      clearTimeout(desktopTimer);
      desktopTimer = setTimeout(async () => {
        desktopTimer = null;
        if (!active()) return;
        reading = true;
        changed = false;
        // 先发输入检查，再让小助手进入可能耗时的外壳枚举。列表没变也可能发生显隐切换。
        input?.check('desktop');
        try {
          await refreshLoose();
          if (active()) sendStageState();
        } catch (error) {
          console.error('桌面目录刷新没完成', error.message);
        } finally {
          reading = false;
          if (active()) {
            input?.afterChange('desktop');
            if (changed) schedule();
          }
        }
      }, delayMs);
    };
    return schedule;
  }

  function scheduleDisplayRefresh() {
    if (displayTimer) clearTimeout(displayTimer);
    displayTimer = setTimeout(() => {
      displayTimer = null;
      const win = stageWin;
      const turn = generation;
      void queueLayer(async () => {
        if (turn !== generation || !liveSync || !win || win.isDestroyed()) return;
        await attachStage(win, turn, false);
      }).catch((error) => {
        console.error('桌面显示区域更新失败', error.message);
        if (turn === generation) void restoreNativeDesktop();
      });
    }, 400);
  }

  // 父窗一直可见时，桌面图标重排仍可能再次隐藏输入子窗。用实际句柄确认，不把异步显示请求当成已恢复。
  function watchStageInput(win) {
    if (typeof trayHelper.ensureStageVisible !== 'function') return null;
    let checking = false, failed = false, closed = false;
    let pending = '', followUp = null, recovering = false;
    const active = () => !closed && !stopping && liveSync && stageWin === win && !win.isDestroyed();
    function afterChange(reason) {
      if (!active()) return;
      // 同一轮绘制只查一次，拖动时不会跟着每次窗口区域变化发送请求。
      if (followUp) return;
      followUp = setTimeout(() => {
        followUp = null;
        void check(reason);
      }, 120);
      followUp.unref?.();
    }
    async function check(reason) {
      if (!active() || win.isVisible?.() === false) return;
      if (checking) {
        if (reason) pending = reason;
        return;
      }
      checking = true;
      try {
        const result = await trayHelper.ensureStageVisible(win.getNativeWindowHandle());
        if (!active()) return;
        if (result?.legacyRestored) {
          if (!recovering) {
            trayHelper.recordInput?.(reason === 'desktop' ? 'desktop-hidden' : reason === 'shape' ? 'shape-hidden' : 'recovered');
            afterChange('confirm');
          }
          recovering = true;
        } else if (recovering && result?.inputVisible) {
          trayHelper.recordInput?.('confirmed');
          recovering = false;
        }
        if (result?.hostMismatch === true) {
          trayHelper.recordInput?.('host-mismatch');
          const turn = generation;
          void queueLayer(async () => {
            if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
            await attachStage(win, turn, false);
          }).catch((error) => {
            console.error('桌面宿主变化后重挂失败', error.message);
            if (turn === generation) void restoreNativeDesktop();
          });
        }
        if (result?.zRestored) trayHelper.recordInput?.('order');
        if (failed) trayHelper.recordInput?.('available');
        failed = false;
      } catch {
        if (active() && !failed) trayHelper.recordInput?.('unavailable');
        failed = true;
      } finally {
        checking = false;
        if (pending) { afterChange(pending); pending = ''; }
      }
    }
    const timer = setInterval(check, opts.inputCheckMs ?? 3000);
    timer.unref?.();
    return {
      check, afterChange,
      close() {
        closed = true;
        clearInterval(timer);
        clearTimeout(followUp);
      },
    };
  }

  function ensureLiveSync() {
    if (liveSync) return;
    liveSync = true;
    inputWatch = watchStageInput(stageWin);
    const scheduleDesktopRefresh = watchDesktopChanges(stageWin, inputWatch);
    for (const dir of desktopWatchList()) {
      try {
        if (!fs.existsSync(dir)) continue;
        const watcher = fs.watch(dir, (_event, filename) => scheduleDesktopRefresh(filename));
        watcher.on('error', () => {});
        desktopWatchers.push(watcher);
      } catch (error) { /* 没权限或目录不在，不挡舞台 */ }
    }
    const screen = opts.screen;
    if (screen && typeof screen.on === 'function') {
      const onChange = () => scheduleDisplayRefresh();
      for (const name of ['display-metrics-changed', 'display-added', 'display-removed']) {
        screen.on(name, onChange);
        screenHandlers.push([name, onChange]);
      }
    }
  }

  function releaseLiveSync() {
    liveSync = false;
    inputWatch?.close();
    inputWatch = null;
    if (desktopTimer) { clearTimeout(desktopTimer); desktopTimer = null; }
    if (displayTimer) { clearTimeout(displayTimer); displayTimer = null; }
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; }
    stageFocusable = false;
    while (desktopWatchers.length) {
      const watcher = desktopWatchers.pop();
      try { watcher.close(); } catch (error) { /* 静默 */ }
    }
    const screen = opts.screen;
    while (screenHandlers.length) {
      const pair = screenHandlers.pop();
      if (screen && typeof screen.removeListener === 'function') {
        try { screen.removeListener(pair[0], pair[1]); } catch (error) { /* 静默 */ }
      } else if (screen && typeof screen.off === 'function') {
        try { screen.off(pair[0], pair[1]); } catch (error) { /* 静默 */ }
      }
    }
  }

  async function releaseLayer() {
    if (restoreDue) {
      try {
        const result = await trayHelper.setDesktopVisible(true);
        if (!result.found || !result.visible) throw new Error('未找到可见的桌面图标层');
        restoreDue = false;
      } catch (error) {
        console.error('恢复桌面图标失败', error.message);
        // 恢复失败先留着仍可使用的舞台，下一次恢复或退出时再试。
        if (!stopping && liveSync && stageWin && !stageWin.isDestroyed() && !stageWin.webContents.isCrashed?.()) return false;
      }
    }
    releaseLiveSync();
    ++refreshSeq;
    const win = stageWin;
    stageWin = null;
    if (win && !win.isDestroyed()) {
      try { await trayHelper.detachDesktopLayer(win.getNativeWindowHandle()); } catch (error) {
        console.error('桌面舞台脱离失败', error.message);
      }
    }
    destroyWin(win);
    loose = [];
    allDesktopItems = [];
    known.clear();
    positions.clear();
    lastSpawn = null;
    return !restoreDue;
  }

  function restoreNativeDesktop() {
    ++generation;
    cancelLoading?.();
    return queueLayer(releaseLayer);
  }

  async function stop() {
    stopping = true;
    unsubHelperExit?.();
    unsubHelperExit = null;
    if (drawerPull) {
      drawerPull = null;
      fxLayer?.trayPullCancel();
    }
    await restoreNativeDesktop();
    try { await trayHelper.stop(); } catch (error) {
      console.error('桌面收纳盒小助手没停下', error.message);
    }
    // 只有本实例确曾隐藏过原生图标且常规恢复失败时，才启动独立有限次补救。
    if (restoreDue) {
      try {
        if (await rescueDesktopIcons()) restoreDue = false;
      } catch (error) {
        console.error('桌面图标独立补救失败', error.message);
      }
    }
  }

  async function handleDrawerPull(event, payload) {
    if (!isTown(event) || !payload || typeof payload.phase !== 'string') return { ok: false, reason: 'window' };
    const kind = ['kb', 'photos'].includes(payload.kind) ? payload.kind : 'tray-box';
    if (payload.phase === 'start') {
      if (!payload.anchor || !Number.isFinite(payload.anchor.x) || !Number.isFinite(payload.anchor.y)) return { ok: false, reason: 'point' };
      if (kind !== 'tray-box') {
        if (!canOpenKb()) return { ok: false, reason: 'auth' };
        drawerPull = { kind, anchor: payload.anchor };
        fxLayer?.trayPullStart({ kind, anchor: payload.anchor, artBaseUrl: artBase(), popDistance: 64 });
        return { ok: true };
      }
      spawnSeq += 1;
      const warmColors = physics.COLORS.slice(0, 5);
      const pickColor = warmColors[spawnSeq % warmColors.length];
      const pickIcon = physics.THEME_ICONS[spawnSeq % physics.THEME_ICONS.length];
      // 拖到一半切语言，松手仍按眼前的预览落名。
      drawerPull = { kind: 'tray-box', icon: pickIcon.id, color: pickColor.id, title: defaultName(pickIcon.id) };
      fxLayer?.trayPullStart({
        kind: 'tray-box',
        anchor: payload.anchor,
        iconUrl: physics.iconHref(artBase(), pickIcon),
        label: drawerPull.title,
        colorHex: pickColor.hex,
        colorRgb: pickColor.rgb,
        artBaseUrl: artBase(),
        popDistance: 64,
      });
      return { ok: true };
    }
    if (payload.phase === 'cancel') {
      drawerPull = null;
      fxLayer?.trayPullCancel();
      return { ok: true };
    }
    if (payload.phase === 'end') {
      const current = drawerPull;
      drawerPull = null;
      let res = fxLayer?.trayPullEnd();
      if (!res && current?.anchor) {
        // 没有动画层仍用本机落点和同一阈值，不能把点按当拖出。
        const p = opts.screen?.getCursorScreenPoint?.();
        if (p && Math.hypot(p.x - current.anchor.x, p.y - current.anchor.y) >= 64) {
          res = { popped: true, screenX: p.x, screenY: p.y };
        }
      }
      if (!current || !res?.popped) return { ok: true, popped: false };
      if (current.kind !== 'tray-box') {
        if (canOpenKb()) openWindow[current.kind]?.({ x: res.screenX, y: res.screenY });
        return { ok: true, popped: true };
      }
      const created = await spawnBox({
        screenX: res.screenX,
        screenY: res.screenY,
        icon: current.icon,
        color: current.color,
        title: current.title,
        justSpawned: true,
      });
      return created.ok ? { ok: true, popped: true, box: created.box } : created;
    }
    return { ok: false, reason: 'phase' };
  }

  function handleHelperExit() {
    if (stopping || !liveSync || !stageWin || stageWin.isDestroyed()) return;
    const now = nowFn();
    while (helperCrashTimes.length && now - helperCrashTimes[0] > 30_000) helperCrashTimes.shift();
    if (helperCrashTimes.length >= 2) {
      console.error('桌面收纳盒小助手连续异常退出，退回原生桌面');
      void restoreNativeDesktop();
      return;
    }
    helperCrashTimes.push(now);
    const win = stageWin;
    const turn = generation;
    void queueLayer(async () => {
      if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
      await attachStage(win, turn, false);
      if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
      if (restoreDue) {
        const hidden = await trayHelper.setDesktopVisible(false);
        if (!hidden.found || hidden.visible) throw new Error('重挂后桌面图标层状态异常');
      }
    }).catch((error) => {
      console.error('小助手异常退出后重挂失败', error.message);
      if (turn === generation) void restoreNativeDesktop();
    });
  }

  function wire() {
    if (wired) return;
    wired = true;
    if (typeof trayHelper.onExit === 'function') {
      unsubHelperExit = trayHelper.onExit(handleHelperExit);
    }
    ipcMain.handle('town:drawer-pull', (event, payload) => handleDrawerPull(event, payload));
    ipcMain.handle('town:spawn-tray-box', (event, point) => {
      if (!isTown(event)) return { ok: false, reason: 'window' };
      if (!point || !Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return { ok: false, reason: 'point' };
      return spawnBox(point);
    });
    ipcMain.on('tray:stage-ready', (event) => {
      if (isStage(event)) signalReady?.();
    });
    ipcMain.handle('tray:feel', (event) => isStage(event) ? readFeel().tray : null);
    ipcMain.handle('tray:stage-state', (event) => {
      if (!isStage(event)) return { ok: false, reason: 'window' };
      return { ok: true, ...stagePayload() };
    });
    ipcMain.handle('tray:update-box', (event, data) => {
      if (!isStage(event) || !data || typeof data.id !== 'string') return { ok: false, reason: 'window' };
      const saved = trayStore.updateBox(data.id, data.patch || {});
      if (!saved.ok) return rejectedChange(saved);
      return { ok: true, box: saved.box };
    });
    ipcMain.handle('tray:put-item', async (event, data) => {
      if (!isStage(event) || !data || typeof data.boxId !== 'string' || !data.item) return { ok: false, reason: 'window' };
      const item = {
        key: String(data.item.key || ''),
        parsePath: String(data.item.parsePath || ''),
        name: String(data.item.name || data.item.parsePath || ''),
        isVirtual: data.item.isVirtual === true,
        iconPath: typeof data.item.iconPath === 'string' ? data.item.iconPath : undefined,
      };
      if (!item.key || !item.parsePath) return { ok: false, reason: 'item' };
      const before = trayStore.getBox(data.boxId);
      const slot = Number.isInteger(data.slot) ? data.slot : undefined;
      const saved = trayStore.putItem(data.boxId, item, slot);
      if (!saved.ok) return rejectedChange(saved);
      const expanded = before ? (saved.box.cols * saved.box.rows > before.cols * before.rows) : false;
      positions.delete(item.key);
      rebuildLoose();
      return { ok: true, expanded, box: saved.box, state: stagePayload() };
    });
    ipcMain.handle('tray:remove-item', async (event, data) => {
      if (!isStage(event) || !data || typeof data.boxId !== 'string' || typeof data.key !== 'string') return { ok: false, reason: 'window' };
      const removed = trayStore.removeItem(data.boxId, data.key);
      if (removed.ok === false) return rejectedChange(removed);
      if (removed.removed && data.pos && Number.isFinite(data.pos.x) && Number.isFinite(data.pos.y)) {
        positions.set(data.key, { x: Math.round(data.pos.x), y: Math.round(data.pos.y) });
      }
      rebuildLoose();
      return { ok: true, removed: removed.removed, state: stagePayload() };
    });
    ipcMain.on('tray:move-loose', (event, data) => {
      if (!isStage(event) || !data || typeof data.key !== 'string') return;
      if (!Number.isFinite(data.x) || !Number.isFinite(data.y)) return;
      positions.set(data.key, { x: Math.round(data.x), y: Math.round(data.y) });
    });
    ipcMain.handle('tray:dissolve-box', async (event, data) => {
      if (!isStage(event) || !data || typeof data.id !== 'string') return { ok: false, reason: 'window' };
      const res = await dissolve(data.id, { silent: true });
      if (!res.ok) rejectedChange(res);
      return { ...res, state: stagePayload() };
    });
    ipcMain.handle('tray:launch-item', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.parsePath !== 'string' || !payload.parsePath) return { ok: false, reason: 'window' };
      return trayHelper.launchItem(payload.parsePath);
    });
    ipcMain.handle('tray:context-menu', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.parsePath !== 'string') return { ok: false, reason: 'window' };
      if (!Number.isFinite(payload.x) || !Number.isFinite(payload.y)) return { ok: false, reason: 'point' };
      try {
        const pt = toScreenPoint(payload.x, payload.y);
        const result = await trayHelper.openContextMenu(payload.parsePath, pt.x, pt.y);
        return { ok: true, invoked: !!result.invoked };
      } catch (error) {
        return { ok: false, reason: error.message };
      }
    });
    // 移动时查当前物理光标，松手时单独复核事件落点，防止把外部窗口当作它背后的盒子。
    ipcMain.handle('tray:drag-target', async (event, point) => {
      if (!isStage(event) || stopping || draggingFile) return null;
      if (point && (!Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
      try {
        const target = await trayHelper.dragTarget(stageWin.getNativeWindowHandle(), point && toScreenPoint(point.x, point.y));
        return isStage(event) ? target : null;
      } catch { return null; }
    });
    ipcMain.handle('tray:drag-file', async (event, payload) => {
      if (!isStage(event) || stopping || draggingFile || deleting || dropping || pasting) return { ok: false };
      const { key, boxId, at } = payload || {};
      const age = Date.now() - at;
      if (!Number.isSafeInteger(at) || age < 0 || age > 250 || typeof key !== 'string') return { ok: false };
      const items = boxId === null ? loose : trayStore.getBox(boxId)?.items;
      const item = items?.find(entry => entry.key === key);
      if (!item || item.isVirtual || !isInDesktopDir(item.parsePath) ||
          /[\0*?]/.test(item.parsePath) || path.resolve(item.parsePath) !== item.parsePath) return { ok: false };
      draggingFile = true;
      try {
        return await trayHelper.dragFile(stageWin.getNativeWindowHandle(), item.parsePath, at);
      } catch { return { ok: false }; }
      finally { draggingFile = false; }
    });
    // 舞台只给项目键。路径取自当前列表，不能让网页指定任意文件或粘贴目录。
    ipcMain.handle('tray:copy-items', async (event, payload) => {
      if (!isStage(event)) return { ok: false, reason: 'window' };
      if (!Array.isArray(payload?.keys) || !payload.keys.length) return { ok: false, reason: 'selection' };
      const selected = new Set(payload.keys);
      const available = new Map([...loose, ...trayStore.listBoxes().flatMap(box => box.items)].map(it => [it.key, it]));
      const paths = [];
      for (const key of selected) {
        const item = available.get(key);
        if (!item || item.isVirtual || !isInDesktopDir(item.parsePath)
            || /[\0*?]/.test(item.parsePath) || path.resolve(item.parsePath) !== item.parsePath) {
          return { ok: false, reason: 'selection' };
        }
        paths.push(item.parsePath);
      }
      try {
        const result = await trayHelper.copyFiles(paths);
        return { ok: result.ok, reason: result.error };
      } catch {
        return { ok: false, reason: 'clipboard' };
      }
    });
    ipcMain.handle('tray:paste-items', async (event, payload) => {
      if (!isStage(event)) return { ok: false, reason: 'window' };
      const boxId = payload?.boxId;
      if (typeof boxId !== 'string' || !trayStore.getBox(boxId)) return { ok: false, reason: 'missing' };
      if (pasting) return { ok: false, reason: 'busy' };
      pasting = true;
      let reason = 'clipboard';
      try {
        const paths = await trayHelper.clipboardFiles();
        if (!paths.length) return { ok: false, reason: 'empty' };
        const desktopDir = primaryDesktopDir();
        if (!desktopDir || !isStage(event) || !trayStore.getBox(boxId)) return { ok: false, reason: 'missing' };
        reason = 'copy';
        const { copied, failed } = await pasteFiles(paths, desktopDir);
        if (!copied.length) return { ok: false, reason };
        reason = 'unfiled';
        const items = await trayHelper.resolvePaths(copied);
        if (!items.length || !isStage(event)) return { ok: false, reason };
        const before = trayStore.getBox(boxId);
        if (!before) return { ok: false, reason };
        const saved = trayStore.putItems(boxId, items);
        if (!saved.ok) return { ok: false, reason };
        for (const item of items) remember(item);
        rebuildLoose();
        return { ok: true, keys: items.map(item => item.key), expanded: saved.box.rows > before.rows,
          failed: failed + copied.length - items.length, state: stagePayload() };
      } catch {
        return { ok: false, reason };
      } finally {
        pasting = false;
      }
    });
    ipcMain.handle('tray:delete-item', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.parsePath !== 'string' || !payload.parsePath) return { ok: false, reason: 'window' };
      const parsePath = payload.parsePath;
      if (parsePath.startsWith('::') || parsePath.includes('::{')) return { ok: false, reason: 'virtual' };
      // 与 Windows 桌面一致，文件和文件夹也是真实项目。只把当前所选项的完整路径交给系统。
      if (!isInDesktopDir(parsePath) || /[\0*?]/.test(parsePath) || path.resolve(parsePath) !== parsePath) {
        return { ok: false, reason: 'not-desktop' };
      }
      const { boxId, key } = payload;
      const items = boxId ? trayStore.getBox(boxId)?.items : loose;
      const item = items?.find((entry) => entry.key === key);
      if (!item || item.parsePath !== parsePath || item.isVirtual) return { ok: false, reason: 'selection' };
      if (typeof trayHelper.recycleItem !== 'function') return { ok: false, reason: 'unsupported' };
      if (deleting) return { ok: false, reason: 'busy' };
      deleting = true;
      try {
        const recycled = await trayHelper.recycleItem(parsePath);
        if (!recycled?.ok) return { ok: false, reason: recycled?.error || 'recycle' };
        // 系统确认框打开期间，归属可能已变，只清理同一实体的映射。
        const owner = trayStore.listBoxes().find((box) => box.items.some((entry) => entry.key === key && entry.parsePath === parsePath));
        const removed = owner && trayStore.removeItem(owner.id, key);
        if (!isStage(event)) return { ok: false, reason: 'window' };
        positions.delete(key);
        allDesktopItems = allDesktopItems.filter((entry) => entry.key !== key);
        rebuildLoose();
        try { await refreshLoose(); } catch (error) { console.error('删除后刷新桌面失败', error.message); }
        if (removed?.ok === false) return rejectedChange({ ...removed, recycled: true });
        return { ok: true, state: stagePayload() };
      } catch (error) {
        console.error('桌面项目删除失败', error.message);
        return { ok: false, reason: 'recycle' };
      } finally {
        deleting = false;
      }
    });
    ipcMain.handle('tray:drop-external', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.boxId !== 'string') return { ok: false, reason: 'window' };
      if (!trayStore.getBox(payload.boxId)) return { ok: false, reason: 'missing' };
      if (draggingFile || dropping || deleting || pasting) return { ok: false, reason: 'busy' };
      const rawPaths = Array.isArray(payload.paths) ? payload.paths.filter((v) => typeof v === 'string' && v) : [];
      const rawUrls = Array.isArray(payload.urls) ? payload.urls.filter((v) => typeof v === 'string' && /^https?:\/\//i.test(v)) : [];
      if (!rawPaths.length && !rawUrls.length) return { ok: false, reason: 'empty' };
      dropping = true;
      try {
        const desktopDir = primaryDesktopDir();
        const targets = [];
        const createdShortcuts = [];
        for (const filePath of rawPaths) {
          if (isInDesktopDir(filePath)) {
            targets.push(filePath);
            continue;
          }
          if (desktopDir && typeof trayHelper.createShortcut === 'function') {
            const created = await trayHelper.createShortcut(filePath, desktopDir);
            if (created && created.ok && created.shortcutPath) {
              targets.push(created.shortcutPath);
              createdShortcuts.push(created.shortcutPath);
            }
          }
        }
        for (const url of rawUrls) {
          try {
            const createdUrl = createUrlShortcut(url, desktopDir);
            if (createdUrl) {
              targets.push(createdUrl);
              createdShortcuts.push(createdUrl);
            }
          } catch (error) { /* 创建网页快捷方式失败时跳过 */ }
        }
        if (!targets.length) return { ok: false, reason: 'shortcut', createdShortcuts };
        const resolved = await trayHelper.resolvePaths(targets);
        if (!resolved.length) return { ok: false, reason: 'resolve', createdShortcuts };
        for (const item of resolved) remember(item);
        const saved = trayStore.putItems(payload.boxId, resolved);
        if (!saved.ok) {
          rebuildLoose();
          const notice = createdShortcuts.length
            ? text('trayNotice.shortcut')
            : undefined;
          if (notice) {
            sendStageState(notice);
            return { ...saved, added: 0, createdShortcuts };
          }
          return rejectedChange({ ...saved, added: 0, createdShortcuts });
        }
        await refreshLoose();
        return { ok: true, added: resolved.length, createdShortcuts, state: stagePayload() };
      } finally {
        dropping = false;
      }
    });
    ipcMain.on('tray:stage-shape', (event, rects) => {
      if (!isStage(event) || !stageWin || stageWin.isDestroyed()) return;
      if (rects !== null && (!Array.isArray(rects) || !rects.every((r) =>
        r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0))) return;
      stageShape = rects;
      if (!appliedShape) return;
      try {
        applyStageShape(stageWin);
      } catch (error) {
        console.error('桌面输入区域更新失败', error.message);
        void restoreNativeDesktop();
      }
    });
    ipcMain.on('tray:stage-focus', (event, focusable) => {
      if (!isStage(event) || !stageWin || stageWin.isDestroyed()) return;
      const next = focusable === true;
      if (next !== stageFocusable) {
        stageFocusable = next;
        if (typeof stageWin.setFocusable === 'function') stageWin.setFocusable(next);
        void inputWatch?.check('focus');
      }
      if (next && typeof stageWin.focus === 'function') stageWin.focus();
    });
  }

  const organize = trayPlanner({
    store: trayStore,
    areas: allWorkAreas,
    point: item => positions.get(item.key) || fromScreenPoint(item.x, item.y),
    async enumerate() {
      const turn = generation;
      if (stopping || deleting || pasting || dropping || drawerPull) throw Error('桌面正忙');
      const items = await trayHelper.listDesktopItems();
      if (turn !== generation || stopping || deleting || pasting || dropping || drawerPull) throw Error('桌面正忙');
      return items;
    },
    async updateStage(items, changes, count) {
      if (!count) return restoreNativeDesktop();
      ++refreshSeq;
      allDesktopItems = items;
      for (const item of items) remember(item);
      for (const { key } of changes) positions.delete(key);
      rebuildLoose();
      return bringUpLayer();
    },
  });

  async function start() {
    wire();
    if (opts.cacheDir) sweepLegacyIconCache(opts.cacheDir);
    const list = trayStore.listBoxes();
    if (list.length === 0) return { active: false };
    return { active: await bringUpLayer() };
  }

  function recoverAfterWake() {
    if (stopping || !liveSync || !stageWin || stageWin.isDestroyed()) return;
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      const win = stageWin;
      const turn = generation;
      if (stopping || !liveSync || !win || win.isDestroyed()) return;
      void queueLayer(async () => {
        if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
        await attachStage(win, turn, false);
        if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
        const hidden = await trayHelper.setDesktopVisible(false);
        if (!hidden.found || hidden.visible) throw new Error('唤醒后桌面图标层状态异常');
        if (turn !== generation || stopping || !liveSync || win !== stageWin || win.isDestroyed()) return;
        win.webContents.send('tray:blur');
      }).catch((error) => {
        console.error('唤醒后桌面舞台恢复失败', error.message);
        if (turn === generation) void restoreNativeDesktop();
      });
    }, wakeDelayMs);
    wakeTimer.unref?.();
  }

  return {
    start,
    stop,
    spawnBox,
    spawnAtDefault,
    organize,
    restoreNativeDesktop,
    dissolve,
    recoverAfterWake,
  };
}

module.exports = { createDesktopTray, boxSize };
