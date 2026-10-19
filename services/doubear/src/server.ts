import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultRoot, loadConfig } from './config.ts';
import { SiyuanClient } from './siyuan.ts';
import { CARD_TITLE, dateKey, DayService, hpath, stripIdLine } from './day.ts';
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

const cfg = loadConfig();
const root = cfg.paths.root || defaultRoot();
const port = Number(process.env.DOUBEAR_WEB_PORT ?? 6820);

const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);
const log = new EventLog(root);
const NOTEBOOK = process.env.DOUBEAR_NOTEBOOK
  ? await su.ensureNotebook(process.env.DOUBEAR_NOTEBOOK)
  : cfg.siyuan.notebook || (await su.ensureNotebook('DouBear'));
const day = new DayService(su, NOTEBOOK);
const store = new SessionStore(root, NOTEBOOK);
const resolver = new SessionResolver(su, day, store, NOTEBOOK);
const model = createModelRuntime({ root });
const clockout = new Clockout(day, log, model.summarize);
const session = new SessionService(day, systemClock, store, resolver, clockout, log, {
  retryPending: () => model.isConfigured(),
});
const admin = createAdmin({ root });

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const A = {
  date: 'custom-doubear-date',
  phase: 'custom-doubear-phase',
  card: 'custom-doubear-card',
  cardSummary: 'custom-doubear-card-summary',
  cardCarry: 'custom-doubear-card-carry',
  cardVersion: 'custom-doubear-card-version',
} as const;

function label(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
}

function parseDate(s: string | null | undefined): Date {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

type Phase = 'not_started' | 'working' | 'clocking_out' | 'clockout_pending' | 'done';

async function stateOf(d: Date) {
  const today = dateKey(new Date());
  const key = dateKey(d);
  const ids = await su.idsByHPath(NOTEBOOK, hpath(d));
  const docId = ids[0];
  const base = { date: key, label: label(d), today, docId: docId ?? null };
  if (!docId) {
    return {
      ...base,
      phase: null as Phase | null,
      draft: '',
      hasCard: false,
      cardVersion: 0,
      canStart: true,
      canClockout: false,
      canOvertime: false,
      isToday: key === today,
      images: [] as Array<{ id: string; pos: string; order: number; asset: string; frame: string }>,
    };
  }
  const attrs = await day.getAttrsSafe(docId);
  const phase = (attrs[A.phase] as Phase) ?? 'not_started';
  const isToday = key === today;
  return {
    ...base,
    phase,
    draft: (await day.readDraft(docId))?.markdown ?? '',
    hasCard: Boolean(attrs[A.card]),
    cardVersion: Number(attrs[A.cardVersion] ?? '0'),
    canStart: phase !== 'done' && phase !== 'working',
    canClockout: phase === 'working' && isToday,
    canOvertime: (phase === 'done' || phase === 'clockout_pending') && isToday,
    isToday,
    images: await day.imagePlacements(docId),
    marks: await day.getMarks(docId),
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

/** 仓库列表：只读文档属性，不碰正文。 */
async function historyList() {
  const rows = await su.sql(
    `select id, ial, updated from blocks where box='${NOTEBOOK}' and type='d' ` +
      `and ial like '%custom-doubear-card=%' order by updated desc limit 60`,
  );
  const items = rows
    .map((r) => {
      const date = r.ial?.match(/custom-doubear-date="([^"]+)"/)?.[1] ?? '';
      const version = Number(r.ial?.match(/custom-doubear-card-version="([^"]+)"/)?.[1] ?? '0');
      return date ? { date, version } : null;
    })
    .filter(Boolean) as Array<{ date: string; version: number }>;
  const seen = new Set<string>();
  return items
    .filter((x) => (seen.has(x.date) ? false : seen.add(x.date)))
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map((x) => ({ ...x, label: label(parseDate(x.date)) }));
}

async function historyCard(date: string) {
  const d = parseDate(date);
  const ids = await su.idsByHPath(NOTEBOOK, hpath(d));
  const docId = ids[0];
  if (!docId) return null;
  const attrs = await day.getAttrsSafe(docId);
  if (!attrs[A.card]) return null;
  const read = async (id?: string) =>
    id ? stripIdLine(await su.kramdown(id)) : '';
  return {
    date,
    label: label(d),
    version: Number(attrs[A.cardVersion] ?? '1'),
    summary: await read(attrs[A.cardSummary]),
    carry: await read(attrs[A.cardCarry]),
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

    // 日记里的图片：只读地代理工作空间的 data/assets，图片真相仍在思源
    if (p.startsWith('/asset/')) {
      const name = decodeURIComponent(p.slice('/asset/'.length));
      return await sendFile(res, join(root, 'siyuan', 'data', 'assets'), name);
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
      // 勾选/标题在文本前缀里，高亮范围随正文一起存到文档属性
      if (body.marks !== undefined) await day.setMarks(doc.id, body.marks);
      await resolver.saveFromDoc(doc.id);
      await log.append('draft.save', { docId: doc.id, date: dateKey(d), length: text.length, via: 'web' });
      return json(res, 200, { ok: true, savedAt: new Date().toISOString() });
    }

    if (p === '/api/image/move' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.id ?? '');
      if (!id) return json(res, 400, { error: 'missing id' });
      const order = body.order === undefined ? undefined : Number(body.order);
      await day.setImagePosition(id, Number(body.x ?? 0), Number(body.y ?? 0), order);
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
      return json(res, 200, { items: await historyList() });
    }

    if (p === '/api/history/card' && req.method === 'GET') {
      const card = await historyCard(url.searchParams.get('date') ?? '');
      return card ? json(res, 200, card) : json(res, 404, { error: '没有这一天的卡片' });
    }

    if (p === '/api/image' && req.method === 'POST') {
      const body = await readBody(req);
      const d = parseDate(typeof body.date === 'string' ? body.date : null);
      const doc = await day.ensureDay(d);
      if ((await day.getPhase(doc.id)) === 'done') return json(res, 409, { error: '今天已归档，只读' });
      const b64 = String(body.data ?? '').replace(/^data:[^,]+,/, '');
      const name = String(body.name ?? 'image.png').replace(/[^\w.\-]/g, '_') || 'image.png';
      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const tmpDir = join(root, 'state', `upload-${Date.now()}`);
      await mkdir(tmpDir, { recursive: true });
      // 用原名落临时文件，思源会拿它当资源名
      const tmp = join(tmpDir, name);
      await writeFile(tmp, Buffer.from(b64, 'base64'));
      try {
        const asset = await su.uploadAsset(tmp);
        const placed = await day.addImage(doc.id, asset, {
          para: Number(body.para ?? 0),
          side: body.side === 'left' ? 'left' : 'right',
        });
        // 拖进来的落点：绝对坐标写进图片块属性
        if (body.x !== undefined && body.y !== undefined) {
          await day.setImagePosition(placed.id, Number(body.x), Number(body.y));
        }
        await log.append('image.add', { docId: doc.id, date: dateKey(d), asset, pos: placed.pos });
        return json(res, 200, { ok: true, asset, ...placed });
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    }

    if (p === '/api/image/place' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.id ?? '');
      if (!id) return json(res, 400, { error: 'missing id' });
      // 只改属性：位置 / 相框 / 大小档 / 角度；绝不用 updateBlock 改这张图
      await day.setImagePlacement(id, {
        pos: body.pos === undefined ? undefined : String(body.pos),
        frame: body.frame === undefined ? undefined : String(body.frame),
        size: body.size === undefined ? undefined : Number(body.size),
        rot: body.rot === undefined ? undefined : Number(body.rot),
      });
      return json(res, 200, { ok: true });
    }

    if (p === '/api/image/delete' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.id ?? '');
      if (!id) return json(res, 400, { error: 'missing id' });
      // 删的是文档里的图片块本身；不是 updateBlock 改图
      await su.deleteBlock(id);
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

async function tickOnce(label: string) {
  try {
    const r = await session.tick();
    if (r.action !== 'none' && r.action !== 'waiting') {
      console.log(JSON.stringify({ at: new Date().toISOString(), label, ...r }));
    }
  } catch (e) {
    console.error(JSON.stringify({ at: new Date().toISOString(), label, error: (e as Error).message }));
  }
}

server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ listening: `http://127.0.0.1:${port}`, notebook: NOTEBOOK, root, tickMs: TICK_MS }));
  void tickOnce('boot');
  setInterval(() => void tickOnce('tick'), TICK_MS);
});
