// 官方单机稳定版从 GitHub 和 CNB 查新。配套客户端只接受自己连接的主机已启用的版本。
// 安装助手也会载入本文件复验本机缓存，不访问网络，不依赖 Electron。
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const feed = require('./official-feed.cjs');

function product(kind) {
  if (kind === 'solo') return 'DouBearSolo';
  if (kind === 'client') return 'DouBearClient';
  throw Error('此版本不支持官方更新');
}

function eligible({ packaged, platform, arch, argv, config, exe, base, root }) {
  try {
    const name = product(config.edition);
    feed.validateIdentity(config.officialUpdate);
    return packaged === true && platform === 'win32' && arch === 'x64' && !Object.hasOwn(config, 'localBuild')
      && path.isAbsolute(base) && path.isAbsolute(exe) && path.basename(exe) === name + '.exe'
      && path.relative(path.join(base, name), root) === ''
      && !argv.some(arg => /^(--user-data-dir|--solo-check|--town-test)(=|$)/i.test(arg));
  } catch { return false; }
}

// 所有目录名均由已验证的配置和规范版本号生成，不使用服务器提供的文件名或路径。
async function cache(base, identity, kind, version, create = false) {
  feed.compareVersions(version, version);
  if (!path.isAbsolute(base)) throw Error('更新目录无效');
  let dir = base;
  for (const part of [product(kind), 'updates', feed.officialSource(identity), version]) {
    dir = path.join(dir, part);
    if (create) {
      try { await fs.mkdir(dir); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (!(await fs.lstat(dir)).isDirectory()) throw Error('更新目录不能是链接');
  }
  return { dir, manifest: path.join(dir, feed.manifestName), file: path.join(dir, feed.names[kind]) };
}

function officialPackages(kind) {
  product(kind);
  async function verifiedPackage(base, identity, version) {
    const { file, manifest } = await cache(base, identity, kind, version);
    const stat = await fs.lstat(manifest);
    if (!stat.isFile() || stat.size > 65536) throw Error('更新清单无效');
    const envelope = JSON.parse(await fs.readFile(manifest, 'utf8'));
    const signed = feed.verifyManifest(identity, envelope);
    if (signed.version !== version) throw Error('更新版本不符');
    await feed.verifyFile(identity, envelope, kind, file);
    return { version, file, sha256: signed.files[kind].sha256, signature: envelope.signature };
  }
  return { kind, verifiedPackage, validateIdentity: feed.validateIdentity, compareVersions: feed.compareVersions,
    officialSource: feed.officialSource };
}

async function download(base, identity, kind, envelope, options) {
  const { version } = feed.verifyManifest(identity, envelope);
  const { dir, file, manifest } = await cache(base, identity, kind, version, true);
  const tmp = path.join(dir, '.new-' + randomBytes(12).toString('hex'));
  await feed.download(identity, envelope, kind, tmp, options);
  try {
    await fs.writeFile(tmp + '.json', JSON.stringify(envelope), { flag: 'wx', flush: true });
    options.signal.throwIfAborted();
    // 只替换此版本的两个固定文件。中断后仍须重新验签和核对摘要。
    await fs.rename(tmp, file);
    await fs.rename(tmp + '.json', manifest);
  } finally {
    await fs.rm(tmp, { force: true });
    await fs.rm(tmp + '.json', { force: true });
  }
}

// 只做本机诊断。清单、程序和回退包可能来自不同地点，分别留存最近一次核验通过的来源。
// 这些记录从不用于安装判断。安装助手不载入记录模块，写入失败也不能阻塞升级。
function sourceRecorder(base, identity, kind) {
  if (identity.channel !== 'stable') return () => {};
  const { lstatSync } = require('node:fs');
  const { writeTextSync } = require('./atomic-file.cjs');
  const entries = [product(kind), 'updates', feed.officialSource(identity)];
  const last = new Map();
  return (rollback, { source, version, kind: item }) => {
    if (!['github', 'cnb', 'host'].includes(source) || (item !== 'manifest' && item !== kind)) return;
    const name = 'source-' + (rollback ? 'rollback-' : '') + item + '.json';
    const key = source + '/' + version;
    if (last.get(name) === key && item === 'manifest') return;
    try {
      let dir = base;
      for (const part of entries) {
        dir = path.join(dir, part);
        if (!lstatSync(dir).isDirectory()) return;
      }
      const target = path.join(dir, name);
      const existing = lstatSync(target, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) return;
      writeTextSync(target, JSON.stringify({ source, version, kind: item, at: new Date().toISOString() }));
      last.set(name, key);
    } catch { /* 诊断文件不可写时照常核验和安装。 */ }
  };
}

function createOfficialUpdate(opts, prepare) {
  const { base, identity, kind, from, host, fetchImpl, now = Date.now } = opts;
  if (kind === 'client' ? typeof host !== 'string' : host !== undefined) throw Error('更新来源配置不符');
  const packages = officialPackages(kind);
  const verify = packages.verifiedPackage;
  feed.compareVersions(from, from);
  let controller = new AbortController();
  let next = 0, offered = null, ready = null;
  const interval = kind === 'client' ? 30000 : identity.channel === 'acceptance' ? 120000 : 2 * 3600000;
  const record = sourceRecorder(base, identity, kind);
  const options = () => ({ host, fetchImpl, signal: controller.signal,
    onVerified: entry => record(false, entry) });
  function cancel() {
    controller.abort();
    controller = new AbortController();
    next = 0;
    offered = ready = null;
  }
  async function refresh() {
    const request = options();
    next = 0;
    const envelope = await feed.discover(identity, request);
    request.signal.throwIfAborted();
    offered = envelope;
    next = now() + interval;
    return offered;
  }
  async function preload(to) {
    if (ready === offered.signature) return;
    const request = options();
    const rollback = await verify(base, identity, from).catch(() => null);
    if (!rollback) {
      const source = { ...request, onVerified: entry => record(true, entry) };
      let previous = await feed.discover(identity, { ...source, version: from });
      // 仅主机明确没有当前版时，允许从公开源补齐相同版本的回退包。
      if (!previous && kind === 'client') {
        delete source.host;
        previous = await feed.discover(identity, { ...source, version: from });
      }
      if (!previous) throw Error('尚无可用的回退包');
      await download(base, identity, kind, previous, source);
    }
    const cached = await verify(base, identity, to).catch(() => null);
    request.signal.throwIfAborted();
    if (cached?.signature !== offered.signature) await download(base, identity, kind, offered, request);
    request.signal.throwIfAborted();
    ready = offered.signature;
  }
  return require('./local-solo-update.cjs').createCoordinatedUpdate(opts, {
    ...packages, cancel, preload,
    async latestVersion() {
      if (now() >= next) await refresh();
      return offered?.signed.version;
    },
    async verifiedPackage(b, id, v) {
      try {
        const result = await verify(b, id, v);
        if (v !== from && result.signature !== ready) throw Error('更新清单已变化');
        return result;
      } catch (e) { ready = null; throw e; }
    },
    // 编辑期间可能已撤回发布或主机已回退。再次确认同一份签名清单后才能退出。
    async confirm(to) {
      const current = await refresh();
      return current?.signed.version === to && current.signature === ready;
    },
  }, prepare);
}

module.exports = { eligible, officialPackages, createOfficialUpdate };
