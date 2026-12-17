// 与个人签名发布隔离。没有可以绕过试用确认的发布参数。
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { build, builds, check, filesUnder, git, readJson, repo, sha, slug, snapshot, validatedTag, versionPattern } from './public-release/build.mjs';
import { verify } from './public-release/verify.mjs';
import { checkOrigin, newer, publish } from './public-release/github.mjs';

// 只发布确认过的成片。文件名也用于首页的长期下载链接。
export const films = [
  { name: 'DouBear-01-Day-Share.mp4', title: '一个独立开发者的一天', duration: '2:29',
    digest: '04b736d8143edec9acb7f91ff1be311ea40e8e52ea5768c71990d23c30d667a6' },
  { name: 'DouBear-02-Home-Share.mp4', title: '把手账熊带回家', duration: '1:24',
    digest: 'b99635f0befeccfbadb484bc85c4d553900af4d71e9a373793bc37058c9ffa4d' },
  { name: 'DouBear-03-Yours-Share.mp4', title: '做一只只属于你的熊', duration: '2:00',
    digest: 'b5ad4016fd17dfd618efeee9f147eb03000a0f059ed57bb3b0dd143b099d5620' },
];
const filmDir = path.join(builds, 'films');
const lastFile = path.join(builds, 'last-public.json');
const sums = 'SHA256SUMS.txt';
const downloads = ['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip'];
const clean = () => !git('status', '--porcelain', '--untracked-files=normal');
const stable = version => {
  check(clean() && git('branch', '--show-current') === 'main', '公开发布需要干净的 main。请先处理当前改动。');
  checkOrigin();
  return validatedTag(version);
};

export function options(args, interactive, dirty, current) {
  check(versionPattern.test(current), '请先检查 desktop/version.json。');
  const [flag, version] = args;
  check(!args.length || (flag === '--preview' && args.length <= 2 && (!version || versionPattern.test(version))),
    '双击批处理选择稳定版，或使用 --preview [x.y.z] 只做本地演练。');
  const preview = !!flag || dirty || !interactive;
  const next = current.replace(/\d+$/, n => String(Number(n) + 1));
  return { preview, version: version || (dirty ? next : current) };
}

export function description(tag, withFilms = true) {
  const base = 'https://github.com/' + slug + '/releases/download/' + tag + '/';
  return [
    '## 手账熊 DouBear · ' + tag, '', '你随手记，我慢慢理。', '',
    ...(tag === 'v0.6.0' ? [
      '**和 AI 对话，本身就应该是一种记录方式。**', '',
      '和 AI 聊完书房布局，顺口说「把刚才的方案记进日记。靠窗那版也留着，写上下午三点屏幕反光」。几个月后，哪怕换个 AI，也能问「翻翻手账，当初为什么没选靠窗那版？现在装了遮光帘，还值得试吗？」', '',
      '**新增本机 CLI。** 你写的日记和不同 AI 留下的内容，慢慢就成了一份能随时提问的个人资料库。能在本机运行命令的 AI 可以按你的要求查阅历史日记、知识库和统计，找出原话和日期，再把新的发现写回手账。', '',
      '- 早上，让 AI 翻翻前几天的记录，列出还没办完的事。你改好清单，拖到桌面，做完一项勾一项。',
      '- 找灵感时，把 AI 生成的海报和调研找到的参考图贴在一起，配上喜欢它们的理由。',
      '- 晚上，问问「今天哪些事情让我改了主意？」让 AI 把分析写成新贴，或让会画图的 AI 把思路画出来，贴回今天。', '',
      'AI 按白皮书挑出值得画重点的那句话，按内容选用要点、勾选、序号、流程图或表格。小熊自动选纸色、算宽高、找空位。', '',
      '打开手账熊，把安装目录里的 `resources/app/cli/guide.md` 交给信任的本机智能体。单机版自带运行环境，自部署客户端使用 Node.js 24。默认连接唯一运行的版本，多开时指定目标。无需控制鼠标，也不用为 CLI 另配模型。', '',
      '[查看白皮书](https://github.com/' + slug + '/blob/' + tag + '/desktop/cli/guide.md) · [命令参考](https://github.com/' + slug + '/blob/' + tag + '/desktop/cli/reference.md)', '',
      '另外，过去日子的相纸现在也可以在原画板上挪位置了。原图和批注保持不变。', '',
    ] : []),
    ...(tag === 'v0.5.16' ? [
      '**收纳盒可以一次复制多项了**', '',
      '从盒内空白处拖框选择，按住 Ctrl 点选可加选或取消，Ctrl+A 选中整盒。按 Ctrl+C 后，可以到资源管理器粘贴，也可以点目标盒空白处按 Ctrl+V。', '',
      '粘贴会在桌面创建独立副本，同名自动改名，保留原件。外部文件直接拖入仍是建立快捷方式。', '',
    ] : []),
    '**Windows x64**', '',
    '- [单机版安装包](' + base + downloads[0] + ')。安装后就能写，' + (tag === 'v0.6.0' ? '使用 CLI 无需配置小镇里的整理模型。' : 'AI 在小镇里按需配置。'),
    '- 自部署请下载[主机 ZIP](' + base + downloads[2] + ') 和[客户端](' + base + downloads[1] + ')。',
    '- [核对 SHA-256](' + base + sums + ')。Windows 安装包未签名。', '',
    ...(withFilms ? ['**手账熊的三支短片**', '',
      ...films.map((film, i) => (i + 1) + '. [' + film.title + '](' + base + film.name + ') · ' + film.duration), ''] : []),
    '升级单机版时请先退出小熊，备份 %LOCALAPPDATA%\\DouBearSolo，再用新版单机安装包覆盖原安装目录。无需卸载。两种版本的数据独立，切换类型不会自动迁移手账。', '',
    '代码采用 Apache-2.0，柒豆熊形象与原创美术另有使用约定，见仓库 ARTWORK.md。',
  ].join('\n');
}

export function checkFilms(folder, preview = false) {
  if (preview && !fs.existsSync(folder)) return false;
  for (const film of films) {
    const file = path.join(folder, film.name);
    check(fs.existsSync(file) && fs.lstatSync(file).isFile(), '缺少已确认的短片，请放回 ' + file);
    check(sha(file) === film.digest, '短片与已确认的版本不一致：' + film.name);
  }
  return true;
}

function assetNames(withFilms) {
  return withFilms ? [...downloads, ...films.map(f => f.name)] : downloads;
}

export function assetsAt(dir, withFilms = true) {
  const folder = path.join(dir, 'assets');
  const names = [...assetNames(withFilms), sums];
  const files = filesUnder(folder);
  check(files.length === names.length, '公开目录中含有清单外的文件或缺少文件。');
  return names.map(name => {
    const file = path.join(folder, name);
    check(files.includes(file), '缺少 ' + name);
    const type = name.endsWith('.mp4') ? 'video/mp4' : name === sums ? 'text/plain' :
      name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';
    return { file, name, type, size: fs.statSync(file).size, digest: sha(file) };
  });
}

export const checksums = items => items.map(a => a.digest + '  ' + a.name + '\n').join('');
export function verifyFilms(assets) {
  for (const film of films) {
    check(assets.find(a => a.name === film.name)?.digest === film.digest, '候选包短片缺失或发生变化：' + film.name);
  }
}

export function finishPackage(dir, tag, withFilms) {
  const folder = path.join(dir, 'assets');
  if (withFilms) {
    for (const { name } of films) fs.copyFileSync(path.join(filmDir, name), path.join(folder, name), fs.constants.COPYFILE_EXCL);
  }
  const items = assetNames(withFilms).map(name => ({ name, digest: sha(path.join(folder, name)) }));
  if (withFilms) verifyFilms(items);
  fs.writeFileSync(path.join(folder, sums), checksums(items), { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'release.md'), description(tag, withFilms) + '\n', { flag: 'wx' });
  return checksums(assetsAt(dir, withFilms));
}
const sampleFiles = dir => filesUnder(dir).sort().map(f => sha(f) + '  ' + path.relative(dir, f)).join('\n');
function sampleFor(record) {
  check(versionPattern.test(record.version) && /^v\d+\.\d+\.\d+-[a-zA-Z0-9]{6}$/.test(record.folder), '发行记录不正确。');
  const sample = path.join(builds, record.folder, 'sample');
  check(readJson(path.join(sample, 'sample.json')).version === record.version && sampleFiles(sample) === record.sample,
    '上次验证用的虚构手账已改变，请恢复原样本。');
  return sample;
}

async function prepare(version, commit, previous) {
  const tag = 'v' + version;
  const marker = path.join(builds, tag + '.json');
  const prior = previous && sampleFor(previous);
  if (commit && fs.existsSync(marker)) {
    const cached = readJson(marker);
    check(cached.version === version && cached.commit === commit && cached.previous === previous?.version,
      '同版本已有其他构建，不能覆盖。请先检查 ' + marker);
    sampleFor(cached);
    verifyFilms(assetsAt(path.join(builds, cached.folder)));
    console.log('复用上次已检验的安装包，确保发布的文件与试用的一致。');
    return cached;
  }
  const withFilms = checkFilms(filmDir, !commit);
  if (!withFilms) console.log('未放入三支短片，本地演练仅检查程序包。');
  const dir = fs.mkdtempSync(path.join(builds, (commit ? tag : 'preview-' + version) + '-'));
  console.log('本次输出 ' + dir);
  const folder = path.join(dir, 'assets');
  fs.mkdirSync(folder);
  // 只有本次临时生成的编译副本及解包目录会随构建结束回收。
  const temp = fs.mkdtempDisposableSync(path.join(builds, 'work-'));
  try {
    const src = snapshot(temp.path, commit);
    const out = build(temp.path, src, version);
    const trial = path.join(builds, 'trial-base');
    const before = prior || (!commit && fs.existsSync(path.join(trial, 'sample.json')) ? trial : undefined);
    if (!before) console.log('还没有上次发行的验证样本，本次检验同版重开。');
    await verify(temp.path, src, out, version, before);
    fs.cpSync(path.join(temp.path, 'sample'), path.join(dir, 'sample'), { recursive: true });
    for (const name of downloads) {
      fs.copyFileSync(path.join(out, name.replace('-win-', '-' + version + '-win-')), path.join(folder, name));
    }
  } finally {
    for (const log of ['desktop.log', 'service.log', 'release.log']) {
      const file = path.join(temp.path, log);
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, log));
    }
    temp.remove();
  }
  const record = { version, commit, folder: path.basename(dir), previous: previous?.version,
    sample: sampleFiles(path.join(dir, 'sample')), checksums: finishPackage(dir, tag, withFilms) };
  if (commit) fs.writeFileSync(marker, JSON.stringify(record, null, 2), { flag: 'wx' });
  return record;
}

export function confirmed(input, version) {
  return versionPattern.test(version) && input.trim() === '发布 v' + version;
}

async function main() {
  const interactive = !!(process.stdin.isTTY && process.stdout.isTTY);
  const choice = options(process.argv.slice(2), interactive, !clean(), readJson(path.join(repo, 'desktop/version.json')).version);
  const rl = choice.preview ? null : createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('手账熊 · 公开版发布。沿用个人版版本号，不启动或切换正式主机。');
    let { version } = choice;
    if (choice.preview) console.log('本次仅在本机试做。指定了试做、存在未提交修改或没有交互窗口时，禁止上传。');
    else {
      const text = await rl.question('选择已打过标签的稳定版本（回车选 v' + version + '） ');
      version = text.trim().replace(/^v/, '') || version;
    }
    const commit = choice.preview ? null : stable(version);
    if (commit) console.log('本机标签 v' + version + '，提交 ' + commit);
    fs.mkdirSync(builds, { recursive: true });
    const previous = fs.existsSync(lastFile) ? readJson(lastFile) : undefined;
    if (commit && previous) check(newer(version, previous.version), '版本号应高于上次公开发行的 v' + previous.version + '。');
    const record = await prepare(version, commit, previous);
    const dir = path.join(builds, record.folder);
    console.log('安装包、主机包与校验值见 ' + path.join(dir, 'assets') + '\n发布说明见 ' + path.join(dir, 'release.md'));
    if (!commit) return console.log('本地演练完成。未提交、推送、创建标签或发布。');
    const tag = 'v' + version;
    console.log('确认后将按需快进 ' + slug + ' 的 main 到所选提交，公开该提交和之前的历史。');
    console.log('为 ' + tag + ' 发布单机版、客户端、主机包、三支短片和校验值，并将它设为最新版。');
    console.log('现在可先退出试用，重开时选同版本会沿用这批文件。');
    const answer = await rl.question('试用通过并同意公开，请输入「发布 ' + tag + '」。直接回车退出。 ');
    if (!confirmed(answer, version)) return console.log('已保留本地候选包，没有对外发布。');
    check(stable(version) === commit, '标签发生变化，停止发布。');
    sampleFor(record);
    const assets = assetsAt(dir, true);
    verifyFilms(assets);
    check(checksums(assets) === record.checksums, '试用后文件发生变化，停止发布。');
    const body = description(tag);
    check(fs.readFileSync(path.join(dir, 'release.md'), 'utf8') === body + '\n', '发布说明已被改动，停止发布。');
    const url = await publish({ tag, commit, assets, body, previous: previous?.version });
    console.log('已发布 ' + url);
    const tmp = path.join(dir, 'last-public.json');
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
    fs.renameSync(tmp, lastFile);
  } finally { rl?.close(); }
}

if (import.meta.main) main().catch(err => {
  console.error('流程停止。' + err.message);
  process.exitCode = 1;
});
