import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { FetchLike } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { createModelRuntime, type ReviewFailure } from '../src/model.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore } from '../src/notes.ts';
import { saveDailySummary, savePersonalModel, saveWorkJournal } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';

const provider = {
  provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'sk-cp-' + 'fixture', model: 'MiniMax-M3.1-Flash',
};
const card = JSON.stringify({ topics: [{ title: '绘本', items: [{ kind: 'todo', text: '试印' }] }] });
const hidden = '{"overview":"隐藏思考"}';
const input = { draft: '虚构的夜景原稿', date: '2026-12-23' };

function answer(content: string | null, finish = 'stop', tokens = 123) {
  return Response.json({
    choices: [{ finish_reason: finish, message: { content, reasoning_content: hidden } }],
    usage: { prompt_tokens: 21, completion_tokens: tokens },
  });
}

function quota(interval = '12%', weekly = '20%') {
  return Response.json({ base_resp: { status_code: 0 }, model_remains: [{
    model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: interval,
    current_weekly_total_percent: '100%', current_weekly_used_percent: weekly,
  }] });
}

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'daily-subscription-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const settingsRoot = join(root, 'settings');
  await savePersonalModel(settingsRoot, provider);
  const failures: ReviewFailure[] = [];
  const run = (fetchImpl: FetchLike, journal = false) => createModelRuntime({ root, settingsRoot, fetchImpl })
    .summarize({ ...input, journal, onFailure: reason => failures.push(reason) });
  return { root, settingsRoot, failures, run };
}

test('订阅每日整理降低推理、限制输出、禁止重定向，只解析开头完整推理段之后的正文', async t => {
  const { root, settingsRoot, run, failures } = await setup(t);
  const requests: number[] = [];
  const reply: FetchLike = async (url, init) => {
    assert.equal(String(url), provider.baseUrl + '/chat/completions');
    assert.equal(init?.redirect, 'error');
    const body = JSON.parse(String(init?.body));
    requests.push(body.max_tokens);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.thinking, undefined);
    assert.ok(body.messages[0].content.includes(input.draft));
    return answer('  <THINK>\n' + hidden + '</THINK>\n<think>另一个段落</think>\n```json\n' + card + '\n```');
  };
  assert.equal((await run(reply))?.carry, '试印');
  await saveDailySummary(settingsRoot, { maxTokens: 1500 });
  const result = await run(reply, true);
  assert.equal(result?.carry, '试印');
  assert.deepEqual(requests, [16_384, 1500]);
  assert.deepEqual(failures, []);
  const calls = await readModelCalls(root);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(row => row.ok && row.completionTokens === 123 && row.promptTokens === 21));
  assert.doesNotMatch(JSON.stringify([result, calls]), /隐藏思考|另一个段落|夜景原稿|sk-cp-/);
});

test('订阅每日整理等满 180 秒，已设置更久的超时继续生效', async t => {
  const { root, settingsRoot, run, failures } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const timeout of [180_000, 240_000]) {
    if (timeout > 180_000) await saveDailySummary(settingsRoot, { timeoutMs: timeout });
    let aborted = false;
    const pending = run(async (_url, init) => new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => {
        aborted = true;
        reject(init!.signal!.reason);
      }, { once: true });
    }));
    t.mock.timers.tick(timeout - 1);
    assert.equal(aborted, false);
    t.mock.timers.tick(1);
    assert.equal(aborted, true);
    assert.equal(await pending, null);
  }
  assert.deepEqual(failures, ['timeout', 'timeout']);
  assert.ok((await readModelCalls(root)).every(row => !row.ok && row.reason?.includes('超时')));
});

test('截断、推理段异常、无效返回和上游报错只保留固定原因和用量', async t => {
  const { root, run, failures } = await setup(t);
  const cases: [ReviewFailure, FetchLike][] = [
    ['length', async () => answer(card, 'length')],
    ['length', async () => answer(null, 'length')],
    ['length', async () => answer('', 'stop', 16_384)],
    ['format', async () => answer('<think>' + hidden)],
    ['format', async () => answer('<think><think></think>' + hidden)],
    ['format', async () => answer(hidden + '</think>')],
    ['format', async () => answer('<think>' + hidden + '</think>')],
    ['format', async () => answer('{"overview":"<think>隐藏思考</think>"}')],
    ['format', async () => answer(card.slice(0, -1))],
    ['format', async () => new Response('上游回显')],
    ['timeout', async () => new Response('上游回显', { status: 408 })],
    ['timeout', async () => Response.json({ error: { code: 1001, message: '上游回显' } })],
    ['length', async () => new Response('上游回显', { status: 413 })],
    ['length', async () => Response.json({ base_resp: { status_code: 1039, status_msg: '上游回显' } })],
    ['request', async () => new Response('上游回显', { status: 429 })],
    ['request', async () => new Response('上游回显' + input.draft, { status: 500 })],
    ['request', async () => { throw Error('上游回显' + provider.apiKey); }],
  ];
  for (const [, reply] of cases) assert.equal(await run(reply), null);
  assert.deepEqual(failures, cases.map(([code]) => code));
  const calls = await readModelCalls(root);
  assert.equal(calls.length, cases.length);
  assert.ok(calls.every(row => row.reason && !row.ok && row.draftKept));
  assert.ok(calls.slice(0, 3).every(row => row.completionTokens > 0));
  assert.ok(calls.some(row => row.reason?.includes('长度')));
  assert.ok(calls.some(row => row.reason?.includes('解析')));
  assert.doesNotMatch(JSON.stringify(calls), /隐藏思考|上游回显|夜景原稿|sk-cp-|试印/);
});

test('开启对话记手账后，每次订阅整理先核对两段用量，查不到或达到上限时不发原稿', async t => {
  const { settingsRoot, root, run, failures } = await setup(t);
  await saveWorkJournal(settingsRoot, true, false);
  const methods: string[] = [];
  const check = (response: () => Response, journal = false) => run(async (url, init) => {
    methods.push(String(init?.method));
    assert.equal(init?.redirect, 'error');
    if (String(url).endsWith('/remains_percent')) {
      assert.equal(init?.body, undefined);
      return response();
    }
    return answer(card);
  }, journal);
  assert.equal((await check(() => quota('84.9%')))?.carry, '试印');
  assert.equal(await check(() => quota('85%')), null);
  assert.equal(await check(() => quota('1%', '92%'), true), null);
  assert.equal(await check(() => Response.json({})), null);
  assert.equal(await check(() => { throw Error('上游回显'); }), null);
  assert.deepEqual(methods, ['GET', 'POST', 'GET', 'GET', 'GET', 'GET']);
  assert.deepEqual(failures, ['limited', 'limited', 'quota', 'quota']);
  const calls = await readModelCalls(root);
  assert.equal(calls.length, 5);
  assert.ok(calls.slice(1).every(row => !row.ok && row.reason?.includes('用量') && row.completionTokens === 0));
  assert.doesNotMatch(JSON.stringify(calls), /上游回显|夜景原稿|sk-cp-/);
});

test('核对用量期间关掉对话记手账、更换订阅凭证、地址或模型均不再发送', async t => {
  const { settingsRoot, run, failures } = await setup(t);
  const methods: string[] = [];
  for (const change of [null, { apiKey: provider.apiKey + '2' }, { baseUrl: 'https://api.minimax.io/v1' }, { model: 'other' }]) {
    await savePersonalModel(settingsRoot, provider);
    await saveWorkJournal(settingsRoot, true, false);
    assert.equal(await run(async (_url, init) => {
      methods.push(String(init?.method));
      if (change) await savePersonalModel(settingsRoot, { ...provider, ...change });
      else await saveWorkJournal(settingsRoot, false, false);
      return quota();
    }), null);
  }
  assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET']);
  assert.deepEqual(failures, Array(4).fill('unavailable'));
});

test('同一订阅的知识库和非订阅的每日整理保持原请求，自动贴仍禁止转发', async t => {
  const { root, settingsRoot, failures, run } = await setup(t);
  await saveWorkJournal(settingsRoot, true, false);
  let count = 0;
  const fetchImpl: FetchLike = async (_url, init) => {
    count++;
    assert.equal(init?.method, 'POST');
    assert.equal(init.redirect, undefined);
    const body = JSON.parse(String(init.body));
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.max_tokens, 100_000);
    return answer(card);
  };
  const model = createModelRuntime({ root, settingsRoot, fetchImpl });
  assert.equal(await model.complete({ business: 'kb-ingest', prompt: '示例', mock: () => '' }), card);
  await savePersonalModel(settingsRoot, { ...provider, apiKey: 'pay-as-you-go' });
  assert.equal((await run(fetchImpl))?.carry, '试印');
  assert.equal(await run(fetchImpl, true), null);
  assert.deepEqual(failures, ['unavailable']);
  assert.equal(count, 2);
});

test('订阅整理与日历联动，额度暂停不计失败，手动重理和今天预览不会把推理或半篇写入库', async t => {
  const { root, settingsRoot } = await setup(t);
  await saveWorkJournal(settingsRoot, true, false);
  const store = new DouBearStore(root);
  try {
    const notes = new NoteStore(store.db);
    const user = 'fixture', yesterday = input.date, today = '2026-12-24';
    for (const workDate of [yesterday, today]) {
      notes.create(user, { opId: workDate, noteId: 'wj-' + workDate, workDate, body: input.draft, formatVersion: 1, placement: {} });
    }
    let limited = true, body = '<think>' + hidden + '</think>' + card, finish = 'stop';
    const requests: string[] = [];
    const model = createModelRuntime({ root, settingsRoot, fetchImpl: async (_url, init) => {
      requests.push(String(init?.method));
      if (init?.method === 'GET') return quota(limited ? '85%' : '1%');
      return answer(body, finish);
    } });
    const review = new NoteReview(store.db, notes, model.summarize, model.isConfigured, Date.now, () => user);
    await review.tick(() => today);
    assert.equal(review.read(user, yesterday).issue, 'limited');
    assert.equal(review.read(user, yesterday).attempts, 0);
    limited = false;
    assert.equal(await review.rerun(user, yesterday), 'ready');
    const old = review.read(user, yesterday);
    assert.equal(old.result?.carry, '试印');
    assert.doesNotMatch(JSON.stringify(old.result), /隐藏思考/);
    finish = 'length';
    body = hidden;
    assert.equal(await review.rerun(user, yesterday), 'failed');
    assert.deepEqual(review.read(user, yesterday), old);
    finish = 'stop';
    body = '<think>' + hidden;
    assert.equal((await review.preview(user, today, () => today)).status, 'failed');
    assert.equal(review.readPreview(user, today).status, 'pending');
    assert.deepEqual(requests, ['GET', 'GET', 'POST', 'GET', 'POST', 'GET', 'POST']);
  } finally { store.close(); }
});
