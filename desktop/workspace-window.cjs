// 主机网页窗口的外壳：现在只用来登录，页面负责登录表单，主进程只处理窗口动作。
function workspaceOptions(preload, area) {
  return {
    width: Math.min(568, area.width),
    height: Math.min(940, area.height, Math.max(640, Math.round(area.height * 0.86))),
    minWidth: Math.min(420, area.width),
    minHeight: Math.min(640, area.height),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    maximizable: false,
    fullscreenable: false,
    title: '豆豆小镇',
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

function workspaceErrorPage(url, message, code) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  return `<!doctype html><meta charset="utf-8"><title>豆豆小镇 · 暂时连不上</title>
    <style>html{height:100%;background:transparent}body{box-sizing:border-box;height:calc(100% - 32px);margin:16px 24px;padding:48px 28px;background:#fbf8ef;color:#755940;box-shadow:0 3px 10px #503c282b;font:16px/1.8 'Microsoft YaHei',sans-serif;display:grid;place-content:center;text-align:center}header{position:absolute;inset:16px 90px auto 24px;height:32px;-webkit-app-region:drag}button{position:absolute;right:32px;top:24px;background:none;border:0;color:#967d60;font-size:24px;cursor:pointer}h2{font-size:20px;font-weight:400}a{color:#8a6a52}small{color:#9b8a72}</style>
    <header></header><button aria-label="收起信纸" title="收起信纸" onclick="window.doubearDesktop?.hide()">×</button>
    <h2>暂时连不上豆豆小镇</h2><p>正在找：${escape(url)}</p><small>${escape(message)} (${escape(code)})</small><p><a href="${escape(url)}">重新连接</a></p>`;
}

module.exports = { workspaceOptions, registerWorkspaceControls, workspaceErrorPage };
