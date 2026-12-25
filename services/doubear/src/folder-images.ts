// 仅核验手账库里的相纸副本和收到的原图字节。不访问生图目录，不重编码，不接收文件名。
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { decodeNoteAsset, NOTE_ASSET_MAX, type NoteAssetRow, type NoteStore } from './notes.ts';
import { privateText } from './folder-privacy.ts';

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('相纸无法安全核验');
}
function privateImage(): never { throw Error('privacy'); }

function size(w: number, h: number) {
  check(w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 64 * 1024 * 1024);
}

// 不把生成参数、聊天、注释和无法检查的压缩文字连同图片一起传出去。
function metadata(data: Buffer) {
  if (data.length > 256 * 1024) privateImage();
  const unsafe = (text: string) => privateText(text) ||
    /prompt|parameters|workflow|usercomment|<script|(?:chat|conversation)[_-]?(?:id|history)|["']role["']\s*:/i.test(text);
  const clean = (s: string) => s.replace(/[\u0000-\u001f]+/g, '\n');
  if (unsafe(clean(data.toString())) || unsafe(clean(data.toString('utf16le'))) ||
      unsafe(clean(data.subarray(1).toString('utf16le')))) privateImage();
}

// 有些截图会嵌入 sRGB 或 Display P3 色彩配置。只接受尺寸受限、带 ICC 文件头的色彩数据。
function pngProfile(chunk: Buffer) {
  const split = chunk.indexOf(0);
  if (split < 1 || split > 79 || chunk[split + 1] !== 0 || chunk.length > 256 * 1024) privateImage();
  metadata(chunk.subarray(0, split));
  const info = inflateSync(chunk.subarray(split + 2), { maxOutputLength: 256 * 1024 });
  check(info.length >= 128 && info.readUInt32BE(0) === info.length && info.toString('latin1', 36, 40) === 'acsp');
  metadata(info);
}

function png(data: Buffer) {
  let pixels = false, profile = false;
  for (let at = 8, n = 0; at + 12 <= data.length && n < 8192; n++) {
    const len = data.readUInt32BE(at), start = at + 8, end = start + len;
    check(end + 4 <= data.length && data.readUInt32BE(end) === crc32(data.subarray(at + 4, end)));
    const type = data.toString('latin1', at + 4, start);
    if (!n) {
      check(type === 'IHDR' && len === 13);
      size(data.readUInt32BE(start), data.readUInt32BE(start + 4));
    } else if (type === 'IDAT') pixels ||= len > 0;
    else if (type === 'IEND') { check(pixels && !len && end + 4 === data.length); return; }
    else if (type === 'iCCP') { check(!profile); profile = true; pngProfile(data.subarray(start, end)); }
    else if (type === 'tEXt') {
      if (len > 160 || !/^(Software|Creation Time|date:create|date:modify|date:timestamp)\0[\x20-\x7e]+$/.test(data.toString('latin1', start, end))) privateImage();
      metadata(data.subarray(start, end));
    } else if (type === 'eXIf') metadata(data.subarray(start, end));
    else if (!['PLTE', 'tRNS', 'cHRM', 'gAMA', 'sBIT', 'sRGB', 'bKGD', 'hIST', 'pHYs', 'tIME', 'cICP', 'mDCv', 'cLLi'].includes(type)) privateImage();
    at = end + 4;
  }
  check(false);
}

function jpeg(data: Buffer) {
  let frame = false, scan = false;
  for (let at = 2, n = 0; at + 1 < data.length && n < 8192; n++) {
    check(data[at++] === 0xff);
    while (data[at] === 0xff) at++;
    const marker = data[at++];
    if (marker === 0xd9) { check(scan && at === data.length); return; }
    const len = data.readUInt16BE(at), end = at + len;
    check(len >= 2 && end <= data.length);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(!frame && len >= 11);
      size(data.readUInt16BE(at + 5), data.readUInt16BE(at + 3));
      frame = true;
    } else if (marker === 0xda) {
      check(frame && len >= 8);
      scan = true;
      // 跳过熵编码数据与重启标记，渐进 JPEG 的下一个段仍要核验。
      at = end;
      while ((at = data.indexOf(0xff, at)) >= 0 && (data[at + 1] === 0 || (data[at + 1] & 0xf8) === 0xd0)) at += 2;
      check(at > end);
      continue;
    } else if (marker === 0xfe || marker >= 0xe0 && marker <= 0xef) {
      const info = data.subarray(at + 2, end);
      if (!/^(JFIF\0|JFXX\0|Exif\0\0|ICC_PROFILE\0|Adobe)/.test(info.toString('latin1', 0, 12))) privateImage();
      metadata(info);
    } else check([0xc4, 0xdb, 0xdd].includes(marker));
    at = end;
  }
  check(false);
}

function gif(data: Buffer) {
  size(data.readUInt16LE(6), data.readUInt16LE(8));
  const palette = (packed: number) => packed & 128 ? 6 << (packed & 7) : 0;
  let pixels = false;
  for (let i = 13 + palette(data[10]), n = 0; i < data.length && n < 8192; n++) {
    const code = data[i++];
    if (code === 0x3b) { check(pixels && i === data.length); return; }
    if (code === 0x2c) {
      size(data.readUInt16LE(i + 4), data.readUInt16LE(i + 6));
      i += 10 + palette(data[i + 8]);
      pixels = true;
    } else {
      check(code === 0x21);
      const label = data[i++];
      if (label === 0xff && data[i] === 11 && data.toString('latin1', i + 1, i + 12) === 'NETSCAPE2.0') i += 12;
      else if (label !== 0xf9) privateImage();
      check(data[i] === (label === 0xff ? 3 : 4) && data[i + data[i] + 1] === 0);
    }
    while (data[i]) i += data[i] + 1;
    i++;
  }
  check(false);
}

function webp(data: Buffer) {
  check(data.length === data.readUInt32LE(4) + 8);
  let pixels = false, at = 12;
  for (let n = 0; at + 8 <= data.length && n < 8192; n++) {
    const type = data.toString('latin1', at, at + 4), len = data.readUInt32LE(at + 4);
    at += 8;
    check(at + len <= data.length);
    if (type === 'VP8 ') {
      check(len >= 10 && data.readUIntLE(at + 3, 3) === 0x2a019d);
      size(data.readUInt16LE(at + 6) & 16383, data.readUInt16LE(at + 8) & 16383);
      pixels = true;
    } else if (type === 'VP8L') {
      check(len >= 5 && data[at] === 0x2f);
      const value = data.readUInt32LE(at + 1);
      size((value & 16383) + 1, ((value >>> 14) & 16383) + 1);
      pixels = true;
    } else if (type === 'VP8X') {
      check(len === 10);
      size(data.readUIntLE(at + 4, 3) + 1, data.readUIntLE(at + 7, 3) + 1);
    } else if (type === 'EXIF' || type === 'ICCP') metadata(data.subarray(at, at + len));
    else if (type !== 'ALPH') privateImage();
    at += len + (len % 2);
  }
  check(pixels && at === data.length);
}

export function verifyFolderImage(data: Buffer, mime: string) {
  check(Buffer.isBuffer(data));
  const file = decodeNoteAsset(data, mime);
  check(file);
  if (mime === 'image/png') png(data);
  else if (mime === 'image/jpeg') jpeg(data);
  else if (mime === 'image/gif') gif(data);
  else webp(data);
  return { hash: digest(data), ext: file.ext };
}

function signature(stat: BigIntStats, bytes: number) {
  check(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(bytes) && bytes > 0 && bytes <= NOTE_ASSET_MAX);
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join('/');
}

export function folderImages(notes: NoteStore, user: string) {
  const cache = new Map<string, { key: string; hash: string }>();
  function pathOf(row: Pick<NoteAssetRow, 'user_id' | 'asset_id' | 'ext' | 'mime'>, create = false) {
    const path = notes.assetPath(row), root = notes.assetsRoot;
    check(path && root && row.user_id === user && lstatSync(root).isDirectory() && !relative(root, realpathSync.native(root)));
    const dir = dirname(path);
    if (create) mkdirSync(dir, { recursive: true });
    check(lstatSync(dir).isDirectory());
    return path;
  }

  // 摘要按文件身份缓存，不常驻原图。真正发布前用同一文件句柄核对身份和字节。
  function inspect(row: Pick<NoteAssetRow, 'user_id' | 'asset_id' | 'mime' | 'ext' | 'byte_size' | 'wall_only'>, load = false) {
    const path = pathOf(row);
    const key = signature(lstatSync(path, { bigint: true }), row.byte_size);
    const prior = cache.get(path);
    if (!load && prior?.key === key) return { hash: prior.hash };
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const same = () => signature(fstatSync(fd, { bigint: true }), row.byte_size) === key;
      check(same());
      const data = readFileSync(fd);
      check(same() && data.length === row.byte_size && signature(lstatSync(path, { bigint: true }), row.byte_size) === key);
      const hash = prior?.key === key ? digest(data) : verifyFolderImage(data, row.mime).hash;
      if (prior?.key === key) check(prior.hash === hash);
      if (row.asset_id.startsWith('ai-') && row.wall_only) check(row.asset_id === 'ai-' + hash);
      cache.set(path, { key, hash });
      return { data, hash };
    } finally { closeSync(fd); }
  }

  function install(id: string, mime: string, ext: string, data: Buffer) {
    const row = { user_id: user, asset_id: id, mime, ext };
    const path = pathOf(row, true);
    // 在同一资料区写完并刷盘后再建硬链接。rename 在 Windows 也可能覆盖已有文件。
    const temp = join(dirname(path), '.np-' + randomUUID() + '.tmp');
    const fd = openSync(temp, 'wx');
    let own: BigIntStats | undefined;
    const intact = () => {
      const current = lstatSync(temp, { bigint: true });
      return current.isFile() && own && current.dev === own.dev && current.ino === own.ino;
    };
    try {
      try {
        own = fstatSync(fd, { bigint: true });
        writeFileSync(fd, data);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      check(pathOf(row) === path && intact());
      try { linkSync(temp, path); }
      catch (error) {
        // 安装后提交前断电，墙归档由内容决定的同名文件可能已经就位。只认完全一致的字节。
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || id !== 'ai-' + digest(data)) throw error;
        check(inspect({ ...row, byte_size: data.length, wall_only: 1 }, true).data?.equals(data));
      }
    } finally {
      // 只释放本次独占创建的临时名。绝不改动原件、网盘或之前遗留的文件。
      if (own && pathOf(row) === path && intact()) unlinkSync(temp);
    }
  }
  return { inspect, install };
}
