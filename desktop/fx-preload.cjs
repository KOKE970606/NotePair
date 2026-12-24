const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange(update) { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
const on = channel => fn => ipcRenderer.on(channel, (_event, data) => fn(data));
contextBridge.exposeInMainWorld('fx', {
  onPullStart: on('fx:pull-start'),
  onCursor: on('fx:cursor'),
  onShift: on('fx:shift'),
  onPullRelease: on('fx:pull-release'),
  onPullClear: on('fx:pull-clear'),
  onPullCancel: on('fx:pull-cancel'),
  onFly: on('fx:fly'),
  onTrayPull: on('fx:tray-pull'),
  onBurst: on('fx:burst'),
  onParcelTip: on('fx:parcel-tip'),
  settled: () => ipcRenderer.send('fx:settled'),
  flight: (id, stage) => ipcRenderer.send('fx:flight', id, stage),
});
