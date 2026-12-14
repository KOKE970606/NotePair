const { contextBridge, ipcRenderer } = require('electron');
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
  onItemGhost: on('fx:item-ghost'),
  onBurst: on('fx:burst'),
  settled: () => ipcRenderer.send('fx:settled'),
  flight: (id, stage) => ipcRenderer.send('fx:flight', id, stage),
});
