// 桌面更新：向主机要已签名的安装包，校验序号、大小、哈希和签名后才交给外部安装程序。
// 没有弹窗；窗口藏着也可以先下载。保存没完成时不动。
const { app, ipcMain, net } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawnSync } = require('node:child_process');

function cmpVersion(a, b) {
  const pa = String(a).split('.').map((n) => Number(n) || 0);
  const pb = String(b).split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 更新状态写不了就下次再来 */
  }
}

function fileHash(file) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', () => resolve(''));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function signatureOk(file, pinnedCert) {
  return new Promise((resolve) => {
    const escaped = file.replace(/'/g, "''");
    const pinned = String(pinnedCert || '').replace(/'/g, "''");
    const script =
      `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'; ` +
      `if (-not $s.SignerCertificate) { exit 3 }; ` +
      `if ($s.Status -eq 'HashMismatch' -or $s.Status -eq 'NotSigned') { exit 4 }; ` +
      `$der = [Convert]::ToBase64String($s.SignerCertificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)); ` +
      `if ($der -ne '${pinned}') { exit 5 }`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 20_000 },
      (err) => resolve(!err),
    );
  });
}

function manifestSignatureOk(text, signatureBase64, pinnedCert) {
  try {
    const cert = new crypto.X509Certificate(Buffer.from(pinnedCert, 'base64'));
    const signature = Buffer.from(signatureBase64, 'base64');
    return crypto.verify(
      'sha256',
      Buffer.from(text, 'utf8'),
      { key: cert.publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      signature,
    );
  } catch {
    return false;
  }
}

function createUpdater(opts) {
  const serverUrl = String(opts.serverUrl || '').replace(/\/+$/, '');
  const pinnedCert = String(opts.pinnedCert || '');
  const getWorkWindow = opts.getWorkWindow;
  const quitForUpdate = opts.quitForUpdate;

  const userData = app.getPath('userData');
  const stateFile = path.join(userData, 'update-state.json');
  const updatesDir = path.join(userData, 'updates');
  let state = readJson(stateFile, { sequence: 0, pendingVersion: '', pendingSequence: 0 });
  let busy = false;
  let started = false;

  const saveState = () => writeJson(stateFile, state);

  function settle() {
    if (!state.pendingVersion) return;
    if (cmpVersion(app.getVersion(), state.pendingVersion) >= 0) {
      state.sequence = Number(state.pendingSequence) || state.sequence;
      state.pendingVersion = '';
      state.pendingSequence = 0;
      saveState();
    }
  }

  async function fetchManifest() {
    if (!serverUrl || !pinnedCert) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${serverUrl}/desktop/latest.json`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const text = await res.text();
      const sigRes = await fetch(`${serverUrl}/desktop/latest.json.sig`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!sigRes.ok) return null;
      const signature = (await sigRes.text()).trim();
      if (!manifestSignatureOk(text, signature, pinnedCert)) return null;
      const m = JSON.parse(text);
      const version = String(m?.version || '');
      const file = String(m?.file || '');
      if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
      if (!file || path.basename(file) !== file || file.includes('..')) return null;
      if (!Number.isFinite(Number(m.sequence)) || Number(m.sequence) < 1) return null;
      if (!Number.isFinite(Number(m.size)) || Number(m.size) <= 0) return null;
      if (!/^[a-f0-9]{64}$/i.test(String(m.sha256 || ''))) return null;
      return {
        version,
        sequence: Number(m.sequence),
        file,
        size: Number(m.size),
        sha256: String(m.sha256).toLowerCase(),
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function validFile(file, manifest) {
    try {
      const st = await fsp.stat(file);
      if (st.size !== manifest.size) return false;
      if ((await fileHash(file)) !== manifest.sha256) return false;
      return await signatureOk(file, pinnedCert);
    } catch {
      return false;
    }
  }

  async function download(manifest) {
    await fsp.mkdir(updatesDir, { recursive: true });
    const target = path.join(updatesDir, `${manifest.version}-${manifest.file}`);
    if (await validFile(target, manifest)) return target;

    const part = `${target}.part`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const res = await fetch(`${serverUrl}/desktop/${encodeURIComponent(manifest.file)}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== manifest.size) return null;
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (hash !== manifest.sha256) return null;
      await fsp.writeFile(part, buf);
      if (!(await signatureOk(part, pinnedCert))) {
        await fsp.rm(part, { force: true });
        return null;
      }
      await fsp.rename(part, target);
      return target;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 问页面：现在能不能退出安装。页面保存成功才回 true。 */
  function askReady() {
    const extra = opts.prepareForUpdate;
    const win = getWorkWindow();
    const fromWindow = !win || win.isDestroyed() || win.webContents.isLoading()
      ? Promise.resolve(!win || win.isDestroyed())
      : new Promise((resolve) => {
          let done = false;
          const finish = (value) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            ipcMain.removeListener('update:ready', onReady);
            resolve(value);
          };
          const onReady = (event, ok) => {
            if (event.sender === win.webContents) finish(ok === true);
          };
          const timer = setTimeout(() => finish(false), 10_000);
          ipcMain.on('update:ready', onReady);
          win.webContents.send('update:before');
        });
    const fromMain = typeof extra === 'function'
      ? Promise.resolve()
          .then(() => extra())
          .then((ok) => ok !== false)
          .catch(() => false)
      : Promise.resolve(true);
    // 两边都要保存成功：网页正文与正式便利贴窗口都要算进来。
    return Promise.all([fromWindow, fromMain]).then(([a, b]) => a && b);
  }

  function launchInstaller(file) {
    // 用 WMI 在豆豆熊进程之外启动助手：等程序完全退出后再静默安装。
    const script = path.join(__dirname, 'install-update.ps1');
    const installedExe = /DouBear\.exe$/i.test(process.execPath) ? process.execPath : '';
    const commandLine =
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}" -Installer "${file}"` +
      (installedExe ? ` -AppExe "${installedExe}"` : '');
    const ps = `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${commandLine.replace(/'/g, "''")}' } | Out-Null`;
    try {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        timeout: 15000,
      });
      if (r.status !== 0) return false;
    } catch {
      return false;
    }
    setTimeout(() => quitForUpdate(), 400);
    return true;
  }

  async function checkNow() {
    if (busy || !serverUrl || !pinnedCert) return;
    busy = true;
    try {
      settle();
      const manifest = await fetchManifest();
      if (!manifest) return;
      if (cmpVersion(manifest.version, app.getVersion()) <= 0) return;
      if (manifest.sequence <= Number(state.sequence || 0)) return;
      const file = await download(manifest);
      if (!file) return;
      if (!(await askReady())) return; // 还有没保存的字：这轮不装，下次再试
      state.pendingVersion = manifest.version;
      state.pendingSequence = manifest.sequence;
      saveState();
      launchInstaller(file);
    } catch {
      /* 失败就留在当前版本 */
    } finally {
      busy = false;
    }
  }

  function start() {
    if (started) return;
    started = true;
    settle();
    setTimeout(() => void checkNow(), 5000);
    setInterval(() => void checkNow(), 10 * 60 * 1000);
    // 断线恢复：网络从断开变回在线时再查一次
    let wasOnline = net.isOnline();
    setInterval(() => {
      const now = net.isOnline();
      if (now && !wasOnline) void checkNow();
      wasOnline = now;
    }, 15_000);
  }

  return { start, checkNow };
}

module.exports = { createUpdater };
