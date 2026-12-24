// 官方安装包、主机和独立安装助手共用。公钥来自已安装程序，绝不采用下载内容指定的公钥或地址。
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const names = Object.freeze({
  solo: 'DouBear-Solo-win-x64.exe',
  client: 'DouBear-Client-win-x64.exe',
  host: 'DouBear-Host-win-x64.zip',
});
const manifestName = 'NotePair-update.json';
const repo = 'BearDouDou/NotePair';
const releases = {
  github: 'https://github.com/' + repo + '/releases/',
  cnb: 'https://cnb.cool/' + repo + '/-/releases/',
};
const redirectHosts = {
  github: ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
  cnb: ['cnb.cool', 'asset.cnb.cool'],
};
const api = 'https://api.github.com/repos/' + repo + '/releases';
const maxManifest = 64 * 1024;
const timeoutMs = 20_000;
// 下载偏好只在内存中保留，签名清单及磁盘缓存仍与 0.7.0 完全兼容。
const preferred = new WeakMap();
function invalid(message) {
  return Object.assign(new Error(message), { code: 'ERR_UPDATE_VERIFY' });
}
function check(ok, message = '更新清单格式不对。') {
  if (!ok) throw invalid(message);
}
function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function stable(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value)
    && value.split('.').every(n => Number(n) <= 65535);
}
function compareVersions(a, b) {
  check(stable(a) && stable(b), '更新版本号不合法。');
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  return Math.sign(x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
}
function validateIdentity(identity) {
  check(exact(identity, ['channel', 'publicKey']) && ['stable', 'acceptance'].includes(identity.channel) &&
    typeof identity.publicKey === 'string' && identity.publicKey.length === 60, '官方更新来源无效。');
  const key = crypto.createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(identity.publicKey, 'base64') });
  check(key.asymmetricKeyType === 'ed25519' &&
    key.export({ format: 'der', type: 'spki' }).toString('base64') === identity.publicKey, '官方公钥无效。');
  return key;
}
function officialSource(identity) {
  validateIdentity(identity);
  return 'official-' + identity.channel + '-' + crypto.createHash('sha256').update(identity.publicKey).digest('hex');
}
function validateNotes(notes) {
  check(exact(notes, ['zh', 'en']) && Object.values(notes).every(text => typeof text === 'string' &&
    text.trim() && text.length <= 3000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)), '需要完整的中英文更新说明。');
  return notes;
}
function verifyManifest(identity, envelope) {
  const key = validateIdentity(identity);
  check(exact(envelope, ['signed', 'signature']) && typeof envelope.signature === 'string' &&
    envelope.signature.length === 88 && Buffer.byteLength(JSON.stringify(envelope)) <= maxManifest);
  const { signed, signature } = envelope;
  const sig = Buffer.from(signature, 'base64');
  check(sig.length === 64 && sig.toString('base64') === signature &&
    crypto.verify(null, Buffer.from(JSON.stringify(signed)), key, sig), '官方更新签名无效。');
  check(exact(signed, ['schema', 'channel', 'version', 'platform', 'arch', 'notes', 'files']) &&
    signed.schema === 1 && signed.channel === identity.channel && stable(signed.version) &&
    signed.platform === 'win32' && signed.arch === 'x64', '版本、平台或渠道不符。');
  validateNotes(signed.notes);
  check(exact(signed.files, Object.keys(names)));
  for (const [kind, name] of Object.entries(names)) {
    const f = signed.files[kind];
    check(exact(f, ['name', 'size', 'sha256']) && f.name === name &&
      Number.isSafeInteger(f.size) && f.size > 0 && f.size <= 0x7fffffff &&
      typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256), '更新附件类型、大小或摘要无效。');
  }
  return signed;
}
function fileInfo(identity, envelope, kind) {
  check(Object.hasOwn(names, kind), '安装包类型不符。');
  return verifyManifest(identity, envelope).files[kind];
}
async function verifyFile(identity, envelope, kind, file) {
  const spec = fileInfo(identity, envelope, kind);
  const stat = await fs.lstat(file);
  check(stat.isFile() && stat.size === spec.size, '更新文件类型或大小不符。');
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  check(hash.digest('hex') === spec.sha256, '更新文件摘要不符。');
  return file;
}
function tagPrefix({ channel }) { return channel === 'stable' ? 'v' : 'np-check-v'; }
function hostOrigin(host) {
  const u = new URL(host);
  check(['http:', 'https:'].includes(u.protocol) && !u.username && !u.password &&
    u.pathname === '/' && !u.search && !u.hash, '自部署主机地址有误。');
  return u.origin + '/api/official-update/';
}

// 发行复核和应用共用同一套直链与跳转白名单。无版本号时只取最新正式版。
function stableAsset(source, version, name) {
  check(Object.hasOwn(releases, source) && (version === undefined || stable(version)) &&
    typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(name), '更新附件地址无效。');
  return releases[source] + (version ? 'download/v' + version + '/' : 'latest/download/') + name;
}
function redirectTarget(source, url, location) {
  const next = new URL(location, url);
  check(Object.hasOwn(redirectHosts, source) && next.protocol === 'https:' && !next.port &&
    !next.username && !next.password && redirectHosts[source].includes(next.hostname), '不接受此更新下载地址。');
  return next.href;
}
function sources(identity, host, envelope) {
  if (host !== undefined) return ['host'];
  if (identity.channel === 'acceptance') return ['github'];
  return preferred.get(envelope) === 'cnb' ? ['cnb', 'github'] : ['github', 'cnb'];
}
function verified(opts, source, version, kind) {
  // 记录实际验证通过的来源，不传递下载网址、临时凭据或手账内容。记录失败不妨碍更新。
  try { opts.onVerified?.({ source, version, kind }); } catch {}
}
function withSignal(signal, timeout) {
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// 不复用日记会话，不发 Cookie、账号或设备编号。内网端点不得重定向到其他主机。
async function request(url, { fetchImpl = fetch, signal, source }, { large = false, optional = false, sample = 0 } = {}) {
  for (let i = 0; i < 5; i++) {
    signal.throwIfAborted();
    const res = await fetchImpl(url, {
      redirect: 'manual', credentials: 'omit', cache: 'no-store', signal,
      headers: { 'User-Agent': 'NotePair-Update', Accept: large ? 'application/octet-stream' : 'application/json',
        ...(sample ? { Range: 'bytes=0-' + (sample - 1), 'Accept-Encoding': 'identity' } : {}) },
    });
    if (!res.redirected && (res.status === 200 || (sample && res.status === 206)) && res.body) return res;
    await res.body?.cancel();
    if (optional && res.status === 404) return null;
    if (source === 'host' || ![301, 302, 303, 307, 308].includes(res.status) || !res.headers.has('location')) {
      throw new Error('更新源暂时不可用。');
    }
    url = redirectTarget(source, url, res.headers.get('location'));
  }
  throw new Error('更新下载重定向次数过多。');
}
async function json(url, opts, limit = maxManifest) {
  const res = await request(url, opts, { optional: true });
  if (!res) return null;
  let length = 0;
  const chunks = [];
  for await (const chunk of Readable.fromWeb(res.body, { signal: opts.signal })) {
    length += chunk.length;
    check(length <= limit, '更新清单太大。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw invalid('更新清单格式不对。'); }
}
function versionOf(release, identity) {
  const prefix = tagPrefix(identity);
  if (!release || release.draft !== false || release.prerelease !== (identity.channel === 'acceptance') ||
      typeof release.tag_name !== 'string' || !release.tag_name.startsWith(prefix)) return null;
  const version = release.tag_name.slice(prefix.length);
  return stable(version) ? version : null;
}
async function discoverFrom(identity, opts) {
  let { version } = opts;
  let url;
  if (opts.source === 'host') {
    url = hostOrigin(opts.host) + 'manifest' + (version ? '?version=' + version : '');
  } else if (opts.source === 'cnb') {
    // CNB 的公开下载不需要登录或 API。版本只信清单签名，不从 CDN 跳转地址猜测。
    url = stableAsset('cnb', version, manifestName);
  } else {
    let release;
    if (!version && identity.channel === 'acceptance') {
      const rows = await json(api + '?per_page=30', opts, 4 * 1024 * 1024);
      if (!rows) return null;
      check(Array.isArray(rows));
      release = rows.filter(r => versionOf(r, identity))
        .sort((a, b) => compareVersions(versionOf(b, identity), versionOf(a, identity)))[0];
    } else {
      release = await json(api + (version ? '/tags/' + tagPrefix(identity) + version : '/latest'), opts, 1024 * 1024);
    }
    if (!release) return null;
    const found = versionOf(release, identity);
    check(found && (!version || version === found), '发行标签与渠道不符。');
    version = found;
    url = releases.github + 'download/' + release.tag_name + '/' + manifestName;
  }
  const envelope = await json(url, opts);
  if (!envelope) return null;
  const signed = verifyManifest(identity, envelope);
  check(!version || version === signed.version, '签名版本与目标版本不同。');
  return envelope;
}

// 正式渠道两端并行查新，整轮共用 20 秒。分别验签后取较高版，同版本不同签名须停止。
async function discover(identity, opts = {}) {
  validateIdentity(identity);
  if (opts.version !== undefined) check(stable(opts.version));
  // 主动退出时只为已就绪的包做一次短复查。任一来源未及时应答，仍可用另一份已核验结果。
  const signal = withSignal(opts.signal, AbortSignal.timeout(opts.closing ? 4000 : timeoutMs));
  const order = sources(identity, opts.host);
  const results = await Promise.allSettled(order.map(source => discoverFrom(identity, { ...opts, source, signal })));
  opts.signal?.throwIfAborted();
  let chosen, source;
  for (const [index, result] of results.entries()) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const candidate = result.value;
    const diff = chosen ? compareVersions(candidate.signed.version, chosen.signed.version) : 1;
    if (diff === 0) check(chosen.signature === candidate.signature, '同一版本的签名清单不一致。');
    if (diff > 0) { chosen = candidate; source = order[index]; }
  }
  if (!chosen) {
    const failure = results.find(result => result.reason?.code === 'ERR_UPDATE_VERIFY')
      || results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return null;
  }
  preferred.set(chosen, source);
  verified(opts, source, chosen.signed.version, 'manifest');
  return chosen;
}

// 分母始终来自已验签清单。进度只供显示，回调失败不改变包的核验和落盘结果。
function progress(opts, size, total, stage, rates = {}) {
  if (opts.signal?.aborted) return;
  try { opts.onProgress?.(size, total, { source: opts.source, stage, ...rates }); } catch {}
}

// 用同版同名文件的开头测另一条线路。服务器忽略 Range 时也只读取样本就取消，不写盘、不报进度。
async function sampleSpeed(spec, version, opts) {
  const sample = Math.min(spec.size, 512 * 1024);
  const start = performance.now();
  const url = stableAsset(opts.source, version, spec.name);
  const res = await request(url, opts, { large: true, sample });
  const partial = res.status === 206;
  if ((partial && res.headers.get('content-range') !== 'bytes 0-' + (sample - 1) + '/' + spec.size) ||
      (res.headers.has('content-length') && Number(res.headers.get('content-length')) !== (partial ? sample : spec.size))) {
    await res.body.cancel();
    return 0;
  }
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(res.body, { signal: opts.signal })) {
    bytes += chunk.length;
    const elapsed = performance.now() - start;
    if (bytes >= sample || (elapsed >= 1000 && bytes >= 16 * 1024)) {
      // 连同建立连接和跳转的时间一起估算，避免高估只有小段数据的快源。
      return Math.min(bytes, sample) * 1000 / Math.max(1, elapsed);
    }
  }
  return 0;
}

function watchTransfer(spec, version, opts, alternate, switchSource) {
  const total = spec.size, samples = [{ at: performance.now(), bytes: 0 }];
  let bytes = 0, probing = false, attempts = 0, lastProbe = -Infinity;
  const done = new AbortController();
  const lifetime = AbortSignal.any([opts.signal, done.signal]);

  // 最近约 10 秒的速率，半秒最多保留一个样本。进度回调和测速使用同一批数据。
  function rates() {
    const at = performance.now();
    while (samples.length > 1 && at - samples[1].at >= 10_000) samples.shift();
    if (at - samples.at(-1).at >= 500) samples.push({ at, bytes });
    const elapsed = at - samples[0].at;
    if (elapsed < 500 || bytes === samples[0].bytes) return {};
    const speed = (bytes - samples[0].bytes) * 1000 / elapsed;
    return { speed: Math.ceil(speed), eta: Math.ceil((total - bytes) / speed) };
  }
  function show() {
    progress(opts, bytes, total, probing ? 'probing' : 'download', rates());
  }
  async function probe() {
    if (lifetime.aborted || probing || attempts >= 3 || performance.now() - lastProbe < 30_000) return;
    const nearlyDone = () => bytes >= total * 0.9 || rates().eta <= 20;
    if (nearlyDone()) return;
    lastProbe = performance.now();
    attempts++;
    probing = true;
    show();
    const signal = withSignal(lifetime, AbortSignal.timeout(4000));
    const speed = await sampleSpeed(spec, version, { ...opts, source: alternate, signal }).catch(() => 0);
    if (lifetime.aborted) return;
    // 探测期间原下载不停。重新比较剩余时间，换源必须从头下载，至少能省 10 秒才值得切。
    const current = rates();
    if (speed && !signal.aborted && !nearlyDone() && (!current.speed ||
        (speed >= current.speed * 1.5 && total / speed + 10 <= current.eta))) {
      switchSource();
      return;
    }
    probing = false;
    show();
  }
  // 验收版和自部署客户端只有一个允许的来源，不能向公网探路。
  const first = alternate && setTimeout(() => { if (!bytes) void probe(); }, 3000);
  const slow = alternate && setInterval(() => void probe(), 10_000);
  function stop() {
    clearTimeout(first);
    clearInterval(slow);
    done.abort();
  }
  return {
    received(size) {
      bytes = size;
      if (bytes === total) stop();
      else show();
    },
    stop,
  };
}

async function streamFile(url, spec, handle, opts, timer, monitor) {
  const res = await request(url, opts, { large: true });
  if (res.headers.has('content-length') && Number(res.headers.get('content-length')) !== spec.size) {
    await res.body.cancel();
    throw invalid('下载包大小不符。');
  }
  const hash = crypto.createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk, enc, done) {
      size += chunk.length;
      if (size > spec.size) return done(invalid('下载包超出预期大小。'));
      if (chunk.length) timer.refresh();
      hash.update(chunk);
      // 收完字节后还要验摘要并写盘。最后一块不能提前报完成。
      if (chunk.length) monitor.received(size);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), count, handle.createWriteStream({ flush: true }), { signal: opts.signal });
  check(size === spec.size && hash.digest('hex') === spec.sha256, '更新下载不完整或校验失败。');
}

// 切换来源时只换下载地址，不替换已验签的版本、名称、大小或摘要。每次都从新临时文件开始。
async function download(identity, envelope, kind, dest, opts = {}) {
  const spec = fileInfo(identity, envelope, kind);
  const { version } = envelope.signed;
  check(path.isAbsolute(dest) && (opts.host === undefined || kind === 'client'), '下载目标错误。');
  const order = sources(identity, opts.host, envelope);
  let verificationError;
  for (const [attempt, source] of order.entries()) {
    opts.signal?.throwIfAborted();
    // 换源从头下载，前一个来源的半包不计入本次进度。
    progress({ ...opts, source }, 0, spec.size, attempt ? 'switched' : 'download');
    opts.signal?.throwIfAborted();
    const url = source === 'host' ? hostOrigin(opts.host) + 'client?version=' + version
      : identity.channel === 'acceptance' ? releases.github + 'download/np-check-v' + version + '/' + spec.name
      : stableAsset(source, version, spec.name);
    const tmp = path.join(path.dirname(dest), '.part-' + crypto.randomUUID());
    const handle = await fs.open(tmp, 'wx');
    // 连接、跳转和数据停滞最多等 20 秒。持续有流量时，单次下载最长 15 分钟。
    const stalled = new AbortController();
    const timer = setTimeout(() => stalled.abort(), timeoutMs);
    const signal = AbortSignal.any([withSignal(opts.signal, AbortSignal.timeout(15 * 60_000)), stalled.signal]);
    const transfer = { ...opts, source, signal };
    // 仅首轮测速。若主动切过去的线路拿到错包或随后断开，允许回原线路完整重试一次。
    const monitor = watchTransfer(spec, version, transfer, attempt === 0 && order[1], () => {
      order.push(source);
      stalled.abort();
    });
    try {
      try {
        await streamFile(url, spec, handle, transfer, timer, monitor);
      } catch (error) {
        opts.signal?.throwIfAborted();
        if (error.code === 'ENOSPC') throw error;
        if (error.code === 'ERR_UPDATE_VERIFY') verificationError = error;
        if (attempt === order.length - 1) throw verificationError || error;
        continue;
      }
      signal.throwIfAborted();
      await fs.link(tmp, dest);
      verified(opts, source, version, kind);
      progress(transfer, spec.size, spec.size, 'verifying');
      return dest;
    } finally {
      monitor.stop();
      clearTimeout(timer);
      await handle.close();
      await fs.rm(tmp, { force: true });
    }
  }
}
module.exports = { names, manifestName, validateIdentity, validateNotes, compareVersions, officialSource,
  verifyManifest, verifyFile, discover, download, stableAsset, redirectTarget };
