const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('doubear', {
  toggle: () => ipcRenderer.send('pet:toggle'),
  open: () => ipcRenderer.send('pet:open'),
  quit: () => ipcRenderer.send('pet:quit'),
  menu: () => ipcRenderer.send('pet:menu'),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
});
