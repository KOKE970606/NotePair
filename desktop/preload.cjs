const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('doubear', {
  toggle: () => ipcRenderer.send('pet:toggle'),
  open: () => ipcRenderer.send('pet:open'),
  quit: () => ipcRenderer.send('pet:quit'),
  menu: () => ipcRenderer.send('pet:menu'),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  mode: () => ipcRenderer.invoke('pet:mode'),
  onMode: fn => ipcRenderer.on('pet:mode', (_event, value) => fn(value)),
  noteStart: () => ipcRenderer.send('pet:note-start'),
  noteEnd: () => ipcRenderer.send('pet:note-end'),
  select: value => ipcRenderer.send('pet:selection', value),
  onCueSide: fn => ipcRenderer.on('pet:cue-side', (_event, side) => fn(side)),
  onClearSelection: fn => ipcRenderer.on('pet:clear-selection', () => fn()),
});
