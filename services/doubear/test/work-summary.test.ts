import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatComplete, type FetchLike } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { loadSettings, savePersonalModel, saveWorkReports } from '../src/settings.ts';
import { summarizeWork } from '../src/work-summary.ts';

const profile = { provider: 'compatible', apiKey: 'sk-cp-' + 'fixture', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' };
const material = [{ name: '绘本', turns: [{ from: 'Codex' as const, ask: '调暗夜景', answer: '再试两版' }], commits: [], days: [] }];
const quota = () => Response.json({ base_resp: { status_code: 0 }, model_remains: [{
  model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: '10%',
  current_weekly_total_percent: '100%', current_weekly_used_percent: '20%',
}] });
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'safe-work-summary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await savePersonalModel(root, profile);
  await saveWorkReports(root, true);
  const bodies: any[] = [];
  const send = (model: FetchLike, kind: 'day' | 'week' = 'day') => summarizeWork({
    root, material, language: 'zh-CN', active: () => true, kind,
    request: async (url, init) => {
      if (String(url).endsWith('/remains_percent')) return quota();
      bodies.push(JSON.parse(String(init?.body)));
      return model(url, init);
    },
  });
  return { root, send, bodies };
}

const report = { summary: '你把夜色调柔和了。', projects: [{ n: 1, story: '你决定试印。', result: '', next: '' }] };
function answer(content: unknown, finish = 'stop') {
  return Response.json({ choices: [{ finish_reason: finish, message: { content, reasoning_content: '隐藏思考' } }],
    usage: { prompt_tokens: 200, completion_tokens: finish === 'length' ? 8192 : 55 } });
}

test('仅工作日报和周报调整推理与生成预算，遇截断即使局部 JSON 可解析也不采用', async t => {
  const { root, bodies, send } = await setup(t);
  for (const content of [null, '', JSON.stringify(report)]) {
    assert.deepEqual(await send(async () => answer(content, 'length')), { issue: 'length' });
  }
  const week = await send(async () => answer(JSON.stringify(report)), 'week');
  assert.deepEqual(week, { summary: report.summary, projects: [{ name: '绘本', story: '你决定试印。', result: '', next: '' }] });
  assert.equal(bodies.length, 4);
  for (const body of bodies) {
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.max_tokens, 8192);
    assert.equal(body.thinking, undefined);
  }
  const calls = await readModelCalls(root);
  assert.equal(calls.length, 4);
  assert.ok(calls.slice(0, 3).every(c => !c.ok && c.completionTokens === 8192 && c.reason?.includes('长度')));
  assert.doesNotMatch(JSON.stringify(calls), /隐藏思考|试印|夜景/);
  let ordinary;
  await chatComplete({ gateway: loadSettings(root).gateway, model: profile.model, prompt: '旧业务', temperature: .2,
    timeoutMs: 1000, maxTokens: 2048, fetchImpl: async (_, init) => {
      ordinary = JSON.parse(String(init?.body));
      return answer('正常');
    } });
  assert.equal(ordinary.max_tokens, 2048);
  assert.equal(ordinary.reasoning_effort, undefined);
});

test('空可选项和规范数字字符串可以使用，绝不接受错位项目或从不安全回答中回填原料', async t => {
  const { root, send } = await setup(t);
  const submit = (project: object) => send(async () => answer(JSON.stringify({ summary: '结果见页面。', projects: [project] })));
  assert.deepEqual(await submit({ n: '1', story: '你决定试印。', next: null }), {
    summary: '结果见页面。', projects: [{ name: '绘本', story: '你决定试印。', result: '', next: '' }],
  });
  for (const n of ['01', ' 1', 2, true, [1]]) assert.deepEqual(await submit({ n, story: '已核对' }), { issue: 'format' });
  assert.deepEqual(await submit({ n: 1, story: '密码：模拟敏感值' }), { issue: 'filtered' });
  const safe = await send(async () => answer(JSON.stringify({ ...report, summary: '密码：模拟敏感值' })));
  assert.equal('summary' in safe && safe.summary, '你决定试印。');
  assert.deepEqual(await send(async () => { throw Error('不应存入账本的正文'); }), { issue: 'request' });
  assert.deepEqual(await send(async () => { throw new DOMException('不应存入账本的正文', 'AbortError'); }), { issue: 'timeout' });
  const calls = await readModelCalls(root);
  assert.doesNotMatch(JSON.stringify(calls), /模拟敏感值|不应存入账本|调暗|隐藏思考|password|sk-cp-/);
  assert.ok(calls.some(c => c.reason?.includes('脱敏')));
  assert.ok(calls.some(c => c.reason?.includes('超时')));
});
