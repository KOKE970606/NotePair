const { contextBridge, ipcRenderer } = require('electron');

// 主机网页窗口现在只用来登录：给页面一个拖动外壳和收起、最小化两个动作。
contextBridge.exposeInMainWorld('doubearDesktop', {
  paperShell: true,
  hide: () => ipcRenderer.send('workspace:hide'),
  minimize: () => ipcRenderer.send('workspace:minimize'),
});

// 登录页没有要保存的东西：更新前问一声，直接答「可以」，不让更新白等 10 秒。
ipcRenderer.on('update:before', () => ipcRenderer.send('update:ready', true));

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('desktop-paper');
});

// 仅转发语言代码，不暴露主进程事件和设置写权限。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
