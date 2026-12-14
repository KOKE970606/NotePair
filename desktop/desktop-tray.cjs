// 桌面收纳盒编排：没有盒子时不碰原生桌面；有盒子才藏起图标层、打开单扇统一桌面舞台窗。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const physics = require('./tray-box-physics.cjs');
const { sweepLegacyIconCache } = require('./tray-helper.cjs');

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
  const onOpenKb = opts.onOpenKb || null;
  const getTownWin = opts.getTownWin || (() => null);
  const assetsDir = opts.assetsDir || '';
  const workArea = opts.workArea;
  const desktopArea = opts.desktopArea;

  const known = new Map();
  const positions = new Map();
  let stageWin = null;
  let allDesktopItems = [];
  let loose = [];
  let lastSpawn = null;
  let fxToken = 0;
  let spawnSeq = 0;
  let drawerPull = null;
  let hidDesktop = false;
  let booted = false;
  let wired = false;
  let liveSync = false;
  let desktopTimer = null;
  let displayTimer = null;
  const desktopWatchers = [];
  const screenHandlers = [];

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

  function physicalDesktopBounds() {
    const rect = desktopRect();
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
      boxes: presentBoxes(),
      loose,
      origin: { x: rect.x, y: rect.y },
      workArea: areaRect(),
      workAreas: allWorkAreas(),
      artBaseUrl: artBase(),
      spawn: lastSpawn,
    };
  }

  function sendStageState() {
    if (!stageWin || stageWin.isDestroyed()) return;
    stageWin.webContents.send('tray:state', stagePayload());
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
    loose = trayStore.looseDesktopItems(allDesktopItems).map(viewItem);
  }

  async function refreshLoose() {
    const all = await trayHelper.listDesktopItems();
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
      focusable: false,
      enableLargerThanScreen: true,
      show: false,
      title: '手账熊 · 桌面收纳盒',
      webPreferences: prefs('tray-stage-preload.cjs'),
    });
    guard(win);
    win.setIgnoreMouseEvents(true, { forward: true });
    win.on('blur', () => {
      if (!win.isDestroyed()) win.webContents.send('tray:blur');
    });
    win.loadFile(path.join(__dirname, 'tray-stage.html'));
    win.webContents.once('did-finish-load', () => sendStageState());
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show(); });
    return win;
  }

  async function bringUpLayer() {
    if (hidDesktop && stageWin && !stageWin.isDestroyed()) return;
    await trayHelper.start();
    try {
      await refreshLoose();
      if (!stageWin || stageWin.isDestroyed()) {
        stageWin = openStage();
        await trayHelper.attachDesktopLayer(stageWin.getNativeWindowHandle(), physicalDesktopBounds());
        sendStageState();
      }
      await trayHelper.setDesktopVisible(false);
      hidDesktop = true;
      ensureLiveSync();
    } catch (error) {
      await restoreNativeDesktop();
      throw error;
    }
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
    const probe = boxSize({ cols: 3, rows: 2 });
    const at = placeAt(point.screenX, point.screenY, probe);
    const created = trayStore.createBox({ x: at.x, y: at.y, icon: point.icon, color: point.color, title: point.title });
    if (point.justSpawned !== false) lastSpawn = { id: created.box.id, token: ++fxToken };
    if (!hidDesktop) await bringUpLayer();
    else sendStageState();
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
    if (result.remainingCount === 0) await restoreNativeDesktop();
    else {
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

  function scheduleDesktopRefresh() {
    if (desktopTimer) clearTimeout(desktopTimer);
    desktopTimer = setTimeout(() => {
      desktopTimer = null;
      if (!stageWin || stageWin.isDestroyed()) return;
      refreshLoose().then(() => sendStageState()).catch((error) => {
        console.error('桌面目录刷新没完成', error.message);
      });
    }, 400);
  }

  function scheduleDisplayRefresh() {
    if (displayTimer) clearTimeout(displayTimer);
    displayTimer = setTimeout(() => {
      displayTimer = null;
      if (!stageWin || stageWin.isDestroyed()) return;
      const rect = desktopRect();
      stageWin.setBounds(rect);
      if (typeof trayHelper.attachDesktopLayer === 'function') {
        void trayHelper.attachDesktopLayer(stageWin.getNativeWindowHandle(), physicalDesktopBounds()).catch(() => {});
      }
      sendStageState();
    }, 400);
  }

  function ensureLiveSync() {
    if (liveSync) return;
    liveSync = true;
    for (const dir of desktopWatchList()) {
      try {
        if (!fs.existsSync(dir)) continue;
        const watcher = fs.watch(dir, () => scheduleDesktopRefresh());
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
    if (desktopTimer) { clearTimeout(desktopTimer); desktopTimer = null; }
    if (displayTimer) { clearTimeout(displayTimer); displayTimer = null; }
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

  async function restoreNativeDesktop() {
    releaseLiveSync();
    if (hidDesktop) {
      try { await trayHelper.setDesktopVisible(true); } catch (error) {
        console.error('恢复桌面图标失败', error.message);
      }
      hidDesktop = false;
    }
    if (stageWin && !stageWin.isDestroyed()) {
      try { await trayHelper.detachDesktopLayer(stageWin.getNativeWindowHandle()); } catch {}
    }
    destroyWin(stageWin);
    stageWin = null;
    loose = [];
    allDesktopItems = [];
    positions.clear();
    lastSpawn = null;
  }

  async function stop() {
    releaseLiveSync();
    if (drawerPull) {
      drawerPull = null;
      fxLayer?.trayPullCancel();
    }
    if (hidDesktop) {
      try { await trayHelper.setDesktopVisible(true); } catch (error) {
        console.error('恢复桌面图标失败', error.message);
      }
      hidDesktop = false;
    }
    if (stageWin && !stageWin.isDestroyed()) {
      try { await trayHelper.detachDesktopLayer(stageWin.getNativeWindowHandle()); } catch {}
    }
    try { await trayHelper.stop(); } catch (error) {
      console.error('桌面收纳盒小助手没停下', error.message);
    }
    destroyWin(stageWin);
    stageWin = null;
    loose = [];
    allDesktopItems = [];
    positions.clear();
    lastSpawn = null;
  }

  async function handleDrawerPull(event, payload) {
    if (!isTown(event) || !payload || typeof payload.phase !== 'string') return { ok: false, reason: 'window' };
    const kind = payload.kind === 'kb' ? 'kb' : 'tray-box';
    if (payload.phase === 'start') {
      if (!payload.anchor || !Number.isFinite(payload.anchor.x) || !Number.isFinite(payload.anchor.y)) return { ok: false, reason: 'point' };
      if (kind === 'kb' && !canOpenKb()) return { ok: false, reason: 'auth' };
      if (kind === 'kb') {
        drawerPull = { kind: 'kb' };
        fxLayer?.trayPullStart({ kind: 'kb', anchor: payload.anchor, artBaseUrl: artBase(), popDistance: 64 });
        return { ok: true };
      }
      spawnSeq += 1;
      const warmColors = physics.COLORS.slice(0, 5);
      const pickColor = warmColors[spawnSeq % warmColors.length];
      const pickIcon = physics.THEME_ICONS[spawnSeq % physics.THEME_ICONS.length];
      drawerPull = { kind: 'tray-box', icon: pickIcon.id, color: pickColor.id };
      fxLayer?.trayPullStart({
        kind: 'tray-box',
        anchor: payload.anchor,
        iconUrl: physics.artHref(artBase(), pickIcon.file),
        label: `${pickIcon.name}盒子`,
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
      const res = fxLayer?.trayPullEnd() || { popped: false, screenX: 0, screenY: 0 };
      if (!current || !res.popped) return { ok: true, popped: false };
      if (current.kind === 'kb') {
        if (canOpenKb() && onOpenKb) onOpenKb({ x: res.screenX, y: res.screenY });
        return { ok: true, popped: true };
      }
      const created = await spawnBox({
        screenX: res.screenX,
        screenY: res.screenY,
        icon: current.icon,
        color: current.color,
        justSpawned: true,
      });
      return { ok: true, popped: true, box: created.box };
    }
    return { ok: false, reason: 'phase' };
  }

  function wire() {
    if (wired) return;
    wired = true;
    ipcMain.handle('town:drawer-pull', (event, payload) => handleDrawerPull(event, payload));
    ipcMain.handle('town:spawn-tray-box', (event, point) => {
      if (!isTown(event)) return { ok: false, reason: 'window' };
      if (!point || !Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return { ok: false, reason: 'point' };
      return spawnBox(point);
    });
    ipcMain.handle('tray:stage-state', (event) => {
      if (!isStage(event)) return { ok: false, reason: 'window' };
      return { ok: true, ...stagePayload() };
    });
    ipcMain.handle('tray:update-box', (event, data) => {
      if (!isStage(event) || !data || typeof data.id !== 'string') return { ok: false, reason: 'window' };
      const saved = trayStore.updateBox(data.id, data.patch || {});
      if (!saved.ok) return saved;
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
      if (!saved.ok) return saved;
      const expanded = before ? (saved.box.cols * saved.box.rows > before.cols * before.rows) : false;
      positions.delete(item.key);
      rebuildLoose();
      return { ok: true, expanded, box: saved.box, state: stagePayload() };
    });
    ipcMain.handle('tray:remove-item', async (event, data) => {
      if (!isStage(event) || !data || typeof data.boxId !== 'string' || typeof data.key !== 'string') return { ok: false, reason: 'window' };
      const removed = trayStore.removeItem(data.boxId, data.key);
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
    ipcMain.handle('tray:delete-item', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.parsePath !== 'string' || !payload.parsePath) return { ok: false, reason: 'window' };
      const parsePath = payload.parsePath;
      if (parsePath.startsWith('::') || parsePath.includes('::{')) return { ok: false, reason: 'virtual' };
      // 严禁碰桌面目录以外的任何原文件/原文件夹：只删桌面里的图标或新建的 .lnk / .url。
      if (!isInDesktopDir(parsePath)) return { ok: false, reason: 'not-desktop' };
      if (typeof trayHelper.recycleItem !== 'function') return { ok: false, reason: 'unsupported' };
      const recycled = await trayHelper.recycleItem(parsePath);
      if (!recycled || !recycled.ok) return { ok: false, reason: (recycled && recycled.error) || 'recycle' };
      const key = typeof payload.key === 'string' ? payload.key : '';
      if (key) {
        if (typeof payload.boxId === 'string' && payload.boxId) {
          trayStore.removeItem(payload.boxId, key);
        } else {
          for (const box of trayStore.listBoxes()) {
            if (box.items.some((entry) => entry.key === key)) trayStore.removeItem(box.id, key);
          }
        }
        positions.delete(key);
      }
      await refreshLoose();
      return { ok: true, state: stagePayload() };
    });
    ipcMain.handle('tray:drop-external', async (event, payload) => {
      if (!isStage(event) || !payload || typeof payload.boxId !== 'string') return { ok: false, reason: 'window' };
      if (!trayStore.getBox(payload.boxId)) return { ok: false, reason: 'missing' };
      const rawPaths = Array.isArray(payload.paths) ? payload.paths.filter((v) => typeof v === 'string' && v) : [];
      const rawUrls = Array.isArray(payload.urls) ? payload.urls.filter((v) => typeof v === 'string' && /^https?:\/\//i.test(v)) : [];
      if (!rawPaths.length && !rawUrls.length) return { ok: false, reason: 'empty' };
      const desktopDir = primaryDesktopDir();
      const targets = [];
      for (const filePath of rawPaths) {
        if (isInDesktopDir(filePath)) {
          targets.push(filePath);
          continue;
        }
        if (desktopDir && typeof trayHelper.createShortcut === 'function') {
          const created = await trayHelper.createShortcut(filePath, desktopDir);
          if (created && created.ok && created.shortcutPath) {
            targets.push(created.shortcutPath);
          }
        }
      }
      for (const url of rawUrls) {
        try {
          const createdUrl = createUrlShortcut(url, desktopDir);
          if (createdUrl) targets.push(createdUrl);
        } catch (error) { /* 创建网页快捷方式失败时跳过 */ }
      }
      if (!targets.length) return { ok: false, reason: 'shortcut' };
      const resolved = await trayHelper.resolvePaths(targets);
      let added = 0;
      for (const item of resolved) {
        remember(item);
        const saved = trayStore.putItem(payload.boxId, item);
        if (!saved.ok) return saved;
        added += 1;
      }
      await refreshLoose();
      return { ok: true, added, state: stagePayload() };
    });
    ipcMain.on('tray:stage-pass', (event, ignore) => {
      if (!isStage(event) || !stageWin || stageWin.isDestroyed()) return;
      stageWin.setIgnoreMouseEvents(ignore === true, { forward: true });
    });
    ipcMain.on('tray:stage-focus', (event, focusable) => {
      if (!isStage(event) || !stageWin || stageWin.isDestroyed()) return;
      if (typeof stageWin.setFocusable === 'function') stageWin.setFocusable(focusable === true);
      if (focusable === true && typeof stageWin.focus === 'function') stageWin.focus();
    });
  }

  async function start() {
    wire();
    if (opts.cacheDir) sweepLegacyIconCache(opts.cacheDir);
    if (booted) return { active: hidDesktop };
    booted = true;
    const list = trayStore.listBoxes();
    if (list.length === 0) return { active: false };
    await bringUpLayer();
    return { active: true };
  }

  return {
    start,
    stop,
    spawnBox,
    spawnAtDefault,
    restoreNativeDesktop,
    dissolve,
  };
}

module.exports = { createDesktopTray, boxSize };
