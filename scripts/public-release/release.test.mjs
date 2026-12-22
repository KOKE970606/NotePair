import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { options, confirmed, releaseFiles, description, assetsAt, finishPackage, reviewCandidate, sampleFor } from '../release-public.mjs';
import { checkPath, inspectText, remote, repo, hash, sha, slug } from './build.mjs';
import { publish, newer, syncSource } from './github.mjs';

test('未提交、非交互和显式演练没有发布通道', () => {
  const current = '0.5.15';
  assert.equal(options([], true, false, current).preview, false);
  assert.deepEqual(options([], true, true, current), { preview: true, version: '0.5.16' });
  assert.equal(options([], false, false, current).preview, true);
  assert.equal(options(['--preview', '0.6.1'], true, false, current).preview, true);
  for (const args of [['--yes'], ['--preview', '../bad'], ['--preview','0.6.1','--publish']]) {
    assert.throws(() => options(args, true, false, current));
  }
  for (const input of ['', 'Y', '发布', '发布 v0.5.14']) assert.equal(confirmed(input, current), false);
  assert.equal(confirmed('发布 v0.5.15', current), true);
});

const stableDownloads = ['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip'];
const sumName = 'SHA256SUMS.txt';
const currentFiles = releaseFiles(null);
const status = String.raw`.\resources\node.exe .\resources\app\cli\doubear.cjs status`;

test('双语说明按当前标签提供四个固定下载入口、手册、语言切换及本版 CLI', () => {
  const text = description('v0.6.12', currentFiles);
  assert.match(text, /^## NotePair v0\.6\.12 · Windows x64/);
  assert.doesNotMatch(text, /\.mp4|手账熊|柒豆熊|短片|\/latest|\/main\//i);
  const [zh, en] = text.split('### English');
  for (const word of ['简体中文', '自己的 AI', '知识库', '使用手册', '界面语言 / Language', '备份', '未签名', '白皮书']) assert.ok(zh.includes(word));
  for (const word of ['Your own AI', 'knowledge base', 'User guide', 'Right-click', 'back up', 'unsigned', 'White paper']) assert.ok(en.includes(word));
  assert.doesNotMatch(en.split('[Apache-2.0]')[0], /\p{Script=Han}/u);
  for (const part of [zh, en]) {
    for (const key of ['Start.bat', 'Get-FileHash', '%LOCALAPPDATA%\\DouBearSolo', status]) assert.ok(part.includes(key), key);
    const names = [...part.matchAll(/\/releases\/download\/v0\.6\.12\/([^)]+)/g)].map(m => m[1]);
    assert.deepEqual(names.sort(), [...stableDownloads, sumName].sort());
    for (const key of ['guide', 'reference']) {
      const file = 'desktop/cli/' + key + (part === en ? '.en.md' : '.md');
      assert.ok(part.includes('https://github.com/' + slug + '/blob/v0.6.12/' + file));
      assert.ok(currentFiles.has(file));
    }
  }
  const board = fs.readFileSync(path.join(repo, 'desktop/town.html'), 'utf8');
  assert.match(board, /id="openHandbook"[^>]+data-msg="board\.handbook/);
  assert.ok(fs.readFileSync(path.join(repo, 'desktop/language-menu.cjs'), 'utf8').includes('界面语言 / Language'));
  assert.throws(() => description('v0.6.12/../../main', currentFiles));
});

test('旧版标签只展示已有文件，英文区明确标注仅中文的白皮书和参考，缺 CLI 时省略', () => {
  const commit = 'a'.repeat(40);
  const files = releaseFiles(commit, (cmd, ...args) => {
    assert.equal(cmd, 'ls-tree');
    assert.deepEqual(args.slice(0, 4), ['-r', '--name-only', commit, '--']);
    return ['desktop/cli/doubear.cjs', 'desktop/cli/guide.md', 'desktop/cli/reference.md'].join('\n');
  });
  const text = description('v0.6.0', files);
  assert.match(text, /White paper \(Chinese\)/);
  assert.match(text, /Command reference \(Chinese\)/);
  assert.doesNotMatch(text, /\.en\.md|使用手册|User guide|Right-click|整理知识库|organize your knowledge base/i);
  for (const key of ['guide', 'reference']) assert.ok(text.includes('/blob/v0.6.0/desktop/cli/' + key + '.md'));
  assert.doesNotMatch(description('v0.5.16', new Set()), /CLI|doubear\.cjs|desktop\/cli|使用手册|界面语言/);
});

const sections = ['cover', 'ai', 'kb', 'desktop', 'layout', 'daily', 'data'];
const home = 'https://github.com/' + slug;
const latest = home + '/releases/latest';
for (const lang of ['zh', 'en']) {
  const english = lang === 'en';
  const file = english ? 'README.en.md' : 'README.md';
  test(file + ' 首图和六节功能图使用本语言的真实 WebP，先展示自己的 AI 与知识库', () => {
    const readme = fs.readFileSync(path.join(repo, file), 'utf8');
    assert.doesNotMatch(readme, /<\/?(?:p|a|img|table|details|summary|strong|br)\b|\.mp4\b|mailto:|[\w.+-]+@[\w.-]+\.\w+/i);
    const images = [...readme.matchAll(/!\[([^\]\n]*)\]\(([^)]+)\)/g)];
    assert.deepEqual(images.map(m => m[2]), sections.map(name => 'docs/showcase/notepair/' + name + '-' + lang + '.webp'));
    const blocks = readme.split(/^## /m);
    const subjects = english
      ? [/NotePair/, /your own AI/i, /knowledge base/i, /desktop/i, /photo/i, /day|digest/i, /model/i]
      : [/NotePair/, /自己的 AI/, /知识库/, /桌面/, /照片|相纸/, /每日|待办/, /模型/];
    for (const [i, [markup, alt, image]] of images.entries()) {
      assert.ok(alt.trim() && blocks[i].includes(markup), image);
      assert.match(blocks[i].split('\n')[0] || '', i ? subjects[i] : /Windows/);
      assert.match(blocks[i].replace(markup, ''), subjects[i]);
      assert.equal(/\p{Script=Han}/u.test(alt), !english, image);
      const data = fs.readFileSync(path.join(repo, image));
      assert.equal(data.toString('ascii', 0, 4), 'RIFF', image);
      assert.equal(data.toString('ascii', 8, 12), 'WEBP', image);
      assert.equal(data.readUInt32LE(4) + 8, data.length, image);
    }
    for (const term of english
      ? ['CLI', 'journal', 'knowledge base', 'reference image', 'white paper', 'checklist', 'desktop', 'new note', 'YouBear']
      : ['CLI', '个人资料库', '日记', '知识库', '参考图', '白皮书', '清单', '桌面', '新贴', '有熊']) {
      assert.ok(readme.includes(term), '缺少介绍：' + term);
    }
    const cli = String.raw`.\resources\node.exe .\resources\app\cli\doubear.cjs `;
    assert.ok(readme.indexOf(cli + 'status') >= 0 && readme.indexOf(cli + 'status') < readme.indexOf(cli + 'jot '));
  });

  test(file + ' 两版互链、下载与校验、文档和页内锚点都可用', () => {
    const readme = fs.readFileSync(path.join(repo, file), 'utf8');
    const links = [...readme.matchAll(/(?<!!)\[[^\]\n]+\]\(([^)]+)\)/g)].map(m => m[1]);
    const anchors = new Set([...readme.matchAll(/^#{1,6} (.+)$/gm)].map(m => '#' + m[1].toLowerCase().replaceAll(' ', '-')));
    const downloads = ['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip', 'SHA256SUMS.txt']
      .map(name => latest + '/download/' + name);
    const other = english ? 'README.md' : 'README.en.md';
    const top = readme.split('![')[0];
    for (const href of [other, downloads[0]]) assert.ok(top.includes('](' + href + ')'), href);
    const required = [other, latest, ...downloads, home + '/issues', 'http://127.0.0.1:16831/admin',
      'LICENSE', 'NOTICE', 'ARTWORK.md', 'THIRD_PARTY_NOTICES.md', 'CONTRIBUTING.md', 'docs/开发与打包.md', 'scripts/public-host/使用说明.md',
      ...['guide', 'reference'].map(name => 'desktop/cli/' + name + (english ? '.en.md' : '.md'))];
    for (const href of required) assert.ok(links.includes(href), '缺少链接：' + href);
    if (!english) assert.ok(anchors.has('#什么时候需要说明来源'), '贡献说明链接的锚点');
    for (const href of links) {
      if (href.startsWith('#')) assert.ok(anchors.has(href), href);
      else if (/^https?:/.test(href)) assert.ok(required.includes(href), href);
      else assert.ok(fs.statSync(path.join(repo, href)).isFile(), href);
    }
  });
}

function candidate(t) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'notepair-release-'));
  t.after(() => temp.remove());
  const root = temp.path;
  const version = '0.6.12', commit = '1'.repeat(40), tag = 'v' + version;
  const body = description(tag, currentFiles);
  const dir = fs.mkdtempSync(path.join(root, tag + '-'));
  const folder = path.join(dir, 'assets');
  fs.mkdirSync(folder);
  for (const name of stableDownloads) fs.writeFileSync(path.join(folder, name), 'demo-' + name);
  const checksums = finishPackage(dir, body);
  const sample = path.join(dir, 'sample');
  fs.mkdirSync(sample);
  const fixture = path.join(sample, 'sample.json');
  fs.writeFileSync(fixture, JSON.stringify({ version, test: true }));
  const record = { version, commit, folder: path.basename(dir), checksums, sample: sha(fixture) + '  sample.json' };
  const target = { version, commit, body };
  return { dir, folder, sample, fixture, record, target, root, tag };
}

test('试用及正式候选只有四件，校验清单只列三件程序，内部记录包含清单本身', t => {
  const { dir, folder, record, target, root } = candidate(t);
  const assets = reviewCandidate(record, target, root);
  assert.deepEqual(assets.map(a => a.name), [...stableDownloads, sumName]);
  assert.deepEqual(assets.map(a => a.type), ['application/octet-stream', 'application/octet-stream', 'application/zip', 'text/plain']);
  const lines = assets.map(a => sha(a.file) + '  ' + a.name + '\n');
  assert.equal(record.checksums, lines.join(''));
  assert.equal(fs.readFileSync(path.join(folder, sumName), 'utf8'), lines.slice(0, 3).join(''));
  assert.equal(fs.readFileSync(path.join(dir, 'release.md'), 'utf8'), target.body + '\n');
  assert.throws(() => finishPackage(dir, target.body));
});

test('上版升级样本独立于旧七附件记录，旧候选绝不复用，不删样本或缓存', t => {
  const { dir, folder, sample, record, target, root } = candidate(t);
  for (const i of [1, 2, 3]) fs.writeFileSync(path.join(folder, i + '.mp4'), 'legacy');
  const previous = { ...record, checksums: 'legacy', commit: 'e'.repeat(40) };
  assert.equal(sampleFor(previous, root), sample);
  assert.throws(() => assetsAt(dir), /清单外/);
  assert.throws(() => reviewCandidate(previous, { ...target, commit: previous.commit }, root), /清单外/);
  assert.equal(fs.readdirSync(folder).length, 7);
  assert.equal(sampleFor(previous, root), sample);
});

test('缺件、多件、错误文件名、空件、目录以及摘要错配均停止', t => {
  for (const mode of ['缺件', '多件', '错名', '空件', '目录', '改包', '改清单']) {
    const { dir, folder } = candidate(t);
    const file = path.join(folder, stableDownloads[0]);
    if (mode === '缺件') fs.unlinkSync(file);
    if (mode === '多件') fs.writeFileSync(path.join(folder, 'extra.txt'), 'demo');
    if (mode === '错名') fs.renameSync(file, path.join(folder, 'another.exe'));
    if (mode === '空件') fs.truncateSync(file);
    if (mode === '目录') { fs.unlinkSync(file); fs.mkdirSync(file); }
    if (mode === '改包') fs.appendFileSync(file, 'diff');
    if (mode === '改清单') fs.appendFileSync(path.join(folder, sumName), 'another');
    assert.throws(() => assetsAt(dir), /清单|缺少|普通文件/, mode);
  }
});

test('缓存核对上次验证样本、提交、目录、内容、试用说明与本版样本', t => {
  const { dir, fixture, record, target, root } = candidate(t);
  const previous = { version: '0.6.0', sample: 'demo' };
  target.previous = previous;
  record.previous = previous.version;
  record.previousSample = hash(previous.sample);
  assert.equal(reviewCandidate(record, target, root).length, 4);
  for (const change of [{ previous: '0.5.16' }, { previousSample: undefined }, { previousSample: hash('other') },
    { version: '0.5.16' }, { commit: '2'.repeat(40) }, { folder: '../other' },
    { folder: 'v0.6.11-abc123' }, { checksums: 'stale' }]) {
    assert.throws(() => reviewCandidate({ ...record, ...change }, target, root));
  }
  fs.appendFileSync(path.join(dir, 'release.md'), 'changed');
  assert.throws(() => reviewCandidate(record, target, root), /说明/);
  fs.appendFileSync(fixture, ' ');
  assert.throws(() => sampleFor(record, root), /虚构手账/);
});

test('版本用数字比较，拒绝路径和缺段版本号', () => {
  assert.ok(newer('0.5.10', '0.5.9'));
  assert.ok(!newer('0.4.99', '0.5.0'));
  assert.ok(!newer('0.5.1', '0.5.1'));
  assert.throws(() => newer('0.5', '0.5.1'));
  assert.throws(() => newer('../0.5.11', '0.5.1'));
});

test('拦截个人地址配置、数据库、凭据和路径越界', () => {
  for (const value of ['desktop/app-config.json', 'data/private.jpg', 'config/local.yaml', 'journal/d.txt', 'doubear.sqlite', '.env', 'a/test.pfx', '../notes', 'docs/.local/m.txt']) {
    assert.throws(() => checkPath(value));
  }
  assert.throws(() => inspectText('示例', Buffer.from('sk-' + 'x'.repeat(32))));
  assert.throws(() => inspectText('示例', Buffer.from('https://' + 'name:password' + '@example.org')));
  checkPath('desktop/public-edition.cjs');
});

function gitMock(mode) {
  const commit = 'a'.repeat(40), base = 'b'.repeat(40);
  const plan = { commit, tag: 'v0.5.16' };
  const pushes = [];
  const command = (name, ...args) => {
    if (name === 'remote') return mode === '地址错误' && args.includes('--push') ? 'other' : remote;
    if (name === 'ls-remote') {
      const tag = mode === '同名标签' ? '\n' + base + '\trefs/tags/' + plan.tag : '';
      return (pushes.length ? commit : base) + '\trefs/heads/main' + tag;
    }
    if (name === 'merge-base') return mode === '已包含' ? commit : mode === '分叉' ? 'c'.repeat(40) : base;
    if (name === 'log') return mode === '旧配置' ? 'desktop/app-config.json' : 'README.md';
    assert.equal(name, 'push');
    pushes.push(args);
  };
  return { commit, pushes, run: () => syncSource(plan, command) };
}

test('只快进到所选提交，不推本机其他标签，不回退 main', () => {
  const s = gitMock('快进');
  s.run();
  assert.deepEqual(s.pushes, [['--no-follow-tags','--recurse-submodules=no','origin',s.commit + ':refs/heads/main']]);
  const ahead = gitMock('已包含');
  ahead.run();
  assert.equal(ahead.pushes.length, 0);
});

test('错误地址、冲突标签、远端分叉或历史含个人配置时不推送', () => {
  for (const mode of ['地址错误', '同名标签', '分叉', '旧配置']) {
    const s = gitMock(mode);
    assert.throws(s.run);
    assert.equal(s.pushes.length, 0);
  }
});

function mock(t) {
  const { target, dir, tag } = candidate(t);
  const plan = { ...target, tag, assets: assetsAt(dir) };
  const state = { repo: { full_name: slug, default_branch: 'main', private: false, permissions: { push: true } },
    actions: [], releases: [], draft: null, plan, requests: 0 };
  const api = async (method, route, data, type) => {
    state.requests++;
    if (method === 'GET' && route === '') return state.repo;
    if (method === 'GET' && route.startsWith('/releases?')) return state.releases;
    if (method === 'POST' && route === '/releases') {
      assert.equal(data.draft, true);
      assert.equal(data.name, 'NotePair ' + plan.tag);
      assert.equal(data.body, target.body);
      state.actions.push('草稿');
      state.draft = { ...data, id: 7, assets: [] };
      return state.draft;
    }
    if (method === 'POST' && route.startsWith('/releases/7/assets?name=')) {
      assert.ok(Buffer.isBuffer(data));
      const name = decodeURIComponent(route.split('=')[1]);
      const asset = plan.assets.find(a => a.name === name);
      assert.equal(type, asset.type);
      assert.equal(hash(data), asset.digest);
      state.actions.push('上传');
      const receipt = { name: asset.name, state: 'uploaded', size: data.length, digest: 'sha256:' + (state.bad ? '0' : asset.digest) };
      state.draft.assets.push(receipt);
      return receipt;
    }
    if (method === 'GET' && route === '/releases/7') {
      state.actions.push('复核');
      if (state.changed) state.draft.assets.push({ name: 'private.json' });
      return state.draft;
    }
    assert.equal(method, 'PATCH');
    assert.equal(route, '/releases/7');
    assert.deepEqual(data, { draft: false, prerelease: false, make_latest: 'true' });
    state.actions.push('发布');
    return { ...state.draft, ...data };
  };
  state.run = () => publish(plan, api, () => state.actions.push('同步'));
  return state;
}

test('先草稿，上传四件并复核后才设为最新正式版', async t => {
  const s = mock(t);
  assert.match(await s.run(), /\/releases\/tag\/v0\.6\.12$/);
  assert.deepEqual(s.actions, ['同步','草稿','上传','上传','上传','上传','复核','发布']);
  assert.deepEqual(s.draft.assets.map(a => a.name), [...stableDownloads, sumName]);
});

test('本地上传计划多件、缺件、重名、摘要或文件错配，连 GitHub 接口都不调用', async t => {
  for (const mutate of [
    list => list.push({ ...list[0], name: 'extra.mp4' }), list => list.pop(),
    list => { list[0] = list[1]; }, list => { list[0].digest = '0'.repeat(64); },
    list => fs.appendFileSync(list[0].file, 'changed'),
    list => {
      const asset = list.at(-1);
      fs.writeFileSync(asset.file, 'stale');
      asset.digest = sha(asset.file);
      asset.size = fs.statSync(asset.file).size;
    },
  ]) {
    const s = mock(t);
    mutate(s.plan.assets);
    await assert.rejects(s.run());
    assert.equal(s.requests, 0);
    assert.deepEqual(s.actions, []);
  }
});

test('上传校验失败或草稿加入额外附件，不能上线', async t => {
  for (const flag of ['bad', 'changed']) {
    const s = mock(t);
    s[flag] = true;
    await assert.rejects(s.run(), /不一致|草稿已改变/);
    assert.equal(s.actions.includes('发布'), false);
  }
});

test('仓库、已发布版本、前版样本不符时，连源码都不推', async t => {
  for (const tag of ['v0.6.12', 'v0.6.13', 'v0.6.0', null]) {
    const s = mock(t);
    if (tag) s.releases = [{ tag_name: tag, draft: false, prerelease: false }];
    else s.repo.full_name = 'other/repository';
    await assert.rejects(s.run());
    assert.deepEqual(s.actions, []);
  }
});

test('已有草稿只复用相同版本、提交、说明和附件，上传中断只补缺件', async t => {
  const s = mock(t);
  await s.run();
  s.releases = [s.draft];
  s.actions.length = 0;
  await s.run();
  assert.deepEqual(s.actions, ['同步','复核','发布']);
  s.draft.assets.pop();
  s.actions.length = 0;
  await s.run();
  assert.deepEqual(s.actions, ['同步','上传','复核','发布']);
  s.actions.length = 0;
  for (const change of [
    { body: 'changed' }, { name: 'old' }, { prerelease: true }, { target_commitish: '3'.repeat(40) },
    { assets: [...s.draft.assets, s.draft.assets[0]] }, { assets: [{ ...s.draft.assets[0], digest: 'stale' }] },
  ]) {
    s.releases = [{ ...s.draft, ...change }];
    await assert.rejects(s.run());
    assert.deepEqual(s.actions, []);
  }
  s.releases = [s.draft];
  s.draft.assets.push({ name: 'extra.txt' });
  await assert.rejects(s.run(), /额外文件/);
  assert.deepEqual(s.actions, []);
});
