import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Phase = 'not_started' | 'working' | 'clocking_out' | 'clockout_pending' | 'done';

export type DayRow = {
  user_id: string;
  date: string;
  phase: Phase;
  draft: string;
  marks: string | null;
  summary: string | null;
  carry: string | null;
  structure: string | null;
  calendar_note_ai: string | null;
  calendar_note_manual: string | null;
  calendar_icon: string | null;
  card_version: number;
  opened: number;
};

export type ImageRow = {
  id: string;
  user_id: string;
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

export type UserRow = {
  id: string;
  name: string;
  salt: string;
  hash: string;
  created_at: string;
};

const CREATE_DAYS = `
CREATE TABLE IF NOT EXISTS days (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'not_started',
  draft TEXT NOT NULL DEFAULT '',
  marks TEXT,
  summary TEXT,
  carry TEXT,
  structure TEXT,
  calendar_note_ai TEXT,
  calendar_note_manual TEXT,
  calendar_icon TEXT,
  card_version INTEGER NOT NULL DEFAULT 0,
  opened INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);`;

const SCHEMA = `
${CREATE_DAYS}
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT '',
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
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS note_memory_links (
  user_id TEXT NOT NULL,
  left_id TEXT NOT NULL,
  right_id TEXT NOT NULL,
  PRIMARY KEY (user_id, left_id, right_id)
);
CREATE TABLE IF NOT EXISTS note_review_corrections (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  original_key TEXT NOT NULL,
  original TEXT NOT NULL,
  replacement TEXT NOT NULL,
  source_key TEXT NOT NULL,
  PRIMARY KEY (user_id, work_date, kind, original_key)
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
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, asset_id)
);
`;

/**
 * 日记库：按「用户 + 日期」存一天。
 * 换库之前的旧行没有用户（user_id=''），第一个注册的人把它们收下。
 */
export class DouBearStore {
  readonly db: DatabaseSync;
  readonly file: string;
  readonly assetsDir: string;
  readonly noteAssetsDir: string;

  constructor(root: string) {
    const dir = join(root, 'data');
    this.assetsDir = join(dir, 'assets');
    this.noteAssetsDir = join(dir, 'note-assets');
    mkdirSync(this.assetsDir, { recursive: true });
    mkdirSync(this.noteAssetsDir, { recursive: true });
    this.file = join(dir, 'doubear.sqlite');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    this.migrate();
  }

  private columns(table: string): Set<string> {
    return new Set(
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
    );
  }

  private migrate(): void {
    // 结构列是后加的：旧卡没有 structure，开场退回原来的 carry。
    for (const [name, definition] of Object.entries({
      structure: 'TEXT',
      calendar_note_ai: 'TEXT',
      calendar_note_manual: 'TEXT',
      calendar_icon: 'TEXT',
    })) {
      if (!this.columns('days').has(name)) this.db.exec(`ALTER TABLE days ADD COLUMN ${name} ${definition}`);
    }

    // 老库：days.date 是主键，没有 user_id。整体重建，旧行归到 user_id=''。
    if (!this.columns('days').has('user_id')) {
      this.db.exec('BEGIN');
      try {
        this.db.exec('ALTER TABLE days RENAME TO days_legacy');
        this.db.exec(CREATE_DAYS);
        this.db.exec(
          `INSERT INTO days (user_id, date, phase, draft, marks, summary, carry, structure, card_version, opened, created_at, updated_at)
           SELECT '', date, phase, draft, marks, summary, carry, NULL, card_version, opened, created_at, updated_at FROM days_legacy`,
        );
        this.db.exec('DROP TABLE days_legacy');
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }

    // 图片补 user_id；其他相纸列沿用原来的补列逻辑。
    const imageCols = this.columns('images');
    if (!imageCols.has('user_id')) this.db.exec("ALTER TABLE images ADD COLUMN user_id TEXT NOT NULL DEFAULT ''");
    for (const [name, definition] of Object.entries({
      label_date: 'TEXT',
      label_text: 'TEXT',
      width: 'REAL',
      height: 'REAL',
      tape_layout: 'TEXT',
      tape_count: 'INTEGER NOT NULL DEFAULT 1',
    })) {
      if (!this.columns('images').has(name)) this.db.exec(`ALTER TABLE images ADD COLUMN ${name} ${definition}`);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_images_user_date ON images(user_id, date)');
    // 便利贴：按用户＋工作日列出、按日期找有内容的日子。旧库补表即可，不动旧数据。
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, work_date, deleted)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_note_revisions_user_note ON note_revisions(user_id, note_id, rev)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_note_assets_user_date ON note_assets(user_id, work_date, note_id, deleted)');
  }

  private now(): string {
    return new Date().toISOString();
  }

  /* ---------------- 用户 ---------------- */

  countUsers(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c);
  }

  /** 命令行只认第一个注册的人。 */
  firstUser(): UserRow | null {
    return (
      (this.db.prepare('SELECT * FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1').get() as UserRow | undefined) ??
      null
    );
  }

  getUserByName(name: string): UserRow | null {
    return (this.db.prepare('SELECT * FROM users WHERE name = ?').get(name) as UserRow | undefined) ?? null;
  }

  getUserById(id: string): UserRow | null {
    return (this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
  }

  /** 第一个注册的人接手换库前的日记；之后注册的人从空库开始。 */
  createUser(name: string, salt: string, hash: string): UserRow {
    const hadUsers = this.countUsers() > 0;
    const id = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const ts = this.now();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO users (id, name, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, name, salt, hash, ts);
      if (!hadUsers) {
        this.db.prepare("UPDATE days SET user_id = ? WHERE user_id = ''").run(id);
        this.db.prepare("UPDATE images SET user_id = ? WHERE user_id = ''").run(id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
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

  /* ---------------- 一天 ---------------- */

  ensureDay(userId: string, date: string): DayRow {
    const row = this.getDay(userId, date);
    if (row) return row;
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO days (user_id, date, phase, draft, created_at, updated_at)
         VALUES (?, ?, 'not_started', '', ?, ?)`,
      )
      .run(userId, date, ts, ts);
    return this.getDay(userId, date)!;
  }

  getDay(userId: string, date: string): DayRow | null {
    const r = this.db.prepare('SELECT * FROM days WHERE user_id = ? AND date = ?').get(userId, date) as
      | DayRow
      | undefined;
    return r ?? null;
  }

  setPhase(userId: string, date: string, phase: Phase): void {
    this.ensureDay(userId, date);
    this.db
      .prepare('UPDATE days SET phase = ?, updated_at = ? WHERE user_id = ? AND date = ?')
      .run(phase, this.now(), userId, date);
  }

  setDraft(userId: string, date: string, draft: string): void {
    this.ensureDay(userId, date);
    this.db
      .prepare('UPDATE days SET draft = ?, updated_at = ? WHERE user_id = ? AND date = ?')
      .run(draft, this.now(), userId, date);
  }

  setMarks(userId: string, date: string, marks: string | null): void {
    this.ensureDay(userId, date);
    this.db
      .prepare('UPDATE days SET marks = ?, updated_at = ? WHERE user_id = ? AND date = ?')
      .run(marks, this.now(), userId, date);
  }

  markOpened(userId: string, date: string): void {
    this.ensureDay(userId, date);
    this.db
      .prepare('UPDATE days SET opened = 1, updated_at = ? WHERE user_id = ? AND date = ?')
      .run(this.now(), userId, date);
  }

  /** 一天只有一张卡：第一次写版本 1，之后原地更新并 +1。 */
  setCard(
    userId: string,
    date: string,
    card: { summary: string; carry: string; structure?: unknown },
  ): { created: boolean; version: number } {
    this.ensureDay(userId, date);
    const row = this.getDay(userId, date)!;
    const version = row.card_version + 1;
    this.db
      .prepare(
        'UPDATE days SET summary = ?, carry = ?, structure = ?, card_version = ?, updated_at = ? WHERE user_id = ? AND date = ?',
      )
      .run(
        card.summary,
        card.carry,
        card.structure === undefined || card.structure === null ? null : JSON.stringify(card.structure),
        version,
        this.now(),
        userId,
        date,
      );
    return { created: row.card_version === 0, version };
  }

  /**
   * 日历元数据只写人工值；AI 短记另存 calendar_note_ai。
   * 空字符串统一存 null，表示没有人工覆盖，而不是空内容覆盖。
   */
  setCalendarMeta(
    userId: string,
    date: string,
    meta: { noteManual: string | null; icon: string | null },
  ): void {
    this.ensureDay(userId, date);
    this.db
      .prepare(
        'UPDATE days SET calendar_note_manual = ?, calendar_icon = ?, updated_at = ? WHERE user_id = ? AND date = ?',
      )
      .run(meta.noteManual, meta.icon, this.now(), userId, date);
  }

  listCards(
    userId: string,
    limit = 60,
  ): Array<{ date: string; version: number; summary: string; carry: string; structure: string | null }> {
    return this.db
      .prepare(
        `SELECT date, card_version AS version, summary, carry, structure FROM days
         WHERE user_id = ? AND card_version > 0 ORDER BY date DESC LIMIT ?`,
      )
      .all(userId, limit) as Array<{
      date: string;
      version: number;
      summary: string;
      carry: string;
      structure: string | null;
    }>;
  }

  /**
   * 月历只读查询：按当前用户 + 半开日期区间 [from, to) 取日格状态。
   * 不复用 listCards 的最近 60 张上限，避免早期月份被截掉。
   * 只返回日期、版本和状态，不把原稿或总结带出月历接口。
   */
  listCalendarMonth(
    userId: string,
    from: string,
    to: string,
  ): Array<{
    date: string;
    version: number;
    phase: Phase;
    has_draft: number;
    calendar_note_ai: string | null;
    calendar_note_manual: string | null;
    calendar_icon: string | null;
  }> {
    return this.db
      .prepare(
        `SELECT date, card_version AS version, phase,
                CASE WHEN length(trim(draft)) > 0 THEN 1 ELSE 0 END AS has_draft,
                calendar_note_ai, calendar_note_manual, calendar_icon
         FROM days
         WHERE user_id = ? AND date >= ? AND date < ?
           AND (card_version > 0 OR length(trim(draft)) > 0)
         ORDER BY date ASC`,
      )
      .all(userId, from, to) as Array<{
      date: string;
      version: number;
      phase: Phase;
      has_draft: number;
      calendar_note_ai: string | null;
      calendar_note_manual: string | null;
      calendar_icon: string | null;
    }>;
  }

  /** 还没收尾的日子：午夜补算和崩溃恢复只看这里。 */
  openDays(userId: string): DayRow[] {
    return this.db
      .prepare(
        `SELECT * FROM days
         WHERE user_id = ? AND phase IN ('working','clocking_out','clockout_pending')
         ORDER BY date DESC LIMIT 10`,
      )
      .all(userId) as DayRow[];
  }

  /** 定时补算要按用户逐个走。 */
  openDayOwners(): string[] {
    return (
      this.db
        .prepare(
          "SELECT DISTINCT user_id FROM days WHERE phase IN ('working','clocking_out','clockout_pending')",
        )
        .all() as Array<{ user_id: string }>
    ).map((r) => r.user_id);
  }

  /* ---------------- 图片 ---------------- */

  addImage(
    userId: string,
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
    this.ensureDay(userId, date);
    const id = `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const ord =
      Number(
        (
          this.db
            .prepare('SELECT COALESCE(MAX(ord), 0) AS m FROM images WHERE user_id = ? AND date = ?')
            .get(userId, date) as { m: number }
        ).m,
      ) + 1;
    this.db
      .prepare(
        `INSERT INTO images (id, user_id, date, asset, x, y, size, rot, frame, label_date, label_text, width, height, ord, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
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
    return this.getImage(userId, id)!;
  }

  /** 撤销删除：按原 id + 资源名把这一行插回去（已存在就覆盖）。 */
  restoreImage(row: {
    id: string;
    userId: string;
    date: string;
    asset: string;
    x: number | null;
    y: number | null;
    size: number;
    rot: number;
    frame: string | null;
    labelDate?: string;
    labelText?: string;
    width?: number | null;
    height?: number | null;
    tapeLayout?: string | null;
    tapeCount?: number;
    ord: number;
  }): void {
    this.ensureDay(row.userId, row.date);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO images (id, user_id, date, asset, x, y, size, rot, frame, label_date, label_text, width, height, tape_layout, tape_count, ord, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.userId,
        row.date,
        row.asset,
        row.x,
        row.y,
        row.size,
        row.rot,
        row.frame,
        row.labelDate ?? null,
        row.labelText ?? null,
        row.width ?? null,
        row.height ?? null,
        row.tapeLayout ?? null,
        row.tapeCount ?? 1,
        row.ord,
        new Date().toISOString(),
      );
  }

  getImage(userId: string, id: string): ImageRow | null {
    return (
      (this.db.prepare('SELECT * FROM images WHERE user_id = ? AND id = ?').get(userId, id) as
        | ImageRow
        | undefined) ?? null
    );
  }

  /** /asset/ 只让图片的主人读到文件。 */
  findImageByAsset(userId: string, asset: string): ImageRow | null {
    return (
      (this.db.prepare('SELECT * FROM images WHERE user_id = ? AND asset = ? LIMIT 1').get(userId, asset) as
        | ImageRow
        | undefined) ?? null
    );
  }

  listImages(userId: string, date: string): ImageRow[] {
    return this.db
      .prepare('SELECT * FROM images WHERE user_id = ? AND date = ? ORDER BY ord ASC')
      .all(userId, date) as ImageRow[];
  }

  updateImage(
    userId: string,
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
    vals.push(userId, id);
    this.db.prepare(`UPDATE images SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`).run(...(vals as any[]));
  }

  deleteImage(userId: string, id: string): void {
    this.db.prepare('DELETE FROM images WHERE user_id = ? AND id = ?').run(userId, id);
  }

  close(): void {
    this.db.close();
  }
}
