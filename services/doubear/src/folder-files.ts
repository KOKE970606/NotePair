// Drive 桌面版只负责搬运。目录内没有可执行入口、路径清单或可覆盖的公共索引。
import { createHash, randomBytes } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTE_ASSET_MAX } from './notes.ts';

export const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const HEX = /^[a-f0-9]{64}$/;
export const MAX_EVENT = 1_500_000;
const MAX_FILES = 100_000;
const appRoot = fileURLToPath(new URL('../../../', import.meta.url));
const win = process.platform === 'win32';
const anchor = /^np1-([a-f0-9]{32})\.id$/;
// 每次独占写随机后缀的新文件。断电或同名副本即使先到，摘要不符也不会被当作完整事件。
const payload = /^np1-([eb]|d-([a-f0-9]{64}))-([a-f0-9]{64})-[a-f0-9]{16}(?: \(\d{1,8}\))?\.(json|bin)$/;
const marker = Buffer.from('NotePair folder v1\n');
const invalid = (): never => { throw Error('folder'); };
export type Target = { folder: string; space: string };
type Files = Map<string, string[]>;

function inside(base: string, path: string) {
  const rel = relative(base, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

export function folderPath(path: unknown, root: string) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 1024 || /^[\\/]{2}|[\p{Cc}\p{Cf}]|[\\/]\.{1,2}(?:[\\/]|$)/u.test(path) ||
      (win && (!/^[a-z]:[\\/]/i.test(path) || /[:<>|"?*]/.test(path.slice(2))))) return invalid();
  const folder = resolve(path);
  const local = basename(root).toLowerCase() === 'journal' ? dirname(root) : root;
  if (folder === parse(folder).root || inside(folder, homedir()) || inside(folder, local) || inside(local, folder)
      || inside(folder, appRoot) || inside(appRoot, folder)) return invalid();
  for (const dir of [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (dir && inside(dir, folder)) return invalid();
  }
  const parts = folder.slice(parse(folder).root.length).split(sep);
  if (parts.length > 64 || parts.some(p => /^(?:\.git|\.codex|\.ssh|\.gemini)$/i.test(p) ||
    (win && (/[. ]$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))))) return invalid();
  return folder;
}

async function directory(folder: string) {
  const root = parse(folder).root;
  let cursor = root;
  const dirs: BigIntStats[] = [];
  for (const part of folder.slice(cursor.length).split(sep)) {
    cursor = join(cursor, part);
    const stat = await lstat(cursor, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) return invalid();
    dirs.push(stat);
  }
  if (relative(folder, await realpath(folder))) return invalid();
  const stat = await lstat(folder, { bigint: true });
  const last = dirs.at(-1)!;
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== last.dev || stat.ino !== last.ino) return invalid();
  // Windows 的 DriveFS 虚拟卷从盘根到普通文件均报告零链接。仅在整条路径同卷且身份有效时接受。
  if (win && stat.nlink === 0n) {
    dirs.unshift(await lstat(root, { bigint: true }));
    if (stat.dev <= 0n || dirs.some(d => !d.isDirectory() || d.isSymbolicLink() ||
        d.nlink !== 0n || d.dev !== stat.dev || d.ino <= 0n)) return invalid();
    return { key: [stat.dev, ...dirs.map(d => d.ino)].join('/'), zeroDev: stat.dev };
  }
  return { key: [stat.dev, stat.ino].join('/'), zeroDev: undefined };
}

// 先看目录项、再查打开的句柄。限长读取，不跟随链接，不接受硬链接或设备。
async function readRegular(path: string, max: number, zeroDev: bigint | undefined) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size <= 0 || before.size > max) return invalid();
  if (zeroDev === undefined ? before.nlink !== 1n :
      before.nlink !== 0n || before.dev !== zeroDev || before.ino <= 0n) return invalid();
  const same = (s: BigIntStats) => s.isFile() && !s.isSymbolicLink() && s.ino === before.ino &&
    s.dev === before.dev && s.size === before.size && s.nlink === before.nlink;
  const file = await open(path, constants.O_RDONLY | (win ? 0 : constants.O_NOFOLLOW));
  try {
    const stat = await file.stat({ bigint: true });
    if (!same(stat)) return invalid();
    const bytes = Buffer.alloc(Number(stat.size));
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) return invalid();
      n += bytesRead;
    }
    if (zeroDev !== undefined && (!same(await file.stat({ bigint: true })) || !same(await lstat(path, { bigint: true })))) return invalid();
    return bytes;
  } finally { await file.close(); }
}

async function exclusive(path: string, bytes: Buffer) {
  const file = await open(path, 'wx');
  try { await file.writeFile(bytes); await file.sync(); }
  finally { await file.close(); }
}

function anchorName(space: string) {
  const name = 'np1-' + space + '.id';
  return anchor.test(name) ? name : invalid();
}

function classify(name: string) {
  const match = payload.exec(name);
  if (match && (match[1] === 'b') === (match[4] === 'bin')) return { type: match[1], item: match[2], hash: match[3] };
}

async function entries(folder: string, visit: (name: string, plain: boolean) => void) {
  let count = 0;
  for await (const entry of await opendir(folder)) {
    if (++count > MAX_FILES) throw Error('limit');
    visit(entry.name, entry.isFile());
  }
}

// 每台机器在第一次授权时写一枚独立标志。两个空目录同时启用也能合流。
// 断盘、路径被复用、恢复备份或换机时不能凭同名空目录自动继续发布。
export async function pairFolder(path: unknown, root: string, known: Set<string>): Promise<Target> {
  const folder = folderPath(path, root);
  const identity = await directory(folder);
  const found = new Set<string>();
  await entries(folder, (name, plain) => {
    const id = anchor.exec(name)?.[1];
    if (!plain || (!id && !classify(name))) invalid();
    if (id && known.has(id)) found.add(id);
  });
  if (found.size > 1 || identity.key !== (await directory(folder)).key) return invalid();
  const space = found.size ? [...found][0] : randomBytes(16).toString('hex');
  const pathId = join(folder, anchorName(space));
  if (!found.size) await exclusive(pathId, marker);
  if (!(await readRegular(pathId, marker.length, identity.zeroDev)).equals(marker)) return invalid();
  return { folder, space };
}

export async function openFolder(target: Target, root: string, active: () => boolean, bad: () => void) {
  const folder = folderPath(target.folder, root);
  const identity = await directory(folder);
  const markerPath = join(folder, anchorName(target.space));
  const guard = async () => {
    if (!active() || identity.key !== (await directory(folder)).key ||
        !(await readRegular(markerPath, marker.length, identity.zeroDev)).equals(marker) || !active()) invalid();
  };
  await guard();
  const events: Files = new Map(), blobs: Files = new Map();
  const tombstones = new Map<string, string>();
  await entries(folder, (name, plain) => {
    if (plain && anchor.test(name)) return;
    const entry = classify(name);
    if (entry?.item) tombstones.set(entry.hash, entry.item);
    if (!plain || !entry) return bad();
    const files = entry.type === 'b' ? blobs : events;
    const names = files.get(entry.hash) ?? [];
    names.push(name);
    files.set(entry.hash, names);
  });
  const verified = new Set<string>();
  async function read(files: Files, hash: string): Promise<Buffer | undefined> {
    if (!HEX.test(hash)) return invalid();
    for (const name of files.get(hash) ?? []) {
      await guard();
      try {
        const data = await readRegular(join(folder, name), files === events ? MAX_EVENT : NOTE_ASSET_MAX, identity.zeroDev);
        if (sha(data) === hash) {
          if (files === blobs) verified.add(hash);
          return data;
        }
      } catch { /* 半写、被替换或网盘暂不可读，试同摘要其他副本。 */ }
      bad();
    }
  }

  async function put(files: Files, hash: string, data: Buffer, deleted?: string) {
    const isEvent = files === events;
    if (!HEX.test(hash) || data.length > (isEvent ? MAX_EVENT : NOTE_ASSET_MAX) || sha(data) !== hash) return invalid();
    if ((!isEvent && verified.has(hash)) || await read(files, hash)) return;
    if (deleted && !HEX.test(deleted)) return invalid();
    const name = ['np1', deleted ? 'd-' + deleted : isEvent ? 'e' : 'b', hash, randomBytes(8).toString('hex')].join('-') + (isEvent ? '.json' : '.bin');
    await guard();
    await exclusive(join(folder, name), data);
    files.set(hash, [name]);
    if (!isEvent) verified.add(hash);
  }

  return {
    events: [...events.keys()], tombstones,
    readEvent: (hash: string) => read(events, hash),
    readBlob: (hash: string) => read(blobs, hash),
    putEvent: (hash: string, data: Buffer, deleted?: string) => put(events, hash, data, deleted),
    putBlob: (hash: string, data: Buffer) => put(blobs, hash, data),
  };
}
