const { contextBridge, ipcRenderer } = require('electron');

// 工作区页面用：更新前先把没保存的字落盘，成功才允许退出安装。
contextBridge.exposeInMainWorld('doubearDesktop', {
  paperShell: true,
  hide: () => ipcRenderer.send('workspace:hide'),
  minimize: () => ipcRenderer.send('workspace:minimize'),
  openCalendar: () => ipcRenderer.send('calendar:open'),
  closeCalendar: () => ipcRenderer.send('calendar:close'),
  onBeforeUpdate(handler) {
    ipcRenderer.on('update:before', async () => {
      let ok = false;
      try {
        ok = (await handler()) === true;
      } catch {
        ok = false;
      }
      ipcRenderer.send('update:ready', ok);
    });
  },
});

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('desktop-paper');
});
