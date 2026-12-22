import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { options, confirmed, films, checkFilms, verifyFilms, description, assetsAt, finishPackage } from '../release-public.mjs';
import { checkPath, inspectText, remote, repo, sha, slug } from './build.mjs';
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

test('0.6.0 发行说明介绍如何用 CLI 留下图文、回查手账和接着思考', () => {
  const text = description('v0.6.0', false);
  for (const doc of ['guide', 'reference']) assert.ok(text.includes('/blob/v0.6.0/desktop/cli/' + doc + '.md'));
  for (const key of ['CLI', '个人资料库', '日记', '知识库', '参考图', '白皮书', '清单', '桌面', '新贴']) {
    assert.ok(text.includes(key), '缺少介绍：' + key);
  }
  assert.ok(text.includes('相纸'));
  assert.ok(!description('v0.5.16').includes('/blob/v0.6.0/'));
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

test('历史发布说明仍逐一链接三支对应短片，固定到所发版本', () => {
  const text = description('v0.5.17');
  assert.equal(films.length, 3);
  assert.equal(new Set(films.map(f => f.name)).size, 3);
  for (const film of films) {
    assert.match(film.digest, /^[0-9a-f]{64}$/);
    assert.ok(text.includes('[' + film.title + '](https://github.com/' + slug + '/releases/download/v0.5.17/' + film.name + ') · ' + film.duration));
  }
  assert.ok(!text.includes('v0.5.16'));
  assert.doesNotMatch(description('v0.5.17', false), /\.mp4/);
});

test('缺片、片子更换和多余附件都不能进入公开版，空素材环境仍可试包', () => {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'doubear-films-'));
  try {
    const dir = temp.path, folder = path.join(dir, 'assets');
    assert.equal(checkFilms(folder, true), false);
    assert.throws(() => checkFilms(folder), /缺少/);
    fs.mkdirSync(folder);
    for (const name of ['DouBear-Solo-win-x64.exe','DouBear-Client-win-x64.exe','DouBear-Host-win-x64.zip']) {
      fs.writeFileSync(path.join(folder, name), name);
    }
    finishPackage(dir, 'v0.5.17', false);
    assert.equal(assetsAt(dir, false).length, 4);
    assert.throws(() => assetsAt(dir), /缺少文件/);
    for (const film of films) fs.writeFileSync(path.join(folder, film.name), '替身');
    const all = assetsAt(dir);
    assert.equal(all.length, 7);
    assert.equal(all.filter(a => a.type === 'video/mp4').length, 3);
    assert.throws(() => checkFilms(folder), /不一致/);
    assert.throws(() => verifyFilms(all), /发生变化/);
    verifyFilms(films);
    for (const film of films) assert.throws(() => verifyFilms(films.filter(f => f !== film)), /缺失/);
    fs.writeFileSync(path.join(folder, 'extra.txt'), '清单外文件');
    assert.throws(() => assetsAt(dir), /清单外/);
  } finally {
    temp.remove();
  }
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

function mock() {
  const file = import.meta.filename;
  const asset = { name: path.basename(file), type: 'text/plain', file, digest: sha(file), size: fs.statSync(file).size };
  const plan = { commit: '1'.repeat(40), tag: 'v0.5.16', body: '测试说明', assets: [asset] };
  const state = { repo: { full_name: slug, default_branch: 'main', private: false, permissions: { push: true } },
    actions: [], releases: [], draft: null };
  const api = async (method, route, data) => {
    if (method === 'GET' && route === '') return state.repo;
    if (method === 'GET' && route.startsWith('/releases?')) return state.releases;
    if (method === 'POST' && route === '/releases') {
      assert.equal(data.draft, true);
      state.actions.push('草稿');
      state.draft = { ...data, id: 7, assets: [] };
      return state.draft;
    }
    if (method === 'POST' && route.startsWith('/releases/7/assets?name=')) {
      assert.ok(Buffer.isBuffer(data));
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

test('先草稿，上传并复核后才设为最新正式版', async () => {
  const s = mock();
  assert.match(await s.run(), /\/releases\/tag\/v0\.5\.16$/);
  assert.deepEqual(s.actions, ['同步','草稿','上传','复核','发布']);
});

test('上传校验失败或草稿加入额外附件，不能上线', async () => {
  for (const flag of ['bad', 'changed']) {
    const s = mock();
    s[flag] = true;
    await assert.rejects(s.run(), /不一致|草稿已改变/);
    assert.equal(s.actions.includes('发布'), false);
  }
});

test('仓库、已发布版本、前版样本不符时，连源码都不推', async () => {
  for (const tag of ['v0.5.16', 'v0.5.17', 'v0.5.14', null]) {
    const s = mock();
    if (tag) s.releases = [{ tag_name: tag, draft: false, prerelease: false }];
    else s.repo.full_name = 'other/repository';
    await assert.rejects(s.run());
    assert.deepEqual(s.actions, []);
  }
});

test('已有草稿只复用相同版本、提交、说明和附件', async () => {
  const s = mock();
  await s.run();
  s.releases = [s.draft];
  s.actions.length = 0;
  await s.run();
  assert.deepEqual(s.actions, ['同步','复核','发布']);
  s.draft.assets.push({ name: 'extra.txt' });
  await assert.rejects(s.run(), /额外文件/);
});
