import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { localFingerprint } from './work-privacy.ts';
import { crc32 } from 'node:zlib';
import { isValidDateKey, NOTE_ASSET_MAX } from './notes.ts';

export type CodexImage = {
  key: string;
  link?: string;
  day: string;
  mime?: 'image/jpeg' | 'image/png';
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

// PNG 的 eXIf 和 JPEG 的 APP1 共用 TIFF 目录。只取拍摄和数字化日期。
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

function safeSize(width: number, height: number) {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 4096 * 4096;
}

// null 表示不完整或不适合解码，空串表示图片没有可信日期。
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
      if (!safeSize(width, height)) return null;
    } else if (type === 'IHDR' || type === 'acTL') return null;
    else if (type === 'eXIf' && !date) date = exifDay(data.subarray(at + 8, end));
    else if (type === 'tEXt' && !created) created = pngCreated(data.subarray(at + 8, end));
    else if (type === 'IDAT' && size) pixels = true;
    else if (type === 'IEND') return pixels && !size && end + 4 === data.length ? date || created : null;
    at = end + 4;
  }
  return null;
}

// 只接受常用的 8 位 JPEG。检查头部、扫描段和文件尾后，才交给桌面端解码。
function inspectJpeg(data: Buffer): string | null {
  if (data.length < 4 || data.length > NOTE_ASSET_MAX || data.readUInt16BE(0) !== 0xffd8 ||
      data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  let date = '', components = 0;
  for (let at = 2, n = 0; at + 4 < data.length && n < 1024; n++) {
    if (data[at++] !== 0xff) return null;
    while (data[at] === 0xff) at++;
    if (at + 3 > data.length) return null;
    const marker = data[at++], size = data.readUInt16BE(at), end = at + size;
    if (size < 2 || end >= data.length - 2) return null;
    if (marker === 0xe1 && !date && size > 8 && data.toString('latin1', at + 2, at + 8) === 'Exif\0\0') {
      date = exifDay(data.subarray(at + 8, end));
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (components || size < 11 || data[at + 2] !== 8) return null;
      components = data[at + 7];
      if (![1, 3, 4].includes(components) || size !== 8 + 3 * components ||
          !safeSize(data.readUInt16BE(at + 5), data.readUInt16BE(at + 3))) return null;
    } else if (marker === 0xda) {
      const count = data[at + 2];
      return count > 0 && count <= components && size === 6 + 2 * count ? date : null;
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)) return null;
    at = end;
  }
  return null;
}

export function photoDay(data: Buffer, fallback: string): string {
  const today = localDay(Date.now());
  const day = data[0] === 0xff ? inspectJpeg(data) : inspectPng(data);
  return day || (isValidDateKey(fallback) && fallback <= today ? fallback : today);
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

async function readSnapshot(path: string, key: string, jpeg: boolean): Promise<Buffer | null> {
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
      if (fingerprint(path, await file.stat({ bigint: true })) !== key) return null;
      if ((jpeg ? inspectJpeg(data) : inspectPng(data)) === null) return null;
      return data;
    } finally { await file.close(); }
  } catch { return null; }
}

// brain 同时存放浏览器截图、录屏和输入附件。只认英文主题加毫秒时间戳，另核对保存时间。
function antigravityTime(name: string) {
  const match = /^(?:[a-z][a-z0-9]*_){2,}(\d{13})\.(?:jpg|png)$/.exec(name);
  if (!match || /^(?:before|after|screen|snapshot|capture|record|video|browser|desktop|camera|webcam|terminal)/.test(name) ||
      /^(?:user|input|upload|attach|clipboard|paste|download|original|reference|source|cache|thumb|preview|debug|verification)/.test(name) ||
      /_(?:screenshot|screencast|recording|capture|attachment|input|upload)s?_/.test(name)) return 0;
  const ms = Number(match[1]);
  return ms >= Date.UTC(2025, 0, 1) && ms <= Date.now() ? ms : 0;
}

/** 两类来源只枚举指定目录下一层会话里的自动命名文件，均不递归、不跟链接。 */
async function listImages(home: string, folder: 'generated_images' | 'brain'): Promise<CodexImage[]> {
  if (!isAbsolute(home) || /^[\\/]{2}/.test(home)) {
    throw Object.assign(new Error('需要本机生图目录'), { code: 'EINVAL' });
  }
  const root = resolve(home, folder);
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
      if (!entry.isFile()) continue;
      const generated = folder === 'brain' ? antigravityTime(entry.name) : 0;
      if (folder === 'brain' ? !generated : !OUTPUT.test(entry.name)) continue;
      const path = join(dir, entry.name);
      const stat = await lstat(path, { bigint: true }).catch(() => null);
      if (!stat || (generated && Math.abs(Number(stat.mtimeMs) - generated) > 5000)) continue;
      const key = fingerprint(path, stat);
      if (!key) continue;
      // 复制旧图常会刷新文件创建时间，修改时间仍保留原来的保存日期。
      const day = localDay(generated || Math.min(Date.now(), ...[stat.birthtimeMs, stat.mtimeMs].filter(ms => ms > 0n).map(Number)));
      const jpeg = entry.name.endsWith('.jpg');
      found.push({ key, link: localFingerprint(path), day, mime: jpeg ? 'image/jpeg' : 'image/png', read: () => readSnapshot(path, key, jpeg) });
    }
  }
  return found;
}

export function listCodexImages(home = process.env.CODEX_HOME || join(homedir(), '.codex')): Promise<CodexImage[]> {
  return listImages(home, 'generated_images');
}

export function listAntigravityImages(home = join(homedir(), '.gemini', 'antigravity')): Promise<CodexImage[]> {
  return listImages(home, 'brain');
}
