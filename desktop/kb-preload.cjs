// 知识库窗口的预加载：只给这几样，通道名写死；页面拿不到主机地址、凭据和别的窗口的通道。
const { contextBridge, ipcRenderer } = require('electron');

// 仅回应本窗第一次显示，不给页面暴露通道。第二帧到来时正文或等待纸面已有一次绘制机会。
const paperParsed = new Promise(resolve => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
ipcRenderer.once('paper:present', async () => {
  await paperParsed;
  requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('paper:present')));
});

contextBridge.exposeInMainWorld('doubearKb', {
  // 问主机：只认 /api/notes/kb/ 这一组，主进程和存储层各再查一遍。
  call: (method, path, body) => ipcRenderer.invoke('kb:call', { method, path, body }),
  // 「原文」：小镇翻到那一天，选中那张原件（整理卡里「想记住」的那条就翻开那天的整理卡）。
  original: data => ipcRenderer.send('kb:original', data),
  // 复制汇总：主进程写进剪贴板。
  copy: text => ipcRenderer.send('kb:copy', text),
  // 只传顶栏抓点，窗口位置由主进程按鼠标所在屏幕算。
  drag: (x, y) => ipcRenderer.send('kb:drag', x, y),
  toggleMaximize: () => ipcRenderer.send('kb:toggle-maximize'),
  // 小熊头：收回这个窗口。
  close: () => ipcRenderer.send('kb:close'),
  // 撕掉的手感（纸屑留多久）和小镇同一份。
  feel: () => ipcRenderer.invoke('town:feel'),
});

// 仅转发语言代码，不暴露主进程事件和设置写权限。
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: ipcRenderer.sendSync('language:get'),
  onChange: update => { ipcRenderer.on('language:changed', (_, locale) => update(locale)); },
});
