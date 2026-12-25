// 公开安装包使用独立的目录和进程。本机服务与桌面端只在本次运行期间互认。
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { writeTextSync } = require('./atomic-file.cjs');

function hostAddress(input) {
  try {
    const u = new URL(String(input).trim());
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password ||
        u.pathname !== '/' || u.search || u.hash) return null;
    return u.origin;
  } catch { return null; }
}

function startSolo({ runtime, base, root, onLost, nativeImage, folderSync }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_SOLO: '1', DOUBEAR_ADMIN_ACCESS: 'local' };
    env.DOUBEAR_CODEX_PREVIEW = nativeImage ? '1' : '0';
    // Windows 环境变量不区分大小写。只接受主进程明确授予的能力。
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'DOUBEAR_FOLDER_SYNC') delete env[key];
    if (folderSync === true && nativeImage) env.DOUBEAR_FOLDER_SYNC = '1';
    for (const k of ['NODE_OPTIONS', 'NODE_PATH', 'DOUBEAR_MODEL_SETTINGS_ROOT', 'DOUBEAR_SERVER_URL',
      'DOUBEAR_CHECK_TOOLS', 'DOUBEAR_TICK_MS', 'DOUBEAR_AUTO_BACKUP', 'DOUBEAR_LETTER_DRAFTS', 'DOUBEAR_TIMEZONE']) delete env[k];
    const child = spawn(runtime, [path.join(base, 'services', 'doubear', 'src', 'server.ts')], {
      cwd: base, windowsHide: true, env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let up = false, stopping = false;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('本机手账启动超时'));
    }, 20000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', () => {
      clearTimeout(timeout);
      if (!up) reject(new Error('本机手账没有打开'));
      else if (!stopping) onLost?.();
    });
    child.once('message', (m) => {
      if (m?.type !== 'ready' || !Number.isInteger(m.port) || m.port < 1 || m.port > 65535 ||
          !/^[a-f0-9]{64}$/.test(m.ticket)) return;
      clearTimeout(timeout);
      up = true;
      // 只在内置主机的私有管道上处理像素，不接收路径、网址或渲染进程的请求。
      if (nativeImage) child.on('message', message => {
        if (stopping || message?.type !== 'codex:preview' || !Number.isSafeInteger(message.id)) return;
        let jpeg = null;
        try { jpeg = require('./pen-photo-scan.cjs').codexPreview(nativeImage, message.data); }
        catch { /* 无法解码就跳过，绝不用原图替代。 */ }
        if (child.connected) child.send({ type: 'codex:jpeg', id: message.id, jpeg }, () => {});
      });
      const url = 'http://127.0.0.1:' + m.port;
      const headers = { 'X-DouBear-Local': m.ticket };
      resolve({
        url,
        backupForUpgrade(version) {
          if (stopping || !child.connected) return Promise.resolve(false);
          return new Promise(done => {
            const id = require('node:crypto').randomBytes(16).toString('hex');
            const cancel = () => finish(false);
            const result = m => {
              if (m?.type === 'upgrade-backup' && m.id === id) finish(m.ok === true);
            };
            const timer = setTimeout(cancel, 5 * 60_000);
            function finish(ok) {
              clearTimeout(timer);
              child.off('exit', cancel);
              child.off('message', result);
              done(ok);
            }
            child.once('exit', cancel);
            child.on('message', result);
            child.send({ type: 'before-upgrade', id, version }, error => { if (error) cancel(); });
          });
        },
        fetch(target, init = {}) {
          if (new URL(target).origin !== url || child.exitCode !== null || stopping) throw new Error('本机手账连接已断开');
          return fetch(target, { ...init, headers: { ...init.headers, ...headers }, redirect: 'error' });
        },
        openSettings({ BrowserWindow, session, locale, onSave }) {
          const ui = require('../assets/looseleaf/language.js').create(locale);
          require('../assets/looseleaf/admin-words.js').register(ui);
          const partition = session.fromPartition('personal-settings', { cache: false });
          partition.webRequest.onCompleted(details => {
            if (details.url === url + '/api/admin/personal-model' && details.statusCode === 200) void onSave();
          });
          partition.webRequest.onBeforeSendHeaders((request, next) => {
            const target = new URL(request.url);
            if (target.origin !== url || target.pathname === '/api/admin/folder-sync' ||
                child.exitCode !== null || stopping) return next({ cancel: true });
            next({ requestHeaders: { ...request.requestHeaders, ...headers } });
          });
          const win = new BrowserWindow({
            title: ui.t('admin.settingsTitle'), width: 1060, height: 760, minWidth: 360, minHeight: 360,
            frame: false, autoHideMenuBar: true,
            backgroundColor: '#fbf8ef', webPreferences: {
              preload: path.join(__dirname, 'settings-preload.cjs'),
              session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
            },
          });
          // 只监听这扇设置窗口，不接收来自其他窗口或内嵌页面的指令。
          const contents = win.webContents;
          contents.ipc.on('settings:window', (event, action) => {
            if (win.isDestroyed() || event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
            if (action === 'minimize') win.minimize();
            if (action === 'size') win.isMaximized() ? win.unmaximize() : win.maximize();
            if (action === 'close') win.close();
          });
          win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          win.webContents.on('will-navigate', e => e.preventDefault());
          void win.loadURL(url + '/admin#model');
          return win;
        },
        async stop() {
          stopping = true;
          if (child.exitCode !== null || child.signalCode) return false;
          return new Promise(done => {
            const timer = setTimeout(() => child.kill(), 4500);
            child.once('exit', code => { clearTimeout(timer); done(code === 0); });
            if (child.connected) child.disconnect();
          });
        },
      });
    });
  });
}

// 仅允许本地地址输入页传回选择，连接测试不发送账号和会话。
function selectHost({ BrowserWindow, ipcMain, directory, force = false }) {
  const file = path.join(directory, 'host.txt');
  let saved;
  try { saved = hostAddress(fs.readFileSync(file, 'utf8')); } catch {}
  if (saved && !force) return Promise.resolve(saved);
  return new Promise(resolve => {
    const win = new BrowserWindow({
      // 加载期间只显示产品名，随后由连接页的 auth.connectTitle 跟随设备语言。
      title: 'NotePair', width: 520, height: 462, resizable: false, autoHideMenuBar: true,
      backgroundColor: '#fbf8ef', webPreferences: { preload: path.join(__dirname, 'connect-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    const fromPage = e => !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
    ipcMain.handle('connect:save', async (e, value) => {
      if (!fromPage(e)) return;
      const url = hostAddress(value);
      if (!url) return '填入完整的主机地址，不带路径、账号或密码。';
      try {
        const reply = await fetch(url + '/api/auth/status', { signal: AbortSignal.timeout(6000), redirect: 'error' });
        if (!reply.ok || typeof (await reply.json()).hasUsers !== 'boolean') throw new Error();
      } catch { return '没连上这台主机。看看地址和端口，确认主机已经启动。'; }
      if (!fromPage(e)) return;
      try { writeTextSync(file, url + '\n'); } catch { return '没存下地址，检查一下文件夹权限。'; }
      resolve(url);
      win.close();
    });
    win.on('closed', () => { ipcMain.removeHandler('connect:save'); resolve(null); });
    void win.loadFile(path.join(__dirname, 'connect.html'), { query: { host: saved || 'http://127.0.0.1:16831' } });
  });
}

module.exports = { hostAddress, startSolo, selectHost };
