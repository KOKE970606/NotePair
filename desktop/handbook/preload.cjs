const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
contextBridge.exposeInMainWorld('notePairGuide', {
  close: () => ipcRenderer.send('handbook:close'),
});
