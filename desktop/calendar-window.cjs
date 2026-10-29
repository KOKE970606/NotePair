// 透明日历浮层窗口的尺寸、位置和 IPC 边界。
// 窗口尺寸就是本子尺寸；没有整页遮罩、没有外围底框，也不改变信纸背景。
const CALENDAR_PADDING = 0;
const DESIRED_WIDTH = 700;
const DESIRED_HEIGHT = 520;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 360;
const SCREEN_GAP = 12;

function calendarWindowSize(area) {
  const width = Math.min(DESIRED_WIDTH, area.width, Math.max(MIN_WIDTH, area.width - SCREEN_GAP * 2));
  const height = Math.min(DESIRED_HEIGHT, area.height, Math.max(MIN_HEIGHT, area.height - SCREEN_GAP * 2 - 16));
  return { width, height };
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * 日历窗口以信纸窗口中心为基准向两侧展开；超出可用屏幕时夹回屏幕内。
 * 输入和输出都是 Electron 屏幕坐标（workArea 已去掉任务栏）。
 */
function calendarBounds(area, paperBounds, size) {
  const width = size.width;
  const height = size.height;
  const minX = area.x + SCREEN_GAP;
  const minY = area.y + SCREEN_GAP;
  const maxX = area.x + area.width - width - SCREEN_GAP;
  const maxY = area.y + area.height - height - SCREEN_GAP;
  const x = clamp(Math.round(paperBounds.x + paperBounds.width / 2 - width / 2), minX, maxX);
  const y = clamp(Math.round(paperBounds.y + paperBounds.height / 2 - height / 2), minY, maxY);
  return { x, y, width, height };
}

function calendarBookSize(size) {
  return {
    width: size.width - CALENDAR_PADDING * 2,
    height: size.height - CALENDAR_PADDING * 2,
  };
}

function calendarWindowOptions(preload) {
  return {
    width: DESIRED_WIDTH,
    height: DESIRED_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    show: false,
    autoHideMenuBar: true,
    title: '归档日历',
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false },
  };
}

function registerCalendarControls(ipcMain, { getWorkWindow, getCalendarWindow, open, close }) {
  ipcMain.on('calendar:open', (event) => {
    const work = getWorkWindow();
    if (!work || work.isDestroyed() || event.sender !== work.webContents) return;
    if (event.senderFrame && event.senderFrame !== work.webContents.mainFrame) return;
    open();
  });
  ipcMain.on('calendar:close', (event) => {
    const calendar = getCalendarWindow();
    const work = getWorkWindow();
    const fromCalendar = Boolean(calendar && !calendar.isDestroyed() && event.sender === calendar.webContents);
    const fromPaper = Boolean(work && !work.isDestroyed() && event.sender === work.webContents);
    if (!fromCalendar && !fromPaper) return;
    if (event.senderFrame) {
      const mainFrame = fromCalendar ? calendar.webContents.mainFrame : work.webContents.mainFrame;
      if (event.senderFrame !== mainFrame) return;
    }
    close({ focusPaper: true });
  });
}

module.exports = {
  CALENDAR_PADDING,
  calendarWindowSize,
  calendarBounds,
  calendarBookSize,
  calendarWindowOptions,
  registerCalendarControls,
};
