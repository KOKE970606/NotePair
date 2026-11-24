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
import { aggregateStats, failedCalls, readModelCalls } from './ledger.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KnowledgeBase } from './kb.ts';
import { LETTER_ADVICE, LETTER_LIMITS, LetterError, dayInZone, letterAdvice, type Letter, type LetterStore } from './letters.ts';
import {
  DAILY_SUMMARY,
  MODULES,
  isConfigured,
  loadSettings,
  maskKey,
  saveCallModel,
  saveGateway,
  type Provider,
} from './settings.ts';

const PROMPTS = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'prompts');
function promptText(file: string): string {
  try { return readFileSync(resolve(PROMPTS, file), 'utf8'); } catch { return '（找不到这份提示词）'; }
}

type Req = { method?: string; headers?: Record<string, any> };
type Res = any;

function sendJson(res: Res, code: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export function createAdmin(opts: { root: string; fetchImpl?: FetchLike; letters?: LetterStore; kb?: () => KnowledgeBase; today?: () => string; checkTools?: boolean }) {
  const root = opts.root;
  const letters = opts.letters ?? null;
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const sessions = createSessions();

  const tokenOf = (req: Req) => readCookie(req.headers?.cookie, ADMIN_COOKIE);
  const authed = (req: Req) => sessions.check(tokenOf(req));

  function requireAuth(req: Req, res: Res): boolean {
    if (authed(req)) return true;
    sendJson(res, 401, { error: '请先登录' });
    return false;
  }

  function payload() {
    const s = loadSettings(root);
    return {
      gateway: {
        provider: s.gateway.provider,
        baseUrl: s.gateway.baseUrl,
        hasKey: Boolean(s.gateway.apiKey),
        keyMasked: maskKey(s.gateway.apiKey),
      },
      // 按业务模块 → 调用的清单给；管理页照着画，不认具体业务。
      modules: MODULES.map((m) => ({
        id: m.id, name: m.name, hint: m.hint,
        calls: m.calls.map((c) => ({
          id: c.id, name: c.name, hint: c.hint,
          model: { ...s.businesses[c.id] },
          prompt: promptText(c.prompt),
          configured: isConfigured(s, c.id),
        })),
      })),
    };
  }

  /** 测试连接：允许用表单里的临时值试探，不落盘；密钥留空就用已保存的。 */
  async function probe(body: any) {
    const saved = loadSettings(root);
    const provider = String(body?.provider ?? saved.gateway.provider ?? '') as Provider;
    if (!['compatible', 'mock'].includes(provider)) return { ok: false, error: '先选接口类型' };
    if (provider === 'mock') return { ok: true, models: ['mock'] };
    const baseUrl = String(body?.baseUrl ?? saved.gateway.baseUrl ?? '').trim();
    const apiKey = String(body?.apiKey ?? '') || saved.gateway.apiKey;
    if (!baseUrl) return { ok: false, error: '地址还没填' };
    if (!apiKey) return { ok: false, error: '密钥还没填' };
    try {
      const models = await listModels({ provider: 'compatible', baseUrl, apiKey }, fetchImpl);
      return { ok: true, models };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async function handle(req: Req, res: Res, url: URL, body: any = {}): Promise<void> {
    const p = url.pathname;
    const method = req.method ?? 'GET';

    if (p === '/api/admin/status' && method === 'GET') {
      sendJson(res, 200, { passwordSet: isPasswordSet(root), authed: authed(req) });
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

    if (p === '/api/admin/settings' && method === 'GET') {
      sendJson(res, 200, payload());
      return;
    }

    if (p === '/api/admin/gateway' && method === 'POST') {
      try {
        await saveGateway(root, {
          provider: String(body?.provider ?? '') as Provider,
          baseUrl: String(body?.baseUrl ?? ''),
          apiKey: body?.apiKey === undefined ? undefined : String(body.apiKey),
        });
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      sendJson(res, 200, { ok: true, ...payload() });
      return;
    }

    if (p === '/api/admin/model' && method === 'POST') {
      try {
        await saveCallModel(root, String(body?.call ?? DAILY_SUMMARY), {
          model: body?.model === undefined ? undefined : String(body.model),
          temperature: body?.temperature,
          maxTokens: body?.maxTokens,
          timeoutMs: body?.timeoutMs,
        });
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
        return;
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
      const calls = await readModelCalls(root);
      const items = failedCalls(calls)
        .slice(0, 100)
        .map((c) => ({
          ts: c.ts,
          business: c.business,
          model: c.model,
          reason: c.reason ?? '调用失败',
          draftKept: Boolean(c.draftKept),
        }));
      sendJson(res, 200, { items });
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
