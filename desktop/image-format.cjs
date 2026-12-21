// 图片格式、体积上限、魔数校验与尺寸读取：供小镇、正式存储与熊 CLI 共用。
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

function detectImageMime(bytes, maxBytes = IMAGE_MAX_BYTES) {
  if (!bytes?.length || bytes.length > maxBytes) return '';
  const header = bytes.toString('latin1', 0, 12);
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (/^RIFF....WEBP/s.test(header)) return 'image/webp';
  return '';
}

function validBase64Image(mime, data, maxBytes = IMAGE_MAX_BYTES) {
  if (!IMAGE_MIMES.includes(mime) || typeof data !== 'string' || !data || data.length > Math.ceil(maxBytes / 3) * 4) return false;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== data) return false;
  return detectImageMime(bytes, maxBytes) === mime;
}

// Electron 的 nativeImage 只解出 PNG 和 JPEG。动图读画布尺寸，原始帧仍交给小镇的 img 显示。
function imageInfo(bytes, nativeImage) {
  const header = bytes.toString('latin1', 0, 12);
  if (/^GIF8[79]a/.test(header) && bytes.length >= 26 && bytes.includes(0x2c, 13) && bytes.includes(0x3b, 24)) {
    return { mime: 'image/gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (/^RIFF....WEBP/s.test(header) && bytes.length >= 30 && bytes.readUInt32LE(4) + 8 === bytes.length) {
    const mime = 'image/webp';
    const type = bytes.toString('ascii', 12, 16);
    if (type === 'VP8X') return { mime, width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    if (type === 'VP8L' && bytes[20] === 0x2f) {
      const size = bytes.readUInt32LE(21);
      return { mime, width: (size & 16383) + 1, height: ((size >>> 14) & 16383) + 1 };
    }
    if (type === 'VP8 ' && bytes.readUIntLE(23, 3) === 0x2a019d) {
      return { mime, width: bytes.readUInt16LE(26) & 16383, height: bytes.readUInt16LE(28) & 16383 };
    }
  }
  const mime = header.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png' : header.startsWith('\xff\xd8\xff') ? 'image/jpeg' : null;
  if (!mime) throw Error('只支持 PNG、JPEG、GIF 和 WebP 图片');
  return { mime, ...nativeImage.createFromBuffer(bytes).getSize() };
}

module.exports = { IMAGE_MAX_BYTES, IMAGE_MIMES, IMAGE_EXT, detectImageMime, validBase64Image, imageInfo };
