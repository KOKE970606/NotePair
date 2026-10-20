import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultRoot, loadConfig } from './config.ts';
import { CARD_TITLE, dateKey, DayService } from './day.ts';
import { DouBearStore } from './store.ts';
import { EventLog } from './events.ts';
import { SessionResolver, SessionStore } from './state.ts';
import { SessionService } from './session.ts';
import { Clockout } from './clockout.ts';
import { systemClock } from './clock.ts';
import { createModelRuntime } from './model.ts';
import { createAdmin } from './admin.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const WEB = resolve(HERE, '..', 'web');
const ASSETS = resolve(REPO, 'assets');

const cfg = loadConfig(process.env.DOUBEAR_ROOT);
const root = cfg.paths.root || defaultRoot();
const port = Number(process.env.DOUBEAR_WEB_PORT ?? 6820);

const log = new EventLog(root);
// 换库之后：日记只在自己的库里，服务启动不再连思源
const db = new DouBearStore(root);
const day = new DayService(db);
const store = new SessionStore(root, 'doubear');
const resolver = new SessionResolver(day, store);
const model = createModelRuntime({ root });
const clockout = new Clockout(day, log, model.summarize);
const session = new SessionService(day, systemClock, store, resolver, clockout, log, {
  retryPending: () => model.isConfigured(),
});
const admin = createAdmin({ root });

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function label(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
}

function parseDate(s: string | null | undefined): Date {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

async function stateOf(d: Date) {
  const today = dateKey(new Date());
  const key = dateKey(d);
  const row = db.getDay(key);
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

function json(res: any, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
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

async function readBody(req: any): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

/** 仓库：只读自己的库，不碰正文。 */
function historyList() {
  return db.listCards().map((r) => ({ date: r.date, version: r.version, label: label(parseDate(r.date)) }));
}

function historyCard(date: string) {
  const row = db.getDay(date);
  if (!row || row.card_version === 0) return null;
  return {
    date,
    label: label(parseDate(date)),
    version: row.card_version,
    summary: row.summary ?? '',
    carry: row.carry ?? '',
    title: CARD_TITLE,
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html') return await sendFile(res, WEB, 'index.html');
    if (p === '/admin' || p === '/admin/') return await sendFile(res, WEB, 'admin.html');
    if (p.startsWith('/web/')) return await sendFile(res, WEB, p.slice('/web/'.length));
    if (p.startsWith('/assets/')) return await sendFile(res, ASSETS, p.slice('/assets/'.length));

    // 管理页接口：只走本机；未登录会被 admin 自己挡住
    if (p.startsWith('/api/admin/')) {
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await admin.handle(req, res, url, body);
    }

    // 日记图片：文件在数据根的 data/assets，不再进思源资源目录
    if (p.startsWith('/asset/')) {
      const name = decodeURIComponent(p.slice('/asset/'.length));
      return await sendFile(res, db.assetsDir, name);
    }

    if (p === '/api/day' && req.method === 'GET') {
      return json(res, 200, await stateOf(parseDate(url.searchParams.get('date'))));
    }

    if (p === '/api/day' && req.method === 'POST') {
      const body = await readBody(req);
      const d = parseDate(typeof body.date === 'string' ? body.date : null);
      const text = String(body.text ?? '');
      const doc = await day.ensureDay(d);
      if ((await day.getPhase(doc.id)) === 'done') return json(res, 409, { error: '今天已归档，只读' });
      await day.saveDraft(doc.id, text);
      // 勾选/标题在文本前缀里，高亮范围随正文一起存
      if (body.marks !== undefined) await day.setMarks(doc.id, body.marks);
      await resolver.saveFromDoc(doc.id);
      await log.append('draft.save', { docId: doc.id, date: dateKey(d), length: text.length, via: 'web' });
      return json(res, 200, { ok: true, savedAt: new Date().toISOString() });
    }

    if (p === '/api/image/move' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.id ?? '');
      if (!id) return json(res, 400, { error: 'missing id' });
      await day.setImagePosition(id, Number(body.x ?? 0), Number(body.y ?? 0));
      // 拖一下就把这张放到最上面
      await day.bringToFront(id);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/action' && req.method === 'POST') {
      const body = await readBody(req);
      const d = parseDate(typeof body.date === 'string' ? body.date : null);
      const action = String(body.action ?? '');
      if (action === 'start') {
        await session.startDay(d);
        return json(res, 200, { ok: true, state: await stateOf(d) });
      }
      if (action === 'clockout') {
        const st = await stateOf(d);
        if (!st.canClockout) return json(res, 409, { error: '现在不能下班', state: st });
        const r = await session.clockOutNow();
        return json(res, 200, { ok: true, result: r, state: await stateOf(d) });
      }
      if (action === 'overtime') {
        try {
          await session.overtime();
        } catch (e) {
          return json(res, 409, { error: (e as Error).message, state: await stateOf(d) });
        }
        return json(res, 200, { ok: true, state: await stateOf(d) });
      }
      return json(res, 400, { error: 'unknown action' });
    }

    if (p === '/api/history' && req.method === 'GET') {
      return json(res, 200, { items: historyList() });
    }

    if (p === '/api/history/card' && req.method === 'GET') {
      const card = historyCard(url.searchParams.get('date') ?? '');
      return card ? json(res, 200, card) : json(res, 404, { error: '没有这一天的卡片' });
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
      const assetName = `${Date.now().toString(36)}-${name}`;
      await mkdir(db.assetsDir, { recursive: true });
      await writeFile(join(db.assetsDir, assetName), Buffer.from(b64, 'base64'));
      const placed = await day.addImage(doc.id, assetName, {
        x: body.x === undefined ? null : Number(body.x),
        y: body.y === undefined ? null : Number(body.y),
        width: body.width === undefined ? null : Number(body.width),
        height: body.height === undefined ? null : Number(body.height),
      });
      await log.append('image.add', { docId: doc.id, date: dateKey(d), asset: assetName });
      return json(res, 200, { ok: true, asset: assetName, ...placed });
    }

    if (p === '/api/image/place' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.id ?? '');
      if (!id) return json(res, 400, { error: 'missing id' });
      const image = db.getImage(id);
      if (!image) return json(res, 404, { error: '没有这张照片' });
      if (db.getDay(image.date)?.phase === 'done') return json(res, 409, { error: '今天已归档，请先加班再编辑照片' });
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
      await day.deleteImage(id);
      await log.append('image.add', { deleted: id, via: 'page' });
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, 500, { error: (e as Error).message });
  }
});

/** 页面服务也跑定时补算：只开着页面，午夜也要自动下班。 */
const TICK_MS = Number(process.env.DOUBEAR_TICK_MS ?? 15_000);

async function tickOnce(labelText: string) {
  try {
    const r = await session.tick();
    if (r.action !== 'none' && r.action !== 'waiting') {
      console.log(JSON.stringify({ at: new Date().toISOString(), label: labelText, ...r }));
    }
  } catch (e) {
    console.error(JSON.stringify({ at: new Date().toISOString(), label: labelText, error: (e as Error).message }));
  }
}

server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ listening: `http://127.0.0.1:${port}`, db: db.file, root, tickMs: TICK_MS }));
  void tickOnce('boot');
  setInterval(() => void tickOnce('tick'), TICK_MS);
});
