'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('doubearPhotos', {
  list: options => ipcRenderer.invoke('photos:list', options),
  image: (id, full) => ipcRenderer.invoke('photos:image', id, full),
  saveImage: id => ipcRenderer.invoke('photos:save-image', id),
  tag: (id, tag, action) => ipcRenderer.invoke('photos:tag', id, tag, action),
  purge: ids => ipcRenderer.invoke('photos:purge', ids),
  drag: (x, y) => ipcRenderer.send('photos:drag', x, y),
  toggleMaximize: () => ipcRenderer.send('photos:toggle-maximize'),
  close: () => ipcRenderer.send('photos:close'),
  onChanged: fn => ipcRenderer.on('photos:changed', () => fn()),
});

// 仅转发语言代码，不暴露主进程事件和设置写权限。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
