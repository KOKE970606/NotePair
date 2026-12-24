import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const repo = path.resolve(import.meta.dirname, '../..');
export const slug = 'BearDouDou/NotePair';
export const remote = 'https://github.com/' + slug + '.git';
export const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const hash = data => createHash('sha256').update(data).digest('hex');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
export const sha = file => hash(fs.readFileSync(file));
export const builds = path.join(repo, '.tmp', 'public-releases');

export function check(ok, text) {
  if (!ok) throw new Error(text);
}
export function run(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  check(result.status === 0, path.basename(program) + ' 执行失败。' + (result.stderr || result.stdout || '').slice(-600));
  return result.stdout?.trimEnd();
}
export const git = (...args) => run('git', ['-c', 'core.quotepath=false', ...args]);
export function validatedTag(version) {
  check(versionPattern.test(version), '版本号应为 x.y.z。');
  const tag = 'v' + version;
  const sha = git('rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}');
  check(/^[a-f0-9]{40}$/.test(sha), '没有找到本机发布标签。');
  git('merge-base', '--is-ancestor', sha, 'refs/heads/main');
  for (const name of ['desktop/package.json', 'desktop/version.json']) {
    check(JSON.parse(git('show', sha + ':' + name).replace(/^\uFEFF/, '')).version === version, '标签与版本文件不符。');
  }
  const support = ['desktop/public-edition.cjs', 'scripts/build-public.ps1', 'scripts/release-public.mjs',
    'desktop/official-feed.cjs', 'scripts/sign-official.mjs'];
  check(git('ls-tree', '-r', '--name-only', sha, '--', ...support).split('\n').length === support.length,
    '这个标签没有包含签名更新功能，请先选择支持更新的稳定版。');
  return sha;
}

const include = ['desktop', 'services/doubear', 'assets', 'scripts', '检核本机打包.bat', 'README.md', 'LICENSE', 'NOTICE', 'ARTWORK.md', 'THIRD_PARTY_NOTICES.md'];
export function checkPath(file) {
  check(!/(^|\/)(?:data|config|backups?|journal|secrets|sessions|secrets\.env|[^/]+\.(?:db|sqlite-journal))($|\/)/i.test(file),
    '不能公开数据或配置目录：' + file);
  check(!/(^|\/)(?:\.env(?!\.example$|\.sample$)[^/]*|\.local|\.git|local\.json|app-config\.json|password\.json|models\.json|node_modules|[^/]+\.(?:pfx|p12|pem|key|token|secret|sqlite(?:-wal|-shm)?|bundle))($|\/)/i.test(file), '疑似本机文件，停止打包：' + file);
  check(!path.isAbsolute(file) && !file.split(/[\\/]/).includes('..'), '非法相对路径。');
}
export function inspectText(file, data) {
  if (data.subarray(0, 4096).includes(0)) return;
  // 地址校验用例专门验证带示例口令的地址会被拒绝。
  const s = data.toString('utf8').replace(/http:\/\/user:pw@example\.com(?=['"])/g, '');
  check(!/(?:github_pat_[\w-]{25,}|gh[pousr]_[\w-]{28,}|sk-[\w-]{26,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|https?:\/\/[^\s/:]+:[^\s/]+@|"(?:apiKey|certPasswordProtected)"\s*:\s*"[^"]{10,}")/i.test(s), '疑似密钥或含凭据的网址：' + file);
}
export function filesUnder(dir) {
  const files = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    check(!e.isSymbolicLink(), '不接受链接：' + e.name);
    if (e.isDirectory()) files.push(...filesUnder(p));
    else { check(e.isFile(), '预期普通文件。'); files.push(p); }
  }
  return files;
}

// 正式构建只读已选标签。未提交的代码只允许生成本地试用包。
export function snapshot(dir, commit) {
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  if (commit) {
    const tar = path.join(dir, 'source.tar');
    git('archive', '--format=tar', '--output=' + tar, commit, '--', ...include);
    // Git 的 tar 路径使用 UTF-8，Windows 自带 tar 默认可能按本地代码页读取。
    run('tar.exe', ['--options', 'hdrcharset=UTF-8', '-xf', tar, '-C', src]);
    check(fs.existsSync(path.join(src, 'scripts/public-host/使用说明.md')), '请检查标签归档中的中文文件名。');
  } else {
    const names = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...include).split('\0').filter(Boolean);
    for (const file of names) {
      checkPath(file);
      const from = path.join(repo, file);
      if (!fs.existsSync(from)) continue;
      check(fs.lstatSync(from).isFile() && fs.realpathSync(from).toLowerCase() === from.toLowerCase(), '试用文件不能是链接：' + file);
      const target = path.join(src, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(from, target);
    }
  }
  for (const f of filesUnder(src)) {
    const rel = path.relative(src, f).replaceAll('\\', '/');
    checkPath(rel);
    inspectText(rel, fs.readFileSync(f));
  }
  const lock = readJson(path.join(src, 'desktop/package-lock.json'));
  for (const name of ['electron', 'electron-builder']) {
    const actual = readJson(path.join(repo, 'desktop/node_modules', name, 'package.json'));
    check(actual.version === lock.packages['node_modules/' + name].version, '构建工具与选定版本不符，请核对 desktop 的 npm ci 依赖。');
  }
  return src;
}

function tests(folder, name, cmd, args, log, env) {
  const file = path.join(log, name + '.log');
  const fd = fs.openSync(file, 'w');
  try { run(cmd, args, { cwd: folder, stdio: ['ignore', fd, fd], env }); }
  catch (e) { throw new Error(name + ' 测试没通过，请看本次输出目录中的 ' + name + '.log。\n' + e.message); }
  finally { fs.closeSync(fd); }
  const result = fs.readFileSync(file, 'utf8');
  console.log(name + ' 测试通过。' + (result.match(/(?:pass|通过) \d+/)?.[0] || ''));
}
export function build(dir, src, version, signing) {
  const out = path.join(dir, 'packages');
  const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
  for (const k of Object.keys(env)) if (/^(?:PSModulePath|GH_TOKEN|GITHUB_TOKEN|CSC_LINK|CSC_KEY_PASSWORD|WIN_CSC_LINK|WIN_CSC_KEY_PASSWORD|NOTEPAIR_(?:STABLE_KEY|ACCEPTANCE_KEY|RELEASE_NOTES)_FILE)$/i.test(k)) delete env[k];
  const shell = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
  tests(repo, 'release', process.execPath, ['--test', 'scripts/public-release/release.test.mjs',
    'scripts/public-release/pack-names.test.mjs', 'scripts/public-release/cnb.test.mjs',
    'scripts/public-release/host-messages.test.mjs', 'scripts/public-release/host-console.test.mjs'], dir, env);
  run('powershell.exe', [...shell, path.join(src, 'scripts/build-tray-helper.ps1')], { cwd: src, env });
  tests(path.join(src, 'desktop'), 'desktop', process.execPath, ['--test', '--test-skip-pattern=实机只读列出桌面图标'], dir, env);
  tests(path.join(src, 'services/doubear'), 'service', 'cmd.exe', ['/d', '/c', 'npm.cmd test'], dir, env);
  const license = path.join(builds, 'Node-LICENSE.txt');
  const args = [...shell, path.join(src, 'scripts/build-public.ps1'),
    '-ToolsDesktop', path.join(repo, 'desktop'), '-Version', version, '-OutputDir', out];
  if (fs.existsSync(license)) args.push('-NodeLicense', license);
  if (signing) {
    args.push('-OfficialChannel', signing.identity.channel, '-OfficialKeyFile', signing.keyFile);
    if (signing.notesFile) args.push('-OfficialNotesFile', signing.notesFile);
  }
  run('powershell.exe', args, { cwd: src, stdio: 'inherit', env });
  return out;
}
