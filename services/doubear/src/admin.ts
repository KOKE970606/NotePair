import {
  ADMIN_COOKIE,
  clearedCookie,
  createSessions,
  isPasswordSet,
  readCookie,
  sessionCookie,
  setPassword,
  verifyPassword,
} from './auth.ts';
import { listModels, type FetchLike } from './gateway.ts';
import { aggregateStats, failedCalls, readModelCalls, type ModelCall } from './ledger.ts';
import { readFileSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { BACKUP_KINDS, backupNow, backupTime, defaultBackupDir, describeBackup, backupGroups, type AutoBackup, type BackupKind } from './backup.ts';
import type { EventLog } from './events.ts';
import { isLoopback, type AdminAccess } from './net.ts';
import type { HostStatus } from './official-host.ts';
import type { KnowledgeBase } from './kb.ts';
import { reviewWaitStatus, type NoteReview } from './note-review.ts';
import type { createWorkJournal } from './work-journal.ts';
import { CLIP_COLOR } from './notes.ts';
import { loadSketchAssistPrompt, SKETCH_ASSIST_FILE } from './prompt.ts';
import { LETTER_ADVICE, LETTER_LIMITS, LetterError, dayInZone, letterAdvice, type Letter, type LetterStore } from './letters.ts';
import {
  DAILY_SUMMARY,
  SKETCH_ASSIST,
  MODULES,
  gatewayCredentials,
  isConfigured,
  loadSettings,
  maskKey,
  saveCallModel,
  saveGateway,
  saveAntigravityPhotos,
  savePersonalModel,
  type Provider,
} from './settings.ts';

const PROMPTS = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'prompts');
function promptText(file: string): string {
  try {
    return file === SKETCH_ASSIST_FILE ? loadSketchAssistPrompt() : readFileSync(resolve(PROMPTS, file), 'utf8');
  } catch { return '（找不到这份提示词）'; }
}

type Req = { method?: string; headers?: Record<string, any>; socket?: { remoteAddress?: string } };
type Res = any;

function sendJson(res: Res, code: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/* ---------------- 主机自己的报错 ---------------- */

/**
 * 主机记进 events/ 的一笔错误：只写哪一类、哪个接口、错误信息。
 * 不写请求体、正文、密钥：JSON 解析错误的原话里会带着请求体的片段，换成一句话；模型密钥出现在信息里就打码。
 */
export function hostErrorPayload(root: string, what: string, error: unknown, extra: Record<string, string> = {}): Record<string, string> {
  let message: string;
  if (error instanceof SyntaxError) message = '请求体不是合法的 JSON';
  else {
    message = String((error as Error)?.message ?? error ?? '').replace(/\s+/g, ' ').trim();
    let key = '';
    try { key = loadSettings(root).gateway.apiKey; } catch { /* 读不到设置就不打码 */ }
    if (key) message = message.split(key).join('••••');
    message = message.slice(0, 300) || '出错了';
  }
  return { what, ...extra, message };
}

export type ErrorSource = 'model' | 'host' | 'backup';
/** 新的在前；时间一样的保持原来的先后（sort 是稳定的）。 */
const newestFirst = (a: { ts: string }, b: { ts: string }) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0);
type HostError = { ts: string; what: string; path?: string; message: string };

/** events/ 里最近的 error，新的在前，最多 limit 条。从最新的一天往回读，够数就停，不把所有事件都读一遍。 */
async function readHostErrors(root: string, limit: number): Promise<HostError[]> {
  const files: string[] = [];
  async function walk(dir: string) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) await walk(join(dir, e.name));
      else if (e.name.endsWith('.jsonl')) files.push(join(dir, e.name));
    }
  }
  await walk(join(root, 'events'));
  // 文件名就是日期（yyyy-mm-dd.jsonl），按名字倒排就是新的在前。
  files.sort((a, b) => (a.slice(-16) < b.slice(-16) ? 1 : -1));
  const out: HostError[] = [];
  for (const file of files) {
    let text = '';
    try { text = await readFile(file, 'utf8'); } catch { continue; }
    // 一个文件里后写的在下面：倒着读，同一毫秒的几条也是新的在前。
    for (const line of text.split(/\r?\n/).reverse()) {
      if (!line.includes('"error"')) continue;
      try {
        const r = JSON.parse(line);
        if (r?.kind !== 'error' || typeof r.ts !== 'string') continue;
        out.push({ ts: r.ts, what: String(r.what ?? ''), ...(typeof r.path === 'string' ? { path: r.path } : {}), message: String(r.message ?? '') });
      } catch { /* 坏行跳过 */ }
    }
    if (out.length >= limit) break;
  }
  return out.sort(newestFirst).slice(0, limit);
}

/** 错误记录：模型调用失败和主机自己的报错合在一起，新的在前，最多 limit 条，各标一个来源。 */
export async function mergedErrors(root: string, limit = 100) {
  const model = failedCalls(await readModelCalls(root)).slice(0, limit).map((c) => ({
    ts: c.ts, source: 'model' as ErrorSource, business: c.business, model: c.model,
    reason: c.reason ?? '调用失败', draftKept: Boolean(c.draftKept),
  }));
  const host = (await readHostErrors(root, limit)).map((e) => ({
    ts: e.ts, source: (e.what.startsWith('backup') ? 'backup' : 'host') as ErrorSource,
    what: e.what, ...(e.path ? { path: e.path } : {}), reason: e.message || '出错了',
  }));
  return [...host, ...model].sort(newestFirst).slice(0, limit);
}

/* ---------------- 主机、后台、备份（只读看一眼） ---------------- */

/** 超过这么久没有一份成功的自动备份（每日或每月），「后台」一页那一行用红铅笔标出来。 */
export const BACKUP_OVERDUE_MS = 2 * 24 * 60 * 60 * 1000;
export function backupOverdue(latestAuto: Date | null, now: Date): boolean {
  return !latestAuto || now.getTime() - latestAuto.getTime() > BACKUP_OVERDUE_MS;
}

function fileSize(path: string): number | null {
  try { return statSync(path).size; } catch { return null; }
}

function countRows(db: DatabaseSync | undefined, sql: string): number | null {
  if (!db) return null;
  try { return Number((db.prepare(sql).get() as { c: number } | undefined)?.c ?? 0); } catch { return null; }
}

const daysBack = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

function lastFailure(calls: ModelCall[], business: string) {
  const c = failedCalls(calls).find((x) => x.business === business);
  return c ? { ts: c.ts, reason: c.reason ?? '调用失败' } : null;
}

export function createAdmin(opts: {
  hostUpdate?: { status(): HostStatus; install(target: string): boolean };
  /** 仅由已逐请求校验进程口令的单机入口启用。 */
  solo?: boolean;
  soloUserId?: string;
  codexProgress?: () => { state: string; archived: number; skipped: number; pending: number };
  workJournal?: Pick<ReturnType<typeof createWorkJournal>, 'read' | 'setEnabled' | 'clearReports'>;
  root: string; fetchImpl?: FetchLike; letters?: LetterStore; kb?: () => KnowledgeBase; noteReview?: () => NoteReview; today?: () => string; checkTools?: boolean;
  /** 主机的库：「主机」「后台」两页从这里数行数、看每日整理。 */
  db?: DatabaseSync;
  /** 主机版本（和 /api/version 同一个）、启动时刻、日界时区、管理页放行范围。 */
  version?: string; startedAt?: number; timezone?: string; access?: AdminAccess;
  /** 主机里的每日自动备份；null 是关着（DOUBEAR_AUTO_BACKUP=0）。 */
  autoBackup?: AutoBackup | null;
  /** 手动备份失败时记一笔进 events/。 */
  log?: EventLog;
}) {
  const root = opts.root;
  const timezone = opts.timezone || 'Asia/Singapore';
  const startedAt = opts.startedAt ?? Date.now();
  const letters = opts.letters ?? null;
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const sessions = createSessions();

  const tokenOf = (req: Req) => readCookie(req.headers?.cookie, ADMIN_COOKIE);
  const authed = (req: Req) => opts.solo === true || sessions.check(tokenOf(req));

  function requireAuth(req: Req, res: Res): boolean {
    if (authed(req)) return true;
    sendJson(res, 401, { error: '请先登录' });
    return false;
  }

  // 给熊 CLI 的回执只包含来源开关与汇总数字，不附带模型设置、路径或文件信息。
  function photoStatus(s = loadSettings(root)) {
    if (!opts.solo) return {};
    const progress = opts.codexProgress?.();
    return {
      codexPhotos: s.codexPhotos === true,
      antigravityPhotos: s.antigravityPhotos === true,
      ...(progress && { codexProgress: {
        state: progress.state, archived: progress.archived, skipped: progress.skipped, pending: progress.pending,
      } }),
    };
  }

  function payload() {
    const s = loadSettings(root);
    return {
      ...photoStatus(s),
      gateway: {
        provider: s.gateway.provider,
        baseUrl: s.gateway.baseUrl,
        hasKey: Boolean(s.gateway.apiKey),
        keyMasked: maskKey(s.gateway.apiKey),
      },
      // 按业务模块 → 调用的清单给；管理页照着画，不认具体业务。
      modules: MODULES.map((m) => ({
        id: m.id, name: m.name, hint: m.hint,
        calls: m.calls.map((c) => {
          const { prompt, followsPersonal, ...model } = s.businesses[c.id];
          const defaultPrompt = promptText(c.prompt);
          return {
            id: c.id, name: c.name, hint: c.hint, model,
            prompt: prompt || defaultPrompt,
            ...(c.id === SKETCH_ASSIST ? { defaultPrompt, followsPersonal: opts.solo === true && followsPersonal !== false } : {}),
            configured: isConfigured(s, c.id),
          };
        }),
      })),
    };
  }

  /** 测试连接不落盘，与两种保存入口一样只在同址复用已存密钥。 */
  async function probe(body: any) {
    const saved = loadSettings(root);
    const provider = String(body?.provider ?? saved.gateway.provider ?? '') as Provider;
    if (!['compatible', 'mock'].includes(provider)) return { ok: false, error: '先选接口类型' };
    if (provider === 'mock') return { ok: true, models: ['mock'] };
    const { baseUrl, apiKey } = gatewayCredentials(saved.gateway, String(body?.baseUrl ?? saved.gateway.baseUrl), body?.apiKey);
    if (!baseUrl) return { ok: false, error: '地址还没填' };
    if (!apiKey) return { ok: false, error: '密钥还没填' };
    try {
      const models = await listModels({ provider: 'compatible', baseUrl, apiKey }, fetchImpl);
      return { ok: true, models };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  const todayKey = () => opts.today?.() ?? dayInZone(new Date(), timezone);

  /** 「主机」一页：版本、开了多久、数据放在哪、库多大、各表多少行、更新源里是哪一版、管理页放行范围、日界时区。 */
  function hostInfo() {
    const dbFile = join(root, 'data', 'doubear.sqlite');
    let updates: string | null = null;
    if (opts.hostUpdate) {
      const update = opts.hostUpdate.status();
      updates = update.target ?? (['checking', 'offline'].includes(update.phase) ? null : update.current);
    } else {
      try {
        const raw = readFileSync(join(root, 'desktop-updates', 'latest.json'), 'utf8').replace(/^﻿/, '');
        updates = String(JSON.parse(raw)?.version ?? '') || null;
      } catch { /* 没有就是没有 */ }
    }
    const db = opts.db;
    return {
      version: opts.version ?? '开发中',
      startedAt: new Date(startedAt).toISOString(),
      uptimeMs: Date.now() - startedAt,
      root,
      db: { file: dbFile, bytes: fileSize(dbFile), walBytes: fileSize(`${dbFile}-wal`) },
      users: countRows(db, 'SELECT COUNT(*) AS c FROM users'),
      tables: [
        { name: 'notes', label: '便利贴（没撕的）', count: countRows(db, 'SELECT COUNT(*) AS c FROM notes WHERE deleted = 0') },
        { name: 'note_assets', label: '图片', count: countRows(db, 'SELECT COUNT(*) AS c FROM note_assets') },
        { name: 'note_daily_reviews', label: '每日整理', count: countRows(db, 'SELECT COUNT(*) AS c FROM note_daily_reviews') },
        { name: 'kb_items', label: '知识库条目', count: countRows(db, 'SELECT COUNT(*) AS c FROM kb_items') },
        { name: 'letters', label: '来信', count: countRows(db, 'SELECT COUNT(*) AS c FROM letters') },
      ],
      updates,
      access: opts.access ?? 'lan',
      timezone,
      today: todayKey(),
    };
  }

  const backupReadError = '读不到备份目录，检查一下目录位置和读取权限。';

  /** 每一种备份最新一份的时间；还有最近一份成功的自动备份（每日、每月）是什么时候。 */
  function latestBackups() {
    const into = defaultBackupDir(root);
    const latest = Object.fromEntries(backupGroups(into).map(({ kind, names }) => {
      const name = names[0];
      return [kind, name ? { name, at: backupTime(name)?.toISOString() ?? null } : null];
    })) as Record<BackupKind, { name: string; at: string | null } | null>;
    const autos = [latest.daily, latest.monthly].map((x) => (x?.at ? new Date(x.at) : null)).filter((d): d is Date => !!d);
    const latestAuto = autos.length ? new Date(Math.max(...autos.map((d) => d.getTime()))) : null;
    return { latest, latestAuto };
  }

  /**
   * 「后台」一页：后台有没有在偷偷失败。账号只给名字，不给便利贴内容。
   * 每日整理：最近 7 天（不含今天）；检核按钮理过今天时，今天也给一格。
   * 每天一格：理好了 / 正在理 / 失败了（第几次、下次什么时候再试）/ 已停 / 在排队 / 空的一天。
   * retry_at 在领取时是租约到期时间，未领取时是下次可重试时间，包含订阅单机版的按天恢复。
   */
  async function background() {
    const db = opts.db;
    const today = todayKey();
    const now = Date.now();
    const settings = loadSettings(root);
    const calls = await readModelCalls(root);
    const users = !db ? [] : (opts.solo
      ? db.prepare('SELECT id, name FROM users WHERE id = ?').all(opts.soloUserId ?? null)
      : db.prepare('SELECT id, name FROM users ORDER BY created_at, name').all()) as Array<{ id: string; name: string }>;
    const counts = opts.solo && users.length === 1
      ? { ready: 0, empty: 0, running: 0, waiting: 0, stopped: 0, queued: 0 } : undefined;
    const recoveryUser = opts.noteReview?.().recoveryUser();
    const from = daysBack(today, 7);
    const review = users.map((u) => {
      // 只读状态。已完成的历史不加载原件或结果，未完成的只在库里判断是否空白。
      const rows = db!.prepare(`SELECT work_date, result_json IS NOT NULL AS ready, claim, retry_at, attempts,
          CASE WHEN result_json IS NOT NULL THEN 0 WHEN json_valid(source_json) THEN
            COALESCE(json_array_length(source_json, '$.notes'), 0) = 0 AND COALESCE(json_array_length(source_json, '$.photos'), 0) = 0
          ELSE 0 END AS empty
        FROM note_daily_reviews WHERE user_id = ? AND work_date >= ? AND work_date <= ?`)
        .iterate(u.id, counts ? '' : from, today) as Iterable<{
          work_date: string; ready: number; empty: number; claim: string | null; retry_at: number; attempts: number;
        }>;
      const byDate = new Map<string, { date: string; status: string; attempts?: number; retryAt?: string }>();
      for (const row of rows) {
        const date = row.work_date;
        const status = row.ready ? 'ready' : row.empty ? 'empty' : reviewWaitStatus(row, now, recoveryUser === u.id);
        if (counts && date < today) counts[status]++;
        if (date < from) continue;
        if (status === 'waiting') byDate.set(date, { date, status: 'failed', retryAt: new Date(row.retry_at).toISOString(), attempts: row.attempts });
        else if (status === 'stopped') byDate.set(date, { date, status, attempts: row.attempts });
        else byDate.set(date, { date, status });
      }
      // 后台尚未轮到的日期：未撕的贴和独立相纸按天去重，排除已有整理行和仅在照片墙里的副本。
      const start = counts ? '' : from;
      const written = new Set<string>();
      const unscanned = db!.prepare(`SELECT work_date FROM notes WHERE user_id = ? AND deleted = 0 AND color <> ? AND work_date >= ? AND work_date < ?
        UNION SELECT work_date FROM note_assets WHERE user_id = ? AND note_id IS NULL AND wall_only = 0 AND deleted = 0 AND work_date >= ? AND work_date < ?
        EXCEPT SELECT work_date FROM note_daily_reviews WHERE user_id = ? AND work_date >= ? AND work_date < ?`)
        .iterate(u.id, CLIP_COLOR, start, today, u.id, start, today, u.id, start, today);
      for (const { work_date } of unscanned) {
        if (counts) counts.queued++;
        if (typeof work_date === 'string' && work_date >= from) written.add(work_date);
      }
      const days = [];
      for (let n = 0; n <= 7; n++) {
        const date = daysBack(today, n);
        const row = byDate.get(date);
        // 今天平时不整理。只有库里已经有这一天（检核按钮把今天当成过去）才列出来，不因为写了贴就显示在排队。
        if (!row) {
          if (n > 0 && written.has(date)) days.push({ date, status: 'queued' });
          continue;
        }
        days.push(row);
      }
      return { user: u.name, days };
    });

    // 知识库：还有几颗星没寄。今天的星跨日才寄，单独数出来；失败原因 kb.ts 没按账号记，只给账本里最近一次。
    const kb = opts.kb?.();
    const yesterday = daysBack(today, 1);
    const stars = users.map((u) => {
      if (!kb) return { user: u.name, pending: null, due: null, attempts: 0, nextAt: null, stopped: false };
      const pending = kb.overview(u.id, today).pending;
      const due = kb.overview(u.id, yesterday).pending;
      return { user: u.name, pending, due, ...kb.autoRetry(u.id) };
    });

    let inventory;
    try {
      inventory = latestBackups();
    } catch (error) {
      if (!(error as NodeJS.ErrnoException).code) throw error;
      // 目录不可读时，仍要能看到后台其他任务和自动备份最后一次尝试。
      inventory = null;
    }
    const auto = opts.autoBackup;
    return {
      today,
      checkTools: !!opts.checkTools,
      review: { configured: isConfigured(settings, DAILY_SUMMARY), lastFailure: lastFailure(calls, DAILY_SUMMARY), users: review, ...(counts && { counts }) },
      kb: { configured: isConfigured(settings, 'kb-ingest'), lastFailure: lastFailure(calls, 'kb-ingest'), users: stars },
      backup: {
        on: auto !== null && auto !== undefined,
        lastResult: auto?.lastResult ?? null,
        ...(inventory ? {} : { readError: backupReadError }),
        latest: inventory?.latest ?? {},
        latestAuto: inventory?.latestAuto?.toISOString() ?? null,
        overdue: inventory ? backupOverdue(inventory.latestAuto, new Date()) : null,
      },
    };
  }

  /** 「备份」一页：四种各几份，每份的时间和大小。 */
  function backups() {
    const into = defaultBackupDir(root);
    return {
      dir: into,
      kinds: backupGroups(into).map(({ kind, names }) => ({
        kind, label: BACKUP_KINDS[kind].label, keep: BACKUP_KINDS[kind].keep,
        items: names.map((name) => describeBackup(into, name)),
      })),
    };
  }

  async function handle(req: Req, res: Res, url: URL, body: any = {}): Promise<void> {
    const p = url.pathname;
    const method = req.method ?? 'GET';
    const updater = !opts.solo && isLoopback(req.socket?.remoteAddress || '') ? opts.hostUpdate : undefined;

    if (p === '/api/admin/status' && method === 'GET') {
      sendJson(res, 200, opts.solo ? { solo: true, passwordSet: true, authed: true, ...(opts.workJournal && { workJournal: true }) }
        : { passwordSet: isPasswordSet(root), authed: authed(req), ...(updater && { hostUpdate: true }) });
      return;
    }

    if (p === '/api/admin/setup' && method === 'POST') {
      if (isPasswordSet(root)) {
        sendJson(res, 409, { error: '已经设过密码，请登录' });
        return;
      }
      try {
        await setPassword(root, String(body?.password ?? ''));
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      const token = sessions.create();
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
      return;
    }

    if (p === '/api/admin/login' && method === 'POST') {
      if (!isPasswordSet(root)) {
        sendJson(res, 409, { error: '还没设过密码' });
        return;
      }
      if (!(await verifyPassword(root, String(body?.password ?? '')))) {
        sendJson(res, 401, { error: '密码不对' });
        return;
      }
      const token = sessions.create();
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
      return;
    }

    if (p === '/api/admin/logout' && method === 'POST') {
      sessions.drop(tokenOf(req));
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearedCookie() });
      return;
    }

    // 以下都要登录
    if (!requireAuth(req, res)) return;

    if (opts.solo && opts.workJournal && p === '/api/admin/work-journal' && (method === 'GET' || method === 'POST')) {
      if (url.searchParams.size) {
        sendJson(res, 400, { error: '对话记手账不接受查询参数' });
        return;
      }
      if (method === 'POST' && body?.clearReports !== undefined) {
        const target = body.clearReports;
        if (Object.keys(body).length !== 1 || !target || Object.keys(target).length !== 2 ||
            ![target.days, target.weeks].every(n => Number.isSafeInteger(n) && n >= 0)) {
          sendJson(res, 400, { error: '请核对要清理的旧报告数量' });
          return;
        }
        if (!opts.workJournal.clearReports(target.days, target.weeks)) {
          sendJson(res, 409, { error: '旧报告数量有变化，请重新核对' });
          return;
        }
      } else if (method === 'POST') {
        if (typeof body?.enabled !== 'boolean' || typeof body.lark !== 'boolean' ||
            (!body.enabled && body.lark) || Object.keys(body).length !== 2) {
          sendJson(res, 400, { error: '仅能设置对话记手账和飞书开关' });
          return;
        }
        try { await opts.workJournal.setEnabled(body.enabled, body.lark); }
        catch { sendJson(res, 400, { error: '未能保存对话记手账开关' }); return; }
      }
      sendJson(res, 200, opts.workJournal.read());
      return;
    }

    if (opts.solo && opts.codexProgress && p === '/api/admin/photo-archive' && (method === 'GET' || method === 'POST')) {
      if (method === 'POST') {
        if (typeof body?.antigravityPhotos !== 'boolean' || Object.keys(body).length !== 1) {
          sendJson(res, 400, { error: '只可设置 Antigravity 图片归档开关' });
          return;
        }
        try { await saveAntigravityPhotos(root, body.antigravityPhotos); }
        catch { sendJson(res, 400, { error: '未能保存图片归档开关' }); return; }
      }
      sendJson(res, 200, photoStatus());
      return;
    }

    if (p === '/api/admin/host-update' && updater) {
      if (method === 'GET') return sendJson(res, 200, updater.status());
      if (method === 'POST') {
        // 管理员在主机本机从管理页点一次。拒绝跨站代发、第三方域名和过期的版本按钮。
        const headers = req.headers ?? {};
        if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(headers.host) ||
            headers.origin !== 'http://' + headers.host ||
            !/^application\/json(?:;|$)/i.test(headers['content-type'])) {
          return sendJson(res, 403, { error: '请从主机本机的管理页操作' });
        }
        if (!updater.install(body?.target)) return sendJson(res, 409, updater.status());
        return sendJson(res, 202, updater.status());
      }
    }

    if (opts.solo && p === '/api/admin/personal-model' && method === 'POST') {
      try {
        const before = loadSettings(root);
        await savePersonalModel(root, body);
        const after = loadSettings(root);
        // 单机表单还会保存收图等开关。只有实际换了接口、凭据或共用模型才解除等待。
        if (isConfigured(after, DAILY_SUMMARY) && (
          before.gateway.provider !== after.gateway.provider ||
          before.gateway.baseUrl.replace(/\/+$/, '') !== after.gateway.baseUrl ||
          before.gateway.apiKey !== after.gateway.apiKey ||
          before.businesses[DAILY_SUMMARY].model !== after.businesses[DAILY_SUMMARY].model
        )) {
          opts.noteReview?.().clearAutoRetry(opts.soloUserId);
          opts.kb?.().clearAutoRetry();
        }
        sendJson(res, 200, payload());
      } catch (error) {
        sendJson(res, 400, { error: (error as Error).message });
      }
      return;
    }

    if (p === '/api/admin/settings' && method === 'GET') {
      sendJson(res, 200, payload());
      return;
    }

    if (method === 'POST' && (p === '/api/admin/gateway' || p === '/api/admin/model')) {
      const call = body?.call ?? DAILY_SUMMARY;
      try {
        if (p === '/api/admin/gateway') {
          await saveGateway(root, {
            provider: String(body?.provider ?? '') as Provider,
            baseUrl: String(body?.baseUrl ?? ''),
            apiKey: body?.apiKey,
          });
        } else {
          await saveCallModel(root, call, {
            model: body?.model === undefined ? undefined : String(body.model),
            temperature: body?.temperature,
            maxTokens: body?.maxTokens,
            timeoutMs: body?.timeoutMs,
            prompt: body?.prompt,
          });
        }
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      if (p === '/api/admin/gateway' || call !== SKETCH_ASSIST) {
        opts.noteReview?.().clearAutoRetry();
        opts.kb?.().clearAutoRetry();
      }
      sendJson(res, 200, { ok: true, ...payload() });
      return;
    }

    if (p === '/api/admin/password' && method === 'POST') {
      try {
        await setPassword(root, String(body?.password ?? ''));
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if ((p === '/api/admin/test' && method === 'POST') || (p === '/api/admin/models' && method === 'GET')) {
      sendJson(res, 200, await probe(body));
      return;
    }

    // 来信：列出全部、存草稿、寄出、收回、删草稿。规则都在 letters.ts。
    if (p === '/api/admin/letters' || p.startsWith('/api/admin/letters/')) {
      if (!letters) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      // 管理页要的样子：多带一句写信建议和按主机时区算好的寄出日期（预览用）。
      const view = (row: Letter) => ({ ...row, advice: letterAdvice(row), date: row.sentAt ? dayInZone(new Date(row.sentAt), letters.timezone) : null });
      const list = () => letters.list().map(view);
      try {
        if (p === '/api/admin/letters' && method === 'GET') {
          sendJson(res, 200, { items: list(), limits: LETTER_LIMITS, advice: LETTER_ADVICE, today: dayInZone(new Date(), letters.timezone) });
          return;
        }
        if (method !== 'POST') {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        const id = body?.id === undefined || body?.id === null || body?.id === '' ? null : body.id;
        let letter;
        if (p === '/api/admin/letters/save') letter = letters.save({ ...body, id });
        else if (p === '/api/admin/letters/send') letter = letters.send(id ?? letters.save({ ...body, id: null }).id, id === null ? undefined : body);
        else if (p === '/api/admin/letters/recall') letter = letters.recall(id);
        else if (p === '/api/admin/letters/delete') letters.removeDraft(id);
        else {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        sendJson(res, 200, { ok: true, letter: letter ? view(letter) : null, items: list() });
      } catch (e) {
        sendJson(res, e instanceof LetterError ? e.status : 500, { error: (e as Error).message });
      }
      return;
    }

    if (p === '/api/admin/errors' && method === 'GET') {
      sendJson(res, 200, { items: await mergedErrors(root, 100) });
      return;
    }

    if (p === '/api/admin/host' && method === 'GET') {
      sendJson(res, 200, hostInfo());
      return;
    }

    if (p === '/api/admin/background' && method === 'GET') {
      sendJson(res, 200, await background());
      return;
    }

    // 检核主机：把今天当成过去的日子，每日整理和知识库各按后台规矩跑一次。不等间隔，次数和 5 次上限照旧。
    if (p === '/api/admin/background/simulate' && method === 'POST') {
      if (!opts.checkTools || !opts.noteReview || !opts.kb || !opts.today) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      const today = opts.today();
      const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const asOf = () => tomorrow;
      await opts.noteReview().tick(asOf, { ignoreWait: true });
      await opts.kb().tick(asOf, { ignoreWait: true });
      sendJson(res, 200, { ok: true, as: tomorrow });
      return;
    }

    if (p === '/api/admin/backups' && method === 'GET') {
      try {
        sendJson(res, 200, backups());
      } catch (error) {
        if (!(error as NodeJS.ErrnoException).code) throw error;
        sendJson(res, 503, { error: backupReadError });
      }
      return;
    }

    // 现在备一份「手动」。不做还原：还原要先停主机，留给 scripts/restore.mjs。
    if (p === '/api/admin/backups/run' && method === 'POST') {
      try {
        const r = backupNow(root, { kind: 'manual' });
        sendJson(res, 200, {
          ok: true,
          result: { name: r.name, at: backupTime(r.name)?.toISOString() ?? null, users: r.users, notes: r.notes, files: r.files, bytes: r.bytes, removed: r.removed },
          ...backups(),
        });
      } catch (e) {
        const entry = hostErrorPayload(root, 'backup-manual', e);
        void opts.log?.append('error', entry).catch(() => {});
        sendJson(res, 500, { error: entry.message });
      }
      return;
    }

    if (p === '/api/admin/stats' && method === 'GET') {
      const calls = await readModelCalls(root);
      sendJson(res, 200, { items: aggregateStats(calls) });
      return;
    }

    // 知识库：攒进来的条目只读看一眼。「现在就理」在知识库窗口里（第 7 步）。
    // 检核主机（scripts/check.ps1 设 DOUBEAR_CHECK_TOOLS=1）多一个「当成已经跨日，跑一次后台寄送」，不用等到明天。
    if (p === '/api/admin/kb' && method === 'GET') {
      if (!opts.kb) { sendJson(res, 404, { error: '没有知识库' }); return; }
      sendJson(res, 200, { items: opts.kb().listItems(), checkTools: !!opts.checkTools });
      return;
    }
    if (p === '/api/admin/kb/simulate' && method === 'POST') {
      if (!opts.kb || !opts.today || !opts.checkTools) { sendJson(res, 404, { error: 'not found' }); return; }
      sendJson(res, 200, await opts.kb().simulateNextDay(opts.today()));
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  }

  return { handle };
}
