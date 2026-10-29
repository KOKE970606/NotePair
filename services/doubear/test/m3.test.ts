import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createModelRuntime, parseSummary } from '../src/model.ts';
import {
  aggregateStats,
  appendModelCall,
  failedCalls,
  modelCallPath,
  readModelCalls,
} from '../src/ledger.ts';
import { isConfigured, loadSettings, maskKey, saveDailySummary, saveGateway } from '../src/settings.ts';
import {
  DEFAULT_PROMPT_PATH,
  LEGACY_DEFAULT_PROMPT,
  loadPrompt,
  promptOverridePath,
  resetPrompt,
  savePrompt,
} from '../src/prompt.ts';
import { isPasswordSet, passwordPath, setPassword, verifyPassword } from '../src/auth.ts';
import { createAdmin } from '../src/admin.ts';
import { Clockout } from '../src/clockout.ts';
import { EventLog } from '../src/events.ts';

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

test('parse: 只认两段 JSON，两段都空算失败', () => {
  assert.deepEqual(parseSummary('{"summary":"今天写了日记。","carry":"明天再写。"}'), {
    summary: '今天写了日记。',
    carry: '明天再写。',
  });
  assert.deepEqual(parseSummary('```json\n{"summary":"甲","carry":"乙"}\n```'), { summary: '甲', carry: '乙' });
  assert.deepEqual(parseSummary('好的：{"summary":"甲","carry":""}'), { summary: '甲', carry: '' });
  assert.equal(parseSummary('{"summary":"","carry":""}'), null);
  assert.equal(parseSummary('不是 JSON'), null);
  assert.equal(parseSummary(''), null);
});

/* ---------------- 没配好：不调用、不记账 ---------------- */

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

test('model: 模拟档写出两段并记一条成功', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'mock' });
    await saveDailySummary(root, { model: 'mock-1' });
    const runtime = createModelRuntime({ root });
    assert.equal(runtime.isConfigured(), true);
    const draft = '今天整理了面包店。\n明天把照片补进日记。';
    const out = await runtime.summarize({ draft, date: '2026-10-19' });
    assert.ok(out);
    assert.match(out!.summary, /面包店/);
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
      assert.equal(body.max_tokens, 500);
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

test('model: 空内容、解析不出两段都算失败', async () => {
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

test('settings: 只填模型名不算配好；模拟要显式选', async () => {
  const root = await tempRoot();
  try {
    await saveDailySummary(root, { model: 'chat-1' });
    assert.equal(isConfigured(loadSettings(root)), false);

    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://x', apiKey: '' });
    assert.equal(isConfigured(loadSettings(root)), false);

    await saveGateway(root, { provider: 'compatible', apiKey: KEY });
    assert.equal(isConfigured(loadSettings(root)), true);

    await saveGateway(root, { provider: 'mock' });
    assert.equal(isConfigured(loadSettings(root)), true);
    assert.equal(maskKey(KEY), `••••${KEY.slice(-4)}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ---------------- 提示词：改稿在数据根，默认稿不动 ---------------- */

test('prompt: 数据根改稿优先，仓库默认稿不被改', async () => {
  const root = await tempRoot();
  try {
    const before = await readFile(DEFAULT_PROMPT_PATH, 'utf8');
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.local/v1', apiKey: KEY });
    await saveDailySummary(root, { model: 'chat-1' });
    await savePrompt(root, 'OVERRIDE 只写总结：{{draft}}');

    const bodies: string[] = [];
    const fetchImpl = fakeFetch(async (_url, init) => {
      bodies.push(JSON.parse(init.body).messages[0].content);
      return jsonResponse({ choices: [{ message: { content: '{"summary":"甲","carry":""}' } }], usage: {} });
    });
    const runtime = createModelRuntime({ root, fetchImpl });
    await runtime.summarize({ draft: '今天的原稿。', date: '2026-10-19' });
    assert.ok(bodies[0].includes('OVERRIDE'));
    assert.ok(bodies[0].includes('今天的原稿。'));
    assert.equal(await readFile(DEFAULT_PROMPT_PATH, 'utf8'), before);

    await resetPrompt(root);
    assert.equal(loadPrompt(root).source, 'repo');
    await runtime.summarize({ draft: '今天的原稿。', date: '2026-10-19' });
    assert.ok(bodies[1].includes('豆豆小镇的日记助手'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('prompt: 新版默认稿不覆盖改稿，旧版默认稿升级后改用仓库新版', async () => {
  const root = await tempRoot();
  try {
    const repoDefault = loadPrompt(root);
    assert.equal(repoDefault.source, 'repo');
    assert.match(repoDefault.text, /日记卡/);
    assert.match(repoDefault.text, /明确形成的结论或决定/);
    assert.match(repoDefault.text, /不要把猜测写成结论或决定/);
    assert.equal(repoDefault.text.includes('"images"'), false);

    // 用户改稿原样保留，不因为仓库默认稿升级而被替换。
    const custom = '我的改稿：只写总结。\n{{draft}}';
    await savePrompt(root, custom);
    assert.deepEqual(loadPrompt(root), { text: custom, source: 'root' });
    assert.equal((await readFile(promptOverridePath(root), 'utf8')), custom);

    // 只有仍是“旧版默认稿”原样时才迁移；这是升级兼容，不是覆盖用户改稿。
    await mkdir(join(root, 'config'), { recursive: true });
    await writeFile(promptOverridePath(root), LEGACY_DEFAULT_PROMPT, 'utf8');
    const upgraded = loadPrompt(root);
    assert.equal(upgraded.source, 'repo');
    assert.match(upgraded.text, /日记卡/);

    // 恢复默认后，数据根改稿删除，仓库默认稿不变。
    await resetPrompt(root);
    assert.equal(existsSync(promptOverridePath(root)), false);
    assert.equal(loadPrompt(root).source, 'repo');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});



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

      r = await call('/api/admin/setup', { password: PW1 }, 'POST');
      assert.equal(r.status, 200);
      assert.ok(cookie.startsWith('doubear_admin='));

      r = await call('/api/admin/setup', { password: 'again' }, 'POST');
      assert.equal(r.status, 409);

      r = await call('/api/admin/settings');
      assert.equal(r.status, 200);
      assert.equal(r.data.gateway.apiKey, undefined);
      assert.equal(r.data.gateway.hasKey, false);
      assert.equal(r.data.configured, false);

      r = await call('/api/admin/gateway', { provider: 'compatible', baseUrl: 'http://x', apiKey: KEY }, 'POST');
      assert.equal(r.status, 200);
      assert.equal(r.data.gateway.hasKey, true);
      assert.equal(r.data.gateway.apiKey, undefined);
      assert.ok(!JSON.stringify(r.data).includes(KEY));
      assert.ok(r.data.gateway.keyMasked.endsWith(KEY.slice(-4)));

      r = await call('/api/admin/model', { model: 'chat-1' }, 'POST');
      assert.equal(r.data.configured, true);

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

      r = await call('/api/admin/prompt', { prompt: '改稿 {{draft}}' }, 'POST');
      assert.equal(r.data.prompt.source, 'root');
      assert.match(r.data.prompt.text, /改稿/);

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

/* ---------------- 下班链路：没配好待完成；配好一张卡，再下班更新 ---------------- */

function fakeDay(draft: string) {
  const s = {
    phase: 'working',
    draft,
    cards: 0,
    created: 0,
    updated: 0,
    last: null as null | { summary: string; carry: string },
  };
  return {
    s,
    async ensureDay() {
      return { id: 'doc-1', phase: s.phase as any, date: '2026-10-19' };
    },
    async readDraft() {
      return { id: 'draft-1', markdown: s.draft };
    },
    async cardImages() {
      return [];
    },
    async setPhase(_id: string, phase: string) {
      s.phase = phase;
    },
    async countCards() {
      return s.cards;
    },
    async ensureCard(_id: string, parts: { summary: string; carry: string }) {
      s.last = parts;
      if (s.cards === 0) {
        s.cards = 1;
        s.created += 1;
        return { created: true, headingId: 'h-1' };
      }
      s.updated += 1;
      return { created: false, headingId: 'h-1' };
    },
    async getAttrsSafe() {
      return { 'custom-doubear-card-version': String(1 + s.updated) };
    },
  };
}

test('clockout: 总结失败时保留原稿、停在待完成、不伪装成功卡', async () => {
  const root = await tempRoot();
  try {
    const log = new EventLog(root);
    const day = fakeDay('今天写了一段。\n明天继续。');
    const clockout = new Clockout(day as any, log, async () => {
      throw new Error('模型挂了');
    });
    const r = await clockout.clockOut(new Date(2026, 9, 19, 12));
    assert.equal(r.status, 'pending');
    assert.match(String(r.reason), /模型挂了/);
    assert.equal(day.s.phase, 'clockout_pending');
    assert.equal(day.s.draft, '今天写了一段。\n明天继续。');
    assert.equal(day.s.cards, 0);
    assert.equal(day.s.created, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('clockout: 没配好待完成；配好后一张卡，再下班更新', async () => {
  const root = await tempRoot();
  try {
    const log = new EventLog(root);

    // 没配好
    {
      const runtime = createModelRuntime({ root, fetchImpl: async () => jsonResponse({}) });
      const day = fakeDay('今天整理了面包店。\n明天把照片补进日记。');
      const clockout = new Clockout(day as any, log, runtime.summarize);
      const r = await clockout.clockOut(new Date(2026, 9, 19, 12));
      assert.equal(r.status, 'pending');
      assert.equal(day.s.cards, 0);
      assert.equal(day.s.created, 0);
      assert.equal(existsSync(join(root, 'model-calls')), false);
    }

    // 配好（模拟）
    await saveGateway(root, { provider: 'mock' });
    await saveDailySummary(root, { model: 'mock-1' });
    const runtime = createModelRuntime({ root });
    const day = fakeDay('今天整理了面包店。\n明天把照片补进日记。');
    const clockout = new Clockout(day as any, log, runtime.summarize);

    const first = await clockout.clockOut(new Date(2026, 9, 19, 12));
    assert.equal(first.status, 'done');
    assert.equal(first.created, true);
    assert.equal(day.s.cards, 1);
    assert.match(day.s.last!.summary, /面包店/);
    assert.match(day.s.last!.carry, /明天/);

    const second = await clockout.clockOut(new Date(2026, 9, 19, 13));
    assert.equal(second.status, 'done');
    assert.equal(second.created, false);
    assert.equal(day.s.cards, 1);
    assert.equal(day.s.updated, 1);

    const calls = await readModelCalls(root);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.ok));
    assert.equal(aggregateStats(calls)[0].count, 2);
    assert.equal(failedCalls(calls).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
