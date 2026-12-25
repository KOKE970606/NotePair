import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { MIMEType } from 'node:util';

import { defaultRoot, loadConfig } from './config.ts';
import { DouBearStore } from './store.ts';
import { EventLog } from './events.ts';
import { createNotesApi, NOTE_ASSET_ENCODED_MAX, NOTE_ASSET_MAX, NOTE_BODY_MAX, NoteStore } from './notes.ts';
import { reviewLanguage, saveReviewLanguage, validLanguage } from './review-language.ts';
import { NoteReview } from './note-review.ts';
import { createSketchAssist } from './sketch-assist.ts';
import { KnowledgeBase } from './kb.ts';
import { createModelRuntime } from './model.ts';
import { subscriptionAccess } from './codex-vision.ts';
import { loadSettings } from './settings.ts';
import { createWorkJournal } from './work-journal.ts';
import { createFolderSync } from './folder-sync.ts';
import { createCodexArchive, desktopThumbnail } from './codex-archive.ts';
import { createAdmin, hostErrorPayload } from './admin.ts';
import { LetterStore } from './letters.ts';
import { adminAccess, adminAllowed } from './net.ts';
import { AutoBackup, backupNow } from './backup.ts';
import { hostBridge } from './official-host.ts';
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

// 单机版只能由桌面程序经专用进程通道拉起。口令仅在内存中，端口交给系统分配。
const solo = process.env.DOUBEAR_SOLO === '1';
if (solo && (!process.send || !process.env.DOUBEAR_ROOT)) throw new Error('单机版要从 NotePair 打开');
const ticket = solo ? randomBytes(32).toString('hex') : '';
const cfg = solo ? { paths: { root: process.env.DOUBEAR_ROOT! } } : loadConfig(process.env.DOUBEAR_ROOT);
const root = cfg.paths.root || defaultRoot();
const port = solo ? 0 : Number(process.env.DOUBEAR_WEB_PORT ?? 6820);
const UPDATES = resolve(root, 'desktop-updates');
// 桌面程序要在局域网里用：默认监听所有网卡，记录接口仍要登录
const host = solo ? '127.0.0.1' : process.env.DOUBEAR_HOST || '0.0.0.0';
const managed = !solo && process.env.DOUBEAR_MANAGED_HOST === '1'
  ? hostBridge(REPO, root, HOST_VERSION) : null;

const log = new EventLog(root);
const db = new DouBearStore(root);
const model = createModelRuntime({ root, settingsRoot: solo ? root : process.env.DOUBEAR_MODEL_SETTINGS_ROOT || undefined });
const timezone = process.env.DOUBEAR_TIMEZONE || 'Asia/Singapore';
// 来信：所有用户共用一组。检核主机（scripts/check.ps1）设 DOUBEAR_LETTER_DRAFTS=1，读接口才带上草稿；正式主机永远只给已寄出的。
const letters = new LetterStore(db.db, { timezone });
const letterDrafts = process.env.DOUBEAR_LETTER_DRAFTS === '1';
// 管理页只许本机和局域网打开（DOUBEAR_ADMIN_ACCESS=local 时只许本机）。别的地址当它不存在，回 404。
const adminScope = adminAccess(solo ? 'local' : process.env.DOUBEAR_ADMIN_ACCESS);
const startedAt = Date.now();
// 每日自动备份：今天还没备过就备一份到 <数据根>\backups\（见 backup.ts）。DOUBEAR_AUTO_BACKUP=0 关掉（测试里用）。
const autoBackup = process.env.DOUBEAR_AUTO_BACKUP === '0' ? null : new AutoBackup(root, (message) => {
  console.error('每日备份没成功，过一会儿再试', message);
  void log.append('error', { what: 'backup', message }).catch(() => {});
});
/** 主机自己的报错记一笔进 events/，管理页「错误记录」里和模型失败一起看。只记哪一类、哪个接口、错误信息。 */
function logError(what: string, error: unknown, extra: Record<string, string> = {}) {
  void log.append('error', hostErrorPayload(root, what, error, extra)).catch(() => {});
}
// 便利贴：日界按明确的 IANA 时区（首版 Asia/Singapore，可用环境变量改），不跟随主机本地时区。
const noteStore = new NoteStore(db.db, db.noteAssetsDir);
const owner = solo ? await personalUser() : null;
// 正式单机版才有私有缩图通道，检核和测试副本沿用普通主机的重试上限。
const installed = owner && process.env.DOUBEAR_CODEX_PREVIEW === '1' ? owner : null;
const noteReview = new NoteReview(db.db, noteStore, model.summarize, model.isConfigured, Date.now,
  () => installed && subscriptionAccess(loadSettings(root)) === 'ready' ? installed.id : undefined);
// 知识库：打了星的，跨日后由熊清理、打标签寄进来。
const kb = new KnowledgeBase(db.db, noteStore, model.complete, model.isConfigured);
const notes = createNotesApi({
  store: noteStore,
  log,
  timezone,
  readReview: (user, date) => noteReview.read(user, date),
  readPreview: (user, date) => noteReview.readPreview(user, date),
  runPreview: (user, date, today) => noteReview.preview(user, date, today),
  previewSketch: createSketchAssist(model),
  rerunReview: (user, date) => noteReview.rerun(user, date),
  kb,
});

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

function bodyTooLarge() {
  return Object.assign(new Error('请求体过大'), { code: 'body_too_large' });
}

async function readBytes(req: AsyncIterable<Buffer>, maxBytes = Infinity): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    // 在遍历中抛错会销毁连接，客户端把 413 当成断线反复补传。超限后只排空，不再缓存。
    if (bytes > maxBytes) chunks.length = 0;
    else chunks.push(chunk);
  }
  if (bytes > maxBytes) throw bodyTooLarge();
  return Buffer.concat(chunks, bytes);
}

async function readBody(req: AsyncIterable<Buffer>, maxBytes?: number): Promise<any> {
  const raw = (await readBytes(req, maxBytes)).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

// 最长备注即使每个字符都写成 JSON 的六字节转义也能上传。文件与表单另设上限。
const ASSET_META_MAX = NOTE_BODY_MAX * 6 + 16 * 1024;
async function readAssetForm(req: AsyncIterable<Buffer>, contentType: string) {
  let type: MIMEType;
  try { type = new MIMEType(contentType); } catch { return null; }
  const separator = type.params.get('boundary');
  if (type.essence !== 'multipart/form-data' || !separator || !/^[\x20-\x7e]{1,70}$/.test(separator)) return null;
  const data = await readBytes(req, NOTE_ASSET_MAX + ASSET_META_MAX + 8192);
  // 只收两个字段。解析前先限制分隔符数量，避免大量小字段膨胀成对象。
  const boundary = Buffer.from('--' + separator);
  let offset = 0;
  for (let i = 0; i < 3; i++) {
    const pos = data.indexOf(boundary, offset);
    if (pos < 0) return null;
    offset = pos + boundary.length;
  }
  if (data.indexOf(boundary, offset) !== -1) return null;
  let fields: FormData;
  try {
    fields = await new Response(data, { headers: { 'Content-Type': contentType } }).formData();
  } catch { return null; }
  const raw = fields.get('meta'), file = fields.get('file');
  if (typeof raw !== 'string' || !(file instanceof Blob) || [...fields.keys()].length !== 2) return null;
  if (Buffer.byteLength(raw) > ASSET_META_MAX || file.size > NOTE_ASSET_MAX) throw bodyTooLarge();
  const meta = JSON.parse(raw);
  if (!meta || typeof meta.expectedOwnerId !== 'string' || Object.hasOwn(meta, 'data') || file.type !== meta.mime) return null;
  return { ...meta, data: Buffer.from(await file.arrayBuffer()) };
}

async function personalUser(): Promise<SessionUser> {
  const name = '我的手账';
  const found = db.getUserByName(name);
  if (found) return { id: found.id, name };
  if (db.countUsers()) throw new Error('单机目录里已有其他账号，请检查目录');
  // 沿用现有用户表和记录归属，不设可用于网页登录的固定密码。
  return (await register(db, name, randomBytes(32).toString('hex'))).user;
}
const archive = installed ? createCodexArchive({
  root, store: noteStore, user: installed.id, today: notes.today, thumbnail: desktopThumbnail,
}) : null;
const folderSync: ReturnType<typeof createFolderSync> | undefined = installed && process.env.DOUBEAR_FOLDER_SYNC === '1'
  ? createFolderSync({ root, notes: noteStore, user: installed.id,
    prepare: async () => { await workJournal?.prepareFolder(); } }) : undefined;
// 复用正式单机版的运行边界。照片、工作对话分别授权。
const workJournal = owner && archive ? createWorkJournal({
  root, user: owner.id, notes: noteStore, today: notes.today, timezone, folderSync: folderSync?.enabled,
}) : undefined;
// 检核主机（scripts/check.ps1）设 DOUBEAR_CHECK_TOOLS=1：管理页多两个检核按钮。知识库一页寄一次；后台一页整理和寄送各跑一次。
const admin = createAdmin({
  solo, soloUserId: owner?.id, codexProgress: archive?.progress, workJournal,
  hostUpdate: managed?.admin,
  root, letters, kb: () => kb, noteReview: () => noteReview, today: () => notes.today(), checkTools: process.env.DOUBEAR_CHECK_TOOLS === '1',
  db: db.db, version: HOST_VERSION, startedAt, timezone, access: adminScope, autoBackup, log,
});
function currentUser(req: any): SessionUser | null {
  if (owner) return owner;
  return sessionUser(db, req.headers?.cookie);
}

const server = createServer(async (req, res) => {
  if (solo && (req.headers['x-doubear-local'] !== ticket ||
      req.headers.host !== '127.0.0.1:' + req.socket.localPort)) {
    return json(res, 404, { error: 'not found' });
  }
  if (managed && !managed.accepting() && !managed.allowRead(req)) {
    return json(res, 503, { error: '主机正在升级，请稍后重试' }, { 'Retry-After': '5' });
  }
  // 探针和管理页轮询不能反过来阻塞收写。业务请求一直跟踪到处理和回包都完成。
  const tracked = managed?.accepting() && !(req.method === 'GET' && req.url === '/api/admin/host-update') ? managed : null;
  tracked?.enter();
  let p = '/';
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    p = url.pathname;
    if (solo && ((p.startsWith('/api/auth/') && p !== '/api/auth/status') ||
        /^\/api\/admin\/(setup|login|logout|password)$/.test(p))) {
      return json(res, 404, { error: 'not found' });
    }
    const adminPath = p === '/admin' || p === '/admin/' || p.startsWith('/api/admin/') || p === '/web/admin.html';
    if (adminPath && !adminAllowed(req.socket.remoteAddress, adminScope)) return json(res, 404, { error: 'not found' });
    // 首页只是登录页：桌面程序没登录时打开它，登录好就回到小镇。
    if (p === '/' || p === '/index.html') return await sendFile(res, WEB, 'index.html');
    if (p === '/admin' || p === '/admin/') return await sendFile(res, WEB, 'admin.html');
    if (p.startsWith('/web/')) return await sendFile(res, WEB, p.slice('/web/'.length));
    if (p.startsWith('/assets/')) return await sendFile(res, ASSETS, p.slice('/assets/'.length));

    if (managed && p.startsWith('/api/official-update/')) return await managed.client(req, res, url);
    if (managed && p.startsWith('/desktop/')) return json(res, 404, { error: 'not found' });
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

    // 只允许正式个人单机版的 CLI 桥。网页、检核与自部署都不接受目录授权。
    if (p === '/api/admin/folder-sync') {
      if (!folderSync || req.headers['x-notepair-cli'] !== '1' || req.headers.origin !== undefined || url.search)
        return json(res, 404, { error: 'not found' });
      if (req.method === 'GET') return json(res, 200, folderSync.status());
      if (req.method !== 'POST') return json(res, 400, { error: 'request' });
      let action: unknown;
      try { action = await readBody(req, 8192); }
      catch { return json(res, 400, { error: 'request' }); }
      const code = await folderSync.control(action);
      return json(res, code, code === 200 ? folderSync.status() : { error: 'request' });
    }

    // 管理页接口：上面已经只放本机和局域网进来；没登录管理密码的由 admin 自己挡住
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

    // 便利贴：身份只认 doubear_user 会话，不读请求体自报用户。
    if (p.startsWith('/api/')) {
      const user = currentUser(req);
      if (!user) return json(res, 401, { error: '请先登录', needLogin: true });
      if (p === '/api/notes/interface-language' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (body?.expectedOwnerId !== user.id || currentUser(req)?.id !== user.id) return json(res, 401, { error: '账号已切换' });
          if (!validLanguage(body.language)) return json(res, 400, { error: '不支持的界面语言' });
          saveReviewLanguage(db.db, user.id, body.language);
        }
        return json(res, 200, { ownerId: user.id, language: reviewLanguage(db.db, user.id) });
      }
      if (p === '/api/letters' && req.method === 'GET') {
        return json(res, 200, { letters: letters.forReader({ drafts: letterDrafts }) });
      }
      if (p.startsWith('/api/notes/')) {
        const limit = p === '/api/notes/sketch-assist' ? 1_000_000 : NOTE_ASSET_ENCODED_MAX + 1_000_000;
        const type = req.headers['content-type'] || '';
        const form = req.method === 'POST' && p === '/api/notes/asset/create' && /^multipart\//i.test(type);
        const body = form ? await readAssetForm(req, type) : req.method === 'POST' ? await readBody(req, limit) : {};
        if (req.method === 'POST' && ['/api/notes/photos/tags', '/api/notes/photos/organize', '/api/notes/photos/caption', '/api/notes/photos/purge-duplicate'].includes(p)
            && (body?.expectedOwnerId !== user.id || currentUser(req)?.id !== user.id))
          return json(res, 401, { error: '账号已切换' });
        if (p === '/api/notes/asset/create' && !body) return json(res, 400, { error: '图片表单无效', code: 'invalid_asset' });
        if (req.method === 'POST' && ['/api/notes/kb/plan', '/api/notes/kb/remove', '/api/notes/kb/apply'].includes(p)
            && (body?.expectedOwnerId !== user.id || currentUser(req)?.id !== user.id)) {
          return json(res, 401, { error: '账号已切换' });
        }
        // 主动整理始终带发起设备此刻的语言，不依赖后台同步请求是否已经到达。
        if (req.method === 'POST' && ['/api/notes/review', '/api/notes/kb/run', '/api/notes/kb/summary'].includes(p)
            && body?.interfaceLanguage !== undefined) {
          if (body.expectedOwnerId !== user.id || currentUser(req)?.id !== user.id) return json(res, 401, { error: '账号已切换' });
          if (!validLanguage(body.interfaceLanguage)) return json(res, 400, { error: '不支持的界面语言' });
          saveReviewLanguage(db.db, user.id, body.interfaceLanguage);
        }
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
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    const error = e as Error & { code?: string };
    if (res.headersSent || res.writableEnded) {
      logError('http', error, { path: p });
      return;
    }
    // JSON 解析报错可能夹带原文，草图预览不把它写进日志或带回页面。
    if (p === '/api/notes/sketch-assist' && error instanceof SyntaxError) return json(res, 400, { error: '这张草图没有传完整' });
    if (p === '/api/notes/asset/create' && error instanceof SyntaxError) return json(res, 400, { error: '图片信息无效', code: 'invalid_asset' });
    if (error.code === 'body_too_large') return json(res, 413, { error: error.message, code: 'body_too_large' });
    logError('http', error, { path: p });
    return json(res, 500, { error: error.message });
  } finally {
    if (tracked) {
      if (!res.writableFinished && !res.destroyed) await finished(res, { cleanup: true }).catch(() => {});
      tracked.leave();
    }
  }
});

/** 每日整理的后台补算：跨日时整理昨天。 */
const TICK_MS = Number(process.env.DOUBEAR_TICK_MS ?? 15_000);
let reviewTimer: NodeJS.Timeout | undefined;

/** 自编译主机由包内启动入口直接载入。只在监听完成后返回实际端口。 */
export async function publicHostController() {
  if (solo || managed) throw Error('此主机已有专用启动通道');
  if (!reviewTimer) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('未能取得主机端口');
  return {
    port: address.port,
    async close() {
      clearInterval(reviewTimer);
      const idle = setTimeout(() => server.closeAllConnections(), 3000);
      await new Promise<void>(done => server.close(() => done()));
      clearTimeout(idle);
      db.close();
    },
  };
}

if (solo) {
  // 只接受拉起本机服务的桌面父进程请求。记录到“发布前”，不挤掉手动备份。
  process.on('message', message => {
    const m = message as { type?: string; id?: string; version?: string };
    if (m?.type !== 'before-upgrade' || typeof m.id !== 'string' || !/^[a-f0-9]{32}$/.test(m.id) ||
        typeof m.version !== 'string' || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(m.version)) return;
    let ok = false;
    try {
      backupNow(root, { kind: 'release', note: m.version });
      ok = true;
    } catch (error) { logError('backup', error); }
    if (process.connected) process.send!({ type: 'upgrade-backup', id: m.id, ok }, () => {});
  });
  process.once('disconnect', () => {
    folderSync?.stop();
    archive?.stop();
    workJournal?.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
server.listen(port, host, () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('未能取得主机端口');
  function review() {
    if (managed && !managed.accepting()) return;
    // 先让已到账的原件和片段指纹参与查重。断盘或坏文件不能卡住本机记录。
    if (folderSync?.enabled()) void folderSync.tick();
    const syncing = folderSync?.status().state === 'running';
    managed?.enter();
    void Promise.allSettled([
      !syncing && workJournal?.tick().catch(() => logError('work-journal', new Error('对话记手账待重试'))),
      !syncing && archive?.tick().catch(() => logError('codex-photos', new Error('图片整理待重试'))),
      noteReview.tick(notes.today).catch(error => { console.error('便利贴每日整理待重试', (error as Error).message); logError('note-review', error); }),
      kb.tick(notes.today).catch(error => { console.error('知识库寄送待重试', (error as Error).message); logError('kb', error); }),
    ]).finally(() => managed?.leave());
    if (autoBackup) setImmediate(() => {
      if (managed && !managed.accepting()) return;
      const r = autoBackup.tick();
      if (r) console.log(JSON.stringify({ backup: r.name, files: r.files, bytes: r.bytes, removed: r.removed }));
    });
  }
  function startJobs() {
    if (solo) process.send!({ type: 'ready', port: address.port, ticket });
    else console.log(JSON.stringify({ listening: `http://${host}:${address.port}`, db: db.file, root, tickMs: TICK_MS }));
    review();
    reviewTimer = setInterval(review, TICK_MS);
  }
  if (managed) {
    let closing = false;
    managed.listen(address.port, startJobs, async () => {
      if (closing) return;
      closing = true;
      // 先停止监听并等业务收尾。浏览器可能留着只建立 TCP 的预连接，
      // server.close() 会继续等它，必须在收写完成后主动断开剩余连接才可换版。
      const stopped = new Promise<void>(done => server.close(() => done()));
      await managed.finishWork();
      server.closeAllConnections();
      await stopped;
      db.close();
      process.exit(0);
    });
  } else {
    startJobs();
  }
});
