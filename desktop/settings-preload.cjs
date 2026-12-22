// 隔离设置页只向页面暴露语言。窗口动作直接绑定本窗按钮。
const { contextBridge, ipcRenderer } = require('electron');
let latest = ipcRenderer.sendSync('language:get');
let listener;
// language.js 比词包先加载，等页面注册完所有词条再推送期间收到的变化。
let ready = false;
window.addEventListener('DOMContentLoaded', () => {
  const controls = document.getElementById('settingsControls');
  if (controls) {
    for (const action of ['minimize', 'size', 'close']) {
      controls.querySelector('[data-window="' + action + '"]').addEventListener('click', event => {
        if (event.isTrusted) ipcRenderer.send('settings:window', action);
      });
    }
    document.documentElement.classList.add('settings-window');
    controls.hidden = false;
  }
  ready = true;
  if (listener) listener(latest);
}, { once: true });
ipcRenderer.on('language:changed', (_, locale) => {
  latest = locale;
  if (ready && listener) listener(locale);
});
contextBridge.exposeInMainWorld('notePairLocale', {
  initial: latest,
  onChange(update) {
    listener = update;
    if (ready) update(latest);
  },
});
