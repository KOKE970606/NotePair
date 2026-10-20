const { contextBridge, ipcRenderer } = require('electron');

// 工作区页面用：更新前先把没保存的字落盘，成功才允许退出安装。
contextBridge.exposeInMainWorld('doubearDesktop', {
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
