import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { cleanProject, cleanWorkText, localFingerprint } from './work-privacy.ts';
import type { WorkEvent } from './work-sources.ts';

const windows = process.platform === 'win32';
const key = (s: string) => windows ? s.toLowerCase() : s;
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const skip = (): never => { throw Error('跳过无法安全读取的本地仓库'); };

// 不把项目当作进程工作目录，不继承 GIT_DIR、配置覆盖、追踪输出或任何应用密钥。
function git(cwd: string, args: string[], objects?: string, ids: string[] = []) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH?.split(delimiter).filter(p => isAbsolute(p) && !/^[\\/]{2}/.test(p)).join(delimiter),
    SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'empty'), GIT_CEILING_DIRECTORIES: dirname(cwd),
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
  };
  if (objects) Object.assign(env, { GIT_DIR: cwd, GIT_OBJECT_DIRECTORY: objects });
  return new Promise<string>((done, fail) => {
    const child = execFile(windows ? 'git.exe' : 'git', ['--no-pager', ...args], {
      cwd, env, shell: false, windowsHide: true, timeout: 12_000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
    }, (error, output) => error ? fail(Error('本地 Git 不可用')) : done(output));
    child.stdin?.on('error', () => fail(Error('本地 Git 已断开')));
    child.stdin?.end(ids.length ? ids.join('\n') + '\n' : undefined);
  });
}

function mine(email: string, author: string, name: string) {
  if (email === author) return true;
  // 只接受全局邮箱前缀、作者名、GitHub 隐私邮箱帐号三者一致的别名。仓库配置不能认领作者。
  const alias = /^(?:[1-9]\d*\+)?([a-z0-9][a-z0-9-]{0,38})@users\.noreply\.github\.com$/i.exec(author);
  const login = email.split('@')[0].toLowerCase();
  return alias?.[1].toLowerCase() === login && name.toLowerCase() === login;
}

// 日志中的路径不可信。逐级核对，避免先跟随链接、目录联接或网络路径再判断。
async function localDir(path: string) {
  if (!isAbsolute(path) || /[\p{Cc}\p{Cf}]|^[\\/]{2}|[\\/]\.\.(?:[\\/]|$)/u.test(path) ||
      (windows && (!/^[a-z]:[\\/]/i.test(path) || /[:<>|"?*]/.test(path.slice(2))))) skip();
  const root = resolve(path);
  let here = parse(root).root;
  const parts = root.slice(here.length).split(sep);
  if (here === root || parts.length > 64) skip();
  for (const part of parts) {
    if (windows && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) skip();
    here = join(here, part);
    if (!(await lstat(here)).isDirectory()) skip();
  }
  return root;
}

async function optional(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skip(); }
}

// 单用 --global --no-includes 仍可能在 Git 启动时跟随 include。先隔离配置，再只问用户级文件中的邮箱。
async function globalEmail(tmp: string) {
  const home = await localDir(process.env.HOME || process.env.USERPROFILE || homedir());
  let config = join(home, '.gitconfig');
  if (!await optional(config)) {
    const folder = await localDir(join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'git'));
    config = join(folder, 'config');
  }
  if (!(await lstat(config)).isFile()) return '';
  return (await git(tmp, ['config', '--file', config, '--no-includes', '--get', 'user.email'])).trim();
}

async function text(path: string, max = 8192) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) skip();
  return (await readFile(path, 'utf8')).trimEnd();
}

async function worktree(path: string) {
  for (let root = await localDir(path); root !== dirname(root); root = dirname(root)) {
    const dot = join(root, '.git');
    const entry = await optional(dot);
    if (!entry) continue;
    if (entry.isDirectory()) return { root, dir: dot, common: dot };
    // 只认 Git worktree 双向登记，不接受任意 gitdir 重定向或子模块借道。
    const pointer = /^gitdir: (.+)$/.exec(await text(dot));
    if (!pointer) return;
    const dir = resolve(root, pointer[1]);
    const common = dirname(dirname(dir));
    if (basename(dirname(dir)) !== 'worktrees' || basename(common) !== '.git') return;
    await localDir(dir);
    if (key(resolve(dir, await text(join(dir, 'commondir')))) !== key(common) ||
        key(resolve(dir, await text(join(dir, 'gitdir')))) !== key(dot)) return;
    return { root, dir, common };
  }
}
type Tree = NonNullable<Awaited<ReturnType<typeof worktree>>>;

// 仅在同时授权工作扫描和文件夹同步时调用。把已核实的普通文件作为 stdin 数据解析，
// 不在项目中启动 Git，不跟随 include，不解析本机路径、远程助手或其他别名。
async function originId(tmp: string, tree: Tree) {
  const config = await text(join(tree.common, 'config'), 256 * 1024);
  const raw = await git(tmp, ['config', '--no-includes', '--file', '-', '-z', '--get-all', 'remote.origin.url'], undefined, [config]);
  const urls = raw.split('\0');
  if (urls.length !== 2 || urls[1] || /[\s\\?#%]|(?:^|\/)\.{1,2}(?:\/|$)/.test(urls[0])) return;
  const address = urls[0].replace(/^(?:[\w.-]+@)?([\w.-]+\.[\w.-]+):(?=[\w.-]+\/)/, 'ssh://$1/');
  const u = new URL(address);
  if (!['https:', 'http:', 'ssh:', 'git:'].includes(u.protocol) || !/^[\w.-]+\.[\w.-]+$/.test(u.hostname)) return;
  const host = u.protocol === 'ssh:' && u.port === '22' || u.protocol === 'git:' && u.port === '9418' ? u.hostname : u.host;
  const repo = u.pathname.replace(/\/$/, '').replace(/\.git$/, '');
  if (!/^(?:\/[\w.-]+){2,}$/.test(repo)) return;
  // GitHub 仓库名大小写等价，其他主机保守区分大小写。登录名、口令、协议都不参与身份。
  return createHash('sha256').update('notepair-git-v1:' + host + (host === 'github.com' ? repo.toLowerCase() : repo)).digest('hex');
}

async function localHeads({ dir, common }: Tree) {
  const head = await text(join(dir, 'HEAD'));
  if (!oid.test(head) && !/^ref: refs\/heads\/[^\s]+$/.test(head)) skip();
  const heads = new Map<string, string>();
  const packed = join(common, 'packed-refs');
  if (await optional(packed)) {
    for (const line of (await text(packed, 16 * 1024 * 1024)).split('\n')) {
      const match = /^(\w+) refs\/heads\/(.+)$/.exec(line);
      if (match && oid.test(match[1])) heads.set(match[2], match[1]);
    }
  }
  // 同名的散装本地分支覆盖打包记录。远程分支、标签、暂存和 reflog 都不纳入。
  async function loose(folder: string, prefix: string, depth: number) {
    if (depth > 32) skip();
    for (const file of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, file.name);
      if (file.isDirectory()) await loose(path, prefix + file.name + '/', depth + 1);
      else if (file.isFile() && !file.name.endsWith('.lock')) {
        const hash = await text(path);
        if (!oid.test(hash)) skip();
        heads.set(prefix + file.name, hash);
      } else if (file.isSymbolicLink()) skip();
    }
  }
  const refs = join(common, 'refs'), branch = join(refs, 'heads');
  if (!(await lstat(refs)).isDirectory()) skip();
  const stat = await optional(branch);
  if (stat && !stat.isDirectory()) skip();
  if (stat) await loose(branch, '', 0);
  if (oid.test(head)) heads.set('', head);
  return [...new Set(heads.values())];
}

async function objectDir(common: string) {
  const objects = join(common, 'objects');
  if (!(await lstat(objects)).isDirectory()) skip();
  // 不允许对象库借用其他仓库，或借符号链接把 Git 的对象读取引到别处。
  for (const entry of await readdir(objects, { withFileTypes: true })) {
    if (!/^(?:[0-9a-f]{2}|info|pack)$/i.test(entry.name)) continue;
    if (!entry.isDirectory()) skip();
    for (const file of await readdir(join(objects, entry.name), { withFileTypes: true })) {
      if (file.isSymbolicLink() || /^(?:http-)?alternates$/i.test(file.name)) skip();
    }
  }
  return objects;
}

async function history(tmp: string, tree: Tree, email: string) {
  const project = cleanProject(tree.root);
  if (!project) return [];
  const heads = await localHeads(tree);
  if (!heads.length) return [];
  const objects = await objectDir(tree.common);
  // 用空的临时 Git 目录读取对象。原仓库的 config、include、钩子、替换引用和 mailmap 都不会加载。
  const dir = await mkdtemp(join(tmp, 'read-'));
  await mkdir(join(dir, 'refs'));
  await writeFile(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  if (heads[0].length === 64) await writeFile(join(dir, 'config'),
    '[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n');
  const log = ['-c', 'core.fsmonitor=false', '-c', 'core.commitGraph=false', '-c', 'core.multiPackIndex=false',
    'log', '--stdin', '--no-patch', '--no-ext-diff', '--no-notes', '--no-show-signature', '--no-use-mailmap'];
  // 先核对作者，再只读取本人提交的标题。沿全部父提交回溯，按作者时间归日。
  const raw = await git(dir, [...log, '--format=%H%x00%at%x00%ae%x00%an'], objects, heads);
  const times = new Map<string, number>();
  for (const line of raw.split('\n')) {
    const [hash, seconds, author, name] = line.split('\0');
    const time = Number(seconds) * 1000;
    if (oid.test(hash) && Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 && author && name && mine(email, author, name))
      times.set(hash, time);
  }
  const result: [string, WorkEvent][] = [];
  if (!times.size) return result;
  const titles = await git(dir, [...log, '--no-walk=unsorted', '--format=%H%x00%s'], objects, [...times.keys()]);
  for (const line of titles.split('\n')) {
    const [hash, title] = line.split('\0');
    const time = times.get(hash), subject = cleanWorkText(title, 120);
    if (time && subject) result.push([hash, { source: 'git', time, project, subject, scope: localFingerprint(tree.root) }]);
  }
  return result;
}

export async function listWorkGit(roots: string[], projects?: Map<string, string>, continuing = () => true): Promise<WorkEvent[]> {
  if (!roots.length) return [];
  const tmp = await mkdtemp(join(tmpdir(), 'doubear-git-')).catch(() => '');
  if (!tmp) return [];
  try {
    const email = await globalEmail(tmp).catch(() => '');
    const author = /^[^\s<>@]+@[^\s<>@]+$/.test(email);
    if (!author && !projects) return [];
    const trees = new Map<string, Tree>();
    const origins = new Map<string, string | undefined>();
    for (const root of new Set(roots)) {
      if (!continuing()) return [];
      try {
        const tree = await worktree(root);
        if (!tree) continue;
        trees.set(key(tree.root), tree);
        if (projects) {
          const id = key(tree.common);
          if (!origins.has(id)) origins.set(id, await originId(tmp, tree).catch(() => undefined));
          const origin = origins.get(id);
          if (origin) {
            projects.set(localFingerprint(resolve(root)), origin);
            projects.set(localFingerprint(tree.root), origin);
          }
        }
      } catch { /* 不存在、指向别处或无法核对的目录跳过，不记录原路径。 */ }
    }
    if (!author) return [];
    const events = new Map<string, WorkEvent>();
    const queue = [...trees.values()];
    for (let i = 0; i < queue.length; i += 2) {
      if (!continuing()) return [];
      const groups = await Promise.all(queue.slice(i, i + 2).map(tree => history(tmp, tree, email).catch(() => [])));
      for (const rows of groups) for (const [hash, event] of rows) if (!events.has(hash)) events.set(hash, event);
    }
    return [...events.values()].sort((a, b) => a.time - b.time);
  } catch { return []; } // 未安装 Git 或没有全局作者时，其他成果来源仍可使用。
  finally { await rm(tmp, { force: true, recursive: true, maxRetries: 2 }).catch(() => {}); }
}
