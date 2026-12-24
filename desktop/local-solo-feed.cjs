// 本机单机更新只读已配对来源，不搜索下载目录，不接受清单指定路径。
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

// 严格的 x.y.z。每段都能写入 Windows 的版本资源。
function stable(value) {
  return typeof value === 'string' && /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(value)
    && value.split('.').every(part => Number(part) <= 65535);
}

function compareVersions(a, b) {
  if (!stable(a) || !stable(b)) throw new Error('单机版本号应为稳定版 x.y.z。');
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  return Math.sign(x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
}

function validateIdentity(identity) {
  if (!identity || typeof identity.source !== 'string' || !/^[a-f0-9]{64}$/.test(identity.source)
      || typeof identity.publicKey !== 'string' || identity.publicKey.length !== 60) {
    throw new Error('本机构建来源不完整。');
  }
  const key = crypto.createPublicKey({ key: Buffer.from(identity.publicKey, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== identity.publicKey) {
    throw new Error('本机构建公钥格式有误。');
  }
  return key;
}

async function directory(parent, name, create) {
  const file = path.join(parent, name);
  if (create) await fs.mkdir(file, { recursive: true });
  if (!(await fs.lstat(file)).isDirectory()) throw new Error('本机更新目录不能是链接。');
  return file;
}

async function feedDirectory(base, identity, create = false) {
  validateIdentity(identity);
  if (!path.isAbsolute(base)) throw new Error('请指定绝对路径。');
  const root = await directory(base, 'NotePairBuilds', create);
  return directory(root, identity.source, create);
}

// 构建端在同一父目录中原子改名为版本号。直接取最大版本，未完成的目录不可见，
// 并发完成较旧的包也不会把最新版本指回旧包。安装前仍要完整验签。
async function latestVersion(base, identity) {
  try {
    const names = await fs.readdir(await feedDirectory(base, identity));
    return names.filter(stable).sort(compareVersions).at(-1) ?? null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function installerName(version) {
  if (!stable(version)) throw new Error('没有指定可用的单机稳定版。');
  return `DouBear-Solo-${version}-win-x64.exe`;
}

async function plainFile(file, limit) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size <= 0 || stat.size > limit) throw new Error('更新文件类型或大小有误。');
  return stat.size;
}

async function describePackage(folder, identity, version) {
  const file = installerName(version);
  const target = path.join(folder, file);
  const size = await plainFile(target, 2 ** 31);
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  return {
    channel: 'local-solo', appId: 'com.doubear.public.solo', source: identity.source,
    platform: 'win32', arch: 'x64', version, file, size, sha256: hash.digest('hex'),
  };
}

async function verifyRelease(folder, identity, version) {
  const key = validateIdentity(identity);
  const manifest = path.join(folder, 'manifest.json'), signature = path.join(folder, 'manifest.sig');
  await plainFile(manifest, 4096);
  await plainFile(signature, 64);
  const bytes = await fs.readFile(manifest);
  if (!crypto.verify(null, bytes, key, await fs.readFile(signature))) throw new Error('本机单机包签名有误。');
  // 对唯一格式的清单逐字核对。不把清单里自报的文件名、来源、版本交给文件系统。
  const expected = await describePackage(folder, identity, version);
  if (!bytes.equals(Buffer.from(JSON.stringify(expected)))) throw new Error('本机单机包与签名清单不符。');
  return { file: path.join(folder, expected.file), version, sha256: expected.sha256 };
}

async function verifiedPackage(base, identity, version) {
  if (version === undefined) version = await latestVersion(base, identity);
  if (!stable(version)) throw new Error('没有可用的本机单机包。');
  const folder = await directory(await feedDirectory(base, identity), version, false);
  return verifyRelease(folder, identity, version);
}

module.exports = { validateIdentity, compareVersions, latestVersion, verifiedPackage,
  feedDirectory, installerName, describePackage, verifyRelease };
