// NotePair 桌面程序：启动先是桌宠；双击桌宠显示 / 隐藏小镇窗口。
// 关掉小镇只是隐藏；退出程序才一起关掉桌宠、小镇和桌面贴，主机上的服务不受影响。
// 主机网页窗口（workWin）只在登录时出现。
const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, screen, session, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater } = require('./updater.cjs');
const { petPx, footPx, petHeight } = require('./pet-size.cjs');
const { workspaceOptions, registerWorkspaceControls, workspaceErrorPage } = require('./workspace-window.cjs');
const { createTown, COLORS: NOTE_COLORS } = require('./town.cjs');
const { createFxLayer, readFeel } = require('./fx-layer.cjs');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');
const { openPen } = require('./pen.cjs');
const { createLetterReads } = require('./letter-reads.cjs');
const { createKeyCount } = require('./keycount.cjs');
const { createTrayStore } = require('./tray-store.cjs');
const { createTrayHelper } = require('./tray-helper.cjs');
const { createDesktopTray } = require('./desktop-tray.cjs');
const { writeTextSync } = require('./atomic-file.cjs');
const { startSolo, selectHost } = require('./public-edition.cjs');

// 桌面舞台挂在 Progman/WorkerW 下，不属于顶层窗口；关闭原生遮挡检测，避免 Chromium 把 Chrome_RenderWidgetHostHWND 永久隐藏导致点击与拖拽失效。
if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}

const CONFIG_FILE = path.join(__dirname, 'app-config.json');
const soloCheck = !app.isPackaged && process.argv.includes('--solo-check');
const firstDayCheck = soloCheck && process.argv.includes('--first-day-check');
// 本地验证使用独立目录与实例锁，避免碰正在使用的安装版。
if (!app.isPackaged && !soloCheck && process.env.DOUBEAR_TEST_USER_DATA) {
  fs.mkdirSync(process.env.DOUBEAR_TEST_USER_DATA, { recursive: true });
  app.setPath('userData', process.env.DOUBEAR_TEST_USER_DATA);
}
// 两个检核入口的小镇右下角都标明用途，免得和正式版搞混。
if (!app.isPackaged && (soloCheck || process.env.DOUBEAR_CHECK)) {
  app.on('browser-window-created', (_, win) => {
    win.webContents.on('did-finish-load', () => {
      const url = win.webContents.getURL();
      if (!url.includes('town.html') || url.includes('note=')) return;
      const label = initial => require('./language-menu.cjs').languageMenu({ initial }).text(soloCheck ? 'soloCheckMode' : 'checkMode');
      void win.webContents.insertCSS(`${soloCheck ? '#shelfTrayBox { display: none !important; }' : ''}
        html::after { content: ${JSON.stringify(label('zh-CN'))}; position: fixed; right: 14px; bottom: 10px;
        z-index: 2147483647; pointer-events: none; font: 12px "LXGW WenKai Lite", sans-serif; color: #c2412d; opacity: .85; max-width: calc(100vw - 28px); }
        html:lang(en)::after { content: ${JSON.stringify(label('en'))}; }`);
    });
  });
}


function readConfig() {
  const envUrl = typeof process.env.DOUBEAR_SERVER_URL === 'string' && /^https?:\/\//.test(process.env.DOUBEAR_SERVER_URL)
    ? process.env.DOUBEAR_SERVER_URL
    : '';
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const serverUrl = envUrl || raw.serverUrl;
    if (typeof serverUrl === 'string' && /^https?:\/\//.test(serverUrl)) return { ...raw, serverUrl };
  } catch {
    /* 没打包配置时退回本机 */
  }
  if (envUrl) return { serverUrl: envUrl };
  return { serverUrl: 'http://127.0.0.1:6820' };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    writeTextSync(file, `${JSON.stringify(value, null, 2)}\n`);
  } catch {
    /* 位置存不下不影响使用 */
  }
}

const config = soloCheck ? {} : readConfig();
// 公开安装配置损坏时，不能把它当作内部部署并连接默认主机。
if (app.isPackaged && ((path.basename(process.execPath) === 'DouBearSolo.exe' && config.edition !== 'solo')
    || (path.basename(process.execPath) === 'DouBearClient.exe' && config.edition !== 'client'))) {
  app.exit(1);
}
const solo = soloCheck || (app.isPackaged && config.edition === 'solo');
const client = app.isPackaged && config.edition === 'client';
let confirmingBuild = !!(((solo && config.localBuild) || ((solo || client) && config.officialUpdate))
  && process.argv.some(s => /^--notepair-upgrade=[0-9a-f]{32}$/.test(s)));
let personal, settingsWindow, choosing = false, aiReady = false;
let publicRoot;
if (solo || client) {
  // 各版本隔开会话、稿件、实例锁与数据库。窗口回归可明确指定一份临时用户目录。
  if (soloCheck) {
    // 普通检核保留资料。首次体验的外层临时目录由启动脚本独占并清理，只接受固定格式的目录名。
    let parent = path.resolve(__dirname, '../.tmp/solo-check');
    fs.mkdirSync(parent, { recursive: true });
    if (firstDayCheck) {
      const name = process.env.DOUBEAR_FIRST_DAY_RUN;
      if (!/^first-[a-zA-Z0-9]{6}$/.test(name)) throw new Error('请从模拟新用户脚本启动。');
      parent = path.join(parent, name);
      if (!fs.lstatSync(parent).isDirectory()) throw new Error('临时目录不可用。');
    }
    publicRoot = fs.mkdtempSync(path.join(parent, 'run-'));
  } else {
    const testDir = process.argv.find(s => s.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
    publicRoot = testDir ? path.resolve(testDir) : path.join(process.env.LOCALAPPDATA || app.getPath('appData'), solo ? 'DouBearSolo' : 'DouBearClient');
  }
  const profile = path.join(publicRoot, 'desktop');
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

async function refreshPersonalModel() {
  if (!personal || quitting) return;
  try {
    const response = await personal.fetch(personal.url + '/api/admin/settings');
    if (!response.ok) return;
    const settings = await response.json();
    aiReady = settings.modules.some(m => m.calls.some(c => c.id === 'daily-summary' && c.configured));
    town?.refreshBoard();
  } catch { /* 关闭过程中不打断保存。 */ }
}

function showPersonalSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    // 只切换同一设置窗口的页签，不重载尚未保存的表单。
    const url = personal.url + '/admin#model';
    if (settingsWindow.webContents.getURL() !== url)
      void settingsWindow.loadURL(url);
    settingsWindow.show();
    return;
  }
  settingsWindow = personal?.openSettings({ BrowserWindow, session, locale: languages.locale, onSave: refreshPersonalModel });
  settingsWindow?.once('closed', () => void refreshPersonalModel());
}

async function changeHost() {
  if (choosing || !town) return;
  choosing = true;
  try {
    if (!(await town.flush()).ok) return;
    const url = await selectHost({ BrowserWindow, ipcMain, directory: publicRoot, force: true });
    if (url && url !== config.serverUrl) { restartRequested = true; app.quit(); }
  } finally { choosing = false; }
}
let restartRequested = false;

/**
 * 便利贴请求复用工作区的用户会话：cookie 只在主进程里读，页面拿不到，
 * 也不写进本机恢复稿或日志。Main 进程的全局 fetch 不带 Electron cookie 罐，所以自己拼。
 */
async function sessionFetch(url, init = {}) {
  if (solo) return personal.fetch(url, init);
  const cookies = await session.defaultSession.cookies.get({ url });
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const headers = { ...(init.headers || {}) };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return fetch(url, { ...init, headers, redirect: 'manual' });
}
let petWin = null;
let workWin = null;
let tray = null;
let quitting = false;
let updater = null;
let localUpdate = null;
let pendingOpen = null;
let userExit = false;
let keyCount = null;
let desktopTray = null;
let petDrag = null;
let petExpanded = false;
let town = null;
let fxLayer = null;
// 桌宠旁的小纸先亮出下一张贴的颜色，拉出来的就是这一张。
let nextNoteColor = NOTE_COLORS[0];
let notesDesktop = null;
let pen = null;
let townLogin = false;
let townAccountPending = false;
let languages;
ipcMain.on('language:get', event => { event.returnValue = languages.locale; });
function setupLanguages() {
  const checkLanguage = soloCheck && process.argv.includes('--first-day-check')
    ? (process.argv.includes('--english') ? 'en' : 'zh-CN') : null;
  languages = require('./language-menu.cjs').languageMenu({
    dialog, system: app.getSystemLocale(), initial: checkLanguage ?? readJson(petStateFile(), {})?.language,
    save(language) {
      const state = readJson(petStateFile(), {});
      writeTextSync(petStateFile(), JSON.stringify({ ...state, language }, null, 2) + '\n');
    },
    notify(locale) {
      notesDesktop.syncInterfaceLanguage();
      if (tray) refreshTray();
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('language:changed', locale);
      }
    },
  });
}
const petStateFile = () => path.join(app.getPath('userData'), 'pet.json');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { if (town) showWork(true); });
}

function workAreaForSavedRect(rect) {
  const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const centerHit = displays.find((d) => {
    const a = d && d.workArea;
    return a && cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height;
  });
  if (centerHit && centerHit.workArea) return centerHit.workArea;
  const hit = displays.find((d) => {
    const a = d && d.workArea;
    return a && rect.x < a.x + a.width && rect.x + rect.width > a.x && rect.y < a.y + a.height && rect.y + rect.height > a.y;
  });
  if (hit && hit.workArea) return hit.workArea;
  return screen.getDisplayMatching?.(rect)?.workArea || screen.getPrimaryDisplay().workArea;
}

let petDesiredPos = null; // 用户主动拖动 / 甩停后的期望位置；熄屏、休眠、插拔显示器后据此归位，不被系统被动位移覆盖。
let petRestoreTimers = [];

function clampPetToArea(x, y, area) {
  const h = petHeight(petPx);
  return {
    x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - petPx)),
    y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - h)),
  };
}

function clearPetRestoreTimers() {
  for (const timer of petRestoreTimers) clearTimeout(timer);
  petRestoreTimers = [];
}

function restorePetPosition() {
  if (!petWin || petWin.isDestroyed() || petDrag || petFling || !petDesiredPos) return;
  const h = petHeight(petPx);
  const area = workAreaForSavedRect({ x: petDesiredPos.x, y: petDesiredPos.y, width: petPx, height: h });
  const target = clampPetToArea(petDesiredPos.x, petDesiredPos.y, area);
  const [cx, cy] = petWin.getPosition();
  if (cx !== target.x || cy !== target.y) petWin.setPosition(target.x, target.y);
}

function scheduleRestorePetPosition() {
  clearPetRestoreTimers();
  restorePetPosition();
  for (const delay of [400, 1500]) {
    const timer = setTimeout(() => {
      petRestoreTimers = petRestoreTimers.filter((t) => t !== timer);
      if (!quitting) restorePetPosition();
    }, delay);
    timer.unref?.();
    petRestoreTimers.push(timer);
  }
}

function petStartPosition(saved = readJson(petStateFile(), {})) {
  const primary = screen.getPrimaryDisplay().workArea;
  const h = petHeight(petPx);
  let x = Number(saved.x);
  let y = Number(saved.y);
  let area = primary;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    petDesiredPos = { x: Math.round(x), y: Math.round(y) };
    area = workAreaForSavedRect({ x: petDesiredPos.x, y: petDesiredPos.y, width: petPx, height: h });
  } else {
    petDesiredPos = null;
    x = primary.x + primary.width - petPx - 24;
    y = primary.y + primary.height - h - 24;
  }
  return clampPetToArea(x, y, area);
}

/** 熊本身的屏幕矩形（不含脚下计数牌那条）：纸飞回小熊、安装小纸都对着熊。 */
function bearBounds() {
  if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return null;
  const bounds = petWin.getBounds();
  return { ...bounds, height: bounds.height - footPx(bounds.width) };
}

function savePetPosition() {
  if (!petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  const prev = readJson(petStateFile(), {});
  const next = prev && typeof prev === 'object' ? { ...prev } : {};
  next.x = bounds.x;
  next.y = bounds.y;
  delete next.size; // 忽略旧版档位，保存位置时只清掉这个旧字段。
  petDesiredPos = { x: Math.round(bounds.x), y: Math.round(bounds.y) };
  writeJson(petStateFile(), next);
}

function readTownBounds() {
  const saved = readJson(petStateFile(), {});
  return saved && typeof saved.town === 'object' ? saved.town : null;
}

function saveTownBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return;
  const prev = readJson(petStateFile(), {});
  const next = prev && typeof prev === 'object' ? { ...prev } : {};
  next.town = {
    layoutVersion: 3,
    ...(bounds.maximized === true && { maximized: true }),
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };
  writeJson(petStateFile(), next);
}

function createPet() {
  const pos = petStartPosition();
  petWin = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: petPx,
    height: petHeight(petPx),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    title: languages.text('app'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  petWin.setAlwaysOnTop(true, 'floating');
  petWin.loadFile(path.join(__dirname, 'pet.html'));
  petWin.once('ready-to-show', () => {
    petWin.show();
    restorePetPosition();
    petWin.webContents.send('pet:react', 'arrive');
  });
  petWin.on('closed', () => {
    hideUpdatePaper();
    petWin = null;
  });
  // 小纸由熊举在手上，画在桌宠窗口内；窗口大小和位置始终不变。
  petWin.on('blur', () => setPetExpanded(false));
}

function showWork(show) {
  if (townLogin) {
    showLoginWindow(show);
    return;
  }
  const visible = show === undefined ? !town?.isVisible() : show;
  // 没登录时不先摆一个空小镇，直接打开登录页；登录完成后回到小镇。
  if (visible && notesDesktop?.snapshot().needsLogin) { void openTownLogin(); return; }
  town?.show(visible);
}

async function openTownLogin() {
  if (townLogin) { showLoginWindow(true); return; }
  const result = await town.show(false);
  if (result?.ok === false) return;
  townLogin = true;
  showLoginWindow(true);
}

async function openTownAccount() {
  if (solo) return showPersonalSettings();
  if (townAccountPending) return;
  const account = notesDesktop.snapshot();
  if (!account.user || account.needsLogin) {
    await openTownLogin();
    return;
  }
  townAccountPending = true;
  try {
    await pen?.settle();
    if (!(await town.flush()).ok) return;
    town.stop();
    const base = config.serverUrl.replace(/\/+$/, '');
    const response = await sessionFetch(`${base}/api/auth/logout`, { method: 'POST' });
    if (!response.ok) throw new Error('主机未能退出登录');
    notesDesktop.clearIdentity();
    await notesDesktop.localStore.forgetIdentity();
    await session.defaultSession.cookies.remove(base, 'doubear_user');
    // 退出后直接是登录页，不再先显示一个空的小镇。
    await openTownLogin();
  } catch {
    town.show(true);
    town.getBoard()?.webContents.send('town:notice', '退出登录失败，请确认主机连接后再试');
  } finally {
    townAccountPending = false;
  }
}

async function finishTownLogin(win) {
  if (!townLogin || workWin !== win || win.isDestroyed()) return;
  try {
    const response = await sessionFetch(`${config.serverUrl.replace(/\/+$/, '')}/api/auth/status`);
    if (!response.ok || !(await response.json()).user || !townLogin || workWin !== win || win.isDestroyed()) return;
    townLogin = false;
    win.destroy();
    town.show(true);
  } catch { /* 登录页继续显示原有的主机连接错误 */ }
}

function showLoginWindow(show) {
  if (workWin && !workWin.isDestroyed()) {
    const next = show === undefined ? !workWin.isVisible() : show;
    if (next) {
      workWin.show();
      workWin.focus();
      if (updater) void updater.checkNow();
    } else {
      workWin.hide();
    }
    return;
  }
  if (show === false) return;

  workWin = new BrowserWindow(workspaceOptions(
    path.join(__dirname, 'workspace-preload.cjs'),
    screen.getPrimaryDisplay().workAreaSize,
  ));
  workWin.setMenuBarVisibility(false);
  const win = workWin;
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !url || url.startsWith('data:') || win !== workWin || win.isDestroyed()) return;
    const html = workspaceErrorPage(config.serverUrl, languages.locale);
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
  });
  win.once('ready-to-show', () => win.show());
  // 连接失败由主框架的 did-fail-load 显示可重试信纸。
  void win.loadURL(config.serverUrl).catch(() => {});
  workWin.webContents.on('did-finish-load', () => { void finishTownLogin(win); });

  // 关闭登录窗口时回到小镇。退出程序时不再打开小镇。
  workWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      workWin.hide();
      if (townLogin) {
        townLogin = false;
        workWin.destroy();
        town.show(true);
      }
    }
  });
  workWin.on('closed', () => {
    workWin = null;
  });
}

function createTray() {
  // 托盘共用应用图标。Windows 按屏幕缩放挑 16、24、32 像素的环抱白熊简化稿。
  const icon = path.join(__dirname, 'assets', 'icon.ico');
  tray = new Tray(fs.existsSync(icon) ? icon : nativeImage.createEmpty());
  refreshTray();
  tray.on('double-click', () => showWork());
}

function refreshTray() {
  tray.setToolTip(languages.text('trayTitle'));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: languages.text('open'), click: () => showWork(true) },
      { label: languages.text('hide'), click: () => showWork(false) },
      ...(solo ? [{ label: languages.text('settings'), click: showPersonalSettings }] : []),
      ...(solo && localUpdate ? [{
        label: languages.text(config.officialUpdate ? 'officialUpdates' : 'localUpdates'),
        type: 'checkbox', checked: localUpdate.enabled(),
        click: item => {
          try { localUpdate.setEnabled(item.checked); }
          catch { item.checked = localUpdate.enabled(); languages.error('updateSettingError'); }
        },
      }] : []),
      ...(client ? [{ label: languages.text('host'), click: () => void changeHost() }] : []),
      { type: 'separator' },
      ...languages.entries(),
      { type: 'separator' },
      { label: languages.text('box'), click: () => {
        void desktopTray?.spawnAtDefault().catch((error) => console.error('桌面收纳盒没接上', error.message));
      } },
      { label: languages.text('restore'), click: () => { if (desktopTray) void desktopTray.restoreNativeDesktop(); } },
      { type: 'separator' },
      { label: languages.text('quit'), click: quitFromMenu },
    ]),
  );
}

function fromPet(event) {
  return petWin && !petWin.isDestroyed() && event.sender === petWin.webContents && event.senderFrame === petWin.webContents.mainFrame;
}
function setPetExpanded(value) {
  if (!petWin || petWin.isDestroyed() || petExpanded === value) return;
  petExpanded = value;
  if (value) {
    nextNoteColor = NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)];
    petWin.webContents.send('pet:cue-color', nextNoteColor);
  }
}

// 只有用户明确选择退出时，才允许顺带更新并保持关闭。换主机和启动失败不能触发。
function quitFromMenu() {
  if (quitting) return;
  userExit = true;
  quitApp();
}

function quitApp() {
  app.quit();
}

ipcMain.on('pet:toggle', event => { if (fromPet(event)) showWork(); });
ipcMain.handle('pet:feel', event => (fromPet(event) ? readFeel() : null));
// 桌宠拉贴：假纸先跟手，记录与桌面贴在后台建好。
ipcMain.on('pet:note-start', (event, from) => {
  if (fromPet(event)) town?.beginPetDrag({ from, color: nextNoteColor });
});
ipcMain.on('pet:note-end', event => {
  if (!fromPet(event)) return;
  town?.finishDrag();
  setPetExpanded(false);
  petWin?.webContents.send('pet:clear-selection');
});
ipcMain.on('pet:selection', (event, value) => { if (fromPet(event)) setPetExpanded(value === true); });
registerWorkspaceControls(ipcMain, () => workWin);

/* ---- 更新的包裹：下载时一道铅笔进度线，下好了点开才装 ---- */
function parcelUpdater() {
  return config.officialUpdate ? localUpdate : updater;
}
function installParcel() {
  if (quitting) return false;
  return parcelUpdater()?.install() ?? false;
}
function sendUpdateStatus(status) {
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:update', status);
  const board = town?.getBoard();
  if (board && !board.isDestroyed()) board.webContents.send('town:update', status);
}
function fromBoard(event) {
  const board = town?.getBoard();
  return !!board && !board.isDestroyed() && event.sender === board.webContents
    && event.senderFrame === board.webContents.mainFrame;
}
ipcMain.handle('pet:keys-status', event => (fromPet(event) ? keyCount?.status() ?? null : null));
ipcMain.handle('town:keys-status', event => (fromBoard(event) ? keyCount?.status() ?? null : null));
ipcMain.handle('pet:update-status', event => (fromPet(event) ? parcelUpdater()?.status() ?? null : null));
ipcMain.handle('town:update-status', event => (fromBoard(event) ? parcelUpdater()?.status() ?? null : null));
ipcMain.handle('pet:update-install', event => (fromPet(event) ? installParcel() : false));
ipcMain.handle('town:update-install', event => (fromBoard(event) ? installParcel() : false));
ipcMain.on('pet:quit', event => { if (fromPet(event)) quitFromMenu(); });

// 复用穿透鼠标的动画层。主进程决定位置，只有当前有熊主框架可以传入限长的纯文本。
let checkPaperTimer;
function hideUpdatePaper() {
  clearTimeout(checkPaperTimer);
  checkPaperTimer = null;
  fxLayer?.parcelTip(null);
}
ipcMain.on('pet:parcel-tip', (event, data) => {
  if (!fromPet(event)) return;
  if (data === null) {
    if (!checkPaperTimer) hideUpdatePaper();
    return;
  }
  const short = s => typeof s === 'string' && s.length <= 96 && !/[\x00-\x1f]/.test(s);
  if (!short(data?.title) || !Array.isArray(data.lines) || data.lines.length > 5
      || !data.lines.every(short)) return;
  // 更新会先进入退出流程再保存和备份。仍允许原包裹更新提示，清理动画层后不再唤起。
  if (quitSettled || (quitting && parcelUpdater()?.status().phase !== 'installing')) return;
  const bounds = bearBounds();
  if (!bounds) return;
  clearTimeout(checkPaperTimer);
  checkPaperTimer = null;
  const { title, lines, progress } = data;
  fxLayer.parcelTip({ title, lines, ...(Number.isFinite(progress) ? { progress } : {}) }, bounds);
});

function updatePaper(info, status, checking) {
  const text = languages.text;
  const lines = [text('updateVersion', { version: app.getVersion() })];
  if (info.at != null) lines.push(text('updateLast', { time: new Date(info.at).toLocaleString(languages.locale,
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }));
  if (info.enabled === false) lines.push(text('updateOff'));
  const { phase, version, progress } = status;
  const reason = info.reason || status.detail?.reason;
  const errors = { verify: 'updateVerify', network: 'updateNetwork', disk: 'updateDisk',
    failed: 'updateFailed', changed: 'updateChanged' };
  let title;
  if (info.unavailable) title = text('updateUnavailable');
  else if (!info.started) title = text('updateStarting');
  else if (phase === 'downloading') title = text('updateGetting', { version });
  else if (phase === 'installing') title = text('updateApplying', { version });
  else if (checking) title = text('updateLooking');
  else if (errors[reason]) title = text(errors[reason]);
  else if (reason === 'install') title = text('updateFailed');
  else if (phase === 'ready') title = text('updateReady', { version });
  else if (info.version) title = text('updateFound', { version: info.version });
  else title = text('updateCurrent');
  return { title, lines, ...(phase === 'downloading' ? { progress } : {}) };
}
function checkFromMenu() {
  const channel = localUpdate || updater;
  if (quitting || !bearBounds()) return;
  clearTimeout(checkPaperTimer);
  const inspection = () => channel?.inspection() ?? { unavailable: true };
  // 读进度时不重复发起下载。只等检查结果，不等整包下载完。
  if (channel && !inspection().busy) void channel.manualCheck();
  const until = Date.now() + 25000;
  let finished = 0;
  function display() {
    const bounds = bearBounds();
    if (!bounds || quitting) return hideUpdatePaper();
    const info = inspection(), status = channel?.status() ?? {};
    const checking = info.busy && !['downloading', 'installing'].includes(status.phase);
    fxLayer.parcelTip(updatePaper(info, status, checking), bounds);
    if (!finished && (!checking || Date.now() >= until)) finished = Date.now() + 5000;
    const remaining = finished - Date.now();
    checkPaperTimer = !finished || (status.phase === 'downloading' && remaining > 300)
      ? setTimeout(display, 300) : setTimeout(hideUpdatePaper, Math.max(0, remaining));
  }
  display();
}

// 桌面右键菜单可打开面板、检查更新、切换语言或退出。
ipcMain.on('pet:menu', event => {
  if (!fromPet(event)) return;
  const menu = Menu.buildFromTemplate([
    { label: languages.text('open'), click: () => showWork(true) },
    { label: languages.text('checkUpdate'), click: checkFromMenu },
    { type: 'separator' },
    ...languages.entries(),
    // 检核版才有：预览表情和出场。
    ...(!app.isPackaged && process.env.DOUBEAR_CHECK
      ? [
        { type: 'separator' },
        { label: languages.text('checkFace'), click: () => { if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:react', 'face'); } },
        { label: languages.text('checkArrival'), click: () => { if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:react', 'arrive'); } },
      ]
      : []),
    { label: languages.text('quit'), click: quitFromMenu },
  ]);
  menu.popup({ window: petWin });
});

// 桌宠拖动：主进程按屏幕光标移动窗口；松手后把位置存进 userData。
ipcMain.on('pet:drag-start', event => {
  if (!fromPet(event)) return;
  hideUpdatePaper();
  clearPetRestoreTimers();
  stopPetFling(false);
  const cursor = screen.getCursorScreenPoint();
  const [x, y] = petWin.getPosition();
  if (petDrag) clearInterval(petDrag.timer);
  petDrag = {
    cursor,
    origin: { x, y },
    timer: setInterval(() => {
      if (!petWin || petWin.isDestroyed() || !petDrag) return;
      const now = screen.getCursorScreenPoint();
      petWin.setPosition(
        Math.round(petDrag.origin.x + now.x - petDrag.cursor.x),
        Math.round(petDrag.origin.y + now.y - petDrag.cursor.y),
      );
    }, 16),
  };
});

ipcMain.on('pet:drag-end', (event, fling) => {
  if (!fromPet(event)) return;
  if (petDrag) {
    clearInterval(petDrag.timer);
    petDrag = null;
  }
  if (fling && Number.isFinite(fling.vx) && Number.isFinite(fling.vy)) startPetFling(fling);
  else savePetPosition();
});

/* 甩出去（彩蛋）：松手时熊还在快速移动，就顺着这个速度滑出去，速度按指数慢慢减（不定死时长，甩得快滑得远）；
   撞到屏幕边（当前显示器的工作区）就反弹一点。撞边、停下都告诉桌宠（pet:react 'fling'），熊那边做撞扁、晕、甩汗。
   速度单位是像素 / 毫秒，由桌宠按松手前的拖动算出来；摩擦、反弹在 feel.json 的 bear.flingFriction / flingBounce。 */
let petFling = null; // { timer, x, y, vx, vy, last }
function stopPetFling(report = true) {
  if (!petFling) return;
  clearInterval(petFling.timer);
  petFling = null;
  savePetPosition();
  if (report && petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:react', 'fling', { kind: 'stop' });
}
function startPetFling({ vx, vy }) {
  stopPetFling(false);
  if (!petWin || petWin.isDestroyed()) return;
  const cap = v => Math.max(-6, Math.min(6, v));
  const { flingFriction = 6.5, flingBounce = 0.35 } = readFeel().bear;
  const [x, y] = petWin.getPosition();
  const f = { x, y, vx: cap(vx), vy: cap(vy), last: Date.now(), timer: 0 };
  petFling = f;
  f.timer = setInterval(() => {
    if (!petWin || petWin.isDestroyed() || petFling !== f) { clearInterval(f.timer); return; }
    const now = Date.now(), dt = Math.min(40, now - f.last);
    f.last = now;
    const fall = Math.exp(-flingFriction * dt / 1000);
    f.vx *= fall; f.vy *= fall;
    f.x += f.vx * dt; f.y += f.vy * dt;
    const [w, h] = petWin.getSize();
    const area = screen.getDisplayMatching({ x: Math.round(f.x), y: Math.round(f.y), width: w, height: h }).workArea;
    const hits = [];
    if (f.x < area.x) { f.x = area.x; hits.push(['left', -f.vx]); f.vx = -f.vx * flingBounce; }
    else if (f.x + w > area.x + area.width) { f.x = area.x + area.width - w; hits.push(['right', f.vx]); f.vx = -f.vx * flingBounce; }
    if (f.y < area.y) { f.y = area.y; hits.push(['top', -f.vy]); f.vy = -f.vy * flingBounce; }
    else if (f.y + h > area.y + area.height) { f.y = area.y + area.height - h; hits.push(['bottom', f.vy]); f.vy = -f.vy * flingBounce; }
    petWin.setPosition(Math.round(f.x), Math.round(f.y));
    for (const [side, speed] of hits) petWin.webContents.send('pet:react', 'fling', { kind: 'hit', side, speed: Math.max(0, speed) });
    if (Math.hypot(f.vx, f.vy) < 0.03) stopPetFling();
  }, 16);
}

let quitSettled = false;

/** 拼出所有显示器工作区的大外框，副屏上的桌面图标和收纳盒都能落进去。 */
function desktopWorkArea() {
  const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
  if (!displays.length) return screen.getPrimaryDisplay().workArea;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const display of displays) {
    const area = display && display.workArea;
    if (!area) continue;
    left = Math.min(left, area.x);
    top = Math.min(top, area.y);
    right = Math.max(right, area.x + area.width);
    bottom = Math.max(bottom, area.y + area.height);
  }
  if (!Number.isFinite(left)) return screen.getPrimaryDisplay().workArea;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 退出前把所有待存状态收干净；本机写没完成就等它完成，等过了才真正退出。 */
async function shutdownAll() {
  if (userExit && config.officialUpdate && !restartRequested && !localUpdate?.requested()) {
    await localUpdate?.installOnQuit();
  }
  if (localUpdate?.requested()) {
    // 正常退出顺带换版时，不能安全交接就放弃更新，退回普通保存退出。
    // 点击包裹或闲置更新失败则留在原窗口，继续编辑和同步。
    let saved;
    try {
      saved = await localUpdate.beforeShutdown() && (await notesDesktop.shutdown({ requireSynced: true })).ok;
    } catch (error) {
      if (!localUpdate.stayClosed()) throw error;
    }
    if (!saved) {
      if (!localUpdate.stayClosed()) return false;
      localUpdate.reset();
    }
  }
  if (!localUpdate?.requested()) {
    if (town && !(await town.flush()).ok) return false;
    if (notesDesktop && !(await notesDesktop.shutdown()).ok) return false;
  }
  if (pendingOpen && (userExit || restartRequested)) await pendingOpen.cancel();

  // 核心数据已落盘后，逐项隔离清理失败，避免把进程留在已停止同步的僵尸态。
  const logCleanup = (label, error) => console.error(`${label}清理失败`, error?.message || error);
  try { await pen?.close(); } catch (error) { logCleanup('CLI 管道', error); }
  // 先把原生桌面图标放回来，再停小助手并继续退出收尾。
  try { await desktopTray?.stop(); } catch (error) { logCleanup('桌面收纳盒', error); }
  // 键盘和鼠标的次数：关掉小助手、存盘、再交一次主机（最多等 3 秒）。
  try { await keyCount?.stop(); } catch (error) { logCleanup('键鼠计数', error); }
  // 下好了但没点开的新版：都保存完了，退出时顺手装上，下次打开就是新版。
  try { await updater?.installOnQuit(); } catch (error) { logCleanup('更新安装', error); }
  try { if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.destroy(); } catch (error) { logCleanup('设置窗口', error); }
  try {
    const stopped = await personal?.stop();
    localUpdate?.afterStop(client || stopped);
  } catch (error) {
    logCleanup('单机服务', error);
    if (localUpdate?.requested() && !localUpdate.stayClosed()) restartRequested = true;
  }
  try { if (restartRequested) app.relaunch(); } catch (error) { logCleanup('重启请求', error); }
  clearPetRestoreTimers();
  try { await town?.shutdown(); } catch (error) { logCleanup('小镇窗口', error); }
  try { fxLayer?.destroy(); } catch (error) { logCleanup('动画层', error); }
  // 只在用户正在拖动或甩动时落盘当前位置，避免熄屏 / 拔屏 / 自动更新重启把系统被动位移写回 pet.json。
  if (petDrag) {
    clearInterval(petDrag.timer);
    petDrag = null;
    try { savePetPosition(); } catch (error) { logCleanup('桌宠位置', error); }
  } else if (petFling) {
    try { stopPetFling(false); } catch (error) { logCleanup('桌宠位置', error); }
  }
  quitSettled = true;
  return true;
}

async function prepareQuit({ fromPen = false } = {}) {
  if (quitting) return false;
  quitting = true;
  try {
    // quit 已在管道队列中排到首位，等待整条队列会等到自己。
    if (!fromPen) await pen?.settle();
    return await shutdownAll();
  } catch (error) {
    console.error('退出前保存失败', error.message);
    return false;
  } finally {
    if (!quitSettled) {
      quitting = userExit = false;
      if (localUpdate?.requested()) localUpdate.reset();
      else if (soloCheck || (town && !town.isVisible())) town?.show(true);
    }
  }
}

async function requestQuitFromPen(afterReply) {
  if (!await prepareQuit({ fromPen: true })) return false;
  // 先让当前请求发完回执。保存完成后即使调用方断开也要继续正常退出。
  afterReply(quitApp);
  return true;
}

app.on('before-quit', (event) => {
  if (quitSettled) return;
  event.preventDefault();
  void prepareQuit().then(saved => { if (saved) quitApp(); });
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  setupLanguages();
  const archiveEnabled = solo && app.isPackaged && !soloCheck &&
    !process.argv.some(arg => /^--(?:user-data-dir|town-test|solo-check|first-day-check)(?:=|$)/i.test(arg));
  // 文件夹授权只属于日用的个人单机版。检核副本即使带有已启用的设置也不访问同步目录。
  const folderSyncEnabled = archiveEnabled && !config.officialUpdate && process.platform === 'win32' &&
    !process.env.DOUBEAR_VERIFY_LOCAL_SOLO && !process.env.DOUBEAR_TEST_USER_DATA && !process.env.DOUBEAR_CHECK;
  // 退出时装好的新版只在用户主动打开后核验。离线或未登录先照常使用，不误判为启动失败。
  if ((solo || client) && config.officialUpdate && !confirmingBuild) {
    const base = process.env.LOCALAPPDATA, exe = process.execPath;
    if (require('./official-update.cjs').eligible({ packaged: app.isPackaged, platform: process.platform,
      arch: process.arch, argv: process.argv, config, exe, base, root: publicRoot })) {
      try {
        pendingOpen = await require('./local-solo-install.cjs').watchPendingOpen({
          base, exe, kind: config.edition, identity: config.officialUpdate, from: app.getVersion(),
        }, require('./local-solo-update.cjs').prepareHelper);
      } catch { console.error('未能确认上次退出时安装的版本'); }
    }
  }
  try {
    if (solo) {
      personal = await startSolo({
        // 检核副本没有读取真实生图的能力。
        nativeImage: archiveEnabled ? nativeImage : null,
        folderSync: folderSyncEnabled,
        runtime: soloCheck ? process.env.DOUBEAR_CHECK_NODE : path.join(process.resourcesPath, 'node.exe'),
        base: soloCheck ? path.resolve(__dirname, '..') : process.resourcesPath,
        root: path.join(publicRoot, 'journal'),
        onLost: () => {
          if ((config.localBuild || config.officialUpdate) && (confirmingBuild || pendingOpen)) { app.quit(); return; }
          if (!quitting) languages.error('soloStopped');
        },
      });
      config.serverUrl = personal.url;
      await refreshPersonalModel();
    } else if (client) {
      config.serverUrl = await selectHost({ BrowserWindow, ipcMain, directory: publicRoot });
      if (!config.serverUrl) { await pendingOpen?.cancel(); app.quit(); return; }
    }
  } catch {
    // 外部助手还在等这次启动的结果。不要让阻塞式错误框挡住旧版恢复。
    if ((config.localBuild || config.officialUpdate) && (confirmingBuild || pendingOpen)) { app.quit(); return; }
    languages.error('startError');
    app.quit();
    return;
  }
  // 只连主机，绕过系统代理，局域网地址才打得开
  try {
    await session.defaultSession.setProxy({ mode: 'direct' });
  } catch {
    /* 设不了就按系统设置走 */
  }
  // 正式存储不开窗口，由小镇窗口呈现。
  notesDesktop = createNotesDesktop({
    nativeImage,
    root: app.getPath('userData'),
    serverUrl: config.serverUrl,
    storeKey: solo ? 'doubear-solo' : config.serverUrl,
    interfaceLanguage: () => languages.locale,
    // 复用用户在工作区登录的 HttpOnly 会话：每次请求从 Electron cookie 罐读，
    // 页面拿不到凭据，凭据也不写进本机恢复稿或日志。
    fetchImpl: sessionFetch,
  });
  const backend = createStickyNotesAdapter({ notes: notesDesktop });
  fxLayer = createFxLayer({ BrowserWindow, ipcMain, screen });
  fxLayer.warm();
  town = createTown({
    photoText: languages.t,
    fx: fxLayer,
    pet: {
      bounds: bearBounds,
      react: (kind, value) => { if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:react', kind, value); },
    },
    BrowserWindow, ipcMain, screen,
    onExit: openTownAccount,
    solo,
    hasModel: () => aiReady,
    backend,
    letterReads: createLetterReads(path.join(app.getPath('userData'), 'letters-read.json')),
    clipboard,
    dialog,
    downloads: app.getPath('downloads'),
    photoCopies: {
      initial: readJson(petStateFile(), {})?.photoSequence,
      save(photoSequence) {
        // 与窗口位置、语言共用本机配置。只记日期和序号，不记录原图名或保存路径。
        const state = readJson(petStateFile(), {});
        writeTextSync(petStateFile(), JSON.stringify({ ...state, photoSequence }, null, 2) + '\n');
      },
    },
    readBounds: readTownBounds,
    saveBounds: saveTownBounds,
  });
  if (soloCheck) {
    // 只检核小镇和设置，跳过桌宠、托盘、收纳盒、键鼠计数和命令行。
    ipcMain.handle('town:spawn-tray-box', () => ({ ok: false, reason: 'disabled' }));
    // 抽屉原本由收纳盒接收拖动，检核时只保留打开知识库和照片墙。
    ipcMain.handle('town:drawer-pull', (event, data) => {
      if (!fromBoard(event) || !town.canOpenKb() || !['kb', 'photos'].includes(data?.kind)) return { ok: false };
      if (data.phase === 'end') {
        const open = data.kind === 'kb' ? town.openKb : town.openPhotos;
        open(screen.getCursorScreenPoint());
      }
      return { ok: true };
    });
    await notesDesktop.start();
    if (quitting) return;
    town.show(true);
    const board = town.getBoard();
    if (!firstDayCheck) board.once('ready-to-show', showPersonalSettings);
    board.on('hide', () => { if (!quitting) quitApp(); });
    return;
  }
  desktopTray = createDesktopTray({
    app,
    interfaceLanguage: () => languages.locale,
    cacheDir: path.join(app.getPath('userData'), 'desktop-tray', 'icon-cache'),
    trayStore: createTrayStore({ userDataDir: app.getPath('userData') }),
    trayHelper: createTrayHelper({
      exe: path.join(__dirname, 'tray-helper', 'tray-helper.exe'),
      inputLog: path.join(app.getPath('userData'), 'desktop-tray', 'input.log'),
      cacheDir: path.join(app.getPath('userData'), 'desktop-tray', 'icon-cache'),
    }),
    BrowserWindow,
    ipcMain,
    screen,
    fxLayer,
    getTownWin: () => (town && town.getBoard()) || null,
    canOpenKb: () => town?.canOpenKb?.() === true,
    onOpenKb: (point) => town?.openKb?.(point),
    onOpenPhotos: (point) => town?.openPhotos?.(point),
    assetsDir: app.isPackaged
      ? path.join(process.resourcesPath, 'assets', 'art', 'desktop-tray')
      : path.join(__dirname, '..', 'assets', 'art', 'desktop-tray'),
    workArea: () => screen.getPrimaryDisplay().workArea,
    desktopArea: desktopWorkArea,
  });
  void desktopTray.start().catch((error) => console.error('桌面收纳盒没接上', error.message));
  if ((solo && config.localBuild) || ((solo || client) && config.officialUpdate)) {
    const official = config.officialUpdate;
    const channel = official ? require('./official-update.cjs') : require('./local-solo-update.cjs');
    const base = process.env.LOCALAPPDATA, exe = process.execPath;
    if (channel.eligible({ packaged: app.isPackaged, platform: process.platform, arch: process.arch,
      argv: process.argv, config, exe, base, root: publicRoot })) {
      try {
        const create = official ? channel.createOfficialUpdate : channel.createLocalUpdate;
        localUpdate = create({
          base, exe, identity: official || config.localBuild, from: app.getVersion(),
          kind: config.edition, host: client ? config.serverUrl : undefined,
          idleSeconds: () => powerMonitor.getSystemIdleTime(),
          inFront: () => town.isFront(),
          online: () => net.isOnline(),
          onStatus: status => sendUpdateStatus(status),
          petBounds: () => bearBounds(),
          reduceMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
          waitReason: () => notesDesktop.readyForUpgrade() ? 'editing' : 'sync',
          available: stayClosed => (!quitting || localUpdate.requested() || (stayClosed && userExit))
            && (!settingsWindow || settingsWindow.isDestroyed())
            && !restartRequested && !townAccountPending && !choosing && !townLogin && !workWin?.isVisible()
            && notesDesktop.hasVerifiedUser() && notesDesktop.readyForUpgrade() && town.readyForUpgrade(),
          // 客户端只换程序，手账已由主机备份。各账号的本机稿仍留在原目录。
          flush: () => town.flushForUpgrade(), backup: version => client || personal.backupForUpgrade(version),
          quit: quitApp,
        });
      } catch { console.error('更新目录不可用'); }
    }
  }
  if (!localUpdate && confirmingBuild) { quitApp(); return; }
  createPet();
  createTray();
  if (localUpdate) {
    // 单机内置服务或原自部署主机、账号和真实面板均就绪，才向助手报告升级成功。
    const deadline = Date.now() + 45000;
    const timer = setInterval(() => {
      if (quitting) return;
      if (town.boardLoaded() && notesDesktop.hasVerifiedUser()) {
        clearInterval(timer);
        try {
          localUpdate.start(process.argv);
          confirmingBuild = false;
          if (pendingOpen) {
            const watch = pendingOpen;
            pendingOpen = null;
            if (watch.healthy()) localUpdate.showUpdated();
          }
        }
        catch {
          console.error('更新确认失败');
          if (confirmingBuild) quitApp();
        }
      } else if (confirmingBuild && Date.now() >= deadline) {
        clearInterval(timer);
        quitApp();
      }
    }, 500);
    timer.unref();
  }
  void notesDesktop.start().then(async online => {
    if (quitting) return;
    if (confirmingBuild && !online) { quitApp(); return; }
    if (solo || client) showWork(true);
    try {
      pen = await openPen(app.getPath('userData'), {
        interfaceLanguage: () => languages.locale,
        requestQuit: requestQuitFromPen,
        // 各命令只能使用自己的固定接口。只有开启文件夹同步时才传入用户确认的本机目录。
        folderSync: folderSyncEnabled ? init => personal.fetch(personal.url + '/api/admin/folder-sync',
          { ...init, headers: { ...init.headers, 'x-notepair-cli': '1' } }) : undefined,
        photoArchive: archiveEnabled ? init => personal.fetch(personal.url + '/api/admin/photo-archive', init) : undefined,
        workJournal: archiveEnabled ? init => personal.fetch(personal.url + '/api/admin/work-journal', init) : undefined,
        reviewStatus: archiveEnabled && !config.officialUpdate ? () => personal.fetch(personal.url + '/api/admin/background',
          { method: 'GET', signal: AbortSignal.timeout(10000) }) : undefined,
        notes: notesDesktop, town, desktopTray, nativeImage, available: () => !quitting && !townAccountPending && !townLogin,
      });
      if (quitting) pen.close();
    } catch (error) {
      console.error('命令行暂时不可用', error.message);
    }
  });
  const onPowerWake = () => {
    if (quitting) return;
    if (!townAccountPending) void notesDesktop.start();
    desktopTray?.recoverAfterWake?.();
    if (config.officialUpdate) void localUpdate?.checkNow();
    scheduleRestorePetPosition();
  };
  const onDisplayChange = () => {
    if (quitting) return;
    scheduleRestorePetPosition();
  };
  powerMonitor.on('resume', onPowerWake);
  powerMonitor.on('unlock-screen', onPowerWake);
  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on?.(name, onDisplayChange);
  }

  // 键盘和鼠标计数：只数次数；小熊下面一个数字，每按一下轻轻一颤，停够 8 秒再打字点一下头。
  if (!process.argv.includes('--town-test')) {
    keyCount = createKeyCount({
      exe: path.join(__dirname, 'keycount', 'keycount.exe'),
      file: path.join(app.getPath('userData'), 'keycount.json'),
      serverUrl: config.serverUrl,
      fetchImpl: sessionFetch,
      onPress: (press) => { if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:keys', press); },
    });
    keyCount.start();
  }

  if (!solo && !client && !process.argv.includes('--town-test')) updater = createUpdater({
    serverUrl: config.serverUrl,
    pinnedCert: config.publisherCert || '',
    getWorkWindow: () => workWin,
    // 更新器只问 workWin；正式便利贴窗口也要纳入保存协调。
    prepareForUpdate: async () => (await town.flush()).ok,
    quitForUpdate: quitApp,
    // 包裹与进度：小熊身边、小镇顶栏各一份。
    onStatus: sendUpdateStatus,
    petBounds: bearBounds,
    // 自动装：多久没碰键盘鼠标；小镇、知识库在最前面时多等等（可能正在看）。
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    inFront: () => town.isFront(),
  });
  updater?.start();
});

// 不因为关掉窗口就退出：桌宠和托盘还要在。
app.on('window-all-closed', () => {});
