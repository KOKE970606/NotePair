// 豆豆小镇桌面程序：启动先是桌宠；双击桌宠显示 / 隐藏工作区窗口。
// 关掉工作区只是隐藏；退出程序才一起关掉桌宠和窗口，主机上的服务不受影响。
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater } = require('./updater.cjs');
const { normalizeSize, nextSize, sizePx, anchoredPosition } = require('./pet-size.cjs');
const { workspaceOptions, registerWorkspaceControls, workspaceErrorPage } = require('./workspace-window.cjs');
const {
  calendarWindowSize,
  calendarBounds,
  calendarWindowOptions,
  registerCalendarControls,
} = require('./calendar-window.cjs');

const CONFIG_FILE = path.join(__dirname, 'app-config.json');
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
let petWin = null;
let workWin = null;
let calendarWin = null;
let calendarOpenedAt = 0;
let calendarFocusCloseTimer = null;
let calendarRefocusTimer = null;
let tray = null;
let quitting = false;
let updater = null;
let petDrag = null;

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
  const [x, y] = petWin.getPosition();
  writeJson(petStateFile(), { x, y, size: petScale });
}

function createPet() {
  const saved = readJson(petStateFile(), {});
  petScale = normalizeSize(saved.size);
  petPx = sizePx(petScale);
  const pos = petStartPosition(saved);
  petWin = new BrowserWindow({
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
  petWin.loadFile(path.join(__dirname, 'pet.html'));
  petWin.once('ready-to-show', () => petWin.show());
  petWin.on('closed', () => {
    petWin = null;
  });
}

function calendarUrl() {
  return `${config.serverUrl.replace(/\/+$/, '')}/calendar-window`;
}

function syncCalendarBounds() {
  if (!calendarWin || calendarWin.isDestroyed()) return;
  if (!workWin || workWin.isDestroyed() || !workWin.isVisible() || workWin.isMinimized()) return;
  const area = screen.getDisplayMatching(workWin.getBounds()).workArea;
  const size = calendarWindowSize(area);
  calendarWin.setBounds(calendarBounds(area, workWin.getBounds(), size));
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
  if (focusPaper && workWin && !workWin.isDestroyed() && workWin.isVisible() && !workWin.isMinimized()) {
    workWin.focus();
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
    if (workWin && !workWin.isDestroyed() && workWin.isFocused() && !calendarWin.isFocused()) {
      closeCalendar({ focusPaper: false });
    }
  }, 350);
}

function openCalendar() {
  if (!workWin || workWin.isDestroyed() || !workWin.isVisible() || workWin.isMinimized()) return;
  cancelCalendarRefocus();
  if (calendarWin && !calendarWin.isDestroyed()) {
    syncCalendarBounds();
    calendarWin.show();
    calendarWin.focus();
    return;
  }

  const area = screen.getDisplayMatching(workWin.getBounds()).workArea;
  const size = calendarWindowSize(area);
  const bounds = calendarBounds(area, workWin.getBounds(), size);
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
    if (workWin && !workWin.isDestroyed() && workWin.isFocused()) {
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
  workWin.webContents.once('did-finish-load', () => {
    if (updater) void updater.checkNow();
  });

  // 日历浮层跟随信纸；拖动开始就取消“点外收起”，最小化/隐藏/关闭时一起收起。
  workWin.on('move', () => {
    cancelCalendarFocusClose();
    syncCalendarBounds();
    // 拖动结束后把焦点还给日历；否则下一次点信纸不会产生 blur，无法点外关闭。
    cancelCalendarRefocus();
    calendarRefocusTimer = setTimeout(() => {
      calendarRefocusTimer = null;
      if (calendarWin && !calendarWin.isDestroyed() && workWin && !workWin.isDestroyed() && workWin.isFocused()) {
        calendarWin.focus();
      }
    }, 280);
  });
  workWin.on('will-move', () => {
    cancelCalendarFocusClose();
    cancelCalendarRefocus();
  });
  workWin.on('resize', () => {
    cancelCalendarFocusClose();
    syncCalendarBounds();
  });
  workWin.on('minimize', () => closeCalendar());
  workWin.on('hide', () => closeCalendar());

  // 关掉窗口只隐藏，桌宠还在；退出程序才真的关。
  workWin.on('close', (event) => {
    closeCalendar();
    if (!quitting) {
      event.preventDefault();
      workWin.hide();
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
    Menu.buildFromTemplate([
      { label: '打开工作区', click: () => showWork(true) },
      { label: '隐藏工作区', click: () => showWork(false) },
      { type: 'separator' },
      { label: '退出豆豆小镇', click: () => quitApp() },
    ]),
  );
  tray.on('double-click', () => showWork());
}

function quitApp() {
  quitting = true;
  closeCalendar();
  savePetPosition();
  app.quit();
}

ipcMain.on('pet:toggle', () => showWork());
registerWorkspaceControls(ipcMain, () => workWin);
registerCalendarControls(ipcMain, {
  getWorkWindow: () => workWin,
  getCalendarWindow: () => calendarWin,
  open: openCalendar,
  close: closeCalendar,
});
ipcMain.on('pet:open', () => showWork(true));
ipcMain.on('pet:quit', () => quitApp());

function cyclePetSize() {
  if (!petWin || petWin.isDestroyed()) return;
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

app.on('before-quit', () => {
  quitting = true;
  closeCalendar();
  savePetPosition();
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
  createPet();
  createTray();

  updater = createUpdater({
    serverUrl: config.serverUrl,
    pinnedCert: config.publisherCert || '',
    getWorkWindow: () => workWin,
    quitForUpdate: () => {
      quitting = true;
      closeCalendar();
      savePetPosition();
      app.quit();
    },
  });
  updater.start();
});

// 不因为关掉窗口就退出：桌宠和托盘还要在。
app.on('window-all-closed', () => {});
