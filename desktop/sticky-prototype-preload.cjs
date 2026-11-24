const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stickyM1', {
  get: () => ipcRenderer.invoke('sticky-m1:get'),
  add: data => ipcRenderer.invoke('sticky-m1:add', data),
  patch: data => ipcRenderer.send('sticky-m1:patch', data),
  remove: id => ipcRenderer.send('sticky-m1:remove', id),
  // 一键复制整张贴（含收起的要点）的纯文本。
  copyText: text => ipcRenderer.send('sticky-m1:copy-text', text),
  // 过去的日子补星：只改星的正文。
  stars: data => ipcRenderer.send('sticky-m1:stars', data),
  // 整理卡「想记住」那一条点了淡星：寄进知识库。
  kbMemo: data => ipcRenderer.invoke('sticky-m1:kb-memo', data),
  // 知识库：抽屉里拖出放大镜打开窗口；知识库里点「原文」，小镇翻到那一天、选中原件。
  openKb: at => ipcRenderer.send('sticky-m1:open-kb', at),
  onKbOriginal: fn => ipcRenderer.on('sticky-m1:kb-original', (_event, target) => fn(target)),
  passThrough: value => ipcRenderer.send('sticky-m1:pass-through', value === true),
  onPassReset: fn => ipcRenderer.on('sticky-m1:pass-reset', () => fn()),
  recycle: id => ipcRenderer.send('sticky-m1:recycle', id),
  // 桌面贴：折起 / 展开、拖缩放角改大小。
  fold: data => ipcRenderer.send('sticky-m1:fold', data),
  floatSize: data => ipcRenderer.send('sticky-m1:float-size', data),
  reveal: id => ipcRenderer.send('sticky-m1:reveal', id),
  // 小镇里点占位上的小熊头，把那张桌面贴拉回原位。
  recall: id => ipcRenderer.send('sticky-m1:recall', id),
  onLanding: fn => ipcRenderer.on('sticky-m1:landing', (_event, id, active) => fn(id, active)),
  dragStart: data => ipcRenderer.send('sticky-m1:drag-start', data),
  dragEnd: dropped => ipcRenderer.send('sticky-m1:drag-end', dropped),
  reportViewport: data => ipcRenderer.send('sticky-m1:viewport', data),
  hide: () => ipcRenderer.send('sticky-m1:hide'),
  exit: () => ipcRenderer.send('sticky-m1:exit'),
  view: date => ipcRenderer.send('sticky-m1:view', date),
  month: month => ipcRenderer.invoke('sticky-m1:month', month),
  // 饮品统计纸：一年里每天每种饮品几杯。
  drinks: year => ipcRenderer.invoke('sticky-m1:drinks', year),
  // 统计纸「今年」藏起来的饮品：不传是读，传一份是整份换掉。
  hiddenDrinks: next => ipcRenderer.invoke('sticky-m1:hidden-drinks', next ?? null),
  // 键鼠统计纸：一年里每天按了几下；今天这台电脑数到多少（比主机上的新）。
  keys: year => ipcRenderer.invoke('sticky-m1:keys', year),
  keysStatus: () => ipcRenderer.invoke('town:keys-status'),
  dayMeta: (date, patch) => ipcRenderer.invoke('sticky-m1:day-meta', date, patch),
  review: (date, run = false) => ipcRenderer.invoke('sticky-m1:review', date, run),
  // 来信：读一摞（含本机读过的记号）；打开过一封就记成读过。
  letters: () => ipcRenderer.invoke('sticky-m1:letters'),
  letterRead: key => ipcRenderer.invoke('sticky-m1:letter-read', key),
  openOriginal: data => ipcRenderer.invoke('sticky-m1:open-original', data),
  reuseHistory: data => ipcRenderer.invoke('sticky-m1:reuse-history', data),
  composition: data => ipcRenderer.send('sticky-m1:composition', data),
  // 登录或断线恢复后重新校验会话并补传；与正式存储的 retry 语义一致。
  retry: () => ipcRenderer.send('sticky-m1:retry'),
  diag: () => ipcRenderer.invoke('sticky-m1:diag'),
  feel: () => ipcRenderer.invoke('sticky-m1:feel'),
  // 图片经主进程上传，成功后拿回正式引用与原图数据；页面不接触主机地址。
  uploadImage: data => ipcRenderer.invoke('sticky-m1:upload-image', data),
  readImage: id => ipcRenderer.invoke('sticky-m1:read-image', id),
  onState: fn => ipcRenderer.on('sticky-m1:state', (_event, data) => fn(data)),
  onFocus: fn => ipcRenderer.on('sticky-m1:focus', (_event, id) => fn(id)),
  onNotice: fn => ipcRenderer.on('sticky-m1:notice', (_event, message) => fn(message)),
  // 顶栏的新版包裹：下载进度、下好了点开才装。
  updateStatus: () => ipcRenderer.invoke('town:update-status'),
  onUpdate: fn => ipcRenderer.on('sticky-m1:update', (_event, status) => fn(status)),
  installUpdate: () => ipcRenderer.invoke('town:update-install'),
  onFlushRequest: fn => ipcRenderer.on('sticky-m1:flush-request', (_event, token) => fn(token)),
  flushReady: (token, ready) => ipcRenderer.send('sticky-m1:flush-ready', token, ready),
});
