'use strict';
const crypto = require('node:crypto');

function decode(nativeImage, bytes) {
  const image = nativeImage?.createFromBuffer(bytes);
  if (!image || image.isEmpty()) throw Error('这张照片无法生成缩略图');
  const { width, height } = image.getSize();
  if (!width || !height) throw Error('图片尺寸无效');
  return { image, width, height };
}

function thumbnail(nativeImage, bytes) {
  const { image, width, height } = decode(nativeImage, bytes);
  const scale = Math.min(1, 480 / Math.max(width, height));
  const small = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  const data = small.toPNG();
  if (!data.length) throw Error('无法生成缩略图');
  return { ...small.getSize(), thumbnail: 'data:image/png;base64,' + data.toString('base64') };
}

// 从缩小后的裸像素重新编码，源图的 EXIF、提示词和文本块都留在本机。
function codexPreview(nativeImage, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 12 * 1024 * 1024 || bytes.length < 24 ||
      (bytes.readUInt32BE(0) !== 0x89504e47 && bytes.readUIntBE(0, 3) !== 0xffd8ff)) return null;
  const { image, width, height } = decode(nativeImage, bytes);
  const scale = Math.min(0.8, 448 / Math.max(width, height));
  const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  const bitmap = image.resize({ ...size, quality: 'best' }).toBitmap();
  if (bitmap.length !== size.width * size.height * 4) return null;
  return nativeImage.createFromBitmap(bitmap, size).toJPEG(84);
}

// 用小图的色块和明暗边缘筛出相似候选。保留宽高比检查，避免把横竖版和纯色图误作同一张。
function sample(nativeImage, bytes) {
  const { image, width, height } = decode(nativeImage, bytes);
  const pixels = image.resize({ width: 9, height: 8, quality: 'best' }).toBitmap();
  if (pixels.length !== 9 * 8 * 4) throw Error('缩略图尺寸不符');
  const levels = [], edges = [];
  for (let i = 0; i < pixels.length; i += 4) {
    levels.push((pixels[i] + 2 * pixels[i + 1] + pixels[i + 2]) / 4);
    if (levels.length % 9 !== 1) edges.push(levels.at(-1) - levels.at(-2));
  }
  return { ratio: width / height, pixels, edges, mean: Math.round(levels.reduce((a, b) => a + b) / levels.length) };
}

function closeEnough(a, b) {
  if (Math.abs(a.ratio / b.ratio - 1) > 0.08) return false;
  let delta = 0, different = 0;
  for (let i = 0; i < a.edges.length; i++) {
    if (Math.abs(a.edges[i] - b.edges[i]) > 18 && ++different > 10) return false;
  }
  for (let i = 0; i < a.pixels.length; i++) {
    delta += Math.abs(a.pixels[i] - b.pixels[i]);
    if (delta > a.pixels.length * 12) return false;
  }
  return true;
}

function rank(a, b) {
  return Number(!!b.caption) - Number(!!a.caption) || b.tags.length - a.tags.length ||
    a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
}

async function report(state, verify) {
  const exact = [], similar = [], buckets = new Map();
  let potentialBytes = 0, slice = Date.now();
  for (const { photos, view } of state.groups.values()) {
    // 同亮度的大图集也定期让出主线程，期间断开、换号或换日就停止。
    if (Date.now() - slice >= 12) {
      await new Promise(resolve => setImmediate(resolve));
      verify();
      slice = Date.now();
    }
    photos.sort(rank);
    if (photos.length > 1) {
      // 涂鸦板图片只供比对。清理必须留下一张独立相纸，板内引用也不会释放空间。
      const loose = photos.filter(photo => !photo.sketchId);
      const bytes = Math.max(0, loose.length - 1) * photos[0].bytes;
      exact.push({ suggestedKeep: loose[0]?.id ?? null, potentialBytes: bytes, photos });
      potentialBytes += bytes;
    }
    if (!view) continue;
    // 同一原图只取一张代表参与视觉比较。每组直接与首张比较，不做传递合并。
    const key = Math.floor(view.mean / 16);
    let group;
    for (let k = key - 1; k <= key + 1 && !group; k++) {
      group = buckets.get(k)?.find(entry => closeEnough(entry.view, view));
    }
    if (!group) {
      group = { view, photos: [] };
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(group);
    }
    group.photos.push(photos[0]);
    if (group.photos.length === 2) similar.push(group.photos);
  }
  return { scanned: state.count, potentialBytes, exact, similar, visualChecked: state.visual,
    visualSkipped: state.visualSkipped, unreadable: state.unreadable };
}

// 每次只在内存保留一份查重进度，跨页比较，分段释放命令行队列。中断后两分钟清掉。
function createScan(notes, nativeImage) {
  let pending, timer;
  return async ({ owner, today, cursor, filter, visual, list, verify }) => {
    if (cursor !== undefined && (!pending || cursor !== pending.token || pending.owner !== owner || pending.today !== today))
      throw Error('查重会话已变化，请重新查询');
    if (!cursor && pending) throw Error('照片还在查重，稍后再试');
    const state = pending || { owner, today, filter, visual, count: 0, groups: new Map(), visualSkipped: [], unreadable: [] };
    pending = null;
    clearTimeout(timer);
    const start = Date.now();
    if (!state.page) {
      const page = await list({ ...state.filter, cursor: state.next, limit: 30 });
      if (page.nextCursor && page.nextCursor === state.next) throw Error('照片墙翻页位置没有前进');
      state.next = page.nextCursor;
      state.page = page.photos;
    }
    while (state.page.length) {
      const photo = state.page.shift();
      if (++state.count > 20000) throw Error('本次超过两万张，请缩小查重范围');
      let bytes, digest;
      try {
        if (state.visual) {
          bytes = await notes.penPhotoFile(photo, false);
          digest = crypto.createHash('sha256').update(bytes).digest('hex');
        } else digest = await notes.penPhotoFile(photo, true);
      } catch (error) {
        verify();
        if (error.code !== 'PHOTO_UNAVAILABLE') throw error;
        state.unreadable.push(photo.id);
      }
      verify();
      if (digest) {
        let group = state.groups.get(digest);
        if (!group) {
          group = { photos: [] };
          state.groups.set(digest, group);
          if (state.visual) {
            try { group.view = sample(nativeImage, bytes); } catch { /* 解码不了仍能比较原始字节 */ }
          }
        }
        if (state.visual && !group.view) state.visualSkipped.push(photo.id);
        group.photos.push(photo);
      }
      if (Date.now() - start > 5000) break;
    }
    if (!state.page.length) {
      if (!state.next) return report(state, verify);
      state.page = null;
    }
    state.token = crypto.randomBytes(24).toString('hex');
    pending = state;
    timer = setTimeout(() => { pending = null; }, 120000);
    timer.unref();
    return { nextCursor: state.token };
  };
}

module.exports = { createScan, thumbnail, codexPreview };
