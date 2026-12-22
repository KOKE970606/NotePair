import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createModelRuntime } from '../src/model.ts';
import {
  appendModelCall,
  modelCallPath,
  readModelCalls,
} from '../src/ledger.ts';
import { isConfigured, loadSettings, maskKey, saveCallModel, saveDailySummary, saveGateway } from '../src/settings.ts';
import { isPasswordSet, passwordPath, setPassword, verifyPassword } from '../src/auth.ts';
import { createAdmin } from '../src/admin.ts';
import { loadNoteReviewPrompt, loadSketchAssistPrompt } from '../src/prompt.ts';

const callOf = (data: any, id: string) => data.modules.flatMap((m: any) => m.calls).find((c: any) => c.id === id);

// 测试里的密钥和密码都临时生成，不写死明文
const KEY = `sk-test-${randomBytes(8).toString('hex')}`;
const PW1 = `pw-${randomBytes(6).toString('hex')}`;
const PW2 = `pw-${randomBytes(6).toString('hex')}`;

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'doubear-m3-'));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

function fakeFetch(handler: (url: string, init: any) => Promise<Response>) {
  const calls: Array<{ url: string; init: any }> = [];
  const fn: any = async (url: string, init: any) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  fn.calls = calls;
  return fn;
}

/* ---------------- 解析 ---------------- */

test('model: 没配好时不调用接口、不记账', async () => {
  const root = await tempRoot();
  try {
    let called = 0;
    const runtime = createModelRuntime({
      root,
      fetchImpl: async () => {
        called += 1;
        throw new Error('不应该联网');
      },
    });
    assert.equal(runtime.isConfigured(), false);
    const out = await runtime.summarize({ draft: '今天写了一点。', date: '2026-10-19' });
    assert.equal(out, null);
    assert.equal(called, 0);
    assert.equal(existsSync(join(root, 'model-calls')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 模拟档：只从原稿摘 ---------------- */

test('model: 模拟档写出纪要并记一条成功', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'mock' });
    await saveDailySummary(root, { model: 'mock-1' });
    const runtime = createModelRuntime({ root });
    assert.equal(runtime.isConfigured(), true);
    const draft = '今天整理了面包店。\n明天把照片补进日记。';
    const out = await runtime.summarize({ draft, date: '2026-10-19' });
    assert.ok(out);
    assert.match(out!.structure!.topics![0].items[0].text, /面包店/);
    assert.match(out!.carry, /明天/);
    assert.ok(out!.structure);
    assert.ok(out!.structure!.sections.length > 0);
    assert.ok(out!.structure!.todos.some((x) => x.includes('明天')));

    const calls = await readModelCalls(root);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].business, 'daily-summary');
    assert.equal(calls[0].ok, true);
    assert.equal(calls[0].model, 'mock-1');
    assert.equal(calls[0].promptTokens, 0);
    assert.equal(calls[0].completionTokens, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 兼容接口：成功、token、账本不带密钥 ---------------- */

test('model: 兼容接口成功，账本有 token 且没有密钥', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.local/v1/', apiKey: KEY });
    await saveDailySummary(root, { model: 'chat-1', temperature: 0.2, maxTokens: 500, timeoutMs: 5000 });
    const fetchImpl = fakeFetch(async (url, init) => {
      assert.equal(url, 'http://fake.local/v1/chat/completions');
      assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'chat-1');
      assert.equal(body.max_tokens, 3000);
      assert.equal(body.temperature, 0.2);
      assert.ok(body.messages[0].content.includes('今天写了日记'));
      return jsonResponse({
        choices: [
          {
            message: {
              content:
                '{"overview":"今天写了日记。","sections":[{"title":"日记","text":"今天写了日记。"}],"points":[],"memories":["明天再写。"],"flow":"","todos":["明天再写。"],"tags":["日记"]}',
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 34 },
      });
    });
    const runtime = createModelRuntime({ root, fetchImpl });
    const out = await runtime.summarize({ draft: '今天写了日记。明天再写。', date: '2026-10-19' });
    assert.equal(out?.summary, '今天写了日记。');
    assert.equal(out?.carry, '明天再写。');
    assert.equal(out?.structure?.sections[0].title, '日记');
    assert.deepEqual(out?.structure?.todos, ['明天再写。']);

    const calls = await readModelCalls(root);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ok, true);
    assert.equal(calls[0].promptTokens, 12);
    assert.equal(calls[0].completionTokens, 34);
    const raw = await readFile(modelCallPath(root, new Date(calls[0].ts)), 'utf8');
    assert.ok(!raw.includes(KEY), '账本里不能出现密钥');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 失败：原稿不动、不造卡、记一条失败 ---------------- */

test('model: 接口报错时记失败，原稿不动', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.local/v1', apiKey: KEY });
    await saveDailySummary(root, { model: 'chat-1' });
    const fetchImpl = fakeFetch(async () => textResponse('upstream boom', 500));
    const runtime = createModelRuntime({ root, fetchImpl });
    const draft = '今天只写了一句。';
    const out = await runtime.summarize({ draft, date: '2026-10-19' });
    assert.equal(out, null);
    assert.equal(draft, '今天只写了一句。');

    const calls = await readModelCalls(root);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ok, false);
    assert.match(String(calls[0].reason), /500/);
    assert.equal(calls[0].draftKept, true);
    const raw = await readFile(modelCallPath(root, new Date(calls[0].ts)), 'utf8');
    assert.ok(!raw.includes(KEY));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model: 空内容、解析不出纪要都算失败', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.local/v1', apiKey: KEY });
    await saveDailySummary(root, { model: 'chat-1' });
    for (const content of ['', '{"summary":"","carry":""}', '不是 JSON']) {
      const fetchImpl = fakeFetch(async () =>
        jsonResponse({ choices: [{ message: { content } }], usage: {} }),
      );
      const runtime = createModelRuntime({ root, fetchImpl });
      assert.equal(await runtime.summarize({ draft: '今天写了一点。', date: '2026-10-19' }), null);
    }
    const calls = await readModelCalls(root);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => !c.ok));
    assert.ok(calls.every((c) => String(c.reason ?? '').length > 0));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 「配好」的判定 ---------------- */

test('settings: 新加的调用第一次出现先照抄每日整理，存过以后各管各的', async () => {
  const root = await tempRoot();
  try {
    // 老的设置文件只有每日整理一行
    await mkdir(join(root, 'config'), { recursive: true });
    await writeFile(join(root, 'config', 'models.json'), JSON.stringify({
      v: 1, gateway: { provider: 'mock', baseUrl: '', apiKey: '' },
      businesses: { 'daily-summary': { model: 'pro-1', temperature: 0.2, maxTokens: 9000, timeoutMs: 30000 } },
    }));
    let s = loadSettings(root);
    assert.deepEqual(s.businesses['kb-ingest'], s.businesses['daily-summary']);
    assert.deepEqual(s.businesses['sketch-assist'], { ...s.businesses['daily-summary'], maxTokens: 3000 });
    assert.equal(isConfigured(s, 'kb-summary'), true);

    await saveCallModel(root, 'kb-summary', { model: 'cheap-1' });
    await saveDailySummary(root, { model: 'pro-2' });
    s = loadSettings(root);
    assert.equal(s.businesses['daily-summary'].model, 'pro-2');
    assert.equal(s.businesses['kb-ingest'].model, 'pro-1');
    assert.equal(s.businesses['kb-summary'].model, 'cheap-1');
    assert.equal(s.businesses['sketch-assist'].model, 'pro-1');
    await assert.rejects(saveCallModel(root, 'nope', { model: 'x' }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model: 每个调用用自己的模型，账本按调用记', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://x', apiKey: KEY });
    await saveDailySummary(root, { model: 'pro-1' });
    await saveCallModel(root, 'kb-summary', { model: 'cheap-1' });
    const asked: string[] = [];
    const fetchImpl = (async (_url: string, init: any) => {
      asked.push(JSON.parse(init.body).model);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"points":["一"]}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    }) as any;
    const runtime = createModelRuntime({ root, fetchImpl });
    assert.equal(await runtime.complete({ business: 'kb-summary', prompt: 'p', mock: () => '' }), '{"points":["一"]}');
    assert.deepEqual(asked, ['cheap-1']);
    assert.equal(runtime.isConfigured('kb-ingest'), false);
    assert.equal(await runtime.complete({ business: 'kb-ingest', prompt: 'p', mock: () => '' }), null);
    assert.deepEqual(asked, ['cheap-1']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('settings: 只填模型名不算配好；模拟要显式选', async () => {
  const root = await tempRoot();
  try {
    await saveDailySummary(root, { model: 'chat-1' });
    assert.equal(isConfigured(loadSettings(root)), false);

    await assert.rejects(saveGateway(root, { provider: 'compatible', baseUrl: 'http://x', apiKey: '' }), /密钥/);
    assert.equal(loadSettings(root).gateway.baseUrl, '');
    assert.equal(isConfigured(loadSettings(root)), false);

    await saveGateway(root, { provider: 'mock', baseUrl: 'http://x', apiKey: '' });
    assert.equal(loadSettings(root).gateway.provider, 'mock');
    await assert.rejects(saveGateway(root, { provider: 'compatible' }), /密钥/);
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://x', apiKey: KEY });
    await saveGateway(root, { provider: 'compatible', apiKey: '' });
    assert.equal(isConfigured(loadSettings(root)), true);

    await saveGateway(root, { provider: 'mock' });
    assert.equal(isConfigured(loadSettings(root)), true);
    await assert.rejects(saveGateway(root, { provider: 'mock', baseUrl: 'http://other.invalid', apiKey: '' }), /密钥/);
    await saveGateway(root, { provider: '', baseUrl: '', apiKey: '' });
    assert.deepEqual(loadSettings(root).gateway, { provider: '', baseUrl: 'http://x', apiKey: KEY });
    assert.equal(maskKey(KEY), `••••${KEY.slice(-4)}`);
    assert.equal(maskKey('短密钥'), '••••');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 提示词：改稿在数据根，默认稿不动 ---------------- */

test('auth: 数据根只存盐和哈希，旧密码失效', async () => {
  const root = await tempRoot();
  try {
    assert.equal(isPasswordSet(root), false);
    await setPassword(root, PW1);
    assert.equal(isPasswordSet(root), true);
    assert.equal(await verifyPassword(root, PW1), true);
    assert.equal(await verifyPassword(root, 'wrong'), false);

    const raw = await readFile(passwordPath(root), 'utf8');
    assert.ok(!raw.includes(PW1));
    const rec = JSON.parse(raw);
    assert.ok(rec.salt && rec.hash);
    assert.equal(rec.algo, 'scrypt');

    await setPassword(root, PW2);
    assert.equal(await verifyPassword(root, PW1), false);
    assert.equal(await verifyPassword(root, PW2), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 管理页接口：未登录挡住、密钥打码 ---------------- */

test('admin: 设密码、登录、设置打码、错误与统计、退出', async () => {
  const root = await tempRoot();
  try {
    await appendModelCall(root, {
      ts: '2026-10-19T05:00:00.000Z',
      business: 'daily-summary',
      model: 'chat-1',
      durationMs: 120,
      promptTokens: 10,
      completionTokens: 20,
      ok: true,
    });
    await appendModelCall(root, {
      ts: '2026-10-19T05:01:00.000Z',
      business: 'daily-summary',
      model: 'chat-1',
      durationMs: 80,
      promptTokens: 0,
      completionTokens: 0,
      ok: false,
      reason: '接口返回 HTTP 500',
      draftKept: true,
    });

    const admin = createAdmin({ root });
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let body: any = {};
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const raw = Buffer.concat(chunks).toString('utf8');
        body = raw ? JSON.parse(raw) : {};
      }
      await admin.handle(req, res, url, body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    let cookie = '';

    async function call(path: string, body?: any, method = 'GET') {
      const res = await fetch(base + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() ?? [];
      if (set.length) cookie = set[0].split(';')[0];
      return { status: res.status, data: await res.json().catch(() => ({})) };
    }

    try {
      let r = await call('/api/admin/status');
      assert.equal(r.data.passwordSet, false);

      r = await call('/api/admin/settings');
      assert.equal(r.status, 401);
      r = await call('/api/admin/model', { call: 'sketch-assist', prompt: '不能写入' }, 'POST');
      assert.equal(r.status, 401);

      r = await call('/api/admin/setup', { password: PW1 }, 'POST');
      assert.equal(r.status, 200);
      assert.ok(cookie.startsWith('doubear_admin='));

      r = await call('/api/admin/setup', { password: 'again' }, 'POST');
      assert.equal(r.status, 409);

      r = await call('/api/admin/settings');
      assert.equal(r.status, 200);
      assert.equal(r.data.gateway.apiKey, undefined);
      assert.equal(r.data.gateway.hasKey, false);
      assert.equal(callOf(r.data, 'daily-summary').configured, false);
      // 管理页按「业务模块 → 调用」的清单画。
      assert.deepEqual(r.data.modules.map((m: any) => [m.name, m.calls.map((c: any) => c.id)]),
        [['每日整理', ['daily-summary']], ['星标整理', ['kb-ingest', 'kb-summary']], ['小熊接笔', ['sketch-assist']]]);
      const shipped = loadSketchAssistPrompt();
      assert.equal(callOf(r.data, 'sketch-assist').prompt, shipped);
      assert.equal(callOf(r.data, 'sketch-assist').defaultPrompt, shipped);
      assert.equal(callOf(r.data, 'daily-summary').defaultPrompt, undefined);
      assert.equal((await call('/api/admin/personal-model', { provider: 'mock' }, 'POST')).status, 404);

      r = await call('/api/admin/gateway', { provider: 'compatible', baseUrl: 'http://x', apiKey: KEY }, 'POST');
      assert.equal(r.status, 200);
      assert.equal(r.data.gateway.hasKey, true);
      assert.equal(r.data.gateway.apiKey, undefined);
      assert.ok(!JSON.stringify(r.data).includes(KEY));
      assert.ok(r.data.gateway.keyMasked.endsWith(KEY.slice(-4)));

      r = await call('/api/admin/model', { model: 'chat-1' }, 'POST');
      assert.equal(callOf(r.data, 'daily-summary').configured, true);
      assert.equal(callOf(r.data, 'kb-summary').configured, false);
      assert.equal(callOf(r.data, 'sketch-assist').model.model, 'chat-1');
      const sketch = (body: object) => call('/api/admin/model', { call: 'sketch-assist', ...body }, 'POST');
      r = await sketch({ model: 'sketch-1', prompt: '先给短提纲。' });
      assert.equal(r.status, 200);
      assert.ok(!JSON.stringify(r.data).includes(KEY));
      assert.equal(callOf(r.data, 'sketch-assist').prompt, '先给短提纲。');
      assert.equal(callOf(r.data, 'sketch-assist').defaultPrompt, shipped);
      assert.equal(callOf(r.data, 'sketch-assist').model.prompt, undefined);
      assert.equal(callOf(r.data, 'daily-summary').model.model, 'chat-1');
      for (const prompt of [false, null, '字'.repeat(12001)]) {
        assert.equal((await sketch({ model: '不保存', prompt })).status, 400);
      }
      for (const id of ['daily-summary', 'kb-ingest', 'kb-summary']) {
        assert.equal((await call('/api/admin/model', { call: id, prompt: '不保存' }, 'POST')).status, 400);
      }
      r = await call('/api/admin/settings');
      assert.equal(callOf(r.data, 'sketch-assist').model.model, 'sketch-1');
      assert.equal(callOf(r.data, 'sketch-assist').prompt, '先给短提纲。');
      r = await sketch({ prompt: shipped });
      assert.equal(callOf(r.data, 'sketch-assist').prompt, shipped);
      assert.equal(loadSettings(root).businesses['sketch-assist'].prompt, undefined);
      r = await call('/api/admin/model', { call: 'kb-summary', model: 'cheap-1', temperature: 0.5 }, 'POST');
      assert.equal(callOf(r.data, 'kb-summary').configured, true);
      assert.equal(callOf(r.data, 'kb-summary').model.model, 'cheap-1');
      assert.equal(callOf(r.data, 'daily-summary').model.model, 'chat-1');
      r = await call('/api/admin/model', { call: 'nope', model: 'x' }, 'POST');
      assert.equal(r.status, 400);

      r = await call('/api/admin/test', { provider: 'mock' }, 'POST');
      assert.equal(r.status, 200);
      assert.equal(r.data.ok, true);
      assert.deepEqual(r.data.models, ['mock']);

      r = await call('/api/admin/errors');
      assert.equal(r.data.items.length, 1);
      assert.equal(r.data.items[0].draftKept, true);
      assert.match(r.data.items[0].reason, /500/);

      r = await call('/api/admin/stats');
      assert.equal(r.data.items[0].count, 2);
      assert.equal(r.data.items[0].ok, 1);
      assert.equal(r.data.items[0].fail, 1);
      assert.equal(r.data.items[0].promptTokens, 10);
      assert.equal(r.data.items[0].completionTokens, 20);

      r = await call('/api/admin/settings');
      assert.equal(callOf(r.data, 'daily-summary').prompt, loadNoteReviewPrompt());
      assert.match(callOf(r.data, 'kb-summary').prompt, /\{\{tag\}\}/);

      r = await call('/api/admin/logout', {}, 'POST');
      assert.equal(r.status, 200);
      r = await call('/api/admin/settings');
      assert.equal(r.status, 401);

      r = await call('/api/admin/login', { password: 'wrong' }, 'POST');
      assert.equal(r.status, 401);
      r = await call('/api/admin/login', { password: PW1 }, 'POST');
      assert.equal(r.status, 200);

      // 登录后改密码：旧密码失效
      r = await call('/api/admin/password', { password: PW2 }, 'POST');
      assert.equal(r.status, 200);
      await call('/api/admin/logout', {}, 'POST');
      r = await call('/api/admin/login', { password: PW1 }, 'POST');
      assert.equal(r.status, 401);
      r = await call('/api/admin/login', { password: PW2 }, 'POST');
      assert.equal(r.status, 200);

      const all = JSON.stringify(await call('/api/admin/settings'));
      assert.ok(!all.includes(KEY));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
