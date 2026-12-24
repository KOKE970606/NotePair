// 私钥由发行人保管，仅供这个独立 Node 进程读取。组装器和安装包只拿到来源与公钥。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import feed from '../desktop/official-feed.cjs';

const root = path.resolve(import.meta.dirname, '..');
function keyPath(file, repoRoot) {
  if (!file || !path.isAbsolute(file)) throw Error('官方私钥须在仓库之外并指定绝对路径。');
  const resolved = path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file));
  for (const directory of [root, repoRoot]) {
    const relative = path.relative(fs.realpathSync.native(directory), resolved);
    if (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) throw Error('私钥不得放进仓库。');
  }
  return resolved;
}

export function createKey(file, repoRoot = root) {
  const dest = keyPath(file, repoRoot);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(dest, privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { flag: 'wx', mode: 0o600, flush: true });
}
function readKey(file, repoRoot) {
  const key = keyPath(file, repoRoot);
  const stat = fs.lstatSync(key);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw Error('官方私钥文件类型不正确。');
  const privateKey = crypto.createPrivateKey(fs.readFileSync(key));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('请指定 Ed25519 签名私钥。');
  return privateKey;
}
function identityFor(channel, key) {
  const publicKey = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
  const identity = { channel, publicKey };
  feed.validateIdentity(identity);
  return identity;
}
export function getIdentity(channel, keyFile, repoRoot = root) {
  return identityFor(channel, readKey(keyFile, repoRoot));
}
export function readNotes(notesFile) {
  if (!notesFile) return { zh: '更新了 NotePair 单机版、自部署主机与配套客户端。',
    en: 'Updates NotePair Standalone, the self-hosted server and its desktop client.' };
  if (!path.isAbsolute(notesFile) || !fs.lstatSync(notesFile).isFile() || fs.statSync(notesFile).size > 48 * 1024) {
    throw Error('请提供有效的双语更新说明文件。');
  }
  return feed.validateNotes(JSON.parse(fs.readFileSync(notesFile, 'utf8').replace(/^\uFEFF/, '')));
}
export async function signRelease({ channel, keyFile, version, out, publicKey, notesFile, repoRoot = root }) {
  feed.compareVersions(version, version);
  const key = readKey(keyFile, repoRoot);
  const identity = identityFor(channel, key);
  if (identity.publicKey !== publicKey) throw Error('组装过程中签名来源已改变。');
  const files = {};
  for (const [kind, name] of Object.entries(feed.names)) {
    const file = path.join(out, name.replace('-win-x64.', '-' + version + '-win-x64.'));
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > 0x7fffffff) throw Error('缺少预期的安装文件。');
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    files[kind] = { name, size: stat.size, sha256: hash.digest('hex') };
  }
  const signed = { schema: 1, channel, version, platform: 'win32', arch: 'x64', notes: readNotes(notesFile), files };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(signed)), key).toString('base64');
  const envelope = { signed, signature };
  feed.verifyManifest(identity, envelope);
  fs.writeFileSync(path.join(out, feed.manifestName), JSON.stringify(envelope), { flag: 'wx', flush: true });
  return envelope;
}
if (import.meta.main) {
  try {
    const [action, channel, keyFile, repoRoot, version, out, publicKey, notesFile] = process.argv.slice(2);
    if (action === 'create') {
      createKey(channel);
      console.log('已生成独立签名密钥。请限制为发行账号可读并离线备份。');
    } else if (action === 'identity') {
      const identity = getIdentity(channel, keyFile, repoRoot);
      console.log(JSON.stringify({ identity, source: feed.officialSource(identity) }));
    } else if (action === 'sign') {
      await signRelease({ channel, keyFile, version, out, publicKey, notesFile, repoRoot });
    } else throw Error('不支持的签名操作。');
  } catch {
    console.error('签名操作未完成，请检查仓库外的密钥、更新说明和三个安装包。');
    process.exitCode = 1;
  }
}
