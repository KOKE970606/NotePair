const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stickyM1', {
  get: () => ipcRenderer.invoke('sticky-m1:get'),
  add: data => ipcRenderer.invoke('sticky-m1:add', data),
  patch: data => ipcRenderer.send('sticky-m1:patch', data),
  remove: id => ipcRenderer.send('sticky-m1:remove', id),
  recycle: id => ipcRenderer.send('sticky-m1:recycle', id),
  reveal: id => ipcRenderer.send('sticky-m1:reveal', id),
  dragStart: data => ipcRenderer.send('sticky-m1:drag-start', data),
  dragEnd: () => ipcRenderer.send('sticky-m1:drag-end'),
  hide: () => ipcRenderer.send('sticky-m1:hide'),
  exit: () => ipcRenderer.send('sticky-m1:exit'),
  view: date => ipcRenderer.send('sticky-m1:view', date),
  composition: data => ipcRenderer.send('sticky-m1:composition', data),
  onState: fn => ipcRenderer.on('sticky-m1:state', (_event, data) => fn(data)),
  onFocus: fn => ipcRenderer.on('sticky-m1:focus', (_event, id) => fn(id)),
});
