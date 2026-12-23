// 收纳盒和散落图标共用桌面舞台，仅向本窗提供固定通道。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const initial = ipcRenderer.sendSync('language:get');
function onChange(update) {
  ipcRenderer.on('language:changed', (_, locale) => update(locale));
}
contextBridge.exposeInMainWorld('notePairLocale', { initial, onChange });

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
  beginRename: ({ key, boxId, parsePath }) => ipcRenderer.invoke('tray:begin-rename', { key, boxId, parsePath }),
  renameItem: (key, boxId, name, parsePath, token) => ipcRenderer.invoke('tray:rename-item', { key, boxId, name, parsePath, token }),
  copyItems: (keys) => ipcRenderer.invoke('tray:copy-items', { keys }),
  dragTarget: (point) => ipcRenderer.invoke('tray:drag-target', point),
  dragFile: (key, boxId) => ipcRenderer.invoke('tray:drag-file', { key, boxId, at: Date.now() }),
  pasteItems: (boxId) => ipcRenderer.invoke('tray:paste-items', { boxId }),
  dropExternal: (boxId, payload) => ipcRenderer.invoke('tray:drop-external', { boxId, ...payload }),
  setStageShape: (rects) => ipcRenderer.send('tray:stage-shape', rects),
  focusWindow: (focusable) => ipcRenderer.send('tray:stage-focus', focusable === true),
  filePath: (file) => webUtils.getPathForFile(file),
  onState: (fn) => ipcRenderer.on('tray:state', (_event, data) => fn(data)),
  onBlur: (fn) => ipcRenderer.on('tray:blur', () => fn()),
});
