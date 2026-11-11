const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stickyM1', {
  get: () => ipcRenderer.invoke('sticky-m1:get'),
  add: data => ipcRenderer.invoke('sticky-m1:add', data),
  patch: data => ipcRenderer.send('sticky-m1:patch', data),
  remove: id => ipcRenderer.send('sticky-m1:remove', id),
  restorePhoto: id => ipcRenderer.send('sticky-m1:restore-photo', id),
  recycle: id => ipcRenderer.send('sticky-m1:recycle', id),
  reveal: id => ipcRenderer.send('sticky-m1:reveal', id),
  dragStart: data => ipcRenderer.send('sticky-m1:drag-start', data),
  dragEnd: () => ipcRenderer.send('sticky-m1:drag-end'),
  hide: () => ipcRenderer.send('sticky-m1:hide'),
  exit: () => ipcRenderer.send('sticky-m1:exit'),
  calendar: () => ipcRenderer.send('sticky-m1:calendar'),
  view: date => ipcRenderer.send('sticky-m1:view', date),
  composition: data => ipcRenderer.send('sticky-m1:composition', data),
  // 登录或断线恢复后重新校验会话并补传；与正式存储的 retry 语义一致。
  retry: () => ipcRenderer.send('sticky-m1:retry'),
  diag: () => ipcRenderer.invoke('sticky-m1:diag'),
  // 图片经主进程上传，成功后拿回正式引用与原图数据；页面不接触主机地址。
  uploadImage: data => ipcRenderer.invoke('sticky-m1:upload-image', data),
  readImage: id => ipcRenderer.invoke('sticky-m1:read-image', id),
  onState: fn => ipcRenderer.on('sticky-m1:state', (_event, data) => fn(data)),
  onFocus: fn => ipcRenderer.on('sticky-m1:focus', (_event, id) => fn(id)),
  onNotice: fn => ipcRenderer.on('sticky-m1:notice', (_event, message) => fn(message)),
  onFlushRequest: fn => ipcRenderer.on('sticky-m1:flush-request', (_event, token) => fn(token)),
  flushReady: (token, ready) => ipcRenderer.send('sticky-m1:flush-ready', token, ready),
});
