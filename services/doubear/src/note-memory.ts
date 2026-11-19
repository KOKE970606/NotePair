import type { NoteReview } from './note-review.ts';
import { DRINK_COLORS, isValidDateKey, NoteStore, noteView, parseNoteBody, type ApiResult, type NoteRow } from './notes.ts';

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const idOk = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{8,80}$/.test(value);
const shortText = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const bad = (error: string): ApiResult => ({ status: 400, body: { error } });
const ok = (body: unknown): ApiResult => ({ status: 200, body });
const missing = (): ApiResult => ({ status: 404, body: { error: '原件已变更或无法打开，请刷新后再试' } });
type ExtractionKind = 'tag' | 'point';

function excerpt(text: string, query = '') {
  const offset = query ? normalize(text).indexOf(query) : 0;
  const start = Math.max(0, offset - 32);
  return (start ? '…' : '') + text.slice(start, start + 200) + (text.length > start + 200 ? '…' : '');
}

type SearchRow = Pick<NoteRow, 'note_id' | 'work_date' | 'content_rev' | 'body' | 'format_version'> & { photo?: number };

function noteContent(row: SearchRow) {
  const parsed = parseNoteBody(row.body, row.format_version);
  const images = parsed?.images ?? [];
  return {
    text: row.format_version === 2 && parsed ? JSON.parse(parsed.body).text as string : row.body,
    captions: images.map(image => image.labelText).filter(Boolean).join(' · '),
    images,
  };
}

function memoryEntry(row: SearchRow, query = '', content = noteContent(row)) {
  const { text, captions } = content;
  const useCaption = !!row.photo || !!captions && (!text || (!!query && !normalize(text).includes(query)));
  return {
    noteId: row.note_id, date: row.work_date, revision: row.content_rev,
    excerpt: excerpt(row.photo || !useCaption ? text : captions, query),
    caption: useCaption, photo: !!row.photo,
  };
}

function recallTerms(text: string) {
  const terms = new Set<string>();
  for (const token of normalize(text).slice(0, 1000).match(/[a-z0-9]{3,}|\p{Script=Han}{2,}/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(token)) terms.add(token);
    else {
      const chars = [...token];
      const length = Math.min(3, chars.length);
      for (let start = 0; start <= chars.length - length; start++) terms.add(chars.slice(start, start + length).join(''));
    }
  }
  return [...terms].slice(0, 160);
}

export class NoteMemory {
  private notes: NoteStore;
  private reviews: NoteReview;

  constructor(notes: NoteStore, reviews: NoteReview) {
    this.notes = notes;
    this.reviews = reviews;
  }

  annotations(user: string, date: string) {
    const review = this.reviews.read(user, date);
    if (review.status !== 'ready' || !review.result || !review.sources) return null;
    const structure = review.result.structure;
    const { source_key: sourceKey } = this.notes.db.prepare(
      'SELECT source_key FROM note_daily_reviews WHERE user_id = ? AND work_date = ?',
    ).get(user, date) as { source_key: string };
    const corrections = this.notes.db.prepare(
      `SELECT kind, original_key, original, replacement, source_key FROM note_review_corrections
       WHERE user_id = ? AND work_date = ?`,
    ).all(user, date) as Array<{ kind: ExtractionKind; original_key: string; original: string; replacement: string; source_key: string }>;
    const apply = (kind: ExtractionKind, extracted: string[], limit: number) => {
      const labels = new Map<string, { original: string; label: string; corrected: boolean }>();
      for (const raw of extracted) {
        const original = shortText(raw, limit);
        if (original) labels.set(normalize(original), { original, label: original, corrected: false });
      }
      for (const item of corrections) {
        if (item.kind !== kind || (!labels.has(item.original_key) && item.source_key !== sourceKey)) continue;
        labels.set(item.original_key, { original: item.original, label: item.replacement, corrected: true });
      }
      return [...labels.values()];
    };
    return {
      tags: apply('tag', [...(structure?.tags ?? []), ...(structure?.points.flatMap(point => point.tags) ?? [])], 80),
      points: apply('point', structure?.points.map(point => point.text) ?? [], 1000),
      sources: review.sources, sourceKey,
    };
  }

  handle(user: string, today: string, method: string, path: string, query: URLSearchParams, body: any): ApiResult {
    if (path === '/api/notes/memory/search' && method === 'GET') {
      const from = query.get('from') || '1900-01-01';
      const to = query.get('to') || today;
      const keyword = normalize(shortText(query.get('q'), 160));
      const topic = normalize(shortText(query.get('topic'), 80));
      const anchor = query.get('anchor');
      const mode = query.get('mode') || 'search';
      if (!isValidDateKey(from) || !isValidDateKey(to) || from > to) return bad('请检查日期范围');
      if (anchor && !idOk(anchor)) return bad('便利贴标识无效');
      if (!['search', 'related', 'linked'].includes(mode)) return bad('检索方式无效');
      if (mode !== 'search' && !anchor) return bad('请选择一张原件');
      if (topic) return ok({ days: this.topicDays(user, from, to, topic), entries: [] });
      if (mode === 'linked') return ok({ entries: this.linked(user, anchor!, from, to), days: [] });

      let terms: string[] = [];
      if (mode === 'related') {
        const source = this.notes.get(user, anchor!);
        if (!source || source.deleted) return missing();
        terms = recallTerms(noteView(source).plainText);
        if (!terms.length) return ok({ entries: [], days: [] });
      }
      const rows = this.notes.db.prepare(`
        SELECT n.note_id, n.work_date, n.content_rev, n.body, n.format_version, n.created_at, 0 AS photo
        FROM notes n WHERE n.user_id = ? AND n.work_date BETWEEN ? AND ? AND n.deleted = 0
          AND n.note_id != ?
          AND n.color NOT IN (${DRINK_COLORS.map(color => `'${color}'`).join(', ')})
          AND NOT (n.note_id = 'daily-plan-' || n.work_date AND n.format_version = 1 AND (
            n.content_rev = 1 AND n.body IN ('', '今天规划') OR n.content_rev = 2 AND n.body = COALESCE((
              SELECT r.filled_body FROM note_daily_reviews r
              WHERE r.user_id = n.user_id AND r.work_date = date(n.work_date, '-1 day')
            ), '')
          ))
        UNION ALL
        SELECT a.asset_id, a.work_date, 0, a.label_text, 1, a.created_at, 1
        FROM note_assets a WHERE a.user_id = ? AND a.work_date BETWEEN ? AND ? AND a.deleted = 0
          AND a.note_id IS NULL AND ? = ''
        ORDER BY work_date DESC, created_at DESC, note_id ASC`
      ).iterate(user, from, to, anchor ?? '', user, from, to, anchor ?? '') as Iterable<SearchRow>;
      const entries: Array<ReturnType<typeof memoryEntry> & { score: number }> = [];
      for (const row of rows) {
        const content = noteContent(row);
        if (!row.photo && !content.text.trim() && !content.images.length) continue;
        const value = normalize([content.text, content.captions].join('\n'));
        if (keyword && !value.includes(keyword)) continue;
        const matches = terms.filter(term => value.includes(term));
        if (mode === 'related' && !matches.length) continue;
        entries.push({ ...memoryEntry(row, keyword || matches[0], content), score: matches.length });
        if (mode === 'related') entries.sort((a, b) => b.score - a.score);
        if (entries.length > 80) {
          if (mode === 'search') break;
          entries.pop();
        }
      }
      return ok({ entries: entries.slice(0, 80), days: [], truncated: mode === 'search' && entries.length > 80 });
    }

    if (path === '/api/notes/memory/correct' && method === 'POST') {
      const { date, kind, original, replacement } = body;
      if (kind !== 'tag' && kind !== 'point') return bad('修正类型无效');
      const limit = kind === 'tag' ? 80 : 1000;
      if (!isValidDateKey(date) || date >= today || typeof original !== 'string' ||
          original.length > limit || typeof replacement !== 'string' || replacement.trim().length > limit) return bad('修正内容无效');
      const key = normalize(original);
      const annotations = this.annotations(user, date);
      const entries = kind === 'tag' ? annotations?.tags : annotations?.points;
      if (!annotations || !entries?.some(item => normalize(item.original) === key)) return missing();
      if (replacement.trim() === original.trim()) {
        this.notes.db.prepare(`DELETE FROM note_review_corrections
          WHERE user_id = ? AND work_date = ? AND kind = ? AND original_key = ?`).run(user, date, kind, key);
      } else {
        this.notes.db.prepare(`INSERT INTO note_review_corrections VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, work_date, kind, original_key) DO UPDATE SET
            replacement = excluded.replacement, source_key = excluded.source_key`)
          .run(user, date, kind, key, original.trim(), replacement.trim(), annotations.sourceKey);
      }
      return ok({ ok: true });
    }

    if (path === '/api/notes/memory/link' && method === 'POST') {
      const { from, to, linked } = body;
      if (!idOk(from) || !idOk(to) || from === to || typeof linked !== 'boolean') return bad('请选择两张不同的原件');
      const first = this.notes.get(user, from);
      const second = this.notes.get(user, to);
      if (!first || !second || first.deleted || second.deleted) return missing();
      const [left, right] = [from, to].sort();
      const sql = linked
        ? 'INSERT OR IGNORE INTO note_memory_links VALUES (?, ?, ?)'
        : 'DELETE FROM note_memory_links WHERE user_id = ? AND left_id = ? AND right_id = ?';
      this.notes.db.prepare(sql).run(user, left, right);
      return ok({ ok: true });
    }
    return { status: 404, body: { error: '找不到这个操作' } };
  }

  private topicDays(user: string, from: string, to: string, topic: string) {
    const dates = this.notes.db.prepare(`
      SELECT work_date FROM note_daily_reviews WHERE user_id = ? AND work_date BETWEEN ? AND ?
        AND result_json IS NOT NULL ORDER BY work_date DESC`
    ).iterate(user, from, to) as Iterable<{ work_date: string }>;
    const days = [];
    for (const { work_date: date } of dates) {
      const review = this.annotations(user, date);
      const tags = review?.tags.filter(tag => tag.label && normalize(tag.label) === topic) ?? [];
      if (!review || !tags.length) continue;
      const sourceIds = new Set(review.sources.notes.map(note => note.noteId));
      const photos = review.sources.photos.filter(photo => !photo.noteId).map(photo => memoryEntry({
        note_id: photo.assetId, work_date: date, content_rev: 0, body: photo.note, format_version: 1, photo: 1,
      }));
      days.push({
        date, tags, entries: [...this.notes.listByDate(user, date).filter(row => sourceIds.has(row.note_id)).map(row => memoryEntry(row)), ...photos],
      });
      if (days.length === 40) break;
    }
    return days;
  }

  private linked(user: string, anchor: string, from: string, to: string) {
    const source = this.notes.get(user, anchor);
    if (!source || source.deleted) return [];
    const rows = this.notes.db.prepare(`
      WITH RECURSIVE connected(note_id) AS (
        SELECT ?
        UNION
        SELECT n.note_id FROM connected c
          JOIN note_memory_links l ON l.user_id = ? AND (l.left_id = c.note_id OR l.right_id = c.note_id)
          JOIN notes n ON n.user_id = l.user_id AND n.deleted = 0
            AND n.note_id = CASE WHEN l.left_id = c.note_id THEN l.right_id ELSE l.left_id END
      )
      SELECT n.*, EXISTS(
        SELECT 1 FROM note_memory_links l WHERE l.user_id = n.user_id
          AND (l.left_id = ? AND l.right_id = n.note_id OR l.right_id = ? AND l.left_id = n.note_id)
      ) AS direct FROM connected c JOIN notes n ON n.user_id = ? AND n.note_id = c.note_id
      WHERE n.note_id != ? AND n.work_date BETWEEN ? AND ?
      ORDER BY n.work_date ASC, n.created_at ASC LIMIT 80`
    ).all(anchor, user, anchor, anchor, user, anchor, from, to) as Array<NoteRow & { direct: number }>;
    return rows.map(row => ({ ...memoryEntry(row), direct: !!row.direct }));
  }
}
