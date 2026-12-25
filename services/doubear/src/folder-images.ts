// 仅核验手账库里的相纸副本和收到的原图字节。不访问生图目录，不重编码，不接收文件名。
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { decodeNoteAsset, NOTE_ASSET_MAX, type NoteAssetRow, type NoteStore } from './notes.ts';

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
class InvalidImage extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidImage('相纸无法安全核验');
}

function size(w: number, h: number) {
  check(w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 64 * 1024 * 1024);
}

// 私人同步保留内嵌元数据的原始字节，不提取成正文。压缩色彩配置仍限量核对 ICC 文件头。
function pngProfile(chunk: Buffer) {
  const split = chunk.indexOf(0);
  check(split >= 1 && split <= 79 && chunk[split + 1] === 0);
  let info: Buffer;
  try { info = inflateSync(chunk.subarray(split + 2), { maxOutputLength: NOTE_ASSET_MAX }); }
  catch (err) {
    if (['Z_DATA_ERROR', 'Z_NEED_DICT', 'Z_BUF_ERROR', 'ERR_BUFFER_TOO_LARGE'].includes((err as NodeJS.ErrnoException).code ?? '')) check(false);
    throw err;
  }
  check(info.length >= 128 && info.readUInt32BE(0) === info.length && info.toString('latin1', 36, 40) === 'acsp');
}

function png(data: Buffer) {
  let pixels = 0, header = 0, color = 0;
  let ended = false, profile = false, palette = false;
  for (let at = 8, n = 0; at + 12 <= data.length && n < 8192; n++) {
    const len = data.readUInt32BE(at), start = at + 8, end = start + len;
    check(end + 4 <= data.length && data.readUInt32BE(end) === crc32(data.subarray(at + 4, end)));
    const type = data.toString('latin1', at + 4, start);
    if (!n) {
      check(type === 'IHDR' && len === 13);
      size(data.readUInt32BE(start), data.readUInt32BE(start + 4));
      const depth = data[start + 8];
      color = data[start + 9];
      check(color === 3 ? [1, 2, 4, 8].includes(depth) : color === 0 ? [1, 2, 4, 8, 16].includes(depth)
        : [2, 4, 6].includes(color) && [8, 16].includes(depth));
      check(data[start + 10] === 0 && data[start + 11] === 0 && data[start + 12] <= 1);
    } else if (type === 'IDAT') {
      check(!ended && (color !== 3 || palette));
      // zlib 头可能跨越两个 IDAT；核对压缩方法与校验位，不展开像素。
      for (let i = 0; i < len && pixels + i < 2; i++) header = (header << 8) | data[start + i];
      pixels += len;
    } else if (type === 'IEND') {
      check(pixels >= 8 && (header & 0x8f20) === 0x0800 && header % 31 === 0 && !len && end + 4 === data.length);
      return;
    } else if (type === 'PLTE') {
      check(!palette && !pixels && color !== 0 && color !== 4 && len > 0 && len <= 768 && len % 3 === 0);
      palette = true;
    } else {
      // caBX（C2PA）、eXIf、iTXt 等辅助块统一核对边界与 CRC，不解释来源声明或文字。
      // 未知关键块或动画帧不能当作元数据略过。
      check(/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(type) && !['acTL', 'fcTL', 'fdAT'].includes(type));
      ended ||= pixels > 0;
      if (type === 'iCCP') { check(!profile && !pixels); profile = true; pngProfile(data.subarray(start, end)); }
    }
    at = end + 4;
  }
  check(false);
}

function jpeg(data: Buffer) {
  let components = 0, scan = false;
  for (let at = 2, n = 0; at + 1 < data.length && n < 8192; n++) {
    check(data[at++] === 0xff);
    while (data[at] === 0xff) at++;
    const marker = data[at++];
    if (marker === 0xd9) { check(scan && at === data.length); return; }
    check(at + 2 <= data.length);
    const len = data.readUInt16BE(at), end = at + len;
    check(len >= 2 && end <= data.length);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(!components && len >= 11 && (data[at + 2] === 8 || (marker !== 0xc0 && data[at + 2] === 12)));
      components = data[at + 7];
      check(components > 0 && components <= 4 && len === 8 + 3 * components);
      size(data.readUInt16BE(at + 5), data.readUInt16BE(at + 3));
    } else if (marker === 0xda) {
      const count = data[at + 2];
      check(count > 0 && count <= components && len === 6 + 2 * count);
      scan = true;
      // 跳过熵编码数据与重启标记，渐进 JPEG 的下一个段仍要核验。
      at = end;
      while ((at = data.indexOf(0xff, at)) >= 0 && (data[at + 1] === 0 || (data[at + 1] & 0xf8) === 0xd0)) at += 2;
      check(at > end);
      continue;
    } else {
      // APP0–APP15（含 APP11 的分段 C2PA）和 COM 已按声明长度核对。
      check((marker >= 0xe0 && marker <= 0xef) || [0xc4, 0xdb, 0xdd, 0xfe].includes(marker));
    }
    at = end;
  }
  check(false);
}

function gif(data: Buffer) {
  check(data.length >= 13);
  size(data.readUInt16LE(6), data.readUInt16LE(8));
  const palette = (packed: number) => packed & 128 ? 6 << (packed & 7) : 0;
  let pixels = false;
  for (let i = 13 + palette(data[10]), n = 0; i < data.length && n < 8192; n++) {
    const code = data[i++];
    if (code === 0x3b) { check(pixels && i === data.length); return; }
    if (code === 0x2c) {
      check(i + 10 <= data.length);
      size(data.readUInt16LE(i + 4), data.readUInt16LE(i + 6));
      i += 10 + palette(data[i + 8]);
      check(data[i - 1] >= 2 && data[i - 1] <= 8 && data[i] > 0);
      pixels = true;
    } else {
      check(code === 0x21);
      const label = data[i++];
      // 应用扩展（含 ICC/XMP）、纯文本和注释均由长度明确的子块组成。
      if (label === 0xff) check(data[i] === 11);
      else if (label === 0x01) check(data[i] === 12);
      else if (label === 0xf9) check(data[i] === 4 && data[i + 5] === 0);
      else check(label === 0xfe);
    }
    while (data[i]) i += data[i] + 1;
    check(i < data.length);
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
      check(!pixels && len > 10 && data.readUIntLE(at + 3, 3) === 0x2a019d);
      size(data.readUInt16LE(at + 6) & 16383, data.readUInt16LE(at + 8) & 16383);
      pixels = true;
    } else if (type === 'VP8L') {
      check(!pixels && len > 5 && data[at] === 0x2f);
      const value = data.readUInt32LE(at + 1);
      size((value & 16383) + 1, ((value >>> 14) & 16383) + 1);
      pixels = true;
    } else if (type === 'VP8X') {
      check(n === 0 && len === 10);
      size(data.readUIntLE(at + 4, 3) + 1, data.readUIntLE(at + 7, 3) + 1);
    } else check(['ALPH', 'EXIF', 'ICCP', 'XMP ', 'C2PA'].includes(type));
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
  const cache = new Map<string, { key: string; hash: string | null }>();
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
    if (prior?.key === key) {
      check(prior.hash !== null);
      if (!load) return { hash: prior.hash };
    }
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const same = () => signature(fstatSync(fd, { bigint: true }), row.byte_size) === key;
      check(same());
      const data = readFileSync(fd);
      check(same() && data.length === row.byte_size && signature(lstatSync(path, { bigint: true }), row.byte_size) === key);
      // 只记住完整、稳定读回后的确定格式错误。读取失败、文件替换或摘要冲突下次重试。
      let hash: string;
      try { hash = prior?.key === key ? digest(data) : verifyFolderImage(data, row.mime).hash; }
      catch (err) {
        if (err instanceof InvalidImage) cache.set(path, { key, hash: null });
        throw err;
      }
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
