import type { DatabaseSync } from 'node:sqlite';

/*
 * 来信：手账熊写给用户的信。所有用户看到同一组（广播），表里不分用户。
 * 读写和校验只在这里写一份：网页接口（admin.ts、server.ts）和本机寄信脚本（scripts/letter.mjs）都用它。
 *
 * 编号 x.y.z 独立于程序版本，只有大版本 x.y 与程序一致；同一大版本的信共用一个系列名。
 * 草稿只给管理页和检核主机看；正式主机给用户的永远只有已寄出的信。
 */

export type LetterStatus = 'draft' | 'sent';

export type Letter = {
  id: number;
  number: string;
  major: string;
  series: string;
  title: string;
  opening: string;
  changes: string[];
  status: LetterStatus;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** 给桌面端的样子：只有信上要写的东西。key 用来在本机记「读过」。 */
export type ReaderLetter = {
  key: string;
  number: string;
  major: string;
  series: string;
  title: string;
  opening: string;
  changes: string[];
  date: string;
  draft?: true;
};

export type LetterInput = {
  number?: unknown;
  series?: unknown;
  title?: unknown;
  opening?: unknown;
  changes?: unknown;
};

/** 硬上限：超过就存不进去。 */
export const LETTER_LIMITS = { series: 16, title: 24, opening: 80, change: 40, changes: 6 } as const;
/** 建议：管理页和脚本只提醒，不拦。 */
export const LETTER_ADVICE = { title: 12, opening: 40, change: 20, minChanges: 3, maxChanges: 5 } as const;

export class LetterError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const NUMBER = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 编号的三段数字；写错了返回 null。 */
export function parseLetterNumber(value: unknown): { major: string; parts: [number, number, number] } | null {
  const m = String(value ?? '').trim().match(NUMBER);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  return { major: `${parts[0]}.${parts[1]}`, parts };
}

/** 按编号从新到旧：0.2.1 在 0.2.0 前，0.10.0 在 0.9.9 前。 */
export function compareLetterNumbers(a: string, b: string): number {
  const pa = parseLetterNumber(a)?.parts ?? [0, 0, 0];
  const pb = parseLetterNumber(b)?.parts ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
  return 0;
}

const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const chars = (value: string) => [...value].length;

function cleanChanges(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return list.map(oneLine).filter(Boolean);
}

/**
 * 把表单或脚本给的字段整理成一封信。草稿只要编号对；寄出时系列名、标题、至少一条变化都得有。
 * 只拦真放不下的；字数、条数的建议交给 letterAdvice 提醒。
 */
export function cleanLetter(input: LetterInput, opts: { forSend?: boolean } = {}) {
  const number = String(input.number ?? '').trim();
  const parsed = parseLetterNumber(number);
  if (!parsed) throw new LetterError('编号写成 0.2.0 这样的三段数字');
  const letter = {
    number: parsed.parts.join('.'),
    major: parsed.major,
    series: oneLine(input.series),
    title: oneLine(input.title),
    opening: oneLine(input.opening),
    changes: cleanChanges(input.changes),
  };
  if (chars(letter.series) > LETTER_LIMITS.series) throw new LetterError(`系列名太长了，${LETTER_LIMITS.series} 个字以内`);
  if (chars(letter.title) > LETTER_LIMITS.title) throw new LetterError(`标题太长了，${LETTER_LIMITS.title} 个字以内`);
  if (chars(letter.opening) > LETTER_LIMITS.opening) throw new LetterError(`开头太长了，${LETTER_LIMITS.opening} 个字以内`);
  if (letter.changes.length > LETTER_LIMITS.changes) throw new LetterError(`变化最多 ${LETTER_LIMITS.changes} 条`);
  const long = letter.changes.findIndex(row => chars(row) > LETTER_LIMITS.change);
  if (long >= 0) throw new LetterError(`第 ${long + 1} 条变化太长了，${LETTER_LIMITS.change} 个字以内`);
  if (opts.forSend) {
    if (!letter.series) throw new LetterError('寄出前写上系列名');
    if (!letter.title) throw new LetterError('寄出前写上标题');
    if (!letter.changes.length) throw new LetterError('寄出前至少写一条变化');
  }
  return letter;
}

/** 写信的建议：标题 12 字、开头 40 字、每条 20 字以内，3 到 5 条。不拦，只提醒。 */
export function letterAdvice(letter: { title?: string; opening?: string; changes?: string[] }): string[] {
  const out: string[] = [];
  const changes = letter.changes ?? [];
  if (chars(letter.title ?? '') > LETTER_ADVICE.title) out.push(`标题建议 ${LETTER_ADVICE.title} 字以内`);
  if (chars(letter.opening ?? '') > LETTER_ADVICE.opening) out.push(`开头建议 ${LETTER_ADVICE.opening} 字以内`);
  changes.forEach((row, i) => { if (chars(row) > LETTER_ADVICE.change) out.push(`第 ${i + 1} 条建议 ${LETTER_ADVICE.change} 字以内`); });
  if (changes.length < LETTER_ADVICE.minChanges || changes.length > LETTER_ADVICE.maxChanges) {
    out.push(`变化建议写 ${LETTER_ADVICE.minChanges} 到 ${LETTER_ADVICE.maxChanges} 条`);
  }
  return out;
}

/** 来信表。主机启动和本机脚本都会调用；已有就不动。 */
export function ensureLetterTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS letters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      major TEXT NOT NULL,
      series TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      opening TEXT NOT NULL DEFAULT '',
      changes TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

type Row = {
  id: number; number: string; major: string; series: string; title: string; opening: string;
  changes: string; status: string; sent_at: string | null; created_at: string; updated_at: string;
};

function fromRow(row: Row): Letter {
  let changes: string[] = [];
  try { changes = cleanChanges(JSON.parse(row.changes)); } catch { changes = []; }
  return {
    id: Number(row.id),
    number: row.number,
    major: row.major,
    series: row.series,
    title: row.title,
    opening: row.opening,
    changes,
    status: row.status === 'sent' ? 'sent' : 'draft',
    sentAt: row.sent_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 某个时区里的日期 YYYY-MM-DD。 */
export function dayInZone(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export class LetterStore {
  readonly db: DatabaseSync;
  readonly timezone: string;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, opts: { timezone?: string; now?: () => Date } = {}) {
    this.db = db;
    this.timezone = opts.timezone || 'Asia/Singapore';
    this.now = opts.now ?? (() => new Date());
    ensureLetterTable(db);
  }

  /** 全部来信（含草稿），按编号从新到旧。 */
  list(): Letter[] {
    const rows = this.db.prepare('SELECT * FROM letters').all() as Row[];
    return rows.map(fromRow).sort((a, b) => compareLetterNumbers(a.number, b.number));
  }

  get(id: unknown): Letter | null {
    const row = this.db.prepare('SELECT * FROM letters WHERE id = ?').get(Number(id)) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  byNumber(number: unknown): Letter | null {
    const parsed = parseLetterNumber(number);
    if (!parsed) return null;
    const row = this.db.prepare('SELECT * FROM letters WHERE number = ?').get(parsed.parts.join('.')) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  private must(id: unknown): Letter {
    const letter = this.get(id);
    if (!letter) throw new LetterError('找不到这封信', 404);
    return letter;
  }

  /** 同一大版本共用一个系列名；没写时沿用已有的。 */
  private seriesFor(letter: { major: string; series: string }, selfId: number | null): string {
    const other = this.list().find(row => row.major === letter.major && row.id !== selfId && row.series);
    if (!other) return letter.series;
    if (!letter.series) return other.series;
    if (other.series !== letter.series) {
      throw new LetterError(`${letter.major} 这一系列叫「${other.series}」，同一大版本的信用同一个名字`);
    }
    return letter.series;
  }

  /**
   * 存一封：没有 id 就新写一封草稿；有 id 就改那一封。已寄出的信改完仍是寄出状态（改错字），寄出时间不变。
   */
  save(input: LetterInput & { id?: unknown }): Letter {
    const selfId = input.id === undefined || input.id === null || input.id === '' ? null : Number(input.id);
    const current = selfId === null ? null : this.must(selfId);
    const letter = cleanLetter(input, { forSend: current?.status === 'sent' });
    letter.series = this.seriesFor(letter, selfId);
    const same = this.byNumber(letter.number);
    if (same && same.id !== selfId) throw new LetterError(`${letter.number} 已经有一封了`, 409);
    const ts = this.now().toISOString();
    const changes = JSON.stringify(letter.changes);
    if (!current) {
      const r = this.db
        .prepare(
          `INSERT INTO letters (number, major, series, title, opening, changes, status, sent_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?)`,
        )
        .run(letter.number, letter.major, letter.series, letter.title, letter.opening, changes, ts, ts);
      return this.must(Number(r.lastInsertRowid));
    }
    this.db
      .prepare(
        `UPDATE letters SET number = ?, major = ?, series = ?, title = ?, opening = ?, changes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(letter.number, letter.major, letter.series, letter.title, letter.opening, changes, ts, current.id);
    return this.must(current.id);
  }

  /** 寄出：带了字段就先存再寄。已经寄出的再寄一次不改寄出时间。 */
  send(id: unknown, input?: LetterInput): Letter {
    let letter = this.must(id);
    if (input) letter = this.save({ ...input, id: letter.id });
    cleanLetter(letter, { forSend: true });
    if (letter.status === 'sent') return letter;
    const ts = this.now().toISOString();
    this.db.prepare("UPDATE letters SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, letter.id);
    return this.must(letter.id);
  }

  /** 收回成草稿：用户那边就看不到了。 */
  recall(id: unknown): Letter {
    const letter = this.must(id);
    if (letter.status === 'draft') return letter;
    const ts = this.now().toISOString();
    this.db.prepare("UPDATE letters SET status = 'draft', sent_at = NULL, updated_at = ? WHERE id = ?").run(ts, letter.id);
    return this.must(letter.id);
  }

  /** 只删草稿；寄出的信是历史，要删先收回。 */
  removeDraft(id: unknown): void {
    const letter = this.must(id);
    if (letter.status !== 'draft') throw new LetterError('寄出的信不能直接删，先收回成草稿', 409);
    this.db.prepare('DELETE FROM letters WHERE id = ?').run(letter.id);
  }

  /** 给桌面端读：默认只有已寄出的；检核主机带上草稿，并标明是草稿。 */
  forReader(opts: { drafts?: boolean } = {}): ReaderLetter[] {
    const today = dayInZone(this.now(), this.timezone);
    return this.list()
      .filter(row => row.status === 'sent' || opts.drafts === true)
      .map(row => ({
        key: row.status === 'sent' ? `${row.number}@${row.sentAt}` : `${row.number}@draft`,
        number: row.number,
        major: row.major,
        series: row.series,
        title: row.title,
        opening: row.opening,
        changes: row.changes,
        date: row.sentAt ? dayInZone(new Date(row.sentAt), this.timezone) : today,
        ...(row.status === 'draft' ? { draft: true as const } : {}),
      }));
  }
}
