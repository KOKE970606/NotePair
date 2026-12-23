import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { isValidDateKey, NOTE_ASSET_MAX } from './notes.ts';

export type CodexImage = {
  key: string;
  day: string;
  read: () => Promise<Buffer | null>;
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const THREAD = new RegExp(`^${UUID}$`, 'i');
const OUTPUT = new RegExp(`^(?:exec-${UUID}|ig_[a-f0-9]{24,128}|call_[a-z0-9]{16,128})[.]png$`, 'i');
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function localDay(ms: number) {
  const time = new Date(ms);
  return new Date(ms - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

// PNG 的 eXIf 块是 TIFF。仅查主目录及其 Exif 子目录，不读取注释、定位、缩略图等字段。
function exifDay(tiff: Buffer): string {
  const endian = tiff.toString('latin1', 0, 2);
  if (tiff.length < 8 || (endian !== 'II' && endian !== 'MM')) return '';
  const u16 = (at: number) => endian === 'II' ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const u32 = (at: number) => endian === 'II' ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
  if (u16(2) !== 42) return '';
  let start = u32(4), created = '';
  const today = localDay(Date.now());
  for (let level = 0; level < 2; level++) {
    if (start < 8 || start + 2 > tiff.length) break;
    const count = u16(start);
    if (count > 1024 || start + 2 + count * 12 > tiff.length) break;
    let subdir = 0;
    for (let n = 0; n < count; n++) {
      const at = start + 2 + n * 12;
      const tag = u16(at), type = u16(at + 2), size = u32(at + 4), value = u32(at + 8);
      if (tag === 0x8769 && type === 4 && size === 1) subdir = value;
      if ((tag !== 0x9003 && tag !== 0x9004) || type !== 2 || size !== 20 || value + size > tiff.length) continue;
      const stamp = tiff.toString('latin1', value, value + size);
      if (!/^\d{4}:\d{2}:\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\0$/.test(stamp)) continue;
      // DateTimeOriginal 表示拍摄地的钟面时间，直接取日历日期，不能先转成 UTC。
      const day = stamp.slice(0, 10).replaceAll(':', '-');
      if (!isValidDateKey(day) || day > today) continue;
      if (tag === 0x9003) return day;
      created = day;
    }
    start = subdir;
  }
  return created;
}

// 部分生成器把创建时刻放在标准 Creation Time 字段。只取这个短字段，忽略提示词和修改时间。
function pngCreated(text: Buffer) {
  if (text.length > 80 || text.toString('latin1', 0, 14) !== 'Creation Time\0') return '';
  const value = text.toString('latin1', 14);
  const day = value.slice(0, 10);
  if (isValidDateKey(day)) {
    if (value === day) return day <= localDay(Date.now()) ? day : '';
    if (!/^[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/.test(value.slice(10))) return '';
  } else if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return '';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms > Date.now()) return '';
  if (value.endsWith(' GMT') && new Date(ms).toUTCString() !== value) return '';
  return localDay(ms);
}

// null 表示不完整或不适合解码，空串表示有效静态 PNG 但没有可信日期。
function inspectPng(data: Buffer): string | null {
  if (data.length > NOTE_ASSET_MAX || !data.subarray(0, 8).equals(SIGNATURE)) return null;
  let date = '', created = '', pixels = false;
  for (let at = 8, n = 0; at + 12 <= data.length && n < 8192; n++) {
    const size = data.readUInt32BE(at), end = at + 8 + size;
    if (end + 4 > data.length || data.readUInt32BE(end) !== crc32(data.subarray(at + 4, end))) return null;
    const type = data.toString('latin1', at + 4, at + 8);
    if (!n) {
      if (type !== 'IHDR' || size !== 13) return null;
      const width = data.readUInt32BE(at + 8), height = data.readUInt32BE(at + 12);
      if (!width || !height || width > 8192 || height > 8192 || width * height > 4096 * 4096) return null;
    } else if (type === 'IHDR' || type === 'acTL') return null;
    else if (type === 'eXIf' && !date) date = exifDay(data.subarray(at + 8, end));
    else if (type === 'tEXt' && !created) created = pngCreated(data.subarray(at + 8, end));
    else if (type === 'IDAT' && size) pixels = true;
    else if (type === 'IEND') return pixels && !size && end + 4 === data.length ? date || created : null;
    at = end + 4;
  }
  return null;
}

export function photoDay(data: Buffer, fallback: string): string {
  const today = localDay(Date.now());
  return inspectPng(data) || (isValidDateKey(fallback) && fallback <= today ? fallback : today);
}

async function directDirectory(path: string) {
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) {
    throw Object.assign(new Error('生图目录不能使用链接'), { code: 'EINVAL' });
  }
}

// 只把指纹交给增量扫描。目录、会话号及文件名不出此模块。
function fingerprint(path: string, stat: BigIntStats): string {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size < 57n || stat.size > NOTE_ASSET_MAX) return '';
  return createHash('sha256').update([path, stat.dev, stat.ino, stat.size,
    stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs].join('\0')).digest('hex');
}

async function readSnapshot(path: string, key: string): Promise<Buffer | null> {
  try {
    if (relative(path, await realpath(path)) || fingerprint(path, await lstat(path, { bigint: true })) !== key) return null;
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat({ bigint: true });
      if (fingerprint(path, stat) !== key) return null;
      // 即便文件仍在写入，也最多只读枚举时的那一份大小。读前后核对同一文件句柄。
      const data = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      if (fingerprint(path, await file.stat({ bigint: true })) !== key || inspectPng(data) === null) return null;
      return data;
    } finally { await file.close(); }
  } catch { return null; }
}

/** 只枚举 Codex 自动命名的生成图。会话记录、上传的附件、任意子目录及手动另存的图片均不读。 */
export async function listCodexImages(home = process.env.CODEX_HOME || join(homedir(), '.codex')): Promise<CodexImage[]> {
  if (!isAbsolute(home) || /^[\\/]{2}/.test(home)) {
    throw Object.assign(new Error('需要本机 Codex 目录'), { code: 'EINVAL' });
  }
  const root = resolve(home, 'generated_images');
  await directDirectory(resolve(home));
  await directDirectory(root);
  const found: CodexImage[] = [];
  for (const thread of await readdir(root, { withFileTypes: true })) {
    if (!thread.isDirectory() || !THREAD.test(thread.name)) continue;
    const dir = join(root, thread.name);
    let entries;
    try {
      await directDirectory(dir);
      entries = await readdir(dir, { withFileTypes: true });
    } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !OUTPUT.test(entry.name)) continue;
      const path = join(dir, entry.name);
      const stat = await lstat(path, { bigint: true }).catch(() => null);
      if (!stat) continue;
      const key = fingerprint(path, stat);
      if (!key) continue;
      // 复制旧图常会刷新文件创建时间，修改时间仍保留原来的保存日期。
      const day = localDay(Math.min(Date.now(), ...[stat.birthtimeMs, stat.mtimeMs].filter(ms => ms > 0n).map(Number)));
      found.push({ key, day, read: () => readSnapshot(path, key) });
    }
  }
  return found;
}
