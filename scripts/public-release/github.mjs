import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, checkPath, git, hash, inspectText, readJson, remote, slug } from './build.mjs';
import feed from '../../desktop/official-feed.cjs';
import names from './names.cjs';

// 0.7.0 客户端只认三个固定文件名。品牌下载逐一对照这三件，签名格式不变。
export const downloads = Object.freeze(Object.values(feed.names));
export const { brandedDownloads, programNames } = names;
export const manifest = feed.manifestName;
export const sums = 'SHA256SUMS.txt';
export const checksums = items => items.map(a => a.digest + '  ' + a.name + '\n').join('');
export const assetType = name => name === manifest ? 'application/json' : name === sums ? 'text/plain' :
  name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';

export function verifyPrograms(programs, version) {
  const expected = programNames(version);
  check(programs.length === expected.length, '程序数量与发行版本不符。');
  for (const [i, name] of expected.entries()) {
    const item = programs[i];
    check(item.name === name && Number.isSafeInteger(item.size) && item.size > 0 && /^[a-f0-9]{64}$/.test(item.digest),
      '程序名称、大小或摘要不符：' + name);
    if (i >= downloads.length) {
      const original = programs[i - downloads.length];
      check(item.size === original.size && item.digest === original.digest, '品牌下载与兼容文件不同：' + name);
    }
  }
}

function verifySignedList(assets, version) {
  const programs = assets.slice(0, -2);
  verifyPrograms(programs, version);
  check(assets.at(-2)?.name === sums && assets.at(-2).digest === hash(checksums(programs)), '校验清单与程序不一致。');
  check(assets.at(-1)?.name === manifest, '缺少签名清单。');
}

export function verifyBundle(assets, { identity, version, notes }) {
  verifySignedList(assets, version);
  const file = assets.at(-1);
  check(file.size <= 65536, '缺少有效的签名清单。');
  const signed = feed.verifyManifest(identity, readJson(file.file));
  check(signed.version === version && signed.notes.zh === notes.zh && signed.notes.en === notes.en,
    '签名版本或中英文更新说明与候选不一致。');
  for (const [index, kind] of Object.keys(feed.names).entries()) {
    const entry = signed.files[kind], asset = assets[index];
    check(asset.name === entry.name && asset.size === entry.size && asset.digest === entry.sha256,
      '签名清单与程序内容不符。');
  }
}

function checkUpload(assets, plan) {
  const expected = [...programNames(plan.version), sums, manifest];
  check(assets.length === expected.length, '公开版附件数量与发行版本不符。');
  for (const [i, asset] of assets.entries()) {
    const name = expected[i];
    check(asset.name === name && path.basename(asset.file) === name && asset.type === assetType(name),
      '本地附件与公开清单不符。');
    const stat = fs.lstatSync(asset.file);
    check(stat.isFile() && stat.size > 0 && stat.size === asset.size && hash(fs.readFileSync(asset.file)) === asset.digest,
      '本机文件已改变，停止上传。');
  }
  verifyBundle(assets, plan);
}

export const newer = (a, b) => feed.compareVersions(a, b) > 0;

export function checkOrigin(command = git) {
  for (const opts of [[], ['--push']]) {
    check(command('remote', 'get-url', ...opts, '--all', 'origin') === remote, 'origin 必须唯一指向 ' + remote);
  }
}

function credential() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  // 只在确认发布后向 Git 查询当前仓库的凭据。不要打印子进程输出。
  const r = spawnSync('git', ['credential', 'fill'], {
    encoding: 'utf8', input: 'url=' + remote + '\n\n', windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const token = r.status === 0 && /^password=([^\r\n]+)$/m.exec(r.stdout)?.[1];
  check(token, '无法读取 GitHub 凭据。请先用 Git Credential Manager 登录，或提供仅当前会话使用的 GH_TOKEN。');
  return token;
}

export function github() {
  const token = credential();
  return async (method, route, body, type) => {
    const url = 'https://' + (type ? 'uploads' : 'api') + '.github.com/repos/' + slug + route;
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(type ? 900000 : 60000),
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'User-Agent': 'NotePair-Release', 'Content-Type': type || 'application/json',
      },
      body: type ? body : JSON.stringify(body),
    });
    check(response.ok, 'GitHub ' + method + ' ' + route + ' 返回 HTTP ' + response.status + '。请检查授权、网络和已有发行记录。');
    return response.json();
  };
}

export function syncSource({ tag, commit }, command = git) {
  checkOrigin(command);
  function refs() {
    const out = command('ls-remote', 'origin', 'refs/heads/main', 'refs/tags/' + tag, 'refs/tags/' + tag + '^{}');
    const map = new Map(out.split('\n').map(line => line.trim().split(/\s+/).reverse()));
    const existing = map.get('refs/tags/' + tag + '^{}') || map.get('refs/tags/' + tag);
    check(!existing || existing === commit, 'GitHub 上的同名标签指向不同，已停止。');
    const head = map.get('refs/heads/main');
    check(/^[a-f0-9]{40}$/.test(head), '未找到 GitHub main。');
    return head;
  }
  const base = refs();
  const common = command('merge-base', base, commit);
  if (tag.startsWith('np-check-v')) {
    check(common === commit, '验收只使用已在 GitHub main 上的提交，不推送源码。');
    return;
  }
  check(common === base || common === commit, '远端 main 已分叉，请先核对。');
  if (common === commit) return;
  // 连同中途加过、后来又删除的文件一起检查。只允许快进到选定版本。
  const range = base + '..' + commit;
  for (const name of command('log', '--format=', '-m', '--name-only', '-z', '--diff-filter=ACMRT', range).split('\0')) {
    if (name) checkPath(name);
  }
  const diff = command('log', '--format=%B', '--diff-merges=first-parent', '-p', '--no-ext-diff', '--no-textconv', range);
  inspectText('待公开的提交', Buffer.from(diff.split('\n').filter(line => !line.startsWith('-')).join('\n')));
  check(refs() === base, '远端 main 已变动，请重新核对。');
  command('push', '--no-follow-tags', '--recurse-submodules=no', 'origin', commit + ':refs/heads/main');
  check(refs() === commit, '未能确认远端提交，请检查 GitHub main。');
  if (command === git) console.log('已将 GitHub main 快进至 ' + commit.slice(0, 10) + '。');
}

function matchingAsset(receipt, asset) {
  check(receipt?.name === asset.name && receipt?.state === 'uploaded' && receipt.size === asset.size &&
    receipt.digest === 'sha256:' + asset.digest, 'GitHub 上的文件不一致：' + asset.name + '。请检查草稿，脚本不会覆盖已有附件。');
}

export function releaseTag(version, phase) {
  feed.compareVersions(version, version);
  check([undefined, 'A', 'B'].includes(phase), '验收阶段无效。');
  return (phase ? 'np-check-v' : 'v') + version;
}

export function approval(version, phase, previous) {
  releaseTag(version, phase);
  if (!phase) return '发布 v' + version;
  if (phase === 'A') return '发布验收 A v' + version;
  check(previous?.phase === 'A' && newer(version, previous.version), '请先发布基线 A 并完成两种版本的首装。');
  return '已确认 A v' + previous.version + ' 两版可用且已有样例，发布验收 B v' + version;
}

export function checkChannel({ identity, version, phase, previous }) {
  const tag = releaseTag(version, phase);
  feed.validateIdentity(identity);
  check(identity.channel === (phase ? 'acceptance' : 'stable'), '签名和发布渠道不符。');
  if (phase === 'B') check(previous?.phase === 'A', '缺少已发布的验收基线 A。');
  if (previous) {
    check(newer(version, previous.version), '候选必须高于同渠道的上个版本。');
    if (phase) check(previous.phase === (phase === 'B' ? 'A' : 'B'), '请按 A、B 顺序逐次验收。');
    else check(!previous.phase, '不能把验收记录作为正式版上次发行的记录。');
    // 首次接入更新前的正式版没有公钥。此后的候选始终与已安装版本同源。
    if (phase || previous.identity || feed.compareVersions(previous.version, '0.7.0') >= 0) {
      check(previous.identity?.publicKey === identity.publicKey && previous.identity.channel === identity.channel,
        '签名来源与上次发行不符，旧版无法识别新包。');
    }
  }
  return tag;
}

function checkBaseline(item, prior) {
  const expected = [...programNames(prior.version), sums, manifest];
  check(item.target_commitish === prior.commit && item.assets.length === expected.length,
    '远端已发布的提交或附件数量与本机记录不一致。');
  const files = expected.map(name => {
    const asset = item.assets.find(a => a.name === name);
    check(asset?.state === 'uploaded' && /^sha256:[a-f0-9]{64}$/.test(asset.digest), '无法核对已发布附件。');
    return { name, digest: asset.digest.slice(7), size: asset.size };
  });
  verifySignedList(files, prior.version);
  check(checksums(files) === prior.checksums, '远端已发布附件与本机记录不一致。');
}

// 将 GitHub 请求和源码同步作为参数，测试只接入本机模拟接口。
export async function publish(plan, api, sync = syncSource) {
  const { tag, commit, assets, body, previous, version, phase } = plan;
  const prerelease = !!phase;
  check(tag === checkChannel(plan) && /^[a-f0-9]{40}$/.test(commit), '发布版本或提交无效。');
  check(plan.approved === approval(version, phase, previous), '请先确认本次发布。');
  checkUpload(assets, plan);
  const name = 'NotePair ' + tag;
  api ??= github();
  const repo = await api('GET', '');
  check(repo.full_name === slug && repo.default_branch === 'main' && repo.private === false && repo.permissions?.push,
    '仓库或权限不匹配，未发布。');
  let draft, last;
  for (let page = 1;; page++) {
    const entries = await api('GET', '/releases?per_page=100&page=' + page);
    for (const item of entries) {
      if (item.tag_name === tag) {
        check(item.draft && item.prerelease === prerelease && !draft && item.name === name && item.target_commitish === commit && item.body === body,
          '版本已发布或存在不同的草稿。请检查 GitHub Releases。');
        draft = item;
      }
      if (!item.draft && item.prerelease === prerelease) {
        if (prerelease && !item.tag_name.startsWith('np-check-v')) continue;
        const v = item.tag_name.replace(prerelease ? /^np-check-v/ : /^v/, '');
        check(newer(version, v), '不能重复发布或回退同渠道的版本。');
        if (previous?.identity && previous.version === v) checkBaseline(item, previous);
        if (!last || newer(v, last)) last = v;
      }
    }
    if (entries.length < 100) break;
  }
  check(last === previous?.version, '同渠道最新版本与本机验证样本不符，请先恢复上次发布的样本和记录。');
  if (draft) {
    check(new Set(draft.assets.map(a => a.name)).size === draft.assets.length, '已有草稿包含重复附件，停止发布。');
    for (const receipt of draft.assets) {
      const expected = assets.find(a => a.name === receipt.name);
      check(expected, '已有草稿包含额外文件，停止发布。');
      matchingAsset(receipt, expected);
    }
  }
  sync(plan);
  if (!draft) draft = await api('POST', '/releases', {
    tag_name: tag, target_commitish: commit, name,
    draft: true, prerelease, body,
  });
  check(draft.draft && Number.isSafeInteger(draft.id) && draft.prerelease === prerelease &&
    draft.tag_name === tag && draft.target_commitish === commit && draft.name === name && draft.body === body,
    '没有取得正确的发行草稿。');
  const route = '/releases/' + draft.id;
  for (const asset of assets) {
    if (draft.assets.some(a => a.name === asset.name)) continue;
    const bytes = fs.readFileSync(asset.file);
    check(hash(bytes) === asset.digest, '本机文件已改变，停止上传。');
    if (sync === syncSource) console.log('上传并核对 ' + asset.name);
    const receipt = await api('POST', route + '/assets?name=' + encodeURIComponent(asset.name), bytes, asset.type);
    matchingAsset(receipt, asset);
  }
  const review = await api('GET', route);
  check(review.draft && review.prerelease === prerelease && review.name === name && review.id === draft.id &&
    review.tag_name === tag && review.target_commitish === commit && review.body === body &&
    review.assets.length === assets.length, '发行草稿已改变，停止发布。');
  for (const asset of assets) matchingAsset(review.assets.find(a => a.name === asset.name), asset);
  const released = await api('PATCH', route, { draft: false, prerelease, make_latest: prerelease ? 'false' : 'true' });
  check(released.tag_name === tag && !released.draft && released.prerelease === prerelease &&
    released.id === draft.id && released.assets.length === assets.length, '请在 GitHub 确认本次发布状态。');
  for (const asset of assets) matchingAsset(released.assets.find(a => a.name === asset.name), asset);
  return 'https://github.com/' + slug + '/releases/tag/' + tag;
}
