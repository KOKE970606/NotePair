// 照片墙只在本机缓存缩图。原图仍由相纸暂存或主机保管，不进这里，也不进备份。
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const EDGE = 480;
const MAX_BYTES = 128 * 1024 * 1024;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function dataUrl({ mime, data }) {
  return `data:${mime};base64,${data.toString('base64')}`;
}

function thumbnail(nativeImage, file) {
  try {
    let image = nativeImage.createFromBuffer(file.data);
    if (image.isEmpty()) return null;
    const { width, height } = image.getSize();
    if (Math.max(width, height) > EDGE) {
      image = image.resize(width > height ? { width: EDGE } : { height: EDGE });
    }
    // 线稿和透明底留透明，照片用 JPEG。解码不了的动图只在这次显示原图。
    const jpeg = file.mime === 'image/jpeg';
    const data = jpeg ? image.toJPEG(84) : image.toPNG();
    return data.length ? { mime: jpeg ? 'image/jpeg' : 'image/png', data } : null;
  } catch { return null; }
}

class PhotoCache {
  constructor({ root, host, nativeImage, maxBytes = MAX_BYTES }) {
    this.dir = path.join(root, 'photo-cache');
    this.host = host;
    this.nativeImage = nativeImage;
    this.maxBytes = maxBytes;
    this.entries = new Map();
    this.bytes = 0;
    this.pending = new Map();
    this.queue = Promise.resolve();
  }

  key(owner, id) {
    return crypto.createHash('sha256').update(JSON.stringify([this.host, owner, id])).digest('hex') + '.thumb';
  }

  // 仅目录索引和落盘串行，网络取图不挡住其他已缓存的照片。
  serial(job) {
    const run = this.queue.then(async () => {
      if (!this.ready) await this.scan();
      return job();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async scan() {
    await fs.mkdir(this.dir, { recursive: true });
    const files = (await fs.readdir(this.dir, { withFileTypes: true }))
      .filter(file => file.isFile() && /^[a-f0-9]{64}\.thumb$/.test(file.name));
    const rows = [];
    for (let i = 0; i < files.length; i += 32) {
      await Promise.all(files.slice(i, i + 32).map(async ({ name }) => {
        const stat = await fs.stat(path.join(this.dir, name)).catch(() => null);
        if (stat) rows.push({ name, size: stat.size, time: stat.mtimeMs });
      }));
    }
    for (const row of rows.sort((a, b) => a.time - b.time)) {
      this.entries.set(row.name, row.size);
      this.bytes += row.size;
    }
    this.ready = true;
    await this.trim(0);
  }

  async discard(key) {
    await fs.unlink(path.join(this.dir, key)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    this.bytes -= this.entries.get(key) || 0;
    this.entries.delete(key);
  }

  async trim(extra) {
    for (const key of this.entries.keys()) {
      if (this.bytes + extra <= this.maxBytes) break;
      await this.discard(key);
    }
  }

  async read(key) {
    if (!this.entries.has(key)) return null;
    const file = path.join(this.dir, key);
    const data = await fs.readFile(file).catch(() => null);
    const png = data?.subarray(0, 8).equals(PNG) && data.subarray(-8, -4).toString() === 'IEND';
    const jpeg = data?.[0] === 255 && data[1] === 216 && data.at(-2) === 255 && data.at(-1) === 217;
    if ((!png && !jpeg) || data.length !== this.entries.get(key)) {
      await this.discard(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, data.length);
    const now = new Date();
    await fs.utimes(file, now, now).catch(() => {});
    return dataUrl({ mime: png ? 'image/png' : 'image/jpeg', data });
  }

  get(owner, id, fetchFile, active) {
    const key = this.key(owner, id);
    if (this.pending.has(key)) return this.pending.get(key);
    const current = () => active() && this.pending.get(key) === job;
    const job = this.serial(() => this.read(key)).catch(() => null).then(async cached => {
      if (!current()) return '';
      if (cached) return cached;
      const file = await fetchFile();
      if (!file || !current()) return '';
      const small = thumbnail(this.nativeImage, file);
      if (!small) return dataUrl(file);
      const { data } = small;
      if (data.length <= this.maxBytes) {
        await this.serial(async () => {
          if (!current()) return;
          await this.trim(data.length);
          await fs.writeFile(path.join(this.dir, key), data, { flag: 'wx' });
          this.entries.set(key, data.length);
          this.bytes += data.length;
        }).catch(() => {}); // 缓存盘不可写也能看图。
      }
      return current() ? dataUrl(small) : '';
    }).finally(() => {
      if (this.pending.get(key) === job) this.pending.delete(key);
    });
    this.pending.set(key, job);
    return job;
  }

  remove(owner, id) {
    const key = this.key(owner, id);
    this.pending.delete(key); // 已发出的请求迟到时也不能把缩图写回。
    return this.serial(() => this.entries.has(key) ? this.discard(key) : undefined);
  }
}

module.exports = { PhotoCache };
