// 从标签中的旧程序读同一份模拟 GitHub。模拟只处理请求与回执，发行组装、签名和更新逻辑全部用实包。
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { check, hash, readJson, sha, slug } from './build.mjs';
import { assetsAt, copyPrograms, description, finishPackage, releaseFiles } from '../release-public.mjs';
import { approval, downloads, manifest, publish } from './github.mjs';
import feed from '../../desktop/official-feed.cjs';
import { verifyDiscovery, verifyMirrors } from './cnb.mjs';

const web = 'https://github.com/' + slug + '/releases/';
const api = 'https://api.github.com/repos/' + slug + '/releases';
const cnb = 'https://cnb.cool/' + slug + '/-/releases/';
const cdn = 'https://asset.cnb.cool/mock/';
const manual = version => ['Setup.exe', 'Client.exe', 'Host.zip'].map(part => 'NotePair-' + version + '-' + part);

export async function stableReleases(work, identity, commit, from, to) {
  check(identity.channel === 'stable' && from === '0.7.0' && to === '0.7.1', '非本次过渡检核版本。');
  const old = path.join(work, from);
  // 检查安装包里实际加载的查新、下载、安装和主机程序。只有公钥来自本次临时密钥。
  for (const product of ['Solo', 'Client', 'Host']) {
    const host = product === 'Host';
    const base = path.join(old, 'unpacked-' + product, host ? 'DouBear-Host' : 'resources/app');
    const files = host ? ['desktop/official-feed.cjs', 'services/doubear/src/host-launcher.ts',
      'services/doubear/src/official-host.ts', 'services/doubear/src/server.ts'] :
      ['official-feed.cjs', 'official-update.cjs', 'local-solo-install.cjs', 'local-solo-update.cjs', 'main.cjs'];
    for (const file of files) {
      check(sha(path.join(base, file)) === sha(path.join(old, 'src', host ? '' : 'desktop', file)), '首装包与原标签不一致 ' + file);
    }
  }
  console.log('通过  已核对 v' + from + ' 标签 ' + commit.slice(0, 7) + ' 的三端程序，未改动查新和验签逻辑。');

  const rows = [], fetched = new Set();
  // 此处没有网络或 Git 写入的后备分支。只在临时目录按附件名读取原文件。
  async function mock(method, route, data) {
    if (method === 'GET' && route === '') {
      return { full_name: slug, default_branch: 'main', private: false, permissions: { push: true } };
    }
    if (method === 'GET' && route === '/releases?per_page=100&page=1') return structuredClone(rows);
    if (method === 'POST' && route === '/releases') {
      check(data.draft && !data.prerelease, '稳定版草稿标记不对。');
      rows.unshift({ ...data, id: rows.length + 1, assets: [] });
      return structuredClone(rows[0]);
    }
    const release = rows[0];
    const base = '/releases/' + release.id;
    if (method === 'POST' && route.startsWith(base + '/assets?name=')) {
      const name = decodeURIComponent(route.slice((base + '/assets?name=').length));
      check(!release.assets.some(f => f.name === name), '附件重复');
      const receipt = { name, size: data.length, state: 'uploaded', digest: 'sha256:' + hash(data) };
      release.assets.push(receipt);
      return receipt;
    }
    check(route === base && ['PATCH', 'GET'].includes(method), '意外的模拟发行请求');
    if (method === 'PATCH') {
      check(!data.draft && !data.prerelease && data.make_latest === 'true', '发布标记不对');
      Object.assign(release, data);
    }
    return structuredClone(release);
  }

  let previous;
  const plans = new Map();
  async function offer(version) {
    const dir = path.join(work, version), folder = path.join(dir, 'assets');
    const out = path.join(dir, 'packages');
    fs.mkdirSync(folder);
    copyPrograms(out, folder, version, identity);
    const notes = readJson(path.join(folder, manifest)).signed.notes;
    const tag = 'v' + version;
    const target = { version, identity, tag, notes, previous, commit: previous ? hash(version).slice(0, 40) : commit };
    // 旧记录由 0.7.0 自己的发行脚本生成，后续复核不靠新脚本重写旧摘要。
    const source = previous ? { description, releaseFiles, finishPackage, assetsAt } :
      await import(pathToFileURL(path.join(old, 'src/scripts/release-public.mjs')).href);
    const files = source.releaseFiles(null);
    const body = source.description(tag, files, { notes });
    const checksums = source.finishPackage(dir, body, target);
    const assets = source.assetsAt(dir, target);
    check(assets.length === (previous ? 8 : 5), '附件数量不对');
    if (!previous) {
      check(description(tag, files, { notes }) === body, '旧候选的双语发行说明发生变化');
      check(assetsAt(dir, target).every((asset, i) => asset.name === assets[i].name && asset.digest === assets[i].digest),
        '新脚本未能按原摘要复核旧候选');
    }
    await publish({ ...target, body, assets, approved: approval(version) }, mock, () => {});
    check(rows[0].tag_name === tag && !rows[0].draft && rows[0].assets.length === assets.length, '发行记录不对');
    if (previous) {
      for (const [i, name] of manual(version).entries()) {
        const link = web + 'download/' + tag + '/' + name;
        check(body.split('](' + link + ')').length >= 3, '中英下载入口缺失 ' + name);
        const direct = fileAt(link);
        const fixed = fileAt(web + 'latest/download/' + downloads[i]);
        const digest = sha(direct);
        check(digest === sha(fixed), '正文下载和兼容下载内容不一致');
        console.log('通过  ' + name + ' 与 ' + downloads[i] + ' 同一内容，隔离样本 SHA-256 ' + digest);
      }
    }
    console.log('通过  模拟正式发行 ' + version + '，已核对 ' + assets.length + ' 个附件。');
    plans.set(version, { ...target, assets });
    previous = { ...target, previous: undefined, checksums };
  }

  function fileAt(url, latest = rows[0].tag_name) {
    const resolved = url.replace(web + 'latest/download/', web + 'download/' + latest + '/');
    for (const row of rows) {
      const prefix = web + 'download/' + row.tag_name + '/';
      if (!resolved.startsWith(prefix) || row.draft) continue;
      check(feed.compareVersions(row.tag_name.slice(1), latest.slice(1)) <= 0, '不能提前读取下一版');
      const asset = row.assets.find(item => item.name === resolved.slice(prefix.length));
      check(asset, '找不到该版本的附件');
      return path.join(work, row.tag_name.slice(1), 'assets', asset.name);
    }
    throw Error('模拟源拒绝其他地址');
  }

  // 两地只响应已发布的文件。国内最新清单走匿名固定地址，模拟实际的 CDN 跳转。
  function mirrors(latest, only, record = () => {}) {
    return async (url, opts) => {
      const tag = 'v' + latest();
      check(opts.credentials === 'omit' && opts.redirect === 'manual', '更新请求不应附带身份或自动跳转');
      const domestic = url.startsWith(cnb) || url.startsWith(cdn);
      const origin = domestic ? 'cnb' : 'github';
      if (only && only !== origin) {
        record('blocked:' + origin);
        throw Error('模拟该站点完全不可达');
      }
      if (url === api + '/latest') return Response.json(rows.find(r => r.tag_name === tag));
      const release = rows.find(r => url === api + '/tags/' + r.tag_name);
      if (release) return Response.json(release);
      if (url.startsWith(cnb)) return Response.redirect(cdn + url.slice(cnb.length), 302);
      if (domestic && url.includes('/download/v0.7.0/')) return new Response(null, { status: 404 });
      const file = fileAt(domestic ? web + url.slice(cdn.length) : url, tag);
      record(url);
      return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { 'Content-Length': fs.statSync(file).size } });
    };
  }

  function only(source, next) {
    const seen = new Set();
    let latest = to;
    return {
      from: to, to: next,
      fetchImpl: mirrors(() => latest, source, url => seen.add(url)),
      showB() { latest = next; },
      checkSources({ dir, root, second }) {
        const key = feed.officialSource(identity);
        function expect(folder, kind, origin, rollback = false) {
          const file = 'source-' + (rollback ? 'rollback-' : '') + kind + '.json';
          const entry = readJson(path.join(folder, file));
          check(entry.source === origin && entry.version === (rollback ? to : next) && entry.kind === kind &&
            Number.isFinite(Date.parse(entry.at)), '来源记录与实际请求不符 ' + file);
        }
        const solo = path.join(dir, 'DouBearSolo/updates', key);
        const host = path.join(path.dirname(root), 'updates', 'stable-' + key.slice(-16));
        for (const kind of ['manifest', 'solo']) {
          expect(solo, kind, source);
          expect(solo, kind, source, true);
        }
        for (const kind of ['manifest', 'host', 'client']) expect(host, kind, source);
        for (const kind of ['manifest', 'client']) {
          expect(host, kind, source, true);
          for (const base of [dir, second]) {
            const client = path.join(base, 'DouBearClient/updates', key);
            expect(client, kind, 'host');
            expect(client, kind, 'host', true);
          }
        }
        console.log('通过  单机与主机来源为 ' + source + '，两台客户端包和回退包均来自该主机。');
      },
      checkRequests() {
        check(seen.has('blocked:' + (source === 'cnb' ? 'github' : 'cnb')), '没有覆盖单源不可达');
        const prefix = source === 'cnb' ? cdn : web;
        if (source === 'cnb') check(seen.has(cdn + 'latest/download/' + manifest), '没有从 CNB 最新入口取清单');
        for (const version of [to, next]) {
          const items = version === to ? [manifest, downloads[0], downloads[1]] : downloads;
          for (const item of items) check(seen.has(prefix + 'download/v' + version + '/' + item), '未读取 ' + version + '/' + item);
        }
      },
    };
  }

  await offer(from);
  return {
    showB: () => offer(to),
    only,
    githubHistory: latest => mirrors(latest, 'github'),
    async verifyBoth(next) {
      for (const version of [to, next]) {
        if (version === next) await offer(next);
        const result = await verifyMirrors(plans.get(version), mirrors(() => version), () => {});
        check(result.length === 26, '两地入口未全部通过');
        await verifyDiscovery(plans.get(version), mirrors(() => version));
        console.log('通过  ' + version + ' 的两地 26 条匿名链接与同一批签名附件一致。');
      }
    },
    async fetchImpl(url) {
      if (url === api + '/latest') return Response.json(rows[0]);
      const release = rows.find(r => url === api + '/tags/' + r.tag_name);
      if (release) return Response.json(release);
      const file = fileAt(url);
      fetched.add(url);
      return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { 'Content-Length': fs.statSync(file).size } });
    },
    checkRequests() {
      for (const version of [from, to]) {
        const required = [manifest, downloads[0], downloads[1]];
        if (version === to) required.push(downloads[2]);
        for (const name of required) {
          check(fetched.has(web + 'download/v' + version + '/' + name), '更新器没有实际读取 ' + version + '/' + name);
        }
      }
      check(![...fetched].some(url => manual(to).some(name => url.endsWith('/' + name))), '旧更新器不应依赖品牌文件名');
      console.log('通过  旧更新器实际请求了新旧清单、单机与客户端回退包及新主机，使用原有固定附件名。');
    },
  };
}
