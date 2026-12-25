import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatComplete, type FetchLike } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { loadSettings, savePersonalModel, saveWorkJournal } from '../src/settings.ts';
import { summarizeWork } from '../src/work-summary.ts';

const profile = { provider: 'compatible', apiKey: 'sk-cp-' + 'fixture', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' };
const material = [{ name: '绘本', items: [{ from: 'Codex', ask: '调暗夜景', answer: '再试两版' }] }];
const quota = () => Response.json({ base_resp: { status_code: 0 }, model_remains: [{
  model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: '10%',
  current_weekly_total_percent: '100%', current_weekly_used_percent: '20%',
}] });
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'safe-work-summary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await savePersonalModel(root, profile);
  await saveWorkJournal(root, true, false);
  const bodies: any[] = [];
  const send = (model: FetchLike, groups = material) => summarizeWork({
    root, material: groups, language: 'zh-CN', active: () => true,
    request: async (url, init) => {
      if (String(url).endsWith('/remains_percent')) return quota();
      bodies.push(JSON.parse(String(init?.body)));
      return model(url, init);
    },
  });
  return { root, send, bodies };
}

const topic = { title: '夜色', text: '决定试印。', refs: [1], tasks: [] };
const report = { groups: [{ n: 1, topics: [topic] }] };

test('订阅失败只保存已知的状态码，不记录上游请求和错误正文，区分身份、限流和单批拒绝', async t => {
  const { root, send } = await setup(t);
  for (const [status, code, issue] of [
    [400, 1026, 'rejected'], [200, 1027, 'rejected'], [403, 1004, 'auth'],
    [200, 1002, 'rate'], [429, 0, 'rate'], [500, 9001, 'request'], [413, 1039, 'length'],
  ] as const) {
    assert.deepEqual(await send(async () => Response.json({
      error: { code, message: '不可记录的服务端正文' },
    }, { status })), { issue });
  }
  assert.deepEqual(await send(async () => Response.json({
    choices: [{ finish_reason: 'content_filter', message: { content: '不入账的内容' } }],
  })), { issue: 'rejected' });
  const logs = await readModelCalls(root);
  assert.ok(logs.every(c => !c.ok));
  assert.match(logs[0].reason!, /HTTP 400 \/ 1026/);
  assert.doesNotMatch(JSON.stringify(logs), /服务端正文|不入账的内容|9001|夜景|sk-cp/);
});
function answer(content: unknown, finish = 'stop') {
  return Response.json({ choices: [{ finish_reason: finish, message: { content, reasoning_content: '隐藏思考' } }],
    usage: { prompt_tokens: 200, completion_tokens: finish === 'length' ? 8192 : 55 } });
}

test('仅对话手账调整推理与生成预算，遇截断即使局部 JSON 可解析也不采用', async t => {
  const { root, bodies, send } = await setup(t);
  for (const content of [null, '', JSON.stringify(report)]) {
    assert.deepEqual(await send(async () => answer(content, 'length')), { issue: 'length' });
  }
  const result = await send(async () => answer(JSON.stringify(report)));
  assert.deepEqual(result, [[{ title: '夜色', text: '决定试印。', tasks: [] }]]);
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

test('拒绝错位、越界引用、敏感回复、无依据的话题及异常原文入账', async t => {
  const { root, send } = await setup(t);
  const submit = (n: unknown, fields = {}) => send(async () => answer(JSON.stringify({ groups: [{ n, topics: [{ ...topic, ...fields }] }] })));
  for (const n of ['01', ' 1', 2, true, [1]]) assert.deepEqual(await submit(n), { issue: 'format' });
  assert.deepEqual(await submit(1, { title: '密码：模拟敏感值' }), { issue: 'filtered' });
  assert.deepEqual(await submit(1, { refs: [] }), { issue: 'format' });
  assert.deepEqual(await submit(1, { refs: [2] }), { issue: 'format' });
  assert.deepEqual(await submit(1, { text: '☑ 验收通过' }), { issue: 'format' });
  assert.deepEqual(await send(async () => { throw Error('不应存入账本的正文'); }), { issue: 'request' });
  assert.deepEqual(await send(async () => { throw new DOMException('不应存入账本的正文', 'AbortError'); }), { issue: 'timeout' });
  const calls = await readModelCalls(root);
  assert.doesNotMatch(JSON.stringify(calls), /模拟敏感值|不应存入账本|调暗|隐藏思考|password|sk-cp-/);
  assert.ok(calls.some(c => c.reason?.includes('脱敏')));
  assert.ok(calls.some(c => c.reason?.includes('超时')));
});

test('三态只采信同组同句证据，不把疑问、否定、计划、助手建议或截断的飞书片段当作完成', async t => {
  const { root, send } = await setup(t);
  await saveWorkJournal(root, true, true);
  async function check(ask: string, quote: string, label: string, state: string, expected: boolean, reply = '', feishu = false) {
    const tasks = [{ label, state, ref: 1, quote }];
    const answerBody = JSON.stringify({ groups: [{ n: 1, topics: [{ ...topic, tasks }] }] });
    const result = await send(async () => answer(answerBody), [{ name: '样例', items: [
      { from: feishu ? 'Feishu' : 'Codex', ask, answer: reply },
    ] }]);
    assert.ok(Array.isArray(result));
    assert.deepEqual(result[0][0].tasks, expected ? [{ label, state }] : [], ask);
  }
  await check('请把照片分组', '请把照片分组', '照片分组', 'todo', true);
  await check('正在做照片分组', '正在做照片分组', '照片分组', 'doing', true);
  await check('确认进度', '已完成照片分组', '照片分组', 'done', true, '已完成照片分组。');
  await check('已完成照片分组', '已完成照片分组', '照片分组', 'done', true, '', true);
  await check('已完成照片分组…', '已完成照片分组', '照片分组', 'done', false, '', true);
  await check('...已完成照片分组', '已完成照片分组', '照片分组', 'done', false, '', true);
  await check('已完成照片分组' + '了'.repeat(173), '已完成照片分组', '照片分组', 'done', false, '', true);
  await check('请把照片分组', '请把照片分组', '照片分组', 'todo', true, '', true);
  await check('测试通过，尚未安装', '测试通过', '安装', 'done', false);
  await check('已完成照片分组吗？', '已完成照片分组', '照片分组', 'done', false);
  await check('尚未完成了照片分组', '完成了照片分组', '照片分组', 'done', false);
  await check('请在安装完成后回复', '安装完成', '安装', 'done', false);
  await check('继续核对', '已完成照片分组', '照片分组', 'done', false, '我会尽快完成。');
  await check('确认', '请把照片分组', '照片分组', 'todo', false, '请把照片分组');
  await check('已完成安装 → 刚才说错了', '已完成安装', '安装', 'done', false);
});

test('图只取有序的显式关系，飞书开关独立，闲聊允许不留贴', async t => {
  const { send, bodies } = await setup(t);
  const items = [{ from: 'Codex', ask: '流程先选纸，再试印，最后装订', answer: '已确认' }];
  const draw = (diagram: string[]) => send(async () => answer(JSON.stringify({
    groups: [{ n: 1, topics: [{ ...topic, diagram }] }],
  })), [{ name: '绘本', items }]);
  const valid = await draw(['选纸', '试印', '装订']);
  assert.ok(Array.isArray(valid) && valid[0][0].diagram?.length === 3);
  const invalid = await draw(['试印', '选纸', '交付']);
  assert.ok(Array.isArray(invalid) && !invalid[0][0].diagram);
  assert.deepEqual(await send(async () => answer('{"groups":[{"n":1,"topics":[]}]}')), [[]]);
  assert.equal(await send(async () => answer(''), [{ name: 'Feishu', items: [{ from: 'Feishu', ask: '消息', answer: '' }] }]), 'off');
  assert.equal(bodies.length, 3);
});
