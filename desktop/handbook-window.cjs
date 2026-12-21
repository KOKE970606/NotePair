const path = require('node:path');

// 与知识库一样独立于面板。演示只用本地样本，不需要登录或配置整理模型。
function createHandbookWindow({ BrowserWindow, ipcMain, screen, options, attachGuards, watchFront }) {
  let guide = null;
  function open() {
    if (guide && !guide.isDestroyed()) {
      if (guide.isMinimized?.()) guide.restore();
      guide.show();
      guide.focus();
      return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(1120, area.width);
    const height = Math.min(700, area.height);
    const base = options();
    const win = new BrowserWindow({
      ...base, width, height, minWidth: Math.min(760, area.width), minHeight: Math.min(510, area.height),
      x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2),
      transparent: false, backgroundColor: '#fbf7ef', hasShadow: true, title: 'NotePair',
      webPreferences: { ...base.webPreferences, preload: path.join(__dirname, 'handbook', 'preload.cjs') },
    });
    guide = win;
    attachGuards(win);
    watchFront(win);
    win.on('closed', () => { if (guide === win) guide = null; });
    win.once('ready-to-show', () => {
      if (guide !== win || win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    win.loadFile(path.join(__dirname, 'handbook', 'index.html'));
  }
  ipcMain.on('handbook:close', event => {
    if (guide && !guide.isDestroyed() && event.sender === guide.webContents &&
        event.senderFrame === guide.webContents.mainFrame) guide.close();
  });
  return {
    open, window: () => guide,
    destroy() { if (guide && !guide.isDestroyed()) guide.destroy(); },
  };
}
module.exports = { createHandbookWindow };
