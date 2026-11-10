// 正式文字便利贴：用户隔离的记录、正文修订、行版本、软删除与操作幂等。
// 与旧日记（days/images）并存：旧日记不拆贴、不转存，这里只承载新的便利贴记录。
import type { DatabaseSync } from 'node:sqlite';

import type { EventLog } from './events.ts';
import type { SessionUser } from './users.ts';

/** 与 M1 样例同一套纯色纸，便于手感一致。 */
export const NOTE_COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'] as const;

export const NOTE_FORMAT_VERSION = 1;
export const NOTE_BODY_MAX = 200_000;

const LIMITS = {
  x: [0, 20_000],
  y: [0, 20_000],
  width: [220, 760],
  height: [180, 940],
  z: [0, 100_000],
} as const;

const ID = /^[A-Za-z0-9_-]{8,80}$/;
const OP_ID = /^[A-Za-z0-9_-]{8,80}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type NoteRow = {
  user_id: string;
  note_id: string;
  work_date: string;
  body: string;
  format_version: number;
  content_rev: number;
  row_version: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  z: number;
  deleted: number;
  created_at: string;
  updated_at: string;
};

export type NoteView = {
  noteId: string;
  workDate: string;
  body: string;
  formatVersion: number;
  contentRev: number;
  rowVersion: number;
  deleted: boolean;
  placement: { x: number; y: number; width: number; height: number; color: string; z: number };
  createdAt: string;
  updatedAt: string;
};

export type ApiResult = { status: number; body: unknown };

/** 按 IANA 时区取自然日；不用本机时区，避免主机和客户端口径不一致。 */
export function dayKeyInZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

const clampInt = (value: unknown, [min, max]: readonly [number, number], fallback: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
};

function placementOf(row: Partial<NoteRow>): NoteView['placement'] {
  return {
    x: clampInt(row.x, LIMITS.x, 60),
    y: clampInt(row.y, LIMITS.y, 60),
    width: clampInt(row.width, LIMITS.width, 300),
    height: clampInt(row.height, LIMITS.height, 270),
    color: NOTE_COLORS.includes(row.color as (typeof NOTE_COLORS)[number]) ? String(row.color) : NOTE_COLORS[0],
    z: clampInt(row.z, LIMITS.z, 0),
  };
}

export function noteView(row: NoteRow): NoteView {
  return {
    noteId: row.note_id,
    workDate: row.work_date,
    body: row.body,
    formatVersion: row.format_version,
    contentRev: row.content_rev,
    rowVersion: row.row_version,
    deleted: row.deleted === 1,
    placement: placementOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 便利贴表。所有写操作都在一个事务里同时落正文、修订、行版本和操作回执，
 * 保证“客户端重试”与“重复提交”不会各写一半。
 */
export class NoteStore {
  db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private now(): string {
    return new Date().toISOString();
  }

  get(userId: string, noteId: string): NoteRow | null {
    return (
      (this.db.prepare('SELECT * FROM notes WHERE user_id = ? AND note_id = ?').get(userId, noteId) as
        | NoteRow
        | undefined) ?? null
    );
  }

  listByDate(userId: string, date: string): NoteRow[] {
    return this.db
      .prepare(
        `SELECT * FROM notes
         WHERE user_id = ? AND work_date = ? AND deleted = 0
         ORDER BY z ASC, created_at ASC, note_id ASC`,
      )
      .all(userId, date) as NoteRow[];
  }

  /** 有内容的日子：至少有一张未删除且正文非空的贴；不伪造空日。 */
  historyDates(userId: string): Array<{ date: string; count: number }> {
    const rows = this.db
      .prepare(
        `SELECT work_date AS date, COUNT(*) AS count FROM notes
         WHERE user_id = ? AND deleted = 0 AND length(trim(body)) > 0
         GROUP BY work_date
         ORDER BY work_date DESC`,
      )
      .all(userId) as Array<{ date: string; count: number }>;
    return rows.map((r) => ({ date: r.date, count: Number(r.count) }));
  }

  getOp(userId: string, opId: string): unknown | null {
    const row = this.db
      .prepare('SELECT response FROM note_ops WHERE user_id = ? AND op_id = ?')
      .get(userId, opId) as { response: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.response);
    } catch {
      return null;
    }
  }

  private saveOp(userId: string, opId: string, kind: string, noteId: string, response: unknown): void {
    this.db
      .prepare('INSERT INTO note_ops (user_id, op_id, kind, note_id, response, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, opId, kind, noteId, JSON.stringify(response), this.now());
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * 创建：note_id 由客户端生成，重试仍是同一张。
   * 同一 note_id 已存在时不再新建，也不覆盖已有正文。
   */
  create(
    userId: string,
    input: {
      opId: string;
      noteId: string;
      workDate: string;
      body: string;
      formatVersion: number;
      placement: Partial<NoteView['placement']>;
    },
  ): { created: boolean; note: NoteView } {
    const existing = this.get(userId, input.noteId);
    if (existing) return { created: false, note: noteView(existing) };
    const ts = this.now();
    const place = placementOf(input.placement);
    return this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO notes (user_id, note_id, work_date, body, format_version, content_rev, row_version,
             x, y, width, height, color, z, deleted, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          userId,
          input.noteId,
          input.workDate,
          input.body,
          input.formatVersion,
          place.x,
          place.y,
          place.width,
          place.height,
          place.color,
          place.z,
          ts,
          ts,
        );
      this.db
        .prepare(
          'INSERT INTO note_revisions (user_id, note_id, rev, body, format_version, created_at) VALUES (?, ?, 1, ?, ?, ?)',
        )
        .run(userId, input.noteId, input.body, input.formatVersion, ts);
      const note = noteView(this.get(userId, input.noteId)!);
      this.saveOp(userId, input.opId, 'create', input.noteId, { ok: true, opId: input.opId, created: true, note });
      return { created: true, note };
    });
  }

  /**
   * 保存正文：正文相同不制造修订；过期基准版本返回冲突，不覆盖较新正文。
   * 已删除的贴拒绝保存，迟到旧写不能复活记录。
   */
  saveBody(
    userId: string,
    input: { opId: string; noteId: string; baseRev: number; body: string; formatVersion: number },
  ): { ok: true; note: NoteView; changed: boolean } | { error: 'missing' | 'deleted' | 'conflict'; note?: NoteView } {
    const row = this.get(userId, input.noteId);
    if (!row) return { error: 'missing' };
    if (row.deleted === 1) return { error: 'deleted', note: noteView(row) };
    if (row.body === input.body) {
      // 同一个正文的重试/重复提交：确认成功，不新增修订。
      this.saveOp(userId, input.opId, 'save', input.noteId, {
        ok: true,
        opId: input.opId,
        changed: false,
        note: noteView(row),
      });
      return { ok: true, note: noteView(row), changed: false };
    }
    if (input.baseRev !== row.content_rev) return { error: 'conflict', note: noteView(row) };

    const ts = this.now();
    return this.tx(() => {
      const rev = row.content_rev + 1;
      this.db
        .prepare(
          `UPDATE notes SET body = ?, format_version = ?, content_rev = ?, row_version = row_version + 1, updated_at = ?
           WHERE user_id = ? AND note_id = ? AND content_rev = ?`,
        )
        .run(input.body, input.formatVersion, rev, ts, userId, input.noteId, row.content_rev);
      this.db
        .prepare(
          'INSERT INTO note_revisions (user_id, note_id, rev, body, format_version, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(userId, input.noteId, rev, input.body, input.formatVersion, ts);
      const note = noteView(this.get(userId, input.noteId)!);
      this.saveOp(userId, input.opId, 'save', input.noteId, { ok: true, opId: input.opId, changed: true, note });
      return { ok: true as const, note, changed: true };
    });
  }

  /** 摆放：只动坐标/尺寸/颜色/层叠，不制造正文修订。 */
  savePlacement(
    userId: string,
    input: { opId: string; noteId: string; baseRow: number; placement: NoteView['placement'] },
  ): { ok: true; note: NoteView } | { error: 'missing' | 'deleted' | 'conflict'; note?: NoteView } {
    const row = this.get(userId, input.noteId);
    if (!row) return { error: 'missing' };
    if (row.deleted === 1) return { error: 'deleted', note: noteView(row) };
    const place = placementOf(input.placement);
    if (input.baseRow !== row.row_version) return { error: 'conflict', note: noteView(row) };
    const ts = this.now();
    return this.tx(() => {
      this.db
        .prepare(
          `UPDATE notes SET x = ?, y = ?, width = ?, height = ?, color = ?, z = ?, row_version = row_version + 1, updated_at = ?
           WHERE user_id = ? AND note_id = ? AND row_version = ?`,
        )
        .run(place.x, place.y, place.width, place.height, place.color, place.z, ts, userId, input.noteId, input.baseRow);
      const note = noteView(this.get(userId, input.noteId)!);
      this.saveOp(userId, input.opId, 'placement', input.noteId, { ok: true, opId: input.opId, note });
      return { ok: true as const, note };
    });
  }

  /** 软删除与显式恢复共用一条路径；两者都只改删除标记，正文与修订保留。 */
  setDeleted(
    userId: string,
    input: { opId: string; noteId: string; deleted: boolean },
  ): { ok: true; note: NoteView } | { error: 'missing' } {
    const row = this.get(userId, input.noteId);
    if (!row) return { error: 'missing' };
    const ts = this.now();
    return this.tx(() => {
      this.db
        .prepare('UPDATE notes SET deleted = ?, row_version = row_version + 1, updated_at = ? WHERE user_id = ? AND note_id = ?')
        .run(input.deleted ? 1 : 0, ts, userId, input.noteId);
      const note = noteView(this.get(userId, input.noteId)!);
      this.saveOp(userId, input.opId, input.deleted ? 'delete' : 'restore', input.noteId, {
        ok: true,
        opId: input.opId,
        note,
      });
      return { ok: true as const, note };
    });
  }

  /** 取回某个修订的原文：为 M5 来源快照预留，也用于冲突时人工核对。 */
  revision(userId: string, noteId: string, rev: number): { rev: number; body: string; formatVersion: number; createdAt: string } | null {
    return (
      (this.db
        .prepare(
          'SELECT rev, body, format_version AS formatVersion, created_at AS createdAt FROM note_revisions WHERE user_id = ? AND note_id = ? AND rev = ?',
        )
        .get(userId, noteId, rev) as
        | { rev: number; body: string; formatVersion: number; createdAt: string }
        | undefined) ?? null
    );
  }

  /** 冲突时给出最近几个版本号，方便用户找回而不是被静默覆盖。 */
  recentRevisions(userId: string, noteId: string, limit = 5): Array<{ rev: number; createdAt: string; length: number }> {
    return this.db
      .prepare(
        `SELECT rev, created_at AS createdAt, length(body) AS length FROM note_revisions
         WHERE user_id = ? AND note_id = ? ORDER BY rev DESC LIMIT ?`,
      )
      .all(userId, noteId, limit) as Array<{ rev: number; createdAt: string; length: number }>;
  }
}

/**
 * 便利贴 HTTP 接口。身份由调用方（server.ts）从 `doubear_user` 会话解析后传入，
 * 不相信请求体自报身份；所有读写按 user_id 隔离。
 */
export function createNotesApi(opts: {
  store: NoteStore;
  log: EventLog;
  timezone?: string;
  now?: () => Date;
}) {
  const timezone = opts.timezone || 'Asia/Singapore';
  const clock = opts.now ?? (() => new Date());
  const { store } = opts;

  const bad = (error: string, code = 'invalid'): ApiResult => ({ status: 400, body: { error, code } });

  function validBody(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    if (value.length > NOTE_BODY_MAX) return null;
    return value;
  }

  function validFormatVersion(value: unknown): number | null {
    if (value === undefined || value === null) return NOTE_FORMAT_VERSION;
    // 本轮只有纯文本；不认识的格式版本明确拒绝，不猜。
    return Number(value) === NOTE_FORMAT_VERSION ? NOTE_FORMAT_VERSION : null;
  }

  function opGuard(body: any): ApiResult | null {
    if (!body || typeof body !== 'object') return bad('请求格式不对');
    if (typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
    if (typeof body.noteId !== 'string' || !ID.test(body.noteId)) return bad('便利贴标识无效');
    return null;
  }

  function replay(userId: string, opId: string): ApiResult | null {
    const stored = store.getOp(userId, opId);
    return stored ? { status: 200, body: stored } : null;
  }

  function conflictFor(userId: string, note: NoteView): ApiResult {
    return {
      status: 409,
      body: {
        error: '这张贴已经在别处改过，本机稿还在',
        code: 'conflict',
        note,
        latest: { contentRev: note.contentRev, rowVersion: note.rowVersion, body: note.body },
        revisions: store.recentRevisions(userId, note.noteId),
      },
    };
  }

  return {
    timezone,
    today(): string {
      return dayKeyInZone(clock(), timezone);
    },

    async handle(input: {
      method: string;
      path: string;
      query: URLSearchParams;
      body: any;
      user: SessionUser;
    }): Promise<ApiResult> {
      const { method, path, query, user } = input;
      const body = input.body ?? {};
      const userId = user.id;
      const today = dayKeyInZone(clock(), timezone);

      if (path === '/api/notes/status' && method === 'GET') {
        return {
          status: 200,
          body: {
            user: { id: user.id, name: user.name },
            timezone,
            today,
            serverTime: clock().toISOString(),
            formatVersion: NOTE_FORMAT_VERSION,
          },
        };
      }

      if (path === '/api/notes/day' && method === 'GET') {
        const date = query.get('date') ?? today;
        if (!isValidDateKey(date)) return bad('日期格式不对');
        if (date > today) return bad('还不能看未来的日子');
        return {
          status: 200,
          body: { date, today, editable: date === today, notes: store.listByDate(userId, date).map(noteView) },
        };
      }

      if (path === '/api/notes/history' && method === 'GET') {
        return { status: 200, body: { dates: store.historyDates(userId) } };
      }

      if (path === '/api/notes/revision' && method === 'GET') {
        const noteId = query.get('noteId') ?? '';
        const rev = Number(query.get('rev'));
        if (!ID.test(noteId)) return bad('便利贴标识无效');
        if (!Number.isInteger(rev) || rev < 1) return bad('修订号无效');
        const row = store.get(userId, noteId);
        if (!row) return { status: 404, body: { error: '没有这张便利贴' } };
        const found = store.revision(userId, noteId, rev);
        if (!found) return { status: 404, body: { error: '没有这个修订' } };
        return { status: 200, body: { noteId, ...found } };
      }

      if (path === '/api/notes/create' && method === 'POST') {
        const guard = opGuard(body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        if (!isValidDateKey(body.workDate)) return bad('工作日格式不对');
        if (body.workDate > today) return bad('工作日不能是未来');
        const text = validBody(body.body ?? '');
        if (text === null) return bad('正文格式或长度不对');
        const format = validFormatVersion(body.formatVersion);
        if (format === null) return bad('不支持的正文格式');
        const placement = typeof body.placement === 'object' && body.placement ? body.placement : {};
        const result = store.create(userId, {
          opId: body.opId,
          noteId: body.noteId,
          workDate: body.workDate,
          body: text,
          formatVersion: format,
          placement,
        });
        await opts.log.append('note.create', { user: userId, noteId: body.noteId, date: body.workDate, created: result.created });
        return { status: 200, body: { ok: true, opId: body.opId, created: result.created, note: result.note } };
      }

      if (path === '/api/notes/save' && method === 'POST') {
        const guard = opGuard(body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const text = validBody(body.body);
        if (text === null) return bad('正文格式或长度不对');
        const format = validFormatVersion(body.formatVersion);
        if (format === null) return bad('不支持的正文格式');
        const baseRev = Number(body.baseRev);
        if (!Number.isInteger(baseRev) || baseRev < 0) return bad('基准修订号无效');
        const result = store.saveBody(userId, { opId: body.opId, noteId: body.noteId, baseRev, body: text, formatVersion: format });
        if ('error' in result) {
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张便利贴' } };
          if (result.error === 'deleted') {
            return {
              status: 409,
              body: { error: '这张便利贴已删除', code: 'deleted', note: result.note },
            };
          }
          return conflictFor(userId, result.note!);
        }
        if (result.changed) await opts.log.append('note.save', { user: userId, noteId: body.noteId, rev: result.note.contentRev });
        return { status: 200, body: { ok: true, opId: body.opId, changed: result.changed, note: result.note } };
      }

      if (path === '/api/notes/placement' && method === 'POST') {
        const guard = opGuard(body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const baseRow = Number(body.baseRow);
        if (!Number.isInteger(baseRow) || baseRow < 0) return bad('基准行版本无效');
        const p = body.placement;
        if (!p || typeof p !== 'object') return bad('摆放数据格式不对');
        const result = store.savePlacement(userId, {
          opId: body.opId,
          noteId: body.noteId,
          baseRow,
          placement: placementOf(p as Partial<NoteRow>),
        });
        if ('error' in result) {
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张便利贴' } };
          if (result.error === 'deleted') return { status: 409, body: { error: '这张便利贴已删除', code: 'deleted', note: result.note } };
          return conflictFor(userId, result.note!);
        }
        return { status: 200, body: { ok: true, opId: body.opId, note: result.note } };
      }

      if (path === '/api/notes/delete' && method === 'POST') {
        const guard = opGuard(body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const result = store.setDeleted(userId, { opId: body.opId, noteId: body.noteId, deleted: true });
        if ('error' in result) return { status: 404, body: { error: '没有这张便利贴' } };
        await opts.log.append('note.delete', { user: userId, noteId: body.noteId });
        return { status: 200, body: { ok: true, opId: body.opId, note: result.note } };
      }

      if (path === '/api/notes/restore' && method === 'POST') {
        const guard = opGuard(body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const result = store.setDeleted(userId, { opId: body.opId, noteId: body.noteId, deleted: false });
        if ('error' in result) return { status: 404, body: { error: '没有这张便利贴' } };
        await opts.log.append('note.restore', { user: userId, noteId: body.noteId });
        return { status: 200, body: { ok: true, opId: body.opId, note: result.note } };
      }

      return { status: 404, body: { error: 'not found' } };
    },
  };
}
