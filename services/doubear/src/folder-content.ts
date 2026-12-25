// 同步层只认识本机单个账号的逻辑原件。账号、目录、桌面位置、修订号和回执都留在本机。
import { randomUUID } from 'node:crypto';
import { blankFirstNote } from './first-page.ts';
import { folderImages, verifyFolderImage } from './folder-images.ts';
import { NoteReview } from './note-review.ts';
import { CLIP_COLOR, isDrinkColor, isValidDateKey, NOTE_BODY_MAX, NOTE_COLORS, parseNoteBody, SKETCH_COLOR, STAR_KEY, TAPE_COLORS, validNoteImage,
  type NoteAssetRow, type NoteStore } from './notes.ts';
import { validPhotoTags } from './photo-wall.ts';
import { validSticker } from './stickers.ts';
import { position } from './work-paper.ts';

export type FolderRef = { kind: 'note' | 'photo'; id: string };
type FolderPhoto = {
  hash: string; mime: string; tags: string[]; labelDate: string; labelText: string; caption: string | null;
  width: number; height: number; frame: string; tapeLayout: string; tapeCount: number;
};
type Paper = { kind: 'note'; date: string; body: string; format: 1 | 2; color: string; images: FolderPhoto[] };
export type FolderContent = Paper | { kind: 'photo'; date: string; image: FolderPhoto; wall: boolean };
export type LocalReason = 'drink' | 'decoration' | 'automatic' | 'ownership' | 'image' | 'format';
type Snapshot = { state: 'missing' } | { state: 'deleted' } | { state: 'unsupported'; detail: LocalReason }
  | { state: 'live'; content: FolderContent; readonly blobs: Map<string, Buffer> };

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('手账原件无法安全同步');
}
function fields(obj: object, keys: string[]) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => keys.includes(k)));
}

const id = (v: unknown) => typeof v === 'string' && /^[\p{L}\p{N}_-]{1,80}$/u.test(v) && !['__proto__', 'constructor', 'prototype'].includes(v);
const coord = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 40000;
const color = (v: unknown) => v === undefined || v === '' || (typeof v === 'string' && /^#[\da-f]{6}$/i.test(v));
const size = (v: unknown) => v === undefined || (typeof v === 'number' && v > 0 && v <= 72);
const string = (v: unknown) => v === undefined || typeof v === 'string';
const seed = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
const token = (index: number) => 'image-' + String(index).padStart(2, '0');
const maxBytes = 48 * 1024 * 1024;

// 与涂鸦编辑器的收藏格式对齐，但保留连到图片的线。样式只认颜色与数字，不接收 URL、CSS 或外部贴纸。
function sketch(body: string, replace: (asset: string, index: number) => string) {
  const board = JSON.parse(body);
  fields(board, ['kind', 'v', 'title', 'canvasHeight', 'starNote', 'skipReview', 'shapes', 'edges', 'strokes']);
  check(board.kind === 'sketch' && board.v === 1 && string(board.title) &&
    (board.canvasHeight === undefined || (Number.isSafeInteger(board.canvasHeight) && board.canvasHeight > 0 && board.canvasHeight <= 20000)) &&
    (board.starNote === undefined || typeof board.starNote === 'string' && STAR_KEY.test(board.starNote)) &&
    (board.skipReview === undefined || board.skipReview === true));
  const images = new Map<string, string>();
  const ids = (items: any[]) => {
    check(Array.isArray(items) && items.every(i => id(i?.id)));
    const set = new Set(items.map(i => i.id));
    check(set.size === items.length);
    return set;
  };
  const anchors = ids(board.shapes);
  ids(board.edges);
  ids(board.strokes);
  for (const s of board.shapes) {
    check([s.x, s.y, s.w, s.h].every(coord) && s.w > 0 && s.h > 0 && seed(s.seed));
    if (s.kind === 'image') {
      fields(s, ['id', 'kind', 'x', 'y', 'w', 'h', 'seed', 'assetId']);
      check(typeof s.assetId === 'string' && /^[\w-]{8,80}$/.test(s.assetId));
      if (!images.has(s.assetId)) {
        check(images.size < 32);
        images.set(s.assetId, replace(s.assetId, images.size));
      }
      s.assetId = images.get(s.assetId);
    } else if (s.kind === 'sticker') {
      check(validSticker(s) && !s.art.startsWith('u-'));
    } else {
      fields(s, ['id', 'kind', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'textColor', 'fontSize', 'text',
        'seed', 'accent', 'tplGroup', 'tplRole', 'sampleText', 'highlight', 'highlightColor']);
      check(['text', 'rect', 'ellipse', 'dashed'].includes(s.kind) && [s.fill, s.stroke, s.textColor, s.highlightColor].every(color)
        && size(s.fontSize) && string(s.text) && string(s.sampleText) && (s.highlight === undefined || typeof s.highlight === 'boolean')
        && (s.accent === undefined || ['heading', 'summary', 'section', 'topic', 'decision'].includes(s.accent)));
      if (s.tplGroup !== undefined || s.tplRole !== undefined)
        check(typeof s.tplGroup === 'string' && /^[a-z]+-\d$/.test(s.tplGroup) && s.fontSize &&
          ['heading', 'hint', 'label', 'entry', 'add', 'step'].includes(s.tplRole));
    }
  }
  for (const e of board.edges) {
    fields(e, ['id', 'fromId', 'toId', 'fromPos', 'toPos', 'bendX', 'bendY', 'label', 'color', 'labelColor', 'labelSize', 'seed', 'sampleLabel']);
    check([e.bendX, e.bendY].every(n => n === undefined || coord(n)) && [e.label, e.sampleLabel].every(string)
      && color(e.color) && color(e.labelColor) && size(e.labelSize) && seed(e.seed));
    for (const end of ['from', 'to']) {
      const ref = e[end + 'Id'], p = e[end + 'Pos'];
      check(ref == null || ref === '' ? p : anchors.has(ref));
      if (p != null) { fields(p, ['x', 'y']); check(coord(p.x) && coord(p.y)); }
    }
  }
  for (const stroke of board.strokes) {
    fields(stroke, ['id', 'preset', 'color', 'points']);
    check(['pen-fine', 'pen-marker', 'pen-crayon'].includes(stroke.preset) && color(stroke.color) &&
      Array.isArray(stroke.points) && stroke.points.length && stroke.points.every((p: unknown) =>
        Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(coord)));
  }
  const value = images.size ? JSON.stringify(board) : body;
  check(value.length <= NOTE_BODY_MAX);
  return { body: value, count: images.size };
}

function validate(value: unknown): string[] {
  const entry = value as FolderContent;
  check(entry && isValidDateKey(entry.date));
  if (entry.kind === 'photo') {
    fields(entry, ['kind', 'date', 'image', 'wall']);
    check(typeof entry.wall === 'boolean' && entry.image?.caption === null);
  } else {
    fields(entry, ['kind', 'date', 'body', 'format', 'color', 'images']);
    check(entry.kind === 'note' && (entry.format === 1 || entry.format === 2) && Array.isArray(entry.images));
    check(parseNoteBody(entry.body, entry.format)?.images.length === 0);
    if (entry.color === SKETCH_COLOR) {
      check(entry.format === 1 && sketch(entry.body, (name, index) => {
        check(name === token(index));
        return name;
      }).count === entry.images.length);
    } else {
      check((NOTE_COLORS as readonly string[]).includes(entry.color) && !entry.images.length);
      if (entry.format === 2) check(!JSON.parse(entry.body).marks.autoCarry);
    }
    // 结构化正文只交换可见字段。重复 JSON 键不能在已通过审查的最后一个值之前藏入私密正文。
    if (entry.format === 2 || entry.color === SKETCH_COLOR) check(JSON.stringify(JSON.parse(entry.body)) === entry.body);
  }
  const photos = entry.kind === 'photo' ? [entry.image] : entry.images;
  for (const p of photos) {
    fields(p, ['hash', 'mime', 'tags', 'labelDate', 'labelText', 'caption', 'width', 'height', 'frame', 'tapeLayout', 'tapeCount']);
    check(typeof p.hash === 'string' && /^[a-f0-9]{64}$/.test(p.hash) && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(p.mime));
    check(validPhotoTags(p.tags) && p.tags.every((t, i) => !i || t > p.tags[i - 1]));
    check(typeof p.labelDate === 'string' && typeof p.labelText === 'string' && typeof p.tapeLayout === 'string' && p.tapeLayout &&
      Number.isInteger(p.tapeCount) && validNoteImage({ ...p, assetId: token(0), x: 0, y: 0, size: 100, rot: 0 }));
    check([p.caption ?? '', p.labelText].every(t => typeof t === 'string' && t.length <= NOTE_BODY_MAX && !/[<>\0\p{Cs}]/u.test(t))
      && p.caption !== undefined);
  }
  return [...new Set(photos.map(p => p.hash))];
}

export function createFolderContent(notes: NoteStore, user: string) {
  const db = notes.db, files = folderImages(notes, user);
  function list(): FolderRef[] {
    return db.prepare(`SELECT 'note' AS kind, note_id AS id FROM notes WHERE user_id=?
      UNION ALL SELECT 'photo',asset_id FROM note_assets WHERE user_id=? AND note_id IS NULL`)
      .all(user, user) as FolderRef[];
  }

  const tags = (id: string) => db.prepare('SELECT tag FROM note_photo_tags WHERE user_id=? AND asset_id=?')
    .all(user, id).map(r => String(r.tag)).sort();
  const caption = (id: string) => db.prepare('SELECT caption FROM note_wall_captions WHERE user_id=? AND asset_id=?')
    .get(user, id)?.caption as string | undefined;

  function read(ref: FolderRef): Snapshot {
    const originals = new Map<string, NoteAssetRow>();
    let bytes = 0;
    let detail: LocalReason = 'format';
    function photo(row: NoteAssetRow): FolderPhoto {
      detail = 'image';
      check(!row.deleted && !row.purged && (bytes += row.byte_size) <= maxBytes);
      const { hash } = files.inspect(row);
      detail = 'format';
      originals.set(hash, row);
      return { hash, mime: row.mime, tags: tags(row.asset_id), labelDate: row.label_date, labelText: row.label_text,
        caption: row.note_id === null ? null : caption(row.asset_id) ?? null,
        width: row.width, height: row.height, frame: row.frame, tapeLayout: row.tape_layout, tapeCount: row.tape_count };
    }
    function live(content: FolderContent): Snapshot {
      validate(content);
      return { state: 'live', content, get blobs() {
        const result = new Map<string, Buffer>();
        for (const [hash, row] of originals) {
          const current = notes.getAsset(user, row.asset_id);
          check(current && !current.deleted && !current.purged && current.note_id === row.note_id);
          const file = files.inspect(current, true);
          check(file.data && hash === file.hash);
          result.set(hash, file.data);
        }
        return result;
      } };
    }
    try {
      if (ref.kind === 'photo') {
        const row = notes.getAsset(user, ref.id);
        if (!row) return { state: 'missing' };
        if (row.purged === 2 || row.note_id !== null) return { state: 'unsupported', detail: 'ownership' };
        if (row.deleted || row.purged) return { state: 'deleted' };
        return live({ kind: 'photo', date: row.work_date, image: photo(row), wall: !!row.wall_only });
      }
      const row = notes.get(user, ref.id);
      if (!row) return { state: 'missing' };
      if (row.deleted) return { state: 'deleted' };
      if (isDrinkColor(row.color)) return { state: 'unsupported', detail: 'drink' };
      if (row.color === CLIP_COLOR || (TAPE_COLORS as readonly string[]).includes(row.color))
        return { state: 'unsupported', detail: 'decoration' };
      // 自动接力来自各机各自的日期链。独立导入会在下一次打开今天时再生成一份。
      if ((row.content_rev === 1 && blankFirstNote(row)) || (row.source_id && row.note_id.startsWith('ac-')))
        return { state: 'unsupported', detail: 'automatic' };
      const content: Paper = { kind: 'note', date: row.work_date, body: row.body, format: row.format_version as 1 | 2,
        color: row.color, images: [] };
      const parsed = row.format_version === 2 || row.color === SKETCH_COLOR ? JSON.parse(row.body) : undefined;
      if (row.format_version === 2 && parsed?.marks?.autoCarry) return { state: 'unsupported', detail: 'automatic' };
      if (parsed !== undefined) content.body = JSON.stringify(parsed);
      if (row.color === SKETCH_COLOR) {
        // 接收端新建的纸也是第一版，不能仅凭标题和示例贴纸忽略已经写过的第一笔。
        if (row.content_rev === 1 && !row.source_id && !ref.id.startsWith('fs-') &&
            ['First page', '第一笔'].includes(parsed.title) && parsed.shapes.length === 5 &&
            parsed.shapes.slice(0, 3).every((s: any) => s.kind === 'text' && s.sampleText && s.text === s.sampleText) &&
            parsed.shapes[3].art === 'you-flight' && parsed.shapes[4].art === 'ink' && !parsed.edges.length && !parsed.strokes.length &&
            db.prepare("SELECT 1 FROM notes WHERE user_id=? AND work_date=? AND note_id LIKE 'first-note-%'").get(user, row.work_date))
          return { state: 'unsupported', detail: 'automatic' };
        content.body = sketch(content.body, (asset, index) => {
          const source = notes.getBoardAsset(user, asset);
          check(source && source.note_id === row.note_id && source.work_date === row.work_date);
          content.images.push(photo(source));
          return token(index);
        }).body;
      }
      return live(content);
    } catch {
      return { state: 'unsupported', detail };
    }
  }

  function apply(ref: FolderRef, content: FolderContent, blobs: Map<string, Buffer>): void {
    validate(content);
    const id = ref.id;
    check(ref.kind === content.kind && /^[\w-]{8,80}$/.test(id));
    const photos = content.kind === 'photo' ? [content.image] : content.images;
    const pending: (() => void)[] = [];
    const ext = new Map<string, string>();
    let bytes = 0;
    for (const p of photos) {
      const data = blobs.get(p.hash);
      check(data && (bytes += data.length) <= maxBytes);
      const verified = verifyFolderImage(data, p.mime);
      check(verified.hash === p.hash);
      ext.set(p.hash, verified.ext);
    }

    // 原图不可替换。更新只发生在相同所属、同日、同摘要的原件上。板内墙备注与相纸文字分开记。
    function writePhoto(asset: string, p: FolderPhoto, owner: string | null, wall: boolean) {
      const row = notes.getAsset(user, asset), date = content.date, now = new Date().toISOString();
      const { width, height, frame, tapeLayout, tapeCount, labelDate, labelText } = p;
      if (asset.startsWith('ai-')) check(wall && asset === 'ai-' + p.hash);
      if (row) {
        check(!row.deleted && !row.purged && row.work_date === date && row.wall_only === Number(wall)
          && row.note_id === owner && row.mime === p.mime && files.inspect(row).hash === p.hash);
        if (labelText !== row.label_text && !owner && !wall) NoteReview.keepAfterCaption(notes, user, date, asset, labelText);
        if (labelText !== row.label_text || labelDate !== row.label_date || width !== row.width || height !== row.height
            || frame !== row.frame || tapeLayout !== row.tape_layout || tapeCount !== row.tape_count) {
          const saved = db.prepare('UPDATE note_assets SET label_text=?,label_date=?,width=?,height=?,frame=?,tape_layout=?,' +
            'tape_count=?,updated_at=?,row_version=row_version+1 WHERE user_id=? AND asset_id=? AND row_version=?')
            .run(labelText, labelDate, width, height, frame, tapeLayout, tapeCount, now, user, asset, row.row_version);
          check(saved.changes === 1);
        }
      } else {
        const { x, y } = owner || wall ? { x: 60, y: 60 } : position(db, user, date, width, height);
        const suffix = ext.get(p.hash)!, data = blobs.get(p.hash)!;
        db.prepare('INSERT INTO note_assets (user_id,asset_id,note_id,work_date,name,mime,ext,byte_size,x,y,width,height,' +
          'frame,tape_layout,tape_count,label_date,label_text,wall_only,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(user, asset, owner, date, 'Photo-' + p.hash.slice(0, 10) + '.' + suffix, p.mime, suffix, data.length,
            x, y, width, height, frame, tapeLayout, tapeCount, labelDate, labelText, Number(wall), now, now);
        pending.push(() => files.install(asset, p.mime, suffix, data));
      }
      const prior = tags(asset);
      for (const tag of p.tags) if (!prior.includes(tag))
        db.prepare('INSERT INTO note_photo_tags VALUES (?,?,?)').run(user, asset, tag);
      for (const tag of prior) if (!p.tags.includes(tag))
        db.prepare('DELETE FROM note_photo_tags WHERE user_id=? AND asset_id=? AND tag=?').run(user, asset, tag);
      if (owner && p.caption !== (caption(asset) ?? null)) {
        check(p.caption !== null);
        db.prepare('INSERT INTO note_wall_captions VALUES (?,?,?,1) ON CONFLICT(user_id,asset_id) DO UPDATE SET ' +
          'caption=excluded.caption,version=version+1').run(user, asset, p.caption);
      }
    }

    notes.tx(() => {
      if (content.kind === 'photo') writePhoto(id, content.image, null, content.wall);
      else writePaper(content);
      // 全部引用、正文、修订和标签核对通过再独占写入，不覆盖旧图，也不执行任何文件删除。
      for (const install of pending) install();
    });

    function writePaper(content: Paper) {
      const old = notes.get(user, id), board = content.color === SKETCH_COLOR;
      if (old) check(!old.deleted && old.work_date === content.date && (old.color === SKETCH_COLOR) === board
        && read(ref).state === 'live');
      const change = { noteId: id, body: content.body, formatVersion: content.format };
      if (board && content.images.length) {
        const available = new Map<string, string[]>();
        if (old) sketch(old.body, asset => {
          const source = notes.getBoardAsset(user, asset)!;
          const { hash } = files.inspect(source);
          if (!available.has(hash)) available.set(hash, []);
          available.get(hash)!.push(asset);
          return asset;
        });
        change.body = sketch(content.body, (_, index) => {
          const image = content.images[index];
          const asset = available.get(image.hash)?.shift() ?? 'fa-' + randomUUID();
          writePhoto(asset, image, id, false);
          return asset;
        }).body;
      }
      if (!old) {
        const placement = { ...position(db, user, content.date, board ? 640 : 420, board ? 420 : 300), color: content.color };
        const result = notes.create(user, { ...change, opId: id.startsWith('wj-') ? id : randomUUID(),
          workDate: content.date, placement });
        check(!('error' in result) && result.created);
      } else {
        if (old.body !== change.body || old.format_version !== content.format)
          check(!('error' in notes.saveBody(user, { ...change, opId: randomUUID(), baseRev: old.content_rev })));
        if (old.color !== content.color) {
          const current = notes.get(user, id)!;
          check(!('error' in notes.savePlacement(user, { noteId: id, opId: randomUUID(), baseRow: current.row_version,
            placement: { x: old.x, y: old.y, width: old.width, height: old.height, z: old.z, color: content.color } })));
        }
      }
    }
  }
  return { list, read, validate, apply };
}
