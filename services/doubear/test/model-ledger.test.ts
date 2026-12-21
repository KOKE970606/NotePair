// 账本锁定：先于 summarize / complete 合一写好。两种调用各自的成功、失败、解析失败、没配好。
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createModelRuntime } from '../src/model.ts';
import { modelCallPath, readModelCalls, type ModelCall } from '../src/ledger.ts';
import { saveCallModel, saveDailySummary, saveGateway } from '../src/settings.ts';

const KEY = `sk-test-${randomBytes(8).toString('hex')}`;
const FIXED = '2026-11-24T10:00:00.000Z';
const CARD = '{"overview":"今天写了日记。","sections":[{"title":"日记","text":"今天写了日记。"}],"points":[],"memories":[],"flow":"","todos":[],"tags":["日记"]}';

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'doubear-ledger-'));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function chat(content: string, usage: { prompt_tokens?: number; completion_tokens?: number } = {}) {
  return jsonResponse({ choices: [{ message: { content } }], usage });
}

async function configured(root: string, business = 'daily-summary', maxTokens = 500) {
  await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.local/v1', apiKey: KEY });
  if (business === 'daily-summary') await saveDailySummary(root, { model: 'chat-1', maxTokens });
  else await saveCallModel(root, business, { model: 'chat-1', maxTokens });
}

function runtime(root: string, fetchImpl: typeof fetch) {
  return createModelRuntime({ root, fetchImpl, now: () => new Date(FIXED) });
}

async function onlyRow(root: string): Promise<{ row: ModelCall; raw: string }> {
  const calls = await readModelCalls(root);
  assert.equal(calls.length, 1);
  const raw = await readFile(modelCallPath(root, new Date(calls[0].ts)), 'utf8');
  assert.equal(raw.trim().split(/\r?\n/).length, 1);
  assert.ok(!raw.includes(KEY), '账本里不能出现密钥');
  return { row: calls[0], raw };
}

test('model 账本：summarize 成功带 draftKept 和 token', async () => {
  const root = await tempRoot();
  try {
    await configured(root, 'daily-summary', 500);
    let maxTokens = 0;
    const fetchImpl = (async (_url: string, init: any) => {
      maxTokens = JSON.parse(init.body).max_tokens;
      return chat(CARD, { prompt_tokens: 12, completion_tokens: 34 });
    }) as typeof fetch;
    const out = await runtime(root, fetchImpl).summarize({ draft: '今天写了日记。', date: '2026-11-24' });
    assert.equal(out?.summary, '今天写了日记。');
    assert.equal(maxTokens, 3000, '每日整理输出上限至少 3000');
    const { row } = await onlyRow(root);
    assert.equal(row.business, 'daily-summary');
    assert.equal(row.model, 'chat-1');
    assert.equal(row.draftKept, true);
    assert.equal(row.ts, FIXED);
    assert.equal(typeof row.durationMs, 'number');
    assert.ok(row.durationMs >= 0);
    assert.equal(row.promptTokens, 12);
    assert.equal(row.completionTokens, 34);
    assert.equal(row.ok, true);
    assert.equal(row.reason, undefined);

    const blankRoot = await tempRoot();
    try {
      await configured(blankRoot);
      const blankOut = await runtime(blankRoot, (async () => chat(CARD)) as typeof fetch)
        .summarize({ draft: '   ', date: '2026-11-24' });
      assert.ok(blankOut);
      const blank = (await readModelCalls(blankRoot))[0];
      assert.equal(blank.ok, true);
      assert.equal(blank.draftKept, false, '稿去掉空白后没有字，draftKept 为 false');
    } finally {
      await rm(blankRoot, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：summarize 失败记原因、原稿留着、密钥打码', async () => {
  const root = await tempRoot();
  try {
    await configured(root);
    const fetchImpl = (async () => {
      throw new Error(`上游 ${KEY} 挂了 500`);
    }) as typeof fetch;
    const draft = '今天只写了一句。';
    assert.equal(await runtime(root, fetchImpl).summarize({ draft, date: '2026-11-24' }), null);
    assert.equal(draft, '今天只写了一句。');
    const { row } = await onlyRow(root);
    assert.equal(row.ok, false);
    assert.equal(row.draftKept, true);
    assert.equal(row.business, 'daily-summary');
    assert.equal(row.model, 'chat-1');
    assert.equal(row.promptTokens, 0);
    assert.equal(row.completionTokens, 0);
    assert.match(String(row.reason), /500/);
    assert.match(String(row.reason), /••••/);
    assert.ok(!String(row.reason).includes(KEY));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：summarize 解析不出结构记成失败', async () => {
  const root = await tempRoot();
  try {
    await configured(root);
    const fetchImpl = (async () => chat('不是 JSON', { prompt_tokens: 3, completion_tokens: 4 })) as typeof fetch;
    assert.equal(await runtime(root, fetchImpl).summarize({ draft: '今天写了一点。', date: '2026-11-24' }), null);
    const { row } = await onlyRow(root);
    assert.equal(row.ok, false);
    assert.equal(row.reason, '总结内容解析不出结构');
    assert.equal(row.draftKept, true);
    assert.equal(row.promptTokens, 3);
    assert.equal(row.completionTokens, 4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：summarize 没配好不调用、不记账', async () => {
  const root = await tempRoot();
  try {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      throw new Error('不应该联网');
    }) as typeof fetch;
    assert.equal(await runtime(root, fetchImpl).summarize({ draft: '今天写了一点。', date: '2026-11-24' }), null);
    assert.equal(called, 0);
    assert.equal(existsSync(join(root, 'model-calls')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：complete 成功不带 draftKept，上限至少 2000 且不超过调用方', async () => {
  const root = await tempRoot();
  try {
    await configured(root, 'kb-summary', 8000);
    const seen: number[] = [];
    const fetchImpl = (async (_url: string, init: any) => {
      seen.push(JSON.parse(init.body).max_tokens);
      return chat('原文照回', { prompt_tokens: 5, completion_tokens: 6 });
    }) as typeof fetch;
    const run = runtime(root, fetchImpl);
    assert.equal(await run.complete({ business: 'kb-summary', prompt: 'p', mock: () => '', maxTokens: 2500 }), '原文照回');
    assert.equal(await run.complete({ business: 'kb-summary', prompt: 'p', mock: () => '', maxTokens: 100 }), '原文照回');
    assert.deepEqual(seen, [2500, 2000]);
    const calls = await readModelCalls(root);
    assert.equal(calls.length, 2);
    for (const row of calls) {
      assert.equal(row.ok, true);
      assert.equal(row.business, 'kb-summary');
      assert.equal(row.model, 'chat-1');
      assert.equal(row.ts, FIXED);
      assert.equal(row.promptTokens, 5);
      assert.equal(row.completionTokens, 6);
      assert.equal(Object.hasOwn(row, 'draftKept'), false);
      assert.equal(row.reason, undefined);
    }
    const raw = await readFile(modelCallPath(root, new Date(FIXED)), 'utf8');
    assert.ok(!raw.includes(KEY));
    assert.ok(!raw.includes('draftKept'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：complete 失败记原因、密钥打码、不带 draftKept', async () => {
  const root = await tempRoot();
  try {
    await configured(root, 'kb-summary');
    const fetchImpl = (async () => {
      throw new Error(`上游 ${KEY} 挂了 500`);
    }) as typeof fetch;
    assert.equal(await runtime(root, fetchImpl).complete({ business: 'kb-summary', prompt: 'p', mock: () => '不会用到' }), null);
    const { row, raw } = await onlyRow(root);
    assert.equal(row.ok, false);
    assert.equal(row.business, 'kb-summary');
    assert.equal(row.model, 'chat-1');
    assert.equal(row.promptTokens, 0);
    assert.equal(row.completionTokens, 0);
    assert.match(String(row.reason), /500/);
    assert.ok(!String(row.reason).includes(KEY));
    assert.equal(Object.hasOwn(row, 'draftKept'), false);
    assert.ok(!raw.includes('draftKept'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：complete 拿到文字就记成功，解析交给调用方', async () => {
  const root = await tempRoot();
  try {
    await configured(root, 'kb-summary');
    const fetchImpl = (async () => chat('不是 JSON')) as typeof fetch;
    assert.equal(await runtime(root, fetchImpl).complete({ business: 'kb-summary', prompt: 'p', mock: () => '' }), '不是 JSON');
    const { row } = await onlyRow(root);
    assert.equal(row.ok, true);
    assert.equal(row.reason, undefined);
    assert.equal(Object.hasOwn(row, 'draftKept'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model 账本：complete 没配好不调用、不记账', async () => {
  const root = await tempRoot();
  try {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      throw new Error('不应该联网');
    }) as typeof fetch;
    assert.equal(await runtime(root, fetchImpl).complete({ business: 'kb-summary', prompt: 'p', mock: () => 'x' }), null);
    assert.equal(called, 0);
    assert.equal(existsSync(join(root, 'model-calls')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('每日整理实际请求携带语言指令和未翻译的原稿，返回的纪要按原结构解析', async t => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  await configured(root);
  for (const [language, draft, instruction, overview] of [
    ['zh-CN', 'A day at the park.', '使用简体中文输出', '在公园的一天。'],
    ['en', '今天写了日记。', '使用英文输出', 'I wrote in my journal today.'],
    ['en', '週末は公園へ', '使用英文输出', 'A weekend trip to the park.'],
  ] as const) {
    let sent = '';
    const model = runtime(root, async (_url, init) => {
      sent = JSON.parse(String(init?.body)).messages.find((m: { role: string }) => m.role === 'user').content;
      return chat(JSON.stringify({ overview, points: [overview] }));
    });
    const result = await model.summarize({ draft, language, date: '2026-11-24' });
    assert.ok(sent.includes(instruction));
    assert.ok(sent.includes(draft));
    assert.equal(result?.summary, overview);
  }
});
