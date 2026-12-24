// CNB 只托管发行附件。prepare 只读已生成的候选，verify 只发匿名 GET，两步都不推源码、不上传。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import feed from '../../desktop/official-feed.cjs';
import { builds, check, readJson, sha, validatedTag } from './build.mjs';
import { downloads, manifest, sums, verifyBundle } from './github.mjs';
import { description, releaseFiles, reviewCandidate, sampleFor } from '../release-public.mjs';

function regularJson(file, limit) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.size > 0 && stat.size <= limit, '发行文件类型或大小不符 ' + path.basename(file));
  return readJson(file);
}

function localTag(version) {
  const commit = validatedTag(version);
  return { commit, files: releaseFiles(commit) };
}

function review(version, root, resolveTag) {
  check(feed.compareVersions(version, '0.7.1') >= 0, '国内更新从 0.7.1 起提供，不补发旧版本。');
  check(fs.lstatSync(root).isDirectory(), '请检查本机发行目录。');
  const marker = name => regularJson(path.join(root, name + '.json'), 1024 * 1024);
  const last = marker('last-public');
  const record = marker('v' + version);
  check(record.version === version && record.identity?.channel === 'stable' && record.phase === undefined &&
    feed.compareVersions(record.previous, '0.7.0') >= 0, '只接受带上版记录的稳定版候选。');
  const previous = marker('v' + record.previous);
  const published = last.version === version;
  check(previous.version === record.previous && isDeepStrictEqual(last, published ? record : previous),
    '候选与 GitHub 上次正式发行记录不符，不能回退或跳过已发布的版本。');
  const { commit, files } = resolveTag(version);
  const identity = record.identity;
  const folder = path.join(path.dirname(sampleFor(record, root)), 'assets');
  check(fs.lstatSync(folder).isDirectory(), '附件目录不能是链接。');
  const envelope = regularJson(path.join(folder, manifest), 65536);
  const { notes } = feed.verifyManifest(identity, envelope);
  const body = description('v' + version, files, { notes });
  // 复用发行时的全量检查，含提交、样本、上版公钥、签名、六份程序、两份清单和发行说明。
  const assets = reviewCandidate(record, { version, previous, commit, identity, notes, body }, root);
  check(assets.length === 8, '稳定版候选必须恰有八件附件。');
  return { version, identity, notes, assets, published, folder };
}

class DownloadError extends Error {}

// 只留可公开的初始入口和错误类别，不把下载跳转中的临时签名或网络异常原文写进日志。
async function verifyDownload(source, url, { size, digest }, fetchImpl) {
  const signal = AbortSignal.timeout(size <= 65536 ? 30000 : 15 * 60000);
  for (let i = 0; i < 5; i++) {
    const reply = await fetchImpl(url, {
      method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal,
      headers: { 'User-Agent': 'NotePair-Release-Check', 'Accept-Encoding': 'identity' },
    });
    if (reply.redirected || reply.status !== 200) {
      await reply.body?.cancel();
      if (reply.redirected) throw new DownloadError('拒绝未核对的自动跳转');
      if (![301, 302, 303, 307, 308].includes(reply.status)) throw new DownloadError('HTTP ' + reply.status);
      const location = reply.headers.get('location');
      if (!location) throw new DownloadError('缺少下载跳转地址');
      try { url = feed.redirectTarget(source, url, location); }
      catch { throw new DownloadError('不接受此下载跳转'); }
      continue;
    }
    if (!reply.body) throw new DownloadError('没有文件内容');
    const length = reply.headers.get('content-length');
    if (length !== null && length !== String(size)) {
      await reply.body.cancel();
      throw new DownloadError('文件长度不符');
    }
    let bytes = 0;
    const hash = createHash('sha256');
    for await (const part of reply.body) {
      bytes += part.length;
      if (bytes > size) throw new DownloadError('文件超过约定大小');
      hash.update(part);
    }
    if (bytes !== size || hash.digest('hex') !== digest) throw new DownloadError('文件长度或 SHA-256 不符');
    return;
  }
  throw new DownloadError('跳转过多');
}

// 每条链接单独下载，不用另一来源补齐。失败时也列完两端的异常，修好后可直接重新核验。
export async function verifyMirrors(plan, fetchImpl, log = console.log) {
  const { version, identity, assets } = plan;
  check(typeof fetchImpl === 'function' && identity.channel === 'stable' &&
    feed.compareVersions(version, '0.7.1') >= 0, '只核验 0.7.1 起的稳定版。');
  verifyBundle(assets, plan);
  const signed = assets.at(-1);
  check(sha(signed.file) === signed.digest, '本机签名清单已经改变。');
  const fixed = [...downloads, sums, manifest];
  const receipts = [], failures = [];
  for (const source of ['github', 'cnb']) {
    for (const latest of [false, true]) {
      for (const item of assets) {
        const { name, size, digest } = item;
        if (latest && !fixed.includes(name)) continue;
        const url = feed.stableAsset(source, latest ? undefined : version, name);
        try {
          await verifyDownload(source, url, item, fetchImpl);
        } catch (error) {
          const reason = error instanceof DownloadError ? error.message : '网络超时或下载中断';
          failures.push(url + '  ' + reason);
          continue;
        }
        receipts.push({ source, name, latest, size, digest });
        log('通过  ' + url + '  ' + size + '  ' + digest);
      }
    }
  }
  check(!failures.length, '两地核验未通过，失败 ' + failures.length + ' 项。修复后重新核验。\n' + failures.join('\n'));
  return receipts;
}

// 附件可下载时，GitHub 匿名 API 仍可能受限。分别只给客户端的查新逻辑放行一个来源，
// 确认两地独立发现的都是本次候选。模拟故障只作用于传入的请求函数。
export async function verifyDiscovery({ identity, version, assets }, fetchImpl, log = console.log) {
  check(typeof fetchImpl === 'function' && identity.channel === 'stable', '只核验稳定版查新。');
  const original = readJson(assets.at(-1).file);
  check(feed.verifyManifest(identity, original).version === version, '本机清单版本错误。');
  const failures = [];
  for (const source of ['github', 'cnb']) {
    let verified;
    const found = await feed.discover(identity, {
      onVerified: entry => { verified = entry.source; },
      fetchImpl(url, options) {
        const domestic = ['cnb.cool', 'asset.cnb.cool'].includes(new URL(url).hostname);
        if (domestic !== (source === 'cnb')) throw Error('当前只核验另一来源');
        return fetchImpl(url, options);
      },
    }).catch(() => null);
    if (verified !== source || found?.signature !== original.signature) failures.push(source);
    else log('独立查新通过  ' + source + '  v' + version);
  }
  check(!failures.length, '无法独立查到本次签名版本，请核对网络、最新版本和匿名入口 ' + failures.join('、'));
}

export async function runCnb(args, { root = builds, resolveTag = localTag, fetchImpl, log = console.log } = {}) {
  const [mode, version] = args;
  check(args.length === 2 && ['prepare', 'verify'].includes(mode),
    '用法  node scripts/public-release/cnb.mjs prepare|verify x.y.z');
  const plan = review(version, root, resolveTag);
  if (mode === 'prepare') {
    log('仅离线复核候选，未上传或检查线上状态。CNB 标签 v' + version);
    log('仅使用下列目录内的八个附件，保留文件名。签名清单最后放出。');
    log(plan.folder);
    for (const { name, size, digest } of plan.assets) {
      log(name + '  ' + size + '  ' + digest + '  ' + feed.stableAsset('cnb', version, name));
    }
    log('查新入口  ' + feed.stableAsset('cnb', undefined, manifest));
    return;
  }
  check(plan.published, '尚无此版 GitHub 正式发行回执，不能确认两地发布结果。');
  const results = await verifyMirrors(plan, fetchImpl, log);
  await verifyDiscovery(plan, fetchImpl, log);
  log('两地匿名下载与稳定版 v' + version + ' 候选一致，已核验 ' + results.length + ' 个入口。');
}

if (import.meta.main) runCnb(process.argv.slice(2), { fetchImpl: fetch }).catch(error => {
  console.error('核验停止。' + error.message);
  process.exitCode = 1;
});
