import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Phase = 'not_started' | 'working' | 'clocking_out' | 'clockout_pending' | 'done';

export type DayRow = {
  date: string;
  phase: Phase;
  draft: string;
  marks: string | null;
  summary: string | null;
  carry: string | null;
  card_version: number;
  opened: number;
};

export type ImageRow = {
  id: string;
  date: string;
  asset: string;
  x: number | null;
  y: number | null;
  size: number;
  rot: number;
  frame: string | null;
  label_date: string | null;
  label_text: string | null;
  width: number | null;
  height: number | null;
  tape_layout: string | null;
  tape_count: number;
  ord: number;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS days (
  date TEXT PRIMARY KEY,
  phase TEXT NOT NULL DEFAULT 'not_started',
  draft TEXT NOT NULL DEFAULT '',
  marks TEXT,
  summary TEXT,
  carry TEXT,
  card_version INTEGER NOT NULL DEFAULT 0,
  opened INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  asset TEXT NOT NULL,
  x REAL,
  y REAL,
  size INTEGER NOT NULL DEFAULT 100,
  rot INTEGER NOT NULL DEFAULT 0,
  frame TEXT,
  label_date TEXT,
  label_text TEXT,
  width REAL,
  height REAL,
  tape_layout TEXT,
  tape_count INTEGER NOT NULL DEFAULT 1,
  ord INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_images_date ON images(date);
`;

/** 日记库：一天一条，正文、卡片、勾选/马克笔、图片摆放都只在这里。 */
export class DouBearStore {
  readonly db: DatabaseSync;
  readonly file: string;
  readonly assetsDir: string;

  constructor(root: string) {
    const dir = join(root, 'data');
    this.assetsDir = join(dir, 'assets');
    mkdirSync(this.assetsDir, { recursive: true });
    this.file = join(dir, 'doubear.sqlite');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    const columns = new Set((this.db.prepare('PRAGMA table_info(images)').all() as Array<{ name: string }>).map((c) => c.name));
    for (const [name, definition] of Object.entries({
      label_date: 'TEXT', label_text: 'TEXT', width: 'REAL', height: 'REAL',
      tape_layout: 'TEXT', tape_count: 'INTEGER NOT NULL DEFAULT 1',
    })) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE images ADD COLUMN ${name} ${definition}`);
    }
  }

  private now(): string {
    return new Date().toISOString();
  }

  ensureDay(date: string): DayRow {
    const row = this.getDay(date);
    if (row) return row;
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO days (date, phase, draft, created_at, updated_at)
         VALUES (?, 'not_started', '', ?, ?)`,
      )
      .run(date, ts, ts);
    return this.getDay(date)!;
  }

  getDay(date: string): DayRow | null {
    const r = this.db.prepare('SELECT * FROM days WHERE date = ?').get(date) as DayRow | undefined;
    return r ?? null;
  }

  setPhase(date: string, phase: Phase): void {
    this.ensureDay(date);
    this.db.prepare('UPDATE days SET phase = ?, updated_at = ? WHERE date = ?').run(phase, this.now(), date);
  }

  setDraft(date: string, draft: string): void {
    this.ensureDay(date);
    this.db.prepare('UPDATE days SET draft = ?, updated_at = ? WHERE date = ?').run(draft, this.now(), date);
  }

  setMarks(date: string, marks: string | null): void {
    this.ensureDay(date);
    this.db.prepare('UPDATE days SET marks = ?, updated_at = ? WHERE date = ?').run(marks, this.now(), date);
  }

  markOpened(date: string): void {
    this.ensureDay(date);
    this.db.prepare('UPDATE days SET opened = 1, updated_at = ? WHERE date = ?').run(this.now(), date);
  }

  /** 一天只有一张卡：第一次写版本 1，之后原地更新并 +1。 */
  setCard(date: string, card: { summary: string; carry: string }): { created: boolean; version: number } {
    this.ensureDay(date);
    const row = this.getDay(date)!;
    const version = row.card_version + 1;
    this.db
      .prepare('UPDATE days SET summary = ?, carry = ?, card_version = ?, updated_at = ? WHERE date = ?')
      .run(card.summary, card.carry, version, this.now(), date);
    return { created: row.card_version === 0, version };
  }

  listCards(limit = 60): Array<{ date: string; version: number; summary: string; carry: string }> {
    return this.db
      .prepare(
        `SELECT date, card_version AS version, summary, carry FROM days
         WHERE card_version > 0 ORDER BY date DESC LIMIT ?`,
      )
      .all(limit) as Array<{ date: string; version: number; summary: string; carry: string }>;
  }

  /** 还没收尾的日子：午夜补算和崩溃恢复只看这里。 */
  openDays(): DayRow[] {
    return this.db
      .prepare(
        `SELECT * FROM days
         WHERE phase IN ('working','clocking_out','clockout_pending')
         ORDER BY date DESC LIMIT 10`,
      )
      .all() as DayRow[];
  }

  addImage(
    date: string,
    img: {
      asset: string;
      x: number | null;
      y: number | null;
      size?: number;
      rot?: number;
      frame?: string | null;
      labelDate?: string;
      labelText?: string;
      width?: number | null;
      height?: number | null;
    },
  ): ImageRow {
    this.ensureDay(date);
    const id = `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const ord = Number(
      (this.db.prepare('SELECT COALESCE(MAX(ord), 0) AS m FROM images WHERE date = ?').get(date) as { m: number }).m,
    ) + 1;
    this.db
      .prepare(
        `INSERT INTO images (id, date, asset, x, y, size, rot, frame, label_date, label_text, width, height, ord, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        date,
        img.asset,
        img.x,
        img.y,
        img.size ?? 100,
        img.rot ?? 0,
        img.frame ?? null,
        img.labelDate ?? null,
        img.labelText ?? null,
        img.width ?? null,
        img.height ?? null,
        ord,
        this.now(),
      );
    return this.getImage(id)!;
  }

  getImage(id: string): ImageRow | null {
    return (this.db.prepare('SELECT * FROM images WHERE id = ?').get(id) as ImageRow | undefined) ?? null;
  }

  listImages(date: string): ImageRow[] {
    return this.db
      .prepare('SELECT * FROM images WHERE date = ? ORDER BY ord ASC')
      .all(date) as ImageRow[];
  }

  updateImage(
    id: string,
    patch: {
      x?: number;
      y?: number;
      size?: number;
      rot?: number;
      frame?: string | null;
      ord?: number;
      label_date?: string;
      label_text?: string;
      width?: number | null;
      height?: number | null;
      tape_layout?: string;
      tape_count?: number;
    },
  ): void {
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const k of ['x', 'y', 'size', 'rot', 'frame', 'ord', 'label_date', 'label_text', 'width', 'height', 'tape_layout', 'tape_count'] as const) {
      if (patch[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(patch[k]);
      }
    }
    if (!sets.length) return;
    vals.push(id);
    this.db.prepare(`UPDATE images SET ${sets.join(', ')} WHERE id = ?`).run(...(vals as any[]));
  }

  deleteImage(id: string): void {
    this.db.prepare('DELETE FROM images WHERE id = ?').run(id);
  }

  close(): void {
    this.db.close();
  }
}
