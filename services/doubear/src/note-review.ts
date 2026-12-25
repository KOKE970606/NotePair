import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { reviewLanguage, type ReviewLanguage } from './review-language.ts';
import type { ReviewFailure, Summary, Summarizer } from './model.ts';
import { CLIP_COLOR, NoteStore, drinkLine, isDrinkColor, isSketchColor, noteFlags, noteView, parseNoteBody } from './notes.ts';
import { blankFirstNote } from './first-page.ts';
import { RETRY_MAX, retryNextAt } from './retry.ts';

type Photo = { assetId: string; noteId: string | null; date: string; note: string };
type Source = { notes: Array<{ noteId: string; revision?: number; text: string; sketch?: true; includeLegacy?: true }>; photos: Photo[] };
type ReviewRow = {
  source_key: string; source_json: string; result_json: string | null; wall_caption_key: string | null;
  claim: string | null; retry_at: number; attempts: number; filled_body: string | null;
};
type PreviewRow = { source_key: string; result_json: string; captured_at: string };
type Preview = { status: 'ready'; result: Summary; capturedAt: string; sketchIds: string[] } |
  { status: 'pending' | 'empty' | 'unconfigured' | 'failed' | 'stale' };

const RECOVERY_WAIT_MS = 24 * 60 * 60_000;

/** 仅用未完成日的调度信息，供整理卡和后台统计共用。租约过期后可重新领取。 */
export function reviewWaitStatus(row: Pick<ReviewRow, 'claim' | 'retry_at' | 'attempts'>, now: number, recover: boolean) {
  if (row.retry_at > now) return row.claim ? 'running' : 'waiting';
  return row.attempts >= RETRY_MAX && !recover ? 'stopped' : 'queued';
}

const planId = (date: string) => `daily-plan-${date}`;
// 起始贴没被动过的样子：现在是空白；旧版本建的是「今天规划」四个字，仍按没动过对待。
const UNTOUCHED_STARTERS = ['', '今天规划'];
// 整理写法的版本：2 是纪要式（按主题分点、每条很短）。
const REVIEW_FORMAT = 'minutes-2:';
// 记忆唤起：从这些「正好满一段时间」的日子里找一句他自己写过的话。只引原话，不改写、不评论。
const RECALLS: Array<[number, string, string]> = [[7, '一周前的今天', 'A week ago'], [30, '一个月前的今天', 'A month ago'], [365, '去年的今天', 'A year ago']];
const daysBefore = (date: string, days: number) => new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);
const previousDate = (date: string) => new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);

const sketchIds = (source: Source) => source.notes.filter(n => n.sketch).map(n => n.noteId);
const flowPlaceholders = ['开始', '满足条件吗？', '处理方式一', '处理方式二', '结束'];
const sketchWords = (value: unknown) => typeof value === 'string' && /[\p{L}\p{N}]/u.test(value)
  && !/data:\s*image\/|;base64,|<(?:svg|img)\b/i.test(value) ? value.trim() : '';

// 只读文字和显式连接。图形编号、模板组名只用于本地匹配，不发给模型，也不从坐标推断关系。
export function sketchDraft(body: string): string {
  let sheet;
  try { sheet = JSON.parse(body); } catch { return ''; }
  if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.shapes)) return '';
  const labels = new Map<string, string>(), nodes = new Map<string, string>();
  const groups = new Map<string, string[]>(), headings = new Set<string>();
  for (const shape of sheet.shapes) {
    if (!shape || !['text', 'rect', 'ellipse', 'dashed', undefined].includes(shape.kind)) continue;
    const role = shape.tplRole;
    if (role === 'hint' || role === 'add' || shape.text === shape.sampleText) continue;
    const text = sketchWords(shape.text);
    if (!text) continue;
    const group = typeof shape.tplGroup === 'string' ? shape.tplGroup : '';
    if (role === 'heading' || (shape.id === 'main' && typeof shape.sampleText === 'string')) { headings.add(text); continue; }
    if (role === 'label') { if (group) labels.set(group, text); continue; }
    if (role === 'step' && /^flow-[1-9]$/.test(group)) {
      const index = Number(group.slice(-1));
      if (text === flowPlaceholders[index - 1] || text === '第 ' + index + ' 步') continue;
    }
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(text);
    if (typeof shape.id === 'string' && shape.id) nodes.set(shape.id, text);
  }
  const lines: string[] = [];
  for (const [group, items] of groups) {
    const grouped = group && (labels.has(group) || items.length > 1);
    if (grouped) lines.push(labels.has(group) ? '分组「' + labels.get(group) + '」' : '同组');
    for (const text of items) lines.push((grouped ? '　' : '') + '• ' + text);
  }
  for (const edge of Array.isArray(sheet.edges) ? sheet.edges : []) {
    if (!edge || edge.tplRole === 'hint' || edge.tplRole === 'add') continue;
    const from = nodes.get(edge.fromId), to = nodes.get(edge.toId);
    if ((edge.fromId && !from) || (edge.toId && !to)) continue;
    const label = edge.label === edge.sampleLabel ? '' : sketchWords(edge.label);
    // 节点原文已单列，连线只引用开头，避免多条连线反复复制很长的正文。
    if (from && to) lines.push(from.slice(0, 60) + ' → ' + to.slice(0, 60) + (label ? '（' + label + '）' : ''));
    else if (label && label !== '是' && label !== '否') lines.push('连线文字「' + label + '」');
  }
  // 只有标题、分组名、空模板或画面，没有可整理的记录。
  if (!lines.length) return '';
  const title = sheet.shapes.some((s: { id?: string; sampleText?: string }) => s?.id === 'main' && s.sampleText === sheet.title)
    ? '' : sketchWords(sheet.title);
  if (!headings.size && title && title !== '草图纸' && title !== '涂鸦板') headings.add(title);
  return ['涂鸦板' + (headings.size ? '「' + [...headings].join(' / ') + '」' : ''), ...lines].join('\n');
}

export class NoteReview {
  private running = false;
  // 只保留这次运行中的固定分类，不存服务商报错或对话原文。
  private issues = new Map<string, ReviewFailure>();
  private quotaUntil = new Map<string, number>();
  private settingsVersion = 0;
  private previews = new Map<string, Promise<Preview>>();
  private reruns = new Map<string, Promise<'ready' | 'empty' | 'unconfigured' | 'failed'>>();
  private verifiedDays = new Map<string, { sig: string; status: 'done' | 'empty' | 'capped' | 'waiting'; retryAt: number }>();
  private cleanTick: { today: string; totalChanges: number; dataVersion: number; minRetryAt: number } | null = null;
  private db: DatabaseSync;
  private notes: NoteStore;
  private summarize: Summarizer;
  private configured: () => boolean;
  private now: () => number;
  /** 默认仍在第 5 次失败后停下。只有正式单机版可指定继续按天重试的账号。 */
  readonly recoveryUser: () => string | undefined;
  private cachedRecoveryUser?: string;

  constructor(
    db: DatabaseSync, notes: NoteStore, summarize: Summarizer,
    configured: () => boolean, now = Date.now, recoveryUser: () => string | undefined = () => undefined,
  ) {
    this.db = db;
    this.notes = notes;
    this.summarize = summarize;
    this.configured = configured;
    this.now = now;
    this.recoveryUser = recoveryUser;
  }

  private static saved(db: DatabaseSync, user: string, date: string): ReviewRow | undefined {
    return db.prepare('SELECT * FROM note_daily_reviews WHERE user_id = ? AND work_date = ?')
      .get(user, date) as ReviewRow | undefined;
  }

  private row(user: string, date: string) {
    return NoteReview.saved(this.db, user, date);
  }

  // 单条改注不重写已经生成的纪要和依据。只有改前整份来源仍匹配，才接受改后这一份指纹。
  static keepAfterCaption(store: NoteStore, user: string, date: string, assetId: string, text: string) {
    const row = this.saved(store.db, user, date);
    if (!row?.result_json) return;
    const source = this.captureFrom(store, user, date);
    const photo = source.photos.find(item => item.assetId === assetId && item.noteId === null);
    if (!photo) return;
    const key = () => createHash('sha256').update(JSON.stringify(source)).digest('hex');
    const before = key();
    if (before !== row.source_key && before !== row.wall_caption_key) return;
    photo.note = text;
    store.db.prepare('UPDATE note_daily_reviews SET wall_caption_key = ? WHERE user_id = ? AND work_date = ?')
      .run(key(), user, date);
  }

  private capture(user: string, date: string, manual = false): Source {
    return NoteReview.captureFrom(this.notes, user, date, manual);
  }

  private static captureFrom(store: NoteStore, user: string, date: string, manual = false): Source {
    const photos = new Map<string, Photo>();
    const rows = store.listByDate(user, date).sort((a, b) => a.note_id.localeCompare(b.note_id));
    const filledBody = this.saved(store.db, user, previousDate(date))?.filled_body;
    const notes: Source['notes'] = [];
    // 首次接收历史，不自动把另一台的成批记录再次交给模型。已在本机整理过的来源
    // 继续按原规则更新，手动整理同样可以主动纳入新收到的记录。
    let prior: Source | undefined;
    function include(kind: 'note' | 'photo', id: string, rev: number) {
      if (manual || !store.fromFolder?.(user, kind, id, rev)) return true;
      if (!prior) {
        const saved = NoteReview.saved(store.db, user, date);
        // 重算会先清空旧结果。生成中和失败重试时，仍按已纳入的来源逐条核对。
        prior = saved ? JSON.parse(saved.source_json) as Source : { notes: [], photos: [] };
      }
      return kind === 'note' ? prior.notes.some(n => n.noteId === id) : prior.photos.some(p => p.assetId === id);
    }
    // 手动整理过的旧板保留在本日来源，后台不会再次把它从既有纪要中删掉。
    const reviewed = new Set<string>();
    if (!manual && rows.some(row => row.sketch_before_review != null)) {
      const saved = this.saved(store.db, user, date);
      if (saved) {
        const source = JSON.parse(saved.source_json) as Source;
        if (Array.isArray(source?.notes)) for (const n of source.notes) if (n?.includeLegacy) reviewed.add(n.noteId);
      }
    }
    for (const row of rows) {
      if (noteFlags(row).skipReview || blankFirstNote(row) || !include('note', row.note_id, row.content_rev)) continue;
      if (isSketchColor(row.color)) {
        if (row.format_version !== 1) continue;
        const before = row.sketch_before_review;
        const includeLegacy = before != null && (manual || reviewed.has(row.note_id));
        if (!includeLegacy && before === row.content_rev) continue;
        const text = sketchDraft(row.body);
        if (!text) continue;
        if (!includeLegacy && before != null) {
          const old = store.revision(user, row.note_id, before);
          if (!old || text === sketchDraft(old.body)) continue;
        }
        // 修订还包括移动、贴图、笔迹等。只按整理所需的文字和关系判断是否该重理。
        notes.push({ noteId: row.note_id, text, sketch: true, ...(includeLegacy && { includeLegacy: true as const }) });
        continue;
      }
      const images = parseNoteBody(row.body, row.format_version)?.images ?? [];
      for (const image of images) {
        if (store.getBoardAsset(user, image.assetId)?.deleted !== 0) continue;
        photos.set(image.assetId, { assetId: image.assetId, noteId: row.note_id, date: image.labelDate, note: image.labelText });
      }
      // 饮品一排：不把一串时间交给模型，由程序算好一行事实（「喝水 1.6L（8 瓶）」「咖啡 2 杯（约 200mg 咖啡因）」）。
      if (isDrinkColor(row.color)) {
        const line = drinkLine(row.color, row.body);
        if (line) notes.push({ noteId: row.note_id, revision: row.content_rev, text: line });
        continue;
      }
      const text = noteView(row).plainText.trim();
      const automatic = row.note_id === planId(date) &&
        (row.content_rev === 1 && UNTOUCHED_STARTERS.includes(text) || row.content_rev === 2 && row.body === filledBody);
      if (images.length || text && !automatic) notes.push({ noteId: row.note_id, revision: row.content_rev, text: automatic ? '' : text });
    }
    for (const image of store.listAssetsByDate(user, date)) {
      if (!include('photo', image.asset_id, image.row_version)) continue;
      if (!photos.has(image.asset_id)) photos.set(image.asset_id, {
        assetId: image.asset_id, noteId: null, date: image.label_date, note: image.label_text,
      });
    }
    return { notes, photos: [...photos.values()].sort((a, b) => a.assetId.localeCompare(b.assetId)) };
  }

  read(user: string, date: string) {
    const row = this.row(user, date);
    if (!row) return { status: 'pending' };
    const source = this.capture(user, date);
    const json = JSON.stringify(source);
    if (json !== row.source_json && (!row.wall_caption_key ||
        createHash('sha256').update(json).digest('hex') !== row.wall_caption_key)) return { status: 'pending' };
    if (!row.result_json) {
      if (!source.notes.length && !source.photos.length) return { status: 'pending', empty: true };
      const status = reviewWaitStatus(row, this.now(), this.recoveryUser() === user);
      if (status === 'running') return { status };
      const issue = this.issues.get(`${user}\0${date}`);
      const pending = { status: 'pending', ...(issue && { issue }) };
      if (status === 'waiting') return { ...pending, attempts: row.attempts, retryAt: row.retry_at };
      if (status === 'stopped') return { ...pending, attempts: row.attempts, stopped: true };
      return pending;
    }
    const sources = JSON.parse(row.source_json) as Source;
    return { status: 'ready', result: JSON.parse(row.result_json) as Summary, sources, sketchIds: sketchIds(sources) };
  }

  private previewRow(user: string, date: string) {
    return this.db.prepare('SELECT source_key, result_json, captured_at FROM note_review_previews WHERE user_id = ? AND work_date = ?')
      .get(user, date) as PreviewRow | undefined;
  }

  readPreview(user: string, date: string): Preview {
    const row = this.previewRow(user, date);
    if (!row) return { status: 'pending' };
    const { sketchIds = [], ...result } = JSON.parse(row.result_json) as Summary & { sketchIds?: string[] };
    return { status: 'ready', result, capturedAt: row.captured_at, sketchIds };
  }

  preview(user: string, date: string, today: () => string): Promise<Preview> {
    const key = `${user}:${date}:${reviewLanguage(this.db, user)}`;
    const pending = this.previews.get(key);
    if (pending) return pending;
    const run = this.generatePreview(user, date, today).finally(() => this.previews.delete(key));
    this.previews.set(key, run);
    return run;
  }

  private async generatePreview(user: string, date: string, today: () => string): Promise<Preview> {
    const source = this.capture(user, date, true);
    if (!source.notes.length && !source.photos.length) return { status: 'empty' };
    // 整理的写法换了（REVIEW_FORMAT）时，今天的整理即使原稿没变也重新整理一次。
    const language = reviewLanguage(this.db, user);
    // 仅在主动请求今天的预览时区分语言。历史来源和已保存的纪要保持不变。
    const key = createHash('sha256').update(REVIEW_FORMAT + language + ':' + JSON.stringify(source)).digest('hex');
    const existing = this.previewRow(user, date);
    if (existing?.source_key === key) return this.readPreview(user, date);
    if (!this.configured()) return { status: 'unconfigured' };
    const capturedAt = new Date(this.now()).toISOString();
    const result = await this.generate(source, date, user, language);
    if (language !== reviewLanguage(this.db, user)) return { status: 'failed' };
    if (today() !== date) return { status: 'stale' };
    if (!result) return { status: 'failed' };
    const ids = sketchIds(source);
    this.db.prepare(`INSERT INTO note_review_previews VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, work_date) DO UPDATE SET source_key = excluded.source_key,
      result_json = excluded.result_json, captured_at = excluded.captured_at`)
      .run(user, date, key, JSON.stringify({ ...result, sketchIds: ids }), capturedAt);
    return { status: 'ready', result, capturedAt, sketchIds: ids };
  }

  /**
   * 记忆唤起：一周前、一个月前、去年的今天里，找一句他自己写过的短话，原样引用。
   * 找不到就不写；太长的、只有图片的、自动填的起始贴都不引。
   */
  private recall(user: string, today: string, english: boolean): string {
    for (const [days, label, englishLabel] of RECALLS) {
      const date = daysBefore(today, days);
      const rows = this.notes.listByDate(user, date).sort((a, b) => a.note_id.localeCompare(b.note_id));
      for (const row of rows) {
        if (row.note_id === planId(date) || this.notes.isWorkNote(user, row.note_id) ||
            isDrinkColor(row.color) || isSketchColor(row.color) || noteFlags(row).skipReview) continue;
        const line = noteView(row).plainText.split('\n').map(text => text.replace(/\s+/g, ' ').trim()).find(text => text.length >= 4 && text.length <= 40);
        if (line) return english ? `${englishLabel}, you wrote “${line}”` : `${label}，你写过：「${line}」`;
      }
    }
    return '';
  }

  /** 交给模型的正文：马克笔划过的地方用【】括起来，让模型知道哪里是他自己标的重点。 */
  private marked(user: string, noteId: string, text: string): string {
    const row = this.notes.get(user, noteId);
    const decoded = row?.format_version === 2 ? parseNoteBody(row.body, 2) : null;
    if (!decoded) return text;
    const { text: raw, marks } = JSON.parse(decoded.body) as { text: string; marks?: { hl?: Record<string, Array<[number, number]>> } };
    if (raw.trim() !== text) return text;
    return raw.split('\n').map((line, index) => {
      // 从后往前插括号，前面的位置不受影响。
      for (const [start, end] of [...(marks?.hl?.[index] ?? [])].sort((a, b) => b[0] - a[0])) {
        line = `${line.slice(0, start)}【${line.slice(start, end)}】${line.slice(end)}`;
      }
      return line;
    }).join('\n').trim();
  }

  private async generate(source: Source, date: string, user: string, language: ReviewLanguage,
    onFailure?: (reason: ReviewFailure) => void): Promise<Summary | null> {
    const draft = source.notes.filter(note => note.text).map(note => note.sketch ? note.text : this.marked(user, note.noteId, note.text)).join('\n\n');
    const images = source.photos.map(photo => ({ date: photo.date, note: photo.note }));
    if (!draft && !images.some(image => image.note)) return { summary: language === 'en' ? 'Photos from this day.' : '这一天留下了照片。', carry: '' };
    const journal = source.notes.some(note => this.notes.isWorkNote(user, note.noteId));
    try { return await this.summarize({ draft, date, images, language, ...(journal && { journal: true }), ...(onFailure && { onFailure }) }); }
    catch { return null; }
  }

  private rerunKey(user: string, date: string) {
    return `rerun:${user}:${date}:${reviewLanguage(this.db, user)}`;
  }

  /** 过去某天手动再理一次，成功了才换掉旧结果，不回填已经写过字的起始贴。 */
  rerun(user: string, date: string): Promise<'ready' | 'empty' | 'unconfigured' | 'failed' | 'running'> {
    const key = this.rerunKey(user, date);
    const pending = this.reruns.get(key);
    if (pending) return pending;
    // 点下按钮前后台可能恰好领走这一天，沿用读取时已有的“正在整理”状态。
    const row = this.row(user, date);
    if (row?.claim && row.retry_at > this.now()) return Promise.resolve('running');
    const run = this.regenerate(user, date).finally(() => this.reruns.delete(key));
    this.reruns.set(key, run);
    return run;
  }

  private dbRevision() {
    const tc = (this.db.prepare('SELECT total_changes() AS c').get() as { c: number }).c;
    const dv = (this.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    return { totalChanges: Number(tc), dataVersion: Number(dv) };
  }

  private nextDate(date: string): string {
    return new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  }

  private daySigMap(today: string) {
    // 用 SQLite GROUP_CONCAT 直接按 (user, work_date) 返回聚合指纹，避免每次 tick 分配上千个 JS 行对象。
    const notesMeta = new Map<string, { sig: string; active: number }>();
    const noteRows = this.db.prepare(`
      SELECT user_id, work_date,
        GROUP_CONCAT(
          note_id || x'1f' || row_version || x'1f' || content_rev || x'1f' || deleted || x'1f' ||
          color || x'1f' || format_version || x'1f' || length(body) || x'1f' || updated_at || x'1f' ||
          COALESCE(sketch_before_review, ''), x'1e'
          ORDER BY note_id
        ) AS sig,
        SUM(CASE WHEN deleted = 0 THEN 1 ELSE 0 END) AS active
      FROM notes WHERE work_date < ? AND color <> ? GROUP BY user_id, work_date
    `).all(today, CLIP_COLOR) as Array<{ user_id: string; work_date: string; sig: string | null; active: number }>;
    for (const r of noteRows) {
      notesMeta.set(`${r.user_id}\0${r.work_date}`, { sig: r.sig ?? '', active: r.active });
    }

    const assetsMeta = new Map<string, { sig: string; standalone: number }>();
    const assetRows = this.db.prepare(`
      SELECT user_id, work_date,
        GROUP_CONCAT(
          asset_id || x'1f' || row_version || x'1f' || deleted || x'1f' || purged || x'1f' ||
          COALESCE(note_id, '') || x'1f' || length(label_date) || x'1f' || length(label_text) || x'1f' || updated_at, x'1e'
          ORDER BY asset_id
        ) AS sig,
        SUM(CASE WHEN note_id IS NULL AND deleted = 0 THEN 1 ELSE 0 END) AS standalone
      FROM note_assets WHERE wall_only = 0 AND work_date < ? GROUP BY user_id, work_date
    `).all(today) as Array<{ user_id: string; work_date: string; sig: string | null; standalone: number }>;
    for (const r of assetRows) {
      assetsMeta.set(`${r.user_id}\0${r.work_date}`, { sig: r.sig ?? '', standalone: r.standalone });
    }

    // 跨日引用的贴内图在其他日期被删或恢复时，也会影响引用日的 capture 结果。
    const attachedSig = new Map<string, string>();
    const attachedRows = this.db.prepare(`
      SELECT user_id,
        GROUP_CONCAT(asset_id || x'1f' || deleted || x'1f' || purged, x'1e' ORDER BY asset_id) AS sig
      FROM note_assets WHERE note_id IS NOT NULL GROUP BY user_id
    `).all() as Array<{ user_id: string; sig: string | null }>;
    for (const r of attachedRows) attachedSig.set(r.user_id, r.sig ?? '');

    const reviewsMeta = new Map<string, { sig: string; filledLen: number; hasResult: boolean }>();
    const reviewRows = this.db.prepare(`
      SELECT user_id, work_date,
        source_key || x'1f' || (CASE WHEN result_json IS NOT NULL THEN 1 ELSE 0 END) || x'1f' ||
        COALESCE(claim, '') || x'1f' || retry_at || x'1f' || attempts || x'1f' ||
        (CASE WHEN filled_body IS NOT NULL THEN length(filled_body) ELSE -1 END) AS sig,
        CASE WHEN result_json IS NOT NULL THEN 1 ELSE 0 END AS has_result,
        CASE WHEN filled_body IS NOT NULL THEN length(filled_body) ELSE -1 END AS filled_len
      FROM note_daily_reviews WHERE work_date < ?
    `).all(today) as Array<{ user_id: string; work_date: string; sig: string; has_result: number; filled_len: number }>;
    for (const r of reviewRows) {
      reviewsMeta.set(`${r.user_id}\0${r.work_date}`, {
        sig: r.sig,
        filledLen: r.filled_len,
        hasResult: r.has_result === 1,
      });
    }

    const candidates = new Map<string, { user_id: string; work_date: string }>();
    for (const [k, v] of notesMeta) if (v.active > 0) { const [u, d] = k.split('\0'); candidates.set(k, { user_id: u, work_date: d }); }
    for (const [k, v] of assetsMeta) if (v.standalone > 0) { const [u, d] = k.split('\0'); candidates.set(k, { user_id: u, work_date: d }); }
    for (const k of reviewsMeta.keys()) { const [u, d] = k.split('\0'); candidates.set(k, { user_id: u, work_date: d }); }
    const dates = [...candidates.values()].sort((a, b) =>
      a.work_date !== b.work_date ? (a.work_date > b.work_date ? -1 : 1)
        : (a.user_id < b.user_id ? -1 : (a.user_id > b.user_id ? 1 : 0)));

    const sigOf = (user: string, date: string) => {
      const k = `${user}\0${date}`;
      const nSig = notesMeta.get(k)?.sig ?? '';
      const aSig = assetsMeta.get(k)?.sig ?? '';
      const att = attachedSig.get(user) ?? '';
      const prevFilled = reviewsMeta.get(`${user}\0${previousDate(date)}`)?.filledLen ?? -1;
      const rSig = reviewsMeta.get(k)?.sig ?? '';
      return `${nSig}\n${aSig}\n${att}\n${prevFilled}\n${rSig}`;
    };
    const refreshReviewMeta = (user: string, date: string) => {
      const k = `${user}\0${date}`;
      const r = this.db.prepare(`
        SELECT source_key || x'1f' || (CASE WHEN result_json IS NOT NULL THEN 1 ELSE 0 END) || x'1f' ||
          COALESCE(claim, '') || x'1f' || retry_at || x'1f' || attempts || x'1f' ||
          (CASE WHEN filled_body IS NOT NULL THEN length(filled_body) ELSE -1 END) AS sig,
          CASE WHEN result_json IS NOT NULL THEN 1 ELSE 0 END AS has_result,
          CASE WHEN filled_body IS NOT NULL THEN length(filled_body) ELSE -1 END AS filled_len
        FROM note_daily_reviews WHERE user_id = ? AND work_date = ?
      `).get(user, date) as { sig: string; has_result: number; filled_len: number } | undefined;
      if (!r) reviewsMeta.delete(k);
      else reviewsMeta.set(k, {
        sig: r.sig,
        filledLen: r.filled_len,
        hasResult: r.has_result === 1,
      });
    };
    return { dates, reviewsMeta, sigOf, refreshReviewMeta };
  }

  private async regenerate(user: string, date: string): Promise<'ready' | 'empty' | 'unconfigured' | 'failed'> {
    const source = this.capture(user, date, true);
    if (!source.notes.length && !source.photos.length) return 'empty';
    if (!this.configured()) return 'unconfigured';
    const json = JSON.stringify(source);
    const language = reviewLanguage(this.db, user);
    const result = await this.generate(source, date, user, language);
    if (!result || language !== reviewLanguage(this.db, user) || JSON.stringify(this.capture(user, date, true)) !== json) return 'failed';
    // 和后台整理用同一种来源指纹，后台看到结果已在、来源没变，就不会再理一遍。
    const sourceKey = createHash('sha256').update(json).digest('hex');
    this.db.prepare(`
      INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json, result_json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, work_date) DO UPDATE SET source_key = excluded.source_key, source_json = excluded.source_json,
        result_json = excluded.result_json, wall_caption_key = NULL, claim = NULL, retry_at = 0
    `).run(user, date, sourceKey, json, JSON.stringify(result));
    this.issues.delete(`${user}\0${date}`);
    this.verifiedDays.delete(`${user}\0${date}`);
    this.verifiedDays.delete(`${user}\0${this.nextDate(date)}`);
    this.cleanTick = null;
    return 'ready';
  }

  /**
   * 跨日以后整理过去的日子。一拍里最多理 4 天。
   * 真的调了模型并且没成，才记一次；没配好、这一天是空的，都不记。
   * 失败后按 RETRY_WAITS_MS 再等，满 RETRY_MAX 次默认停下；启用恢复的账号以后每天再试一次。
   * ignoreWait 只给检核按钮：不等那一阵，次数和上限照旧。
   */
  async tick(todayKey: () => string, opts?: { ignoreWait?: boolean }) {
    if (this.running || !this.configured()) return;
    const today = todayKey();
    const ignoreWait = opts?.ignoreWait === true;
    const recoveryUser = this.recoveryUser();
    // 订阅配置在数据库之外，变动后也要重新看曾经标为已停的日期。
    if (this.cachedRecoveryUser !== recoveryUser) {
      this.cachedRecoveryUser = recoveryUser;
      this.cleanTick = null;
      this.verifiedDays.clear();
      this.quotaUntil.clear();
    }
    for (const [user, until] of this.quotaUntil) if (until <= this.now()) this.quotaUntil.delete(user);
    // 无写入快速通道：total_changes() 覆盖本连接写入，data_version 覆盖任意外部连接写入，
    // 叠加日界与最早退避到期时间，数学上不会漏掉任何变更或到期重试。
    if (!ignoreWait && this.cleanTick && this.cleanTick.today === today &&
      (this.cleanTick.minRetryAt === 0 || this.now() < this.cleanTick.minRetryAt)) {
      const rev = this.dbRevision();
      if (rev.totalChanges === this.cleanTick.totalChanges && rev.dataVersion === this.cleanTick.dataVersion) return;
    }
    const yesterday = previousDate(today);
    this.running = true;
    try {
      const startRev = this.dbRevision();
      const { dates, reviewsMeta, sigOf, refreshReviewMeta } = this.daySigMap(today);
      const activeKeys = new Set<string>();
      let taken = 0;
      let canCacheClean = true;
      let didMutateOrAsync = false;
      let minRetryAt = 0;
      for (const { user_id: user, work_date: date } of dates) {
        const cacheKey = `${user}\0${date}`;
        activeKeys.add(cacheKey);
        try {
          if (this.reruns.size && this.reruns.has(this.rerunKey(user, date))) {
            canCacheClean = false;
            continue;
          }
          const sig = sigOf(user, date);
          const cached = this.verifiedDays.get(cacheKey);
          const reviewMeta = reviewsMeta.get(cacheKey);
          if (cached && cached.sig === sig) {
            const needPlanCheck = date === yesterday && (reviewMeta?.filledLen ?? -1) < 0;
            if (cached.status === 'empty' || cached.status === 'capped') continue;
            if (cached.status === 'done' && !needPlanCheck) continue;
            if (cached.status === 'waiting' && !ignoreWait && cached.retryAt > this.now()) {
              if (minRetryAt === 0 || cached.retryAt < minRetryAt) minRetryAt = cached.retryAt;
              continue;
            }
          }
          const source = this.capture(user, date);
          const json = JSON.stringify(source);
          const key = createHash('sha256').update(json).digest('hex');
          let row = this.row(user, date);
          if (row?.source_key !== key && !(row?.result_json && row.wall_caption_key === key)) {
            didMutateOrAsync = true;
            this.issues.delete(cacheKey);
            this.db.prepare(`
              INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json) VALUES (?, ?, ?, ?)
              ON CONFLICT (user_id, work_date) DO UPDATE SET source_key = excluded.source_key,
                source_json = excluded.source_json, wall_caption_key = NULL, result_json = NULL, claim = NULL, retry_at = 0, attempts = 0
            `).run(user, date, key, json);
            row = this.row(user, date);
          }
          if (row?.result_json) {
            this.issues.delete(cacheKey);
            let filledNow = false;
            if (date === yesterday && todayKey() === today) {
              const before = row.filled_body;
              this.fillPlan(user, date, today, row);
              filledNow = before == null && this.row(user, date)?.filled_body != null;
            }
            if (filledNow) {
              didMutateOrAsync = true;
              this.verifiedDays.delete(cacheKey);
              this.verifiedDays.delete(`${user}\0${this.nextDate(date)}`);
              canCacheClean = false;
            } else {
              refreshReviewMeta(user, date);
              this.verifiedDays.set(cacheKey, { sig: sigOf(user, date), status: 'done', retryAt: 0 });
            }
            continue;
          }
          const empty = !source.notes.length && !source.photos.length;
          if (empty) {
            refreshReviewMeta(user, date);
            this.verifiedDays.set(cacheKey, { sig: sigOf(user, date), status: 'empty', retryAt: 0 });
            continue;
          }
          const recover = recoveryUser === user && !ignoreWait;
          if ((row?.attempts ?? 0) >= RETRY_MAX && !recover) {
            refreshReviewMeta(user, date);
            if (recoveryUser !== user) this.verifiedDays.set(cacheKey, { sig: sigOf(user, date), status: 'capped', retryAt: 0 });
            continue;
          }
          // 同账号的其他日期共用额度。暂停期间仍核对原件和已有结果，不逐天查询额度。
          const waitUntil = Math.max(row?.retry_at ?? 0, this.quotaUntil.get(user) ?? 0);
          if (!ignoreWait && waitUntil > this.now()) {
            if (minRetryAt === 0 || waitUntil < minRetryAt) minRetryAt = waitUntil;
            refreshReviewMeta(user, date);
            this.verifiedDays.set(cacheKey, { sig: sigOf(user, date), status: 'waiting', retryAt: waitUntil });
            continue;
          }
          if (taken >= 4) {
            this.verifiedDays.delete(cacheKey);
            canCacheClean = false;
            continue;
          }
          // 同一批可能跨过一次设置保存。领取旧版已停的日期前，再确认当前账号仍允许恢复。
          if (recover && (row?.attempts ?? 0) >= RETRY_MAX && this.recoveryUser() !== user) {
            canCacheClean = false;
            continue;
          }
          const claim = randomUUID();
          const held = this.db.prepare(`UPDATE note_daily_reviews SET claim = ?, retry_at = ?
            WHERE user_id = ? AND work_date = ? AND source_key = ? AND result_json IS NULL AND (attempts < ? OR ?)
              AND ${ignoreWait ? '(claim IS NULL OR retry_at <= ?)' : 'retry_at <= ?'}`)
            .run(claim, this.now() + 15 * 60_000, user, date, key, RETRY_MAX, Number(recover), this.now());
          if (!held.changes) { canCacheClean = false; continue; }
          didMutateOrAsync = true;
          taken++;
          const language = reviewLanguage(this.db, user);
          const settingsVersion = this.settingsVersion;
          let issue: ReviewFailure | undefined;
          const result = await this.generate(source, date, user, language, reason => { issue = reason; });
          const unchanged = (result || settingsVersion === this.settingsVersion) &&
            language === reviewLanguage(this.db, user) && JSON.stringify(this.capture(user, date)) === json;
          // 原稿在整理过程中变了：这次不算失败，次数归零，下一拍按新的来。
          const failed = unchanged && !result;
          // 额度尚未确认或已接近上限时没有发出整理请求，不占用失败次数。
          const pause = issue === 'limited' ? 60 * 60_000 : issue === 'quota' ? 15 * 60_000 : 0;
          const attempts = unchanged ? (row?.attempts ?? 0) + Number(failed && !pause) : 0;
          const retryAt = !failed ? 0 : pause ? this.now() + pause
            : recover && attempts >= RETRY_MAX ? this.now() + RECOVERY_WAIT_MS : retryNextAt(this.now(), attempts);
          const committed = this.db.prepare(`UPDATE note_daily_reviews SET result_json = ?, claim = NULL, retry_at = ?, attempts = ?
            WHERE user_id = ? AND work_date = ? AND source_key = ? AND claim = ?`)
            .run(result && unchanged ? JSON.stringify(result) : null, retryAt, attempts, user, date, key, claim);
          if (committed.changes) {
            if (failed && issue) this.issues.set(cacheKey, issue);
            else this.issues.delete(cacheKey);
            if (failed && pause) this.quotaUntil.set(user, retryAt);
          }
          if (result && unchanged && committed.changes) {
            let filledNow = false;
            if (date === yesterday && todayKey() === today) {
              this.fillPlan(user, date, today, this.row(user, date)!);
              filledNow = this.row(user, date)?.filled_body != null;
            }
            if (filledNow) {
              didMutateOrAsync = true;
              this.verifiedDays.delete(cacheKey);
              this.verifiedDays.delete(`${user}\0${this.nextDate(date)}`);
              canCacheClean = false;
            } else {
              refreshReviewMeta(user, date);
              this.verifiedDays.set(cacheKey, { sig: sigOf(user, date), status: 'done', retryAt: 0 });
            }
          } else {
            this.verifiedDays.delete(cacheKey);
            canCacheClean = false;
          }
        } catch (error) {
          this.verifiedDays.delete(cacheKey);
          canCacheClean = false;
          const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
          console.error('每日整理单日异常，已跳过以保护其他记录', date, code);
        }
      }
      for (const k of this.verifiedDays.keys()) if (!activeKeys.has(k)) this.verifiedDays.delete(k);
      for (const k of this.issues.keys()) if (!activeKeys.has(k)) this.issues.delete(k);
      // 仅当本拍无写入、无异步生成、未跨日且结束版本等于扫描前版本时才缓存 cleanTick。
      if (!ignoreWait && canCacheClean && !didMutateOrAsync && todayKey() === today) {
        const endRev = this.dbRevision();
        if (endRev.totalChanges === startRev.totalChanges && endRev.dataVersion === startRev.dataVersion) {
          this.cleanTick = { today, ...endRev, minRetryAt };
        } else {
          this.cleanTick = null;
        }
      } else {
        this.cleanTick = null;
      }
    } finally {
      this.running = false;
    }
  }

  /** 模型设置改好了：还没理好的日子次数和等待都清掉，下一拍马上可以再试。 */
  clearAutoRetry(user?: string): void {
    this.settingsVersion++;
    if (user === undefined) this.quotaUntil.clear();
    else this.quotaUntil.delete(user);
    for (const k of this.issues.keys()) if (user === undefined || k.startsWith(user + '\0')) this.issues.delete(k);
    this.verifiedDays.clear();
    this.cleanTick = null;
    // 在途请求仍持有租约，保存设置不能让另一次后台检查重新发送它。
    this.db.prepare(`UPDATE note_daily_reviews SET attempts = 0, retry_at = 0, claim = NULL
      WHERE result_json IS NULL AND (claim IS NULL OR retry_at <= ?)
        AND (attempts > 0 OR retry_at > 0) AND (? IS NULL OR user_id = ?)`)
      .run(this.now(), user ?? null, user ?? null);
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
    // 旧版空白规划贴只在首次写入时取当前语言，回忆仍引用原文。
    const english = reviewLanguage(this.db, user) === 'en';
    const recall = lines.length <= 3 ? this.recall(user, today, english) : '';
    if (!lines.length && !recall) return;
    const body = [
      ...(lines.length ? [english ? 'From yesterday:' : '昨天留下的：', ...lines.map(text => text.slice(0, 500))] : []),
      ...(lines.length && recall ? [''] : []),
      ...(recall ? [recall] : []),
    ].join('\n');
    this.notes.saveBody(user, { opId: randomUUID(), noteId: note.note_id, baseRev: 1, formatVersion: 1, body }, () => {
      this.db.prepare('UPDATE note_daily_reviews SET filled_body = ? WHERE user_id = ? AND work_date = ?')
        .run(body, user, sourceDate);
    });
  }
}
