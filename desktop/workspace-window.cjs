// 主机网页窗口的外壳：现在只用来登录，页面负责登录表单，主进程只处理窗口动作。
function workspaceOptions(preload, area) {
  return {
    width: Math.min(360, area.width),
    height: Math.min(464, area.height),
    minWidth: Math.min(300, area.width),
    minHeight: Math.min(360, area.height),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    maximizable: false,
    fullscreenable: false,
    title: 'NotePair',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false },
  };
}

function registerWorkspaceControls(ipcMain, getWindow) {
  for (const [channel, action] of [['workspace:hide', 'hide'], ['workspace:minimize', 'minimize']]) {
    ipcMain.on(channel, (event) => {
      const win = getWindow();
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
      if (event.senderFrame !== win.webContents.mainFrame) return;
      win[action]();
    });
  }
}

// 失败页是 data: 文档，不能加载本地词包。只带入固定文案和已配置的主机地址。
// 不回显 Chromium 的异常正文、失败页面的路径、查询串或登录凭据。
function workspaceErrorPage(serverUrl, locale) {
  let origin = '';
  try {
    const url = new URL(serverUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') origin = url.origin;
  } catch { /* 配置无效时只显示说明与收起按钮。 */ }
  const words = {};
  for (const initial of ['zh-CN', 'en']) {
    const { text } = require('./language-menu.cjs').languageMenu({ initial });
    words[initial] = {
      title: text('workspaceOffline'), close: text('workspaceClose'), heading: text('workspaceHeading'),
      hint: text(origin ? 'workspaceHint' : 'workspaceInvalid'), retry: text('workspaceRetry'),
    };
  }
  const lang = locale === 'en' ? 'en' : 'zh-CN';
  const first = words[lang];
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
    <title>${first.title}</title>
    <style>html{height:100%;background:transparent}body{box-sizing:border-box;height:calc(100% - 32px);margin:16px 24px;padding:40px 18px 12px;background:#fbf8ef;color:#755940;box-shadow:0 3px 10px #503c282b;font:15px/1.55 'Microsoft YaHei',sans-serif;display:grid;align-content:safe center;text-align:center;overflow:auto;overflow-wrap:anywhere}header{position:absolute;inset:16px 90px auto 24px;height:32px;-webkit-app-region:drag}button{position:absolute;right:32px;top:24px;background:none;border:0;color:#967d60;font-size:24px;cursor:pointer}h2{font-size:19px;font-weight:400;margin:0}a{color:#8a6a52}small{margin-bottom:12px}</style>
    <header></header><button aria-label="${first.close}" title="${first.close}">×</button>
    <h2>${first.heading}</h2><p>${first.hint}</p><small>${origin}</small><a${origin ? ` href="${origin}/"` : ' hidden'}>${first.retry}</a>
    <script>
      const words = ${JSON.stringify(words).replaceAll('<', '\\u003c')};
      const closeButton = document.querySelector('button');
      closeButton.onclick = () => window.doubearDesktop.hide();
      function localize(locale) {
        const lang = locale === 'en' ? 'en' : 'zh-CN';
        const text = words[lang];
        document.documentElement.lang = lang;
        document.title = text.title;
        closeButton.setAttribute('aria-label', text.close);
        closeButton.title = text.close;
        document.querySelector('h2').textContent = text.heading;
        document.querySelector('p').textContent = text.hint;
        document.querySelector('a').textContent = text.retry;
      }
      localize(window.notePairLocale.initial);
      window.notePairLocale.onChange(localize);
    </script></html>`;
}

module.exports = { workspaceOptions, registerWorkspaceControls, workspaceErrorPage };
