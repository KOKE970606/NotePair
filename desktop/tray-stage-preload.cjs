// 统一桌面舞台窗口预加载。单扇全屏透明窗口，零遮挡、零多窗撕裂，通道名写死。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('trayStageApi', {
  getState: () => ipcRenderer.invoke('tray:stage-state'),
  getFeel: () => ipcRenderer.invoke('tray:feel'),
  stageReady: () => ipcRenderer.send('tray:stage-ready'),
  updateBox: (id, patch) => ipcRenderer.invoke('tray:update-box', { id, patch }),
  putItem: (boxId, item, slot) => ipcRenderer.invoke('tray:put-item', { boxId, item, slot }),
  removeItem: (boxId, key, pos) => ipcRenderer.invoke('tray:remove-item', { boxId, key, pos }),
  moveLoose: (key, x, y) => ipcRenderer.send('tray:move-loose', { key, x, y }),
  dissolveBox: (id) => ipcRenderer.invoke('tray:dissolve-box', { id }),
  launchItem: (parsePath) => ipcRenderer.invoke('tray:launch-item', { parsePath }),
  contextMenu: (parsePath, x, y) => ipcRenderer.invoke('tray:context-menu', { parsePath, x, y }),
  deleteItem: (parsePath, key, boxId) => ipcRenderer.invoke('tray:delete-item', { parsePath, key, boxId }),
  dropExternal: (boxId, payload) => ipcRenderer.invoke('tray:drop-external', { boxId, ...payload }),
  setMousePass: (ignore) => ipcRenderer.send('tray:stage-pass', ignore === true),
  focusWindow: (focusable) => ipcRenderer.send('tray:stage-focus', focusable === true),
  filePath: (file) => webUtils.getPathForFile(file),
  onState: (fn) => ipcRenderer.on('tray:state', (_event, data) => fn(data)),
  onBlur: (fn) => ipcRenderer.on('tray:blur', () => fn()),
  onPassSync: (fn) => ipcRenderer.on('tray:pass-sync', (_event, ignore) => fn(ignore === true)),
});
