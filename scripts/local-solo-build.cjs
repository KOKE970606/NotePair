// 只在自己的 Windows 用户下打本机单机包。签名材料不交给 electron-builder。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { renameRetry } = require('../desktop/atomic-file.cjs');
const { validateIdentity, compareVersions, latestVersion, installerName, feedDirectory,
  describePackage, verifyRelease } = require('../desktop/local-solo-feed.cjs');

function powershell() {
  return path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// 私钥只经匿名管道传递，避免出现在命令行、仓库、打包目录和日志中。
function userProtection(protect, input) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$data = [Security.Cryptography.ProtectedData]::' + (protect ? 'Protect' : 'Unprotect') +
      '($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($data))',
  ].join('\n');
  const result = spawnSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: input.toString('base64'), encoding: 'utf8', windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout) throw new Error('无法使用当前 Windows 用户保护或读取签名密钥。');
  return Buffer.from(result.stdout, 'base64');
}

function currentBranch(repo) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trimEnd();
  if (fs.realpathSync.native(git('rev-parse', '--show-toplevel')) !== repo) throw new Error('请检查当前仓库。');
  const ref = git('symbolic-ref', '--quiet', 'HEAD');
  if (!ref.startsWith('refs/heads/')) throw new Error('请在要配对的本机分支上构建。');
  return ref;
}

function sourceId(repo, branch, publicKey) {
  return crypto.createHash('sha256').update(JSON.stringify(['local-solo', repo, branch, publicKey])).digest('hex');
}

function pairing({ base, repo, branch, pair, protect }) {
  const folder = path.join(base, 'NotePairKeys');
  const file = path.join(folder, 'solo-key.json');
  if (!fs.existsSync(file) && !pair) throw new Error('本机尚未配对。确认仓库和分支后，首次打包请带 -Pair。');
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.lstatSync(folder).isDirectory()) throw new Error('密钥目录不能是链接。');
  if (!fs.existsSync(file)) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const encrypted = protect(true, privateKey.export({ format: 'der', type: 'pkcs8' })).toString('base64');
    const data = { source: sourceId(repo, branch, pub), publicKey: pub, encrypted };
    fs.writeFileSync(file, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
  }
  if (!fs.lstatSync(file).isFile()) throw new Error('密钥文件不能是链接。');
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('无法读取本机配对信息。'); }
  const identity = { source: saved.source, publicKey: saved.publicKey };
  validateIdentity(identity);
  if (identity.source !== sourceId(repo, branch, identity.publicKey)) throw new Error('当前仓库或分支与已配对来源不同，未打包。');
  return { identity, encrypted: saved.encrypted };
}

function packageSolo({ repo, identity, version, out, license }) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(repo, 'scripts/build-public.ps1'), '-Version', version, '-OutputDir', out,
    '-LocalSoloSource', identity.source, '-LocalSoloPublicKey', identity.publicKey];
  const cached = path.join(repo, '.tmp/public-releases/Node-LICENSE.txt');
  if (license || fs.existsSync(cached)) args.push('-NodeLicense', license || cached);
  const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
  for (const k of Object.keys(env)) {
    if (/^(?:PSModulePath|GH_TOKEN|GITHUB_TOKEN|CSC_LINK|CSC_KEY_PASSWORD|WIN_CSC_LINK|WIN_CSC_KEY_PASSWORD)$/i.test(k)) delete env[k];
  }
  const result = spawnSync(powershell(), args, { cwd: repo, env, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error('单机版打包失败，未提供更新。');
}

async function build({ repo, base, version, pair, license, getBranch = currentBranch, protect = userProtection, pack = packageSolo }) {
  repo = fs.realpathSync.native(repo);
  base = fs.realpathSync.native(base);
  for (const name of ['NotePairKeys', 'NotePairBuilds']) {
    const relative = path.relative(repo, path.join(base, name));
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
      throw new Error('本机签名和更新目录不能在仓库内。');
    }
  }
  const name = installerName(version);
  const branch = getBranch(repo);
  const { identity, encrypted } = pairing({ base, repo, branch, pair, protect });
  async function requireNewer() {
    const latest = await latestVersion(base, identity);
    if (latest && compareVersions(version, latest) <= 0) throw new Error('版本号必须高于本机已打出的 ' + latest + '。');
  }
  await requireNewer();
  const root = await feedDirectory(base, identity, true);
  const out = path.join(root, '.building-' + crypto.randomUUID());
  await pack({ repo, identity, version, out, license });
  if (!fs.lstatSync(out).isDirectory()) throw new Error('打包目录不能是链接。');
  const descriptor = await describePackage(out, identity, version);
  const sums = fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'ascii').trimEnd();
  if (sums !== descriptor.sha256 + '  ' + name) throw new Error('单机包校验值不符，未提供更新。');
  if (getBranch(repo) !== branch) throw new Error('打包期间切换了分支，未提供更新。');
  const privateKey = crypto.createPrivateKey({
    key: protect(false, Buffer.from(encrypted, 'base64')), format: 'der', type: 'pkcs8',
  });
  const bytes = Buffer.from(JSON.stringify(descriptor));
  const options = { flag: 'wx', flush: true };
  fs.writeFileSync(path.join(out, 'manifest.json'), bytes, options);
  fs.writeFileSync(path.join(out, 'manifest.sig'), crypto.sign(null, bytes, privateKey), options);
  await verifyRelease(out, identity, version);
  await requireNewer();
  const target = path.join(root, version);
  // Windows 偶尔会短暂占用刚验过的目录。仍只在同一目录原子改名，重试失败不提供半包。
  await renameRetry(out, target);
  return { identity, file: path.join(target, name) };
}

if (require.main === module) {
  const [version, mode, license] = process.argv.slice(2);
  build({ repo: path.resolve(__dirname, '..'), base: process.env.LOCALAPPDATA, version, pair: mode === 'pair', license })
    .then(({ file }) => console.log('本机单机更新已就绪。首次请备份原手账，退出原单机版，手动安装一次。\n' + file))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { build };
