// 本机暂存：每张贴一个文件，原图和原图记录另存。先写临时文件并刷盘再改名，避免半截稿。
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeDurable } = require('./atomic-file.cjs');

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
    updatedAt: record.updatedAt,
  };
}

/** 每张贴一个文件，先写临时文件并刷盘再改名，避免半截稿。 */
class LocalNoteStore {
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
      } catch {
        /* 坏文件跳过，不阻塞其余贴 */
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
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(this.base, 'last-identity.json'), 'utf8'));
      if (raw && typeof raw.id === 'string' && USER_ID.test(raw.id) && typeof raw.name === 'string') {
        return { id: raw.id, name: raw.name, timezone: raw.timezone };
      }
    } catch {
      /* 还没有确认过身份 */
    }
    return null;
  }

  async rememberIdentity(user, timezone) {
    if (!user || !USER_ID.test(user.id)) return;
    try {
      await fsp.mkdir(this.base, { recursive: true });
      await fsp.writeFile(
        path.join(this.base, 'last-identity.json'),
        `${JSON.stringify({ id: user.id, name: user.name, timezone, at: new Date().toISOString() })}\n`,
        'utf8',
      );
    } catch {
      /* 记不住身份不影响正文 */
    }
  }

  async forgetIdentity() {
    try {
      await fsp.unlink(path.join(this.base, 'last-identity.json'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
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
      conflict: record.conflict,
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
      try { out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'))); } catch { /* 坏文件跳过 */ }
    }
    return out;
  }

  async removeAsset(userId, assetId) {
    for (const file of [path.join(this.assetDir(userId), assetId), path.join(this.assetDir(userId), 'meta', `${assetId}.json`)]) {
      try { await fsp.unlink(file); } catch { /* 已经不在了 */ }
    }
  }
}

module.exports = { LocalNoteStore, hostKeyOf, USER_ID };
