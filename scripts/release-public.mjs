// 与个人签名发布隔离。没有可以绕过试用确认的发布参数。
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { copyTree } from '../services/doubear/src/backup.ts';
import { getIdentity, readNotes } from './sign-official.mjs';
import { build, builds, check, filesUnder, git, hash, inspectText, readJson, repo, sha, slug, snapshot, validatedTag, versionPattern } from './public-release/build.mjs';
import { verify } from './public-release/verify.mjs';
import names from './public-release/names.cjs';
import { approval, assetType, brandedDownloads, checkChannel, checkOrigin, checksums, downloads, manifest,
  programNames, publish, releaseTag, sums, verifyBundle, verifyPrograms } from './public-release/github.mjs';

const clean = () => !git('status', '--porcelain', '--untracked-files=normal');
const source = (version, phase) => {
  check(clean() && git('branch', '--show-current') === 'main', '公开发布需要干净的 main。请先处理当前改动。');
  checkOrigin();
  return phase ? git('rev-parse', '--verify', 'HEAD^{commit}') : validatedTag(version);
};

export function options(args, interactive, dirty, current) {
  check(versionPattern.test(current), '请先检查 desktop/version.json。');
  const [flag, version] = args;
  if (flag === '--acceptance-a' || flag === '--acceptance-b') {
    check(args.length === 2 && versionPattern.test(version), '验收需要指定 x.y.z 版本号。');
    check(interactive && !dirty, '验收候选需要交互终端和干净的 main。');
    return { preview: false, version, phase: flag === '--acceptance-a' ? 'A' : 'B' };
  }
  check(!args.length || (flag === '--preview' && args.length <= 2 && (!version || versionPattern.test(version))),
    '双击批处理选择稳定版，或使用 --preview [x.y.z] 只做本地演练。');
  const preview = !!flag || dirty || !interactive;
  const next = current.replace(/\d+$/, n => String(Number(n) + 1));
  return { preview, version: version || (dirty ? next : current) };
}

// 旧标签上的文档与今天的工作区可能不同。正式版只按已校验的提交生成说明。
const entries = [
  'desktop/handbook/index.html', 'desktop/handbook-window.cjs', 'desktop/handbook/words.js',
  'desktop/language-menu.cjs', 'desktop/cli/doubear.cjs',
  'desktop/cli/guide.md', 'desktop/cli/reference.md', 'desktop/cli/guide.en.md', 'desktop/cli/reference.en.md',
];
export function releaseFiles(commit, command = git) {
  if (!commit) return new Set(entries.filter(file => fs.existsSync(path.join(repo, file))));
  check(/^[a-f0-9]{40}$/.test(commit), '请先选择稳定标签。');
  return new Set(command('ls-tree', '-r', '--name-only', commit, '--', ...entries).split('\n'));
}

export function description(tag, files, { phase, notes } = {}) {
  const prefix = phase ? 'np-check-v' : 'v';
  const version = tag.slice(prefix.length);
  check(tag.startsWith(prefix) && tag === releaseTag(version, phase) && (!phase || notes), '发布版本无效。');
  const branded = brandedDownloads(version);
  const manual = branded.length ? branded : downloads;
  const home = 'https://github.com/' + slug;
  const base = home + '/releases/download/' + tag + '/';
  const link = (label, name) => '[' + label + '](' + base + name + ')';
  const handbook = files.has('desktop/handbook/index.html') && files.has('desktop/handbook-window.cjs');
  const languages = files.has('desktop/language-menu.cjs');
  const cli = files.has('desktop/cli/doubear.cjs');
  function guides(en) {
    const links = [];
    for (const [key, title] of [['guide', en ? 'White paper' : '白皮书'], ['reference', en ? 'Command reference' : '命令参考']]) {
      const stem = 'desktop/cli/' + key;
      const translated = en && files.has(stem + '.en.md');
      const file = stem + (translated ? '.en.md' : '.md');
      if (files.has(file)) links.push('[' + title + (en && !translated ? ' (Chinese)' : '') + '](' + home + '/blob/' + tag + '/' + file + ')');
    }
    return links.join(' · ');
  }
  const status = '`.\\resources\\node.exe .\\resources\\app\\cli\\doubear.cjs status`';
  return [
    '## NotePair ' + tag + ' · Windows x64', '', '### 简体中文', '',
    ...(phase ? ['**升级验收 ' + phase + '，仅在隔离的 Windows 环境使用。请勿覆盖日常安装。**', ''] : []),
    ...(notes ? [notes.zh, ''] : []),
    '把桌面便利贴、待办和照片收进每天的手账。' + (cli ? '让自己的 AI 查阅日记和知识库，把新想法写成便利贴。' : ''), '',
    '- **单机**　' + link('下载安装包', manual[0]) + '，安装后双击小熊打开面板。无需注册。',
    '- **自部署**　完整解压' + link('主机 ZIP', manual[2]) + '，运行 `Start.bat`，用' + link('配套客户端', manual[1]) + '连接主机。',
    ...(branded.length ? ['- **文件名**　`DouBear-*` 是自动更新和旧链接使用的兼容名，与对应的 `NotePair-*` 文件内容完全相同。只需下载一次。'] : []),
    '- **校验**　Windows 安装包未签名。安装前用 `Get-FileHash` 对照' + link('本版 SHA-256', sums) + '，不一致时停止。',
    ...(notes ? [
      '- **从旧版升级**　未支持自动更新的版本请备份后先手动升级一次。自部署用户先等客户端同步，在管理页备份并停服，用原 Windows 账号启动解压到新文件夹的主机，再逐台安装配套客户端。',
      '- **日常更新**　单机版联网查新，空闲时自动安装。自部署主机每次由管理员在本机管理页点一次「升级到…」。主机启动检查通过后，客户端空闲时自动跟随，离线设备重连后补更。应用会自行核对' + link('签名更新清单', manifest) + '，无需手动下载。',
    ] : []),
    ...(handbook ? ['- **使用手册**　点面板右上角的「使用手册」，跟着演示操作。'] : []),
    ...(languages ? ['- **界面语言**　右键小熊或托盘图标，打开「界面语言 / Language」，选择简体中文或 English。'] : []),
    ...(cli ? ['- **熊 CLI**　打开应用，在单机版安装目录用 PowerShell 运行 ' + status + ' 检查连接。' + guides(false)] : []),
    '', '手动升级单机版前请退出应用并备份 `%LOCALAPPDATA%\\DouBearSolo`，再覆盖原安装目录。单机和自部署的数据独立，切换版本不会自动迁移。', '',
    '### English', '',
    ...(phase ? ['**Upgrade test ' + phase + '. Use an isolated Windows environment. Keep your everyday installation separate.**', ''] : []),
    ...(notes ? [notes.en, ''] : []),
    'Keep desktop notes, tasks and photos in a daily journal.' + (cli ? ' Your own AI can search your journal and knowledge base, then write a new note.' : ''), '',
    '- **Standalone** · ' + link('Download the installer', manual[0]) + ' and double-click the bear to open the Board. No account required.',
    '- **Self-hosted** · Extract the entire ' + link('host ZIP', manual[2]) + ', run `Start.bat` and connect with the ' + link('matching client', manual[1]) + '.',
    ...(branded.length ? ['- **Filenames** · For automatic updates and older links, each `DouBear-*` file is identical to its `NotePair-*` counterpart. Download each file only once.'] : []),
    '- **Verify** · Windows installers are unsigned. Use `Get-FileHash` to compare each download with ' + link('this release’s SHA-256 checksums', sums) + '. Stop if they differ.',
    ...(notes ? [
      '- **Older versions** · Versions without automatic updates need a backup and one manual upgrade. If you self-host, let clients finish syncing, make a backup on the admin page and stop the host. Extract the new host to a new folder, start it under the same Windows account and install the matching client on each PC.',
      '- **Future updates** · Standalone checks online and installs when idle. For each self-hosted update, an administrator clicks **Update to…** on the host’s local admin page. Once startup checks pass, clients update when idle. Offline PCs catch up when they reconnect. NotePair verifies the ' + link('signed update manifest', manifest) + ' automatically. You can skip that download.',
    ] : []),
    ...(handbook ? ['- **User guide** · Open the guide at the top right of the Board for step-by-step demos.' +
      (files.has('desktop/handbook/words.js') ? '' : ' The guide is in Chinese.')] : []),
    ...(languages ? ['- **Language** · Right-click the bear or tray icon and choose English or Simplified Chinese under Language.'] : []),
    ...(cli ? ['- **NotePair CLI** · Open the app. From the Standalone installation folder, run ' + status + ' in PowerShell to check the connection. ' + guides(true)] : []),
    '', 'To upgrade Standalone manually, quit the app, back up `%LOCALAPPDATA%\\DouBearSolo` and install over the existing copy. Standalone and self-hosted data stay separate. Switching editions does not move your journal.', '',
    '[Apache-2.0](' + home + '/blob/' + tag + '/LICENSE) · [原创美术使用约定 / Artwork terms](' + home + '/blob/' + tag + '/ARTWORK.md)',
  ].join('\n');
}

// 组装时旧名带版本号，复制到 GitHub 的附件目录时去掉该版本号。品牌名始终保留版本号。
export function copyPrograms(out, folder, version, identity) {
  const from = [...names.buildNames(version)];
  const to = [...programNames(version)];
  if (identity) { from.push(manifest); to.push(manifest); }
  check(fs.lstatSync(folder).isDirectory() && from.length === to.length, '公开附件目录或组装清单错误。');
  for (const [i, name] of to.entries()) {
    const file = path.join(out, from[i]);
    check(fs.lstatSync(file).isFile(), '组装文件类型错误：' + from[i]);
    fs.copyFileSync(file, path.join(folder, name), fs.constants.COPYFILE_EXCL);
  }
}

// 包内只允许顶层普通文件，拒绝链接、额外目录、空文件和旧候选中的附件。
function packageFiles(dir, names) {
  const folder = path.join(dir, 'assets');
  check(fs.lstatSync(folder).isDirectory(), '无效的公开目录。');
  const files = fs.readdirSync(folder);
  check(files.length === names.length, '公开目录中含有清单外的文件或缺少文件。');
  return names.map(name => {
    check(files.includes(name), '缺少 ' + name);
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file);
    check(stat.isFile() && stat.size > 0, '预期非空普通文件：' + name);
    return { file, name, type: assetType(name), size: stat.size, digest: sha(file) };
  });
}

// 旧版本地演练允许不传目标。正式候选从指定版本推导件数，绝不根据目录内容猜测版本。
export function assetsAt(dir, target = { version: '0.7.0' }) {
  const programs = programNames(target.version);
  const assets = packageFiles(dir, [...programs, sums, ...(target.identity ? [manifest] : [])]);
  if (target.identity) verifyBundle(assets, target);
  else {
    const items = assets.slice(0, programs.length);
    verifyPrograms(items, target.version);
    check(fs.readFileSync(assets.at(-1).file, 'utf8') === checksums(items), '校验清单与程序不一致。');
  }
  return assets;
}

export function finishPackage(dir, body, target = { version: '0.7.0' }) {
  const programs = programNames(target.version);
  const items = packageFiles(dir, target.identity ? [...programs, manifest] : programs).slice(0, programs.length);
  verifyPrograms(items, target.version);
  fs.writeFileSync(path.join(dir, 'assets', sums), checksums(items), { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'release.md'), body + '\n', { flag: 'wx' });
  return checksums(assetsAt(dir, target));
}

const sampleFiles = dir => filesUnder(dir).sort().map(f => sha(f) + '  ' + path.relative(dir, f)).join('\n');
// 升级验证沿用上次公开版的虚构数据。旧附件和旧提交号不参与这一项核对。
export function sampleFor(record, root = builds) {
  check(/^(?:np-check-)?v\d+\.\d+\.\d+-[a-zA-Z0-9]{6}$/.test(record.folder) &&
    record.folder.startsWith(releaseTag(record.version, record.phase) + '-'), '发行记录不正确。');
  const dir = path.join(root, record.folder);
  const sample = path.join(dir, 'sample');
  check(fs.lstatSync(dir).isDirectory() && fs.lstatSync(sample).isDirectory() &&
    sampleFiles(sample) === record.sample && readJson(path.join(sample, 'sample.json')).version === record.version,
    '上次验证用的虚构手账已改变，请恢复原样本。');
  return sample;
}

export function reviewCandidate(record, target, root = builds) {
  const { version, commit, previous, body, phase, identity } = target;
  checkChannel(target);
  check(record.version === version && record.commit === commit && record.phase === phase &&
    record.identity?.channel === identity.channel && record.identity.publicKey === identity.publicKey &&
    record.previous === previous?.version &&
    record.previousSample === (previous ? hash(previous.sample) : undefined),
    '同版本已有其他构建或升级样本不符，停止复用。');
  sampleFor(record, root);
  const dir = path.join(root, record.folder);
  const assets = assetsAt(dir, target);
  check(checksums(assets) === record.checksums, '候选文件发生变化，停止发布。');
  const notes = path.join(dir, 'release.md');
  check(fs.lstatSync(notes).isFile() && fs.readFileSync(notes, 'utf8') === body + '\n', '发布说明已改变，停止发布。');
  return assets;
}

async function prepare(target, signing) {
  const { version, commit, previous, body, phase, identity } = target;
  const tag = releaseTag(version, phase);
  const marker = path.join(builds, tag + '.json');
  const prior = previous && sampleFor(previous);
  if (commit && fs.existsSync(marker)) {
    const cached = readJson(marker);
    reviewCandidate(cached, target);
    console.log('复用上次已检验的安装包，确保发布的文件与试用的一致。');
    return cached;
  }
  const dir = fs.mkdtempSync(path.join(builds, (commit ? tag : 'preview-' + version) + '-'));
  console.log('本次输出 ' + dir);
  const folder = path.join(dir, 'assets');
  fs.mkdirSync(folder);
  // 只有本次临时生成的编译副本及解包目录会随构建结束回收。
  const temp = fs.mkdtempDisposableSync(path.join(builds, 'work-'));
  try {
    const src = snapshot(temp.path, commit);
    const out = build(temp.path, src, version, signing);
    const trial = path.join(builds, 'trial-base');
    const before = prior || (!commit && fs.existsSync(path.join(trial, 'sample.json')) ? trial : undefined);
    if (!before) console.log('还没有上次发行的验证样本，本次检验同版重开。');
    await verify(temp.path, src, out, version, before, identity);
    copyTree(path.join(temp.path, 'sample'), path.join(dir, 'sample'));
    copyPrograms(out, folder, version, identity);
  } finally {
    for (const log of ['desktop.log', 'service.log', 'release.log']) {
      const file = path.join(temp.path, log);
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, log));
    }
    temp.remove();
  }
  const record = { version, commit, phase, identity, folder: path.basename(dir), previous: previous?.version,
    previousSample: previous ? hash(previous.sample) : undefined,
    sample: sampleFiles(path.join(dir, 'sample')), checksums: finishPackage(dir, body, target) };
  if (commit) fs.writeFileSync(marker, JSON.stringify(record, null, 2), { flag: 'wx' });
  return record;
}

export function confirmed(input, version, phase, previous) {
  return versionPattern.test(version) && input.trim() === approval(version, phase, previous);
}

const priorRelease = file => fs.existsSync(file) ? readJson(file) : undefined;
export function signingFor(phase, env, other) {
  const variable = phase ? 'NOTEPAIR_ACCEPTANCE_KEY_FILE' : 'NOTEPAIR_STABLE_KEY_FILE';
  const keyFile = env[variable];
  check(keyFile && env.NOTEPAIR_ACCEPTANCE_KEY_FILE !== env.NOTEPAIR_STABLE_KEY_FILE,
    '请用 ' + variable + ' 指向仓库外独立保管的签名私钥。');
  let identity;
  try { identity = getIdentity(phase ? 'acceptance' : 'stable', keyFile, repo); }
  catch { throw new Error('请检查 ' + variable + ' 的绝对路径和密钥类型。'); }
  check(identity.publicKey !== other?.identity?.publicKey, '验收和正式渠道必须使用不同的签名私钥。');
  const notesFile = env.NOTEPAIR_RELEASE_NOTES_FILE;
  let notes;
  try { notes = readNotes(notesFile); }
  catch { throw new Error('请检查 NOTEPAIR_RELEASE_NOTES_FILE 的绝对路径和中英文内容。'); }
  inspectText('更新说明', Buffer.from(JSON.stringify(notes)));
  return { identity, keyFile, notesFile, notes };
}

async function main() {
  const interactive = !!(process.stdin.isTTY && process.stdout.isTTY);
  const choice = options(process.argv.slice(2), interactive, !clean(), readJson(path.join(repo, 'desktop/version.json')).version);
  const rl = choice.preview ? null : createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('NotePair · 公开版发布。不启动或切换正式主机。');
    const { phase } = choice;
    let { version } = choice;
    if (choice.preview) console.log('本次仅在本机试做。指定了试做、存在未提交修改或没有交互窗口时，禁止上传。');
    else if (phase) console.log('升级验收 ' + phase + '。只创建独立预发布，不推送源码，不改变最新正式版。');
    else {
      const text = await rl.question('选择已打过标签的稳定版本（回车选 v' + version + '） ');
      version = text.trim().replace(/^v/, '') || version;
    }
    const commit = choice.preview ? null : source(version, phase);
    const tag = releaseTag(version, phase);
    if (commit) console.log('候选 ' + tag + '，提交 ' + commit);
    fs.mkdirSync(builds, { recursive: true });
    const stableFile = path.join(builds, 'last-public.json');
    const acceptanceFile = path.join(builds, 'last-acceptance.json');
    const lastFile = phase ? acceptanceFile : stableFile;
    const previous = priorRelease(lastFile);
    const signing = commit ? signingFor(phase, process.env, priorRelease(phase ? stableFile : acceptanceFile)) : undefined;
    const body = description(tag, releaseFiles(commit), { phase, notes: signing?.notes });
    const target = { version, commit, previous, body, phase, identity: signing?.identity, notes: signing?.notes };
    if (commit) checkChannel(target);
    const record = await prepare(target, signing);
    const dir = path.join(builds, record.folder);
    console.log('安装包、主机包与校验值见 ' + path.join(dir, 'assets') + '\n发布说明见 ' + path.join(dir, 'release.md'));
    if (!commit) return console.log('本地演练完成。未提交、推送、创建标签或发布。');
    if (phase) console.log('确认后只为 ' + slug + ' 上已有的提交创建公开预发布，使用隔离的验收渠道。');
    else console.log('确认后将按需快进 ' + slug + ' 的 main 到所选提交，公开该提交和之前的历史，并将此版设为最新版。');
    console.log('为 ' + tag + ' 发布单机版、客户端、主机包' +
      (brandedDownloads(version).length ? '、三份兼容文件、校验清单及签名清单共八个附件。' : '、校验清单及签名清单共五个附件。'));
    console.log('现在可先退出试用，重开时选同版本会沿用这批文件。');
    const answer = await rl.question('试用通过并同意公开，请输入「' + approval(version, phase, previous) + '」。直接回车退出。 ');
    if (!confirmed(answer, version, phase, previous)) return console.log('已保留本地候选包，没有对外发布。');
    check(source(version, phase) === commit, '提交发生变化，停止发布。');
    check(JSON.stringify(priorRelease(lastFile)) === JSON.stringify(previous), '上次发行记录发生变化，停止发布。');
    if (previous) sampleFor(previous);
    const assets = reviewCandidate(record, target);
    const url = await publish({ ...target, tag, assets, approved: answer.trim() });
    console.log('已发布 ' + url);
    const tmp = path.join(dir, path.basename(lastFile));
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
    fs.renameSync(tmp, lastFile);
  } finally { rl?.close(); }
}

if (import.meta.main) main().catch(err => {
  console.error('流程停止。' + err.message);
  process.exitCode = 1;
});
