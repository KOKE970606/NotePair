// 画板贴纸与草图形状用同一份字段，只有画板多一个版本。内置图案由桌面自带。
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const BUILTIN = new Set(['bear-pencil', 'stamp-bear', 'bird-1', 'cloud', 'sun-1', 'bear-sitting', 'tulip', 'daisy', 'smile-2', 'bird-2',
  'arrow-left', 'arrow-up', 'arrow-right', 'arrow-down', 'arrow-up-left', 'arrow-up-right', 'arrow-down-left', 'arrow-down-right']);
const CUSTOM = /^u-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const FIELDS = new Set(['kind', 'id', 'art', 'x', 'y', 'w', 'h', 'weight', 'rim', 'seed']);
export const STICKER_MAX = 8 * 1024 * 1024;

export type Sticker = {
  kind: 'sticker'; id: string; art: string; x: number; y: number; w: number; h: number;
  weight: 0 | 3 | 6; rim: string; seed: number;
};
export type BoardSticker = Sticker & { version: number };
export type StickerChange = {
  opId: string; workDate: string; id: string; baseVersion: number; sticker: Sticker | null;
  move?: { noteId: string; baseRev: number; toBoard: boolean; body: string };
};

export function validSticker(value: unknown): value is Sticker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Sticker;
  return Object.keys(s).every(key => FIELDS.has(key)) && s.kind === 'sticker'
    && typeof s.id === 'string' && ID.test(s.id) && typeof s.art === 'string' && (BUILTIN.has(s.art) || CUSTOM.test(s.art))
    && [s.x, s.y, s.w, s.h].every(Number.isFinite) && s.w > 0 && s.h > 0
    && [0, 3, 6].includes(s.weight) && typeof s.rim === 'string' && /^#[0-9a-f]{6}$/i.test(s.rim)
    && Number.isSafeInteger(s.seed) && s.seed >= 0;
}

export function validStickerChange(input: StickerChange): boolean {
  const { id, baseVersion, sticker, move } = input;
  if (typeof id !== 'string' || !ID.test(id) || !Number.isSafeInteger(baseVersion) || baseVersion < 0) return false;
  if (sticker === null ? !baseVersion : !validSticker(sticker) || sticker.id !== id) return false;
  if (!move) return true;
  return Number.isSafeInteger(move.baseRev) && move.baseRev > 0 && typeof move.toBoard === 'boolean'
    && !!sticker && (move.toBoard ? baseVersion === 0 : baseVersion > 0);
}

type Row = { body: string; version: number };
const boardSticker = (row: Row): BoardSticker => ({ ...JSON.parse(row.body), version: row.version });

export class StickerStore {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  owns(userId: string, art: string): boolean {
    return BUILTIN.has(art) || (CUSTOM.test(art) && !!this.db.prepare(
      'SELECT 1 FROM sticker_library WHERE user_id = ? AND art = ?',
    ).get(userId, art));
  }

  day(userId: string, date: string) {
    const rows = this.db.prepare(`SELECT body, version FROM board_stickers
      WHERE user_id = ? AND work_date = ? AND body IS NOT NULL ORDER BY rowid`).all(userId, date) as Row[];
    const stickerLibrary = this.db.prepare(`SELECT art, name FROM sticker_library
      WHERE user_id = ? ORDER BY created_at, rowid`).all(userId);
    return { stickers: rows.map(boardSticker), stickerLibrary };
  }

  upload(userId: string, name: string, file: { mime: string; data: Buffer }, ts: string) {
    const art = 'u-' + randomUUID();
    this.db.prepare('INSERT INTO sticker_library (user_id, art, name, mime, image, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, art, name, file.mime, file.data, ts);
    return { art, name, mime: file.mime };
  }

  read(userId: string, art: string) {
    if (!CUSTOM.test(art)) return null;
    const row = this.db.prepare('SELECT mime, image FROM sticker_library WHERE user_id = ? AND art = ?')
      .get(userId, art) as { mime: string; image: Uint8Array } | undefined;
    return row ? { mime: row.mime, data: Buffer.from(row.image) } : null;
  }

  get(userId: string, date: string, id: string) {
    const row = this.db.prepare(`SELECT body, version FROM board_stickers
      WHERE user_id = ? AND work_date = ? AND sticker_id = ? AND body IS NOT NULL`).get(userId, date, id) as Row | undefined;
    return row ? boardSticker(row) : null;
  }

  // 调用方在同一事务内检查行版并更新对应的草图和回执。
  write(userId: string, input: StickerChange, ts: string) {
    const { workDate, id } = input;
    const sticker = input.move?.toBoard === false ? null : input.sticker;
    const row = this.db.prepare(`INSERT INTO board_stickers (user_id, work_date, sticker_id, body, updated_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, work_date, sticker_id)
      DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, version = version + 1
      RETURNING version`).get(userId, workDate, id, sticker ? JSON.stringify(sticker) : null, ts) as { version: number };
    return sticker ? { ...sticker, version: row.version } : null;
  }
}
