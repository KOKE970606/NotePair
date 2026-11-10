// M2 正式便利贴窗口：只通过固定业务通道与主进程通信，页面不碰主机地址、cookie 或文件路径。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notesM2', {
  state: () => ipcRenderer.invoke('notes-m2:state'),
  diag: () => ipcRenderer.invoke('notes-m2:diag'),
  add: (data) => ipcRenderer.invoke('notes-m2:add', data),
  edit: (data) => ipcRenderer.send('notes-m2:edit', data),
  place: (data) => ipcRenderer.send('notes-m2:place', data),
  remove: (id) => ipcRenderer.send('notes-m2:delete', id),
  restore: (id) => ipcRenderer.send('notes-m2:restore', id),
  view: (date) => ipcRenderer.send('notes-m2:view', date),
  composing: (data) => ipcRenderer.send('notes-m2:compose', data),
  retry: () => ipcRenderer.send('notes-m2:retry'),
  resolveConflict: (data) => ipcRenderer.send('notes-m2:conflict', data),
  hide: () => ipcRenderer.send('notes-m2:hide'),
  close: () => ipcRenderer.invoke('notes-m2:close'),
  openDiary: () => ipcRenderer.send('notes-m2:diary'),
  onState: (fn) => ipcRenderer.on('notes-m2:state', (_event, data) => fn(data)),
});
