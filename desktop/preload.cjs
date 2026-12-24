const { contextBridge, ipcRenderer } = require('electron');

// 桌宠只读设备语言，切换时保留正在播放的动作与包裹进度。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});

contextBridge.exposeInMainWorld('doubear', {
  toggle: () => ipcRenderer.send('pet:toggle'),
  quit: () => ipcRenderer.send('pet:quit'),
  menu: () => ipcRenderer.send('pet:menu'),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  // 松手：fling 是松手那一刻的速度（像素 / 毫秒），给了就顺着甩出去。
  dragEnd: fling => ipcRenderer.send('pet:drag-end', fling ? { vx: Number(fling.vx), vy: Number(fling.vy) } : null),
  noteStart: from => ipcRenderer.send('pet:note-start', from),
  noteEnd: () => ipcRenderer.send('pet:note-end'),
  select: value => ipcRenderer.send('pet:selection', value),
  onCueColor: fn => ipcRenderer.on('pet:cue-color', (_event, color) => fn(color)),
  feel: () => ipcRenderer.invoke('pet:feel'),
  onReact: fn => ipcRenderer.on('pet:react', (_event, kind, value) => fn(kind, value)),
  onClearSelection: fn => ipcRenderer.on('pet:clear-selection', () => fn()),
  // 键盘和鼠标：今天按了多少下，和每一下的手感（tick 轻颤 / nod 点头）。
  keysStatus: () => ipcRenderer.invoke('pet:keys-status'),
  onKeys: fn => ipcRenderer.on('pet:keys', (_event, press) => fn(press)),
  // 新版的包裹：下载进度、下好了点开才装、刚换上新版的标签。
  updateStatus: () => ipcRenderer.invoke('pet:update-status'),
  parcelTip: data => ipcRenderer.send('pet:parcel-tip', data),
  onUpdate: fn => ipcRenderer.on('pet:update', (_event, status) => fn(status)),
  installUpdate: () => ipcRenderer.invoke('pet:update-install'),
});
