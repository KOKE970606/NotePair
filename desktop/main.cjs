// 豆豆小镇桌面程序：启动先是桌宠；双击桌宠显示 / 隐藏工作区窗口。
// 关掉工作区只是隐藏；退出程序才一起关掉桌宠和窗口，主机上的服务不受影响。
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater } = require('./updater.cjs');
const { normalizeSize, nextSize, sizePx, anchoredPosition } = require('./pet-size.cjs');

const CONFIG_FILE = path.join(__dirname, 'app-config.json');
const PET_BASE = 180;
let petScale = 75;
let petPx = sizePx(75);

function readConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (typeof raw.serverUrl === 'string' && /^https?:\/\//.test(raw.serverUrl)) return raw;
  } catch {
    /* 没打包配置时退回本机 */
  }
  if (typeof process.env.DOUBEAR_SERVER_URL === 'string' && /^https?:\/\//.test(process.env.DOUBEAR_SERVER_URL)) {
    return { serverUrl: process.env.DOUBEAR_SERVER_URL };
  }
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

function showWork(show) {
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

  workWin = new BrowserWindow({
    width: 640,
    // 紧凑桌面窗口；纸页通过较密的行距增加每屏内容。
    height: Math.min(940, Math.max(680, Math.round(screen.getPrimaryDisplay().workAreaSize.height * 0.86))),
    minWidth: 420,
    minHeight: 640,
    title: '豆豆小镇',
    backgroundColor: '#fbf8ef',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'workspace-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  workWin.setMenuBarVisibility(false);
  workWin.loadURL(config.serverUrl);
  workWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (!url || url.startsWith('data:')) return;
    const html =
      '<!doctype html><meta charset="utf-8">' +
      '<body style="font:16px/1.8 system-ui;background:#fbf8ef;color:#5b4a37;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">' +
      '<div style="text-align:center;max-width:520px;padding:24px">' +
      '<h2 style="font-weight:600">连不上豆豆小镇服务</h2>' +
      '<p>正在找：<b>' + url + '</b></p>' +
      '<p style="color:#8a7358">' + (desc || '') + ' (' + (code || '') + ')</p>' +
      '<p>先确认那台机器上的豆豆小镇服务开着，再点下面的按钮。</p>' +
      '<p><button onclick="location.href=&#39;' + url + '&#39;" ' +
      'style="padding:10px 22px;border:0;border-radius:8px;background:#b08968;color:#fff;font-size:15px;cursor:pointer">重试</button></p>' +
      '</div></body>';
    workWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  workWin.once('ready-to-show', () => workWin.show());
  workWin.webContents.once('did-finish-load', () => {
    if (updater) void updater.checkNow();
  });
  // 关掉窗口只隐藏，桌宠还在；退出程序才真的关。
  workWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      workWin.hide();
    }
  });
  workWin.on('closed', () => {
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
  savePetPosition();
  app.quit();
}

ipcMain.on('pet:toggle', () => showWork());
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
  savePetPosition();
});

app.whenReady().then(async () => {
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
      savePetPosition();
      app.quit();
    },
  });
  updater.start();
});

// 不因为关掉窗口就退出：桌宠和托盘还要在。
app.on('window-all-closed', () => {});
