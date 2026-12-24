import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { copyTree } from '../../services/doubear/src/backup.ts';
import feed from '../../desktop/official-feed.cjs';
import { buildNames } from './names.cjs';
import { check, checkPath, filesUnder, inspectText, readJson, run, sha } from './build.mjs';

const require = createRequire(import.meta.url);
const original = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
const body = '今天，只改一个小地方。';
const label = '玻璃收纳盒的第一张草图';
const opId = 'op-upgrade-1234';
const noteId = 'note-upgrade-1234';
const assetId = 'asset-upgrade-1234';

async function useSolo(resources, folder, fn) {
  const app = path.join(resources, 'app');
  const { startSolo } = require(path.join(app, 'public-edition.cjs'));
  const { LocalNoteStore } = require(path.join(app, 'local-note-store.cjs'));
  const draft = new LocalNoteStore(path.join(folder, 'desktop'), 'doubear-solo');
  const service = await startSolo({ base: resources, runtime: path.join(resources, 'node.exe'), root: path.join(folder, 'journal') });
  async function request(route, data) {
    const res = await service.fetch(service.url + route, {
      signal: AbortSignal.timeout(10000),
      ...(data ? { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } } : {}),
    });
    check(res.ok, '试用手账的接口异常：' + route + ' HTTP ' + res.status);
    return res;
  }
  const api = async (...args) => (await request(...args)).json();
  try {
    check((await fetch(service.url + '/api/notes/status', { signal: AbortSignal.timeout(4000) })).status === 404, '本机服务不能对外提供手账。');
    const { version } = await api('/api/version');
    const { user, today } = await api('/api/notes/status');
    return await fn({ version, user, today, draft, api, request });
  } finally { await service.stop(); }
}

// 只创建虚构样本，不拷贝或读取安装用户的目录。保留原样本供下一版验证。
export async function seed(resources, folder, sketch) {
  fs.mkdirSync(folder);
  await useSolo(resources, folder, async ({ version, user, today, draft, api }) => {
    await api('/api/notes/create', { opId, noteId, workDate: today, body, formatVersion: 1,
      placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 } });
    if (sketch) await api('/api/notes/create', { opId: opId + '-sketch', ...sketch, workDate: today, formatVersion: 1,
      placement: { x: 40, y: 400, width: 640, height: 530, color: '#ffffff', z: 2 } });
    await api('/api/notes/asset/create', { assetId, opId: opId + '-image', workDate: today,
      name: 'sample.gif', mime: 'image/gif', labelText: label, data: original.toString('base64') });
    await api('/api/notes/day-meta', { date: today, weather: 'sun', mood: 'good' });
    await api('/api/admin/personal-model', { provider: 'mock' });
    await draft.write(user.id, { ownerId: user.id, noteId, workDate: today, desired: { body: body + '（未同步）' } });
    fs.writeFileSync(path.join(folder, 'sample.json'), JSON.stringify({ version, owner: user.id, date: today, sketch }));
  });
}

export async function upgrade(resources, source, target, version) {
  const old = readJson(path.join(source, 'sample.json'));
  filesUnder(source); // 拒绝目录链接，升级仅作用在独立副本里。
  check(!fs.existsSync(target), '升级检验必须使用全新目录。');
  copyTree(source, target);
  const result = await useSolo(resources, target, async ({ api, request, draft, user, version: current }) => {
    check(current === version && user.id === old.owner, '升级后版本或手账归属不符。');
    const page = await api('/api/notes/day?date=' + old.date);
    check(page.notes.some(n => n.noteId === noteId && n.body === body), '旧便签未保留。');
    if (old.sketch) check(page.notes.some(n => n.noteId === old.sketch.noteId && n.body === old.sketch.body), '旧涂鸦板未保留。');
    check(page.assets.some(a => a.assetId === assetId && a.labelText === label), '旧相纸批注未保留。');
    const img = await request('/api/notes/asset?id=' + assetId);
    check(Buffer.from(await img.arrayBuffer()).equals(original), '照片原件不一致。');
    const meta = await api('/api/notes/day-meta?date=' + old.date);
    check(meta.mood === 'good' && meta.weather === 'sun', '日期图章丢失。');
    const settings = await api('/api/admin/settings');
    check(settings.gateway.provider === 'mock' && settings.modules.every(m => m.calls.every(c => c.configured)), '模型设置不一致。');
    check((await draft.list(user.id)).some(n => n.desired.body === body + '（未同步）'), '未同步本机稿丢失。');
    return old.version;
  });
  console.log('通过 ' + old.version + ' → ' + version + '，账号、便签、照片和批注、天气心情、模型设置、本机稿均可读取。');
  return result;
}

export function extract(file, dest) {
  const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
  const seven = fs.globSync('7zip*/**/7za.exe', { cwd: cache })[0];
  check(seven, '没有找到 electron-builder 的 7-Zip 解包工具。');
  // 自解压安装包在压缩数据后还有 NSIS 信息。只取内嵌 7z，再验证每个文件。
  const unpack = (source, to) => run(path.join(cache, seven), ['x', source, '-o' + to, '-y', '-bb0']);
  const archive = file.endsWith('.zip') ? file : dest + '.7z';
  if (archive !== file) {
    const bytes = fs.readFileSync(file);
    const offset = bytes.indexOf(Buffer.from('377abcaf271c', 'hex'));
    check(offset > 0, '无法定位安装包里的 7z 数据。');
    const end = offset + 32 + Number(bytes.readBigUInt64LE(offset + 12)) + Number(bytes.readBigUInt64LE(offset + 20));
    check(Number.isSafeInteger(end) && end > offset && end <= bytes.length, '安装包归档范围不正确。');
    fs.writeFileSync(archive, bytes.subarray(offset, end), { flag: 'wx' });
  }
  unpack(archive, dest);
}

export function checkSetup(setup, edition, identity) {
  const expected = edition === 'Host'
    ? { edition: 'host' }
    : { edition: edition.toLowerCase(), serverUrl: 'http://127.0.0.1:16831' };
  if (identity) {
    const actual = setup.officialUpdate;
    check(actual && actual.channel === identity.channel && actual.publicKey === identity.publicKey &&
      Object.keys(actual).length === 2, '安装包的更新渠道或公钥不符。');
    expected.officialUpdate = actual;
  }
  check(Object.keys(expected).length === Object.keys(setup).length &&
    Object.entries(expected).every(([k, v]) => setup[k] === v), '公开包带有额外的主机配置。');
}

// 先逐一核对大小、摘要和文件名大小写，再从用户真正下载的那一份解包。
export function verifiedDownloads(out, version) {
  const names = buildNames(version);
  const count = Object.keys(feed.names).length;
  check(fs.lstatSync(out).isDirectory(), '公开包目录不能是链接。');
  const entries = new Set(fs.readdirSync(out));
  const packages = names.map(name => {
    check(entries.has(name), '缺少预期的公开包：' + name);
    const file = path.join(out, name);
    const stat = fs.lstatSync(file);
    check(stat.isFile() && stat.size > 0, '公开包不能为空或链接：' + name);
    return { file, size: stat.size };
  });
  return packages.slice(-count).map(({ file, size }, index) => {
    const original = packages[index];
    if (file !== original.file) {
      check(original.size === size && sha(original.file) === sha(file),
        '品牌下载包与原始构建的大小或 SHA-256 不符：' + path.basename(file));
    }
    return file;
  });
}

// 旧标签使用原来的启动器。演练可以给新版源码传旧版本号，故先看这份源码的实际入口。
export function checkHostEntry(src, base, files, version, host) {
  const modules = ['host-console.mjs', 'host-messages.mjs'];
  const packed = files.filter(file => modules.includes(path.basename(file).toLowerCase()));
  if (!host) return check(packed.length === 0, '桌面安装包混入了自部署主机启动脚本。');
  const source = path.join(src, 'scripts/public-host');
  const modern = modules.some(name => fs.existsSync(path.join(source, name)));
  const start = fs.readFileSync(path.join(source, 'Start.bat'), 'utf8');
  check(modern ? start.includes('host-console.mjs') :
    feed.compareVersions(version, '0.7.1') < 0 && start.includes('host-launcher.ts'), '主机启动入口与源码不符。');
  check(packed.length === (modern ? modules.length : 0), '主机包中的启动脚本数不符。');
  const names = ['Start.bat', 'Start-LAN.bat', '使用说明.md', ...(modern ? modules : [])];
  for (const name of names) {
    const file = path.join(base, name);
    check(files.includes(file) && sha(file) === sha(path.join(source, name)), '主机包根目录缺件或与源码不符：' + name);
    if (modules.includes(name)) run(process.execPath, ['--check', file]);
  }
}

export async function verify(dir, src, out, version, previous, identity) {
  const downloads = verifiedDownloads(out, version);
  const stage = path.join(src, 'desktop/build');
  const stages = fs.readdirSync(stage).filter(n => /^public-[a-f0-9]{8}$/.test(n));
  check(stages.length === 1, '本次构建目录不唯一。');
  const group = path.join(stage, stages[0]);
  let resources;
  for (const [index, edition] of ['Solo', 'Client', 'Host'].entries()) {
    const host = edition === 'Host';
    const solo = edition === 'Solo';
    const product = 'DouBear' + edition;
    const dest = path.join(dir, 'unpacked-' + edition);
    const file = downloads[index];
    extract(file, dest);
    const base = host ? path.join(dest, 'DouBear-Host') : dest;
    const origin = path.join(group, host ? 'DouBear-Host' : product);
    const files = filesUnder(base);
    const res = host ? base : path.join(base, 'resources');
    check(files.length === filesUnder(origin).length, '解包后文件数不符：' + edition);
    checkHostEntry(src, base, files, version, host);
    for (const f of files) {
      const relative = path.relative(base, f).replaceAll('\\', '/');
      if (relative !== (host ? 'desktop/app-config.json' : 'resources/app/app-config.json')) checkPath(relative);
      check(sha(f) === sha(path.join(origin, relative)), '解包内容不符：' + relative);
      if (/\.(?:json|js|cjs|mjs|ts|html|css|bat|txt|md)$/i.test(f)) inspectText(relative, fs.readFileSync(f));
    }
    for (const name of ['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','ARTWORK.md']) {
      check(sha(path.join(res, 'licenses', name)) === sha(path.join(src, name)), '缺少许可文件：' + name);
    }
    const configDir = path.join(res, host ? 'desktop' : 'app');
    const configFile = path.join(configDir, 'app-config.json');
    checkSetup(readJson(configFile), edition, identity);
    check(sha(path.join(configDir, 'official-feed.cjs')) === sha(path.join(src, 'desktop/official-feed.cjs')),
      '更新清单验证程序不一致。');
    if (!host) {
      const config = readJson(path.join(group, product + '.json'));
      const pkg = readJson(path.join(res, 'app/package.json'));
      check(config.appId === 'com.doubear.public.' + edition.toLowerCase() && config.nsis.deleteAppDataOnUninstall === false &&
        pkg.productName === product && pkg.version === version && fs.existsSync(path.join(base, product + '.exe')), '安装身份或版本号变了。');
      if (identity) check(config.nsis.allowElevation === false, '官方包需要按当前用户更新。');
      if (fs.existsSync(path.join(src, 'desktop/cli/doubear.cjs'))) {
        const app = path.join(res, 'app');
        for (const name of ['pen.cjs', 'pen-paper.mjs', 'pen-sketch.cjs', 'pen-tray.cjs', 'pen-board.cjs', 'pen-photo.cjs', 'pen-sticker.cjs',
          'cli/transport.cjs', 'cli/doubear.cjs', 'cli/guide.md', 'cli/reference.md', 'cli/example.md']) {
          check(sha(path.join(app, name)) === sha(path.join(src, 'desktop', name)), '安装包中的 CLI 文件与源码不一致：' + name);
        }
        const runtime = solo || identity ? path.join(res, 'node.exe') : process.execPath;
        const guide = run(runtime, [path.join(app, 'cli/doubear.cjs'), 'guide']);
        check(guide === fs.readFileSync(path.join(app, 'cli/guide.md'), 'utf8').trimEnd(), '安装包 CLI 未正确输出白皮书。');
      }
      for (const n of ['LICENSE','LICENSES.chromium.html']) check(fs.existsSync(path.join(base, n)), '缺少 Electron 许可。');
    }
    if (host || solo) check(readJson(path.join(res, 'desktop/version.json')).version === version, '主机版本错误。');
    if (host || solo || identity) {
      check(sha(path.join(res, 'node.exe')) === sha(process.execPath), 'Node 运行时不匹配。');
      check(fs.statSync(path.join(res, 'licenses/Node.js-LICENSE.txt')).size > 0, '缺少 Node.js 许可。');
    }
    if (solo) {
      const main = fs.readFileSync(path.join(res, 'app/main.cjs'), 'utf8');
      for (const marker of ["'DouBearSolo'", "path.join(publicRoot, 'journal')", "path.join(publicRoot, 'desktop')", "'doubear-solo'"]) {
        check(main.includes(marker), '单机存储路径发生变化，先验证数据迁移。');
      }
      resources = res;
    }
    console.log(path.basename(file) + ' 解包核对通过，共 ' + files.length + ' 个文件。');
  }
  const sample = path.join(dir, 'sample');
  await seed(resources, sample);
  return upgrade(resources, previous || sample, path.join(dir, 'readback'), version);
}
