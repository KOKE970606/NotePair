const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bearHost', { connect: address => ipcRenderer.invoke('connect:save', address) });

// 仅转发语言代码，不暴露主进程事件和设置写权限。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
