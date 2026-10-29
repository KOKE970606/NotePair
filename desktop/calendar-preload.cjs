const { contextBridge, ipcRenderer } = require('electron');

// 日历浮层只拿到关闭能力；它不写日记、不控制信纸窗口。
contextBridge.exposeInMainWorld('doubearCalendar', {
  close: () => ipcRenderer.send('calendar:close'),
});
