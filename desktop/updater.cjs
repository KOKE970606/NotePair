// 桌面更新：向主机要已签名的安装包，校验序号、大小、哈希和签名后才交给外部安装程序。
// 没有弹窗：下载时小熊身边一个包裹、底下一道铅笔进度线；下好了可以点开包裹马上装，
// 不点的话：离开键盘鼠标一会儿就自己装上、重新打开（见 update-when.cjs），退出时也顺手装。
// 旧版配不上主机（清单里的 forceUpdateBelow）时下好就装。保存没完成时不动；装不上就照旧能用，过一会儿再试。
const { app, ipcMain, net } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawnSync } = require('node:child_process');
const { writeTextSync } = require('./atomic-file.cjs');
const { autoWaitSeconds, retryAfterMs } = require('./update-when.cjs');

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
    writeTextSync(file, `${JSON.stringify(value, null, 2)}\n`);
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
  const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
  // 安装小助手的小窗放在小熊原来的位置；拿不到就放屏幕右下角。
  const petBounds = typeof opts.petBounds === 'function' ? opts.petBounds : () => null;
  // 自动装：多久没碰键盘鼠标（秒）；小镇、知识库是不是在最前面。
  const idleSeconds = typeof opts.idleSeconds === 'function' ? opts.idleSeconds : () => 0;
  const inFront = typeof opts.inFront === 'function' ? opts.inFront : () => false;
  let startedAt = Date.now();
  let autoAfter = 0;
  let state = readJson(stateFile, { sequence: 0, pendingVersion: '', pendingSequence: 0 });
  let busy = false;
  let started = false;
  let lastCheck = {};
  // 下好、核对过、等用户点包裹的那一版。
  let ready = null;
  let installing = false;
  // idle / downloading（progress 0–1）/ ready / installing / retry / updated（刚换上新版）
  let status = { phase: 'idle' };

  const saveState = () => writeJson(stateFile, state);
  function setStatus(next) {
    status = next;
    try { onStatus(status); } catch { /* 显示不了不影响更新 */ }
  }
  const readyStatus = (reason = 'idle') => ready
    ? { phase: 'ready', version: ready.manifest.version, detail: { stage: 'waiting', reason } }
    : { phase: 'idle' };

  function settle() {
    if (!state.pendingVersion) return;
    if (cmpVersion(app.getVersion(), state.pendingVersion) >= 0) {
      state.sequence = Number(state.pendingSequence) || state.sequence;
      state.pendingVersion = '';
      state.pendingSequence = 0;
      saveState();
      // 刚换上新版：小熊身边的标签留 3 秒再撕掉。
      setStatus({ phase: 'updated', version: app.getVersion() });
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
      lastCheck.reason = 'verify';
      if (!manifestSignatureOk(text, signature, pinnedCert)) return null;
      const m = JSON.parse(text);
      const version = String(m?.version || '');
      const file = String(m?.file || '');
      if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
      if (!file || path.basename(file) !== file || file.includes('..')) return null;
      if (!Number.isFinite(Number(m.sequence)) || Number(m.sequence) < 1) return null;
      if (!Number.isFinite(Number(m.size)) || Number(m.size) <= 0) return null;
      if (!/^[a-f0-9]{64}$/i.test(String(m.sha256 || ''))) return null;
      // 低于这个版本的旧版配不上主机了，要马上换（发布时写在 desktop/package.json 的 forceUpdateBelow）。
      const below = String(m.forceUpdateBelow || '');
      return {
        forceUpdateBelow: /^\d+\.\d+\.\d+$/.test(below) ? below : '',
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
    const start = Date.now();
    // 只认自用主机。与官方包裹使用同样的展示单位，不向公共线路发送探测。
    function report(bytes, stage = 'download') {
      const elapsed = Date.now() - start;
      const speed = elapsed >= 500 && bytes && stage === 'download' ? bytes * 1000 / elapsed : 0;
      setStatus({ phase: 'downloading', version: manifest.version, progress: bytes / manifest.size,
        detail: { stage, bytes, total: manifest.size, source: 'private',
          ...(speed ? { speed: Math.ceil(speed), eta: Math.ceil((manifest.size - bytes) / speed) } : {}) } });
    }
    try {
      report(0);
      const res = await fetch(`${serverUrl}/desktop/${encodeURIComponent(manifest.file)}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok || !res.body) return null;
      // 边下边报进度：小熊身边的包裹底下那道铅笔线跟着长。
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      let told = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        got += value.byteLength;
        if (got > manifest.size) {
          lastCheck.reason = 'verify';
          controller.abort();
          return null;
        }
        if (got < manifest.size && Date.now() - told > 250) {
          told = Date.now();
          report(got);
        }
      }
      report(got, 'verifying');
      lastCheck.reason = 'verify';
      const buf = Buffer.concat(chunks);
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
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOSPC', 'EROFS'].includes(error.code)) lastCheck.reason = 'disk';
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

  /**
   * 用 WMI 在手账熊进程之外启动安装小助手：它先在小熊的位置摆出一个晃着的包裹和一道进度线，
   * 等程序完全退出后静默安装；relaunch 时装完再把手账熊打开。
   * 小助手的小窗摆出来以后才返回，小熊消失和包裹出现之间不留空档（最多等 6 秒）。
   */
  async function launchInstaller(file, relaunch) {
    const script = path.join(__dirname, 'install-update.ps1');
    const installedExe = /DouBear\.exe$/i.test(process.execPath) ? process.execPath : '';
    const marker = path.join(updatesDir, 'helper-shown');
    try { fs.rmSync(marker, { force: true }); } catch { /* 没有就算了 */ }
    const at = petBounds();
    const place = at && [at.x, at.y, at.width].every(Number.isFinite)
      ? ` -X ${Math.round(at.x)} -Y ${Math.round(at.y)} -Size ${Math.round(at.width)}`
      : '';
    const commandLine =
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}" -Installer "${file}"` +
      ` -Shown "${marker}" -Timing "${path.join(updatesDir, 'install-seconds.txt')}"${place}` +
      (relaunch && installedExe ? ` -AppExe "${installedExe}"` : '');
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
    for (let i = 0; i < 60 && !fs.existsSync(marker); i++) await new Promise((done) => setTimeout(done, 100));
    return true;
  }

  async function checkNow() {
    if (busy || installing || !serverUrl || !pinnedCert) return;
    busy = true;
    lastCheck = { reason: 'network' };
    const failed = () => {
      if (installing) return;
      if (ready) setStatus(readyStatus());
      else if (lastCheck.version || status.phase === 'retry') setStatus({ phase: 'retry',
        version: lastCheck.version || status.version, detail: { stage: 'retry', reason: lastCheck.reason } });
    };
    try {
      settle();
      const manifest = await fetchManifest();
      lastCheck.at = Date.now();
      if (!manifest) return failed();
      lastCheck.reason = null;
      if (cmpVersion(manifest.version, app.getVersion()) <= 0 || manifest.sequence <= Number(state.sequence || 0)) {
        if (status.phase === 'retry') setStatus({ phase: 'idle' });
        return;
      }
      lastCheck.version = manifest.version;
      if (ready && ready.manifest.sequence >= manifest.sequence) return;
      if (installing) return;
      lastCheck.reason = 'network';
      const file = await download(manifest);
      if (installing) return;
      if (!file) return failed();
      lastCheck.reason = null;
      // 下好了不再自己退出：小熊身边出现包裹，等用户点开；不点就等退出时顺手装。
      ready = { file, manifest, forced: !!manifest.forceUpdateBelow && cmpVersion(app.getVersion(), manifest.forceUpdateBelow) < 0 };
      setStatus(readyStatus());
      tryAutoInstall();
    } catch (error) {
      lastCheck.reason = ['EPERM', 'EACCES', 'ENOSPC', 'EROFS'].includes(error.code) ? 'disk' : 'network';
      failed();
    } finally {
      busy = false;
    }
  }

  function remember(manifest) {
    state.pendingVersion = manifest.version;
    state.pendingSequence = manifest.sequence;
    saveState();
  }

  /** 用户点开包裹：保存好了才退出安装，装完重新打开。没保存好就还是包裹，回 false。 */
  async function install() {
    if (!ready || installing) return false;
    installing = true;
    setStatus({ phase: 'installing', version: ready.manifest.version, detail: { stage: 'saving' } });
    try {
      const saved = await askReady();
      if (saved) setStatus({ phase: 'installing', version: ready.manifest.version, detail: { stage: 'installing' } });
      if (!saved || !(await launchInstaller(ready.file, true))) {
        installing = false;
        setStatus(readyStatus(saved ? 'install' : 'editing'));
        return false;
      }
      remember(ready.manifest);
      quitForUpdate();
      return true;
    } catch {
      installing = false;
      setStatus(readyStatus('install'));
      return false;
    }
  }

  /** 下好了、你又离开了一会儿（或旧版配不上主机），就自己装；没装成照旧能用，隔一会儿再试。 */
  function tryAutoInstall() {
    if (!ready || installing || busy && status.phase === 'downloading' || Date.now() < autoAfter) return;
    const wait = autoWaitSeconds({ forced: ready.forced, sinceStartMs: Date.now() - startedAt, front: !!inFront() });
    let idle = 0;
    try { idle = Number(idleSeconds()) || 0; } catch { return; }
    if (idle < wait) return;
    const forced = ready.forced;
    void install().then((ok) => { if (!ok) autoAfter = Date.now() + retryAfterMs(forced); });
  }

  /** 退出手账熊时顺手装上（已经保存完才会调到这里）；装完不重新打开。 */
  async function installOnQuit() {
    if (!ready || installing) return;
    installing = true;
    if (await launchInstaller(ready.file, false)) remember(ready.manifest);
  }

  function start() {
    if (started) return;
    started = true;
    startedAt = Date.now();
    settle();
    setTimeout(() => void checkNow(), 5000);
    setInterval(tryAutoInstall, 15_000);
    setInterval(() => void checkNow(), 10 * 60 * 1000);
    // 断线恢复：网络从断开变回在线时再查一次
    let wasOnline = net.isOnline();
    setInterval(() => {
      const now = net.isOnline();
      if (now && !wasOnline) void checkNow();
      wasOnline = now;
    }, 15_000);
  }

  return { start, checkNow, manualCheck: checkNow, install, installOnQuit, status: () => status,
    inspection: () => ({ ...lastCheck, started, enabled: true, busy: busy || installing,
      unavailable: !serverUrl || !pinnedCert }) };
}

module.exports = { createUpdater };
