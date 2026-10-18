import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultRoot, loadConfig } from './config.ts';
import { SiyuanClient } from './siyuan.ts';
import { dateKey, DayService, hpath } from './day.ts';
import { EventLog } from './events.ts';
import { SessionResolver, SessionStore } from './state.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const WEB = resolve(HERE, '..', 'web');
const ASSETS = resolve(REPO, 'assets');

const cfg = loadConfig();
const root = cfg.paths.root || defaultRoot();
const port = Number(process.env.DOUBEAR_WEB_PORT ?? 6820);

const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);
const log = new EventLog(root);

const NOTEBOOK = cfg.siyuan.notebook || (await su.ensureNotebook('DouBear'));
const day = new DayService(su, NOTEBOOK);
const store = new SessionStore(root);
const resolver = new SessionResolver(su, day, store, NOTEBOOK);

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function label(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
}

function parseDate(s: string | null): Date {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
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

/** 只允许读 web/ 与 assets/ 下的文件，挡掉 ../ 穿越。 */
async function sendFile(res: any, base: string, rel: string) {
  const target = normalize(join(base, rel));
  if (!target.startsWith(base)) {
    res.writeHead(403).end('forbidden');
    return;
  }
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

function json(res: any, code: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}

async function readBody(req: any): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const p = url.pathname;

  try {
    if (p === '/' || p === '/index.html') return await sendFile(res, WEB, 'index.html');
    if (p.startsWith('/web/')) return await sendFile(res, WEB, p.slice('/web/'.length));
    if (p.startsWith('/assets/')) return await sendFile(res, ASSETS, p.slice('/assets/'.length));

    if (p === '/api/day' && req.method === 'GET') {
      const d = parseDate(url.searchParams.get('date'));
      const ids = await su.idsByHPath(NOTEBOOK, hpath(d));
      const docId = ids[0];
      if (!docId) {
        return json(res, 200, { date: dateKey(d), label: label(d), phase: null, draft: '', writable: true });
      }
      const attrs = await day.getAttrsSafe(docId);
      const phase = attrs['custom-doubear-phase'] ?? 'not_started';
      return json(res, 200, {
        date: dateKey(d),
        label: label(d),
        phase,
        draft: (await day.readDraft(docId))?.markdown ?? '',
        writable: phase !== 'done',
      });
    }

    if (p === '/api/day' && req.method === 'POST') {
      const body = await readBody(req);
      const d = parseDate(typeof body.date === 'string' ? body.date : null);
      const text = String(body.text ?? '');
      const doc = await day.ensureDay(d);
      await day.saveDraft(doc.id, text);
      if ((await day.getPhase(doc.id)) !== 'done') await day.setPhase(doc.id, 'working');
      await resolver.saveFromDoc(doc.id);
      await log.append('draft.save', { docId: doc.id, date: dateKey(d), length: text.length, via: 'web' });
      return json(res, 200, { ok: true, savedAt: new Date().toISOString(), docId: doc.id });
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, 500, { error: (e as Error).message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ listening: `http://127.0.0.1:${port}`, notebook: NOTEBOOK, root }));
});
