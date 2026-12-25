import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type UserRow = {
  id: string;
  name: string;
  salt: string;
  hash: string;
  created_at: string;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS review_languages (
  user_id TEXT PRIMARY KEY,
  language TEXT NOT NULL CHECK(language IN ('zh-CN','en'))
);
CREATE TABLE IF NOT EXISTS user_sessions (
  user_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  format_version INTEGER NOT NULL DEFAULT 1,
  content_rev INTEGER NOT NULL DEFAULT 1,
  sketch_before_review INTEGER,
  row_version INTEGER NOT NULL DEFAULT 1,
  x REAL NOT NULL DEFAULT 60,
  y REAL NOT NULL DEFAULT 60,
  width INTEGER NOT NULL DEFAULT 300,
  height INTEGER NOT NULL DEFAULT 270,
  color TEXT NOT NULL DEFAULT '#fff0ad',
  z INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, note_id)
);
CREATE TABLE IF NOT EXISTS note_revisions (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  body TEXT NOT NULL,
  format_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, note_id, rev)
);
CREATE TABLE IF NOT EXISTS note_ops (
  user_id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  note_id TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, op_id)
);

-- 每天可选的两枚小图章：天气与心情。都可以留空。
CREATE TABLE IF NOT EXISTS note_day_meta (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  weather TEXT NOT NULL DEFAULT '',
  mood TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, work_date)
);

CREATE TABLE IF NOT EXISTS note_daily_reviews (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_json TEXT NOT NULL,
  result_json TEXT,
  claim TEXT,
  retry_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  filled_body TEXT,
  PRIMARY KEY (user_id, work_date)
);

CREATE TABLE IF NOT EXISTS note_review_previews (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  source_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (user_id, work_date)
);
CREATE TABLE IF NOT EXISTS note_reuses (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_date TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  PRIMARY KEY (user_id, note_id)
);
CREATE TABLE IF NOT EXISTS note_assets (
  user_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  note_id TEXT,
  work_date TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  row_version INTEGER NOT NULL DEFAULT 1,
  x REAL NOT NULL DEFAULT 60,
  y REAL NOT NULL DEFAULT 60,
  width INTEGER NOT NULL DEFAULT 300,
  height INTEGER NOT NULL DEFAULT 240,
  size INTEGER NOT NULL DEFAULT 100,
  rot INTEGER NOT NULL DEFAULT 0,
  frame TEXT NOT NULL DEFAULT '',
  tape_layout TEXT NOT NULL DEFAULT 'top',
  tape_count INTEGER NOT NULL DEFAULT 1,
  label_date TEXT NOT NULL DEFAULT '',
  label_text TEXT NOT NULL DEFAULT '',
  wall_only INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  purged INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, asset_id)
);
-- 照片墙直接使用相纸记录，每张图片可以贴多枚签。
CREATE TABLE IF NOT EXISTS note_photo_tags (
  user_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (user_id, asset_id, tag)
);
-- 板内图片的墙备注不属于图元或相纸。空串也是有效的覆盖。
CREATE TABLE IF NOT EXISTS note_wall_captions (
  user_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  caption TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY (user_id, asset_id)
);
-- 自定义贴纸只在账号的库里各存一份。画板与草图引用同一图案，不建相纸。
CREATE TABLE IF NOT EXISTS sticker_library (
  user_id TEXT NOT NULL,
  art TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  image BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, art)
);
-- 纸内贴纸随草图正文保存。移出画板时清空 body，留下版本防止旧窗口误改重新贴回来的图。
CREATE TABLE IF NOT EXISTS board_stickers (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  sticker_id TEXT NOT NULL,
  body TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, work_date, sticker_id)
);
-- 键盘和鼠标：只记每小时按了几下，永远不记按的是哪个键。按账号、本机、日期、小时一行。
CREATE TABLE IF NOT EXISTS note_key_counts (
  user_id TEXT NOT NULL,
  device TEXT NOT NULL,
  work_date TEXT NOT NULL,
  hour INTEGER NOT NULL,
  keys INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device, work_date, hour)
);
`;

/**
 * 主机的库：用户、会话和便利贴。
 * 换库前的旧日记（days / images 表）留在库文件里不动，代码不再读写。
 */
export class DouBearStore {
  readonly db: DatabaseSync;
  readonly file: string;
  readonly noteAssetsDir: string;

  constructor(root: string) {
    const dir = join(root, 'data');
    this.noteAssetsDir = join(dir, 'note-assets');
    mkdirSync(this.noteAssetsDir, { recursive: true });
    this.file = join(dir, 'doubear.sqlite');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    this.migrate();
  }

  private migrate(): void {
    // 旧账号（包括从未写过或已清空的账号）升级时不补首日纸张。
    if (!this.db.prepare('PRAGMA table_info(users)').all().some(row => row.name === 'first_page_pending')) {
      this.db.exec('ALTER TABLE users ADD COLUMN first_page_pending INTEGER NOT NULL DEFAULT 0');
    }
    // 便利贴：按用户＋工作日列出、按日期找有内容的日子。旧库补表即可，不动旧数据。
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, work_date, deleted)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_note_revisions_user_note ON note_revisions(user_id, note_id, rev)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_note_assets_user_date ON note_assets(user_id, work_date, note_id, deleted)');
    // 老相纸保留原来的软删除语义。只有从照片墙确认永久删除才留下不可恢复的标记。
    const assetCols = this.db.prepare('PRAGMA table_info(note_assets)').all() as Array<{ name: string }>;
    if (!assetCols.some((col) => col.name === 'purged')) {
      this.db.exec('ALTER TABLE note_assets ADD COLUMN purged INTEGER NOT NULL DEFAULT 0');
    }
    // 旧相纸仍显示在原手账上。只有后台归档的副本单独留在照片墙。
    if (!assetCols.some((col) => col.name === 'wall_only')) {
      this.db.exec('ALTER TABLE note_assets ADD COLUMN wall_only INTEGER NOT NULL DEFAULT 0');
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_photo_wall ON note_assets(user_id, work_date DESC, created_at DESC, asset_id DESC)
      WHERE note_id IS NULL AND deleted = 0`);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_photo_tag ON note_photo_tags(user_id, tag, asset_id)');
    // 每日整理的自动重试次数。旧库没有这一列：补上，已有的行默认 0。
    const reviewCols = this.db.prepare('PRAGMA table_info(note_daily_reviews)').all() as Array<{ name: string }>;
    if (!reviewCols.some(col => col.name === 'wall_caption_key')) {
      this.db.exec('ALTER TABLE note_daily_reviews ADD COLUMN wall_caption_key TEXT');
    }
    if (!reviewCols.some((col) => col.name === 'attempts')) {
      this.db.exec('ALTER TABLE note_daily_reviews ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
    }
    // 首次支持涂鸦板整理。只记旧板当时的正文版，避免升级后自动回溯发送历史内容。
    const noteCols = this.db.prepare('PRAGMA table_info(notes)').all();
    if (!noteCols.some(col => col.name === 'sketch_before_review')) {
      this.db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE notes ADD COLUMN sketch_before_review INTEGER;
        UPDATE notes SET sketch_before_review = content_rev WHERE color = '#ffffff';
        COMMIT`);
    }
  }

  private now(): string {
    return new Date().toISOString();
  }

  /* ---------------- 用户 ---------------- */

  countUsers(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c);
  }

  getUserByName(name: string): UserRow | null {
    return (this.db.prepare('SELECT * FROM users WHERE name = ?').get(name) as UserRow | undefined) ?? null;
  }

  getUserById(id: string): UserRow | null {
    return (this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
  }

  createUser(name: string, salt: string, hash: string): UserRow {
    const id = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this.db
      .prepare('INSERT INTO users (id, name, salt, hash, created_at, first_page_pending) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, name, salt, hash, this.now());
    return this.getUserById(id)!;
  }

  /* ---------------- 会话 ---------------- */

  saveUserSession(userId: string, tokenHash: string, expiresAt: string): void {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO user_sessions (user_id, token_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           token_hash = excluded.token_hash,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
      )
      .run(userId, tokenHash, ts, expiresAt);
  }

  userBySession(tokenHash: string, now = this.now()): { id: string; name: string } | null {
    const r = this.db
      .prepare(
        `SELECT u.id, u.name FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, now) as { id: string; name: string } | undefined;
    return r ?? null;
  }

  deleteSessionByToken(tokenHash: string): void {
    this.db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
  }

  close(): void {
    this.db.close();
  }
}
