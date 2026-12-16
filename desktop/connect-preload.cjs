const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bearHost', { connect: address => ipcRenderer.invoke('connect:save', address) });
