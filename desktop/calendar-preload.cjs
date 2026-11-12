const { contextBridge, ipcRenderer } = require('electron');

// 日历浮层只请求关闭或切换到所选日期。
contextBridge.exposeInMainWorld('doubearCalendar', {
  close: () => ipcRenderer.send('calendar:close'),
  selectDate: date => ipcRenderer.send('calendar:select-date', date),
});
