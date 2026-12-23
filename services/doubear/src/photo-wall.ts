import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync, type BigIntStats } from 'node:fs';
import { dirname } from 'node:path';

import { isValidDateKey, SKETCH_COLOR, type ApiResult, type NoteAssetRow, type NoteStore } from './notes.ts';

// 历史和新相纸用同一个索引。游标只定位，不决定账号或数据范围。
const VISIBLE = 'a.user_id = ? AND a.work_date <= ? AND a.note_id IS NULL AND a.deleted = 0';
const invalid = (error: string): ApiResult => ({ status: 400, body: { error, code: 'invalid' } });
const conflict = (error: string): ApiResult => ({ status: 409, body: { error, code: 'conflict' } });

function tagName(value: unknown): string | null {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) return null;
  const tag = value.trim().normalize('NFC');
  return tag && tag.length <= 48 && [...tag].length <= 24 ? tag : null;
}

export function validPhotoTags(tags: unknown): tags is string[] {
  return Array.isArray(tags) && tags.length <= 30 &&
    tags.every(t => typeof t === 'string' && tagName(t) === t) && new Set(tags).size === tags.length;
}

export function validPhotoCaption(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 500 && !/[<>\p{Cc}\p{Cs}]/u.test(value);
}

type Cursor = [string, string, string];

function parseCursor(raw: string): Cursor | null {
  if (raw.length > 512 || !/^[\w-]+$/.test(raw)) return null;
  try {
    const tuple = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(tuple) || tuple.length !== 3 || !tuple.every(item => typeof item === 'string')) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tuple[0]) || !tuple[1] || !/^[\w-]{8,80}$/.test(tuple[2])) return null;
    return tuple as Cursor;
  } catch { return null; }
}

// 每轮优先照顾还没被前几张签覆盖的照片。用新增张数乘以新增占比，避免近义签占满顶栏。
function suggestTags(groups: Map<string, string[]>, total: number, refining: boolean) {
  const choices = [...groups].filter(([, ids]) => ids.length < total);
  const covered = new Set<string>();
  const suggested: string[] = [];
  while (suggested.length < 5) {
    let best = 0, winner;
    for (const entry of choices) {
      const ids = entry[1];
      let added = 0;
      for (const id of ids) if (!covered.has(id)) added++;
      // 已经选签后，同时考虑能排除多少张，避免「游戏 33」下首先推荐「游戏截图 31」。
      const score = added * added / ids.length * (refining ? total - ids.length : 1);
      if (score > best) { best = score; winner = entry; }
    }
    if (!winner) break;
    suggested.push(winner[0]);
    for (const id of winner[1]) covered.add(id);
  }
  return suggested;
}

export function listPhotos(store: NoteStore, userId: string, today: string, query: URLSearchParams): ApiResult {
  const limit = Number(query.get('limit') ?? 60);
  if (!Number.isInteger(limit) || limit < 1) return invalid('每页张数无效');
  const pageSize = Math.min(limit, 120);
  const filters: string[] = [];
  for (const raw of query.getAll('tag')) {
    if (raw === '') continue;
    const name = tagName(raw);
    if (!name) return invalid('标签需要 1 到 24 个字');
    if (!filters.includes(name)) filters.push(name);
    if (filters.length > 30) return invalid('最多同时筛选 30 个标签');
  }
  const rawCursor = query.get('cursor');
  const cursor = rawCursor ? parseCursor(rawCursor) : null;
  if (rawCursor && !cursor) return invalid('翻页位置无效');

  const date = query.get('date'), assetId = query.get('assetId');
  const from = query.get('from'), to = query.get('to');
  if ((from !== null || to !== null) && (date !== null || !isValidDateKey(from) || !isValidDateKey(to) ||
      from > to || to > today)) return invalid('相纸日期范围无效');
  if (date !== null && (!isValidDateKey(date) || date > today)) return invalid('相纸日期无效');
  if (assetId !== null && (!date || !/^[\w-]{8,80}$/.test(assetId) || cursor || filters.length)) return invalid('请指定一天中的一张相纸');
  const { db } = store;
  const match = filters.length ? `AND a.asset_id IN (SELECT asset_id FROM note_photo_tags
    WHERE user_id = ? AND tag IN (${filters.map(() => '?').join(',')})
    GROUP BY asset_id HAVING COUNT(*) = ?)` : '';
  const params = filters.length ? [userId, ...filters, filters.length] : [];

  const rows = db.prepare(`SELECT a.asset_id AS assetId, a.work_date AS workDate, a.created_at AS createdAt,
      a.label_text AS labelText, a.label_date AS labelDate, a.frame, a.tape_layout AS tapeLayout, a.tape_count AS tapeCount,
      a.width, a.height, a.size, a.rot, a.mime, a.name, a.byte_size AS bytes, a.row_version AS rowVersion,
      (SELECT json_group_array(tag ORDER BY tag) FROM note_photo_tags t
       WHERE t.user_id = a.user_id AND t.asset_id = a.asset_id) AS tags
    FROM note_assets a WHERE ${VISIBLE}
    ${date ? 'AND a.work_date = ?' : ''}
    ${from ? 'AND a.work_date BETWEEN ? AND ?' : ''}
    ${assetId ? 'AND a.asset_id = ?' : ''}
    ${match}
    ${cursor ? 'AND (a.work_date, a.created_at, a.asset_id) < (?, ?, ?)' : ''}
    ORDER BY a.work_date DESC, a.created_at DESC, a.asset_id DESC LIMIT ?`)
    .all(userId, today, ...(date ? [date] : []), ...(from ? [from, to] : []), ...(assetId ? [assetId] : []),
      ...params, ...(cursor ?? []), pageSize + 1);
  const items = rows.slice(0, pageSize).map(row => ({ ...row, tags: JSON.parse(String(row.tags)) }));
  const last = rows[pageSize - 1];
  const nextCursor = rows.length > pageSize
    ? Buffer.from(JSON.stringify([last.workDate, last.createdAt, last.assetId])).toString('base64url') : null;
  const page = { ownerId: userId, items, nextCursor };
  if (from || query.get('lookup') === '1') {
    return { status: 200, body: { ...page, date, from, to, lookup: query.get('lookup') === '1' } };
  }
  // 熊 CLI 不需要全墙统计。只有预览指定相纸时才查引用、核对原图，普通翻页不触碰文件。
  if (assetId) {
    const row = items.length === 1 && store.getAsset(userId, assetId);
    if (!row) return { status: 404, body: { error: '这一天没有这张独立相纸' } };
    if (hasReference(store, row)) return conflict('还有别的记录在用这张相纸');
    const path = store.assetPath(row);
    try {
      const file = path && store.assetsRoot && inspectPhoto(store.assetsRoot, path);
      if (file && file.isFile() && file.size === BigInt(row.byte_size)) {
        return { status: 200, body: { ...page, date, inspection: inspectionVersion(store, row, file) } };
      }
    } catch { /* 保留无法核对的原图。 */ }
    return conflict('无法核对主机原图，请刷新照片墙');
  }
  if (date || query.get('metadata') === '1') return { status: 200, body: { ...page, date } };
  const stats = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(a.byte_size), 0) AS bytes
    FROM note_assets a WHERE ${VISIBLE}`).get(userId, today) as { count: number; bytes: number };
  // 只查可见相纸的标签关联，不读原图。筛选范围不带翻页游标，换页时推荐保持一致。
  const links = `FROM note_photo_tags t JOIN note_assets a ON a.user_id = t.user_id AND a.asset_id = t.asset_id
    WHERE ${VISIBLE}`;
  const groups = new Map<string, string[]>();
  for (const row of db.prepare(`SELECT t.tag, t.asset_id ${links} ${match} ORDER BY t.tag`).iterate(userId, today, ...params)) {
    const name = String(row.tag);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(String(row.asset_id));
  }
  const total = filters.length ? groups.get(filters[0])?.length ?? 0 : stats.count;
  const counts = [...groups].map(([name, ids]) => ({ name, count: ids.length })).sort((a, b) => b.count - a.count);
  const tags = filters.length ? db.prepare(`SELECT t.tag AS name, COUNT(*) AS count ${links}
    GROUP BY t.tag ORDER BY count DESC, t.tag`).all(userId, today) : counts;
  const related = filters.length ? counts.filter(item => item.count < total) : [];
  return { status: 200, body: { ...page, total, ...stats, tags, related, suggested: suggestTags(groups, total, !!filters.length) } };
}

// 读图、改签和保留副本都只认当前账号仍可见的独立相纸。
function currentPhoto(store: NoteStore, userId: string, today: string, ref: PhotoRef) {
  if (!ref || typeof ref.id !== 'string' || !/^[\w-]{8,80}$/.test(ref.id)) return null;
  const row = store.getAsset(userId, ref.id);
  if (!row || row.purged || row.deleted || row.note_id !== null || row.work_date > today ||
      row.work_date !== ref.date || row.row_version !== ref.rowVersion) return null;
  return row;
}

type PhotoRef = { id: string; date: string; rowVersion: number };
type TaggedPhoto = PhotoRef & { tags: string[] };
function tagsOf(store: NoteStore, row: NoteAssetRow) {
  return store.db.prepare('SELECT tag FROM note_photo_tags WHERE user_id = ? AND asset_id = ? ORDER BY tag')
    .all(row.user_id, row.asset_id).map(item => String(item.tag));
}

function regularPhoto(store: NoteStore, row: NoteAssetRow) {
  const path = store.assetPath(row);
  if (!path || !store.assetsRoot || row.byte_size < 1 || row.byte_size > 12 * 1024 * 1024) return null;
  const file = inspectPhoto(store.assetsRoot, path);
  return file?.isFile() && file.size === BigInt(row.byte_size) ? path : null;
}

export async function photoImage(store: NoteStore, userId: string, today: string, query: URLSearchParams): Promise<ApiResult> {
  const ref = { id: query.get('id') || '', date: query.get('date') || '', rowVersion: Number(query.get('rowVersion')) };
  const row = currentPhoto(store, userId, today, ref);
  const changed = () => conflict('无法核对这张相纸和原图，请重新查询');
  try {
    if (!row || !regularPhoto(store, row)) return changed();
    const file = await store.readAsset(userId, ref.id);
    if (!file || file.data.length !== row.byte_size || !currentPhoto(store, userId, today, ref)) return changed();
    if (query.get('digest') === '1') return { status: 200, body: {
      ownerId: userId, ...ref, digest: createHash('sha256').update(file.data).digest('hex'),
    } };
    return { status: 200, body: null, file };
  } catch { return changed(); }
}

// 独立的整理入口允许补空批注。先核对整批，避免旧主机忽略批注只改标签。
export function tagPhotos(store: NoteStore, userId: string, today: string, items: unknown, organize = false): ApiResult {
  const limit = organize ? 120 : 30;
  if (!Array.isArray(items) || !items.length || items.length > limit) return invalid(`一次处理 1 到 ${limit} 张相纸`);
  return store.tx(() => {
    const seen = new Set<string>();
    for (const item of items) {
      const row = currentPhoto(store, userId, today, item);
      if (!row || seen.has(item.id) || JSON.stringify(tagsOf(store, row)) !== JSON.stringify(item.tags))
        return conflict('相纸或标签有变化，请重新预览');
      if (item.caption !== undefined) {
        if (!organize || !validPhotoCaption(item.caption)) return invalid('请提供一行有效的相纸批注');
        if (row.label_text.trim()) return conflict('这张相纸已有批注，请重新预览');
      }
      if (!validPhotoTags(item.add) || !validPhotoTags(item.remove) || !(item.add.length || item.remove.length || item.caption) ||
          item.add.some((tag: string) => item.remove.includes(tag))) return invalid('标签操作无效');
      seen.add(item.id);
    }
    const add = store.db.prepare('INSERT OR IGNORE INTO note_photo_tags (user_id, asset_id, tag) VALUES (?, ?, ?)');
    const remove = store.db.prepare('DELETE FROM note_photo_tags WHERE user_id = ? AND asset_id = ? AND tag = ?');
    const fill = store.db.prepare(`UPDATE note_assets SET label_text = ?, row_version = row_version + 1, updated_at = ?
      WHERE user_id = ? AND asset_id = ? AND row_version = ?`);
    const now = new Date().toISOString();
    const photos = items.map(item => {
      for (const tag of item.remove) remove.run(userId, item.id, tag);
      for (const tag of item.add) add.run(userId, item.id, tag);
      if (item.caption) fill.run(item.caption, now, userId, item.id, item.rowVersion);
      const saved = store.getAsset(userId, item.id)!;
      return { id: item.id, tags: tagsOf(store, saved),
        ...(item.caption ? { caption: saved.label_text, rowVersion: saved.row_version } : {}) };
    });
    return { status: 200, body: { ok: true, ownerId: userId, photos } };
  });
}

// 删除每张副本前重新逐字节比对，不能仅凭调用方的分组或相似度删除。
export function purgeDuplicate(store: NoteStore, row: NoteAssetRow, today: string, baseRow: number,
    inspection: string, keep: TaggedPhoto): ApiResult {
  const saved = currentPhoto(store, row.user_id, today, keep);
  const changed = () => conflict('保留的相纸已变化或原图不完全相同，请重新查重');
  if (!saved || saved.asset_id === row.asset_id || saved.byte_size !== row.byte_size ||
      JSON.stringify(tagsOf(store, saved)) !== JSON.stringify(keep.tags)) return changed();
  try {
    const left = regularPhoto(store, saved), right = regularPhoto(store, row);
    if (!left || !right || !readFileSync(left).equals(readFileSync(right))) return changed();
  } catch { return changed(); }
  return purgePhoto(store, row, baseRow, inspection);
}

export function tagPhoto(store: NoteStore, row: NoteAssetRow, value: unknown, action: unknown): ApiResult {
  const tag = tagName(value);
  if (!tag) return invalid('标签需要 1 到 24 个字');
  if (action !== 'add' && action !== 'remove') return invalid('标签操作无效');
  const { user_id: userId, asset_id: assetId } = row;
  const { db } = store;
  return store.tx(() => {
    db.prepare(action === 'add'
      ? 'INSERT OR IGNORE INTO note_photo_tags (user_id, asset_id, tag) VALUES (?, ?, ?)'
      : 'DELETE FROM note_photo_tags WHERE user_id = ? AND asset_id = ? AND tag = ?').run(userId, assetId, tag);
    const tags = db.prepare('SELECT tag FROM note_photo_tags WHERE user_id = ? AND asset_id = ? ORDER BY tag')
      .all(userId, assetId).map(item => item.tag);
    return { status: 200, body: { ok: true, assetId, tags } };
  });
}

function marker(row: NoteAssetRow) {
  return { assetId: row.asset_id, workDate: row.work_date, rowVersion: row.row_version, purged: true };
}

export function photoGone(row: NoteAssetRow): ApiResult {
  if (row.purged === 2) {
    return { status: 503, body: { code: 'purge_pending', error: '这张相纸的删除尚未完成，请在主机重启核对后刷新' } };
  }
  return { status: 410, body: { ...marker(row), code: 'purged', error: '这张相纸已经永久删除' } };
}

function hasReference(store: NoteStore, row: NoteAssetRow): boolean {
  // 老版本正文也能指向独立相纸。已撕掉、还能拼回的贴也算引用，历史修订本身不能恢复图片。
  const reference = store.db.prepare(`SELECT 1 FROM notes n,
    json_each(CASE WHEN json_valid(n.body) THEN n.body ELSE '{}' END, '$.images') image
    WHERE n.user_id = ? AND n.format_version = 2 AND image.type = 'object'
      AND json_extract(image.value, '$.assetId') = ? LIMIT 1`).get(row.user_id, row.asset_id);
  if (reference) return true;
  const sketch = store.db.prepare(`SELECT 1 FROM notes n,
    json_each(CASE WHEN json_valid(n.body) THEN n.body ELSE '{}' END, '$.shapes') shape
    WHERE n.user_id = ? AND n.color = ? AND shape.type = 'object'
      AND json_extract(shape.value, '$.kind') = 'image'
      AND json_extract(shape.value, '$.assetId') = ? LIMIT 1`).get(row.user_id, SKETCH_COLOR, row.asset_id);
  if (sketch) return true;
  // Windows 的文件名不区分大小写，不能误删另一行共用的文件。
  return !!store.db.prepare(`SELECT 1 FROM note_assets WHERE user_id = ? COLLATE NOCASE
    AND asset_id = ? COLLATE NOCASE AND ext = ? COLLATE NOCASE
    AND (user_id <> ? OR asset_id <> ?) LIMIT 1`)
    .get(row.user_id, row.asset_id, row.ext, row.user_id, row.asset_id);
}

// 2 表示用户已确认、仍在跨越 SQLite 与文件系统的删除操作。启动恢复只修库，不再删任何文件。
function cancelPurge(store: NoteStore, row: NoteAssetRow): void {
  store.db.prepare(`UPDATE note_assets SET deleted = 0, purged = 0, row_version = row_version - 1
    WHERE user_id = ? AND asset_id = ? AND purged = 2 AND row_version = ?`)
    .run(row.user_id, row.asset_id, row.row_version);
}

function finishPurge(store: NoteStore, row: NoteAssetRow): void {
  const { db } = store;
  const { user_id: userId, asset_id: assetId } = row;
  store.tx(() => {
    const result = db.prepare(`UPDATE note_assets SET purged = 1, label_text = '', label_date = '', name = '',
      byte_size = 0, updated_at = ? WHERE user_id = ? AND asset_id = ? AND purged = 2 AND row_version = ?`)
      .run(new Date().toISOString(), userId, assetId, row.row_version);
    if (result.changes !== 1) throw new Error('相纸的删除标记已经变更');
    db.prepare('DELETE FROM note_photo_tags WHERE user_id = ? AND asset_id = ?').run(userId, assetId);
    // 旧客户端重放上传、摆放、恢复时只能收到永久删除标记，也清掉回执里的旧备注。
    db.prepare(`UPDATE note_ops SET response = ? WHERE user_id = ? AND kind LIKE 'asset.%'
      AND json_valid(response) AND json_extract(response, '$.asset.assetId') = ?`)
      .run(JSON.stringify(photoGone({ ...row, purged: 1 }).body), userId, assetId);
  });
}

// 目录联接与符号链接都不跟随。缺失仅指原图本身，其余访问错误均留待检查。
function inspectPhoto(root: string, path: string) {
  if (!lstatSync(root).isDirectory() || !lstatSync(dirname(path)).isDirectory()) return null;
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

export function recoverPhotoPurges(store: NoteStore): void {
  if (!store.assetsRoot) return;
  const pending = store.db.prepare('SELECT * FROM note_assets WHERE purged = 2 AND deleted = 1 AND note_id IS NULL')
    .all() as NoteAssetRow[];
  for (const row of pending) {
    const path = store.assetPath(row);
    if (!path) continue;
    try {
      const file = inspectPhoto(store.assetsRoot, path);
      if (file === undefined) finishPurge(store, row);
      else if (file?.isFile() && file.size === BigInt(row.byte_size)) cancelPurge(store, row);
    } catch {
      console.warn('有一张相纸尚未完成删除核对，保留标记等待下次启动');
    }
  }
}

// 标签变化不推进行版，文件替换也不会改库。将两者和相纸一起绑定到预览，不传回路径或原图。
function inspectionVersion(store: NoteStore, row: NoteAssetRow, file: BigIntStats): string {
  const tags = store.db.prepare('SELECT tag FROM note_photo_tags WHERE user_id = ? AND asset_id = ? ORDER BY tag')
    .all(row.user_id, row.asset_id);
  return createHash('sha256').update(JSON.stringify([row, tags, String(file.dev), String(file.ino),
    String(file.size), String(file.ctimeNs), String(file.mtimeNs)])).digest('hex');
}

export function purgePhoto(store: NoteStore, row: NoteAssetRow, baseRow: number, inspection?: string): ApiResult {
  if (!Number.isSafeInteger(baseRow) || baseRow < 1) return invalid('基准行版本无效');
  if (row.row_version !== baseRow) return conflict('这张相纸已被改动，请刷新后再确认');
  const path = store.assetPath(row);
  if (!path || !store.assetsRoot) return invalid('图片路径无效');
  const pending = { ...row, row_version: baseRow + 1, deleted: 1, purged: 2 };
  try {
    const before = inspectPhoto(store.assetsRoot, path);
    if (before === null) return invalid('图片路径无效');
    if (!before) return { status: 500, body: { error: '没有找到原图，请检查图片文件', code: 'asset_io' } };
    if (!before.isFile() || before.size !== BigInt(row.byte_size)) return conflict('原图已变更，请先检查图片文件');
    // 先提交可恢复标记，提交失败时原图仍在。标记生效后旧桌面不能读图或复活相纸。
    const refused = store.tx(() => {
      if (inspection !== undefined && inspectionVersion(store, row, before) !== inspection) {
        return conflict('相纸、标签或原图有变化，请重新预览');
      }
      if (hasReference(store, row)) return conflict('还有别的记录在用这张相纸');
      const result = store.db.prepare(`UPDATE note_assets SET deleted = 1, purged = 2, row_version = row_version + 1
        WHERE user_id = ? AND asset_id = ? AND note_id IS NULL AND deleted = 0 AND row_version = ?`)
        .run(row.user_id, row.asset_id, baseRow);
      if (result.changes !== 1) return conflict('这张相纸已被改动，请刷新后再确认');
    });
    if (refused) return refused;
    try {
      const file = inspectPhoto(store.assetsRoot, path);
      if (!file?.isFile() || file.dev !== before.dev || file.ino !== before.ino || file.ctimeNs !== before.ctimeNs ||
          file.size !== before.size || file.mtimeNs !== before.mtimeNs) throw new Error('原图已变更');
      unlinkSync(path);
    } catch (error) {
      cancelPurge(store, pending);
      throw error;
    }
  } catch {
    return { status: 500, body: { error: '删除原图失败，请检查文件是否存在或被占用', code: 'asset_io' } };
  }
  try {
    finishPurge(store, pending);
  } catch {
    return photoGone(pending);
  }
  return { status: 200, body: { ok: true, ...marker(pending) } };
}
