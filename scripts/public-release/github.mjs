import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, checkPath, git, hash, inspectText, remote, slug, versionPattern } from './build.mjs';

// 保留已有下载地址。对外的校验文件只列三件程序，候选记录另存校验文件自身的摘要。
export const downloads = Object.freeze(['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip']);
export const sums = 'SHA256SUMS.txt';
export const checksums = items => items.map(a => a.digest + '  ' + a.name + '\n').join('');
export const assetType = name => name === sums ? 'text/plain' : name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';

function checkUpload(assets) {
  const expected = [...downloads, sums];
  check(assets.length === expected.length, '公开版只接受三件程序和校验文件。');
  for (const [i, asset] of assets.entries()) {
    const name = expected[i];
    check(asset.name === name && path.basename(asset.file) === name && asset.type === assetType(name),
      '本地附件与公开清单不符。');
    const stat = fs.lstatSync(asset.file);
    check(stat.isFile() && stat.size > 0 && stat.size === asset.size && hash(fs.readFileSync(asset.file)) === asset.digest,
      '本机文件已改变，停止上传。');
  }
  check(hash(checksums(assets.slice(0, -1))) === assets.at(-1).digest, '校验清单与本机程序不一致。');
}

export const newer = (a, b) => {
  check(versionPattern.test(a) && versionPattern.test(b), '只支持正式版本号 x.y.z。');
  const right = b.split('.').map(Number);
  for (const [i, n] of a.split('.').map(Number).entries()) if (n !== right[i]) return n > right[i];
  return false;
};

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

// 将 GitHub 请求和源码同步作为参数，测试只接入本机模拟接口。
export async function publish(plan, api, sync = syncSource) {
  const { tag, commit, assets, body, previous } = plan;
  check(versionPattern.test(tag.slice(1)) && tag.startsWith('v') && /^[a-f0-9]{40}$/.test(commit), '发布版本或提交无效。');
  checkUpload(assets);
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
        check(item.draft && !item.prerelease && !draft && item.name === name && item.target_commitish === commit && item.body === body,
          '版本已发布或存在不同的草稿。请检查 GitHub Releases。');
        draft = item;
      }
      if (!item.draft && !item.prerelease) {
        const v = item.tag_name.replace(/^v/, '');
        check(newer(tag.slice(1), v), '不能重复发布或回退公开版本。');
        if (!last || newer(v, last)) last = v;
      }
    }
    if (entries.length < 100) break;
  }
  check(last === previous, '上次正式发行的版本与本机验证样本不符，请先恢复上次公开发布的样本和记录。');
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
    draft: true, prerelease: false, body,
  });
  check(draft.draft && Number.isSafeInteger(draft.id), '没有取得正确的发行草稿。');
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
  check(review.draft && !review.prerelease && review.name === name && review.id === draft.id &&
    review.tag_name === tag && review.target_commitish === commit && review.body === body &&
    review.assets.length === assets.length, '发行草稿已改变，停止发布。');
  for (const asset of assets) matchingAsset(review.assets.find(a => a.name === asset.name), asset);
  const released = await api('PATCH', route, { draft: false, prerelease: false, make_latest: 'true' });
  check(released.tag_name === tag && !released.draft && !released.prerelease, '请在 GitHub 确认本次发布状态。');
  return 'https://github.com/' + slug + '/releases/tag/' + tag;
}
