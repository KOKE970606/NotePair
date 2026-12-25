// 正式文字便利贴：用户隔离的记录、正文修订、行版本、软删除与操作幂等。换库前的旧日记表留在库里，这里不读写。
import { createHash, randomUUID } from 'node:crypto';
import { constants, renameSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

import type { EventLog } from './events.ts';
import type { KnowledgeBase } from './kb.ts';
import { changeWallPhoto, listPhotos, listWallPhotos, photoGone, photoImage, purgeDuplicate, purgePhoto,
  recoverPhotoPurges, saveWallCaption, tagPhoto, tagPhotos, validPhotoCaption, validPhotoTags } from './photo-wall.ts';
import { STICKER_MAX, StickerStore, validSticker, validStickerChange, type BoardSticker, type Sticker, type StickerChange } from './stickers.ts';
import type { SessionUser } from './users.ts';
import { firstPagePending, openFirstPage, validPage } from './first-page.ts';

/** 与 M1 样例同一套纯色纸，便于手感一致。 */
export const DAY_WEATHER = ['', 'sun', 'cloud', 'rain', 'snow', 'wind'];
export const DAY_MOOD = ['', 'great', 'good', 'okay', 'low', 'bad'];
export const NOTE_COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'] as const;
// 画板胶带：仍是一条普通便利贴记录，只是颜色取自这组胶带色。画成固定大小的一条彩色胶带，
// 用来给画板上的一片区域写个标签；只属于小镇窗口，不能拖到桌面。不参与便利贴的随机取色。
// 后三种是带熊花纹的胶带（用户 11-26）。
export const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9', '#f3e6cf', '#f7d5dc', '#d3e4f1'] as const;
// 饮品：每一种是一条便利贴记录，靠各自专门的颜色认出来；正文只存每杯的时间（一行一个「HH:MM」）。
export const WATER_COLOR = '#cfe8f4';
export const COFFEE_COLOR = '#e6d3bf';
export const MILK_COLOR = '#f4efe4';
export const TEA_COLOR = '#ecd9bd';
export const PLAIN_TEA_COLOR = '#d8e9bd';
export const DRINK_COLORS = [WATER_COLOR, COFFEE_COLOR, MILK_COLOR, TEA_COLOR, PLAIN_TEA_COLOR] as const;
export const isDrinkColor = (color: unknown) => (DRINK_COLORS as readonly string[]).includes(String(color));
export const SKETCH_COLOR = '#ffffff';
export const isSketchColor = (color: unknown) => String(color) === SKETCH_COLOR;
// 分区回形针。纸色仅标记类型，夹子和标题纸实际用色由正文中的 color 决定。
export const CLIP_COLOR = '#fff4ca';
type Clip = { v: 1; kind: 'clip'; title: string; color: number; autoCarry?: boolean };
function parseClip(body: string, format: number): Clip | null {
  if (format !== 1) return null;
  try {
    const clip = JSON.parse(body);
    if (clip?.kind !== 'clip' || clip.v !== 1 || typeof clip.title !== 'string' || clip.title.length > 48 ||
        /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(clip.title) || Array.from(clip.title).length > 24 ||
        !Number.isInteger(clip.color) || clip.color < 0 || clip.color > 7 ||
        (clip.autoCarry !== undefined && typeof clip.autoCarry !== 'boolean') ||
        Object.keys(clip).some(key => !['v', 'kind', 'title', 'color', 'autoCarry'].includes(key))) return null;
    return clip;
  } catch { return null; }
}
/** 每种饮品在统计里的名字。 */
type DrinkKey = 'water' | 'coffee' | 'milk' | 'tea' | 'plaintea';
export const DRINK_KEYS: Record<string, DrinkKey> = {
  [WATER_COLOR]: 'water', [COFFEE_COLOR]: 'coffee', [MILK_COLOR]: 'milk', [TEA_COLOR]: 'tea', [PLAIN_TEA_COLOR]: 'plaintea',
};
/** 一条饮品记录里喝了几杯。 */
export const drinkCups = (body: string) => String(body || '').split(/\r?\n/).filter(line => /^\d{2}:\d{2}$/.test(line.trim())).length;
/**
 * 饮品一排的事实，交给每日整理：由程序按记录算好，不让模型自己估。
 * 水一瓶 200mL，茶一杯 300mL，分开统计。咖啡一杯约 100mg 咖啡因，奶茶一杯约 30g 糖。
 */
export function drinkLine(color: string, body: string): string {
  const cups = drinkCups(body);
  if (!cups) return '';
  switch (DRINK_KEYS[color]) {
    case 'water': return `喝水 ${(cups * 0.2).toFixed(1).replace(/\.0$/, '')}L（${cups} 瓶）`;
    case 'coffee': return `咖啡 ${cups} 杯（约 ${cups * 100}mg 咖啡因）`;
    case 'milk': return `喝茶 ${cups} 杯`;
    case 'tea': return `奶茶 ${cups} 杯（约 ${cups * 30}g 糖）`;
    case 'plaintea': return `喝茶 ${(cups * 0.3).toFixed(1).replace(/\.0$/, '')}L（${cups} 杯）`;
    default: return '';
  }
}

export const NOTE_FORMAT_VERSION = 2;
export const NOTE_BODY_MAX = 200_000;
export const NOTE_TEXT_MAX = 100_000;
export const NOTE_IMAGE_MAX = 100;
export const NOTE_ASSET_MAX = 12 * 1024 * 1024;
export const NOTE_ASSET_ENCODED_MAX = Math.ceil(NOTE_ASSET_MAX / 3) * 4 + 1024;
const IMAGE_MIMES: Record<string, { ext: string; mime: string }> = {
  'image/png': { ext: 'png', mime: 'image/png' },
  'image/jpeg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/gif': { ext: 'gif', mime: 'image/gif' },
  'image/webp': { ext: 'webp', mime: 'image/webp' },
};

const LIMITS = {
  x: [0, 20_000],
  y: [0, 20_000],
  width: [220, 760],
  height: [180, 940],
  z: [0, 100_000],
} as const;
const SKETCH_LIMITS = {
  width: [460, 1080],
  height: [280, 20_000],
} as const;
const CARRY = { x: 40, y: 38, gap: 22 };
// 与 desktop/town.cjs 的 footprint 一致。喝水和胶带也用普通贴存储，库里的最小高度是 180。
const DRINK_HEIGHT = 96;
const TAPE_HEIGHT = 46;
const CLIP_BAND = 84;
const CLIP_ROOM = 144;

const ID = /^[A-Za-z0-9_-]{8,80}$/;
const dailyPlanId = (date: string) => `daily-plan-${date}`;
const OP_ID = /^[A-Za-z0-9_-]{8,80}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,100}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const IMAGE_LIMITS = {
  x: [0, 20_000], y: [0, 20_000], width: [20, 2_000], height: [20, 2_000],
  size: [10, 500], rot: [-360, 360], tapeCount: [1, 2],
} as const;
// 相纸的纸边：无、雏菊、五种胶带（和贴内胶带同一套颜色；黄、蓝、粉是 11-26 加的，新放的相纸随机挑一种）。
const FRAMES = new Set(['', 'sage-tape', 'daisy', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape']);
const TAPE_LAYOUTS = new Set(['top', 'top-left', 'top-right', 'sides']);

export type NoteImage = {
  assetId: string; x: number; y: number; width: number; height: number;
  size: number; rot: number; frame: string; tapeLayout: string; tapeCount: number;
  labelDate: string; labelText: string;
};

export type NoteRow = {
  user_id: string;
  note_id: string;
  work_date: string;
  body: string;
  format_version: number;
  content_rev: number;
  sketch_before_review?: number | null;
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
  source_id?: string | null;
  source_date?: string | null;
  source_revision?: number | null;
};

export type NoteView = {
  noteId: string;
  workDate: string;
  body: string;
  plainText: string;
  formatVersion: number;
  contentRev: number;
  rowVersion: number;
  deleted: boolean;
  placement: { x: number; y: number; width: number; height: number; color: string; z: number };
  createdAt: string;
  updatedAt: string;
  source?: { noteId: string; date: string; revision: number };
};

export type NoteAssetRow = {
  user_id: string; asset_id: string; note_id: string | null; work_date: string;
  wall_only: number;
  name: string; mime: string; ext: string; byte_size: number; row_version: number;
  x: number; y: number; width: number; height: number; size: number; rot: number;
  frame: string; tape_layout: string; tape_count: number; label_date: string; label_text: string;
  deleted: number; purged: number; created_at: string; updated_at: string;
};

type AssetFile = { assetId: string; workDate: string; name: string; mime: string; ext: string; data: Buffer };
type AssetInput = AssetFile & { noteId: string | null; image: NoteImage };

export type NoteAssetView = {
  assetId: string; noteId: string | null; workDate: string; name: string; mime: string;
  bytes: number; rowVersion: number; deleted: boolean; url: string;
  placement: Omit<NoteImage, 'assetId'>;
  x: number; y: number; width: number; height: number; size: number; rot: number;
  frame: string; tapeLayout: string; tapeCount: number; labelDate: string; labelText: string;
  createdAt: string; updatedAt: string;
};

export type ApiResult = { status: number; body: unknown; file?: { data: Buffer; mime: string } };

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

/** 第二天的日期键：本机钟可能比主机快一点，次数允许记到明天。 */
function nextDateKey(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
/** 本机标识：桌面端第一次启动时随机生成。 */
const KEY_DEVICE = /^[a-z0-9-]{8,64}$/;
/** 一小时最多记这么多下，防止坏数据。 */
const KEY_COUNT_MAX = 1_000_000;

const clampInt = (value: unknown, [min, max]: readonly [number, number], fallback: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
};

function placementOf(row: Partial<NoteRow>): NoteView['placement'] {
  if (String(row.color) === CLIP_COLOR) {
    return { x: 0, y: clampInt(row.y, LIMITS.y, 0), width: 220, height: 180,
      color: CLIP_COLOR, z: clampInt(row.z, LIMITS.z, 0) };
  }
  const sketch = isSketchColor(row.color);
  const color = NOTE_COLORS.includes(row.color as (typeof NOTE_COLORS)[number])
    || (TAPE_COLORS as readonly string[]).includes(String(row.color))
    || isDrinkColor(row.color)
    || sketch
    ? String(row.color)
    : NOTE_COLORS[0];
  return {
    x: clampInt(row.x, LIMITS.x, 60),
    y: clampInt(row.y, LIMITS.y, 60),
    width: clampInt(row.width, sketch ? SKETCH_LIMITS.width : LIMITS.width, sketch ? 640 : 300),
    height: clampInt(row.height, sketch ? SKETCH_LIMITS.height : LIMITS.height, sketch ? 420 : 270),
    color,
    z: clampInt(row.z, LIMITS.z, 0),
  };
}

type CarryRow = { papers: NoteRow[]; x: number; height: number; clipTail?: number };
// 按日期、上沿排过序。原来靠齐且左右分开的几张才并排，不把不同日期或上下压住的纸拼在一起。
function carryRows(sources: NoteRow[]) {
  const groups: NoteRow[][] = [];
  for (const paper of sources) {
    const group = groups.at(-1);
    if (group && paper.work_date === group[0].work_date && paper.y - group[0].y <= CARRY.gap &&
        group.every(other => other.x + other.width <= paper.x || paper.x + paper.width <= other.x)) {
      group.push(paper);
    } else groups.push([paper]);
  }
  const rows: CarryRow[] = [];
  for (const group of groups) {
    group.sort((a, b) => a.x - b.x);
    // 主机不知道窗口宽度。并排时不超出原排右界，先整排左移，留不下间距再换行。
    const last = group.at(-1)!;
    const right = last.x + last.width;
    let width = 0;
    for (const paper of group) {
      const offset = width + CARRY.gap;
      if (!width || offset + paper.width > right || offset > LIMITS.x[1]) {
        rows.push({ papers: [paper], x: CARRY.x, height: paper.height });
        width = paper.width;
      } else {
        const row = rows.at(-1)!;
        row.papers.push(paper);
        width = offset + paper.width;
        row.x = Math.min(CARRY.x, right - width, LIMITS.x[1] - offset);
        row.height = Math.max(row.height, paper.height);
      }
    }
  }
  return rows;
}

type CarrySlot = Omit<CarryRow, 'papers'> & { y: number; peers: Set<string> };
type Occupied = { top: number; bottom: number; clip?: boolean };

function nextCarryY(occupied: Occupied[], y: number, height: number, clipTail?: number): number | null {
  if (clipTail !== undefined) {
    // 新分区接在已有纸面之后，不能把原有内容划入新分区。空区也要留出落笔的位置。
    y = Math.max(y, CLIP_ROOM);
    for (const item of occupied) y = Math.max(y, Math.ceil(item.bottom + (item.clip ? CLIP_ROOM : CARRY.gap)));
  }
  for (const { top, bottom } of occupied) {
    if (y + height + CARRY.gap <= top) break;
    y = Math.max(y, Math.ceil(bottom + CARRY.gap));
  }
  // 限制的是纸的左上角，不能让 placementOf 把下一张截回已被占用的最后一个位置。
  return y + (clipTail ?? 0) <= LIMITS.y[1] ? y : null;
}

// 与熊 CLI 的 pen-paper.mjs 一样按存储宽度估算相纸备注。备注向下长，旋转中心仍是原图框中心。
function photoCarryBounds(photo: NoteAssetRow) {
  const { width, height, y, rot, size, frame, label_text } = photo;
  const columns = Math.max(1, Math.floor((width - 36) / 14));
  const lines = frame && label_text ? label_text.split('\n').reduce((sum, line) => {
    const units = (line.length + line.replace(/[\x00-\x7f]/g, '').length) / 2;
    return sum + Math.max(1, Math.ceil(units / columns));
  }, 0) : 1;
  const caption = (lines - 1) * 20;
  const angle = rot * Math.PI / 180;
  const half = (width * Math.abs(Math.sin(angle)) + (height + 2 * caption) * Math.abs(Math.cos(angle))) * size / 200;
  const extra = Math.max(0, Math.ceil(half - height / 2));
  return { top: y - extra, bottom: y + height + Math.max(caption, extra) };
}

export function noteView(row: NoteRow): NoteView {
  let plainText = row.body;
  if (row.color === CLIP_COLOR) {
    plainText = '';
  } else if (isSketchColor(row.color)) {
    try {
      const parsed = JSON.parse(row.body);
      const title = typeof parsed?.title === 'string' ? parsed.title.trim() : '';
      plainText = title && title !== '草图纸' ? title : '涂鸦板';
    } catch {
      plainText = '涂鸦板';
    }
  } else if (row.format_version === 2) {
    const decoded = parseNoteBody(row.body, row.format_version);
    if (decoded) plainText = JSON.parse(decoded.body).text;
  }
  return {
    noteId: row.note_id,
    workDate: row.work_date,
    body: row.body,
    plainText,
    formatVersion: row.format_version,
    contentRev: row.content_rev,
    rowVersion: row.row_version,
    deleted: row.deleted === 1,
    placement: placementOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.source_id && row.source_date && row.source_revision ? {
      source: { noteId: row.source_id, date: row.source_date, revision: row.source_revision },
    } : {}),
  };
}

function imageNumber(value: unknown, key: keyof typeof IMAGE_LIMITS): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const [min, max] = IMAGE_LIMITS[key];
  return value >= min && value <= max ? value : null;
}

/** 图片摆放字段只保存数值和有限枚举，不接受 HTML、路径或客户端身份。 */
export function validNoteImage(value: unknown): NoteImage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.assetId !== 'string' || !ID.test(raw.assetId)) return null;
  const out: Partial<NoteImage> = { assetId: raw.assetId };
  for (const key of ['x', 'y', 'width', 'height', 'size', 'rot', 'tapeCount'] as const) {
    const value = raw[key];
    const n = (key === 'tapeCount' && (value === undefined || value === null || value === '')) ? 1 : imageNumber(value, key);
    if (n === null) return null;
    out[key] = n;
  }
  if (typeof raw.frame !== 'string' || !FRAMES.has(raw.frame)) return null;
  if (raw.tapeLayout === undefined || raw.tapeLayout === null || raw.tapeLayout === '') raw.tapeLayout = raw.frame === 'terracotta-tape' ? 'top-right' : 'top';
  if (raw.tapeCount === undefined || raw.tapeCount === null || raw.tapeCount === '') raw.tapeCount = 1;
  if (raw.labelDate === null || raw.labelDate === undefined) raw.labelDate = '';
  if (raw.labelText === null || raw.labelText === undefined) raw.labelText = '';
  if (typeof raw.tapeLayout !== 'string' || !TAPE_LAYOUTS.has(raw.tapeLayout)) return null;
  if (typeof raw.labelDate !== 'string' || raw.labelDate.length > 40 || /[\r\n<>]/.test(raw.labelDate)) return null;
  if (typeof raw.labelText !== 'string' || raw.labelText.length > NOTE_BODY_MAX || /[<>]/.test(raw.labelText)) return null;
  return { ...out, frame: raw.frame, tapeLayout: raw.tapeLayout, labelDate: raw.labelDate, labelText: raw.labelText } as NoteImage;
}

/** 星的编号：几位小写字母和数字。 */
export const STAR_KEY = /^[a-z0-9]{4,16}$/;

/** 便利贴（v2 marks）与涂鸦板（v1 顶层）共用的两个纸面标记：自动带到今天、不加入每日整理。 */
export function noteFlags(row: Pick<NoteRow, 'color' | 'body' | 'format_version'>): { autoCarry: boolean; skipReview: boolean } {
  if (row.color === CLIP_COLOR) {
    return { autoCarry: parseClip(row.body, row.format_version)?.autoCarry === true, skipReview: true };
  }
  if (isDrinkColor(row.color) || (TAPE_COLORS as readonly string[]).includes(row.color)) {
    return { autoCarry: false, skipReview: false };
  }
  try {
    const parsed = JSON.parse(row.body) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { autoCarry: false, skipReview: false };
    if (isSketchColor(row.color)) {
      if (row.format_version !== 1) return { autoCarry: false, skipReview: false };
      return { autoCarry: parsed.autoCarry === true, skipReview: parsed.skipReview === true };
    }
    if (row.format_version === 2 && parsed.marks && typeof parsed.marks === 'object' && !Array.isArray(parsed.marks)) {
      const marks = parsed.marks as Record<string, unknown>;
      return { autoCarry: marks.autoCarry === true, skipReview: marks.skipReview === true };
    }
  } catch { /* 非法 JSON 按无标记处理 */ }
  return { autoCarry: false, skipReview: false };
}

function validMarks(value: unknown, text: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const marks = value as Record<string, unknown>;
  if (Object.keys(marks).some((k) => !['v', 'hl', 'fold', 'pri', 'star', 'starNote', 'autoCarry', 'skipReview', 'copySign'].includes(k)) || marks.v !== 1) return false;
  if (marks.autoCarry !== undefined && marks.autoCarry !== true) return false;
  if (marks.skipReview !== undefined && marks.skipReview !== true) return false;
  // 复制签只能保存短标签，不接受另存的复制内容、控制字符或空标签。
  const sign = marks.copySign;
  if (sign !== undefined && (typeof sign !== 'string' || !sign || sign.length > 20 ||
    sign.trim() !== sign || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(sign))) return false;
  if (!marks.hl || typeof marks.hl !== 'object' || Array.isArray(marks.hl)) return false;
  const hl = marks.hl as Record<string, unknown>;
  const lines = text.split('\n');
  // 收起要点的勾选行：行号列表，可以没有。
  if (marks.fold !== undefined) {
    const rows = marks.fold;
    if (!Array.isArray(rows) || rows.length > 5_000) return false;
    if (rows.some((n) => !Number.isInteger(n) || n < 0 || n >= lines.length) || new Set(rows).size !== rows.length) return false;
  }
  // 急急急（用户 11-25）：没完成的方框行，行号列表，可以没有。只是纸上的颜色，整理不用它。
  if (marks.pri !== undefined) {
    const rows = marks.pri;
    if (!Array.isArray(rows) || rows.length > 5_000) return false;
    if (rows.some((n) => !Number.isInteger(n) || n < 0 || n >= lines.length) || new Set(rows).size !== rows.length) return false;
  }
  // 打星：每颗星一个短编号。一行的星 { 行号: 编号 }，整张的星就是一个编号；没打就不写。
  // 编号认「这一颗星」：寄过的不再寄，取消再打上是新编号（见 kb.ts）。
  if (marks.star !== undefined) {
    const star = marks.star;
    if (!star || typeof star !== 'object' || Array.isArray(star) || Object.keys(star).length > 5_000) return false;
    for (const [line, key] of Object.entries(star as Record<string, unknown>)) {
      if (!/^(0|[1-9]\d{0,4})$/.test(line) || Number(line) >= lines.length || !STAR_KEY.test(String(key)) || typeof key !== 'string') return false;
    }
  }
  if (marks.starNote !== undefined && (typeof marks.starNote !== 'string' || !STAR_KEY.test(marks.starNote))) return false;
  if (Object.keys(hl).length > 5_000) return false;
  for (const [key, rawRanges] of Object.entries(hl)) {
    if (!/^(0|[1-9]\d{0,4})$/.test(key) || Number(key) >= lines.length || !Array.isArray(rawRanges) || rawRanges.length > 1_000) return false;
    for (const range of rawRanges) {
      if (!Array.isArray(range) || range.length !== 2) return false;
      const [start, end] = range;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > lines[Number(key)].length) return false;
    }
  }
  return true;
}

export function parseNoteBody(value: unknown, formatVersion: number): { body: string; images: NoteImage[] } | null {
  if (typeof value !== 'string' || value.length > NOTE_BODY_MAX) return null;
  if (formatVersion === 1) return { body: value, images: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  if (Object.keys(raw).some((k) => !['version', 'text', 'marks', 'images'].includes(k))) return null;
  if (raw.version !== 2 || typeof raw.text !== 'string' || raw.text.length > NOTE_TEXT_MAX || !validMarks(raw.marks, raw.text)) return null;
  if (!Array.isArray(raw.images) || raw.images.length > NOTE_IMAGE_MAX) return null;
  const images: NoteImage[] = [];
  const ids = new Set<string>();
  for (const item of raw.images) {
    const image = validNoteImage(item);
    if (!image || ids.has(image.assetId)) return null;
    if (Object.keys(item as object).some((k) => !Object.keys(image).includes(k))) return null;
    ids.add(image.assetId);
    images.push(image);
  }
  return { body: value, images };
}

type SketchSheet = {
  kind: string; v: number; starNote?: string;
  shapes: { id: string; kind: string; assetId?: string }[];
  edges: Record<string, unknown>[];
};
type SketchContent = { sheet: SketchSheet | null; images: { id: string; assetId: string }[]; stickers: Sticker[] };
type SketchMoveReceipt = { ok: true; opId: string; note: NoteView; asset: NoteAssetView };
type StickerReceipt = { ok: true; opId: string; workDate: string; id: string; baseVersion: number; sticker: BoardSticker | null; note?: NoteView };
type StickerDeletion = {
  ok: true; ownerId: string; art: string; name: string; version: string; boardCount: number; sketchCount: number;
  dates: string[]; sketches: { id: string; day: string; rev: number; count: number }[];
  deleted: boolean; opId: string;
};

// 只松开这枚贴纸牵住的端点，保留连线、标注和另一端。手绘连线可能没有记录原落点。
function detachArt(sheet: SketchSheet, matches: Sticker[]) {
  const removed = new Map(matches.map(s => [s.id, s]));
  sheet.shapes = sheet.shapes.filter(s => !removed.has(s.id));
  for (const edge of sheet.edges) {
    for (const end of ['from', 'to']) {
      const s = removed.get(edge[end + 'Id'] as string);
      if (!s) continue;
      edge[end + 'Id'] = null;
      edge[end + 'Pos'] = { x: s.x + s.w / 2, y: s.y + s.h / 2 };
    }
  }
  return JSON.stringify(sheet);
}

// 只在白色涂鸦板上读图形。不要混进旧便利贴的 images，后者还会被迁到画板和送去每日整理。
function parseSketchContent(body: string): SketchContent | null {
  let sheet;
  try { sheet = JSON.parse(body); } catch { return { sheet: null, images: [], stickers: [] }; }
  if (sheet?.starNote !== undefined && (sheet.kind !== 'sketch' || sheet.v !== 1 ||
      typeof sheet.starNote !== 'string' || !STAR_KEY.test(sheet.starNote))) return null;
  const images = [];
  const stickers: Sticker[] = [];
  if (Array.isArray(sheet?.shapes)) {
    const ids = new Set<string>(), stickerIds = new Set<string>();
    for (const shape of sheet.shapes) {
      if (stickerIds.has(shape?.id)) return null;
      if (shape?.kind === 'sticker') {
        if (!validSticker(shape) || ids.has(shape.id)) return null;
        stickers.push(shape);
        stickerIds.add(shape.id);
      }
      ids.add(shape?.id);
      if (shape?.kind !== 'image') continue;
      // 原图只放在 note_assets，正文不接收路径、网址、内嵌数据或相框。
      if (Object.keys(shape).some(key => !['kind', 'id', 'assetId', 'x', 'y', 'w', 'h', 'seed'].includes(key))
        || typeof shape.assetId !== 'string' || !ID.test(shape.assetId)
        || typeof shape.id !== 'string' || !shape.id || shape.id.length > 80
        || ![shape.x, shape.y, shape.w, shape.h].every(Number.isFinite) || shape.w <= 0 || shape.h <= 0
        || (shape.seed !== undefined && !Number.isFinite(shape.seed))) return null;
      images.push(shape);
    }
  }
  return { sheet, images, stickers };
}

// 图片按原件、贴纸按实例移动。拖入只追加一个图形，拖出只松开对应的连线端点。
function validSketchMove(original: SketchContent, body: string, target: string | Sticker, toBoard: boolean): boolean {
  const before = original.sheet;
  const after = parseSketchContent(body)?.sheet;
  if (before?.kind !== 'sketch' || before.v !== 1 || !Array.isArray(before.shapes) || !Array.isArray(before.edges)
      || !Array.isArray(after?.shapes) || !Array.isArray(after.edges)) return false;
  const matches = (s: SketchSheet['shapes'][number]) => typeof target === 'string'
    ? s?.kind === 'image' && s.assetId === target : s?.kind === 'sticker' && s.id === target.id;
  const moving = before.shapes.filter(matches);
  const ids = new Set(moving.map(s => s.id));
  if (typeof target !== 'string') {
    const shape = toBoard ? moving[0] : after.shapes.at(-1);
    if (!validSticker(shape) || !isDeepStrictEqual(shape, { ...target, x: shape.x, y: shape.y })) return false;
  }
  if (!toBoard) {
    const added = after.shapes.at(-1);
    if (ids.size || !added || !matches(added) || before.shapes.some(s => s?.id === added.id)
        || before.edges.some(e => e?.fromId === added.id || e?.toId === added.id)) return false;
    before.shapes.push(added);
  } else {
    if (!ids.size || before.edges.length !== after.edges.length) return false;
    before.shapes = before.shapes.filter(s => !matches(s));
    if (before.shapes.some(s => ids.has(s?.id))) return false;
    for (const [index, edge] of before.edges.entries()) {
      for (const [end, pos] of [['fromId', 'fromPos'], ['toId', 'toPos']] as const) {
        const id = edge?.[end];
        if (typeof id !== 'string' || !ids.has(id)) continue;
        const point = after.edges[index]?.[pos] as { x?: unknown; y?: unknown } | undefined;
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
        edge[end] = null;
        edge[pos] = { x: point.x, y: point.y };
      }
    }
  }
  return isDeepStrictEqual(before, after);
}

function imageSignatureMatches(data: Buffer, mime: string): boolean {
  if (mime === 'image/png') return data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg') return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mime === 'image/gif') return data.length >= 6 && ['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6));
  return data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
}

function decodeAssetBase64(raw: unknown, mime: string): Buffer | null {
  if (typeof raw !== 'string' || raw.length > NOTE_ASSET_ENCODED_MAX) return null;
  const dataPrefix = /^data:([^;,]+);base64,/.exec(raw);
  if (dataPrefix && dataPrefix[1] !== mime) return null;
  const encoded = (dataPrefix ? raw.slice(dataPrefix[0].length) : raw).replace(/[\r\n]/g, '');
  if (!encoded || encoded.length % 4 !== 0 || !BASE64.test(encoded) || /=/.test(encoded.slice(0, -2))) return null;
  const data = Buffer.from(encoded, 'base64');
  return data.toString('base64') === encoded ? data : null;
}

export function decodeNoteAsset(raw: unknown, mime: unknown): { data: Buffer; mime: string; ext: string } | null {
  if (typeof mime !== 'string' || !Object.hasOwn(IMAGE_MIMES, mime)) return null;
  const data = Buffer.isBuffer(raw) ? raw : decodeAssetBase64(raw, mime);
  if (!data?.length || data.length > NOTE_ASSET_MAX || !imageSignatureMatches(data, mime)) return null;
  return { data, ...IMAGE_MIMES[mime] };
}

function validAssetName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 160 && !/[<>\\\/?%]/.test(value) && !value.includes('..');
}

export function noteAssetView(row: NoteAssetRow): NoteAssetView {
  return {
    assetId: row.asset_id, noteId: row.note_id, workDate: row.work_date, name: row.name,
    mime: row.mime, bytes: Number(row.byte_size), rowVersion: row.row_version, deleted: row.deleted === 1,
    url: `/api/notes/asset?id=${encodeURIComponent(row.asset_id)}`,
    placement: {
      x: row.x, y: row.y, width: row.width, height: row.height, size: row.size, rot: row.rot,
      frame: row.frame, tapeLayout: row.tape_layout, tapeCount: row.tape_count, labelDate: row.label_date, labelText: row.label_text,
    },
    x: row.x, y: row.y, width: row.width, height: row.height, size: row.size, rot: row.rot,
    frame: row.frame, tapeLayout: row.tape_layout, tapeCount: row.tape_count,
    labelDate: row.label_date, labelText: row.label_text, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/**
 * 便利贴表。所有写操作都在一个事务里同时落正文、修订、行版本和操作回执，
 * 保证“客户端重试”与“重复提交”不会各写一半。
 */
const NOTES_WITH_SOURCE = `SELECT n.*, r.source_id, r.source_date, r.source_revision FROM notes n
  LEFT JOIN note_reuses r ON r.user_id = n.user_id AND r.note_id = n.note_id`;

export class NoteStore {
  db: DatabaseSync;
  readonly assetsRoot: string | null;
  readonly stickers: StickerStore;
  // 个人单机版用接收时的本机版本区分外机成品与此后自己动过的纸。
  fromFolder?: (user: string, kind: 'note' | 'photo', id: string, revision: number) => boolean;

  constructor(db: DatabaseSync, assetsRoot?: string) {
    this.db = db;
    this.stickers = new StickerStore(db);
    this.assetsRoot = assetsRoot ?? null;
    recoverPhotoPurges(this);
    this.moveInlineImagesToBoard();
  }

  /**
   * 普通便利贴里的相纸只在画板上（0.3 起）。启动时把没撕掉的 v2 贴正文里的图拿出来：
   * 图片记录改归画板，摆到画板上这张贴的右边，从上往下排；备注、相框、大小沿用贴里那份；正文去掉 images，记一次修订。
   * 撕掉的贴不动（拼回来以后下次启动再挪）；正文里已经没有图的贴不动，重复跑没有影响。
   */
  private moveInlineImagesToBoard(): void {
    // 正文在 JS 里解析：坏 JSON 跳过，不让一张坏贴拦住主机启动。
    const rows = (this.db.prepare(
      `SELECT * FROM notes WHERE format_version = 2 AND deleted = 0 AND body LIKE '%"assetId"%' ORDER BY created_at ASC, note_id ASC`,
    ).all() as unknown as NoteRow[]).flatMap((row) => {
      try {
        const body = JSON.parse(row.body) as { images?: unknown } & Record<string, unknown>;
        return Array.isArray(body.images) && body.images.length ? [{ row, body: body as { images: unknown[] } & Record<string, unknown> }] : [];
      } catch { return []; }
    });
    if (!rows.length) return;
    const place = this.db.prepare(
      `UPDATE note_assets SET note_id = NULL, x = ?, y = ?, width = ?, height = ?, size = ?, rot = ?, frame = ?,
         tape_layout = ?, tape_count = ?, label_date = ?, label_text = ?, row_version = row_version + 1, updated_at = ?
       WHERE user_id = ? AND asset_id = ? AND work_date = ? AND wall_only = 0 AND purged = 0 AND (note_id IS NULL OR note_id = ?)`,
    );
    const ts = this.now();
    this.tx(() => {
      for (const { row, body } of rows) {
        let y = row.y;
        for (const raw of body.images) {
          const image = validNoteImage(raw);
          if (!image) continue;
          const width = Math.max(80, Math.round(image.width));
          const height = Math.max(80, Math.round(image.height));
          place.run(row.x + row.width + 16, y, width, height, image.size, image.rot, image.frame,
            image.tapeLayout, image.tapeCount, image.labelDate, image.labelText, ts,
            row.user_id, image.assetId, row.work_date, row.note_id);
          y += height + 16;
        }
        const next = JSON.stringify({ ...body, images: [] });
        const rev = row.content_rev + 1;
        this.db.prepare(
          `UPDATE notes SET body = ?, content_rev = ?, row_version = row_version + 1, updated_at = ?
           WHERE user_id = ? AND note_id = ? AND content_rev = ?`,
        ).run(next, rev, ts, row.user_id, row.note_id, row.content_rev);
        this.db.prepare('INSERT INTO note_revisions (user_id, note_id, rev, body, format_version, created_at) VALUES (?, ?, ?, ?, 2, ?)')
          .run(row.user_id, row.note_id, rev, next, ts);
      }
    });
  }

  private autoCarryLocks = new Map<string, Promise<void>>();

  private now(): string {
    return new Date().toISOString();
  }

  get(userId: string, noteId: string): NoteRow | null {
    return (
      (this.db.prepare(`${NOTES_WITH_SOURCE} WHERE n.user_id = ? AND n.note_id = ?`).get(userId, noteId) as
        | NoteRow
        | undefined) ?? null
    );
  }

  /** 「带到今天」和自动接力会换编号。只沿本账号的复制记录追溯，原贴撕掉后仍保留保护。 */
  isWorkNote(user: string, id: string): boolean {
    if (id.startsWith('wj-')) return true;
    return !!this.db.prepare(`WITH RECURSIVE sources(id) AS (
      SELECT source_id FROM note_reuses WHERE user_id = ? AND note_id = ?
      UNION
      SELECT r.source_id FROM note_reuses r JOIN sources s ON r.note_id = s.id WHERE r.user_id = ?
    ) SELECT 1 FROM sources WHERE id GLOB 'wj-*' LIMIT 1`).get(user, id, user);
  }

  listByDate(userId: string, date: string): NoteRow[] {
    return this.db
      .prepare(
        `${NOTES_WITH_SOURCE}
         WHERE n.user_id = ? AND n.work_date = ? AND n.deleted = 0
         ORDER BY n.z ASC, n.created_at ASC, n.note_id ASC`,
      )
      .all(userId, date) as NoteRow[];
  }

  /** 只给同账号的旧缓存提供删除依据，不传已删正文或相纸内容。 */
  deletionsByDate(userId: string, date: string) {
    return {
      notes: this.db.prepare(
        'SELECT note_id AS noteId, row_version AS rowVersion FROM notes WHERE user_id = ? AND work_date = ? AND deleted = 1',
      ).all(userId, date),
      assets: this.db.prepare(
        'SELECT asset_id AS assetId, row_version AS rowVersion, purged FROM note_assets WHERE user_id = ? AND work_date = ? AND wall_only = 0 AND deleted = 1 AND purged <> 2',
      ).all(userId, date).map(({ purged, ...marker }) => purged ? { ...marker, purged: true } : marker),
    };
  }

  /** 有正文或独立图片的日子；仅有图片也必须能回看。 */
  historyDates(userId: string): Array<{ date: string; count: number }> {
    const rows = this.db
      .prepare(
        `WITH entries AS (
           SELECT work_date AS date, 1 AS present, 1 AS weight FROM notes
           WHERE user_id = ? AND deleted = 0 AND color <> ? AND (
             (format_version = 1 AND length(trim(body)) > 0)
             OR (format_version = 2 AND json_valid(body) AND (
               length(trim(json_extract(body, '$.text'))) > 0 OR json_array_length(body, '$.images') > 0
             ))
           )
           UNION ALL
           SELECT work_date AS date, 1 AS present, 1 AS weight FROM note_assets
           WHERE user_id = ? AND note_id IS NULL AND wall_only = 0 AND deleted = 0
         )
         SELECT date, SUM(weight) AS count FROM entries GROUP BY date ORDER BY date DESC`,
      )
      .all(userId, CLIP_COLOR, userId) as Array<{ date: string; count: number }>;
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

  tx<T>(fn: () => T): T {
    // 首日纸张与贴纸共用一个同步事务，任一失败由外层整体回滚。
    if (this.db.isTransaction) return fn();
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

  /** 图章与回执同一事务：补传已成功但回包丢失时，不用旧图章盖掉另一端的新选择。 */
  setDayMeta(userId: string, stamp: { date: string; weather: string; mood: string }, opId?: string) {
    return this.tx(() => {
      this.db.prepare(`INSERT INTO note_day_meta (user_id, work_date, weather, mood, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, work_date) DO UPDATE SET weather = excluded.weather, mood = excluded.mood, updated_at = excluded.updated_at`)
        .run(userId, stamp.date, stamp.weather, stamp.mood, this.now());
      if (opId) this.saveOp(userId, opId, 'day-meta', stamp.date, stamp);
      return stamp;
    });
  }

  uploadSticker(userId: string, opId: string, name: string, file: { mime: string; data: Buffer }) {
    return this.tx(() => {
      const prior = this.getOp(userId, opId) as { ok: true; opId: string; art: string; name: string; mime: string } | null;
      if (prior) {
        if (prior.name !== name || prior.mime !== file.mime || !this.stickers.read(userId, prior.art)?.data.equals(file.data)) return null;
        return prior;
      }
      const result = { ok: true as const, opId, ...this.stickers.upload(userId, name, file, this.now()) };
      this.saveOp(userId, opId, 'sticker.upload', result.art, result);
      return result;
    });
  }

  // 预览和执行使用同一次全日期扫描。预览只带范围和版本，执行时在事务里重算，不接受外部传入的板内容。
  deleteStickerArt(userId: string, opId: string, art: string, expected?: string) {
    return this.tx(() => {
      const prior = this.getOp(userId, opId) as StickerDeletion | null;
      const receipt = (result: StickerDeletion) => ({
        ...result, notes: result.sketches.map(s => noteView(this.get(userId, s.id)!)),
      });
      if (prior) return prior.deleted === true && prior.ownerId === userId && prior.art === art && prior.version === expected
        ? receipt(prior) : null;
      const target = this.stickers.deletionTargets(userId, art);
      if (!target) return null;
      const { name, placements } = target;
      const changes: { row: NoteRow; body: string; count: number }[] = [];
      // 撕掉后仍可拼回的板也要处理，防止恢复时引用已删除的图案。
      for (const row of this.db.prepare(`SELECT * FROM notes WHERE user_id = ? AND color = ?
        ORDER BY work_date, note_id`).iterate(userId, SKETCH_COLOR) as Iterable<NoteRow>) {
        const parsed = parseSketchContent(row.body);
        if (!parsed) return null;
        const matches = parsed.stickers.filter(s => s.art === art);
        if (!matches.length) continue;
        if (!parsed.sheet || !Array.isArray(parsed.sheet.edges) || row.format_version !== 1) return null;
        changes.push({ row, body: detachArt(parsed.sheet, matches), count: matches.length });
      }
      const sketches = changes.map(({ row, count }) => ({ id: row.note_id, day: row.work_date, rev: row.content_rev, count }));
      const version = createHash('sha256').update(JSON.stringify([userId, art, name, placements, sketches,
        changes.map(c => c.row.row_version)])).digest('hex');
      const result: StickerDeletion = { ok: true, ownerId: userId, opId, art, name, version, sketches, boardCount: placements.length,
        sketchCount: sketches.reduce((n, s) => n + s.count, 0), deleted: expected !== undefined,
        dates: [...new Set([...placements, ...sketches].map(p => p.day))].sort() };
      if (expected === undefined) return result;
      if (expected !== version) return null;
      const ts = this.now();
      for (const { row, body } of changes) this.writeRevision(row, body, 1, ts);
      this.stickers.deleteArt(userId, art, placements.length, ts);
      this.saveOp(userId, opId, 'sticker.delete', art, result);
      return receipt(result);
    });
  }

  /** 画板移入纸面或移回画板时，贴纸行、纸面正文、修订和回执一起生效。 */
  changeSticker(userId: string, today: string, input: StickerChange): StickerReceipt
    | { error: 'operation' | 'day' | 'conflict' | 'missing' | 'invalid' } {
    const { opId, id, workDate, baseVersion, sticker, move } = input;
    if (!validStickerChange(input)) return { error: 'invalid' };
    return this.tx(() => {
      const prior = this.getOp(userId, opId) as StickerReceipt | null;
      if (prior) {
        const saved = move?.toBoard === false || !sticker ? null : { ...sticker, version: prior.sticker?.version };
        if (prior.id !== id || prior.workDate !== workDate || prior.baseVersion !== baseVersion
            || !isDeepStrictEqual(prior.sticker, saved) || prior.note?.noteId !== move?.noteId
            || prior.note?.body !== move?.body || (move && prior.note?.contentRev !== move.baseRev + 1)) return { error: 'operation' };
        return prior;
      }
      if (workDate !== today) return { error: 'day' };
      if (sticker && !this.stickers.owns(userId, sticker.art)) return { error: 'invalid' };
      const current = this.stickers.get(userId, workDate, id);
      if ((current?.version ?? 0) !== baseVersion) return { error: 'conflict' };
      const ts = this.now();
      let note: NoteView | undefined;
      if (move && sticker) {
        if (!move.toBoard && !isDeepStrictEqual(current, { ...sticker, version: baseVersion })) return { error: 'conflict' };
        const row = this.get(userId, move.noteId);
        if (!row || row.deleted || !isSketchColor(row.color) || row.format_version !== 1) return { error: 'missing' };
        if (row.work_date !== today) return { error: 'day' };
        if (row.content_rev !== move.baseRev) return { error: 'conflict' };
        const sketch = parseSketchContent(row.body);
        if (!sketch || !this.ownsSketchContent(userId, row.note_id, today, sketch)
            || !validSketchMove(sketch, move.body, sticker, move.toBoard)) return { error: 'invalid' };
        note = this.writeRevision(row, move.body, 1, ts);
      }
      const placed = this.stickers.write(userId, input, ts);
      const result = { ok: true as const, opId, workDate, id, baseVersion, sticker: placed, ...(note && { note }) };
      this.saveOp(userId, opId, move ? 'sticker.move' : 'sticker.place', move?.noteId ?? id, result);
      return result;
    });
  }

  private ownsSketchContent(userId: string, noteId: string, workDate: string, sketch: SketchContent): boolean {
    for (const art of new Set(sketch.stickers.map(s => s.art))) {
      if (!this.stickers.owns(userId, art)) return false;
    }
    for (const id of new Set(sketch.images.map(image => image.assetId))) {
      const asset = this.getBoardAsset(userId, id);
      if (!asset || asset.deleted || asset.purged || asset.note_id !== noteId || asset.work_date !== workDate) return false;
    }
    return true;
  }

  private validImageReferences(userId: string, color: string, workDate: string, input: {
    noteId: string; body: string; formatVersion: number; imageAssetIds?: string[];
  }): boolean {
    if (isSketchColor(color)) {
      if (input.formatVersion !== 1) return false;
      const sketch = parseSketchContent(input.body);
      return !!sketch && this.ownsSketchContent(userId, input.noteId, workDate, sketch);
    }
    // 旧便利贴仍允许引用已经挪到画板的相纸。
    for (const id of input.imageAssetIds ?? []) {
      const asset = this.getBoardAsset(userId, id);
      if (!asset || asset.deleted || asset.purged || (asset.note_id !== null && asset.note_id !== input.noteId)) return false;
    }
    return true;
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
      imageAssetIds?: string[];
      reuse?: { source: NoteRow; assets: Array<{ original: NoteAssetRow; id: string }> };
    },
  ): { created: boolean; note: NoteView } | { error: 'images' | 'source' | 'clip' } {
    const existing = this.get(userId, input.noteId);
    if (existing) return { created: false, note: noteView(existing) };
    const ts = this.now();
    const place = placementOf(input.placement);
    if (place.color === CLIP_COLOR && (input.noteId.startsWith('daily-plan-') ||
        !parseClip(input.body, input.formatVersion))) return { error: 'clip' };
    return this.tx(() => {
      if (input.reuse) {
        const { source, assets } = input.reuse;
        const current = this.get(userId, source.note_id);
        if (!current || current.deleted || current.content_rev !== source.content_rev) return { error: 'source' };
        for (const { original } of assets) {
          const asset = this.getBoardAsset(userId, original.asset_id);
          if (!asset || asset.deleted || asset.row_version !== original.row_version) return { error: 'images' };
        }
      } else if (!this.validImageReferences(userId, place.color, input.workDate, input)) {
        return { error: 'images' };
      }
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
      if (input.reuse) {
        const { source, assets } = input.reuse;
        this.db.prepare('INSERT INTO note_reuses VALUES (?, ?, ?, ?, ?)')
          .run(userId, input.noteId, source.note_id, source.work_date, source.content_rev);
        const insertAsset = this.db.prepare(`
          INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size,
            row_version, x, y, width, height, size, rot, frame, tape_layout, tape_count, label_date, label_text,
            deleted, created_at, updated_at)
          SELECT user_id, ?, ?, ?, name, mime, ext, byte_size, 1, x, y, width, height, size, rot,
            frame, tape_layout, tape_count, label_date, label_text, 0, ?, ?
          FROM note_assets WHERE user_id = ? AND asset_id = ?`);
        for (const { original, id } of assets) {
          insertAsset.run(id, input.noteId, input.workDate, ts, ts, userId, original.asset_id);
        }
      }
      const note = noteView(this.get(userId, input.noteId)!);
      this.saveOp(userId, input.opId, 'create', input.noteId, { ok: true, opId: input.opId, created: true, note });
      return { created: true, note };
    });
  }

  // 用整行避让，已有纸张即使在窄窗中被挪到左侧也不挡新纸。只跳过本批已靠左放好的同排副本。
  private carryBounds(userId: string, date: string, slot?: CarrySlot) {
    const papers = this.db.prepare('SELECT note_id, x, y, width, height, color FROM notes WHERE user_id = ? AND work_date = ? AND deleted = 0')
      .all(userId, date) as Pick<NoteRow, 'note_id' | 'x' | 'y' | 'width' | 'height' | 'color'>[];
    const occupied: Occupied[] = papers
      .filter(r => !(slot?.peers.has(r.note_id) && r.y === slot.y && r.x + r.width + CARRY.gap <= slot.x))
      .map(r => {
        const height = r.color === CLIP_COLOR ? CLIP_BAND : isDrinkColor(r.color) ? DRINK_HEIGHT :
          (TAPE_COLORS as readonly string[]).includes(r.color) ? TAPE_HEIGHT : r.height;
        return { top: r.y, bottom: r.y + height, clip: r.color === CLIP_COLOR };
      });
    for (const s of this.stickers.day(userId, date).stickers) occupied.push({ top: s.y, bottom: s.y + s.h });
    // 只取独立相纸。板内图片的位置是板内坐标，随板一起避让。
    for (const photo of this.listAssetsByDate(userId, date)) occupied.push(photoCarryBounds(photo));
    return occupied.sort((a, b) => a.top - b.top);
  }

  private sectionRows(userId: string, sources: NoteRow[]) {
    const sections = sources.filter(row => row.color === CLIP_COLOR);
    if (!sections.length) return carryRows(sources);
    // 归属取原纸上沿最近的一枚，包括未钉的夹子。未带走的分区内，单独钉住的纸回到自由区。
    const boundaries = this.db.prepare(`SELECT note_id, y FROM notes
      WHERE user_id = ? AND work_date = ? AND deleted = 0 AND color = ? ORDER BY y, x, z, created_at, note_id`);
    const dates = new Set(sections.map(clip => clip.work_date));
    const groups = new Map(sections.map(clip => [clip.note_id, [] as NoteRow[]]));
    const free: NoteRow[] = [];
    let date = '';
    let markers: { note_id: string; y: number }[] = [];
    let index = -1;
    for (const source of sources) {
      if (source.color === CLIP_COLOR) continue;
      if (date !== source.work_date) {
        date = source.work_date;
        markers = dates.has(date) ? boundaries.all(userId, date, CLIP_COLOR) as typeof markers : [];
        index = -1;
      }
      while (index + 1 < markers.length && markers[index + 1].y <= source.y) index++;
      (groups.get(markers[index]?.note_id) ?? free).push(source);
    }
    const rows = carryRows(free);
    for (const clip of sections) {
      const content = carryRows(groups.get(clip.note_id)!);
      // 整区预留到最后一排的上沿，长板下沿可继续延伸。空间不足时不单带夹子，避免重试时纸回到自由区。
      let clipTail = 0, height = CLIP_BAND;
      for (const row of content) {
        clipTail += height + CARRY.gap;
        height = row.height;
      }
      rows.push({ papers: [clip], x: 0, height: CLIP_BAND, clipTail }, ...content);
    }
    return rows;
  }

  private autoCarryStart(userId: string, date: string, rows: CarryRow[], waterY?: number) {
    // 只认本机明确要恢复的顶部水条。今天已摆或撕掉都不用再留位，不凭历史水条推断。
    if (!rows.length || waterY === undefined || !Number.isInteger(waterY) || waterY < 0 || waterY > DRINK_HEIGHT ||
        this.db.prepare('SELECT 1 FROM notes WHERE user_id = ? AND work_date = ? AND color = ? LIMIT 1')
          .get(userId, date, WATER_COLOR)) return CARRY.y;
    // 先用同一套避让规则试排，给水条留位会挤掉后面的纸时，整批仍从原起点开始。
    const start = Math.max(CARRY.y, waterY + DRINK_HEIGHT + CARRY.gap);
    const occupied = this.carryBounds(userId, date);
    let y = start;
    let nextClip = CLIP_ROOM;
    for (const row of rows) {
      const clip = row.clipTail !== undefined;
      const top = nextCarryY(occupied, clip ? Math.max(y, nextClip) : y, row.height, row.clipTail);
      if (top === null) return CARRY.y;
      if (clip) nextClip = top + CLIP_BAND + CLIP_ROOM;
      y = top + row.height + CARRY.gap;
    }
    return start;
  }

  async reuse(userId: string, input: {
    opId: string; noteId: string; sourceId: string; revision: number; workDate: string; today: () => string; autoCarry?: boolean;
  }, slot?: CarrySlot): Promise<{ created: boolean; note: NoteView } | { error: 'images' | 'source' | 'day' | 'space' }> {
    const existing = this.get(userId, input.noteId);
    if (existing) return existing.source_id === input.sourceId && existing.source_revision === input.revision
      ? { created: false, note: noteView(existing) } : { error: 'source' };
    const source = this.get(userId, input.sourceId);
    if (!source || source.deleted || source.work_date >= input.workDate || source.content_rev !== input.revision) return { error: 'source' };
    const clip = source.color === CLIP_COLOR;
    if (clip && !input.autoCarry) return { error: 'source' };
    const body = parseNoteBody(source.body, source.format_version);
    if (!body) return { error: 'source' };
    const sketch = isSketchColor(source.color) && source.format_version === 1 ? parseSketchContent(source.body) : undefined;
    if (sketch === null || (sketch && !this.ownsSketchContent(userId, source.note_id, source.work_date, sketch))) return { error: 'images' };
    const assets: NonNullable<Parameters<NoteStore['create']>[1]['reuse']>['assets'] = [];
    const ids = new Map<string, string>();
    const files: string[] = [];
    let committed = false;
    try {
      for (const image of sketch?.images ?? body.images) {
        if (ids.has(image.assetId)) continue;
        const original = this.getBoardAsset(userId, image.assetId);
        if (!original || original.deleted || original.purged) return { error: 'images' };
        if (sketch && (original.note_id !== source.note_id || original.work_date !== source.work_date)) return { error: 'images' };
        const id = randomUUID();
        const from = this.assetPath(original);
        const destination = this.assetPath({ ...original, asset_id: id });
        if (!from || !destination) return { error: 'images' };
        await copyFile(from, destination, constants.COPYFILE_EXCL);
        files.push(destination);
        ids.set(image.assetId, id);
        assets.push({ original, id });
      }
      if (input.today() !== input.workDate) return { error: 'day' };
      const sourcePlace = placementOf(source);
      // 复制附件可能耗时，等原图就绪再看今天的空位，之后同步写入。
      const y = nextCarryY(this.carryBounds(userId, input.workDate, slot), slot?.y ?? CARRY.y,
        clip ? CLIP_BAND : Math.max(sourcePlace.height, slot?.height ?? 0), clip ? slot?.clipTail ?? 0 : undefined);
      if (y === null) return { error: 'space' };
      const placement = { ...sourcePlace, x: slot?.x ?? CARRY.x, y, z: input.autoCarry ? sourcePlace.z : 0 };
      let copiedBody = body.body;
      if (source.format_version === 2) {
        const parsed = JSON.parse(body.body) as { marks?: Record<string, unknown>; [key: string]: unknown };
        // 手动「带到今天」不继承自动接力，但保留「不加入整理」；自动带入则保留 autoCarry 形成持续接力。
        const marks = parsed.marks && typeof parsed.marks === 'object' && !Array.isArray(parsed.marks) ? { ...parsed.marks } : parsed.marks;
        if (!input.autoCarry && marks && 'autoCarry' in marks) delete marks.autoCarry;
        copiedBody = JSON.stringify({
          ...parsed,
          ...(marks ? { marks } : {}),
          images: body.images.map(image => ({ ...image, assetId: ids.get(image.assetId)! })),
        });
      } else if (sketch && sketch.sheet) {
        const stripped = !input.autoCarry && 'autoCarry' in sketch.sheet;
        if (stripped) delete (sketch.sheet as Record<string, unknown>).autoCarry;
        // 星属于原板。自动接力和手动带到今天都留下原星，副本可以单独再加星。
        if (sketch.images.length || stripped || sketch.sheet.starNote) {
          delete sketch.sheet.starNote;
          // 只改引用，保留图形编号、连线、文字、笔迹。同一张图出现多次也只复制一份原件。
          for (const image of sketch.images) image.assetId = ids.get(image.assetId)!;
          copiedBody = JSON.stringify(sketch.sheet);
        }
      }
      if (!parseNoteBody(copiedBody, source.format_version)) return { error: 'images' };
      const result = this.create(userId, {
        ...input, body: copiedBody, formatVersion: source.format_version,
        placement, reuse: { source, assets },
      });
      committed = 'created' in result && result.created;
      if ('error' in result) return { error: result.error === 'clip' ? 'source' : result.error };
      return result;
    } finally {
      if (!committed) await Promise.all(files.map(file => rm(file, { force: true }).catch(() => undefined)));
    }
  }

  /**
   * 幂等自动带入：将之前日期中仍开着 autoCarry 且尚未往后接力过的便利贴与涂鸦板复制到今天。
   * 通过 note_reuses 判断是否已接力：一旦往后带过一次，即使当天副本被取消标记或撕掉，也不会再从旧日子复活。
   */
  async ensureAutoCarried(userId: string, today: string, waterY?: number): Promise<void> {
    const key = `${userId}:${today}`;
    const inflight = this.autoCarryLocks.get(key);
    if (inflight) return inflight;
    const job = this.runAutoCarry(userId, today, waterY).finally(() => {
      if (this.autoCarryLocks.get(key) === job) this.autoCarryLocks.delete(key);
    });
    this.autoCarryLocks.set(key, job);
    return job;
  }

  private async runAutoCarry(userId: string, today: string, waterY?: number): Promise<void> {
    const candidates = this.db.prepare(
      `SELECT * FROM notes
       WHERE user_id = ? AND work_date < ? AND deleted = 0
         AND instr(body, 'autoCarry') > 0
         AND NOT EXISTS (
           SELECT 1 FROM note_reuses r
           WHERE r.user_id = notes.user_id AND r.source_id = notes.note_id
         )
       ORDER BY work_date, y, x, z, created_at, note_id`,
    ).all(userId, today) as NoteRow[];
    const rows = this.sectionRows(userId, candidates.filter(source => noteFlags(source).autoCarry));
    let y = this.autoCarryStart(userId, today, rows, waterY);
    for (const row of rows) {
      const slot: CarrySlot = { x: row.x, y, height: row.height, clipTail: row.clipTail, peers: new Set() };
      for (const source of row.papers) {
        const hash = createHash('sha256').update(`${source.note_id}:${today}`).digest('hex').slice(0, 24);
        const noteId = `ac-${hash}`;
        try {
          const result = await this.reuse(userId, {
            opId: `op-${noteId}`, noteId, sourceId: source.note_id, revision: source.content_rev,
            workDate: today, today: () => today, autoCarry: true,
          }, slot);
          if ('error' in result) {
            if (result.error === 'space') return; // 不记接力回执，下次打开今天再试。
            continue;
          }
          const placed = result.note.placement;
          slot.peers.add(noteId);
          slot.x = placed.x + placed.width + CARRY.gap;
          slot.y = placed.y;
          y = Math.max(y, placed.y + (placed.color === CLIP_COLOR ? CLIP_BAND : placed.height) + CARRY.gap);
        } catch {
          // 单条原件异常（如文件丢失）不影响其它贴与当天打开。
        }
      }
    }
  }

  // 调用者在同一事务中核对旧版本、更新相关图片并写回执。
  private writeRevision(row: NoteRow, body: string, format: number, ts: string): NoteView {
    const rev = row.content_rev + 1;
    const updated = this.db.prepare(
      `UPDATE notes SET body = ?, format_version = ?, content_rev = ?, row_version = row_version + 1, updated_at = ?
       WHERE user_id = ? AND note_id = ? AND content_rev = ?`,
    ).run(body, format, rev, ts, row.user_id, row.note_id, row.content_rev);
    if (updated.changes !== 1) throw new Error('正文版本已变更');
    this.db.prepare(
      'INSERT INTO note_revisions (user_id, note_id, rev, body, format_version, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(row.user_id, row.note_id, rev, body, format, ts);
    return noteView(this.get(row.user_id, row.note_id)!);
  }

  /**
   * 保存正文：正文相同不制造修订；过期基准版本返回冲突，不覆盖较新正文。
   * 已删除的贴拒绝保存，迟到旧写不能复活记录。
   */
  saveBody(
    userId: string,
    input: { opId: string; noteId: string; baseRev: number; body: string; formatVersion: number; imageAssetIds?: string[] },
    onChanged?: () => void,
  ): { ok: true; note: NoteView; changed: boolean } | { error: 'missing' | 'deleted' | 'conflict' | 'images' | 'format' | 'clip'; note?: NoteView } {
    const row = this.get(userId, input.noteId);
    if (!row) return { error: 'missing' };
    if (row.deleted === 1) return { error: 'deleted', note: noteView(row) };
    if (row.format_version === 2 && input.formatVersion === 1) return { error: 'format' };
    if (row.color === CLIP_COLOR && !parseClip(input.body, input.formatVersion)) return { error: 'clip' };
    if (row.body === input.body && row.format_version === input.formatVersion) {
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
      if (!this.validImageReferences(userId, row.color, row.work_date, input)) return { error: 'images' as const };
      const note = this.writeRevision(row, input.body, input.formatVersion, ts);
      this.saveOp(userId, input.opId, 'save', input.noteId, { ok: true, opId: input.opId, changed: true, note });
      onChanged?.();
      return { ok: true as const, note, changed: true };
    });
  }

  /** 摆放：只动坐标/尺寸/颜色/层叠，不制造正文修订。 */
  savePlacement(
    userId: string,
    input: { opId: string; noteId: string; baseRow: number; placement: Partial<NoteView['placement']> },
  ): { ok: true; note: NoteView } | { error: 'missing' | 'deleted' | 'conflict' | 'format'; note?: NoteView } {
    const row = this.get(userId, input.noteId);
    if (!row) return { error: 'missing' };
    if (row.deleted === 1) return { error: 'deleted', note: noteView(row) };
    const place = placementOf({ ...input.placement, color: input.placement.color ?? row.color });
    if (input.baseRow !== row.row_version) return { error: 'conflict', note: noteView(row) };
    // 白色是涂鸦板的类型标记。仅改摆放不能绕开图片归属校验或把原始 JSON 送去每日整理。
    if (isSketchColor(place.color) !== isSketchColor(row.color) ||
        (place.color === CLIP_COLOR) !== (row.color === CLIP_COLOR)) return { error: 'format' };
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

  getAsset(userId: string, assetId: string): NoteAssetRow | null {
    return (this.db.prepare('SELECT * FROM note_assets WHERE user_id = ? AND asset_id = ?').get(userId, assetId) as NoteAssetRow | undefined) ?? null;
  }

  // 画板所有入口（包括旧版贴内图、拼回、跨日复用）都不能引用只在照片墙展示的归档。
  getBoardAsset(userId: string, assetId: string): NoteAssetRow | null {
    const row = this.getAsset(userId, assetId);
    return row?.wall_only ? null : row;
  }

  assetPath(row: Pick<NoteAssetRow, 'user_id' | 'asset_id' | 'ext' | 'mime'>): string | null {
    if (!this.assetsRoot || !USER_ID.test(row.user_id) || !ID.test(row.asset_id) || IMAGE_MIMES[row.mime]?.ext !== row.ext) return null;
    return join(this.assetsRoot, row.user_id, `${row.asset_id}.${row.ext}`);
  }

  listAssetsByDate(userId: string, date: string, attached = false): NoteAssetRow[] {
    return this.db.prepare(
      `SELECT * FROM note_assets WHERE user_id = ? AND work_date = ? AND wall_only = 0 AND note_id IS ${attached ? 'NOT ' : ''}NULL AND deleted = 0
       ORDER BY created_at ASC, asset_id ASC`,
    ).all(userId, date) as NoteAssetRow[];
  }

  createAsset(userId: string, input: AssetInput & { opId: string }) {
    return this.writeAsset(userId, input, { opId: input.opId });
  }

  /** 单机后台专用，不从公开上传接口接收归档标记。完整文件的摘要也是重试和撕掉后的去重依据。 */
  async createWallPhoto(userId: string, input: AssetFile & { tags: string[]; caption: string }): Promise<{ created: boolean }> {
    const { assetId, workDate, name, tags, caption } = input;
    const file = decodeNoteAsset(input.data, input.mime);
    if (!file || file.ext !== input.ext || assetId !== 'ai-' + createHash('sha256').update(file.data).digest('hex')
      || !isValidDateKey(workDate) || !validAssetName(name) || !validPhotoTags(tags)
      || (caption !== '' && !validPhotoCaption(caption))) throw new Error('归档相纸信息无效');
    const image = { assetId, x: 60, y: 60, width: 300, height: 240, size: 100, rot: 0,
      frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: workDate, labelText: caption };
    const { created } = await this.writeAsset(userId, { assetId, workDate, name, ...file, noteId: null, image }, { tags: [...tags] });
    return { created };
  }

  private async writeAsset(userId: string, input: AssetInput, action: { opId: string } | { tags: string[] }):
    Promise<{ created: boolean; asset: NoteAssetView }> {
    const target = this.assetPath({ user_id: userId, asset_id: input.assetId, ext: input.ext, mime: input.mime });
    if (!target || !this.assetsRoot) throw new Error('图片资源路径不可用');
    const existing = this.getAsset(userId, input.assetId);
    if (existing) return { created: false, asset: noteAssetView(existing) };
    const dir = join(this.assetsRoot, userId);
    const temp = join(dir, `.${input.assetId}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(temp, input.data, { flag: 'wx' });
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw new Error(`图片文件保存失败：${(error as Error).message}`);
    }
    let installed = false;
    try {
      return this.tx(() => {
        // 写临时文件期间可能已有同标识的重试先落库、甚至永久删除，不能再覆盖原图或墓碑。
        const concurrent = this.getAsset(userId, input.assetId);
        if (concurrent) return { created: false, asset: noteAssetView(concurrent) };
        const ts = this.now();
        this.db.prepare(
          `INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size,
             row_version, x, y, width, height, size, rot, frame, tape_layout, tape_count, label_date, label_text,
             wall_only, deleted, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        ).run(userId, input.assetId, input.noteId, input.workDate, input.name, input.mime, input.ext, input.data.length,
          input.image.x, input.image.y, input.image.width, input.image.height, input.image.size, input.image.rot,
          input.image.frame, input.image.tapeLayout, input.image.tapeCount, input.image.labelDate, input.image.labelText,
          'tags' in action ? 1 : 0, ts, ts);
        const asset = noteAssetView(this.getAsset(userId, input.assetId)!);
        if ('tags' in action) {
          const add = this.db.prepare('INSERT INTO note_photo_tags (user_id, asset_id, tag) VALUES (?, ?, ?)');
          for (const tag of action.tags) add.run(userId, input.assetId, tag);
        } else {
          this.saveOp(userId, action.opId, 'asset.create', input.noteId ?? input.assetId, { ok: true, opId: action.opId, created: true, asset });
        }
        renameSync(temp, target);
        installed = true;
        return { created: true, asset };
      });
    } catch (error) {
      if (installed && !this.getAsset(userId, input.assetId)) await rm(target, { force: true }).catch(() => undefined);
      throw new Error(`图片资源保存失败：${(error as Error).message}`);
    } finally {
      if (!installed) await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async readAsset(userId: string, assetId: string): Promise<{ data: Buffer; mime: string } | null> {
    if (!this.assetsRoot || !USER_ID.test(userId) || !ID.test(assetId)) return null;
    const row = this.getAsset(userId, assetId);
    if (!row || row.purged) return null;
    const path = this.assetPath(row);
    if (!path) return null;
    try {
      const data = await readFile(path);
      if (this.getAsset(userId, assetId)?.purged) return null;
      return { data, mime: row.mime };
    } catch (error) {
      if (this.getAsset(userId, assetId)?.purged) return null;
      throw new Error(`图片文件读取失败：${(error as Error).message}`);
    }
  }

  private writeAssetPlacement(row: NoteAssetRow, noteId: string | null, image: NoteAssetView['placement'], ts: string): NoteAssetView {
    const updated = this.db.prepare(
      `UPDATE note_assets SET note_id = ?, x = ?, y = ?, width = ?, height = ?, size = ?, rot = ?, frame = ?,
         tape_layout = ?, tape_count = ?, label_date = ?, label_text = ?, row_version = row_version + 1, updated_at = ?
       WHERE user_id = ? AND asset_id = ? AND row_version = ? AND note_id IS ?`,
    ).run(noteId, image.x, image.y, image.width, image.height, image.size, image.rot,
      image.frame, image.tapeLayout, image.tapeCount, image.labelDate, image.labelText,
      ts, row.user_id, row.asset_id, row.row_version, row.note_id);
    if (updated.changes !== 1) throw new Error('图片归属或版本已变更');
    return noteAssetView(this.getAsset(row.user_id, row.asset_id)!);
  }

  /** 同一张原图来回挪，只改归属和纸面摆放。任一步失败时，图片、正文、修订、回执一起回滚。 */
  moveSketchImage(userId: string, today: string, input: {
    opId: string; noteId: string; assetId: string; baseRev: number; baseRow: number; body: string; toBoard: boolean; image: NoteImage | null;
  }): SketchMoveReceipt
    | { error: 'missing' | 'day' | 'deleted' | 'images' | 'operation' }
    | { error: 'gone'; photo: NoteAssetRow }
    | { error: 'conflict'; note: NoteView; asset: NoteAssetView } {
    return this.tx(() => {
      const photo = this.getBoardAsset(userId, input.assetId);
      if (photo?.purged) return { error: 'gone', photo };
      // 回执可能在跨日后才重取。只认这次移动，不能误把另一项操作的回执当作成功。
      const prior = this.getOp(userId, input.opId) as SketchMoveReceipt | null;
      if (prior) {
        if (!prior.ok || prior.note?.noteId !== input.noteId || prior.asset?.assetId !== input.assetId
            || prior.asset.noteId !== (input.toBoard ? null : input.noteId) || prior.note.body !== input.body
            || prior.note.contentRev !== input.baseRev + 1 || prior.asset.rowVersion !== input.baseRow + 1) return { error: 'operation' };
        return prior;
      }
      const row = this.get(userId, input.noteId);
      if (!row || !photo || !isSketchColor(row.color) || row.format_version !== 1) return { error: 'missing' };
      if (row.deleted || photo.deleted) return { error: 'deleted' };
      if (row.work_date !== today || photo.work_date !== today) return { error: 'day' };
      if (row.content_rev !== input.baseRev || photo.row_version !== input.baseRow
          || photo.note_id !== (input.toBoard ? input.noteId : null)) {
        return { error: 'conflict', note: noteView(row), asset: noteAssetView(photo) };
      }
      const sketch = parseSketchContent(row.body);
      if (!sketch || !this.ownsSketchContent(userId, row.note_id, today, sketch)
          || !validSketchMove(sketch, input.body, input.assetId, input.toBoard)) return { error: 'images' };
      let placement = noteAssetView(photo).placement;
      if (input.toBoard) {
        const out = input.image;
        if (!out?.frame) return { error: 'images' };
        // 原为相纸的只换落点。首次从涂鸦板拖出才套用新纸边，原批注始终跟着图片。
        placement = photo.frame ? { ...placement, x: out.x, y: out.y }
          : { ...out, labelDate: photo.label_date || out.labelDate || today, labelText: photo.label_text };
      }
      const ts = this.now();
      const asset = this.writeAssetPlacement(photo, input.toBoard ? null : row.note_id, placement, ts);
      const note = this.writeRevision(row, input.body, 1, ts);
      const result = { ok: true as const, opId: input.opId, note, asset };
      this.saveOp(userId, input.opId, 'asset.sketch-move', row.note_id, result);
      return result;
    });
  }

  saveAssetPlacement(userId: string, input: { opId: string; assetId: string; baseRow: number; image: NoteImage; multilineCaption?: boolean; association?: { noteId: string; toBoard: boolean } }):
    { ok: true; asset: NoteAssetView } | { error: 'missing' | 'deleted' | 'conflict'; asset?: NoteAssetView } {
    const row = this.getBoardAsset(userId, input.assetId);
    if (!row || row.purged) return { error: 'missing' };
    const association = input.association;
    const note = association ? this.get(userId, association.noteId) : null;
    if (association && (!note || note.deleted || isSketchColor(note.color) || note.color === CLIP_COLOR ||
        note.work_date !== row.work_date)) return { error: 'missing' };
    if (row.note_id !== (association?.toBoard ? association.noteId : null)) return { error: 'missing' };
    if (row.deleted === 1) return { error: 'deleted', asset: noteAssetView(row) };
    if (input.baseRow !== row.row_version) return { error: 'conflict', asset: noteAssetView(row) };
    // 旧桌面移动相纸时也会回传整份摆放，不能让它把长备注截短或抹掉换行。
    const keepCaption = !input.multilineCaption && (row.label_text.length > 8 || /[\r\n]/.test(row.label_text))
      && (input.image.labelText === row.label_text.replace(/[\r\n]/g, '').slice(0, 160)
        || input.image.labelText.length <= 8);
    const caption = keepCaption ? row.label_text : input.image.labelText;
    return this.tx(() => {
      const asset = this.writeAssetPlacement(row, association && !association.toBoard ? association.noteId : null,
        { ...input.image, labelText: caption }, this.now());
      this.saveOp(userId, input.opId, 'asset.place', input.assetId, { ok: true, opId: input.opId, asset });
      return { ok: true as const, asset };
    });
  }

  setAssetDeleted(userId: string, input: { opId: string; assetId: string; deleted: boolean }):
    { ok: true; asset: NoteAssetView } | { error: 'missing' } {
    const row = this.getBoardAsset(userId, input.assetId);
    if (!row || row.purged || row.note_id !== null) return { error: 'missing' };
    return this.tx(() => {
      const ts = this.now();
      this.db.prepare('UPDATE note_assets SET deleted = ?, row_version = row_version + 1, updated_at = ? WHERE user_id = ? AND asset_id = ?')
        .run(input.deleted ? 1 : 0, ts, userId, input.assetId);
      const asset = noteAssetView(this.getAsset(userId, input.assetId)!);
      this.saveOp(userId, input.opId, input.deleted ? 'asset.delete' : 'asset.restore', input.assetId, { ok: true, opId: input.opId, asset });
      return { ok: true as const, asset };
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
  readReview?: (user: string, date: string) => unknown;
  readPreview?: (user: string, date: string) => unknown;
  runPreview?: (user: string, date: string, today: () => string) => Promise<unknown>;
  previewSketch: (user: string, body: unknown) => Promise<ApiResult>;
  rerunReview?: (user: string, date: string) => Promise<string>;
  kb?: KnowledgeBase;
}) {
  const timezone = opts.timezone || 'Asia/Singapore';
  const clock = opts.now ?? (() => new Date());
  const { store } = opts;

  const bad = (error: string, code = 'invalid'): ApiResult => ({ status: 400, body: { error, code } });
  const ioError = (error: unknown): ApiResult => ({ status: 500, body: { error: (error as Error).message || '图片文件操作失败', code: 'asset_io' } });

  function validBody(value: unknown, format: number): { body: string; images: NoteImage[] } | null {
    return parseNoteBody(value, format);
  }

  function validFormatVersion(value: unknown): number | null {
    if (value === undefined || value === null) return 1;
    // v1 原样保留；新客户端显式声明 v2，服务端不猜测 JSON。
    const format = Number(value);
    return format === 1 || format === 2 ? format : null;
  }

  function opGuard(userId: string, body: any): ApiResult | null {
    if (!body || typeof body !== 'object') return bad('请求格式不对');
    if (body.expectedOwnerId !== undefined && body.expectedOwnerId !== userId) {
      return { status: 401, body: { error: '账号已经切换，请重新登录' } };
    }
    if (typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
    if (typeof body.noteId !== 'string' || !ID.test(body.noteId)) return bad('便利贴标识无效');
    return null;
  }

  function replay(userId: string, opId: string): ApiResult | null {
    const stored = store.getOp(userId, opId) as { purged?: boolean; asset?: { assetId: string } } | null;
    if (stored?.purged) return { status: 410, body: stored };
    if (stored?.asset?.assetId) {
      const row = store.getAsset(userId, stored.asset.assetId);
      if (row?.purged) return photoGone(row);
    }
    return stored ? { status: 200, body: stored } : null;
  }

  // 带到今天后仍停在原日期。首次成功和重试都把副本的图片资料一并交给桌面。
  function withSketchAssets(userId: string, result: ApiResult): ApiResult {
    const body = result.body as { note?: NoteView };
    const note = body.note;
    if (!note || !isSketchColor(note.placement.color)) return result;
    const rows = store.db.prepare(`SELECT * FROM note_assets
      WHERE user_id = ? AND work_date = ? AND note_id = ? AND deleted = 0 ORDER BY created_at, asset_id`)
      .all(userId, note.workDate, note.noteId) as NoteAssetRow[];
    return { ...result, body: { ...body, attachedAssets: rows.map(noteAssetView) } };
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

      if (path.startsWith('/api/notes/sticker/')) {
        const expected = method === 'GET' ? query.get('expectedOwnerId') : body.expectedOwnerId;
        if (expected !== userId) return { status: 401, body: { error: '账号已经切换，请重新登录' } };
        if (method === 'GET' && path === '/api/notes/sticker/read') {
          const file = store.stickers.read(userId, query.get('art') ?? '');
          return file ? { status: 200, body: null, file } : { status: 404, body: { error: '没有这张贴纸' } };
        }
        if (method === 'POST') {
          if (typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
          if (path === '/api/notes/sticker/upload') {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (!name || name.length > 160 || /[\x00-\x1f]/.test(name)) return bad('贴纸名称无效');
            const file = decodeNoteAsset(body.data, body.mime);
            if (!file || file.data.length > STICKER_MAX) return bad('贴纸支持不超过 8 MB 的 PNG、JPEG、GIF、WebP 图片');
            const result = store.uploadSticker(userId, body.opId, name, file);
            return result ? { status: 200, body: result } : bad('操作编号已用于其他内容');
          }
          if (path === '/api/notes/sticker/delete-plan' || path === '/api/notes/sticker/delete') {
            const apply = path.endsWith('/delete');
            if (typeof body.art !== 'string' || (apply && (typeof body.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version))))
              return bad('请先核对自定义图案和删除范围');
            const result = store.deleteStickerArt(userId, body.opId, body.art, apply ? body.version : undefined);
            return result ? { status: 200, body: result } : { status: 409, body: { error: '贴纸库或引用已变化，请重新预览' } };
          }
          if (path === '/api/notes/sticker/place' || path === '/api/notes/sticker/move') {
            if (!isValidDateKey(body.workDate)) return bad('日期格式不对');
            const change: StickerChange = { opId: body.opId, id: body.id, workDate: body.workDate,
              baseVersion: body.baseVersion, sticker: body.sticker };
            if (path === '/api/notes/sticker/move') {
              const guard = opGuard(userId, body);
              if (guard) return guard;
              if (typeof body.body !== 'string' || body.body.length > NOTE_BODY_MAX) return bad('涂鸦板正文无效');
              change.move = { noteId: body.noteId, baseRev: body.baseRev, toBoard: body.toBoard, body: body.body };
            }
            const result = store.changeSticker(userId, today, change);
            if ('error' in result) {
              if (result.error === 'operation') return bad('操作编号已用于其他内容');
              if (result.error === 'day') return { status: 409, body: { code: 'day', error: '只能在今天的手账里摆放贴纸' } };
              if (result.error === 'conflict') return { status: 409, body: { code: 'conflict', error: '涂鸦板或贴纸已变动，请刷新后再试' } };
              if (result.error === 'missing') return { status: 404, body: { error: '没有这张涂鸦板' } };
              return bad('贴纸或涂鸦板内容无效');
            }
            return { status: 200, body: result };
          }
        }
        return { status: 404, body: { error: '没有这个接口' } };
      }

      if (path.startsWith('/api/notes/photos') || path.startsWith('/api/notes/asset')) {
        const expected = method === 'GET' ? query.get('expectedOwnerId') ?? undefined : body.expectedOwnerId;
        if (expected !== undefined && expected !== userId) return { status: 401, body: { error: '账号已经切换，请重新登录' } };
        if (method === 'GET' && path === '/api/notes/photos') {
          return query.get('scope') === 'wall' ? listWallPhotos(store, userId, today, query) : listPhotos(store, userId, today, query);
        }
        if (method === 'GET' && path === '/api/notes/photos/image' && expected === userId)
          return photoImage(store, userId, today, query);
        if (method === 'POST') {
          if (path === '/api/notes/photos/tags' && expected === userId) return tagPhotos(store, userId, today, body.items);
          if (path === '/api/notes/photos/organize' && expected === userId) return tagPhotos(store, userId, today, body.items, true);
          if (typeof body.assetId !== 'string' || !ID.test(body.assetId)) return bad('图片资源标识无效');
          const row = store.getAsset(userId, body.assetId);
          if (row?.purged) return photoGone(row);
          if (row?.wall_only && path.startsWith('/api/notes/asset/')) return { status: 404, body: { error: '没有这张画板图片' } };
          if (path === '/api/notes/photos/caption') return saveWallCaption(store, userId, today, body);
          const duplicate = path === '/api/notes/photos/purge-duplicate';
          const confirmed = path === '/api/notes/photos/purge-confirmed' || duplicate;
          if (path === '/api/notes/photos/tag' || path === '/api/notes/photos/purge' || confirmed) {
            if (body.scope !== undefined && !confirmed) {
              if (body.scope !== 'wall' || expected !== userId) return bad('请核对照片墙和当前账号');
              if (!row || row.deleted || row.work_date > today) return { status: 404, body: { error: '没有这张图片' } };
              return changeWallPhoto(store, row, today, path.endsWith('/tag') ? 'tag' : 'purge', body);
            }
            if (!row || row.deleted || row.note_id !== null || row.work_date > today) {
              return { status: 404, body: { error: '没有这张独立图片' } };
            }
            if (path === '/api/notes/photos/tag') return tagPhoto(store, row, body.tag, body.action);
            // 独立路径确保旧主机不会忽略预览条件，按人工删除请求直接执行。
            if (confirmed) {
              if (expected !== userId || body.workDate !== row.work_date ||
                  typeof body.inspection !== 'string' || !/^[a-f0-9]{64}$/.test(body.inspection)) return bad('请重新核对相纸并预览删除');
              if (duplicate) return purgeDuplicate(store, row, today, body.baseRow, body.inspection, body.keep);
              return purgePhoto(store, row, body.baseRow, body.inspection);
            }
            return purgePhoto(store, row, body.baseRow);
          }
        }
      }

      if (path === '/api/notes/status' && method === 'GET') {
        return {
          status: 200,
          body: {
            user: { id: user.id, name: user.name },
            timezone,
            today,
            serverTime: clock().toISOString(),
            formatVersion: NOTE_FORMAT_VERSION,
            paperClips: true,
            sketchImages: true,
            multipartAsset: true,
            stickers: true,
            stickerDelete: true,
          },
        };
      }

      if (path === '/api/notes/first-page' && method === 'POST') {
        if (body.expectedOwnerId !== userId) return { status: 401, body: { error: '账号已切换' } };
        if (body.workDate !== today || !validPage(body)) return bad('日期或画板尺寸无效');
        return { status: 200, body: { created: openFirstPage(store, userId, today, body) } };
      }

      if (path === '/api/notes/day' && method === 'GET') {
        const date = query.get('date') ?? today;
        if (!isValidDateKey(date)) return bad('日期格式不对');
        if (date > today) return bad('还不能看未来的日子');
        if (date === today) {
          const hint = query.get('waterY');
          const waterY = hint && /^\d{1,5}$/.test(hint) ? Number(hint) : undefined;
          await store.ensureAutoCarried(userId, today, waterY);
        }
        const plan = date === today ? store.get(userId, dailyPlanId(date)) : null;
        return {
          status: 200,
          body: {
            date, today, editable: date === today, ownerId: userId,
            paperExtras: true, stickerSheets: true, paperClips: true, firstPagePending: date === today && firstPagePending(store, userId),
            deletions: store.deletionsByDate(userId, date),
            // 旧桌面不认识分区标记，不能把 JSON 当作一张可编辑的普通便利贴。
            notes: store.listByDate(userId, date).filter(row => row.color !== CLIP_COLOR || query.get('paperClips') === '1').map(noteView),
            ...(plan?.deleted === 1 ? { deletedDailyPlan: noteView(plan) } : {}),
            assets: store.listAssetsByDate(userId, date).map(noteAssetView),
            attachedAssets: store.listAssetsByDate(userId, date, true).map(noteAssetView),
            ...store.stickers.day(userId, date),
            // 知识库：这一天里已经寄到的星（编号），小镇在这些星上盖邮戳。
            kbSent: opts.kb?.sentKeys(userId, date) ?? [],
          },
        };
      }

      // 月历用的一个月概览：每天有哪几种颜色的便利贴、几张相片，以及当天选过的天气与心情。
      if (path === '/api/notes/month' && method === 'GET') {
        const month = query.get('month') ?? '';
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return bad('月份无效');
        const from = `${month}-01`, to = `${month}-31`;
        const days = new Map<string, { date: string; colors: string[]; notes: number; photos: number; weather: string; mood: string }>();
        const day = (date: string) => {
          let entry = days.get(date);
          if (!entry) { entry = { date, colors: [], notes: 0, photos: 0, weather: '', mood: '' }; days.set(date, entry); }
          return entry;
        };
        // 空白的贴（比如没动过的起始贴）不算这一天有记录；胶带只是标签，不算一张贴。
        const notes = store.db.prepare(`SELECT work_date, color FROM notes
          WHERE user_id = ? AND deleted = 0 AND work_date BETWEEN ? AND ? AND work_date <= ?
            AND body != '' AND body != '今天规划' ORDER BY work_date, created_at`).all(userId, from, to, today) as Array<{ work_date: string; color: string }>;
        for (const row of notes) {
          if ((TAPE_COLORS as readonly string[]).includes(row.color) || isDrinkColor(row.color) || row.color === CLIP_COLOR) continue;
          const entry = day(row.work_date);
          entry.notes += 1;
          if (entry.colors.length < 5) {
            entry.colors.push(isSketchColor(row.color) ? SKETCH_COLOR : NOTE_COLORS.includes(row.color as (typeof NOTE_COLORS)[number]) ? row.color : NOTE_COLORS[0]);
          }
        }
        const photos = store.db.prepare(`SELECT work_date, COUNT(*) AS n FROM note_assets
          WHERE user_id = ? AND note_id IS NULL AND wall_only = 0 AND deleted = 0 AND work_date BETWEEN ? AND ? AND work_date <= ? GROUP BY work_date`)
          .all(userId, from, to, today) as Array<{ work_date: string; n: number }>;
        for (const row of photos) day(row.work_date).photos = Number(row.n) || 0;
        const meta = store.db.prepare(`SELECT work_date, weather, mood FROM note_day_meta
          WHERE user_id = ? AND work_date BETWEEN ? AND ?`).all(userId, from, to) as Array<{ work_date: string; weather: string; mood: string }>;
        for (const row of meta) { if (row.weather || row.mood) Object.assign(day(row.work_date), { weather: row.weather, mood: row.mood }); }
        return { status: 200, body: { month, today, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) } };
      }

      // 饮品统计纸用的一年：每天每种饮品喝了几杯（按记录里的时间行数）。
      if (path === '/api/notes/drinks' && method === 'GET') {
        const year = query.get('year') ?? '';
        if (!/^\d{4}$/.test(year)) return bad('年份无效');
        const rows = store.db.prepare(`SELECT work_date, color, body FROM notes
          WHERE user_id = ? AND deleted = 0 AND work_date BETWEEN ? AND ? AND work_date <= ?
            AND color IN (${DRINK_COLORS.map(() => '?').join(', ')})`)
          .all(userId, `${year}-01-01`, `${year}-12-31`, today, ...DRINK_COLORS) as Array<{ work_date: string; color: string; body: string }>;
        const days = new Map<string, { date: string } & Record<DrinkKey, number>>();
        for (const row of rows) {
          const cups = drinkCups(row.body);
          const key = DRINK_KEYS[row.color];
          if (!cups || !key) continue;
          let entry = days.get(row.work_date);
          if (!entry) { entry = { date: row.work_date, water: 0, coffee: 0, milk: 0, tea: 0, plaintea: 0 }; days.set(row.work_date, entry); }
          entry[key] += cups;
        }
        // 有饮品记录的年份：统计纸的「今年」一页靠它决定能不能往前翻。
        const years = (store.db.prepare(`SELECT DISTINCT substr(work_date, 1, 4) AS y FROM notes
          WHERE user_id = ? AND deleted = 0 AND work_date <= ? AND body != '' AND color IN (${DRINK_COLORS.map(() => '?').join(', ')}) ORDER BY y`)
          .all(userId, today, ...DRINK_COLORS) as Array<{ y: string }>).map(row => row.y);
        return { status: 200, body: { year, today, years, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) } };
      }

      // 键盘和鼠标的次数：桌面端按小时补交「这个小时一共多少下」。
      // 只增不减（取大的那个）：补交几次都一样，本机记录丢了重来也不会把主机上的数冲小。
      if (path === '/api/notes/keys' && method === 'POST') {
        const device = String(body?.device ?? '');
        const rows = Array.isArray(body?.rows) ? body.rows : null;
        if (!KEY_DEVICE.test(device)) return bad('本机标识无效');
        if (!rows || rows.length > 24 * 40) return bad('次数格式不对');
        const latest = nextDateKey(today);
        const clean: Array<{ date: string; hour: number; keys: number; clicks: number }> = [];
        for (const row of rows) {
          const date = String(row?.date ?? '');
          const hour = Number(row?.hour), keys = Number(row?.keys), clicks = Number(row?.clicks);
          if (!isValidDateKey(date) || date > latest) return bad('日期无效');
          if (!Number.isInteger(hour) || hour < 0 || hour > 23) return bad('小时无效');
          if (![keys, clicks].every(n => Number.isInteger(n) && n >= 0 && n <= KEY_COUNT_MAX)) return bad('次数无效');
          clean.push({ date, hour, keys, clicks });
        }
        const at = new Date(clock()).toISOString();
        const save = store.db.prepare(`INSERT INTO note_key_counts (user_id, device, work_date, hour, keys, clicks, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, device, work_date, hour) DO UPDATE SET keys = max(keys, excluded.keys), clicks = max(clicks, excluded.clicks), updated_at = excluded.updated_at`);
        for (const row of clean) save.run(userId, device, row.date, row.hour, row.keys, row.clicks, at);
        return { status: 200, body: { saved: clean.length } };
      }
      // 键鼠统计纸用的一年：每天一共按了几下（几台电脑加在一起），和有记录的年份。
      if (path === '/api/notes/keys' && method === 'GET' && query.has('year')) {
        const year = query.get('year') ?? '';
        if (!/^\d{4}$/.test(year)) return bad('年份无效');
        const days = store.db.prepare(`SELECT work_date, sum(keys) AS keys, sum(clicks) AS clicks FROM note_key_counts
          WHERE user_id = ? AND work_date BETWEEN ? AND ? AND work_date <= ? GROUP BY work_date ORDER BY work_date`)
          .all(userId, `${year}-01-01`, `${year}-12-31`, today) as Array<{ work_date: string; keys: number; clicks: number }>;
        const years = (store.db.prepare(`SELECT DISTINCT substr(work_date, 1, 4) AS y FROM note_key_counts
          WHERE user_id = ? AND work_date <= ? AND keys + clicks > 0 ORDER BY y`).all(userId, today) as Array<{ y: string }>).map(row => row.y);
        return { status: 200, body: { year, today, years, days: days.map(row => ({ date: row.work_date, keys: Number(row.keys), clicks: Number(row.clicks) })) } };
      }
      // 某一天每小时按了几下（几台电脑加在一起）。
      if (path === '/api/notes/keys' && method === 'GET') {
        const date = query.get('date') ?? '';
        if (!isValidDateKey(date)) return bad('日期无效');
        const hours = store.db.prepare(`SELECT hour, sum(keys) AS keys, sum(clicks) AS clicks FROM note_key_counts
          WHERE user_id = ? AND work_date = ? GROUP BY hour ORDER BY hour`).all(userId, date) as Array<{ hour: number; keys: number; clicks: number }>;
        return { status: 200, body: { date, hours: hours.map(row => ({ hour: Number(row.hour), keys: Number(row.keys), clicks: Number(row.clicks) })) } };
      }

      if (path === '/api/notes/history' && method === 'GET') {
        return { status: 200, body: { dates: store.historyDates(userId) } };
      }

      if (path === '/api/notes/reuse' && method === 'POST') {
        const invalid = opGuard(userId, body);
        if (invalid) return invalid;
        if (typeof body.sourceId !== 'string' || !ID.test(body.sourceId) || !Number.isSafeInteger(body.revision) || body.revision < 1) {
          return bad('原件标识无效');
        }
        const replayed = replay(userId, body.opId);
        if (replayed) return withSketchAssets(userId, replayed);
        if (body.workDate !== today) return { status: 409, body: { error: '已经跨日，请重新打开原件' } };
        try {
          const result = await store.reuse(userId, { opId: body.opId, noteId: body.noteId, sourceId: body.sourceId,
            revision: body.revision, workDate: today, today: () => dayKeyInZone(clock(), timezone) });
          if ('error' in result) {
            const messages = { source: '原件已变更或无法打开，请刷新后再试', images: '原件的图片无法复制', day: '已经跨日，请重新打开原件',
              space: '今天的画板没有空位，请先腾出位置再试' };
            return { status: 409, body: { error: messages[result.error] } };
          }
          return withSketchAssets(userId, { status: 200, body: { ok: true, note: result.note } });
        } catch { return { status: 500, body: { error: '复制原件失败，请稍后重试' } }; }
      }

      // 每天的天气与心情：两枚可选的小图章，只有用户自己点才会有。
      if (path === '/api/notes/day-meta' && (method === 'GET' || method === 'POST')) {
        const date = method === 'GET' ? query.get('date') ?? '' : String(body?.date ?? '');
        if (!isValidDateKey(date) || date > today) return bad('还不能记未来的日子');
        // 只认会话。读写途中恰好换号时拒绝，兼容未附校验值的旧桌面。
        const expected = method === 'GET' ? query.get('expectedOwnerId') ?? undefined : body.expectedOwnerId;
        if (expected !== undefined && expected !== userId) {
          return { status: 401, body: { error: '账号已经切换，请重新登录' } };
        }
        if (method === 'POST') {
          const weather = String(body.weather ?? '');
          const mood = String(body.mood ?? '');
          if (!DAY_WEATHER.includes(weather) || !DAY_MOOD.includes(mood)) return bad('图章无效');
          if (body.opId !== undefined) {
            if (typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
            const done = replay(userId, body.opId);
            if (done) return done;
          }
          return { status: 200, body: store.setDayMeta(userId, { date, weather, mood }, body.opId) };
        }
        const row = store.db.prepare('SELECT weather, mood FROM note_day_meta WHERE user_id = ? AND work_date = ?')
          .get(userId, date) as { weather: string; mood: string } | undefined;
        return { status: 200, body: { date, weather: row?.weather ?? '', mood: row?.mood ?? '' } };
      }

      // 整理卡上「想记住」那几条：点过淡星的，哪条在等、哪条寄到了。
      const withMemos = (date: string, review: unknown) =>
        review && typeof review === 'object' && opts.kb ? { ...review, kbMemos: opts.kb.memos(userId, date) } : review;
      const pastReview = (date: string) => withMemos(date, opts.readReview?.(userId, date) ?? { status: 'pending' });
      if (path.startsWith('/api/notes/kb/') && opts.kb) {
        const r = await opts.kb.handle(userId, today, method, path, body, query);
        if (r) return r;
      }
      if (path === '/api/notes/sketch-assist' && method === 'POST') {
        if (body.expectedOwnerId !== userId) return { status: 401, body: { error: '账号已经切换，重新打开这张涂鸦板试试' } };
        return opts.previewSketch(userId, body);
      }
      if (path === '/api/notes/review' && method === 'GET') {
        const date = query.get('date') ?? '';
        if (!isValidDateKey(date) || date > today) return bad('还不能看未来的日子');
        return { status: 200, body: date === today ? withMemos(date, opts.readPreview?.(userId, date) ?? { status: 'pending' }) : pastReview(date) };
      }
      // 只有他自己点了才整理：今天是「截至现在」，过去的日子是再理一次。
      if (path === '/api/notes/review' && method === 'POST') {
        const date = typeof body.date === 'string' ? body.date : '';
        if (!isValidDateKey(date) || date > today) return bad('还不能整理未来的日子');
        if (date === today) {
          return { status: 200, body: withMemos(today, await opts.runPreview?.(userId, today, () => dayKeyInZone(clock(), timezone)) ?? { status: 'unconfigured' }) };
        }
        const status = await opts.rerunReview?.(userId, date) ?? 'unconfigured';
        return { status: 200, body: status === 'ready' ? pastReview(date) : { status } };
      }

      if (path === '/api/notes/sketch-move' && method === 'POST') {
        if (body.expectedOwnerId !== userId) return { status: 401, body: { error: '账号已经切换，请重新登录' } };
        const guard = opGuard(userId, body);
        if (guard) return guard;
        if (typeof body.assetId !== 'string' || !ID.test(body.assetId) || typeof body.toBoard !== 'boolean'
            || !Number.isSafeInteger(body.baseRev) || body.baseRev < 1 || !Number.isSafeInteger(body.baseRow) || body.baseRow < 1
            || typeof body.body !== 'string' || body.body.length > NOTE_BODY_MAX) return bad('移动图片的参数无效');
        const image = body.toBoard && body.placement && typeof body.placement === 'object' && !Array.isArray(body.placement)
          ? validNoteImage({ ...body.placement, assetId: body.assetId }) : null;
        if (body.toBoard ? !image?.frame : body.placement !== undefined) return bad('相纸摆放数据格式不对');
        const result = store.moveSketchImage(userId, today, { opId: body.opId, noteId: body.noteId, assetId: body.assetId,
          baseRev: body.baseRev, baseRow: body.baseRow, toBoard: body.toBoard, body: body.body, image });
        if ('error' in result) {
          if (result.error === 'gone') return photoGone(result.photo);
          if (result.error === 'operation') return bad('操作编号已用于其他内容');
          if (result.error === 'images') return bad('只能移动指定的图片，请先保存其他改动', 'image_reference');
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张涂鸦板或图片' } };
          if (result.error === 'conflict') return { status: 409, body: {
            error: '涂鸦板或图片已变动，请刷新后再试', code: 'conflict', note: result.note, asset: result.asset,
          } };
          return { status: 409, body: { code: result.error,
            error: result.error === 'day' ? '只能在今天的手账里移动图片' : '涂鸦板或图片已删除' } };
        }
        return { status: 200, body: result };
      }

      if (path === '/api/notes/asset' && method === 'GET') {
        const assetId = query.get('id') ?? '';
        if (!ID.test(assetId)) return bad('图片资源标识无效');
        try {
          const found = await store.readAsset(userId, assetId);
          if (!found) {
            const row = store.getAsset(userId, assetId);
            if (row?.purged === 2) return photoGone(row);
            return { status: 404, body: { error: '没有这张图片' } };
          }
          return { status: 200, body: null, file: found };
        } catch (error) { return ioError(error); }
      }

      if (path === '/api/notes/asset/create' && method === 'POST') {
        if (!body || typeof body !== 'object' || typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
        if (body.noteId !== undefined && body.noteId !== null && (typeof body.noteId !== 'string' || !ID.test(body.noteId))) return bad('便利贴标识无效');
        const done = replay(userId, body.opId);
        if (done) return done;
        if (!isValidDateKey(body.workDate) || body.workDate > today) return bad('工作日格式不对');
        const noteId = body.noteId ?? null;
        if (noteId) {
          const note = store.get(userId, noteId);
          if (!note) return { status: 404, body: { error: '没有这张便利贴' } };
          if (note.deleted === 1) return { status: 409, body: { error: '这张便利贴已删除', code: 'deleted' } };
          if (note.color === CLIP_COLOR) return bad('回形针不能添加图片');
          if (note.work_date !== body.workDate) return bad('图片工作日与便利贴不一致');
        }
        const decoded = decodeNoteAsset(body.data, body.mime);
        if (!decoded) return bad('图片格式或大小不对（仅支持 12MB 内 PNG/JPEG/GIF/WebP）', 'invalid_asset');
        if (!validAssetName(body.name)) return bad('图片名称无效');
        const image = validNoteImage({
          ...(typeof body.placement === 'object' && body.placement ? body.placement : body),
          assetId: body.assetId, x: body.x ?? body.placement?.x ?? 60, y: body.y ?? body.placement?.y ?? 60,
          width: body.width ?? body.placement?.width ?? 300, height: body.height ?? body.placement?.height ?? 240,
          size: body.size ?? body.placement?.size ?? 100, rot: body.rot ?? body.placement?.rot ?? 0,
          frame: body.frame ?? body.placement?.frame ?? '', tapeLayout: body.tapeLayout ?? body.placement?.tapeLayout ?? 'top',
          tapeCount: body.tapeCount ?? body.placement?.tapeCount ?? 1, labelDate: body.labelDate ?? body.placement?.labelDate ?? '',
          labelText: body.labelText ?? body.placement?.labelText ?? '',
        });
        if (!image) return bad('图片摆放数据格式不对');
        try {
          const result = await store.createAsset(userId, {
            opId: body.opId, assetId: body.assetId, noteId, workDate: body.workDate,
            name: body.name, ...decoded, image,
          });
          if (result.asset.deleted) {
            const row = store.getAsset(userId, body.assetId);
            if (row?.purged) return photoGone(row);
          }
          return { status: 200, body: { ok: true, opId: body.opId, created: result.created, asset: result.asset } };
        } catch (error) { return ioError(error); }
      }

      if (path === '/api/notes/asset/place' && method === 'POST') {
        if (!body || typeof body !== 'object' || typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
        if (body.noteId !== undefined && body.noteId !== null) return bad('独立图片的 noteId 必须为 null');
        const done = replay(userId, body.opId);
        if (done) return done;
        if (!Number.isInteger(body.baseRow) || body.baseRow < 1) return bad('基准行版本无效');
        const image = validNoteImage({ ...(body.placement && typeof body.placement === 'object' ? body.placement : body), assetId: body.assetId });
        if (!image) return bad('图片摆放数据格式不对');
        const association = body.association;
        if (association !== undefined && (!association || typeof association.noteId !== 'string' || !ID.test(association.noteId) || typeof association.toBoard !== 'boolean')) {
          return bad('图片所属便利贴无效');
        }
        const result = store.saveAssetPlacement(userId, {
          opId: body.opId, assetId: body.assetId, baseRow: body.baseRow, image, association,
          multilineCaption: body.multilineCaption === true,
        });
        if ('error' in result) {
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张独立图片' } };
          if (result.error === 'deleted') return { status: 409, body: { error: '这张图片已删除', code: 'deleted', asset: result.asset } };
          return { status: 409, body: { error: '这张图片已经在别处改过', code: 'conflict', asset: result.asset } };
        }
        return { status: 200, body: { ok: true, opId: body.opId, asset: result.asset } };
      }

      if ((path === '/api/notes/asset/delete' || path === '/api/notes/asset/restore') && method === 'POST') {
        if (!body || typeof body !== 'object' || typeof body.opId !== 'string' || !OP_ID.test(body.opId)) return bad('操作标识无效');
        if (body.noteId !== undefined && body.noteId !== null) return bad('独立图片的 noteId 必须为 null');
        const done = replay(userId, body.opId);
        if (done) return done;
        const deleted = path.endsWith('/delete');
        const result = store.setAssetDeleted(userId, { opId: body.opId, assetId: body.assetId, deleted });
        if ('error' in result) return { status: 404, body: { error: '没有这张独立图片' } };
        return { status: 200, body: { ok: true, opId: body.opId, asset: result.asset } };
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
        const guard = opGuard(userId, body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        if (!isValidDateKey(body.workDate)) return bad('工作日格式不对');
        if (body.workDate > today) return bad('工作日不能是未来');
        if (body.noteId.startsWith('daily-plan-') && body.noteId !== dailyPlanId(body.workDate)) return bad('规划贴日期与工作日不一致');
        const format = validFormatVersion(body.formatVersion);
        if (format === null) return bad('不支持的正文格式');
        const parsed = validBody(body.body ?? '', format);
        if (parsed === null) return bad('正文格式或长度不对');
        const placement = typeof body.placement === 'object' && body.placement ? body.placement : {};
        const result = store.create(userId, {
          opId: body.opId,
          noteId: body.noteId,
          workDate: body.workDate,
          body: parsed.body,
          formatVersion: format,
          imageAssetIds: parsed.images.map((image) => image.assetId),
          placement,
        });
        if ('error' in result && result.error === 'clip') return bad('回形针格式无效', 'invalid_clip');
        if ('error' in result) return bad('图片或贴纸引用无效', 'image_reference');
        await opts.log.append('note.create', { user: userId, noteId: body.noteId, date: body.workDate, created: result.created });
        return { status: 200, body: { ok: true, opId: body.opId, created: result.created, note: result.note } };
      }

      if (path === '/api/notes/save' && method === 'POST') {
        const guard = opGuard(userId, body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const format = validFormatVersion(body.formatVersion);
        if (format === null) return bad('不支持的正文格式');
        const parsed = validBody(body.body, format);
        if (parsed === null) return bad('正文格式或长度不对');
        const baseRev = Number(body.baseRev);
        if (!Number.isInteger(baseRev) || baseRev < 0) return bad('基准修订号无效');
        const result = store.saveBody(userId, {
          opId: body.opId, noteId: body.noteId, baseRev, body: parsed.body, formatVersion: format,
          imageAssetIds: parsed.images.map((image) => image.assetId),
        });
        if ('error' in result) {
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张便利贴' } };
          if (result.error === 'images') return bad('图片或贴纸引用无效', 'image_reference');
          if (result.error === 'clip') return bad('回形针格式无效', 'invalid_clip');
          if (result.error === 'format') return bad('请更新客户端后再编辑这张便利贴', 'format_downgrade');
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
        const guard = opGuard(userId, body);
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
          placement: p as Partial<NoteView['placement']>,
        });
        if ('error' in result) {
          if (result.error === 'missing') return { status: 404, body: { error: '没有这张便利贴' } };
          if (result.error === 'format') return bad('涂鸦板、回形针和便利贴不能通过换色互相转换');
          if (result.error === 'deleted') return { status: 409, body: { error: '这张便利贴已删除', code: 'deleted', note: result.note } };
          return conflictFor(userId, result.note!);
        }
        return { status: 200, body: { ok: true, opId: body.opId, note: result.note } };
      }

      if (path === '/api/notes/delete' && method === 'POST') {
        const guard = opGuard(userId, body);
        if (guard) return guard;
        const done = replay(userId, body.opId);
        if (done) return done;
        const result = store.setDeleted(userId, { opId: body.opId, noteId: body.noteId, deleted: true });
        if ('error' in result) return { status: 404, body: { error: '没有这张便利贴' } };
        await opts.log.append('note.delete', { user: userId, noteId: body.noteId });
        return { status: 200, body: { ok: true, opId: body.opId, note: result.note } };
      }

      if (path === '/api/notes/restore' && method === 'POST') {
        const guard = opGuard(userId, body);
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
