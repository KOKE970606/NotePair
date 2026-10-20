const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('doubear', {
  toggle: () => ipcRenderer.send('pet:toggle'),
  open: () => ipcRenderer.send('pet:open'),
  quit: () => ipcRenderer.send('pet:quit'),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
});
