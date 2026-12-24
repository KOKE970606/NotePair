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
const github = 'https://github.com/' + repo + '/releases/download/';
const api = 'https://api.github.com/repos/' + repo + '/releases';
const maxManifest = 64 * 1024;
function check(ok, message = '更新清单格式不对。') {
  if (!ok) throw new Error(message);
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

// 不复用日记会话，不发 Cookie、账号或设备编号。内网端点不得重定向到其他主机。
async function request(url, { fetchImpl = fetch, signal, host }, { large = false, optional = false } = {}) {
  const timeout = AbortSignal.timeout(large ? 15 * 60_000 : 20_000);
  const cancel = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let i = 0; i < 5; i++) {
    const res = await fetchImpl(url, {
      redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: cancel,
      headers: { 'User-Agent': 'NotePair-Update', Accept: large ? 'application/octet-stream' : 'application/json' },
    });
    if (res.status === 200 && res.body) return res;
    await res.body?.cancel();
    if (optional && res.status === 404) return null;
    check(host === undefined && [301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location'),
      '更新源暂时不可用。');
    const next = new URL(res.headers.get('location'), url);
    check(next.protocol === 'https:' && !next.port && !next.username && !next.password &&
      ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname),
    '不接受此更新下载地址。');
    url = next.href;
  }
  throw new Error('更新下载重定向次数过多。');
}
async function json(url, opts, limit = maxManifest) {
  const res = await request(url, opts, { optional: true });
  if (!res) return null;
  let length = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    length += chunk.length;
    check(length <= limit, '更新清单太大。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function versionOf(release, identity) {
  const prefix = tagPrefix(identity);
  if (!release || release.draft !== false || release.prerelease !== (identity.channel === 'acceptance') ||
      typeof release.tag_name !== 'string' || !release.tag_name.startsWith(prefix)) return null;
  const version = release.tag_name.slice(prefix.length);
  return stable(version) ? version : null;
}
// 正式只查 latest。隔离验收只认专用预发布标签，不借用 latest，也不从草稿取包。
async function discover(identity, opts = {}) {
  validateIdentity(identity);
  let { version } = opts;
  if (version !== undefined) check(stable(version));
  let url;
  if (opts.host !== undefined) {
    url = hostOrigin(opts.host) + 'manifest' + (version ? '?version=' + version : '');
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
    url = github + release.tag_name + '/' + manifestName;
  }
  const envelope = await json(url, opts);
  if (!envelope) return null;
  const signed = verifyManifest(identity, envelope);
  check(!version || version === signed.version, '签名版本与目标版本不同。');
  return envelope;
}

// 边下载边计数和校验。只创建自己的临时文件，成功后以独占方式落地，不覆盖旧版或并发任务。
async function download(identity, envelope, kind, dest, opts = {}) {
  const spec = fileInfo(identity, envelope, kind);
  const { version } = envelope.signed;
  check(path.isAbsolute(dest) && (opts.host === undefined || kind === 'client'), '下载目标错误。');
  const url = opts.host === undefined ? github + tagPrefix(identity) + version + '/' + spec.name
    : hostOrigin(opts.host) + 'client?version=' + version;
  const tmp = path.join(path.dirname(dest), '.part-' + crypto.randomUUID());
  const res = await request(url, opts, { large: true });
  if (res.headers.has('content-length') && Number(res.headers.get('content-length')) !== spec.size) {
    await res.body.cancel();
    throw new Error('下载包大小不符。');
  }
  const hash = crypto.createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk, enc, done) {
      size += chunk.length;
      if (size > spec.size) return done(new Error('下载包超出预期大小。'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const handle = await fs.open(tmp, 'wx');
  try {
    await pipeline(Readable.fromWeb(res.body), count, handle.createWriteStream({ flush: true }), { signal: opts.signal });
    check(size === spec.size && hash.digest('hex') === spec.sha256, '更新下载不完整或校验失败。');
    await fs.link(tmp, dest);
    return dest;
  } finally {
    await handle.close();
    await fs.rm(tmp, { force: true });
  }
}
module.exports = { names, manifestName, validateIdentity, validateNotes, compareVersions, officialSource,
  verifyManifest, verifyFile, discover, download };
