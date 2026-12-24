import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { options, confirmed, releaseFiles, description, copyPrograms, assetsAt, finishPackage, reviewCandidate, sampleFor, signingFor } from '../release-public.mjs';
import { checkPath, inspectText, remote, repo, hash, sha, slug } from './build.mjs';
import { approval, brandedDownloads, checkChannel, checksums, programNames, publish, newer, releaseTag, syncSource } from './github.mjs';
import { checkSetup } from './verify.mjs';
import { createKey, signRelease } from '../sign-official.mjs';
import feed from '../../desktop/official-feed.cjs';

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
const manualNames = version => ['Setup.exe', 'Client.exe', 'Host.zip'].map(suffix => 'NotePair-' + version + '-' + suffix);
const sumName = 'SHA256SUMS.txt';
const currentFiles = releaseFiles(null);
const status = String.raw`.\resources\node.exe .\resources\app\cli\doubear.cjs status`;

test('本地演练的双语说明提供四个固定下载入口、手册、语言切换及本版 CLI', () => {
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

const home = 'https://github.com/' + slug;
const latest = home + '/releases/latest';
const illustrations = [
  ['top', 'banner'], ['top', 'travel'], ['sea', 'sea'], ['wall', 'wall'],
  ['pocket', 'pocket'], ['tomorrow', 'carry'], ['kb', 'kb'], ['start', 'data']
];
const demos = ['travel', 'sea', 'wall', 'pocket', 'kb'];

function checkWebP(image) {
  const data = fs.readFileSync(path.join(repo, image));
  assert.equal(data.toString('ascii', 0, 4), 'RIFF', image);
  assert.equal(data.toString('ascii', 8, 12), 'WEBP', image);
  assert.equal(data.readUInt32LE(4) + 8, data.length, image);
}

function readmeLinks(text) {
  return [...text.matchAll(/(?<!!)\[[^\]\n]+\]\(([^)]+)\)|<a\b[^>]*\bhref="([^"]+)"/gi)].map(m => m[1] ?? m[2]);
}

// 首页可以在正式发布后再改。切换时须同时替换两种语言的三个入口和对应校验表。
function homeDownloads(links) {
  const direct = home + '/releases/download/';
  const fixed = latest + '/download/';
  const files = links.filter(url => url.startsWith(direct) || url.startsWith(fixed));
  const pinned = files.find(url => url.startsWith(direct));
  let expected = [...stableDownloads, sumName].map(name => fixed + name);
  if (pinned) {
    const tag = pinned.slice(direct.length).split('/')[0];
    assert.match(tag, /^v\d+\.\d+\.\d+$/);
    const version = tag.slice(1);
    assert.ok(feed.compareVersions(version, '0.7.1') >= 0, '旧版没有带版本的 NotePair 附件');
    expected = [...manualNames(version), sumName].map(name => direct + tag + '/' + name);
  }
  assert.deepEqual(new Set(files), new Set(expected), '下载包和校验文件须来自同一版');
  return expected;
}

// 国内入口由品牌线按需放到首页。0.7.0 在 CNB 只放了三包，之后校验表须与三包同版。
function domesticLinks(downloads) {
  const repo = 'https://cnb.cool/' + slug;
  const root = repo + '/-/releases/';
  const links = [repo, root + 'latest'];
  if (downloads[0].startsWith(latest + '/download/')) {
    for (const file of stableDownloads) {
      links.push(root + 'latest/download/' + file, root + 'download/v0.7.0/' + file);
    }
  } else {
    for (const url of downloads) links.push(url.replace(home + '/releases/', root));
  }
  return links;
}

test('首页可从四条固定直链切换至同一正式版，拒绝新旧混用、标签和文件名错版', () => {
  const fixed = [...stableDownloads, sumName].map(file => latest + '/download/' + file);
  const pinned = [...manualNames('0.7.1'), sumName].map(file => home + '/releases/download/v0.7.1/' + file);
  for (const urls of [fixed, pinned]) assert.deepEqual(homeDownloads([...urls, urls[0]]), urls);
  assert.throws(() => homeDownloads([...pinned.slice(0, 3), fixed[3]]));
  assert.throws(() => homeDownloads([...pinned, ...fixed]));
  assert.throws(() => homeDownloads(pinned.map(url => url.replace('/v0.7.1/', '/v0.7.2/'))));
  assert.throws(() => homeDownloads(pinned.map(url => url.replaceAll('0.7.1', '0.7.0'))));
  const cnb = 'https://cnb.cool/BearDouDou/NotePair/-/releases/';
  assert.ok(domesticLinks(fixed).includes(cnb + 'latest/download/DouBear-Solo-win-x64.exe'));
  assert.ok(!domesticLinks(fixed).includes(cnb + 'latest/download/' + sumName));
  assert.ok(domesticLinks(pinned).includes(cnb + 'download/v0.7.1/NotePair-0.7.1-Setup.exe'));
  assert.ok(!domesticLinks(pinned).includes(cnb + 'download/v0.7.2/NotePair-0.7.2-Client.exe'));
});

for (const lang of ['zh', 'en']) {
  const english = lang === 'en';
  const file = english ? 'README.en.md' : 'README.md';
  test(file + ' 双语图序、循环演示、减少动画静帧及 AI 操作说明', () => {
    const readme = fs.readFileSync(path.join(repo, file), 'utf8');
    assert.doesNotMatch(readme, /<(?:script|iframe|video|audio)\b|\.mp4\b|mailto:|[\w.+-]+@[\w.-]+\.\w+/i);
    const asset = (name, ext) => 'docs/showcase/notepair/' + name + '-' + lang + '.' + ext;
    const images = readme.match(/<img\b[^>]*>/gi) ?? [];
    assert.equal(images.length, illustrations.length);
    for (const [i, [section, name]] of illustrations.entries()) {
      const image = asset(name, demos.includes(name) ? 'gif' : 'webp');
      const block = readme.split('<a name="' + section + '">')[1]?.split('<a name=')[0];
      assert.ok(block?.includes(images[i]), section + ' 缺图：' + image);
      assert.equal(images[i].match(/\bsrc="([^"]+)"/)?.[1], image);
      const alt = images[i].match(/\balt="([^"]+)"/)?.[1];
      assert.ok(alt?.trim(), image);
      assert.equal(/\p{Script=Han}/u.test(alt), !english, image);
      if (!demos.includes(name)) checkWebP(image);
    }
    const pictures = readme.match(/<picture>[\s\S]*?<\/picture>/gi) ?? [];
    assert.equal(pictures.length, demos.length);
    for (const [i, name] of demos.entries()) {
      const gif = asset(name, 'gif');
      const still = asset(name === 'travel' ? 'still' : name, 'webp');
      const source = pictures[i].match(/<source\b[^>]*>/)?.[0];
      assert.ok(source && pictures[i].indexOf(source) < pictures[i].indexOf('<img'), gif);
      assert.match(source, /media="\(prefers-reduced-motion:\s*reduce\)"/);
      assert.equal(source.match(/\bsrcset="([^"]+)"/)?.[1], still);
      assert.ok(pictures[i].includes('src="' + gif + '"'), gif);
      checkWebP(still);
      const data = fs.readFileSync(path.join(repo, gif));
      assert.equal(data.toString('ascii', 0, 6), 'GIF89a', gif);
      assert.ok(data.includes('NETSCAPE2.0\x03\x01\x00\x00\x00'), '缺少无限循环：' + gif);
      assert.equal(data.at(-1), 0x3b, gif);
    }
    const intro = readme.split('<a name="sea">')[0];
    assert.match(intro, english ? /your own AI/i : /自己的 AI/);
    assert.match(intro, english ? /simulat/i : /模拟/);
    const updates = readme.split('<a name="updates">')[1]?.split('<a name=')[0] ?? '';
    for (const term of english
      ? ['0.7.0', 'back up', 'upgrade manually once', 'when idle', 'Automatically install official updates', 'Update to…', 'reconnect']
      : ['0.7.0', '先备份', '手动升级一次', '空闲时', '自动安装官方新版', '升级到…', '补更']) {
      assert.ok(updates.includes(term), '缺少升级说明：' + term);
    }
    for (const term of ['%LOCALAPPDATA%\\DouBearSolo', '%LOCALAPPDATA%\\DouBearHost\\journal', 'NotePair-update.json', 'Start-LAN.bat', 'Get-FileHash']) {
      assert.ok(readme.includes(term), '缺少安装说明：' + term);
    }
    assert.match(readme, english ? /By hand/ : /自己动手/);
    assert.match(readme, english ? /Source builds skip official updates/i : /自编译版默认不跟随官方更新/);
    for (const term of ['GitHub', 'CNB', '0.7.1', '0.7.2', ...(english ? ['Letters', 'parcel'] : ['来信', '小包裹'])]) {
      assert.ok(updates.includes(term), '缺少双源更新或版本提示：' + term);
    }
    for (const term of english
      ? ['NotePair', 'YouBear', 'CLI', 'journal', 'knowledge base', 'photos', 'translucent', 'desktop', 'tomorrow']
      : ['NotePair', '有熊', 'CLI', '手账', '知识库', '照片', '半透明', '桌面', '自动带到明天']) {
      assert.ok(readme.includes(term), '缺少介绍：' + term);
    }
    const cli = String.raw`.\resources\node.exe .\resources\app\cli\doubear.cjs `;
    assert.ok(readme.indexOf(status) >= 0 && readme.indexOf(status) < readme.indexOf(cli + 'jot '));
  });

  test(file + ' 两版互链、下载与校验、文档和页内锚点都可用', () => {
    const readme = fs.readFileSync(path.join(repo, file), 'utf8');
    const links = readmeLinks(readme);
    const anchors = new Set([...readme.matchAll(/^#{1,6} (.+)$/gm)].map(m => '#' + m[1].toLowerCase().replaceAll(' ', '-')));
    for (const [, name] of readme.matchAll(/<a name="([^"]+)">/g)) anchors.add('#' + name);
    const downloads = homeDownloads(links);
    // 首页跟随已公开的稳定版，自用版可能已在更高的版本。两个站点需提供同批文件。
    const mirrors = downloads.map(url => url.replace(home + '/releases/', 'https://cnb.cool/' + slug + '/-/releases/'));
    for (const url of mirrors) assert.ok(links.includes(url), '缺少同版国内链接：' + url);
    const other = english ? 'README.md' : 'README.en.md';
    assert.deepEqual(downloads, homeDownloads(readmeLinks(fs.readFileSync(path.join(repo, other), 'utf8'))),
      '中英文首页必须指向同一版');
    const top = readmeLinks(readme.split('<a name="sea">')[0]);
    for (const href of [other, downloads[0], mirrors[0], '#host', '#agent', '#start', '#updates']) assert.ok(top.includes(href), href);
    const required = [other, latest, ...downloads, home + '/issues', 'http://127.0.0.1:16831/admin',
      'LICENSE', 'NOTICE', 'ARTWORK.md', 'THIRD_PARTY_NOTICES.md', 'CONTRIBUTING.md', 'docs/开发与打包.md', 'scripts/public-host/使用说明.md',
      ...['guide', 'reference'].map(name => 'desktop/cli/' + name + (english ? '.en.md' : '.md'))];
    for (const href of required) assert.ok(links.includes(href), '缺少链接：' + href);
    if (!english) assert.ok(anchors.has('#什么时候需要说明来源'), '贡献说明链接的锚点');
    for (const href of links) {
      if (href.startsWith('#')) assert.ok(anchors.has(href), href);
      else if (/^https?:/.test(href)) assert.ok(required.includes(href) || domesticLinks(downloads).includes(href), href);
      else assert.ok(fs.statSync(path.join(repo, href)).isFile(), href);
    }
  });
}

const manifestName = 'NotePair-update.json';
function candidate(t, { version = '0.6.12', phase, previous, keys = crypto.generateKeyPairSync('ed25519') } = {}) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'notepair-release-'));
  t.after(() => temp.remove());
  const root = temp.path;
  const commit = '1'.repeat(40), tag = releaseTag(version, phase);
  const channel = phase ? 'acceptance' : 'stable';
  const identity = { channel, publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const notes = { zh: '更新说明', en: 'Release notes' };
  const body = description(tag, currentFiles, { phase, notes });
  const target = { version, commit, phase, identity, notes, body, previous };
  const dir = fs.mkdtempSync(path.join(root, tag + '-'));
  const folder = path.join(dir, 'assets');
  const out = path.join(dir, 'packages');
  fs.mkdirSync(out);
  fs.mkdirSync(folder);
  const files = {};
  for (const [i, name] of stableDownloads.entries()) {
    const text = 'demo-' + name + version;
    fs.writeFileSync(path.join(out, name.replace('-win-', '-' + version + '-win-')), text);
    if (feed.compareVersions(version, '0.7.1') >= 0) fs.writeFileSync(path.join(out, manualNames(version)[i]), text);
    files[['solo', 'client', 'host'][i]] = { name, size: text.length, sha256: hash(text) };
  }
  const signed = { schema: 1, channel, version, platform: 'win32', arch: 'x64', notes, files };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(signed)), keys.privateKey).toString('base64');
  fs.writeFileSync(path.join(out, manifestName), JSON.stringify({ signed, signature }));
  copyPrograms(out, folder, version, identity);
  const receipt = finishPackage(dir, body, target);
  const sample = path.join(dir, 'sample');
  fs.mkdirSync(sample);
  const fixture = path.join(sample, 'sample.json');
  fs.writeFileSync(fixture, JSON.stringify({ version, test: true }));
  const record = { version, commit, phase, identity, previous: previous?.version, previousSample: previous && hash(previous.sample),
    folder: path.basename(dir), checksums: receipt, sample: sha(fixture) + '  sample.json' };
  return { dir, out, folder, sample, fixture, record, target, root, tag, keys };
}

test('旧版签名候选五件，校验清单只列三件程序，内部记录包含两份清单', t => {
  const { dir, folder, record, target, root } = candidate(t);
  const assets = reviewCandidate(record, target, root);
  assert.deepEqual(assets.map(a => a.name), [...stableDownloads, sumName, manifestName]);
  assert.deepEqual(assets.map(a => a.type), ['application/octet-stream', 'application/octet-stream', 'application/zip', 'text/plain', 'application/json']);
  const lines = assets.map(a => sha(a.file) + '  ' + a.name + '\n');
  assert.equal(record.checksums, lines.join(''));
  assert.equal(fs.readFileSync(path.join(folder, sumName), 'utf8'), lines.slice(0, 3).join(''));
  assert.equal(fs.readFileSync(path.join(dir, 'release.md'), 'utf8'), target.body + '\n');
  assert.throws(() => finishPackage(dir, target.body));
});

test('上版升级样本独立于旧七附件记录，旧候选绝不复用，不删样本或缓存', t => {
  const { dir, folder, sample, record, target, root } = candidate(t);
  fs.unlinkSync(path.join(folder, manifestName));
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
    const { dir, folder, target } = candidate(t);
    const file = path.join(folder, stableDownloads[0]);
    if (mode === '缺件') fs.unlinkSync(file);
    if (mode === '多件') fs.writeFileSync(path.join(folder, 'extra.txt'), 'demo');
    if (mode === '错名') fs.renameSync(file, path.join(folder, 'another.exe'));
    if (mode === '空件') fs.truncateSync(file);
    if (mode === '目录') { fs.unlinkSync(file); fs.mkdirSync(file); }
    if (mode === '改包') fs.appendFileSync(file, 'diff');
    if (mode === '改清单') fs.appendFileSync(path.join(folder, sumName), 'another');
    assert.throws(() => assetsAt(dir, target), /清单|缺少|普通文件/, mode);
  }
});

test('缓存核对上次验证样本、提交、目录、内容、试用说明与本版样本', t => {
  const { dir, fixture, record, target, root } = candidate(t);
  const previous = { version: '0.6.0', sample: 'demo' };
  target.previous = previous;
  record.previous = previous.version;
  record.previousSample = hash(previous.sample);
  assert.equal(reviewCandidate(record, target, root).length, 5);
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
  assert.throws(() => releaseTag('0.6.65536', 'A'));
});

test('拦截个人地址配置、数据库、凭据和路径越界', () => {
  for (const value of ['desktop/app-config.json', 'data/private.jpg', 'config/local.yaml', 'journal/d.txt', 'doubear.sqlite', '.env', 'a/test.pfx', '../notes', 'docs/.local/m.txt']) {
    assert.throws(() => checkPath(value));
  }
  assert.throws(() => inspectText('示例', Buffer.from('sk-' + 'x'.repeat(32))));
  assert.throws(() => inspectText('示例', Buffer.from('https://' + 'name:password' + '@example.org')));
  checkPath('desktop/public-edition.cjs');
});

function gitMock(mode, tag = 'v0.5.16') {
  const commit = 'a'.repeat(40), base = 'b'.repeat(40);
  const plan = { commit, tag };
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

function mock(t, options) {
  const { target, dir, tag, record, keys } = candidate(t, options);
  const plan = { ...target, tag, approved: approval(target.version, target.phase, target.previous), assets: assetsAt(dir, target) };
  const state = { repo: { full_name: slug, default_branch: 'main', private: false, permissions: { push: true } },
    actions: [], releases: [], draft: null, plan, requests: 0, record, keys };
  const api = async (method, route, data, type) => {
    state.requests++;
    if (method === 'GET' && route === '') return state.repo;
    if (method === 'GET' && route.startsWith('/releases?')) return state.releases;
    if (method === 'POST' && route === '/releases') {
      assert.equal(data.draft, true);
      assert.equal(data.prerelease, !!target.phase);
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
    assert.deepEqual(data, { draft: false, prerelease: !!target.phase, make_latest: target.phase ? 'false' : 'true' });
    state.actions.push('发布');
    return { ...state.draft, ...data };
  };
  state.run = () => publish(plan, api, () => state.actions.push('同步'));
  return state;
}

test('旧版先建草稿，上传五件并复核后才设为最新正式版', async t => {
  const s = mock(t);
  assert.match(await s.run(), /\/releases\/tag\/v0\.6\.12$/);
  assert.deepEqual(s.actions, ['同步','草稿','上传','上传','上传','上传','上传','复核','发布']);
  assert.deepEqual(s.draft.assets.map(a => a.name), [...stableDownloads, sumName, manifestName]);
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

test('验收入口只认交互式明确阶段和版本，不接收发布开关或脏工作区', () => {
  const choice = (args, interactive = true, dirty = false) => options(args, interactive, dirty, '0.6.17');
  for (const phase of ['A', 'B']) {
    const flag = '--acceptance-' + phase.toLowerCase(), args = [flag, '0.6.18'];
    assert.deepEqual(choice(args), { phase, preview: false, version: args[1] });
    for (const invalid of [[flag], [...args, '--yes'], [flag, 'v0.6.18'], [flag, '0.6.18-beta']]) {
      assert.throws(() => choice(invalid));
    }
    assert.throws(() => choice(args, false));
    assert.throws(() => choice(args, true, true));
    assert.equal(confirmed('发布 v0.6.18', args[1], phase, { version: '0.6.17', phase: 'A' }), false);
  }
  assert.throws(() => approval('0.6.18', 'B'));
  assert.throws(() => approval('0.6.18', 'B', { phase: 'A', version: '0.6.18' }));
});

test('验收只用远端已有提交，不推 main 或稳定标签', () => {
  for (const mode of ['已包含', '快进', '分叉', '同名标签', '地址错误']) {
    const g = gitMock(mode, 'np-check-v0.6.18');
    if (mode === '已包含') g.run();
    else assert.throws(g.run);
    assert.deepEqual(g.pushes, []);
  }
});

test('临时密钥签名，带版本的构建文件变为固定附件，三端只认自己的签名配置', async t => {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'notepair-sign-'));
  t.after(() => temp.remove());
  const file = name => path.join(temp.path, name);
  const env = { NOTEPAIR_ACCEPTANCE_KEY_FILE: file('验收.pem'), NOTEPAIR_STABLE_KEY_FILE: file('正式.pem'),
    NOTEPAIR_RELEASE_NOTES_FILE: file('说明.json') };
  createKey(env.NOTEPAIR_ACCEPTANCE_KEY_FILE);
  createKey(env.NOTEPAIR_STABLE_KEY_FILE);
  const notes = { zh: '新版可以从主机更新。', en: 'Clients can now update from the server.' };
  fs.writeFileSync(env.NOTEPAIR_RELEASE_NOTES_FILE, JSON.stringify(notes));
  assert.throws(() => signingFor('A', {}));
  assert.throws(() => signingFor('A', { ...env, NOTEPAIR_STABLE_KEY_FILE: env.NOTEPAIR_ACCEPTANCE_KEY_FILE }));
  const signing = signingFor('A', env);
  const { identity } = signing;
  const stable = signingFor(undefined, env, { identity });
  assert.throws(() => signingFor(undefined, env, { identity: stable.identity }));
  assert.notEqual(stable.identity.publicKey, identity.publicKey);
  assert.deepEqual(signing.notes, notes);
  for (const edition of ['Solo', 'Client', 'Host']) {
    const setup = { edition: edition.toLowerCase() };
    if (edition !== 'Host') setup.serverUrl = 'http://127.0.0.1:16831';
    checkSetup(setup, edition);
    assert.throws(() => checkSetup(setup, edition, identity));
    setup.officialUpdate = identity;
    checkSetup(setup, edition, identity);
    assert.throws(() => checkSetup(setup, edition, stable.identity));
    assert.throws(() => checkSetup({ ...setup, localBuild: {} }, edition, identity));
    assert.throws(() => checkSetup({ ...setup, officialUpdate: { ...identity, keyFile: '' } }, edition, identity));
  }
  const version = '0.6.18', out = file('assets');
  fs.mkdirSync(out);
  const built = name => path.join(out, name.replace('-win-', '-' + version + '-win-'));
  for (const name of stableDownloads) fs.writeFileSync(built(name), 'test-' + name);
  await signRelease({ ...identity, keyFile: signing.keyFile, notesFile: signing.notesFile, out, version });
  for (const name of stableDownloads) fs.renameSync(built(name), path.join(out, name));
  const target = { version, notes, identity, phase: 'A' };
  const body = description(releaseTag(version, 'A'), currentFiles, target);
  for (const text of [notes.zh, notes.en, '升级验收 A', 'Upgrade test A', '先手动升级一次', 'one manual upgrade']) {
    assert.ok(body.includes(text));
  }
  assert.equal(body.split('/releases/download/np-check-v0.6.18/').length - 1, 10);
  assert.doesNotMatch(body, /\/latest|\.pem/);
  const receipt = finishPackage(temp.path, body, target);
  assert.ok(receipt.includes(manifestName));
  assert.equal(assetsAt(temp.path, target).length, 5);
  assert.throws(() => assetsAt(temp.path, { ...target, notes: stable.notes, identity: stable.identity }));
  assert.throws(() => assetsAt(temp.path, { ...target, notes: { ...notes, zh: '变动' } }));
  assert.throws(() => assetsAt(temp.path, { ...target, version: '0.6.19' }));
  fs.writeFileSync(env.NOTEPAIR_RELEASE_NOTES_FILE, JSON.stringify({ ...notes, zh: 'sk-' + 'z'.repeat(33) }));
  assert.throws(() => signingFor('B', env), /疑似密钥/);
});

test('无签名包可以本机演练，旧记录和不符的签名都不能上传', async t => {
  const s = mock(t);
  const dir = path.dirname(path.dirname(s.plan.assets[0].file));
  fs.unlinkSync(s.plan.assets.pop().file);
  assert.equal(assetsAt(dir).length, 4);
  await assert.rejects(s.run());
  assert.equal(s.requests, 0);
  const x = mock(t);
  const manifest = x.plan.assets.at(-1);
  const envelope = JSON.parse(fs.readFileSync(manifest.file, 'utf8'));
  envelope.signed.notes.zh = '内容已改变';
  fs.writeFileSync(manifest.file, JSON.stringify(envelope));
  manifest.digest = sha(manifest.file);
  manifest.size = fs.statSync(manifest.file).size;
  await assert.rejects(x.run(), /签名/);
  assert.equal(x.requests, 0);
  const y = mock(t);
  const [solo, client, host, sums] = y.plan.assets;
  fs.appendFileSync(solo.file, 'changed');
  solo.digest = sha(solo.file);
  solo.size = fs.statSync(solo.file).size;
  fs.writeFileSync(sums.file, [solo, client, host].map(a => a.digest + '  ' + a.name + '\n').join(''));
  sums.digest = sha(sums.file);
  await assert.rejects(y.run(), /签名清单与程序内容不符/);
  assert.equal(y.requests, 0);
});

test('验收先只能查到 A，确认两版均已使用且有样例后单独发 B，两个预发布都不替换 latest', async t => {
  const a = mock(t, { phase: 'A' });
  const stable = { tag_name: 'v0.7.0', draft: false, prerelease: false };
  a.releases = [stable];
  assert.match(await a.run(), /\/releases\/tag\/np-check-v0\.6\.12$/);
  const remote = [{ ...a.draft, draft: false }, stable];
  const manifests = new Map();
  const add = state => manifests.set('https://github.com/' + slug + '/releases/download/' + state.plan.tag + '/' + manifestName,
    fs.readFileSync(state.plan.assets.at(-1).file, 'utf8'));
  const discover = () => feed.discover(a.plan.identity, { fetchImpl: async url => {
    if (url === 'https://api.github.com/repos/' + slug + '/releases?per_page=30') return Response.json(remote);
    assert.ok(manifests.has(url));
    return new Response(manifests.get(url));
  } });
  add(a);
  assert.equal((await discover()).signed.version, '0.6.12');
  const b = mock(t, { phase: 'B', version: '0.6.13', previous: a.record, keys: a.keys });
  assert.match(b.plan.approved, /A v0\.6\.12 两版可用且已有样例，发布验收 B v0\.6\.13/);
  const confirmedB = b.plan.approved;
  b.plan.approved = '发布验收 B v0.6.13';
  await assert.rejects(b.run(), /确认/);
  assert.equal(b.requests, 0);
  assert.equal((await discover()).signed.version, '0.6.12');
  b.plan.approved = confirmedB;
  for (const mismatch of [[], [{ ...remote[0], target_commitish: '2'.repeat(40) }],
    [{ ...remote[0], assets: remote[0].assets.slice(0, 4) }],
    [{ ...remote[0], assets: remote[0].assets.map(asset => ({ ...asset, digest: 'sha256:' + 'a'.repeat(64) })) }]]) {
    b.releases = mismatch;
    await assert.rejects(b.run());
    assert.deepEqual(b.actions, []);
  }
  b.releases = remote;
  assert.match(await b.run(), /\/releases\/tag\/np-check-v0\.6\.13$/);
  add(b);
  remote.push({ ...b.draft, draft: false });
  assert.equal((await discover()).signed.version, '0.6.13');
  const formal = mock(t);
  formal.releases = remote.filter(item => item.prerelease);
  assert.match(await formal.run(), /\/releases\/tag\/v0\.6\.12$/);
});

test('验收不允许跳过 A、重复阶段或换密钥，正式版独立校验', t => {
  const a = candidate(t, { phase: 'A' });
  const b = candidate(t, { phase: 'B', version: '0.6.13', previous: a.record, keys: a.keys });
  const stable = candidate(t, { version: '0.6.14' });
  assert.throws(() => checkChannel({ ...b.target, previous: undefined }));
  assert.throws(() => checkChannel({ ...b.target, phase: 'A' }));
  assert.throws(() => checkChannel({ ...b.target, identity: stable.target.identity }));
  assert.throws(() => checkChannel({ ...b.target, identity: { ...stable.target.identity, channel: 'acceptance' } }));
  assert.throws(() => checkChannel({ ...stable.target, previous: b.record }));
  assert.throws(() => checkChannel({ ...stable.target, previous: { version: '0.6.13', identity: a.target.identity } }));
  assert.equal(checkChannel({ ...stable.target, previous: { version: '0.6.0' } }), 'v0.6.14');
});

test('正式版首次接入沿用旧版样本，后续复核同一公钥及已发布回执，验收候选不能冒用', async t => {
  const first = mock(t, { previous: { version: '0.6.0', sample: 'old' } });
  first.releases.push({ tag_name: 'v0.6.0', draft: false, prerelease: false });
  await first.run();
  assert.equal(first.plan.body.split('/releases/download/v0.6.12/').length - 1, 10);
  assert.doesNotMatch(first.plan.body, /np-check|升级验收|Upgrade test/);
  const next = mock(t, { version: '0.6.13', previous: first.record, keys: first.keys });
  next.releases = [{ ...first.draft, draft: false, assets: [] }];
  await assert.rejects(next.run());
  assert.deepEqual(next.actions, []);
  next.releases = [{ ...first.draft, draft: false }];
  assert.match(await next.run(), /\/releases\/tag\/v0\.6\.13$/);
  const wrong = mock(t, { phase: 'A' });
  wrong.plan.phase = undefined;
  wrong.plan.tag = 'v0.6.12';
  wrong.plan.approved = '发布 v0.6.12';
  await assert.rejects(wrong.run(), /渠道/);
  assert.equal(wrong.requests, 0);
});

test('0.7.0 沿用原下载地址，后续版本的中英文手动下载链接带本版号', () => {
  for (const version of ['0.6.99', '0.7.0', '0.7.1', '0.7.12', '0.10.0', '1.0.0']) {
    const old = version === '0.6.99' || version === '0.7.0';
    const manual = old ? stableDownloads : manualNames(version);
    assert.deepEqual(brandedDownloads(version), old ? [] : manual);
    assert.deepEqual(programNames(version), old ? stableDownloads : [...stableDownloads, ...manual]);
    const text = description('v' + version, currentFiles, { notes: { zh: '更新说明', en: 'Release notes' } });
    for (const part of text.split('### English')) {
      const links = [...part.matchAll(/\/releases\/download\/([^)]+)/g)].map(m => m[1]);
      assert.deepEqual(links, [manual[0], manual[2], manual[1], sumName, manifestName].map(f => 'v' + version + '/' + f));
      if (!old) assert.match(part, /内容完全相同|is identical/);
    }
  }
  for (const invalid of ['0.7.01', 'v0.7.1', '0.7.1/../bad']) assert.throws(() => programNames(invalid));
});

test('0.7.1 打包六件程序，签名仍只有三项，旧版与新版候选都可复用', t => {
  for (const version of ['0.7.0', '0.7.1']) {
    const { dir, out, folder, record, target, root } = candidate(t, { version });
    const assets = reviewCandidate(record, target, root);
    const expected = version === '0.7.0' ? stableDownloads : [...stableDownloads, ...manualNames(version)];
    assert.deepEqual(assets.map(a => a.name), [...expected, sumName, manifestName]);
    assert.equal(record.checksums, checksums(assets));
    const programs = assets.slice(0, -2);
    assert.equal(fs.readFileSync(assets.at(-2).file, 'utf8'), checksums(programs));
    const signed = feed.verifyManifest(target.identity, JSON.parse(fs.readFileSync(assets.at(-1).file, 'utf8')));
    assert.deepEqual(Object.keys(signed.files), ['solo', 'client', 'host']);
    assert.deepEqual(Object.values(signed.files).map(f => f.name), stableDownloads);
    for (const [i, item] of programs.slice(3).entries()) {
      assert.deepEqual(fs.readFileSync(item.file), fs.readFileSync(programs[i].file));
      assert.equal(item.type, programs[i].type);
    }
    assert.throws(() => copyPrograms(out, folder, version, target.identity), /EEXIST/);
    assert.deepEqual(assetsAt(dir, target), assets);
  }
});

test('0.7.1 本地试做保留六件文件和校验值，不夹带签名、不允许缺少品牌文件', t => {
  const version = '0.7.1', { root, out } = candidate(t, { version });
  const dir = path.join(root, 'preview'), folder = path.join(dir, 'assets');
  fs.mkdirSync(folder, { recursive: true });
  copyPrograms(out, folder, version);
  finishPackage(dir, description('v' + version, currentFiles), { version });
  assert.deepEqual(assetsAt(dir, { version }).map(a => a.name), [...stableDownloads, ...manualNames(version), sumName]);
  assert.throws(() => assetsAt(dir));
  fs.unlinkSync(path.join(folder, manualNames(version)[1]));
  assert.throws(() => assetsAt(dir, { version }), /清单外/);
});

test('品牌件缺失、重复、错名、替换或校验清单只列旧三件时，上传前停止', async t => {
  function replace(asset, bytes) {
    fs.writeFileSync(asset.file, bytes);
    asset.digest = sha(asset.file);
    asset.size = fs.statSync(asset.file).size;
  }
  for (const mutate of [
    list => { list.splice(3, 3); replace(list.at(-2), checksums(list.slice(0, 3))); },
    list => { list[3] = list[4]; },
    list => { list[3].name = 'NotePair-0.7.2-Setup.exe'; },
    list => replace(list.at(-2), checksums(list.slice(0, 3))),
    ...[3, 4, 5].map(i => list => {
      replace(list[i], Buffer.alloc(list[i].size, 65));
      replace(list.at(-2), checksums(list.slice(0, 6)));
    }),
    list => {
      replace(list[0], 'both changed');
      replace(list[3], 'both changed');
      replace(list.at(-2), checksums(list.slice(0, 6)));
    },
  ]) {
    const s = mock(t, { version: '0.7.1' });
    mutate(s.plan.assets);
    await assert.rejects(s.run());
    assert.equal(s.requests, 0);
  }
});

test('正式 0.7.0 → 0.7.1 → 0.7.2 核对五件和八件基线，拒绝降格、错件、回退和换签', async t => {
  const first = mock(t, { version: '0.7.0' });
  await first.run();
  assert.equal(first.draft.assets.length, 5);
  let prior = first;
  for (const version of ['0.7.1', '0.7.2']) {
    const s = mock(t, { version, previous: prior.record, keys: prior.keys });
    const old = { ...prior.draft, draft: false };
    assert.throws(() => checkChannel({ ...s.plan, previous: { ...prior.record, identity: undefined } }));
    assert.throws(() => checkChannel({ ...s.plan, version: '0.7.0' }));
    assert.throws(() => checkChannel({ ...s.plan, identity: candidate(t, { version }).target.identity }));
    const wrong = old.assets.map(asset => ({ ...asset }));
    wrong.at(-3).size += 1;
    const swapped = old.assets.map(asset => ({ ...asset }));
    swapped.at(-3).name = 'NotePair-0.7.99-Host.zip';
    const missing = old.assets.length === 5 ? old.assets.slice(0, 4) : [...old.assets.slice(0, 3), ...old.assets.slice(-2)];
    for (const assets of [missing, swapped, ...(old.assets.length === 8 ? [wrong] : [])]) {
      s.releases = [{ ...old, assets }];
      await assert.rejects(s.run());
      assert.deepEqual(s.actions, []);
    }
    s.releases = [{ ...old, assets: [...old.assets].reverse() }];
    await s.run();
    assert.deepEqual(s.draft.assets.map(a => a.name), [...stableDownloads, ...manualNames(version), sumName, manifestName]);
    assert.equal(s.actions.filter(action => action === '上传').length, 8);
    prior = s;
  }
});

test('八件草稿续传只补缺失品牌件，已有品牌件被替换时拒绝覆盖', async t => {
  const s = mock(t, { version: '0.7.1' });
  await s.run();
  s.releases = [s.draft];
  const [client] = s.draft.assets.splice(4, 1);
  s.actions.length = 0;
  await s.run();
  assert.deepEqual(s.actions, ['同步', '上传', '复核', '发布']);
  assert.deepEqual(s.draft.assets.at(-1), client);
  s.draft.assets.at(-1).digest = 'sha256:' + '0'.repeat(64);
  s.actions.length = 0;
  await assert.rejects(s.run(), /不一致/);
  assert.deepEqual(s.actions, []);
});
