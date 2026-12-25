const { contextBridge, ipcRenderer } = require('electron');
// 首帧可能早于页面脚本。预加载只接住最后一次开合意图，绝不跨桥暂存手账快照。
let pendingMotion, motionListener;
ipcRenderer.on('town:motion', (_event, data) => {
  if (motionListener) motionListener(data);
  else pendingMotion = data;
});
contextBridge.exposeInMainWorld('doubearTown', {
  get: () => ipcRenderer.invoke('town:get'),
  add: data => ipcRenderer.invoke('town:add', data),
  clip: data => ipcRenderer.invoke('town:clip', data),
  patch: data => ipcRenderer.send('town:patch', data),
  remove: id => ipcRenderer.send('town:remove', id),
  // 一键复制整张贴（含收起的要点）的纯文本。
  copyText: text => ipcRenderer.invoke('town:copy-text', text),
  openFirstPage: data => ipcRenderer.invoke('town:first-page', data),
  paperCopy: data => ipcRenderer.send('town:paper-copy', data),
  paperCancel: token => ipcRenderer.send('town:paper-cancel', token),
  paperPaste: data => ipcRenderer.invoke('town:paper-paste', data),
  paperUndo: data => ipcRenderer.invoke('town:paper-undo', data),
  // 过去的日子补星：只改星的正文。
  stars: data => ipcRenderer.send('town:stars', data),
  // 整理卡「想记住」那一条点了淡星：寄进知识库。
  kbMemo: data => ipcRenderer.invoke('town:kb-memo', data),
  // 知识库：抽屉里拖出知识库图标打开窗口；知识库里点「原文」，小镇翻到那一天、选中原件。
  openKb: at => ipcRenderer.send('town:open-kb', at),
  openHandbook: () => ipcRenderer.send('town:open-handbook'),
  openPhotos: at => ipcRenderer.send('town:open-photos', at),
  // 抽屉里拉出收纳盒或知识库：由全屏透明动画层接管，整个电脑桌面都能预览并放置。
  drawerPull: payload => ipcRenderer.invoke('town:drawer-pull', payload),
  // 抽屉里把收纳盒拖过阈值再松手：即使松在小镇窗口外面，也在那个屏幕位置生成一盒。盒子不进画板。
  spawnTrayBox: point => ipcRenderer.invoke('town:spawn-tray-box', point),
  onKbOriginal: fn => ipcRenderer.on('town:kb-original', (_event, target) => fn(target)),
  // 收回知识库或照片墙时，相应图标（或小抽屉）弹一下。
  onKbHome: fn => ipcRenderer.on('town:kb-home', (_event, kind) => fn(kind)),
  passThrough: value => ipcRenderer.send('town:pass-through', value === true),
  // 桌面贴亮着时问一下鼠标还在不在纸上（窗口里的坐标）。
  cursor: () => ipcRenderer.invoke('town:cursor'),
  onPassReset: fn => ipcRenderer.on('town:pass-reset', () => fn()),
  recycle: id => ipcRenderer.send('town:recycle', id),
  // 桌面贴：折起 / 展开、拖缩放角改大小。
  fold: data => ipcRenderer.send('town:fold', data),
  templateView: (id, open) => ipcRenderer.send('town:template-view', id, open),
  floatSize: data => ipcRenderer.send('town:float-size', data),
  reveal: id => ipcRenderer.send('town:reveal', id),
  // 小镇里点占位上的小熊头，把那张桌面贴拉回原位。
  recall: id => ipcRenderer.send('town:recall', id),
  onLanding: fn => ipcRenderer.on('town:landing', (_event, id, active) => fn(id, active)),
  dragStart: data => ipcRenderer.send('town:drag-start', data),
  dragEnd: dropped => ipcRenderer.send('town:drag-end', dropped),
  reportViewport: data => ipcRenderer.send('town:viewport', data),
  toggleMaximize: () => ipcRenderer.send('town:toggle-maximize'),
  onMaximized: fn => ipcRenderer.on('town:maximized', (_event, maximized) => fn(maximized)),
  resizeBoard: (action, edge) => ipcRenderer.send('town:board-resize', action, edge),
  hide: () => ipcRenderer.send('town:hide'),
  exit: () => ipcRenderer.send('town:exit'),
  view: date => ipcRenderer.send('town:view', date),
  month: month => ipcRenderer.invoke('town:month', month),
  // 饮品统计纸：一年里每天每种饮品几杯。
  drinks: year => ipcRenderer.invoke('town:drinks', year),
  // 统计纸「今年」藏起来的饮品：不传是读，传一份是整份换掉。
  hiddenDrinks: next => ipcRenderer.invoke('town:hidden-drinks', next ?? null),
  // 键鼠统计纸：一年里每天按了几下；今天这台电脑数到多少（比主机上的新）。
  keys: year => ipcRenderer.invoke('town:keys', year),
  keysStatus: () => ipcRenderer.invoke('town:keys-status'),
  dayMeta: (date, patch) => ipcRenderer.invoke('town:day-meta', date, patch),
  review: (date, run = false) => ipcRenderer.invoke('town:review', date, run),
  doodleCopy: data => ipcRenderer.send('town:doodle-copy', data),
  doodlePaste: data => ipcRenderer.invoke('town:doodle-paste', data),
  doodleTemplate: data => ipcRenderer.invoke('town:doodle-template', data),
  // 来信：读一摞（含本机读过的记号）；打开过一封就记成读过。
  letters: () => ipcRenderer.invoke('town:letters'),
  letterRead: key => ipcRenderer.invoke('town:letter-read', key),
  openOriginal: data => ipcRenderer.invoke('town:open-original', data),
  reuseHistory: data => ipcRenderer.invoke('town:reuse-history', data),
  composition: data => ipcRenderer.send('town:composition', data),
  feel: () => ipcRenderer.invoke('town:feel'),
  // 图片经主进程上传，成功后拿回正式引用与原图数据；页面不接触主机地址。
  uploadImage: data => ipcRenderer.invoke('town:upload-image', data),
  readImage: (assetId, noteId, srcRev) => ipcRenderer.invoke('town:read-image', assetId, noteId, srcRev),
  sticker: data => ipcRenderer.invoke('town:sticker', data),
  onSketchSticker: fn => ipcRenderer.on('town:sketch-sticker', (_event, data) => fn(data)),
  sketchImageIn: data => ipcRenderer.invoke('town:sketch-image-in', data),
  sketchImageOut: data => ipcRenderer.invoke('town:sketch-image-out', data),
  offerPhoto: data => ipcRenderer.invoke('town:offer-photo', data),
  onSketchPhoto: fn => ipcRenderer.on('town:sketch-photo', (_event, data) => fn(data)),
  // 原图框里的「洗一张出来」：主进程弹另存为、写文件。
  saveImage: id => ipcRenderer.invoke('town:save-image', id),
  exportSketch: (id, body, locale) => ipcRenderer.invoke('town:export-sketch', id, body, locale),
  onSketchProgress: fn => ipcRenderer.on('town:sketch-progress', (_event, data) => fn(data)),
  onState: fn => ipcRenderer.on('town:state', (_event, data) => fn(data)),
  onFocus: fn => ipcRenderer.on('town:focus', (_event, id) => fn(id)),
  onNotice: fn => ipcRenderer.on('town:notice', (_event, message) => fn(message)),
  // 小镇窗口进出：打开时从小熊这里长出来、收起时缩回小熊。
  onMotion: fn => {
    motionListener = fn;
    if (!pendingMotion) return;
    const data = pendingMotion;
    pendingMotion = undefined;
    fn(data);
  },
  // 顶栏的新版包裹：下载进度、下好了点开才装。
  updateStatus: () => ipcRenderer.invoke('town:update-status'),
  onUpdate: fn => ipcRenderer.on('town:update', (_event, status) => fn(status)),
  installUpdate: () => ipcRenderer.invoke('town:update-install'),
  onFlushRequest: fn => ipcRenderer.on('town:flush-request', (_event, token, id, forUpgrade) => fn(token, id, forUpgrade)),
  flushReady: (token, ready) => ipcRenderer.send('town:flush-ready', token, ready),
});

// 仅转发语言代码，不暴露主进程事件和设置写权限。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
