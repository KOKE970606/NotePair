// 豆豆小镇桌面程序：启动先是桌宠；双击桌宠显示 / 隐藏工作区窗口。
// 关掉工作区只是隐藏；退出程序才一起关掉桌宠和窗口，主机上的服务不受影响。
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, powerMonitor, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater } = require('./updater.cjs');
const { normalizeSize, nextSize, sizePx, anchoredPosition } = require('./pet-size.cjs');
const { workspaceOptions, registerWorkspaceControls, workspaceErrorPage } = require('./workspace-window.cjs');
const { createStickyPrototype } = require('./sticky-prototype.cjs');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
const { createNotesDesktop } = require('./notes-m2.cjs');
const {
  calendarWindowSize,
  calendarBounds,
  calendarWindowOptions,
  registerCalendarControls,
} = require('./calendar-window.cjs');

const CONFIG_FILE = path.join(__dirname, 'app-config.json');
// 本地验证使用独立目录与实例锁，避免碰正在使用的安装版。
if (!app.isPackaged && process.env.DOUBEAR_TEST_USER_DATA) {
  fs.mkdirSync(process.env.DOUBEAR_TEST_USER_DATA, { recursive: true });
  app.setPath('userData', process.env.DOUBEAR_TEST_USER_DATA);
}
const PET_BASE = 180;
let petScale = 75;
let petPx = sizePx(75);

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
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 位置存不下不影响使用 */
  }
}

const config = readConfig();

/**
 * 便利贴请求复用工作区的用户会话：cookie 只在主进程里读，页面拿不到，
 * 也不写进本机恢复稿或日志。Main 进程的全局 fetch 不带 Electron cookie 罐，所以自己拼。
 */
async function sessionFetch(url, init = {}) {
  const cookies = await session.defaultSession.cookies.get({ url });
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const headers = { ...(init.headers || {}) };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return fetch(url, { ...init, headers, redirect: 'manual' });
}
let petWin = null;
let petCueWin = null;
let workWin = null;
let calendarWin = null;
let calendarOpenedAt = 0;
let calendarFocusCloseTimer = null;
let calendarRefocusTimer = null;
let tray = null;
let quitting = false;
let updater = null;
let petDrag = null;
let petExpanded = false;
let petCueSide = 'left';
let stickyPrototype = null;
let notesDesktop = null;
let townLogin = false;
let townAccountPending = false;
const unifiedTown = app.isPackaged || process.argv.includes('--town') ||
  !['--sticky-m1-test', '--sticky-m1', '--notes-m2'].some(flag => process.argv.includes(flag));
const prototypeModeFile = path.join(app.getPath('userData'), 'sticky-m1-mode.json');
const notesModeFile = path.join(app.getPath('userData'), 'notes-m2-mode.json');
/**
 * 三种工作模式，数据和入口各自独立：
 * - diary：原日记工作区（主机网页）
 * - notes：M2 正式文字便利贴（写主机库）
 * - m1：M1 交互样例（只写本机 sticky-m1.json）
 */
function readMode() {
  if (unifiedTown) return 'notes';
  if (process.argv.includes('--sticky-m1')) return 'm1';
  if (process.argv.includes('--notes-m2')) return 'notes';
  if (readJson(notesModeFile, {}).enabled === true) return 'notes';
  if (readJson(prototypeModeFile, {}).enabled === true) return 'm1';
  return 'diary';
}
let mode = readMode();

const petStateFile = () => path.join(app.getPath('userData'), 'pet.json');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWork(true));
}

function petStartPosition(saved = readJson(petStateFile(), {})) {
  const area = screen.getPrimaryDisplay().workArea;
  let x = Number(saved.x);
  let y = Number(saved.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    x = area.x + area.width - petPx - 24;
    y = area.y + area.height - petPx - 24;
  }
  x = Math.min(Math.max(x, area.x), area.x + area.width - petPx);
  y = Math.min(Math.max(y, area.y), area.y + area.height - petPx);
  return { x: Math.round(x), y: Math.round(y) };
}

function savePetPosition() {
  if (!petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  const x = bounds.x + (petExpanded && petCueSide === 'left' ? bounds.width - petPx : 0);
  const y = bounds.y + bounds.height - petPx;
  writeJson(petStateFile(), { x, y, size: petScale });
}

function createPet() {
  const saved = readJson(petStateFile(), {});
  petScale = normalizeSize(saved.size);
  petPx = sizePx(petScale);
  const pos = petStartPosition(saved);
  petWin = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: petPx,
    height: petPx,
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
    title: '豆豆小镇',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  petWin.setAlwaysOnTop(true, 'floating');
  petWin.loadFile(path.join(__dirname, 'pet.html'), unifiedTown ? { query: { town: '1' } } : undefined);
  petWin.once('ready-to-show', () => petWin.show());
  petWin.on('closed', () => {
    petWin = null;
    if (petCueWin && !petCueWin.isDestroyed()) petCueWin.destroy();
  });
  if (unifiedTown) {
    petCueWin = new BrowserWindow({
      width: 94, height: 66, frame: false, transparent: true, resizable: false,
      focusable: false, skipTaskbar: true, hasShadow: false, show: false,
      title: '便利贴', webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false,
      },
    });
    petCueWin.setAlwaysOnTop(true, 'floating');
    petCueWin.loadFile(path.join(__dirname, 'pet.html'), { query: { town: '1', cue: '1' } });
    petCueWin.on('closed', () => { petCueWin = null; });
    petWin.on('blur', () => setPetExpanded(false));
  }
}

function calendarUrl() {
  const url = new URL('/calendar-window', config.serverUrl);
  if (unifiedTown && notesDesktop) {
    const { today, viewDate } = notesDesktop.snapshot();
    url.search = new URLSearchParams({ town: '1', today, date: viewDate, year: viewDate.slice(0, 4), month: viewDate.slice(5, 7) }).toString();
  }
  return url.href;
}

function calendarHost() {
  return unifiedTown ? stickyPrototype?.getBoard() : workWin;
}

function syncCalendarBounds() {
  if (!calendarWin || calendarWin.isDestroyed()) return;
  const host = calendarHost();
  if (!host || host.isDestroyed() || !host.isVisible() || host.isMinimized()) return;
  const area = screen.getDisplayMatching(host.getBounds()).workArea;
  const size = calendarWindowSize(area);
  calendarWin.setBounds(calendarBounds(area, host.getBounds(), size));
}

function cancelCalendarFocusClose() {
  if (calendarFocusCloseTimer) {
    clearTimeout(calendarFocusCloseTimer);
    calendarFocusCloseTimer = null;
  }
}

function cancelCalendarRefocus() {
  if (calendarRefocusTimer) {
    clearTimeout(calendarRefocusTimer);
    calendarRefocusTimer = null;
  }
}

function closeCalendar({ focusPaper = false } = {}) {
  cancelCalendarFocusClose();
  cancelCalendarRefocus();
  const win = calendarWin;
  calendarWin = null;
  calendarOpenedAt = 0;
  if (win && !win.isDestroyed()) win.destroy();
  const host = calendarHost();
  if (focusPaper && host && !host.isDestroyed() && host.isVisible() && !host.isMinimized()) {
    host.focus();
  }
}

/**
 * 点一下信纸（不拖动）算“点本子外”，收起日历；
 * 按着信纸拖动时 move/will-move 会取消这个延迟，日历继续跟随。
 */
function scheduleCalendarFocusClose() {
  cancelCalendarFocusClose();
  calendarFocusCloseTimer = setTimeout(() => {
    calendarFocusCloseTimer = null;
    if (!calendarWin || calendarWin.isDestroyed()) return;
    const host = calendarHost();
    if (host && !host.isDestroyed() && host.isFocused() && !calendarWin.isFocused()) {
      closeCalendar({ focusPaper: false });
    }
  }, 350);
}

function openCalendar() {
  const host = calendarHost();
  if (!host || host.isDestroyed() || !host.isVisible() || host.isMinimized()) return;
  cancelCalendarRefocus();
  if (calendarWin && !calendarWin.isDestroyed()) {
    syncCalendarBounds();
    calendarWin.show();
    calendarWin.focus();
    return;
  }

  const area = screen.getDisplayMatching(host.getBounds()).workArea;
  const size = calendarWindowSize(area);
  const bounds = calendarBounds(area, host.getBounds(), size);
  calendarWin = new BrowserWindow({
    ...calendarWindowOptions(path.join(__dirname, 'calendar-preload.cjs')),
    ...bounds,
  });
  calendarWin.setMenuBarVisibility(false);
  calendarWin.setAlwaysOnTop(true, 'floating');
  calendarWin.loadURL(calendarUrl());

  calendarWin.once('ready-to-show', () => {
    if (!calendarWin || calendarWin.isDestroyed()) return;
    cancelCalendarFocusClose();
    cancelCalendarRefocus();
    syncCalendarBounds();
    calendarOpenedAt = Date.now();
    calendarWin.show();
    calendarWin.focus();
    setTimeout(() => {
      if (calendarWin && !calendarWin.isDestroyed() && !calendarWin.isFocused()) calendarWin.focus();
    }, 140);
  });

  calendarWin.on('focus', () => cancelCalendarFocusClose());

  // 主进程也接 Esc，避免焦点在缩放/卡片子区域时漏掉。
  calendarWin.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault();
      closeCalendar({ focusPaper: true });
    }
  });

  // 点到桌面/别的窗口：立即收起。点到信纸：先等 350ms，
  // 若信纸开始移动（拖动）就取消收起，让日历跟随。
  calendarWin.on('blur', () => {
    if (Date.now() - calendarOpenedAt < 250) return;
    if (!calendarWin || calendarWin.isDestroyed() || calendarWin.isFocused()) return;
    const host = calendarHost();
    if (host && !host.isDestroyed() && host.isFocused()) {
      cancelCalendarRefocus();
      scheduleCalendarFocusClose();
    } else closeCalendar({ focusPaper: false });
  });

  calendarWin.webContents.on('did-fail-load', (_event, _code, _desc, url, isMainFrame) => {
    if (isMainFrame && url && !url.startsWith('data:')) closeCalendar({ focusPaper: true });
  });

  calendarWin.on('closed', () => {
    calendarWin = null;
  });
  syncCalendarBounds();
}

function showWork(show) {
  if (unifiedTown && townLogin) {
    showDiary(show);
    return;
  }
  if (mode === 'm1' && stickyPrototype) {
    stickyPrototype.show(show === undefined ? !stickyPrototype.isVisible() : show);
    return;
  }
  if (mode === 'notes' && stickyPrototype) {
    // 正式存储本身不建窗口，第 1 段统一由已验的贴纸窗口呈现。
    stickyPrototype.show(show === undefined ? !stickyPrototype.isVisible() : show);
    return;
  }
  showDiary(show);
}

async function openTownLogin() {
  if (townLogin) { showDiary(true); return; }
  const result = await stickyPrototype.show(false);
  if (result?.ok === false) return;
  townLogin = true;
  showDiary(true);
}

async function openTownAccount() {
  if (townAccountPending) return;
  const account = notesDesktop.snapshot();
  if (!account.user || account.needsLogin) {
    await openTownLogin();
    return;
  }
  townAccountPending = true;
  try {
    if (!(await stickyPrototype.flush()).ok) return;
    stickyPrototype.stop();
    await notesDesktop.localStore.forgetIdentity();
    const base = config.serverUrl.replace(/\/+$/, '');
    const response = await sessionFetch(`${base}/api/auth/logout`, { method: 'POST' });
    if (!response.ok) throw new Error('主机未能退出登录');
    await session.defaultSession.cookies.remove(base, 'doubear_user');
    notesDesktop.clearIdentity();
    stickyPrototype.show(true);
  } catch {
    stickyPrototype.show(true);
    stickyPrototype.getBoard()?.webContents.send('sticky-m1:notice', '退出登录失败，请确认主机连接后再试');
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
    stickyPrototype.show(true);
  } catch { /* 登录页继续显示原有的主机连接错误 */ }
}

function attachCalendarHost(win) {
  win.on('move', () => {
    cancelCalendarFocusClose();
    syncCalendarBounds();
    cancelCalendarRefocus();
    calendarRefocusTimer = setTimeout(() => {
      calendarRefocusTimer = null;
      if (calendarWin && !calendarWin.isDestroyed() && !win.isDestroyed() && win.isFocused()) calendarWin.focus();
    }, 280);
  });
  win.on('will-move', () => {
    cancelCalendarFocusClose();
    cancelCalendarRefocus();
  });
  win.on('resize', () => {
    cancelCalendarFocusClose();
    syncCalendarBounds();
  });
  win.on('minimize', () => closeCalendar());
  win.on('hide', () => closeCalendar());
}

function showDiary(show) {
  if (workWin && !workWin.isDestroyed()) {
    const next = show === undefined ? !workWin.isVisible() : show;
    if (next) {
      workWin.show();
      workWin.focus();
      if (updater) void updater.checkNow();
    } else {
      closeCalendar();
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
  workWin.loadURL(config.serverUrl);
  workWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (!url || url.startsWith('data:')) return;
    const html = workspaceErrorPage(url, desc, code);
    workWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  workWin.once('ready-to-show', () => workWin.show());
  const win = workWin;
  if (townLogin) workWin.webContents.on('did-finish-load', () => { void finishTownLogin(win); });
  else workWin.webContents.once('did-finish-load', () => { if (updater) void updater.checkNow(); });

  // 日历浮层跟随信纸；拖动开始就取消“点外收起”，最小化/隐藏/关闭时一起收起。
  if (!unifiedTown) attachCalendarHost(workWin);

  // 关掉窗口只隐藏，桌宠还在；退出程序才真的关。
  workWin.on('close', (event) => {
    closeCalendar();
    if (!quitting) {
      event.preventDefault();
      workWin.hide();
      if (townLogin) {
        townLogin = false;
        workWin.destroy();
        stickyPrototype.show(true);
      }
    }
  });
  workWin.on('closed', () => {
    closeCalendar();
    workWin = null;
  });
}

function createTray() {
  const image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'pet.png'));
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 }));
  tray.setToolTip('豆豆小镇');
  tray.setContextMenu(
    Menu.buildFromTemplate(unifiedTown ? [
      { label: '打开豆豆小镇', click: () => showWork(true) },
      { label: '隐藏小镇', click: () => showWork(false) },
      { type: 'separator' },
      { label: '退出豆豆小镇', click: () => quitApp() },
    ] : [
      { label: '打开工作区', click: () => showWork(true) },
      { label: '隐藏工作区', click: () => showWork(false) },
      { type: 'separator' },
      { label: '便利贴（正式文字版）', type: 'checkbox', checked: mode === 'notes', click: () => setMode('notes') },
      { label: '便利贴体验（M1）', type: 'checkbox', checked: mode === 'm1', click: () => setMode('m1') },
      { label: '日记工作区', click: () => setMode('diary') },
      { type: 'separator' },
      { label: '退出豆豆小镇', click: () => quitApp() },
    ]),
  );
  tray.on('double-click', () => showWork());
}

/**
 * 切换工作模式。三个入口互斥：正式便利贴、M1 样例、旧日记各自的数据和窗口分开。
 * 切走前先让当前模式把未提交内容可靠落盘，失败就不切。
 */
async function setMode(next) {
  if (next === mode) {
    showWork(true);
    return;
  }
  if (mode === 'notes' && notesDesktop) {
    const result = await stickyPrototype.flush();
    if (!result.ok) {
      // 本机都没写成功时不能静默离开，先留在正式便利贴。
      stickyPrototype?.show(true);
      return;
    }
  }
  const previous = mode;
  if (previous !== 'diary') stickyPrototype?.stop();
  mode = next;
  writeJson(notesModeFile, { enabled: next === 'notes' });
  writeJson(prototypeModeFile, { enabled: next === 'm1' });
  closeCalendar();
  if (workWin && !workWin.isDestroyed()) workWin.hide();
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:mode', mode);
  showWork(true);
}
function fromPet(event) {
  return petWin && !petWin.isDestroyed() && event.sender === petWin.webContents && event.senderFrame === petWin.webContents.mainFrame;
}
function setPetExpanded(value) {
  if (!petWin || petWin.isDestroyed() || petExpanded === value) return;
  const old = petWin.getBounds();
  if (unifiedTown) {
    petExpanded = value;
    if (!petCueWin || petCueWin.isDestroyed()) return;
    if (!value) { petCueWin.hide(); return; }
    const area = screen.getDisplayMatching(old).workArea;
    const { width, height } = petCueWin.getBounds();
    const left = old.x - width;
    const x = left >= area.x ? left : Math.min(old.x + old.width, area.x + area.width - width);
    const y = Math.max(area.y, Math.min(old.y + Math.round((old.height - height) / 2), area.y + area.height - height));
    petCueWin.setPosition(x, y);
    petCueWin.webContents.send('pet:cue-side', x >= old.x ? 'right' : 'left');
    petCueWin.showInactive();
    return;
  }
  const baseX = old.x + (petExpanded && petCueSide === 'left' ? old.width - petPx : 0);
  const baseY = old.y + old.height - petPx;
  const area = screen.getDisplayMatching({ x: baseX, y: baseY, width: petPx, height: petPx }).workArea;
  const cueWidth = unifiedTown ? 100 : 156;
  if (value) petCueSide = baseX - cueWidth >= area.x ? 'left' : 'right';
  petExpanded = value;
  const width = value ? petPx + cueWidth : petPx;
  const height = value && !unifiedTown ? Math.max(160, petPx) : petPx;
  petWin.webContents.send('pet:cue-side', petCueSide);
  petWin.setBounds({ x: baseX - (value && petCueSide === 'left' ? cueWidth : 0), y: Math.max(area.y, baseY + petPx - height), width, height });
}

function quitApp() {
  app.quit();
}

ipcMain.on('pet:toggle', event => { if (fromPet(event)) showWork(); });
ipcMain.handle('pet:mode', event => (fromPet(event) ? mode : 'diary'));
// 桌宠拉贴：正式模式也由已验的贴纸窗口创建正式记录。
function fromPetCue(event) {
  return petCueWin && !petCueWin.isDestroyed() && event.sender === petCueWin.webContents && event.senderFrame === petCueWin.webContents.mainFrame;
}
ipcMain.on('pet:note-start', event => {
  if ((fromPet(event) || fromPetCue(event) && petExpanded) && (mode === 'm1' || mode === 'notes')) stickyPrototype?.beginPetDrag();
});
ipcMain.on('pet:note-end', event => {
  if (!fromPet(event) && !fromPetCue(event)) return;
  stickyPrototype?.finishDrag();
  if (unifiedTown) {
    setPetExpanded(false);
    petWin?.webContents.send('pet:clear-selection');
  }
});
ipcMain.on('pet:selection', (event, value) => { if (fromPet(event)) setPetExpanded((mode === 'm1' || mode === 'notes') && value === true); });
registerWorkspaceControls(ipcMain, () => workWin);
registerCalendarControls(ipcMain, {
  getWorkWindow: () => workWin,
  getCalendarWindow: () => calendarWin,
  open: openCalendar,
  close: closeCalendar,
});
ipcMain.on('calendar:select-date', async (event, date) => {
  if (!unifiedTown || !calendarWin || calendarWin.isDestroyed() || event.sender !== calendarWin.webContents ||
      event.senderFrame !== calendarWin.webContents.mainFrame || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const current = notesDesktop.snapshot();
  if (!current.user || current.needsLogin || date > current.today) return;
  const calendar = calendarWin;
  if (!(await stickyPrototype.flush()).ok || calendar !== calendarWin || notesDesktop.snapshot().user?.id !== current.user.id) return;
  closeCalendar({ focusPaper: true });
  void notesDesktop.switchDate(date);
});
ipcMain.on('pet:open', () => showWork(true));
ipcMain.on('pet:quit', () => quitApp());

function cyclePetSize() {
  if (!petWin || petWin.isDestroyed()) return;
  setPetExpanded(false);
  petWin.webContents.send('pet:mode', mode);
  const oldPx = petPx;
  const next = nextSize(petScale);
  const nextPx = sizePx(next);
  const bounds = petWin.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const pos = anchoredPosition({ x: bounds.x, y: bounds.y }, oldPx, nextPx, area);
  petScale = next;
  petPx = nextPx;
  petWin.setBounds({ x: pos.x, y: pos.y, width: nextPx, height: nextPx });
  savePetPosition();
}

// 右键菜单：大小、关闭。用桌面程序自己的菜单，不用网页里的右键。
ipcMain.on('pet:menu', () => {
  if (!petWin || petWin.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    ...(unifiedTown ? [{ label: '打开豆豆小镇', click: () => showWork(true) }] : [
    { label: '便利贴（正式文字版）', type: 'checkbox', checked: mode === 'notes', click: () => void setMode('notes') },
    { label: '便利贴体验（M1）', type: 'checkbox', checked: mode === 'm1', click: () => void setMode('m1') },
    { label: '日记工作区', click: () => void setMode('diary') },
    ]),
    { type: 'separator' },
    { label: `大小：${petScale}% → ${nextSize(petScale)}%`, click: () => cyclePetSize() },
    { label: '关闭', click: () => quitApp() },
  ]);
  menu.popup({ window: petWin });
});

// 桌宠拖动：主进程按屏幕光标移动窗口；松手后把位置存进 userData。
ipcMain.on('pet:drag-start', () => {
  if (!petWin || petWin.isDestroyed()) return;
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

ipcMain.on('pet:drag-end', () => {
  if (petDrag) {
    clearInterval(petDrag.timer);
    petDrag = null;
  }
  savePetPosition();
});

let quitSettled = false;
let quitPending = false;

/** 退出前把所有待存状态收干净；本机写没完成就等它完成，等过了才真正退出。 */
async function shutdownAll() {
  if (mode === 'notes' && stickyPrototype && !(await stickyPrototype.flush()).ok) return false;
  if (notesDesktop && !(await notesDesktop.shutdown()).ok) return false;
  quitSettled = true;
  stickyPrototype?.shutdown();
  closeCalendar();
  savePetPosition();
  return true;
}

app.on('before-quit', (event) => {
  quitting = true;
  if (quitSettled) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  void (async () => {
    try {
      if (await shutdownAll()) app.quit();
    } catch (error) {
      console.error('退出前保存失败', error.message);
    } finally {
      quitPending = false;
      if (!quitSettled) quitting = false;
    }
  })();
});

app.whenReady().then(async () => {
  screen.on('display-metrics-changed', () => syncCalendarBounds());
  screen.on('display-removed', () => closeCalendar());
  // 只连主机，绕过系统代理，局域网地址才打得开
  try {
    await session.defaultSession.setProxy({ mode: 'direct' });
  } catch {
    /* 设不了就按系统设置走 */
  }
  // 正式存储不另开窗口；由既有的 M1 贴纸窗口呈现，第 1 段只接纯文字与摆放。
  notesDesktop = createNotesDesktop({
    BrowserWindow,
    ipcMain,
    screen,
    root: app.getPath('userData'),
    serverUrl: config.serverUrl,
    openDiary: () => setMode('diary'),
    headless: true,
    dailyPlanning: unifiedTown,
    // 复用用户在工作区登录的 HttpOnly 会话：每次请求从 Electron cookie 罐读，
    // 页面拿不到凭据，凭据也不写进本机恢复稿或日志。
    fetchImpl: sessionFetch,
  });
  // 第 1 段：正式与样例共用这个已验窗口；入口决定用哪套后端。
  // 切换模式时只换数据来源，窗口、拖拽和回收不重建。
  const formalBackend = createStickyNotesAdapter({ notes: notesDesktop });
  const backend = () => (mode === 'notes' ? formalBackend : null);
  stickyPrototype = createStickyPrototype({
    BrowserWindow, ipcMain, screen, root: app.getPath('userData'),
    onExit: unifiedTown ? openTownAccount : () => setMode('diary'),
    onBoard: unifiedTown ? attachCalendarHost : undefined,
    onCalendar: openCalendar, town: unifiedTown,
    backend,
  });
  createPet();
  createTray();
  if (unifiedTown) {
    void notesDesktop.start();
    powerMonitor.on('resume', () => { if (!quitting && !townAccountPending) void notesDesktop.start(); });
  }

  if (!process.argv.includes('--sticky-m1-test')) updater = createUpdater({
    serverUrl: config.serverUrl,
    pinnedCert: config.publisherCert || '',
    getWorkWindow: () => workWin,
    // 更新器只问 workWin；正式便利贴窗口也要纳入保存协调。
    prepareForUpdate: async () => {
      if (mode === 'notes') return (await stickyPrototype.flush()).ok;
      if (!notesDesktop) return true;
      const result = await notesDesktop.flush();
      return result.ok;
    },
    quitForUpdate: quitApp,
  });
  updater?.start();

  // 开发联调用：直接进入正式便利贴模式并打开窗口，不改变正式启动行为。
  if (process.argv.includes('--notes-m2-open')) void setMode('notes');
});

// 不因为关掉窗口就退出：桌宠和托盘还要在。
app.on('window-all-closed', () => {});
