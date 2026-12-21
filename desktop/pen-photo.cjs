'use strict';
const crypto = require('node:crypto');
const { NOTE_ID } = require('./note-kinds.cjs');

// CLI 的预览保持原有文本，系统确认框按设备语言显示同一条影响说明。
const impact = require('./photo-words.js').defaultPhotoText('photoNative.impact');
const limit = 30;
const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);

function describe(owner, item) {
  if (typeof item?.assetId !== 'string' || !NOTE_ID.test(item.assetId) || !validDate(item.workDate) ||
      !Number.isSafeInteger(item.rowVersion) || item.rowVersion < 1 || !Array.isArray(item.tags) ||
      !item.tags.every(tag => typeof tag === 'string') || typeof item.name !== 'string' ||
      typeof item.labelText !== 'string' || typeof item.mime !== 'string' || !Number.isSafeInteger(item.bytes) || item.bytes < 1 ||
      item.noteId != null || item.deleted || item.purged) throw Error('相纸信息不完整，请刷新照片墙');
  const photo = { id: item.assetId, date: item.workDate, name: item.name, rowVersion: item.rowVersion,
    caption: item.labelText, tags: [...item.tags], bytes: item.bytes, mime: item.mime };
  // 与本机未同步的摆放分开。标签也属于用户确认的范围，但不会推进行版。
  const version = crypto.createHash('sha256').update(JSON.stringify([owner, item.createdAt, photo])).digest('hex').slice(0, 24);
  return { ...photo, version };
}

function createPhotoCommands({ notes, town, now = Date.now }) {
  // 只保留最后一次预览，不落盘，不允许并发复用。取消或核对失败后也要重新预览。
  let pending;
  return async (input, { account, page, check }) => {
    const { command, id, date, cursor, tag } = input;
    const owner = account.user.id, today = account.today;
    function verify() {
      check();
      if (!owner || notes.photoOwner() !== owner || page.date !== today) throw Error('照片墙账号或日期已变化，请重新核对');
    }
    verify();
    if (command === 'photo open') {
      if (!town.openPhotos()) throw Error('请先连上主机并登录后再打开照片墙');
      return { opened: true };
    }
    if (date !== undefined && (!validDate(date) || date > today)) throw Error('请指定今天或过去的相纸日期');

    async function list(query) {
      const { status, data } = await notes.photoWall('list', { metadata: 1, ...query });
      verify();
      if (status !== 200) throw Error(data?.error || '暂时无法核对照片墙');
      if (data?.ownerId !== owner || !Array.isArray(data.items) || data.items.length > query.limit ||
          data.items.some(item => item?.workDate > today || (query.date && item?.workDate !== query.date))) {
        throw Error('无法核对照片墙的账号、日期或范围，请检查主机版本');
      }
      if (query.date && data.date !== query.date) throw Error('请先更新主机再按日期查询或删除相纸');
      return data;
    }
    if (command === 'photo list') {
      if (cursor !== undefined && !/^[\w-]{1,512}$/.test(cursor)) throw Error('请使用 photo list 返回的下一页位置');
      if (tag !== undefined && (!tag.trim() || tag.length > 48)) throw Error('请提供有效的照片标签');
      const data = await list({ date, cursor, tag, limit });
      if (data.nextCursor != null && (typeof data.nextCursor !== 'string' || !/^[\w-]{1,512}$/.test(data.nextCursor))) {
        throw Error('照片墙翻页位置无效，请重新查询');
      }
      return { photos: data.items.map(item => describe(owner, item)), nextCursor: data.nextCursor ?? null };
    }

    async function inspect(target) {
      const data = await list({ date: target.date, assetId: target.id, limit: 1 });
      if (data.items.length !== 1 || data.items[0].assetId !== target.id ||
          typeof data.inspection !== 'string' || !/^[a-f0-9]{64}$/.test(data.inspection)) {
        throw Error('无法核对这张独立相纸，请刷新照片墙并确认主机版本');
      }
      const photo = describe(owner, data.items[0]);
      if (photo.version !== target.version) throw Error('相纸或标签有变化，请重新运行 photo list');
      return { photo, inspection: data.inspection };
    }
    if (command === 'photo plan') {
      pending = null;
      if (!date || !NOTE_ID.test(id || '') || !/^[a-f0-9]{24}$/.test(input.version)) {
        throw Error('请用 photo list 返回的日期、相纸编号和版本预览删除');
      }
      const { photo, inspection } = await inspect(input);
      const token = crypto.randomBytes(24).toString('hex'), expires = now() + 120_000;
      pending = { token, owner, today, photo, inspection, expires };
      return { id: token, expiresAt: new Date(expires).toISOString(), account: account.user.name, photo, impact };
    }
    if (command !== 'photo apply') throw Error('不认识这个照片墙动作');
    const plan = pending;
    if (!plan || plan.token !== id) throw Error('请先用 photo plan 预览，再提供本次预览编号');
    pending = null;
    const { photo } = plan;
    function current() {
      verify();
      if (plan.owner !== owner || plan.today !== today || now() >= plan.expires) throw Error('删除预览已失效，请重新预览');
    }
    async function reread() {
      current();
      const { inspection } = await inspect(photo);
      current();
      if (inspection !== plan.inspection) throw Error('相纸或主机原图有变化，请重新预览');
      return inspection;
    }
    await reread();
    const result = await town.confirmPhotoPurge({ owner, accountName: account.user.name, photo }, reread);
    verify();
    if (result.canceled) return { canceled: true, purged: false, id: photo.id, date: photo.date };
    const { status, data } = result;
    if (status !== 200 || data?.ok !== true || data.purged !== true || data.assetId !== photo.id ||
        data.workDate !== photo.date || data.rowVersion !== photo.rowVersion + 1) {
      throw Error(data?.error || '未收到完整删除回执，请先用 photo list 核对结果');
    }
    return { purged: true, id: photo.id, date: photo.date, rowVersion: data.rowVersion };
  };
}

module.exports = { createPhotoCommands };
