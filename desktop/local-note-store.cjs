// 本机暂存：每张贴一个文件，原图和原图记录另存。先写临时文件并刷盘再改名，避免半截稿。
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeDurable } = require('./atomic-file.cjs');
const { NOTE_ID } = require('./note-kinds.cjs');

const USER_ID = /^[A-Za-z0-9_-]{1,120}$/;

/** 本机恢复分区按「主机地址 + 用户 ID」分开；主机地址只取哈希。 */
function hostKeyOf(serverUrl) {
  return crypto.createHash('sha1').update(String(serverUrl || '')).digest('hex').slice(0, 12);
}

function serialize(record) {
  return {
    v: 1,
    noteId: record.noteId,
    ownerId: record.ownerId,
    workDate: record.workDate,
    source: record.source,
    created: record.created,
    synced: record.synced,
    desired: record.desired,
    op: record.op,
    rejected: record.rejected || undefined,
    conflict: record.conflict || undefined,
    updatedAt: record.updatedAt,
  };
}

/** 每张贴一个文件，先写临时文件并刷盘再改名，避免半截稿。 */
class LocalNoteStore {
  // 多个账号共用一个离线入口。确认、切号、登出按调用顺序写，避免旧文件晚改名覆盖新身份。
  #identityWrites = Promise.resolve();

  #queueIdentity(write) {
    const result = this.#identityWrites.then(write);
    // 本次错误仍交还调用者，但不能阻塞下一次登录或清理。
    this.#identityWrites = result.catch(() => {});
    return result;
  }

  constructor(root, serverUrl) {
    // 历史目录名，存着用户的本机稿，不改。
    this.base = path.join(root, 'sticky-m2', hostKeyOf(serverUrl));
  }

  userDir(userId) {
    if (!USER_ID.test(userId)) throw new Error('用户标识无效');
    return path.join(this.base, userId, 'notes');
  }

  async list(userId) {
    const dir = this.userDir(userId);
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')));
      } catch (error) {
        console.warn('本机草稿读取失败，保留原件并跳过', name, error?.code || error?.name);
      }
    }
    return out;
  }

  async write(userId, record) {
    const dir = this.userDir(userId);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${record.noteId}.json`);
    // 内容先刷到磁盘再改名：拿到这条回执才算“已暂存到本机”。
    await writeDurable(target, `${JSON.stringify(serialize(record))}\n`);
  }

  /** 图章按主机和账号分区，只保留每天最后一次未确认的选择。 */
  dayMetaFile(userId) {
    return path.join(path.dirname(this.userDir(userId)), 'day-meta.json');
  }

  async readDayMeta(userId) {
    let raw;
    try { raw = JSON.parse(await fsp.readFile(this.dayMetaFile(userId), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return new Map();
      throw error;
    }
    // 读不全或分区不符时不能当成空队列，避免下次保存覆盖原稿。
    if (raw?.v !== 1 || raw.ownerId !== userId || !Array.isArray(raw.entries)) throw new Error('图章暂存不可读');
    const entries = new Map();
    for (const { date, weather, mood, opId } of raw.entries) {
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof weather !== 'string' || typeof mood !== 'string' ||
          typeof opId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(opId) || entries.has(date)) throw new Error('图章暂存不完整');
      entries.set(date, { date, weather, mood, opId });
    }
    return entries;
  }

  async writeDayMeta(userId, entries) {
    const file = this.dayMetaFile(userId);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await writeDurable(file, `${JSON.stringify({ v: 1, ownerId: userId, entries: [...entries.values()] })}\n`);
  }

  async remove(userId, noteId) {
    try {
      await fsp.unlink(path.join(this.userDir(userId), `${noteId}.json`));
    } catch {
      /* 已经不在了 */
    }
  }

  async count() {
    try {
      return (await fsp.readdir(this.base, { withFileTypes: true })).filter((d) => d.isDirectory()).length;
    } catch {
      return 0;
    }
  }

  /** 上次由服务确认过的账号：断线重开时用来找回本机稿，不靠猜。 */
  async lastIdentity() {
    await this.#identityWrites;
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(this.base, 'last-identity.json'), 'utf8'));
      if (raw && typeof raw.id === 'string' && USER_ID.test(raw.id) && typeof raw.name === 'string') {
        return { id: raw.id, name: raw.name, timezone: raw.timezone, paperClips: raw.paperClips === true };
      }
    } catch {
      /* 还没有确认过身份 */
    }
    return null;
  }

  async rememberIdentity(user, timezone, paperClips = false) {
    if (!user || !USER_ID.test(user.id)) return;
    const data = JSON.stringify({ id: user.id, name: user.name, timezone, paperClips, at: new Date().toISOString() });
    return this.#queueIdentity(async () => {
      await fsp.mkdir(this.base, { recursive: true });
      await writeDurable(path.join(this.base, 'last-identity.json'), data + '\n');
    });
  }

  async forgetIdentity() {
    return this.#queueIdentity(async () => {
      try {
        await fsp.unlink(path.join(this.base, 'last-identity.json'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    });
  }

  /* ---------------- 图片：原图与待补传操作都先落本机 ---------------- */

  assetDir(userId) {
    if (!USER_ID.test(userId)) throw new Error('用户标识无效');
    return path.join(this.base, userId, 'assets');
  }

  /** 原图字节单独存文件，不把 base64 塞进 JSON 恢复稿。 */
  async writeAssetBytes(userId, assetId, bytes) {
    const dir = this.assetDir(userId);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, assetId);
    // 原图刷盘后再改名：断线重开必须能画回来。
    await writeDurable(target, bytes);
  }

  async readAssetBytes(userId, assetId) {
    try {
      return await fsp.readFile(path.join(this.assetDir(userId), assetId));
    } catch {
      return null;
    }
  }

  /** 每张图一条元数据：稳定 assetId、opId、所属贴、摆放与上传状态。 */
  async writeAssetRecord(userId, record) {
    const dir = path.join(this.assetDir(userId), 'meta');
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${record.assetId}.json`);
    await writeDurable(target, `${JSON.stringify({
      v: 1,
      assetId: record.assetId,
      opId: record.opId,
      ownerId: record.ownerId,
      noteId: record.noteId ?? null,
      createNoteId: record.createNoteId ?? null,
      syncedNoteId: record.syncedNoteId ?? null,
      workDate: record.workDate,
      name: record.name,
      mime: record.mime,
      ext: record.ext,
      placement: record.placement,
      createPlacement: record.createPlacement,
      syncedPlacement: record.syncedPlacement,
      rowVersion: record.rowVersion,
      syncedDeleted: record.syncedDeleted,
      change: record.change,
      rejected: record.rejected || undefined,
      conflict: record.conflict,
      purged: record.purged || undefined,
      uploaded: record.uploaded === true,
      deleted: record.deleted === true,
    })}\n`);
  }

  async listAssetRecords(userId) {
    const dir = path.join(this.assetDir(userId), 'meta');
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return []; }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try { out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'))); }
      catch (error) { console.warn('本机相纸记录读取失败，保留原件并跳过', name, error?.code || error?.name); }
    }
    return out;
  }

  async removeAsset(userId, assetId) {
    if (typeof assetId !== 'string' || !NOTE_ID.test(assetId)) throw new Error('图片标识无效');
    const dir = this.assetDir(userId);
    const meta = path.join(dir, 'meta', `${assetId}.json`);
    try {
      for (const file of [meta, path.join(dir, assetId)]) {
        try { await fsp.unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    } catch (error) {
      // Windows 上原图可能仍被占用。只留下清理标记，下次启动重试，不作为草稿读回。
      await fsp.mkdir(path.dirname(meta), { recursive: true });
      await writeDurable(meta, JSON.stringify({ v: 1, ownerId: userId, assetId, purged: true }));
      throw error;
    }
  }
}

module.exports = { LocalNoteStore, hostKeyOf, USER_ID };
