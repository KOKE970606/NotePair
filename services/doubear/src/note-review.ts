import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Summary, Summarizer } from './clockout.ts';
import { NoteStore, noteView, parseNoteBody } from './notes.ts';

type Photo = { assetId: string; noteId: string | null; date: string; note: string };
type Source = { notes: Array<{ noteId: string; revision: number; text: string }>; photos: Photo[] };
type ReviewRow = {
  source_key: string; source_json: string; result_json: string | null;
  claim: string | null; retry_at: number; filled_body: string | null;
};
type PreviewRow = { source_key: string; result_json: string; captured_at: string };
type Preview = { status: 'ready'; result: Summary; capturedAt: string } |
  { status: 'pending' | 'empty' | 'unconfigured' | 'failed' | 'stale' };

const planId = (date: string) => `daily-plan-${date}`;
// 起始贴没被动过的样子：现在是空白；旧版本建的是「今天规划」四个字，仍按没动过对待。
const UNTOUCHED_STARTERS = ['', '今天规划'];
const STARTER_LEAD = '昨天留下的：';
const WEATHER_WORDS: Record<string, string> = { sun: '晴', cloud: '多云', rain: '雨', snow: '雪', wind: '有风' };
const MOOD_WORDS: Record<string, string> = { great: '很开心', good: '不错', okay: '一般', low: '有点低落', bad: '很糟' };
// 记忆唤起：从这些「正好满一段时间」的日子里找一句他自己写过的话。只引原话，不改写、不评论。
const RECALLS: Array<[number, string]> = [[7, '一周前的今天'], [30, '一个月前的今天'], [365, '去年的今天']];
const daysBefore = (date: string, days: number) => new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);
const previousDate = (date: string) => new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);

export class NoteReview {
  private running = false;
  private previews = new Map<string, Promise<Preview>>();
  private db: DatabaseSync;
  private notes: NoteStore;
  private summarize: Summarizer;
  private configured: () => boolean;
  private now: () => number;

  constructor(
    db: DatabaseSync, notes: NoteStore, summarize: Summarizer,
    configured: () => boolean, now = Date.now,
  ) {
    this.db = db;
    this.notes = notes;
    this.summarize = summarize;
    this.configured = configured;
    this.now = now;
  }

  private row(user: string, date: string): ReviewRow | undefined {
    return this.db.prepare('SELECT * FROM note_daily_reviews WHERE user_id = ? AND work_date = ?')
      .get(user, date) as ReviewRow | undefined;
  }

  private capture(user: string, date: string): Source {
    const photos = new Map<string, Photo>();
    const rows = this.notes.listByDate(user, date).sort((a, b) => a.note_id.localeCompare(b.note_id));
    const filledBody = this.row(user, previousDate(date))?.filled_body;
    const notes: Source['notes'] = [];
    for (const row of rows) {
      const images = parseNoteBody(row.body, row.format_version)?.images ?? [];
      for (const image of images) {
        if (this.notes.getAsset(user, image.assetId)?.deleted !== 0) continue;
        photos.set(image.assetId, { assetId: image.assetId, noteId: row.note_id, date: image.labelDate, note: image.labelText });
      }
      const text = noteView(row).plainText.trim();
      const automatic = row.note_id === planId(date) &&
        (row.content_rev === 1 && UNTOUCHED_STARTERS.includes(text) || row.content_rev === 2 && row.body === filledBody);
      if (images.length || text && !automatic) notes.push({ noteId: row.note_id, revision: row.content_rev, text: automatic ? '' : text });
    }
    for (const image of this.notes.listAssetsByDate(user, date)) {
      if (!photos.has(image.asset_id)) photos.set(image.asset_id, {
        assetId: image.asset_id, noteId: null, date: image.label_date, note: image.label_text,
      });
    }
    return { notes, photos: [...photos.values()].sort((a, b) => a.assetId.localeCompare(b.assetId)) };
  }

  read(user: string, date: string) {
    const row = this.row(user, date);
    if (!row?.result_json) return { status: row?.claim ? 'running' : 'pending' };
    if (JSON.stringify(this.capture(user, date)) !== row.source_json) return { status: 'pending' };
    const sources = JSON.parse(row.source_json) as Source;
    return { status: 'ready', result: JSON.parse(row.result_json) as Summary, sources };
  }

  private previewRow(user: string, date: string) {
    return this.db.prepare('SELECT source_key, result_json, captured_at FROM note_review_previews WHERE user_id = ? AND work_date = ?')
      .get(user, date) as PreviewRow | undefined;
  }

  readPreview(user: string, date: string): Preview {
    const row = this.previewRow(user, date);
    return row ? { status: 'ready', result: JSON.parse(row.result_json) as Summary, capturedAt: row.captured_at } : { status: 'pending' };
  }

  preview(user: string, date: string, today: () => string): Promise<Preview> {
    const key = `${user}:${date}`;
    const pending = this.previews.get(key);
    if (pending) return pending;
    const run = this.generatePreview(user, date, today).finally(() => this.previews.delete(key));
    this.previews.set(key, run);
    return run;
  }

  private async generatePreview(user: string, date: string, today: () => string): Promise<Preview> {
    const source = this.capture(user, date);
    if (!source.notes.length && !source.photos.length) return { status: 'empty' };
    const key = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    const existing = this.previewRow(user, date);
    if (existing?.source_key === key) return this.readPreview(user, date);
    if (!this.configured()) return { status: 'unconfigured' };
    const capturedAt = new Date(this.now()).toISOString();
    const result = await this.generate(source, date, user);
    if (today() !== date) return { status: 'stale' };
    if (!result) return { status: 'failed' };
    this.db.prepare(`INSERT INTO note_review_previews VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, work_date) DO UPDATE SET source_key = excluded.source_key,
      result_json = excluded.result_json, captured_at = excluded.captured_at`)
      .run(user, date, key, JSON.stringify(result), capturedAt);
    return { status: 'ready', result, capturedAt };
  }

  /** 当天用户自己选的天气与心情，写成一句话交给模型作背景；没选返回空。 */
  private dayLine(user: string, date: string): string {
    const row = this.db.prepare('SELECT weather, mood FROM note_day_meta WHERE user_id = ? AND work_date = ?')
      .get(user, date) as { weather: string; mood: string } | undefined;
    return [row && WEATHER_WORDS[row.weather] && `天气：${WEATHER_WORDS[row.weather]}`, row && MOOD_WORDS[row.mood] && `心情：${MOOD_WORDS[row.mood]}`]
      .filter(Boolean).join('；');
  }

  /**
   * 记忆唤起：一周前、一个月前、去年的今天里，找一句他自己写过的短话，原样引用。
   * 找不到就不写；太长的、只有图片的、自动填的起始贴都不引。
   */
  private recall(user: string, today: string): string {
    for (const [days, label] of RECALLS) {
      const date = daysBefore(today, days);
      const rows = this.notes.listByDate(user, date).sort((a, b) => a.note_id.localeCompare(b.note_id));
      for (const row of rows) {
        if (row.note_id === planId(date)) continue;
        const line = noteView(row).plainText.split('\n').map(text => text.replace(/\s+/g, ' ').trim()).find(text => text.length >= 4 && text.length <= 40);
        if (line) return `${label}，你写过：「${line}」`;
      }
    }
    return '';
  }

  private async generate(source: Source, date: string, user: string): Promise<Summary | null> {
    const draft = source.notes.filter(note => note.text).map(note => note.text).join('\n\n');
    const images = source.photos.map(photo => ({ date: photo.date, note: photo.note }));
    if (!draft && !images.some(image => image.note)) return { summary: '这一天留下了照片。', carry: '' };
    try { return await this.summarize({ draft, date, images, layout: 'note-review', day: this.dayLine(user, date) }); }
    catch { return null; }
  }

  async tick(todayKey: () => string) {
    if (this.running || !this.configured()) return;
    const today = todayKey();
    this.running = true;
    try {
      const dates = this.db.prepare(`
        SELECT user_id, work_date FROM notes WHERE work_date < ? AND deleted = 0
        UNION SELECT user_id, work_date FROM note_assets WHERE work_date < ? AND note_id IS NULL AND deleted = 0
        UNION SELECT user_id, work_date FROM note_daily_reviews WHERE work_date < ?
        ORDER BY work_date DESC, user_id
      `).all(today, today, today) as Array<{ user_id: string; work_date: string }>;
      let attempts = 0;
      for (const { user_id: user, work_date: date } of dates) {
        const source = this.capture(user, date);
        const json = JSON.stringify(source);
        const key = createHash('sha256').update(json).digest('hex');
        let row = this.row(user, date);
        if (row?.source_key !== key) {
          this.db.prepare(`
            INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json) VALUES (?, ?, ?, ?)
            ON CONFLICT (user_id, work_date) DO UPDATE SET source_key = excluded.source_key,
              source_json = excluded.source_json, result_json = NULL, claim = NULL, retry_at = 0
          `).run(user, date, key, json);
          row = this.row(user, date);
        }
        if (row?.result_json) {
          if (date === previousDate(today) && todayKey() === today) this.fillPlan(user, date, today, row);
          continue;
        }
        if ((!source.notes.length && !source.photos.length) || (row?.retry_at ?? 0) > this.now() || attempts >= 4) continue;
        const claim = randomUUID();
        const held = this.db.prepare(`UPDATE note_daily_reviews SET claim = ?, retry_at = ?
          WHERE user_id = ? AND work_date = ? AND source_key = ? AND result_json IS NULL AND retry_at <= ?`)
          .run(claim, this.now() + 15 * 60_000, user, date, key, this.now());
        if (!held.changes) continue;
        attempts++;
        const result = await this.generate(source, date, user);
        const unchanged = JSON.stringify(this.capture(user, date)) === json;
        const committed = this.db.prepare(`UPDATE note_daily_reviews SET result_json = ?, claim = NULL, retry_at = ?
          WHERE user_id = ? AND work_date = ? AND source_key = ? AND claim = ?`)
          .run(result && unchanged ? JSON.stringify(result) : null, unchanged && !result ? this.now() + 60_000 : 0, user, date, key, claim);
        if (result && unchanged && committed.changes && date === previousDate(today) && todayKey() === today) {
          this.fillPlan(user, date, today, this.row(user, date)!);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private fillPlan(user: string, sourceDate: string, today: string, row: ReviewRow) {
    if (row.filled_body || !row.result_json) return;
    const note = this.notes.get(user, planId(today));
    if (!note || note.deleted || note.work_date !== today || note.content_rev !== 1 ||
        note.format_version !== 1 || !UNTOUCHED_STARTERS.includes(note.body)) return;
    const result = JSON.parse(row.result_json) as Summary;
    const todos = result.structure?.todos ?? [];
    const reminders = result.structure?.memories ?? [];
    const lines = [...new Set([...todos, ...reminders].map(text => text.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 8);
    // 线头写成普通文字：一句轻的开头，后面每条一行；不带标题、圆点或勾选框。
    // 线头不多时，再轻轻带一句他以前同一天写过的话；两样都没有就让起始贴保持空白。
    const recall = lines.length <= 3 ? this.recall(user, today) : '';
    if (!lines.length && !recall) return;
    const body = [
      ...(lines.length ? [STARTER_LEAD, ...lines.map(text => text.slice(0, 500))] : []),
      ...(lines.length && recall ? [''] : []),
      ...(recall ? [recall] : []),
    ].join('\n');
    this.notes.saveBody(user, { opId: randomUUID(), noteId: note.note_id, baseRev: 1, formatVersion: 1, body }, () => {
      this.db.prepare('UPDATE note_daily_reviews SET filled_body = ? WHERE user_id = ? AND work_date = ?')
        .run(body, user, sourceDate);
    });
  }
}
