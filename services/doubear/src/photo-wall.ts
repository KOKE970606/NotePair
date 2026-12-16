import { lstatSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

import type { ApiResult, NoteAssetRow, NoteStore } from './notes.ts';

// 历史和新相纸用同一个索引。游标只定位，不决定账号或数据范围。
const VISIBLE = 'a.user_id = ? AND a.work_date <= ? AND a.note_id IS NULL AND a.deleted = 0';
const invalid = (error: string): ApiResult => ({ status: 400, body: { error, code: 'invalid' } });
const conflict = (error: string): ApiResult => ({ status: 409, body: { error, code: 'conflict' } });

function tagName(value: unknown): string | null {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) return null;
  const tag = value.trim().normalize('NFC');
  return tag && tag.length <= 48 && [...tag].length <= 24 ? tag : null;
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

export function listPhotos(store: NoteStore, userId: string, today: string, query: URLSearchParams): ApiResult {
  const limit = Number(query.get('limit') ?? 60);
  if (!Number.isInteger(limit) || limit < 1) return invalid('每页张数无效');
  const pageSize = Math.min(limit, 120);
  const tag = query.get('tag') ? tagName(query.get('tag')) : '';
  if (tag === null) return invalid('标签需要 1 到 24 个字');
  const rawCursor = query.get('cursor');
  const cursor = rawCursor ? parseCursor(rawCursor) : null;
  if (rawCursor && !cursor) return invalid('翻页位置无效');

  const { db } = store;
  const stats = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(a.byte_size), 0) AS bytes
    FROM note_assets a WHERE ${VISIBLE}`).get(userId, today) as { count: number; bytes: number };
  const tags = db.prepare(`SELECT t.tag AS name, COUNT(*) AS count FROM note_photo_tags t
    JOIN note_assets a ON a.user_id = t.user_id AND a.asset_id = t.asset_id
    WHERE ${VISIBLE} GROUP BY t.tag ORDER BY count DESC, t.tag`).all(userId, today) as { name: string; count: number }[];
  const total = tag ? tags.find(item => item.name === tag)?.count ?? 0 : stats.count;

  const rows = db.prepare(`SELECT a.asset_id AS assetId, a.work_date AS workDate, a.created_at AS createdAt,
      a.label_text AS labelText, a.label_date AS labelDate, a.frame, a.tape_layout AS tapeLayout, a.tape_count AS tapeCount,
      a.width, a.height, a.size, a.rot, a.mime, a.name, a.byte_size AS bytes, a.row_version AS rowVersion,
      (SELECT json_group_array(tag ORDER BY tag) FROM note_photo_tags t
       WHERE t.user_id = a.user_id AND t.asset_id = a.asset_id) AS tags
    FROM note_assets a WHERE ${VISIBLE}
    ${tag ? 'AND a.asset_id IN (SELECT asset_id FROM note_photo_tags WHERE user_id = ? AND tag = ?)' : ''}
    ${cursor ? 'AND (a.work_date, a.created_at, a.asset_id) < (?, ?, ?)' : ''}
    ORDER BY a.work_date DESC, a.created_at DESC, a.asset_id DESC LIMIT ?`)
    .all(userId, today, ...(tag ? [userId, tag] : []), ...(cursor ?? []), pageSize + 1);
  const items = rows.slice(0, pageSize).map(row => ({ ...row, tags: JSON.parse(String(row.tags)) }));
  const last = rows[pageSize - 1];
  const nextCursor = rows.length > pageSize
    ? Buffer.from(JSON.stringify([last.workDate, last.createdAt, last.assetId])).toString('base64url') : null;
  return { status: 200, body: { ownerId: userId, items, nextCursor, total, ...stats, tags } };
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

export function purgePhoto(store: NoteStore, row: NoteAssetRow, baseRow: number): ApiResult {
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
