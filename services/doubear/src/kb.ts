import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { Completer } from './model.ts';
import { RETRY_MAX, retryNextAt } from './retry.ts';
import { isValidDateKey, SKETCH_COLOR, STAR_KEY, type ApiResult, type NoteRow, type NoteStore } from './notes.ts';
import { languageRule, reviewLanguage, type ReviewLanguage } from './review-language.ts';
import { sketchDraft } from './note-review.ts';

/*
 * 知识库（0.3 主线）：打了星的，会攒进知识库。
 * 人只打星；熊在后台把星清理干净、打上标签，寄进来。寄过的星记在 kb_sends，编号认「这一颗星」：
 * 改了字星还是那颗，不再寄；取消再打上是新编号，会再寄一份（用户 11-20）。
 * 今天的星跟跨日一起寄（当天还在改）；「现在就理」连今天的一起寄。模型没配、失败：星留着，不丢不报错。
 * 后台失败后按 1、5、15、60 分钟再试，第 5 次还失败就停下；次数只在内存里，主机重启清零。「现在就理」不算次数。
 * 先按行归类、再按标签整理（用户 11-23）：熊一行一行往下看，接着上一行说的用同一个标签，不是就挑已有的或新起一个；
 * 一行一个标签，整张星里连续同一个标签的几行合成一条。一个标签下的条目（一条也算），熊再把它们理成主次两层。
 * 一页里汇总是主角；条目只是回原文的路，窗口里只露日期和熊起的一个大致标题（用户 11-24）。
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PROMPT = resolve(HERE, '..', 'prompts', 'kb-ingest.md');
const SUMMARY_PROMPT = resolve(HERE, '..', 'prompts', 'kb-summary.md');
/** 「没贴标签」那一页的编号（标签都撕掉了的条目收在这里）。 */
export const UNTAGGED = 'untagged';
const INDENT = '　　';
const MAX_TEXT = 4_000;
const INGEST = 'kb-ingest';
const SUMMARY = 'kb-summary';
// 跨日扫描与手动整理共用候选条件。老版纯文本即便写有星标 JSON 也不参与。
const STAR_SOURCE = `((format_version = 2 AND body LIKE '%"star%')
  OR (format_version = 1 AND color = ? AND body LIKE '%"starNote"%'))`;
/** 一个标签几条起才整理：一条也理（用户 11-24）。条目只当回原文的路，一页要看的是汇总。 */
export const MIN_SUMMARY = 1;
const SUMMARY_LIMIT = 120;
/** 条目标题：熊起的不超过 12 个字，程序收的时候放宽到 20；没有就用正文第一行压一压。 */
const TITLE_SHOW = 12;
const MAX_TITLE = 20;

/** 条目标题的兜底：老条目、熊没给标题的，取正文第一行，去掉行首序号和符号，压到 12 个字。只用来显示，不写回。 */
export function fallbackTitle(text: string): string {
  const first = String(text ?? '').split('\n')
    .map((l) => l.replace(/^[\s　☐☑◐❖〓•○■·\-]+/u, '').replace(/^(?:\d+|[a-z]|[一二三四五六七八九十]+)[.、．)）]\s*/iu, '').trim())
    .find(Boolean) ?? '';
  const chars = [...first];
  return chars.length > TITLE_SHOW ? `${chars.slice(0, TITLE_SHOW).join('')}…` : first;
}

function cleanTitle(value: unknown): string {
  return typeof value === 'string' ? [...value.replace(/[\r\n]+/g, ' ').replace(/【\d+】/g, '').trim()].slice(0, MAX_TITLE).join('') : '';
}

/**
 * 熊回的整理：{"points": [{"text": "主点", "sub": ["次点", …]}, "只有主点的也行"]}。
 * 存成一点一行：主点行首「· 」，次点行首「　· 」（全角空格缩进，和便签里的子项一个写法）。
 * 不是 JSON 的（换了模型）就按行收，行首有空白的算上一点的次点。
 */
export function summaryText(content: string | null): string {
  const t = String(content ?? '').trim().replace(/^```\w*\s*/, '').replace(/```\s*$/, '').trim();
  if (!t) return '';
  type Point = { text: string; sub: string[] };
  let points: Point[] | null = null;
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const raw = JSON.parse(t.slice(start, end + 1))?.points;
      if (Array.isArray(raw)) {
        points = raw.map((p) => (typeof p === 'string' ? { text: p, sub: [] }
          : { text: String(p?.text ?? ''), sub: Array.isArray(p?.sub) ? p.sub.map((x: unknown) => String(x ?? '')) : [] }));
      }
    } catch { /* 不是 JSON，按行收 */ }
  }
  if (!points) {
    if (t.startsWith('{') || t.startsWith('[')) return '';
    points = [];
    for (const line of t.split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (/^\s/.test(line) && points.length) points[points.length - 1].sub.push(line);
      else points.push({ text: line, sub: [] });
    }
  }
  const clean = (x: string) => x.replace(/^\s*(?:[·•\-*]|\d+[.、)])\s*/, '').replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  for (const point of points) {
    const main = clean(point.text);
    if (!main) continue;
    out.push(`· ${main}`);
    for (const sub of point.sub.map(clean).filter(Boolean)) out.push(`　· ${sub}`);
  }
  return out.join('\n').slice(0, MAX_TEXT);
}
/** 一次交给熊的上限：字数（上下文 + 要寄的）和条数，超过就另开一批（用户 11-23：普通一天一个账号只调一次）。 */
export const PACK_LIMITS = { maxChars: 8_000, maxItems: 20 };

/**
 * 按大小装批：从前往后装，装满（字数或条数到上限）就另开一批；一个单位不拆开（一张贴的星总在同一批）。
 * 单个单位就超过上限的，自己一批。只按大小算，不看意思；以后别的业务要拆批也可以用这一个。
 */
export function packUnits<T>(units: T[], weigh: (unit: T) => { chars: number; items: number }, limits = PACK_LIMITS): T[][] {
  const packs: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  let items = 0;
  for (const unit of units) {
    const w = weigh(unit);
    if (current.length && (chars + w.chars > limits.maxChars || items + w.items > limits.maxItems)) {
      packs.push(current);
      current = [];
      chars = 0;
      items = 0;
    }
    current.push(unit);
    chars += w.chars;
    items += w.items;
  }
  if (current.length) packs.push(current);
  return packs;
}

/** 要寄的一段。segs 是它分成的几段行（一行连同下面缩进的子项是一段），熊按段归标签；「想记住」只有一段、没有行号。 */
type Snippet = { key: string; kind: 'note' | 'line' | 'memo' | 'sketch'; text: string; segs: number[][] };
type RunResult = { status: 'ready' | 'unconfigured' | 'empty'; sent: number; left: number };
type Batch = {
  user: string; date: string; noteId: string | null; rev: number;
  context: string; snippets: Snippet[];
  /** 这一批寄到以后，一起记成寄过的星（整张寄的时候，里面的行星也算寄过）。 */
  covers: Map<string, string>;
};
/** 熊回来的一颗星：分成几条，每条一个标签、记着来自原件哪几行。 */
type Part = { text: string; title: string; tag: string; lines: number[] };
type Topic = { name: string; itemIds: string[]; summary: string };
type PlanToken = { id: string; version: string; expiresAt: number };
type ReorderPlan = PlanToken & { topics: Topic[] };
type RemovalPlan = PlanToken & { itemId: string; summaries: Map<string, string | null> };
type Item = { key: string; parts: Part[] };

export const KB_SCHEMA = `
CREATE TABLE IF NOT EXISTS kb_items (
  user_id TEXT NOT NULL, item_id TEXT NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  source_date TEXT NOT NULL, source_note_id TEXT, source_lines TEXT NOT NULL DEFAULT '[]', source_rev INTEGER NOT NULL DEFAULT 0,
  edited INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS kb_tags (
  user_id TEXT NOT NULL, tag_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, tag_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_tags_name ON kb_tags(user_id, name);
CREATE TABLE IF NOT EXISTS kb_aliases (
  user_id TEXT NOT NULL, alias TEXT NOT NULL, tag_id TEXT NOT NULL,
  PRIMARY KEY (user_id, alias)
);
CREATE TABLE IF NOT EXISTS kb_item_tags (
  user_id TEXT NOT NULL, item_id TEXT NOT NULL, tag_id TEXT NOT NULL,
  PRIMARY KEY (user_id, item_id, tag_id)
);
CREATE TABLE IF NOT EXISTS kb_summaries (
  user_id TEXT NOT NULL, tag_id TEXT NOT NULL, summary TEXT NOT NULL, item_key TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, tag_id)
);
CREATE TABLE IF NOT EXISTS kb_sends (
  user_id TEXT NOT NULL, star_key TEXT NOT NULL, source_date TEXT NOT NULL, source_note_id TEXT, item_id TEXT, sent_at TEXT NOT NULL,
  PRIMARY KEY (user_id, star_key)
);
CREATE INDEX IF NOT EXISTS idx_kb_sends_date ON kb_sends(user_id, source_date);
CREATE TABLE IF NOT EXISTS kb_memos (
  user_id TEXT NOT NULL, memo_key TEXT NOT NULL, work_date TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, memo_key)
);
`;

/**
 * 标签写法归一：全角半角、大小写、空格标点、「的」不同的，算同一个标签。
 * 只差一个字的不在这里并：那可能是真不一样的两件事（前端 / 后端），交给熊拿着标签表挑（用户 11-20）。
 */
export function tagForm(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').replace(/的/g, '');
}

function cleanTag(name: unknown): string {
  if (typeof name !== 'string') return '';
  const clean = name.normalize('NFKC').replace(/[\s#＃]+/g, ' ').trim();
  // 英文标签常含多个单词，过长时拒绝，不能裁成另一个已存在的标签。
  return clean.length <= 48 ? clean : '';
}

/** 一张便签的字：v2 取 text，v1 就是正文。 */
function noteText(row: NoteRow): { lines: string[]; marks: Record<string, unknown> } {
  if (row.format_version !== 2) return { lines: row.body.split('\n'), marks: {} };
  try {
    const raw = JSON.parse(row.body) as { text?: string; marks?: Record<string, unknown> };
    return { lines: String(raw.text ?? '').split('\n'), marks: raw.marks ?? {} };
  } catch { return { lines: [], marks: {} }; }
}

function indentOf(line: string): number {
  let n = 0;
  while (line.startsWith(INDENT.repeat(n + 1))) n++;
  return n;
}

/** 一行和它下面缩进更深的要点。 */
function withChildren(lines: string[], at: number): number[] {
  const out = [at];
  const level = indentOf(lines[at] ?? '');
  for (let i = at + 1; i < lines.length && indentOf(lines[i]) > level && lines[i].trim(); i++) out.push(i);
  return out;
}

/** 一张贴按行分段：一行连同它下面缩进更深的子项是一段；空行不算。 */
function segmentsOf(lines: string[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue; }
    const seg = withChildren(lines, i);
    out.push(seg);
    i = seg[seg.length - 1] + 1;
  }
  return out;
}

/** 交给熊的原文：每段第一行前面标上段号【1】【2】…，子项照原样跟在下面；打了星的行标成重点。 */
function segmentText(lines: string[], segs: number[][], emphasis: Set<number> = new Set()): string {
  return segs.map((seg, n) => seg.map((at, j) => `${j ? '' : `【${n + 1}】`}${lines[at]}${emphasis.has(at) ? '　（重点）' : ''}`).join('\n'))
    .join('\n').slice(0, MAX_TEXT);
}

/** 模拟档：每段原文压一压当清理结果；标签取 #词，没有就取第一个字面词；连着同一个标签的由程序合成一条。 */
function mockItems(pack: Batch[], language: ReviewLanguage): string {
  const defaultTag = language === 'en' ? 'Quick notes' : '随手记';
  return JSON.stringify({
    items: pack.flatMap((batch) => batch.snippets).map((s) => ({
      key: s.key,
      parts: s.text.split(/【(\d+)】/).slice(1).reduce<Array<{ from: number; to: number; title: string; text: string; tag: string }>>((out, piece, i, all) => {
        if (i % 2) return out;
        const n = Number(piece);
        const text = String(all[i + 1] ?? '').split('\n').map((l) => l.replace(/^[　\s☐☑◐❖〓•○■]+/u, '').trim()).filter(Boolean).join('\n');
        const hashes = [...text.matchAll(/#([^\s#，。；、]+)/g)].map((m) => m[1]);
        const words = [...text.matchAll(/[一-龥]{2,4}/g)].map((m) => m[0]).filter((w) => !/今天|明天|一个|这个|没有|已经|可以|自己|什么/.test(w));
        if (text) out.push({ from: n, to: n, title: [...text.split('\n')[0]].slice(0, TITLE_SHOW).join(''), text, tag: hashes[0] ?? words[0] ?? defaultTag });
        return out;
      }, []),
    })),
  });
}

export class KnowledgeBase {
  private db: DatabaseSync;
  private notes: NoteStore;
  private complete: Completer;
  /** 某个调用配好没有（编号见 settings.ts 的 MODULES）。 */
  private configured: (callId: string, journal?: boolean) => boolean;
  private now: () => number;
  private running = false;
  private deliveries = new Map<string, Promise<RunResult>>();
  /** 每个账号后台寄送失败了几次、下次可以再试的时刻。全部寄完就删掉。重启清零。 */
  private retry = new Map<string, { attempts: number; nextAt: number }>();

  constructor(db: DatabaseSync, notes: NoteStore, complete: Completer, configured: (callId: string, journal?: boolean) => boolean, now = Date.now) {
    this.db = db;
    this.notes = notes;
    this.complete = complete;
    this.configured = configured;
    this.now = now;
    db.exec(KB_SCHEMA);
    // 0.3.0 的库里条目没有标题这一列（用户 11-24 加）：没有才加，老条目留空，显示时用正文第一行兜底。
    const cols = db.prepare('PRAGMA table_info(kb_items)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'title')) db.exec("ALTER TABLE kb_items ADD COLUMN title TEXT NOT NULL DEFAULT ''");
  }

  private stamp(): string { return new Date(this.now()).toISOString(); }

  private sent(user: string): Set<string> {
    return new Set((this.db.prepare('SELECT star_key FROM kb_sends WHERE user_id = ?').all(user) as Array<{ star_key: string }>).map((r) => r.star_key));
  }

  /** 还没寄的星，按便签一批一批。includeToday 为假时，今天的先不寄（当天还在改）。 */
  private batches(user: string, today: string, includeToday: boolean): Batch[] {
    const sent = this.sent(user);
    const rows = this.db.prepare(
      `SELECT * FROM notes WHERE user_id = ? AND deleted = 0 AND work_date <= ? AND ${STAR_SOURCE}
       ORDER BY work_date ASC, note_id ASC`,
    ).all(user, today, SKETCH_COLOR) as unknown as NoteRow[];
    const out: Batch[] = [];
    for (const row of rows) {
      if (!includeToday && (row.work_date >= today || this.notes.fromFolder?.(user, 'note', row.note_id, row.content_rev))) continue;
      if (row.format_version === 1) {
        let key;
        try { key = JSON.parse(row.body)?.starNote; } catch { continue; }
        if (typeof key !== 'string' || !STAR_KEY.test(key) || sent.has(key)) continue;
        // 星与每日整理开关独立。只用可读原文，整板连关系一起寄，不发送 JSON，也不虚构行号。
        const text = sketchDraft(row.body);
        if (!text) continue;
        out.push({ user, date: row.work_date, noteId: row.note_id, rev: row.content_rev, context: '',
          snippets: [{ key, kind: 'sketch', text: ('【1】' + text).slice(0, MAX_TEXT), segs: [[]] }],
          covers: new Map([[key, key]]) });
        sent.add(key);
        continue;
      }
      const { lines, marks } = noteText(row);
      const lineStars = new Map<number, string>();
      if (marks.star && typeof marks.star === 'object' && !Array.isArray(marks.star)) {
        for (const [i, key] of Object.entries(marks.star as Record<string, unknown>)) {
          if (typeof key === 'string' && STAR_KEY.test(key) && Number(i) < lines.length) lineStars.set(Number(i), key);
        }
      }
      const noteKey = typeof marks.starNote === 'string' && STAR_KEY.test(marks.starNote) ? marks.starNote : '';
      const context = lines.join('\n').slice(0, MAX_TEXT);
      const covers = new Map<string, string>();
      const snippets: Snippet[] = [];
      if (noteKey && !sent.has(noteKey)) {
        // 整张优先：按行分段交给熊，连着同一个标签的合成一条；里面的行星只当作「这里是重点」，一起算寄过。
        const segs = segmentsOf(lines);
        snippets.push({ key: noteKey, kind: 'note', text: segmentText(lines, segs, new Set(lineStars.keys())), segs });
        covers.set(noteKey, noteKey);
        for (const key of lineStars.values()) if (!sent.has(key)) covers.set(key, noteKey);
      } else {
        for (const [i, key] of [...lineStars.entries()].sort((a, b) => a[0] - b[0])) {
          if (sent.has(key)) continue;
          const segs = [withChildren(lines, i)];
          snippets.push({ key, kind: 'line', text: segmentText(lines, segs), segs });
          covers.set(key, key);
        }
      }
      if (snippets.length) out.push({ user, date: row.work_date, noteId: row.note_id, rev: row.content_rev, context, snippets, covers });
    }
    // 纪要里「想记住」点了淡星的：一天一批。
    const memos = this.db.prepare('SELECT memo_key, work_date, text FROM kb_memos WHERE user_id = ? ORDER BY work_date, created_at')
      .all(user) as Array<{ memo_key: string; work_date: string; text: string }>;
    const byDate = new Map<string, Batch>();
    for (const memo of memos) {
      if (sent.has(memo.memo_key)) continue;
      let batch = byDate.get(memo.work_date);
      if (!batch) {
        batch = { user, date: memo.work_date, noteId: null, rev: 0, context: '', snippets: [], covers: new Map() };
        byDate.set(memo.work_date, batch);
        out.push(batch);
      }
      batch.snippets.push({ key: memo.memo_key, kind: 'memo', text: `【1】${memo.text}`, segs: [[]] });
      batch.covers.set(memo.memo_key, memo.memo_key);
    }
    return out;
  }

  private tagTable(user: string): string {
    // 重排留下的空标签不推荐给模型。人改名或合并过的别名仍参与匹配。
    const tags = this.db.prepare(`SELECT t.tag_id, t.name FROM kb_tags t WHERE t.user_id = ? AND (
      t.tag_id IN (SELECT it.tag_id FROM kb_item_tags it JOIN kb_items i ON i.user_id = it.user_id AND i.item_id = it.item_id
        WHERE it.user_id = ? AND i.deleted = 0)
      OR t.tag_id IN (SELECT a.tag_id FROM kb_aliases a WHERE a.user_id = ?)) ORDER BY t.name`).all(user, user, user) as Array<{ tag_id: string; name: string }>;
    const aliases = this.db.prepare('SELECT alias, tag_id FROM kb_aliases WHERE user_id = ?').all(user) as Array<{ alias: string; tag_id: string }>;
    if (!tags.length) return '（还没有）';
    return tags.map((t) => {
      const also = aliases.filter((a) => a.tag_id === t.tag_id).map((a) => a.alias);
      return `- ${t.name}${also.length ? `（也叫：${also.join('、')}）` : ''}`;
    }).join('\n');
  }

  /** 一批里的每张贴一段：贴的全文当上下文写一次，下面是这张贴要寄的几段。 */
  private prompt(user: string, pack: Batch[]): string {
    const sources = pack.map((batch, n) => {
      const paper = batch.snippets[0].kind === 'sketch' ? '涂鸦板' : '便签';
      const head = batch.noteId ? `来源 ${n + 1}：${batch.date} 的一张${paper}` : `来源 ${n + 1}：${batch.date} 整理卡里「想记住」的几条`;
      const needsContext = batch.context && batch.snippets.some((s) => s.kind !== 'note');
      const snippets = batch.snippets.map((s) => `编号：${s.key}\n种类：${s.kind}\n段数：${s.segs.length}\n原文：\n<<<\n${s.text}\n>>>`).join('\n\n');
      return [head, ...(needsContext ? [`上下文：\n<<<\n${batch.context}\n>>>`] : []), snippets].join('\n\n');
    }).join('\n\n====\n\n');
    let out = readFileSync(PROMPT, 'utf8');
    out = out.split('{{tags}}').join(this.tagTable(user));
    out = out.split('{{snippets}}').join(sources);
    return out;
  }

  /**
   * 熊回来的 JSON：每个编号一项，里面按段分成几条（from–to 是段号，一条一个标签）。
   * 连着两条标签写法一样的由程序合成一条；段号不对的按顺序接着算。没有 parts、只回了 text 的（换了模型）当成整段一条。
   * 缺的编号这次不算寄到，下次再来。
   */
  private parse(content: string, snippets: Snippet[]): Item[] {
    const t = String(content ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start < 0 || end <= start) return [];
    let raw: unknown;
    try { raw = JSON.parse(t.slice(start, end + 1)); } catch { return []; }
    const items = Array.isArray((raw as { items?: unknown })?.items) ? (raw as { items: unknown[] }).items : [];
    const wanted = new Map(snippets.map((s) => [s.key, s]));
    const out: Item[] = [];
    for (const it of items) {
      const r = it as { key?: unknown; parts?: unknown };
      const key = typeof r.key === 'string' ? r.key.trim() : '';
      const snippet = wanted.get(key);
      if (!snippet) continue;
      const whole = !Array.isArray(r.parts);
      const n = Math.max(snippet.segs.length, 1);
      const at = (value: unknown, fallback: number) => {
        const x = Number(value);
        return Number.isInteger(x) && x >= 1 && x <= n ? x : fallback;
      };
      const parts: Part[] = [];
      let next = 1;
      for (const p of (whole ? [r] : r.parts as unknown[]) as Array<{ from?: unknown; to?: unknown; title?: unknown; text?: unknown; tag?: unknown; tags?: unknown }>) {
        const text = typeof p?.text === 'string' ? p.text.replace(/\r/g, '').replace(/【\d+】/g, '').trim().slice(0, MAX_TEXT) : '';
        if (!text) continue;
        const from = whole ? 1 : at(p.from, next);
        const to = whole ? n : Math.max(at(p.to, from), from);
        next = Math.min(to + 1, n);
        const tag = cleanTag(typeof p.tag === 'string' ? p.tag : Array.isArray(p.tags) ? p.tags[0] : '');
        const title = cleanTitle(p.title);
        const lines = snippet.segs.slice(from - 1, to).flat();
        const last = parts[parts.length - 1];
        if (last && tag && tagForm(last.tag) === tagForm(tag)) {
          // 合成一条：标题留前一条的，前一条没有才用这一条的。
          last.text = `${last.text}\n${text}`.slice(0, MAX_TEXT);
          last.title ||= title;
          last.lines = [...new Set([...last.lines, ...lines])].sort((a, b) => a - b);
        } else parts.push({ text, title, tag, lines });
      }
      if (!parts.length) continue;
      wanted.delete(key);
      out.push({ key, parts });
    }
    return out;
  }

  /** 标签：写法一样的并进已有的（含别名）；都不像才新建。 */
  private tagId(user: string, name: string): string {
    const form = tagForm(name);
    if (!form) return '';
    const tags = this.db.prepare('SELECT tag_id, name FROM kb_tags WHERE user_id = ?').all(user) as Array<{ tag_id: string; name: string }>;
    const hit = tags.find((t) => tagForm(t.name) === form);
    if (hit) return hit.tag_id;
    const aliases = this.db.prepare('SELECT alias, tag_id FROM kb_aliases WHERE user_id = ?').all(user) as Array<{ alias: string; tag_id: string }>;
    const alias = aliases.find((a) => tagForm(a.alias) === form);
    if (alias) return alias.tag_id;
    const id = randomUUID();
    this.db.prepare('INSERT INTO kb_tags (user_id, tag_id, name, created_at) VALUES (?, ?, ?, ?)').run(user, id, name, this.stamp());
    return id;
  }

  private save(batch: Batch, items: Item[]): number {
    const ts = this.stamp();
    let saved = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        const snippet = batch.snippets.find((s) => s.key === item.key)!;
        // 寄出去以后原件又改了、星又取消了：照样收下，知识库那份不跟着原件变（用户 11-20）。
        // 一颗星可能分成几条（整张星里不同标签的几段）；寄送记录记第一条。
        let itemId = '';
        for (const part of item.parts) {
          const id = randomUUID();
          itemId ||= id;
          this.db.prepare(`INSERT INTO kb_items (user_id, item_id, kind, text, title, source_date, source_note_id, source_lines, source_rev, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(batch.user, id, snippet.kind, part.text, part.title, batch.date, batch.noteId, JSON.stringify(part.lines), batch.rev, ts, ts);
          const tagId = part.tag ? this.tagId(batch.user, part.tag) : '';
          if (tagId) this.db.prepare('INSERT OR IGNORE INTO kb_item_tags (user_id, item_id, tag_id) VALUES (?, ?, ?)').run(batch.user, id, tagId);
        }
        for (const [star, owner] of batch.covers) {
          if (owner !== item.key) continue;
          this.db.prepare(`INSERT OR IGNORE INTO kb_sends (user_id, star_key, source_date, source_note_id, item_id, sent_at)
            VALUES (?, ?, ?, ?, ?, ?)`).run(batch.user, star, batch.date, batch.noteId, itemId, ts);
        }
        saved++;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return saved;
  }

  // 同一账号的跨日和「现在就理」串行，前一次写好寄送记录后再找剩余的星。
  async run(user: string, today: string, includeToday: boolean, opts?: { ignoreWait?: boolean }): Promise<RunResult> {
    // 手动整理认入队时发起设备同步的语言，跨日后台等出队时再读账号最新语言。
    const requestedLanguage = includeToday ? reviewLanguage(this.db, user) : undefined;
    const deliver = () => this.deliver(user, today, includeToday, requestedLanguage, opts);
    const previous = this.deliveries.get(user);
    const task = previous ? previous.then(deliver, deliver) : deliver();
    this.deliveries.set(user, task);
    try { return await task; }
    finally { if (this.deliveries.get(user) === task) this.deliveries.delete(user); }
  }

  /**
   * 寄一个人的星：所有没寄的合成一次交给熊，太大（PACK_LIMITS）才拆成几批，一批一次调用。
   * 某一批没回来：这一批都等下次，不丢不报错。
   * 后台（includeToday 为假）才计失败次数：真的调了模型并且没寄完，才算一次；没配好、没有要寄的不算。
   * 「现在就理」（includeToday）点一下调一次，不算次数、不受上限。全部寄完，后台的次数清掉。
   * ignoreWait 只给检核：不等那一阵，次数和上限照旧。
   */
  private async deliver(user: string, today: string, includeToday: boolean, requestedLanguage: ReviewLanguage | undefined, opts?: { ignoreWait?: boolean }): Promise<RunResult> {
    const batches = this.batches(user, today, includeToday);
    const total = batches.reduce((n, b) => n + b.snippets.length, 0);
    if (!batches.length) {
      // 连今天的也没有要寄的，才算全部寄完。后台这次没看见今天的星，不能把次数清掉。
      if (!this.batches(user, today, true).length) this.retry.delete(user);
      return { status: 'empty', sent: 0, left: 0 };
    }
    // 同一轮的各包用同一种语言。排队时已切语的请求留待下次，不调模型、不计失败。
    const language = reviewLanguage(this.db, user);
    if (requestedLanguage && requestedLanguage !== language) return { status: 'ready', sent: 0, left: total };
    if (!this.configured(INGEST)) return { status: 'unconfigured', sent: 0, left: total };
    const state = this.retry.get(user) ?? { attempts: 0, nextAt: 0 };
    if (!includeToday && state.attempts >= RETRY_MAX) return { status: 'ready', sent: 0, left: total };
    if (!includeToday && !opts?.ignoreWait && state.nextAt > this.now()) return { status: 'ready', sent: 0, left: total };
    let sent = 0;
    let failedCalls = 0;
    // 行星也会附上整张贴的上下文。换网关后只留下对话贴的星待寄，不影响普通贴或消耗重试。
    const journal = new Set(batches.filter(b => b.noteId && this.notes.isWorkNote(user, b.noteId)));
    const allowed = !journal.size || this.configured(INGEST, true) ? batches : batches.filter(b => !journal.has(b));
    if (!allowed.length) return { status: 'unconfigured', sent: 0, left: total };
    const packs = packUnits(allowed, (b) => ({
      chars: b.context.length + b.snippets.reduce((n, s) => n + s.text.length, 0),
      items: b.snippets.length,
    }));
    for (const pack of packs) {
      if (!includeToday && state.attempts + failedCalls >= RETRY_MAX) break;
      const expected = pack.reduce((n, b) => n + b.snippets.length, 0);
      let covered = 0;
      try {
        const content = await this.complete({
          business: INGEST, prompt: languageRule(language, 'ingest') + this.prompt(user, pack),
          mock: () => mockItems(pack, language), maxTokens: 8000,
          ...(pack.some(b => journal.has(b)) && { journal: true }),
        });
        if (language !== reviewLanguage(this.db, user)) break;
        const items = content ? this.parse(content, pack.flatMap((b) => b.snippets)) : [];
        for (const batch of pack) {
          // 寄的时候原件又被改了：这张贴这次先不收，下次按新的寄。
          if (batch.noteId) {
            const now = this.notes.get(user, batch.noteId);
            if (!now || now.deleted || now.content_rev !== batch.rev) continue;
          }
          const mine = new Set(batch.snippets.map((s) => s.key));
          const got = items.filter((item) => mine.has(item.key));
          if (got.length) {
            sent += this.save(batch, got);
            covered += got.length;
          }
        }
      } catch (error) {
        if (language !== reviewLanguage(this.db, user)) break;
        const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
        console.error('星标入库本批失败，计入退避', code);
      }
      // 这一批调了模型，却没把该寄的都寄完或途中抛错：算一次失败。
      if (!includeToday && covered < expected) failedCalls++;
    }
    const left = total - sent;
    // 全部寄完（含今天还没到点的）才清次数。这一轮没寄的还在，就留下次数。
    if (!this.batches(user, today, true).length) this.retry.delete(user);
    else if (!includeToday && failedCalls > 0) {
      const attempts = Math.min(RETRY_MAX, state.attempts + failedCalls);
      this.retry.set(user, { attempts, nextAt: retryNextAt(this.now(), attempts) });
    }
    return { status: 'ready', sent, left };
  }

  /** 后台：跨日以后把过去日子的星寄出去。一次最多几批，不抢整理的模型。ignoreWait 只给检核按钮。 */
  async tick(todayKey: () => string, opts?: { ignoreWait?: boolean }) {
    if (this.running || !this.configured(INGEST)) return;
    this.running = true;
    try {
      const today = todayKey();
      const users = this.db.prepare(`SELECT DISTINCT user_id FROM notes WHERE deleted = 0 AND work_date < ? AND ${STAR_SOURCE}
        UNION SELECT DISTINCT user_id FROM kb_memos`).all(today, SKETCH_COLOR) as Array<{ user_id: string }>;
      for (const { user_id: user } of users) {
        try {
          await this.run(user, today, false, opts);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
          console.error('知识库后台任务单用户异常', code);
          const cur = this.retry.get(user) ?? { attempts: 0, nextAt: 0 };
          const attempts = Math.min(RETRY_MAX, cur.attempts + 1);
          this.retry.set(user, { attempts, nextAt: retryNextAt(this.now(), attempts) });
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** 后台这个账号失败了几次。没有失败记录就是 0 次。nextAt 是还在等的那一刻，到点或已停就是 null。 */
  autoRetry(user: string): { attempts: number; nextAt: string | null; stopped: boolean } {
    const state = this.retry.get(user);
    const attempts = state?.attempts ?? 0;
    const stopped = attempts >= RETRY_MAX;
    const nextAt = !stopped && state && state.nextAt > this.now() ? new Date(state.nextAt).toISOString() : null;
    return { attempts, nextAt, stopped };
  }

  /** 模型设置改好了：所有账号的失败次数清掉，下一拍马上可以再寄。 */
  clearAutoRetry(): void {
    this.retry.clear();
  }

  /** 那一天里哪些星已经寄到（给小镇画「寄到了」的邮戳）。 */
  sentKeys(user: string, date: string): string[] {
    return (this.db.prepare('SELECT star_key FROM kb_sends WHERE user_id = ? AND source_date = ?').all(user, date) as Array<{ star_key: string }>)
      .map((r) => r.star_key);
  }

  /** 纪要里「想记住」的一条：编号由日期和字算出来，同一条只排一次队。 */
  memoKey(date: string, text: string): string {
    return 'm' + createHash('sha1').update(`${date}\n${text}`).digest('hex').slice(0, 11);
  }

  /** 那一天纪要里点过淡星的：哪条在等、哪条寄到了。 */
  memos(user: string, date: string): Record<string, 'queued' | 'sent'> {
    const sent = this.sent(user);
    const rows = this.db.prepare('SELECT memo_key, text FROM kb_memos WHERE user_id = ? AND work_date = ?').all(user, date) as Array<{ memo_key: string; text: string }>;
    return Object.fromEntries(rows.map((r) => [r.text, sent.has(r.memo_key) ? 'sent' : 'queued']));
  }

  addMemo(user: string, date: string, text: string): string {
    const key = this.memoKey(date, text);
    this.db.prepare('INSERT OR IGNORE INTO kb_memos (user_id, memo_key, work_date, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(user, key, date, text, this.stamp());
    return key;
  }

  /** 检核页（管理页）看的只读列表：最近寄到的条目和它们的标签。 */
  listItems(limit = 200) {
    const items = this.db.prepare(`SELECT i.*, u.name AS user_name FROM kb_items i LEFT JOIN users u ON u.id = i.user_id
      WHERE i.deleted = 0 ORDER BY i.created_at DESC LIMIT ?`).all(limit) as Array<Record<string, unknown>>;
    const tagRows = this.db.prepare(`SELECT it.user_id, it.item_id, t.name FROM kb_item_tags it JOIN kb_tags t ON t.user_id = it.user_id AND t.tag_id = it.tag_id`)
      .all() as Array<{ user_id: string; item_id: string; name: string }>;
    return items.map((i) => ({
      user: i.user_name ?? i.user_id, kind: i.kind, title: String(i.title ?? '') || fallbackTitle(String(i.text)), text: i.text,
      date: i.source_date, createdAt: i.created_at,
      tags: tagRows.filter((t) => t.user_id === i.user_id && t.item_id === i.item_id).map((t) => t.name),
    }));
  }

  /**
   * 检核用（知识库一页那个按钮）：当成已经到了明天，跑一次寄送。
   * 先清掉失败次数和等待，这一下一定跑，不受 5 次上限。正式主机上没有这个入口。
   * 「后台」一页的检核按钮不走这里，它不清次数。
   */
  async simulateNextDay(today: string) {
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    this.retry.clear();
    const users = this.db.prepare('SELECT id FROM users').all() as Array<{ id: string }>;
    let sent = 0;
    let left = 0;
    let unconfigured = false;
    for (const { id } of users) {
      const r = await this.run(id, tomorrow, false);
      sent += r.sent;
      left += r.left;
      if (r.status === 'unconfigured') unconfigured = true;
    }
    return { sent, left, unconfigured, as: tomorrow };
  }

  /* ---------------- 知识库窗口（第 7 步）：按标签翻、改、撕、合并、汇总 ---------------- */

  /** 左边一列标签（按条目多少排）、「没贴标签」几条、还有几条星没寄（「现在就理」有没有可理的）。 */
  overview(user: string, today: string) {
    const tags = this.db.prepare(`SELECT t.tag_id AS id, t.name, COUNT(i.item_id) AS count FROM kb_tags t
      JOIN kb_item_tags it ON it.user_id = t.user_id AND it.tag_id = t.tag_id
      JOIN kb_items i ON i.user_id = it.user_id AND i.item_id = it.item_id AND i.deleted = 0
      WHERE t.user_id = ? GROUP BY t.tag_id ORDER BY count DESC, t.name`).all(user) as Array<{ id: string; name: string; count: number }>;
    const untagged = this.db.prepare(`SELECT COUNT(*) AS c FROM kb_items i WHERE i.user_id = ? AND i.deleted = 0
      AND NOT EXISTS (SELECT 1 FROM kb_item_tags it JOIN kb_tags t ON t.user_id = it.user_id AND t.tag_id = it.tag_id
        WHERE it.user_id = i.user_id AND it.item_id = i.item_id)`).get(user) as { c: number };
    const pending = this.batches(user, today, true).reduce((n, b) => n + b.snippets.length, 0);
    return { tags: tags.map((t) => ({ ...t, count: Number(t.count) })), untagged: Number(untagged.c), pending };
  }

  private tagItems(user: string, tagId: string) {
    const rows = (tagId === UNTAGGED
      ? this.db.prepare(`SELECT * FROM kb_items i WHERE i.user_id = ? AND i.deleted = 0 AND NOT EXISTS (
          SELECT 1 FROM kb_item_tags it JOIN kb_tags t ON t.user_id = it.user_id AND t.tag_id = it.tag_id
          WHERE it.user_id = i.user_id AND it.item_id = i.item_id) ORDER BY i.source_date DESC, i.created_at DESC`).all(user)
      : this.db.prepare(`SELECT i.* FROM kb_items i JOIN kb_item_tags it ON it.user_id = i.user_id AND it.item_id = i.item_id
          WHERE i.user_id = ? AND it.tag_id = ? AND i.deleted = 0 ORDER BY i.source_date DESC, i.created_at DESC, i.rowid DESC`).all(user, tagId)
    ) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: String(r.item_id), kind: String(r.kind), text: String(r.text), title: String(r.title ?? '') || fallbackTitle(String(r.text)),
      date: String(r.source_date),
      noteId: r.source_note_id ? String(r.source_note_id) : null, edited: Number(r.edited) === 1,
    }));
  }

  private itemsKey(items: Array<{ id: string; text: string }>): string {
    return createHash('sha1').update(items.map((i) => `${i.id}\n${i.text}`).sort().join('\n\n')).digest('hex');
  }

  /** 一个标签一页：条目（新的在上）、熊的汇总（理的时候用的条目变了就标成要重理）。一条也理；「没贴标签」那页不理。 */
  tagPage(user: string, tagId: string) {
    const tag = tagId === UNTAGGED ? { id: UNTAGGED, name: '没贴标签' }
      : this.db.prepare('SELECT tag_id AS id, name FROM kb_tags WHERE user_id = ? AND tag_id = ?').get(user, tagId) as { id: string; name: string } | undefined;
    if (!tag) return null;
    const items = this.tagItems(user, tagId);
    const row = tagId === UNTAGGED || items.length < MIN_SUMMARY ? undefined
      : this.db.prepare('SELECT summary, item_key, updated_at FROM kb_summaries WHERE user_id = ? AND tag_id = ?').get(user, tagId) as { summary: string; item_key: string; updated_at: string } | undefined;
    const source = items.slice(0, SUMMARY_LIMIT);
    const fresh = !!row && row.item_key === this.itemsKey(source);
    const summary = row ? { text: row.summary, updatedAt: row.updated_at, fresh, sourceCount: fresh ? source.length : null } : null;
    return { tag, items, summary };
  }

  private summarizing = new Map<string, Promise<unknown>>();
  /** 理一个标签的汇总：有新条目时打开就理（先显示旧的），也能手动「再理一次」。没配、失败就留着旧的。 */
  summarize(user: string, tagId: string) {
    const id = `${user}:${tagId}:${reviewLanguage(this.db, user)}`;
    const pending = this.summarizing.get(id);
    if (pending) return pending;
    const run = this.writeSummary(user, tagId).finally(() => this.summarizing.delete(id));
    this.summarizing.set(id, run);
    return run;
  }

  private async writeSummary(user: string, tagId: string) {
    const page = tagId === UNTAGGED ? null : this.tagPage(user, tagId);
    if (!page) return { status: 'missing' as const };
    if (!page.items.length) return { status: 'empty' as const };
    if (page.items.length < MIN_SUMMARY) return { status: 'single' as const };
    const source = page.items.slice(0, SUMMARY_LIMIT);
    const journal = source.some(item => item.noteId && this.notes.isWorkNote(user, item.noteId));
    if (!this.configured(SUMMARY, journal)) return { status: 'unconfigured' as const };
    const key = this.itemsKey(source);
    const list = source.map((i) => `- ${i.date}：${i.text.replace(/\n+/g, '；')}`).join('\n');
    const language = reviewLanguage(this.db, user);
    const prompt = languageRule(language, 'summary') + readFileSync(SUMMARY_PROMPT, 'utf8').split('{{tag}}').join(page.tag.name).split('{{items}}').join(list);
    const content = await this.complete({
      business: SUMMARY, prompt, maxTokens: 3000, ...(journal && { journal: true }),
      mock: () => JSON.stringify({ points: page.items.slice(0, 5).map((i) => {
        const [main, ...sub] = i.text.split('\n');
        return { text: main.slice(0, 30), sub: sub.slice(0, 3).map((x) => x.trim().slice(0, 30)) };
      }) }),
    });
    const text = summaryText(content);
    if (!text || language !== reviewLanguage(this.db, user)) return { status: 'failed' as const };
    this.saveSummary(user, tagId, text, key);
    return { status: 'ready' as const, summary: this.tagPage(user, tagId)?.summary ?? null };
  }

  private saveSummary(user: string, tagId: string, text: string, key: string) {
    this.db.prepare(`INSERT INTO kb_summaries (user_id, tag_id, summary, item_key, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, tag_id) DO UPDATE SET summary = excluded.summary, item_key = excluded.item_key, updated_at = excluded.updated_at`)
      .run(user, tagId, text, key, this.stamp());
  }

  // 预览只在主机内存中保存，每账号至多一份。比较内容而不依赖时间戳，重启后一律重新预览。
  private plans = new Map<string, ReorderPlan | RemovalPlan>();

  private planToken(version: string): PlanToken {
    const now = this.now();
    for (const [owner, plan] of this.plans) if (plan.expiresAt <= now) this.plans.delete(owner);
    return { id: randomUUID(), version, expiresAt: now + 15 * 60000 };
  }

  private libraryVersion(user: string) {
    const hash = createHash('sha256').update(JSON.stringify(user));
    for (const query of [
      'SELECT item_id, title, text, edited, updated_at FROM kb_items WHERE user_id = ? AND deleted = 0 ORDER BY item_id',
      'SELECT tag_id, name FROM kb_tags WHERE user_id = ? ORDER BY tag_id',
      'SELECT alias, tag_id FROM kb_aliases WHERE user_id = ? ORDER BY alias',
      'SELECT item_id, tag_id FROM kb_item_tags WHERE user_id = ? ORDER BY item_id, tag_id',
      'SELECT tag_id, summary, item_key, updated_at FROM kb_summaries WHERE user_id = ? ORDER BY tag_id',
    ]) {
      hash.update('\n');
      for (const row of this.db.prepare(query).iterate(user)) hash.update(JSON.stringify(row));
    }
    return hash.digest('hex');
  }

  private planReorder(user: string, today: string, version: unknown, input: unknown): ApiResult {
    const bad = (error: string, status = 400) => ({ status, body: { error } });
    if (version !== this.libraryVersion(user)) return bad('知识库已变化，请重新读取后整理', 409);
    const raw = (input as { topics?: unknown })?.topics;
    if (!Array.isArray(raw) || !raw.length || Object.keys(input as object).length !== 1 ||
        Buffer.byteLength(JSON.stringify(input)) > 800000) return bad('请提供完整的 topics 方案，最多 800000 字节');
    const ids = new Set(this.db.prepare('SELECT item_id FROM kb_items WHERE user_id = ? AND deleted = 0')
      .all(user).map(r => String(r.item_id)));
    const existing = new Set(this.db.prepare('SELECT name FROM kb_tags WHERE user_id = ?').all(user).map(r => String(r.name)));
    const reserved = new Set([...existing, ...this.db.prepare('SELECT alias FROM kb_aliases WHERE user_id = ?')
      .all(user).map(r => String(r.alias))].map(tagForm));
    const seen = new Set<string>(), assigned = new Set<string>();
    const topics: Topic[] = [];
    for (const row of raw) {
      const { name, itemIds, summary } = row ?? {};
      const form = tagForm(cleanTag(name));
      if (!form || cleanTag(name) !== name || seen.has(form) || (!existing.has(name) && reserved.has(form)))
        return bad('标签名为空、重复、需规范化或与已有别名冲突');
      if (Object.keys(row).length !== 3 || typeof summary !== 'string' || !summary.trim() || summary.length > MAX_TEXT ||
          /[\x00-\x09\x0b-\x1f]/.test(name + summary)) return bad('每个主题只接受 name、itemIds 和 1 到 4000 字的 summary');
      if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > SUMMARY_LIMIT ||
          new Set(itemIds).size !== itemIds.length || itemIds.some(id => !ids.has(id)))
        return bad('每个主题需要 1 到 120 个本账号有效条目编号，主题内不能重复');
      seen.add(form);
      for (const id of itemIds) assigned.add(id);
      topics.push({ name, itemIds: [...itemIds], summary });
    }
    if (assigned.size !== ids.size) return bad('方案遗漏了知识条目，请包含所有条目和未贴标签的条目');
    const plan = { ...this.planToken(version), topics };
    this.plans.set(user, plan);
    const { tags, untagged } = this.overview(user, today);
    return { status: 200, body: { ...plan, itemCount: ids.size, before: { tags, untagged } } };
  }

  /** 同一份知识可能挂在多个标签下。只让调用方补齐受影响且仍有来源的旧汇总，不从文字猜归属。 */
  private planRemoval(user: string, version: unknown, itemId: string, input: unknown): ApiResult {
    const bad = (error: string, status = 400) => ({ status, body: { error } });
    if (version !== this.libraryVersion(user)) return bad('知识库已变化，请重新读取后预览', 409);
    if (!itemId || !this.db.prepare('SELECT 1 FROM kb_items WHERE user_id = ? AND item_id = ? AND deleted = 0').get(user, itemId))
      return bad('没有找到可移除的知识条目，请核对条目编号', 409);
    const raw = (input as { summaries?: unknown })?.summaries;
    if (!Array.isArray(raw) || Object.keys(input as object).length !== 1 || Buffer.byteLength(JSON.stringify(input)) > 800000)
      return bad('请提供 summaries 方案，最多 800000 字节');
    const supplied = new Map<string, string>();
    for (const row of raw) {
      const { tagId, summary } = row ?? {};
      if (typeof tagId !== 'string' || Object.keys(row).length !== 2 || supplied.has(tagId) ||
          typeof summary !== 'string' || !summary.trim() || summary.length > MAX_TEXT || /[\x00-\x09\x0b-\x1f]/.test(summary))
        return bad('每页只接受一个 tagId 和 1 到 4000 字的 summary');
      supplied.set(tagId, summary);
    }
    const tags = this.db.prepare(`SELECT t.tag_id FROM kb_item_tags it JOIN kb_tags t
      ON t.user_id = it.user_id AND t.tag_id = it.tag_id
      WHERE it.user_id = ? AND it.item_id = ? ORDER BY t.name`).all(user, itemId).map(t => String(t.tag_id));
    if (!tags.length) tags.push(UNTAGGED);
    const needsSummaries: string[] = [];
    const summaries = new Map<string, string | null>();
    const first = this.tagPage(user, tags[0])!;
    const item = first.items.find(i => i.id === itemId)!;
    const affected = tags.map((tagId, index) => {
      const { tag, items, summary } = index === 0 ? first : this.tagPage(user, tagId)!;
      const beforeCount = items.length, afterCount = beforeCount - 1;
      const beforeSummary = summary?.text ?? null;
      let afterSummary: string | null = null;
      if (summary && afterCount > 0) {
        afterSummary = supplied.get(tag.id) ?? null;
        if (afterSummary === null) needsSummaries.push(tag.id);
        supplied.delete(tag.id);
      }
      if (summary) summaries.set(tag.id, afterSummary);
      return { tagId: tag.id, name: tag.name, beforeCount, afterCount, beforeSummary, afterSummary };
    });
    if (supplied.size) return bad('只可替换受影响、仍有其他来源且原有汇总的标签页');
    const preview = { kind: 'remove', item, affected, needsSummaries, version };
    if (needsSummaries.length) {
      // 先盘点影响范围，不能用旧的重排或移除编号误提交。
      this.plans.delete(user);
      return { status: 200, body: { ...preview, id: null, expiresAt: null } };
    }
    const token = this.planToken(version);
    this.plans.set(user, { ...token, itemId, summaries });
    return { status: 200, body: { ...preview, ...token } };
  }

  private applyRemoval(user: string, plan: RemovalPlan) {
    if (!this.setItemDeleted(user, plan.itemId, true)) throw Error('移除知识条目失败');
    for (const [tag, summary] of plan.summaries) {
      if (summary === null) {
        this.db.prepare('DELETE FROM kb_summaries WHERE user_id = ? AND tag_id = ?').run(user, tag);
      } else {
        const source = this.tagItems(user, tag).slice(0, SUMMARY_LIMIT);
        this.saveSummary(user, tag, summary, this.itemsKey(source));
      }
    }
  }

  private applyPlan(user: string, today: string, id: unknown): ApiResult {
    const conflict = (error: string) => ({ status: 409, body: { error } });
    const plan = this.plans.get(user);
    if (!plan || plan.id !== id || plan.expiresAt <= this.now()) return conflict('预览已失效，请重新预览');
    this.plans.delete(user);
    if (this.deliveries.has(user) || [...this.summarizing.keys()].some(k => k.startsWith(user + ':')))
      return conflict('有熊还在整理，稍后请重新预览');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.libraryVersion(user) !== plan.version) {
        this.db.exec('ROLLBACK');
        return conflict('知识库已变化，请重新读取后预览');
      }
      if ('itemId' in plan) this.applyRemoval(user, plan);
      else this.applyReorder(user, plan);
      const result = {
        applied: true, ...('itemId' in plan ? { removedItemId: plan.itemId } : {}),
        ...this.overview(user, today), version: this.libraryVersion(user),
      };
      this.db.exec('COMMIT');
      return { status: 200, body: result };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private applyReorder(user: string, plan: ReorderPlan) {
    // 只替换仍可见条目的归属。已撕掉条目的关系、原件和寄送记录不动。
    this.db.prepare(`DELETE FROM kb_item_tags WHERE user_id = ? AND item_id IN
      (SELECT item_id FROM kb_items WHERE user_id = ? AND deleted = 0)`).run(user, user);
    // 预览已排除了别名或近似写法冲突，按原名复用编号。一次读完，避免每建一个主题重扫全库。
    const tags = new Map(this.db.prepare('SELECT tag_id, name FROM kb_tags WHERE user_id = ?')
      .all(user).map(row => [String(row.name), String(row.tag_id)] as const));
    const add = this.db.prepare('INSERT INTO kb_tags (user_id, tag_id, name, created_at) VALUES (?, ?, ?, ?)');
    const link = this.db.prepare('INSERT INTO kb_item_tags (user_id, item_id, tag_id) VALUES (?, ?, ?)');
    for (const topic of plan.topics) {
      const tag = tags.get(topic.name) ?? randomUUID();
      if (!tags.has(topic.name)) add.run(user, tag, topic.name, this.stamp());
      for (const item of topic.itemIds) link.run(user, item, tag);
      this.saveSummary(user, tag, topic.summary, this.itemsKey(this.tagItems(user, tag)));
    }
  }

  /** 人改了一条的正文：记下来（edited），熊以后不再动它。窗口里现在只改标题，这条路留给以后。 */
  editItem(user: string, itemId: string, text: string): boolean {
    const clean = text.replace(/\r/g, '').trim().slice(0, MAX_TEXT);
    if (!clean) return false;
    return this.db.prepare('UPDATE kb_items SET text = ?, edited = 1, updated_at = ? WHERE user_id = ? AND item_id = ? AND deleted = 0')
      .run(clean, this.stamp(), user, itemId).changes > 0;
  }

  /** 人改了一条的标题：只是回原文路上的那个名字，不动正文，汇总也不用重理（指纹只认正文）。 */
  editItemTitle(user: string, itemId: string, title: string): boolean {
    const clean = cleanTitle(title);
    if (!clean) return false;
    return this.db.prepare('UPDATE kb_items SET title = ?, edited = 1, updated_at = ? WHERE user_id = ? AND item_id = ? AND deleted = 0')
      .run(clean, this.stamp(), user, itemId).changes > 0;
  }

  /** 撕掉一条（纸屑过了时间才来）；拼回来就是 deleted = false。原件、纪要都不动。 */
  setItemDeleted(user: string, itemId: string, deleted: boolean): boolean {
    return this.db.prepare('UPDATE kb_items SET deleted = ?, updated_at = ? WHERE user_id = ? AND item_id = ?')
      .run(deleted ? 1 : 0, this.stamp(), user, itemId).changes > 0;
  }

  /** 改标签名：原来的名字记成别名，熊以后不会再长出来。改成和另一个标签写法一样，就并进那一个。 */
  renameTag(user: string, tagId: string, name: string): { ok: boolean; into?: string } {
    const clean = cleanTag(name);
    const tag = this.db.prepare('SELECT name FROM kb_tags WHERE user_id = ? AND tag_id = ?').get(user, tagId) as { name: string } | undefined;
    if (!tag || !clean) return { ok: false };
    if (clean === tag.name) return { ok: true };
    const other = (this.db.prepare('SELECT tag_id, name FROM kb_tags WHERE user_id = ? AND tag_id <> ?').all(user, tagId) as Array<{ tag_id: string; name: string }>)
      .find((t) => tagForm(t.name) === tagForm(clean));
    if (other) return this.mergeTags(user, tagId, other.tag_id) ? { ok: true, into: other.tag_id } : { ok: false };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE kb_tags SET name = ? WHERE user_id = ? AND tag_id = ?').run(clean, user, tagId);
      if (tagForm(tag.name) !== tagForm(clean)) {
        this.db.prepare('INSERT OR REPLACE INTO kb_aliases (user_id, alias, tag_id) VALUES (?, ?, ?)').run(user, tag.name, tagId);
      }
      this.db.prepare('DELETE FROM kb_aliases WHERE user_id = ? AND alias = ?').run(user, clean);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { ok: true };
  }

  /** 把一个标签拖到另一个上：条目都挂到那一个，原来的名字和别名都记成那一个的别名（放回去）。 */
  mergeTags(user: string, fromId: string, intoId: string): boolean {
    if (fromId === intoId) return false;
    const from = this.db.prepare('SELECT name FROM kb_tags WHERE user_id = ? AND tag_id = ?').get(user, fromId) as { name: string } | undefined;
    const into = this.db.prepare('SELECT name FROM kb_tags WHERE user_id = ? AND tag_id = ?').get(user, intoId) as { name: string } | undefined;
    if (!from || !into) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT OR IGNORE INTO kb_item_tags (user_id, item_id, tag_id)
        SELECT user_id, item_id, ? FROM kb_item_tags WHERE user_id = ? AND tag_id = ?`).run(intoId, user, fromId);
      this.db.prepare('DELETE FROM kb_item_tags WHERE user_id = ? AND tag_id = ?').run(user, fromId);
      this.db.prepare('UPDATE kb_aliases SET tag_id = ? WHERE user_id = ? AND tag_id = ?').run(intoId, user, fromId);
      this.db.prepare('INSERT OR REPLACE INTO kb_aliases (user_id, alias, tag_id) VALUES (?, ?, ?)').run(user, from.name, intoId);
      this.db.prepare('DELETE FROM kb_summaries WHERE user_id = ? AND tag_id = ?').run(user, fromId);
      this.db.prepare('DELETE FROM kb_tags WHERE user_id = ? AND tag_id = ?').run(user, fromId);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return true;
  }

  /** 撕掉一个标签：条目不删，只摘掉这个标签；一个标签都不剩的条目收进「没贴标签」（用户 11-20）。 */
  removeTag(user: string, tagId: string): boolean {
    const tag = this.db.prepare('SELECT 1 FROM kb_tags WHERE user_id = ? AND tag_id = ?').get(user, tagId);
    if (!tag) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of ['kb_item_tags', 'kb_aliases', 'kb_summaries', 'kb_tags']) {
        this.db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND tag_id = ?`).run(user, tagId);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return true;
  }

  /** 便利贴接口里的知识库部分：纪要淡星排队、「现在就理」、知识库窗口的翻看和整理。 */
  async handle(user: string, today: string, method: string, path: string, body: any, query?: URLSearchParams): Promise<ApiResult | null> {
    const ok = (data: unknown): ApiResult => ({ status: 200, body: data });
    const missing: ApiResult = { status: 404, body: { error: '这一条已经不在了' } };
    const id = (value: unknown) => (typeof value === 'string' && /^[\w-]{1,80}$/.test(value) ? value : '');
    if (path === '/api/notes/kb/overview' && method === 'GET') return ok({ ...this.overview(user, today), version: this.libraryVersion(user) });
    if (method === 'POST' && ['/api/notes/kb/plan', '/api/notes/kb/remove', '/api/notes/kb/apply'].includes(path)) {
      if (body?.expectedOwnerId !== user) return { status: 401, body: { error: '账号已切换' } };
      if (path.endsWith('/remove')) return this.planRemoval(user, body.version, id(body.itemId), body.plan);
      return path.endsWith('/plan') ? this.planReorder(user, today, body.version, body.plan)
        : this.applyPlan(user, today, body.id);
    }
    if (path === '/api/notes/kb/tag' && method === 'GET') {
      const page = this.tagPage(user, id(query?.get('id')));
      return page ? ok(page) : missing;
    }
    if (path === '/api/notes/kb/summary' && method === 'POST') return ok(await this.summarize(user, id(body?.tagId)));
    if (path === '/api/notes/kb/item' && method === 'POST') {
      const done = typeof body?.title === 'string' ? this.editItemTitle(user, id(body?.id), body.title)
        : this.editItem(user, id(body?.id), typeof body?.text === 'string' ? body.text : '');
      return done ? ok({ ok: true }) : missing;
    }
    if (path === '/api/notes/kb/item/delete' && method === 'POST') {
      return this.setItemDeleted(user, id(body?.id), body?.deleted !== false) ? ok({ ok: true }) : missing;
    }
    if (path === '/api/notes/kb/tag/rename' && method === 'POST') {
      const r = this.renameTag(user, id(body?.id), typeof body?.name === 'string' ? body.name : '');
      return r.ok ? ok(r) : missing;
    }
    if (path === '/api/notes/kb/tag/merge' && method === 'POST') {
      return this.mergeTags(user, id(body?.from), id(body?.into)) ? ok({ ok: true }) : missing;
    }
    if (path === '/api/notes/kb/tag/delete' && method === 'POST') {
      return this.removeTag(user, id(body?.id)) ? ok({ ok: true }) : missing;
    }
    if (path === '/api/notes/kb/memo' && method === 'POST') {
      const date = typeof body?.date === 'string' ? body.date : '';
      const text = typeof body?.text === 'string' ? body.text.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
      if (!isValidDateKey(date) || date > today || !text) return { status: 400, body: { error: '这一条寄不了' } };
      return { status: 200, body: { ok: true, key: this.addMemo(user, date, text) } };
    }
    if (path === '/api/notes/kb/run' && method === 'POST') {
      return { status: 200, body: await this.run(user, today, true) };
    }
    return null;
  }
}
