import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync, type BigIntStats } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { isValidDateKey, NOTE_BODY_MAX, SKETCH_COLOR, type ApiResult, type NoteAssetRow, type NoteStore } from './notes.ts';
import { NoteReview } from './note-review.ts';
import { isPhotoSource, photoDimension, photoTopics, PHOTO_TOPICS } from './photo-labels.ts';

// 历史和新相纸用同一个索引。游标只定位，不决定账号或数据范围。
const VISIBLE = 'a.user_id = ? AND a.work_date <= ? AND a.note_id IS NULL AND a.deleted = 0';
// 附件上传在前、正文保存随后，移除组件也会保留原件以便撤销。只认当下同账号、同日、同板实际使用的图片。
export function visibleSketchReference() {
  return `EXISTS (
      SELECT 1 FROM notes n, json_each(CASE WHEN json_valid(n.body) THEN n.body END, '$.shapes') shape
      WHERE n.user_id = a.user_id AND n.note_id = a.note_id AND n.work_date = a.work_date
        AND n.deleted = 0 AND n.format_version = 1 AND n.color = '${SKETCH_COLOR}'
        AND CASE WHEN json_valid(n.body) THEN json_extract(n.body, '$.kind') = 'sketch' AND json_extract(n.body, '$.v') = 1 END
        AND shape.type = 'object' AND json_extract(shape.value, '$.kind') = 'image'
        AND json_extract(shape.value, '$.assetId') = a.asset_id)`;
}
function visibleSources() {
  return `a.user_id = ? AND a.work_date <= ? AND a.deleted = 0 AND a.purged = 0 AND
    (a.note_id IS NULL OR ${visibleSketchReference()})`;
}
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
  // 来源保留在筛选和计数里，不参与内容推荐的覆盖计算。
  const choices = [...groups].filter(([tag, ids]) => ids.length < total && !isPhotoSource(tag));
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

function photoQuery(today: string, query: URLSearchParams) {
  const limit = Number(query.get('limit') ?? 60);
  if (!Number.isInteger(limit) || limit < 1) return invalid('每页张数无效');
  const pageSize = Math.min(limit, 120);
  const topics = [...new Set(query.getAll('topic'))];
  if (topics.length && (query.get('scope') !== 'wall' || topics.some(id => !PHOTO_TOPICS.includes(id))))
    return invalid('照片主题无效');
  const filters: string[] = [];
  for (const raw of query.getAll('tag')) {
    if (raw === '') continue;
    const name = tagName(raw);
    if (!name) return invalid('标签需要 1 到 24 个字');
    if (!filters.includes(name)) filters.push(name);
    if (filters.length + topics.length > 30) return invalid('最多同时筛选 30 个标签');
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
  return { filters, topics, cursor, pageSize, date, assetId, from, to };
}

export function listPhotos(store: NoteStore, userId: string, today: string, query: URLSearchParams): ApiResult {
  const scope = query.get('scope');
  if (scope !== null && scope !== 'all') return invalid('照片范围无效');
  const options = photoQuery(today, query);
  if ('status' in options) return options;
  const { filters, cursor, pageSize, date, assetId, from, to } = options;
  const visible = scope === 'all' ? visibleSources() : VISIBLE;
  const { db } = store;
  const match = filters.length ? `AND a.asset_id IN (SELECT asset_id FROM note_photo_tags
    WHERE user_id = ? AND tag IN (${filters.map(() => '?').join(',')})
    GROUP BY asset_id HAVING COUNT(*) = ?)` : '';
  const params = filters.length ? [userId, ...filters, filters.length] : [];

  const rows = db.prepare(`SELECT a.asset_id AS assetId, a.work_date AS workDate, a.created_at AS createdAt,
      ${scope ? 'a.note_id AS noteId,' : ''}
      a.label_text AS labelText, a.label_date AS labelDate, a.frame, a.tape_layout AS tapeLayout, a.tape_count AS tapeCount,
      a.width, a.height, a.size, a.rot, a.mime, a.name, a.byte_size AS bytes, a.row_version AS rowVersion,
      (SELECT json_group_array(tag ORDER BY tag) FROM note_photo_tags t
       WHERE t.user_id = a.user_id AND t.asset_id = a.asset_id) AS tags
    FROM note_assets a WHERE ${visible}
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
  const page = { ownerId: userId, items, nextCursor, ...(scope ? { scope } : {}) };
  if (from || query.get('lookup') === '1') {
    return { status: 200, body: { ...page, date, from, to, lookup: query.get('lookup') === '1' } };
  }
  // 熊 CLI 不需要全墙统计。只有预览指定相纸时才查引用、核对原图，普通翻页不触碰文件。
  if (assetId) {
    const row = items.length === 1 && store.getAsset(userId, assetId);
    if (!row) return { status: 404, body: { error: '这一天没有这张独立相纸' } };
    if (row.note_id !== null || hasReference(store, row)) return conflict('还有别的记录在用这张相纸');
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
    FROM note_assets a WHERE ${visible}`).get(userId, today) as { count: number; bytes: number };
  // 只查可见相纸的标签关联，不读原图。筛选范围不带翻页游标，换页时推荐保持一致。
  const links = `FROM note_photo_tags t JOIN note_assets a ON a.user_id = t.user_id AND a.asset_id = t.asset_id
    WHERE ${visible}`;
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

type Source = NoteAssetRow & { tags: string };
type WallGroup = { members: Source[]; protected: boolean };
type CachedDigest = { signature: string; digest: string };
// 缓存跟随主机实例，键含账号目录。只缓存摘要，原图不驻留；文件替换、删除、权限异常均不能沿用旧摘要。
const digests = new WeakMap<NoteStore, Map<string, CachedDigest>>();

async function sourceDigest(store: NoteStore, row: Source) {
  const path = store.assetPath(row);
  if (!path || !store.assetsRoot || row.byte_size < 1 || row.byte_size > 12 * 1024 * 1024) return null;
  let cache = digests.get(store);
  if (!cache) { cache = new Map(); digests.set(store, cache); }
  try {
    if (!(await lstat(store.assetsRoot)).isDirectory() || !(await lstat(dirname(path))).isDirectory()) return null;
    const signature = async () => {
      const file = await lstat(path, { bigint: true });
      if (!file.isFile() || file.size !== BigInt(row.byte_size)) return null;
      return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join('/');
    };
    const before = await signature();
    if (!before) return null;
    const cached = cache.get(path);
    if (cached?.signature === before) return cached.digest;
    const bytes = await readFile(path);
    if (bytes.length !== row.byte_size || await signature() !== before) return null;
    const digest = createHash('sha256').update(bytes).digest('hex');
    cache.set(path, { signature: before, digest });
    return digest;
  } catch {
    cache.delete(path);
    return null;
  }
}

// 同步分叉后，两份相纸可能只有批注和标签不同。先按全部同图判断删除保护，
// 再按副本归属分开展示和改签。涂鸦板以整张板接收，附件随所属的板分开。
function separateFolderCopies(store: NoteStore, groups: WallGroup[]): WallGroup[] {
  if (!groups.some(g => g.members.length > 1) ||
      !store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='folder_entries'").get()) return groups;
  const copy = store.db.prepare('SELECT 1 FROM folder_entries WHERE user_id=? AND kind=? AND id=? AND copy=1 LIMIT 1');
  return groups.flatMap(group => {
    if (group.members.length === 1) return [group];
    const branches = new Map<string, Source[]>();
    for (const row of group.members) {
      const branch = copy.get(row.user_id, 'photo', row.asset_id) ? 'photo:' + row.asset_id
        : row.note_id && copy.get(row.user_id, 'note', row.note_id) ? 'note:' + row.note_id : '';
      if (!branches.has(branch)) branches.set(branch, []);
      branches.get(branch)!.push(row);
    }
    return [...branches.values()].map(members => ({ members, protected: group.protected }));
  });
}

// 只给同字节数候选算摘要。原图不可核实时独立展示，绝不用文件名或尺寸代替内容判断。
// 读文件不占数据库事务。异步回来后重查可见关系和标签，再同步完成分组及本次操作。
async function withWallGroups(store: NoteStore, user: string, today: string, size: number | undefined,
    inRange: (row: Source) => boolean, use: (groups: WallGroup[]) => ApiResult): Promise<ApiResult> {
  const statement = store.db.prepare(`SELECT a.*, (SELECT json_group_array(tag ORDER BY tag)
      FROM note_photo_tags t WHERE t.user_id = a.user_id AND t.asset_id = a.asset_id) AS tags
    FROM note_assets a WHERE ${visibleSources()} ${size === undefined ? '' : 'AND a.byte_size = ?'}
    ORDER BY a.work_date DESC, a.created_at DESC, a.asset_id DESC`);
  const hashes = new Map<string, string | null>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = statement.all(user, today, ...(size === undefined ? [] : [size])) as Source[];
    // 只核对所选日期涉及的字节数，其他日期同大小的原件只为检查多来源保护。
    const sizes = new Set(rows.filter(inRange).map(row => row.byte_size));
    const counts = new Map<number, number>();
    for (const row of rows) counts.set(row.byte_size, (counts.get(row.byte_size) ?? 0) + 1);
    const candidates = rows.filter(row => sizes.has(row.byte_size) && counts.get(row.byte_size)! > 1 && !hashes.has(row.asset_id));
    if (!candidates.length) {
      const groups = new Map<string, WallGroup>();
      for (const row of rows) {
        if (!sizes.has(row.byte_size)) continue;
        const hash = hashes.get(row.asset_id);
        const key = hash ?? 'asset:' + row.asset_id;
        const group: WallGroup = groups.get(key) ?? { members: [], protected: false };
        if (inRange(row)) group.members.push(row);
        group.protected ||= row.note_id !== null || groups.has(key) || hash === null;
        groups.set(key, group);
      }
      return use(separateFolderCopies(store, [...groups.values()].filter(group => group.members.length)));
    }
    for (let i = 0; i < candidates.length; i += 4) {
      await Promise.all(candidates.slice(i, i + 4).map(async row => {
        hashes.set(row.asset_id, await sourceDigest(store, row));
      }));
    }
  }
  return conflict('图片仍在变化，请稍后刷新照片墙');
}

function photoTags(members: Source[]): string[] {
  return [...new Set(members.flatMap(row => JSON.parse(row.tags) as string[]))].sort();
}

function wallItem(row: Source, tags: string[], copies: number, protect: boolean) {
  return { assetId: row.asset_id, noteId: row.note_id, workDate: row.work_date, createdAt: row.created_at,
    captionVersion: row.note_id === null ? row.row_version : 0,
    labelText: row.label_text, labelDate: row.label_date, frame: row.frame, tapeLayout: row.tape_layout, tapeCount: row.tape_count,
    width: row.width, height: row.height, size: row.size, rot: row.rot, mime: row.mime, name: row.name,
    bytes: row.byte_size, rowVersion: row.row_version, tags, copies, protected: protect };
}

export async function listWallPhotos(store: NoteStore, user: string, today: string, query: URLSearchParams): Promise<ApiResult> {
  const options = photoQuery(today, query);
  if ('status' in options) return options;
  const { filters, topics, cursor, pageSize, date, assetId, from, to } = options;
  if (assetId !== null) return invalid('单张原件请按来源查询');
  const sources = filters.filter(isPhotoSource), content = filters.filter(tag => !isPhotoSource(tag));
  const refining = filters.length > 0 || topics.length > 0;
  const inRange = (row: Source) => (!date || row.work_date === date) && (!from || (row.work_date >= from && row.work_date <= to!));
  return withWallGroups(store, user, today, undefined, inRange, groups => {
    const all = new Map<string, string[]>(), matched = new Map<string, string[]>();
    const bySource = new Map<string, number>();
    const byTopic = new Map(PHOTO_TOPICS.map(id => [id, { id, count: 0, total: 0 }]));
    const items: ReturnType<typeof wallItem>[] = [];
    let count = 0, bytes = 0, sourceCount = 0, sourceBytes = 0, total = 0;
    const link = (map: Map<string, string[]>, tags: string[], id: string) => {
      for (const tag of tags) {
        if (!map.has(tag)) map.set(tag, []);
        map.get(tag)!.push(id);
      }
    };
    for (const group of groups) {
      // 日期决定有哪些成员参与展示，组外历史只用于保护删除。标签取范围内所有成员的并集。
      const { members } = group;
      const row = members[0], tags = photoTags(members);
      count++;
      bytes += row.byte_size;
      sourceCount += members.length;
      sourceBytes += members.length * row.byte_size;
      link(all, tags, row.asset_id);
      // 主题从范围内同图的原标签并集推导，只算一次，不写回。所有计数都先于分页。
      const ids = photoTopics(tags);
      for (const id of ids) byTopic.get(id)!.total++;
      if (!content.every(tag => tags.includes(tag)) || !topics.every(id => ids.includes(id))) continue;
      // 来源行展示切换后的数量，其他维度则计入全部已选条件。
      for (const tag of tags) if (isPhotoSource(tag)) bySource.set(tag, (bySource.get(tag) ?? 0) + 1);
      if (!sources.every(tag => tags.includes(tag))) continue;
      total++;
      for (const id of ids) byTopic.get(id)!.count++;
      link(matched, tags, row.asset_id);
      if (cursor && (row.work_date > cursor[0] || (row.work_date === cursor[0] &&
          (row.created_at > cursor[1] || (row.created_at === cursor[1] && row.asset_id >= cursor[2]))))) continue;
      items.push(wallItem(row, tags, members.length, group.protected));
    }
    // 某组最新一张可能在日期范围外，代表图确定后重新按代表图排序，再分页。
    const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    items.sort((a, b) => compare(b.workDate, a.workDate) || compare(b.createdAt, a.createdAt) || compare(b.assetId, a.assetId));
    const last = items[pageSize - 1];
    const nextCursor = items.length > pageSize
      ? Buffer.from(JSON.stringify([last.workDate, last.createdAt, last.assetId])).toString('base64url') : null;
    const counts = (links: Map<string, string[]>) => [...links].map(([name, ids]) => ({ name, count: ids.length }))
      .sort((a, b) => b.count - a.count || compare(a.name, b.name));
    const tags = counts(all);
    const facets = {
      tags: tags.map(({ name }) => {
        const dimension = photoDimension(name);
        const count = dimension === 'source' ? bySource.get(name) : matched.get(name)?.length;
        return { name, dimension, count: count ?? 0 };
      }),
      topics: [...byTopic.values()].filter(item => item.total > 0),
    };
    const related = refining ? counts(matched).filter(item => item.count < total) : [];
    const sorted = new Map([...matched].sort(([a], [b]) => compare(a, b)));
    // 分组、排序和分页结束后，只加载这一页代表图的独立墙备注。
    const page = items.slice(0, pageSize);
    const find = boardCaptionQuery(store);
    for (const item of page) {
      if (item.noteId === null) continue;
      const own = find.get(user, item.assetId);
      if (own) {
        item.labelText = String(own.caption);
        item.captionVersion = Number(own.version);
      }
    }
    return { status: 200, body: { ownerId: user, scope: 'wall', date, from, to, items: page, nextCursor,
      count, bytes, sourceCount, sourceBytes, total, tags, related, suggested: suggestTags(sorted, total, refining), facets } };
  });
}

export function changeWallPhoto(store: NoteStore, row: NoteAssetRow, today: string, action: 'tag' | 'purge',
    body: { tag?: unknown; action?: unknown; baseRow: number; date?: unknown }) {
  if (body.date !== undefined && body.date !== row.work_date) return conflict('图片日期已变化，请刷新照片墙');
  const inRange = (source: Source) => action === 'purge' || body.date === undefined || source.work_date === body.date;
  return withWallGroups(store, row.user_id, today, row.byte_size, inRange, groups => {
    const group = groups.find(g => g.members.some(r => r.asset_id === row.asset_id));
    const current = group?.members.find(r => r.asset_id === row.asset_id);
    if (!group || !current || current.row_version !== row.row_version) return conflict('图片已变化，请刷新照片墙');
    if (action === 'purge') {
      if (group.protected) return conflict('涂鸦板图片或有多个来源的图片不能从照片墙永久删除');
      return purgePhoto(store, current, body.baseRow);
    }
    return tagPhoto(store, current, body.tag, body.action, group.members);
  });
}

// 读图和改签可以看见板图。删除及保留副本还要单独核对为独立相纸。
function currentPhoto(store: NoteStore, userId: string, today: string, ref: PhotoRef) {
  if (!ref || typeof ref.id !== 'string' || !/^[\w-]{8,80}$/.test(ref.id)) return null;
  const row = store.getAsset(userId, ref.id);
  if (!row || row.purged || row.deleted || row.work_date > today ||
      (ref.noteId !== undefined && ref.noteId !== row.note_id) ||
      row.work_date !== ref.date || row.row_version !== ref.rowVersion) return null;
  if (row.note_id !== null && !store.db.prepare(`SELECT 1 FROM note_assets a WHERE ${visibleSources()} AND a.asset_id = ?`)
      .get(userId, today, ref.id)) return null;
  return row;
}

type PhotoRef = { id: string; date: string; rowVersion: number; noteId?: string | null };

function boardCaptionQuery(store: NoteStore) {
  return store.db.prepare('SELECT caption, version FROM note_wall_captions WHERE user_id = ? AND asset_id = ?');
}

// 单条写入不经过同图分组和整张相纸的摆放接口。板图只在墙上覆盖原有文字。
export function saveWallCaption(store: NoteStore, user: string, today: string, body: Record<string, unknown>): ApiResult {
  const { assetId, workDate, noteId, baseRow, captionVersion, labelText } = body;
  if (Object.keys(body).length !== 8 || body.expectedOwnerId !== user || body.scope !== 'wall' ||
      typeof assetId !== 'string' || !/^[\w-]{8,80}$/.test(assetId) || !isValidDateKey(workDate) ||
      !(noteId === null || (typeof noteId === 'string' && /^[\w-]{8,80}$/.test(noteId))) ||
      typeof baseRow !== 'number' || !Number.isSafeInteger(baseRow) || baseRow < 1 ||
      typeof captionVersion !== 'number' || !Number.isSafeInteger(captionVersion) || captionVersion < 0 ||
      typeof labelText !== 'string' || labelText.length > NOTE_BODY_MAX || /[<>\0\p{Cs}]/u.test(labelText))
    return invalid('请核对相纸和备注');
  return store.tx(() => {
    const row = currentPhoto(store, user, today, { id: assetId, date: workDate, noteId, rowVersion: baseRow });
    if (!row) return conflict('图片来源已变化，请刷新照片墙');
    const own = noteId === null ? undefined : boardCaptionQuery(store).get(user, assetId);
    if (captionVersion !== (noteId === null ? baseRow : own?.version ?? 0))
      return conflict('备注已变化，请刷新照片墙');
    const changed = labelText !== (own?.caption ?? row.label_text);
    if (changed && noteId === null) {
      // 归档副本只属于照片墙，修改备注不读取或更新当日整理。
      if (!row.wall_only) NoteReview.keepAfterCaption(store, user, workDate, assetId, labelText);
      const updated = store.db.prepare(`UPDATE note_assets SET label_text = ?, row_version = row_version + 1, updated_at = ?
        WHERE user_id = ? AND asset_id = ? AND note_id IS NULL AND row_version = ?`)
        .run(labelText, new Date().toISOString(), user, assetId, baseRow);
      if (updated.changes !== 1) throw Error('相纸已变化');
    } else if (changed) {
      store.db.prepare(`INSERT INTO note_wall_captions (user_id, asset_id, caption, version) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, asset_id) DO UPDATE SET caption = excluded.caption, version = excluded.version`)
        .run(user, assetId, labelText, captionVersion + 1);
    }
    return { status: 200, body: { ok: true, ownerId: user, assetId, workDate, noteId, labelText,
      rowVersion: baseRow + Number(changed && noteId === null), captionVersion: captionVersion + Number(changed) } };
  });
}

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
  const ref = { id: query.get('id') || '', date: query.get('date') || '', rowVersion: Number(query.get('rowVersion')),
    ...(query.has('noteId') ? { noteId: query.get('noteId') } : {}) };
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
  if (!saved || saved.note_id !== null || saved.asset_id === row.asset_id || saved.byte_size !== row.byte_size ||
      JSON.stringify(tagsOf(store, saved)) !== JSON.stringify(keep.tags)) return changed();
  try {
    const left = regularPhoto(store, saved), right = regularPhoto(store, row);
    if (!left || !right || !readFileSync(left).equals(readFileSync(right))) return changed();
  } catch { return changed(); }
  return purgePhoto(store, row, baseRow, inspection);
}

export function tagPhoto(store: NoteStore, row: NoteAssetRow, value: unknown, action: unknown, members: NoteAssetRow[] = [row]): ApiResult {
  const tag = tagName(value);
  if (!tag) return invalid('标签需要 1 到 24 个字');
  if (action !== 'add' && action !== 'remove') return invalid('标签操作无效');
  const { user_id: userId, asset_id: assetId } = row;
  const { db } = store;
  return store.tx(() => {
    const change = db.prepare(action === 'add'
      ? 'INSERT OR IGNORE INTO note_photo_tags (user_id, asset_id, tag) VALUES (?, ?, ?)'
      : 'DELETE FROM note_photo_tags WHERE user_id = ? AND asset_id = ? AND tag = ?');
    for (const member of members) change.run(userId, member.asset_id, tag);
    const tags = members.length === 1 ? tagsOf(store, row) : [...new Set(members.flatMap(member => tagsOf(store, member)))].sort();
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
  const path = store.assetPath(row);
  if (path) digests.get(store)?.delete(path);
  store.tx(() => {
    const result = db.prepare(`UPDATE note_assets SET purged = 1, label_text = '', label_date = '', name = '',
      byte_size = 0, updated_at = ? WHERE user_id = ? AND asset_id = ? AND purged = 2 AND row_version = ?`)
      .run(new Date().toISOString(), userId, assetId, row.row_version);
    if (result.changes !== 1) throw new Error('相纸的删除标记已经变更');
    db.prepare('DELETE FROM note_photo_tags WHERE user_id = ? AND asset_id = ?').run(userId, assetId);
    db.prepare('DELETE FROM note_wall_captions WHERE user_id = ? AND asset_id = ?').run(userId, assetId);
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
