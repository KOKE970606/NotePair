'use strict';
const crypto = require('node:crypto');
const { NOTE_ID } = require('./note-kinds.cjs');
const { createScan, thumbnail } = require('./pen-photo-scan.cjs');

// CLI 的预览保持原有文本，系统确认框按设备语言显示同一条影响说明。
const { defaultPhotoText } = require('./photo-words.js');
const impact = defaultPhotoText('photoNative.impact');
const limit = 30;
const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);

function describe(owner, item) {
  if (typeof item?.assetId !== 'string' || !NOTE_ID.test(item.assetId) || !validDate(item.workDate) ||
      !Number.isSafeInteger(item.rowVersion) || item.rowVersion < 1 || !Array.isArray(item.tags) ||
      !item.tags.every(tag => typeof tag === 'string') || typeof item.name !== 'string' ||
      typeof item.labelText !== 'string' || typeof item.mime !== 'string' || !Number.isSafeInteger(item.bytes) || item.bytes < 1 ||
      (item.noteId != null && (typeof item.noteId !== 'string' || !NOTE_ID.test(item.noteId))) ||
      item.deleted || item.purged) throw Error('相纸信息不完整，请刷新照片墙');
  const photo = { id: item.assetId, date: item.workDate, name: item.name, rowVersion: item.rowVersion,
    ...(item.noteId ? { sketchId: item.noteId } : {}),
    caption: item.labelText, tags: [...item.tags], bytes: item.bytes, mime: item.mime };
  // 与本机未同步的摆放分开。标签也属于用户确认的范围，但不会推进行版。
  const version = crypto.createHash('sha256').update(JSON.stringify([owner, item.createdAt, photo])).digest('hex').slice(0, 24);
  return { ...photo, version };
}

function readPlan(data, key, max) {
  if (typeof data !== 'string' || Buffer.byteLength(data) > 800000) throw Error('请提供照片整理方案 JSON');
  let plan;
  try { plan = JSON.parse(data); } catch { throw Error('照片整理方案 JSON 无效'); }
  if (!Array.isArray(plan?.[key]) || !plan[key].length || plan[key].length > max || Object.keys(plan).length !== 1)
    throw Error(key + ' 需要 1 到 ' + max + ' 项');
  return plan[key];
}

function tags(values = []) {
  if (!Array.isArray(values) || values.length > 30) throw Error('每次每张最多增减各 30 个标签');
  const result = values.map(value => {
    const tag = typeof value === 'string' && value.trim().normalize('NFC');
    if (!tag || /[\p{Cc}\p{Cs}]/u.test(value) || [...tag].length > 24) throw Error('标签需要 1 到 24 个字');
    return tag;
  });
  return [...new Set(result)];
}

function refOf({ id, date, rowVersion, tags, sketchId }) {
  return { id, date, rowVersion, tags, ...(sketchId ? { noteId: sketchId } : {}) };
}

// 只统计用户这一份方案。相同标签按相纸数计，已有标签和本次拟加的标签分开看。
function overview(changes) {
  const before = new Set(changes.flatMap(c => c.photo.tags));
  const counts = new Map();
  for (const { after } of changes) {
    for (const name of after) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const tags = [...counts].map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  return {
    photos: changes.length, distinctTags: tags.length, tags,
    newInSelection: tags.filter(t => !before.has(t.name)).map(t => t.name),
    singleUse: tags.filter(t => t.count === 1).length,
    untagged: changes.filter(c => !c.after.length).length,
    removals: changes.reduce((n, c) => n + c.remove.filter(t => c.photo.tags.includes(t)).length, 0),
    captionsToFill: changes.filter(c => c.caption !== undefined).length,
    captionsSkipped: changes.filter(c => c.captionSkipped).length,
  };
}

function createPhotoCommands({ notes, town, nativeImage, now = Date.now }) {
  const scan = createScan(notes, nativeImage);
  // 只保留最后一次预览，不落盘，不允许并发复用。取消或核对失败后也要重新预览。
  let pending;
  return async (input, { account, page, check }) => {
    const { command, id, date, cursor, tag, from, to } = input;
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
    const range = from !== undefined || to !== undefined;
    if (range && (date !== undefined || !validDate(from) || !validDate(to) || from > to || to > today))
      throw Error('请同时提供 --from 和 --to，起止日期不能颠倒、晚于今天或与 --date 混用');

    async function list(query) {
      // 查找、整理和查重按原始记录。永久删除沿用独立相纸的核对接口。
      const inspectOnly = query.assetId && !query.lookup;
      const { status, data } = await notes.photoWall('list', { metadata: 1, ...(!inspectOnly && { scope: 'all' }), ...query });
      verify();
      if (status !== 200) throw Error(data?.error || '暂时无法核对照片墙');
      if (data?.ownerId !== owner || !Array.isArray(data.items) || data.items.length > query.limit ||
          (data.scope != null && data.scope !== 'all') ||
          data.items.some(item => (item?.noteId != null && (inspectOnly || data.scope !== 'all')) ||
            item?.workDate > today || (query.date && item?.workDate !== query.date))) {
        throw Error('无法核对照片墙的账号、日期或范围，请检查主机版本');
      }
      if (query.date && data.date !== query.date) throw Error('请先更新主机再按日期查询或删除相纸');
      if (query.from && (data.from !== query.from || data.to !== query.to ||
          data.items.some(p => p.workDate < query.from || p.workDate > query.to)))
        throw Error('无法核对日期范围，请更新主机');
      if (query.lookup && !data.lookup) throw Error('请先更新主机再整理照片');
      return data;
    }
    async function pageOf(query) {
      const data = await list(query);
      if (data.nextCursor != null && (typeof data.nextCursor !== 'string' || !/^[\w-]{1,512}$/.test(data.nextCursor)))
        throw Error('照片墙翻页位置无效，请重新查询');
      const photos = data.items.map(item => describe(owner, item));
      if (query.tag && photos.some(p => !p.tags.includes(query.tag))) throw Error('照片标签范围有变化，请重新查询');
      return { photos, nextCursor: data.nextCursor ?? null };
    }
    if (command === 'photo list' || command === 'photo duplicates') {
      if (cursor !== undefined && !/^[\w-]{1,512}$/.test(cursor)) throw Error('请使用 photo list 返回的下一页位置');
      const filter = { date, tag: tag === undefined ? undefined : tags([tag])[0], ...(range ? { from, to } : {}) };
      if (command === 'photo duplicates') return scan({ owner, today, filter, cursor, visual: !!input.similar, list: pageOf, verify });
      return pageOf({ ...filter, cursor, limit });
    }

    function reference(target) {
      if (!validDate(target?.date) || target.date > today || typeof target.id !== 'string' || !NOTE_ID.test(target.id) ||
          typeof target.version !== 'string' || !/^[a-f0-9]{24}$/.test(target.version))
        throw Error('请用 photo list 返回的日期、相纸编号和版本');
    }
    async function lookup(target) {
      reference(target);
      const data = await list({ date: target.date, assetId: target.id, limit: 1, lookup: 1 });
      const photo = describe(owner, data.items[0]);
      if (photo.id !== target.id || photo.version !== target.version) throw Error('相纸或标签有变化，请重新查询');
      return photo;
    }
    if (command === 'photo preview') {
      const photo = await lookup(input);
      const bytes = await notes.penPhotoFile(photo, false);
      verify();
      return { photo, ...thumbnail(nativeImage, bytes) };
    }
    async function inspect(target) {
      reference(target);
      const data = await list({ date: target.date, assetId: target.id, limit: 1 });
      if (data.items.length !== 1 || data.items[0].assetId !== target.id ||
          typeof data.inspection !== 'string' || !/^[a-f0-9]{64}$/.test(data.inspection)) {
        throw Error('无法核对这张独立相纸，请刷新照片墙并确认主机版本');
      }
      const photo = describe(owner, data.items[0]);
      if (photo.version !== target.version) throw Error('相纸或标签有变化，请重新运行 photo list');
      return { photo, inspection: data.inspection };
    }
    const seen = new Set();
    function unique(target) {
      reference(target);
      if (seen.has(target.id)) throw Error('同一张相纸只能出现一次');
      seen.add(target.id);
    }
    function preview(kind, details, summary) {
      verify();
      const token = crypto.randomBytes(24).toString('hex'), expires = now() + 120_000;
      pending = { token, expires, owner, today, kind, ...details };
      return { id: token, expiresAt: new Date(expires).toISOString(), account: account.user.name, kind, ...summary };
    }
    if (command === 'photo tags' || command === 'photo organize') {
      pending = null;
      const organize = command === 'photo organize';
      const changes = [];
      for (const item of readPlan(input.data, 'items', organize ? 120 : 30)) {
        unique(item);
        const add = tags(item.add), remove = tags(item.remove);
        if (item.caption !== undefined && (!organize || typeof item.caption !== 'string' ||
            !item.caption.trim() || item.caption.length > 500 || /[<>\p{Cc}\p{Cs}]/u.test(item.caption)))
          throw Error('补空批注请用 photo organize，caption 需要一行文字，最多 500 个字符，不含尖括号');
        if ((!organize && !(add.length || remove.length)) || add.some(t => remove.includes(t)) ||
            Object.keys(item).some(key => !['id', 'date', 'version', 'add', 'remove', 'caption'].includes(key)))
          throw Error('请明确要增加或摘下的标签，同一个标签不能同时增删');
        const photo = await lookup(item);
        const after = [...new Set([...photo.tags.filter(t => !remove.includes(t)), ...add])];
        const fill = item.caption === undefined ? {} : photo.caption.trim() ? { captionSkipped: true } : { caption: item.caption };
        changes.push({ photo, add, remove, after, ...fill });
      }
      const kind = organize ? 'organize' : 'tags';
      const summary = { overview: overview(changes), changes };
      const writes = organize ? changes.filter(c => c.caption !== undefined ||
        c.add.some(t => !c.photo.tags.includes(t)) || c.remove.some(t => c.photo.tags.includes(t))) : changes;
      if (!writes.length) return { kind, account: account.user.name, ...summary, unchanged: true };
      return preview(kind, { changes: writes }, summary);
    }
    if (command === 'photo clean') {
      pending = null;
      const pairs = [], groups = [];
      let potentialBytes = 0;
      for (const group of readPlan(input.data, 'groups', 10)) {
        unique(group?.keep);
        if (!Array.isArray(group.remove) || !group.remove.length || pairs.length + group.remove.length > 10 ||
            Object.keys(group).length !== 2) throw Error('每组明确保留一张，一批共清理 1 到 10 张');
        const keep = await lookup(group.keep), remove = [];
        if (keep.sketchId) throw Error('清理重复照片只能选择独立相纸，涂鸦板图片仅供比对');
        const digest = await notes.penPhotoFile(keep, true);
        verify();
        for (const target of group.remove) {
          unique(target);
          const { photo, inspection } = await inspect(target);
          if (photo.bytes !== keep.bytes || await notes.penPhotoFile(photo, true) !== digest)
            throw Error('只可批量清理原图完全相同的照片');
          verify();
          potentialBytes += photo.bytes;
          remove.push(photo);
          pairs.push({ keep, photo, inspection, digest });
        }
        groups.push({ keep, remove });
      }
      return preview('clean', { pairs }, { groups, potentialBytes, impact: defaultPhotoText('photoNative.batchImpact') });
    }
    if (command === 'photo plan') {
      pending = null;
      const { photo, inspection } = await inspect(input);
      return preview('delete', { photo, inspection }, { photo, impact });
    }
    if (command !== 'photo apply') throw Error('不认识这个照片墙动作');
    const plan = pending;
    if (!plan || plan.token !== id) throw Error('请先用 photo plan、photo tags、photo organize 或 photo clean 预览，再提供本次预览编号');
    pending = null;
    const { photo } = plan;
    function current() {
      verify();
      if (plan.owner !== owner || plan.today !== today || now() >= plan.expires) throw Error('照片预览已失效，请重新预览');
    }
    if (plan.kind === 'tags' || plan.kind === 'organize') {
      current();
      const items = plan.changes.map(({ photo, add, remove, caption }) => ({
        ...refOf(photo), add, remove, ...(caption === undefined ? {} : { caption }),
      }));
      const { status, data } = await notes.photoWall(plan.kind, { items });
      verify();
      if (status === 404 && plan.kind === 'organize') throw Error('请先更新主机再整理照片，并用 photo list 核对');
      if (status !== 200) throw Error(data?.error || '未确认整理结果，请先复查照片墙');
      if (data?.ok !== true || data.ownerId !== owner || !Array.isArray(data.photos) || data.photos.length !== items.length ||
          plan.changes.some(({ photo, after, caption }, i) => {
            const row = data.photos[i];
            return row?.id !== photo.id || !Array.isArray(row.tags) || row.tags.length !== after.length ||
              (caption !== undefined && (row.caption !== caption || row.rowVersion !== photo.rowVersion + 1)) ||
              after.some(tag => !row.tags.includes(tag));
          })) throw Error('照片整理回执不完整，请先用 photo list 复查');
      town.refreshPhotos?.();
      return { applied: true, photos: data.photos };
    }
    if (plan.kind === 'clean') {
      async function recheck() {
        const checked = new Set();
        for (const pair of plan.pairs) {
          current();
          if (!checked.has(pair.keep.id)) {
            const keep = await lookup(pair.keep);
            if (await notes.penPhotoFile(keep, true) !== pair.digest) throw Error('保留的原图已变化');
            checked.add(keep.id);
          }
          if ((await inspect(pair.photo)).inspection !== pair.inspection) throw Error('原图有变化，请重新预览');
        }
        current();
      }
      await recheck();
      current();
      const rows = plan.pairs.map(({ keep, photo, inspection }) => ({ photo, keep: refOf(keep), inspection }));
      return town.confirmPhotoCleanup({ owner, accountName: account.user.name, rows }, recheck, current);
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
