import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultRoot, loadConfig } from './config.ts';
import { CARD_TITLE, dateKey, DayService } from './day.ts';
import { DouBearStore } from './store.ts';
import { EventLog } from './events.ts';
import { createNotesApi, NOTE_ASSET_ENCODED_MAX, NoteStore } from './notes.ts';
import { NoteMemory } from './note-memory.ts';
import { NoteReview } from './note-review.ts';
import { SessionResolver, SessionStore } from './state.ts';
import { SessionService } from './session.ts';
import { Clockout } from './clockout.ts';
import { systemClock } from './clock.ts';
import { createModelRuntime } from './model.ts';
import { createAdmin } from './admin.ts';
import {
  clearedUserCookie,
  login,
  logout,
  register,
  sessionUser,
  userCookie,
  type SessionUser,
} from './users.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
// 版本号跟着发布提交走：正式文件夹里就是那次发布的版本。读不到时报「开发中」。
const HOST_VERSION = (() => {
  try { return String(JSON.parse(readFileSync(join(HERE, '..', '..', '..', 'desktop', 'version.json'), 'utf8').replace(/^﻿/, '')).version || '开发中'); }
  catch { return '开发中'; }
})();
const REPO = resolve(HERE, '..', '..', '..');
const WEB = resolve(HERE, '..', 'web');
const ASSETS = resolve(REPO, 'assets');

const cfg = loadConfig(process.env.DOUBEAR_ROOT);
const root = cfg.paths.root || defaultRoot();
const port = Number(process.env.DOUBEAR_WEB_PORT ?? 6820);
const UPDATES = resolve(root, 'desktop-updates');
// 桌面工作区要在局域网里用：默认监听所有网卡，日记接口仍要登录
const host = process.env.DOUBEAR_HOST || '0.0.0.0';

const log = new EventLog(root);
// 换库之后：日记只在自己的库里，服务启动不再连思源
const db = new DouBearStore(root);
const model = createModelRuntime({ root, settingsRoot: process.env.DOUBEAR_MODEL_SETTINGS_ROOT || undefined });
const admin = createAdmin({ root });
// 便利贴：日界按明确的 IANA 时区（首版 Asia/Singapore，可用环境变量改），不跟随主机本地时区。
const noteStore = new NoteStore(db.db, db.noteAssetsDir);
const noteReview = new NoteReview(db.db, noteStore, model.summarize, model.isConfigured);
const notes = createNotesApi({
  store: noteStore,
  log,
  timezone: process.env.DOUBEAR_TIMEZONE || 'Asia/Singapore',
  readReview: (user, date) => noteReview.read(user, date),
  readPreview: (user, date) => noteReview.readPreview(user, date),
  runPreview: (user, date, today) => noteReview.preview(user, date, today),
  rerunReview: (user, date) => noteReview.rerun(user, date),
  memory: new NoteMemory(noteStore, noteReview),
});

type UserServices = { day: DayService; session: SessionService; resolver: SessionResolver };
const servicesByUser = new Map<string, UserServices>();

/** 每个用户一套日服务；会话指针也按用户分开。 */
function servicesFor(userId: string): UserServices {
  const hit = servicesByUser.get(userId);
  if (hit) return hit;
  const day = new DayService(db, userId);
  const pointer = new SessionStore(root, `user-${userId}`);
  const resolver = new SessionResolver(day, pointer);
  const clockout = new Clockout(day, log, model.summarize);
  const session = new SessionService(day, systemClock, pointer, resolver, clockout, log, {
    retryPending: () => model.isConfigured(),
  });
  const made = { day, session, resolver };
  servicesByUser.set(userId, made);
  return made;
}

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function label(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
}

function parseDate(s: string | null | undefined): Date {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

async function stateOf(userId: string, d: Date) {
  const { day } = servicesFor(userId);
  const today = dateKey(new Date());
  const key = dateKey(d);
  const row = db.getDay(userId, key);
  const base = { date: key, label: label(d), today, docId: row ? row.date : null };
  if (!row) {
    return {
      ...base,
      phase: null,
      draft: '',
      hasCard: false,
      cardVersion: 0,
      canStart: true,
      canClockout: false,
      canOvertime: false,
      isToday: key === today,
      images: [],
      marks: null,
    };
  }
  const phase = row.phase;
  const isToday = key === today;
  return {
    ...base,
    phase,
    draft: row.draft,
    hasCard: row.card_version > 0,
    cardVersion: row.card_version,
    canStart: phase !== 'done' && phase !== 'working',
    canClockout: phase === 'working' && isToday,
    canOvertime: (phase === 'done' || phase === 'clockout_pending') && isToday,
    isToday,
    images: await day.imagePlacements(key),
    marks: await day.getMarks(key),
  };
}

function json(res: any, code: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

async function sendFile(res: any, base: string, rel: string) {
  const target = normalize(join(base, rel));
  if (!target.startsWith(base)) return res.writeHead(403).end('forbidden');
  try {
    const buf = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  } catch {
    res.writeHead(404).end('not found');
  }
}

async function readBody(req: any, maxBytes?: number): Promise<any> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const c of req) {
    const chunk = c as Buffer;
    bytes += chunk.length;
    if (maxBytes !== undefined && bytes > maxBytes) {
      const error = new Error('请求体过大');
      (error as Error & { code?: string }).code = 'body_too_large';
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

/** 仓库：只读自己的库，不碰正文。 */
function historyList(userId: string) {
  return db.listCards(userId).map((r) => ({ date: r.date, version: r.version, label: label(parseDate(r.date)) }));
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const CALENDAR_ICONS = new Set(['journal']);
const CALENDAR_NOTE_MAX = 8;
const CALENDAR_GRAPHEMES = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const calendarLength = (value: string) =>
  Array.from(CALENDAR_GRAPHEMES.segment(value), (part) => part.segment).length;

function calendarNoteOf(row: { calendar_note_manual: string | null; calendar_note_ai: string | null }) {
  const manual = row.calendar_note_manual?.trim() || null;
  const ai = row.calendar_note_ai?.trim() || null;
  return manual ?? ai;
}

function calendarIconOf(row: { calendar_icon: string | null }, note: string | null) {
  return row.calendar_icon || (note ? 'journal' : null);
}

/** 月历范围用半开区间 [YYYY-MM-01, 下月 01)，按本地日期口径。 */
function monthBounds(year: number, month: number) {
  const from = `${year}-${pad2(month)}-01`;
  const to = month === 12 ? `${year + 1}-01-01` : `${year}-${pad2(month + 1)}-01`;
  return { from, to };
}

function historyCard(userId: string, date: string) {
  const row = db.getDay(userId, date);
  if (!row || row.card_version === 0) return null;
  const calendarNote = calendarNoteOf(row);
  return {
    date,
    label: label(parseDate(date)),
    version: row.card_version,
    summary: row.summary ?? '',
    carry: row.carry ?? '',
    structure: (() => {
      if (!row.structure) return null;
      try {
        return JSON.parse(row.structure);
      } catch {
        return null;
      }
    })(),
    title: CARD_TITLE,
    calendarNote,
    calendarNoteManual: row.calendar_note_manual?.trim() || null,
    calendarNoteAi: row.calendar_note_ai?.trim() || null,
    calendarIcon: calendarIconOf(row, calendarNote),
    calendarIconManual: row.calendar_icon || null,
  };
}

function currentUser(req: any): SessionUser | null {
  return sessionUser(db, req.headers?.cookie);
}

function requireUser(req: any, res: any): SessionUser | null {
  const user = currentUser(req);
  if (!user) json(res, 401, { error: '请先登录', needLogin: true });
  return user;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html') return await sendFile(res, WEB, 'index.html');
    if (p === '/admin' || p === '/admin/') return await sendFile(res, WEB, 'admin.html');
    if (p === '/calendar-window' || p === '/calendar-window/') return await sendFile(res, WEB, 'calendar-window.html');
    if (p.startsWith('/web/')) return await sendFile(res, WEB, p.slice('/web/'.length));
    if (p.startsWith('/assets/')) return await sendFile(res, ASSETS, p.slice('/assets/'.length));

    // 桌面更新源：局域网里的客户端拉已签名的安装包，不需要登录
    if (p === '/desktop/latest.json.sig') {
      try {
        const raw = await readFile(join(UPDATES, 'latest.json.sig'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(raw);
      } catch {
        return json(res, 404, { error: '还没有桌面清单签名' });
      }
    }
    if (p === '/desktop/latest.json') {
      try {
        const raw = await readFile(join(UPDATES, 'latest.json'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(raw);
      } catch {
        return json(res, 404, { error: '还没有桌面更新' });
      }
    }
    if (p.startsWith('/desktop/')) {
      const name = decodeURIComponent(p.slice('/desktop/'.length));
      if (!name || name.includes('/') || name.includes('\\') || !name.toLowerCase().endsWith('.exe')) {
        return res.writeHead(404).end('not found');
      }
      return await sendFile(res, UPDATES, name);
    }

    // 管理页接口：只走本机；未登录会被 admin 自己挡住
    if (p.startsWith('/api/admin/')) {
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await admin.handle(req, res, url, body);
    }

    /* ---------------- 用户 ---------------- */

    // 主机跑的是哪个版本：发布脚本靠它确认新主机真的起来了。
    if (p === '/api/version' && req.method === 'GET') {
      return json(res, 200, { version: HOST_VERSION });
    }
    if (p === '/api/auth/status' && req.method === 'GET') {
      return json(res, 200, { user: currentUser(req), hasUsers: db.countUsers() > 0 });
    }

    if (p === '/api/auth/register' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const r = await register(db, body.name, body.password);
        return json(res, 200, { ok: true, user: r.user }, { 'Set-Cookie': userCookie(r.token) });
      } catch (e) {
        const msg = (e as Error).message;
        return json(res, /已经有人用/.test(msg) ? 409 : 400, { error: msg });
      }
    }

    if (p === '/api/auth/login' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const r = await login(db, body.name, body.password);
        if (!r) return json(res, 401, { error: '名字或密码不对' });
        return json(res, 200, { ok: true, user: r.user }, { 'Set-Cookie': userCookie(r.token) });
      } catch (e) {
        return json(res, 400, { error: (e as Error).message });
      }
    }

    if (p === '/api/auth/logout' && req.method === 'POST') {
      logout(db, req.headers?.cookie);
      return json(res, 200, { ok: true }, { 'Set-Cookie': clearedUserCookie() });
    }

    // 下面都是日记接口，必须登录
    if (p.startsWith('/api/')) {
      const user = requireUser(req, res);
      if (!user) return;
      const { day, session } = servicesFor(user.id);

      // 便利贴：正式文字记录闭环。身份只认 doubear_user 会话，不读请求体自报用户。
      if (p === '/api/notes/status' || p.startsWith('/api/notes/')) {
        const body = req.method === 'POST' ? await readBody(req, NOTE_ASSET_ENCODED_MAX + 1_000_000) : {};
        const r = await notes.handle({ method: req.method ?? 'GET', path: p, query: url.searchParams, body, user });
        if (r.file) {
          res.writeHead(200, {
            'Content-Type': r.file.mime, 'Content-Length': r.file.data.length,
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
          });
          return res.end(r.file.data);
        }
        return json(res, r.status, r.body);
      }

      if (p === '/api/day' && req.method === 'GET') {
        return json(res, 200, await stateOf(user.id, parseDate(url.searchParams.get('date'))));
      }

      if (p === '/api/day' && req.method === 'POST') {
        const body = await readBody(req);
        const d = parseDate(typeof body.date === 'string' ? body.date : null);
        const text = String(body.text ?? '');
        const doc = await day.ensureDay(d);
        if ((await day.getPhase(doc.id)) === 'done') return json(res, 409, { error: '今天已归档，只读' });
        await day.saveDraft(doc.id, text);
        if (body.marks !== undefined) await day.setMarks(doc.id, body.marks);
        await servicesFor(user.id).resolver.saveFromDoc(doc.id);
        await log.append('draft.save', { docId: doc.id, date: dateKey(d), user: user.id, length: text.length, via: 'web' });
        return json(res, 200, { ok: true, savedAt: new Date().toISOString() });
      }

      if (p === '/api/image/move' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body.id ?? '');
        if (!id) return json(res, 400, { error: 'missing id' });
        if (!db.getImage(user.id, id)) return json(res, 404, { error: '没有这张照片' });
        await day.setImagePosition(id, Number(body.x ?? 0), Number(body.y ?? 0));
        await day.bringToFront(id);
        return json(res, 200, { ok: true });
      }

      if (p === '/api/action' && req.method === 'POST') {
        const body = await readBody(req);
        const d = parseDate(typeof body.date === 'string' ? body.date : null);
        const action = String(body.action ?? '');
        if (action === 'start') {
          await session.startDay(d);
          return json(res, 200, { ok: true, state: await stateOf(user.id, d) });
        }
        if (action === 'clockout') {
          const st = await stateOf(user.id, d);
          if (!st.canClockout) return json(res, 409, { error: '现在不能下班', state: st });
          const r = await session.clockOutNow();
          return json(res, 200, { ok: true, result: r, state: await stateOf(user.id, d) });
        }
        if (action === 'overtime') {
          try {
            await session.overtime();
          } catch (e) {
            return json(res, 409, { error: (e as Error).message, state: await stateOf(user.id, d) });
          }
          return json(res, 200, { ok: true, state: await stateOf(user.id, d) });
        }
        return json(res, 400, { error: 'unknown action' });
      }

      if (p === '/api/history' && req.method === 'GET') {
        return json(res, 200, { items: historyList(user.id) });
      }

      if (p === '/api/history/card' && req.method === 'GET') {
        const card = historyCard(user.id, url.searchParams.get('date') ?? '');
        return card ? json(res, 200, card) : json(res, 404, { error: '没有这一天的卡片' });
      }

      // 原文只读：按当前用户＋日期查，不创建日记、不改相位、不返回别人的稿子。
      if (p === '/api/history/text' && req.method === 'GET') {
        const date = url.searchParams.get('date') ?? '';
        const parsed = parseDate(date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dateKey(parsed) !== date) {
          return json(res, 400, { error: '日期格式不对' });
        }
        const row = db.getDay(user.id, date);
        if (!row) {
          return json(res, 200, { date, hasDoc: false, hasCard: false, text: '', marks: null });
        }
        let marks: unknown = null;
        if (row.marks) {
          try {
            marks = JSON.parse(row.marks);
          } catch {
            marks = null;
          }
        }
        return json(res, 200, {
          date,
          label: label(parsed),
          hasDoc: true,
          hasCard: row.card_version > 0,
          text: row.draft ?? '',
          marks,
        });
      }

      // 月历只读：当前用户 + 年月范围，不受 /api/history 最近 60 张限制。
      if (p === '/api/history/month' && req.method === 'GET') {
        const yearRaw = url.searchParams.get('year') ?? '';
        const monthRaw = url.searchParams.get('month') ?? '';
        if (!/^\d{4}$/.test(yearRaw) || !/^\d{1,2}$/.test(monthRaw)) {
          return json(res, 400, { error: '年月格式不对' });
        }
        const year = Number(yearRaw);
        const month = Number(monthRaw);
        if (year < 1900 || year > 2100) return json(res, 400, { error: '年份超出范围' });
        if (month < 1 || month > 12) return json(res, 400, { error: '月份超出范围' });
        const { from, to } = monthBounds(year, month);
        const items = db.listCalendarMonth(user.id, from, to).map((r) => {
          const archived = r.version > 0;
          const note = calendarNoteOf(r);
          return {
            date: r.date,
            status: archived ? 'archived' : 'pending',
            version: archived ? r.version : 0,
            note,
            icon: archived ? calendarIconOf(r, note) : null,
          };
        });
        return json(res, 200, {
          year,
          month,
          from,
          to,
          source: 'month-range',
          complete: true,
          items,
        });
      }

      // 日历图标/短记：只改当前用户的已归档卡；人工值单独保存，重归档不写这里。
      if (p === '/api/history/calendar-meta' && req.method === 'POST') {
        const body = await readBody(req);
        const date = typeof body.date === 'string' ? body.date : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 400, { error: '日期格式不对' });
        const row = db.getDay(user.id, date);
        if (!row || row.card_version === 0) return json(res, 404, { error: '没有这一天的归档卡' });
        if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
          return json(res, 400, { error: '短记格式不对' });
        }
        const rawNote = typeof body.note === 'string' ? body.note : '';
        if (/[\r\n]/.test(rawNote)) return json(res, 400, { error: '短记不能换行' });
        const note = rawNote.trim();
        if (calendarLength(note) > CALENDAR_NOTE_MAX) {
          return json(res, 400, { error: `短记最多 ${CALENDAR_NOTE_MAX} 个字` });
        }
        const iconRaw = typeof body.icon === 'string' ? body.icon.trim() : '';
        if (iconRaw && !CALENDAR_ICONS.has(iconRaw)) return json(res, 400, { error: '图标不可用' });

        db.setCalendarMeta(user.id, date, { noteManual: note || null, icon: iconRaw || null });
        const updated = db.getDay(user.id, date)!;
        const effectiveNote = calendarNoteOf(updated);
        const effectiveIcon = calendarIconOf(updated, effectiveNote);
        await log.append('calendar.meta', {
          date,
          user: user.id,
          noteLength: note ? calendarLength(note) : 0,
          icon: iconRaw || null,
        });
        return json(res, 200, {
          ok: true,
          date,
          calendarNote: effectiveNote,
          calendarNoteManual: updated.calendar_note_manual?.trim() || null,
          calendarNoteAi: updated.calendar_note_ai?.trim() || null,
          calendarIcon: effectiveIcon,
          calendarIconManual: updated.calendar_icon || null,
          noteSource: note ? 'manual' : updated.calendar_note_ai ? 'ai' : 'none',
        });
      }

      if (p === '/api/image' && req.method === 'POST') {
        const body = await readBody(req);
        const d = parseDate(typeof body.date === 'string' ? body.date : null);
        const doc = await day.ensureDay(d);
        if ((await day.getPhase(doc.id)) === 'done') return json(res, 409, { error: '今天已归档，只读' });
        for (const [key, min, max] of [['width', 160, 1200], ['height', 200, 1600]] as const) {
          if (body[key] !== undefined && (!Number.isFinite(Number(body[key])) || Number(body[key]) < min || Number(body[key]) > max)) {
            return json(res, 400, { error: `相纸${key === 'width' ? '宽度' : '高度'}超出范围` });
          }
        }
        const b64 = String(body.data ?? '').replace(/^data:[^,]+,/, '');
        const name = String(body.name ?? 'image.png').replace(/[^\w.\-]/g, '_') || 'image.png';
        const assetName = `${user.id.slice(-6)}-${Date.now().toString(36)}-${name}`;
        await mkdir(db.assetsDir, { recursive: true });
        await writeFile(join(db.assetsDir, assetName), Buffer.from(b64, 'base64'));
        const placed = await day.addImage(doc.id, assetName, {
          x: body.x === undefined ? null : Number(body.x),
          y: body.y === undefined ? null : Number(body.y),
          width: body.width === undefined ? null : Number(body.width),
          height: body.height === undefined ? null : Number(body.height),
        });
        await log.append('image.add', { docId: doc.id, date: dateKey(d), user: user.id, asset: assetName });
        return json(res, 200, { ok: true, asset: assetName, ...placed });
      }

      if (p === '/api/image/place' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body.id ?? '');
        if (!id) return json(res, 400, { error: 'missing id' });
        const image = db.getImage(user.id, id);
        if (!image) return json(res, 404, { error: '没有这张照片' });
        if (db.getDay(user.id, image.date)?.phase === 'done') return json(res, 409, { error: '今天已归档，请先加班再编辑照片' });
        for (const [key, min, max] of [['width', 160, 1200], ['height', 200, 1600]] as const) {
          if (body[key] !== undefined && (!Number.isFinite(Number(body[key])) || Number(body[key]) < min || Number(body[key]) > max)) {
            return json(res, 400, { error: `相纸${key === 'width' ? '宽度' : '高度'}超出范围` });
          }
        }
        if (body.tapeLayout !== undefined && !['top', 'top-left', 'top-right', 'sides'].includes(String(body.tapeLayout))) return json(res, 400, { error: '胶带位置无效' });
        if (body.tapeCount !== undefined && ![1, 2].includes(Number(body.tapeCount))) return json(res, 400, { error: '胶带数量无效' });
        for (const key of ['x', 'y', 'order']) {
          if (body[key] !== undefined && !Number.isFinite(Number(body[key]))) return json(res, 400, { error: '照片位置无效' });
        }
        if (body.labelDate !== undefined || body.labelText !== undefined) {
          await day.setImageLabel(id, {
            labelDate: body.labelDate === undefined ? undefined : String(body.labelDate),
            labelText: body.labelText === undefined ? undefined : String(body.labelText),
          });
        }
        await day.setImagePlacement(id, {
          frame: body.frame === undefined ? undefined : String(body.frame),
          size: body.size === undefined ? undefined : Number(body.size),
          rot: body.rot === undefined ? undefined : Number(body.rot),
          width: body.width === undefined ? undefined : Number(body.width),
          height: body.height === undefined ? undefined : Number(body.height),
          tapeLayout: body.tapeLayout === undefined ? undefined : String(body.tapeLayout),
          tapeCount: body.tapeCount === undefined ? undefined : Number(body.tapeCount),
        });
        if (body.x !== undefined || body.y !== undefined || body.order !== undefined) {
          await day.setImagePosition(id, Number(body.x ?? image.x ?? 0), Number(body.y ?? image.y ?? 0), body.order === undefined ? undefined : Number(body.order));
        }
        return json(res, 200, { ok: true });
      }

      if (p === '/api/image/delete' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body.id ?? '');
        if (!id) return json(res, 400, { error: 'missing id' });
        if (!db.getImage(user.id, id)) return json(res, 404, { error: '没有这张照片' });
        await day.deleteImage(id);
        await log.append('image.add', { deleted: id, user: user.id, via: 'page' });
        return json(res, 200, { ok: true });
      }

      // 撤销删除：按原 id 和资源名把这一行插回去。文件一直都在 data/assets，删的只是库里的摆放。
      if (p === '/api/image/restore' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body.id ?? '');
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return json(res, 400, { error: '照片 id 无效' });
        const asset = String(body.asset ?? '');
        if (!asset || asset.length > 200 || asset.includes('/') || asset.includes('\\')) {
          return json(res, 400, { error: '原图名无效' });
        }
        if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
          return json(res, 400, { error: 'missing date' });
        }
        const date = body.date;
        const dayRow = db.getDay(user.id, date);
        if (!dayRow) return json(res, 404, { error: '没有这一天' });
        if (dayRow.phase === 'done') return json(res, 409, { error: '今天已归档，请先加班再编辑照片' });
        // images.id 是全局主键：不能拿别人的 id 把自己的行顶掉。
        const taken = db.db.prepare('SELECT user_id FROM images WHERE id = ?').get(id) as
          | { user_id: string }
          | undefined;
        if (taken && taken.user_id !== user.id) return json(res, 409, { error: '照片 id 已被占用' });
        // 新资源名带主人前缀；不是自己的就别把行插回来，免得借 restore 读到别人的文件。
        if (/^[a-z0-9]{6}-/i.test(asset) && !asset.startsWith(`${user.id.slice(-6)}-`)) {
          return json(res, 404, { error: '原图不在了' });
        }
        try {
          await stat(join(db.assetsDir, asset));
        } catch {
          return json(res, 404, { error: '原图不在了' });
        }

        const optional = (v: unknown): number | null => {
          if (v === undefined || v === null || v === '') return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const width = optional(body.width);
        const height = optional(body.height);
        for (const [key, value, min, max] of [
          ['width', width, 160, 1200],
          ['height', height, 200, 1600],
        ] as const) {
          if (body[key] !== undefined && body[key] !== null && body[key] !== '' && (value === null || value < min || value > max)) {
            return json(res, 400, { error: `相纸${key === 'width' ? '宽度' : '高度'}超出范围` });
          }
        }
        const frame = body.frame === undefined || body.frame === null || body.frame === '' ? null : String(body.frame);
        if (frame && !['sage-tape', 'daisy', 'terracotta-tape'].includes(frame)) {
          return json(res, 400, { error: '相框款式无效' });
        }
        const tapeLayout =
          body.tapeLayout === undefined || body.tapeLayout === null || body.tapeLayout === '' ? null : String(body.tapeLayout);
        if (tapeLayout && !['top', 'top-left', 'top-right', 'sides'].includes(tapeLayout)) {
          return json(res, 400, { error: '胶带位置无效' });
        }
        const tapeCount = body.tapeCount === undefined || body.tapeCount === null || body.tapeCount === '' ? 1 : Number(body.tapeCount);
        if (![1, 2].includes(tapeCount)) return json(res, 400, { error: '胶带数量无效' });
        const size = optional(body.size);
        const rot = optional(body.rot);
        if (body.size !== undefined && body.size !== null && body.size !== '' && (size === null || size <= 0)) {
          return json(res, 400, { error: '相纸大小无效' });
        }
        if (body.rot !== undefined && body.rot !== null && body.rot !== '' && rot === null) {
          return json(res, 400, { error: '相纸角度无效' });
        }
        const ord = optional(body.ord);
        if (body.ord !== undefined && body.ord !== null && body.ord !== '' && ord === null) {
          return json(res, 400, { error: '叠放顺序无效' });
        }

        db.restoreImage({
          id,
          userId: user.id,
          date,
          asset,
          x: optional(body.x),
          y: optional(body.y),
          size: size ?? 100,
          rot: rot ?? 0,
          frame,
          labelDate: typeof body.labelDate === 'string' ? body.labelDate : undefined,
          labelText: typeof body.labelText === 'string' ? body.labelText : undefined,
          width,
          height,
          tapeLayout,
          tapeCount,
          ord: ord ?? 0,
        });
        if (typeof body.labelDate === 'string' || typeof body.labelText === 'string') {
          await day.setImageLabel(id, {
            labelDate: typeof body.labelDate === 'string' ? body.labelDate : undefined,
            labelText: typeof body.labelText === 'string' ? body.labelText : undefined,
          });
        }
        await log.append('image.restore', { date, user: user.id, id, asset });
        return json(res, 200, { ok: true });
      }

      return json(res, 404, { error: 'not found' });
    }

    // 日记图片：文件在数据根的 data/assets；只有图片的主人能读到
    if (p.startsWith('/asset/')) {
      const user = requireUser(req, res);
      if (!user) return;
      const name = decodeURIComponent(p.slice('/asset/'.length));
      if (!name || name.includes('/') || name.includes('\\')) return res.writeHead(404).end('not found');
      if (!db.findImageByAsset(user.id, name)) return res.writeHead(404).end('not found');
      return await sendFile(res, db.assetsDir, name);
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    const error = e as Error & { code?: string };
    return json(res, error.code === 'body_too_large' ? 413 : 500, { error: error.message, ...(error.code === 'body_too_large' ? { code: 'body_too_large' } : {}) });
  }
});

/** 页面服务也跑定时补算：只开着页面，午夜也要自动下班。按用户逐个走。 */
const TICK_MS = Number(process.env.DOUBEAR_TICK_MS ?? 15_000);
let legacyTickRunning = false;

async function tickOnce(labelText: string) {
  // 模型可能跑过一个 tick，避免同一份旧日记被重复排队归档。
  if (legacyTickRunning) return;
  legacyTickRunning = true;
  try {
    for (const userId of db.openDayOwners()) {
      try {
        const r = await servicesFor(userId).session.tick();
        if (r.action !== 'none' && r.action !== 'waiting') {
          console.log(JSON.stringify({ at: new Date().toISOString(), label: labelText, user: userId, ...r }));
        }
      } catch (e) {
        console.error(JSON.stringify({ at: new Date().toISOString(), label: labelText, user: userId, error: (e as Error).message }));
      }
    }
  } finally {
    legacyTickRunning = false;
  }
}

server.listen(port, host, () => {
  console.log(JSON.stringify({ listening: `http://${host}:${port}`, db: db.file, root, tickMs: TICK_MS }));
  void tickOnce('boot');
  function review() {
    void noteReview.tick(notes.today).catch(error => console.error('便利贴每日整理待重试', (error as Error).message));
  }
  review();
  setInterval(() => { void tickOnce('tick'); review(); }, TICK_MS);
});
