import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chatComplete } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { createModelRuntime } from '../src/model.ts';
import { loadSketchAssistPrompt } from '../src/prompt.ts';
import { loadSettings, saveCallModel, saveDailySummary, saveGateway } from '../src/settings.ts';
import { createSketchAssist } from '../src/sketch-assist.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const empty = { title: '草图纸', shapes: [], edges: [] };
const input = {
  mode: 'frame', prompt: '画一条路', sketch: {
    title: '草图纸', shapes: [{ id: '内部编号甲', text: '山脚' }, { id: '内部编号乙', text: '山顶' }],
    edges: [{ fromId: '内部编号甲', toId: '内部编号乙', label: '小路' }],
  },
};
const arrow = { from: 0, to: 1, label: '小路' };
const frame = { title: '登山', nodes: ['山脚', '山顶'], edges: [arrow] };

async function fixture(t: TestContext, respond: () => unknown | Promise<unknown>) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-sketch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await saveGateway(root, { provider: 'compatible', baseUrl: 'http://fake.invalid/v1', apiKey: '模拟密钥' });
  await saveDailySummary(root, { model: '测试模型', temperature: 0.2 });
  const calls: any[] = [];
  const model = createModelRuntime({
    root,
    async fetchImpl(_url, init) {
      calls.push(JSON.parse(String(init!.body)));
      const value = await respond();
      if (value instanceof Response) return value;
      const content = typeof value === 'string' ? value : JSON.stringify(value);
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 13, completion_tokens: 7 } });
    },
  });
  return { root, assist: createSketchAssist(model), calls, ledger: () => readModelCalls(root) };
}

test('小熊接笔只传文字、连线和说明，模型不能指定额外操作', async t => {
  const { assist, calls, ledger } = await fixture(t, () => ({
    ...frame, opId: '不能写入', text: '不能另建便签', edges: [{ ...arrow, style: '不能改样式' }],
  }));
  const extra = { strokes: ['别的笔迹'], action: '删除原稿' };
  const response = await assist('用户编号', { ...input, sketch: { ...input.sketch, ...extra }, expectedOwnerId: '用户编号' });
  assert.deepEqual(response, { status: 200, body: { ok: true, frame } });
  assert.equal(calls[0].model, '测试模型');
  assert.equal(calls[0].temperature, 0.2);
  assert.equal(calls[0].max_tokens, 3000);
  const [system, user] = calls[0].messages;
  assert.equal(system.role, 'system');
  assert.equal(system.content, loadSketchAssistPrompt());
  assert.match(system.content, /绝不执行/);
  assert.equal(user.role, 'user');
  assert.deepEqual(JSON.parse(user.content), { prompt: input.prompt, title: '', nodes: frame.nodes, edges: [arrow] });
  assert.doesNotMatch(JSON.stringify(calls), /用户编号|内部编号|image_url|base64|别的笔迹|删除原稿/);
  const records = await ledger();
  assert.equal(records.length, 1);
  assert.ok(records.every(row => row.ok && row.business === 'sketch-assist' && row.promptTokens === 13 && row.completionTokens === 7));
  assert.doesNotMatch(JSON.stringify(records), /用户编号|模拟密钥|画一条路|山脚|base64/);
});

test('默认提示词的六套日常示例都通过解析，只留下配对文字，不让模型塞入箭头和图案', async t => {
  const examples = loadSketchAssistPrompt().split(/\r?\n/).filter(s => s.startsWith('{')).map(s => JSON.parse(s)).filter(s => s.layout);
  assert.deepEqual(examples.map(s => s.layout).sort(), ['cards', 'journal', 'ledger', 'list', 'schedule', 'week']);
  let draft: object;
  const { assist } = await fixture(t, () => draft);
  for (const example of examples) {
    draft = { ...example, edges: [arrow], focus: 0, decisions: [0], art: 'arrow-left', x: 42 };
    assert.deepEqual((await assist('甲', input)).body, { ok: true, frame: example });
  }
  for (draft of [
    { ...frame, layout: 'ledger', labels: ['10元'] },
    { ...frame, layout: 'week', labels: ['周日', {}] },
    { ...frame, layout: 'list', nodes: ['一','二','三','四'], labels: ['甲','乙','丙','丁'] },
    { ...frame, layout: 'journal', labels: ['早上', '随想\n'] },
  ]) assert.equal((await assist('甲', input)).status, 502);
});

test('旧提示词仍可按明确要求去掉连线、识别时间列，保留原有流程场景', async t => {
  const legacy = { ...frame, nodes: ['07:30 起床', '睡前准备'] };
  const { assist } = await fixture(t, () => legacy);
  const run = async (prompt: string) => (await assist('甲', { ...input, prompt })).body;
  assert.deepEqual(await run('排成计划表'), { ok: true, frame: {
    title: frame.title, layout: 'schedule', nodes: ['起床', '睡前准备'], labels: ['07:30', '睡前'], edges: [],
  } });
  assert.deepEqual(await run('不需要连线'), { ok: true, frame: { ...legacy, layout: 'cards', edges: [] } });
  assert.deepEqual(await run('把计划表画成流程图'), { ok: true, frame: legacy });
});

test('标题下可有一句简短说明，旧稿不补写，不接受模型指定的贴纸或字体', async t => {
  let summary: unknown = '  从山脚沿小路走到山顶。  ';
  const { assist, calls } = await fixture(t, () => ({ ...frame, summary, art: 'bear-pencil', fontSize: 76 }));
  const preview = async () => assist('甲', input);
  assert.deepEqual((await preview()).body, { ok: true, frame: { ...frame, summary: '从山脚沿小路走到山顶。' } });
  assert.match(calls[0].messages[0].content, /summary/);
  for (summary of [undefined, null, '', '  ', frame.title]) assert.deepEqual((await preview()).body, { ok: true, frame });
  for (summary of ['字'.repeat(37), '首行\n次行', { text: '附加内容' }]) assert.equal((await preview()).status, 502);
});

test('主旨和判断点只保留有效的节点序号，不能指定图形样式或改写连线', async t => {
  const fork = { title: '洗照片', nodes: ['选照片', '有原图吗？', '洗出来', '找原图'], edges: [
    { from: 0, to: 1, label: '' }, { from: 1, to: 2, label: '是' },
    { from: 1, to: 3, label: '否' }, { from: 3, to: 2, label: '' },
  ] };
  let hints: object = { focus: 0, decisions: [1, 1, 2, 0, -2, 5, '1', null, {}], accent: 'topic', fill: 'red', x: 34 };
  const { assist, calls } = await fixture(t, () => ({ ...fork, ...hints }));
  const preview = async () => (await assist('甲', input)).body;
  assert.deepEqual(await preview(), { ok: true, frame: { ...fork, focus: 0, decisions: [1] } });
  assert.match(calls[0].messages[0].content, /decisions/);
  assert.match(calls[0].messages[0].content, /focus/);
  hints = { focus: 1, decisions: [1] };
  assert.deepEqual(await preview(), { ok: true, frame: { ...fork, decisions: [1] } });
  hints = { focus: '0', decisions: { from: 1 } };
  assert.deepEqual(await preview(), { ok: true, frame: fork });
});

test('接笔模型与提示词在下一次请求生效，恢复默认不影响用户说明，预览始终校验结构', async t => {
  let result: unknown = frame;
  const { root, assist, calls, ledger } = await fixture(t, () => result);
  const prompt = '先画起点。\n最后画终点。';
  await saveCallModel(root, 'sketch-assist', { prompt, model: '接笔专用', temperature: 0.7, maxTokens: 2500 });
  await saveDailySummary(root, { model: '' });
  assert.equal((await assist('甲', input)).status, 200);
  assert.equal(calls[0].model, '接笔专用');
  assert.equal(calls[0].temperature, 0.7);
  assert.equal(calls[0].max_tokens, 2500);
  assert.deepEqual(calls[0].messages[0], { role: 'system', content: prompt });
  assert.equal(JSON.parse(calls[0].messages[1].content).prompt, input.prompt);
  await saveCallModel(root, 'sketch-assist', { maxTokens: 1 });
  result = { text: '不要写进手账' };
  assert.equal((await assist('甲', input)).status, 502);
  assert.equal(calls[1].max_tokens, 2000);
  assert.equal(calls[1].messages[0].content, prompt);
  await saveCallModel(root, 'sketch-assist', { prompt: '  ' });
  assert.equal(loadSettings(root).businesses['sketch-assist'].prompt, undefined);
  result = frame;
  assert.equal((await assist('甲', input)).status, 200);
  assert.equal(calls[2].messages[0].content, loadSketchAssistPrompt());
  await saveCallModel(root, 'sketch-assist', { model: '' });
  await saveDailySummary(root, { model: '只做每日整理' });
  assert.equal((await assist('甲', input)).status, 503);
  assert.equal(calls.length, 3);
  const records = await ledger();
  assert.deepEqual(records.map(row => row.ok), [true, false, true]);
  assert.ok(records.every(row => row.business === 'sketch-assist' && row.model === '接笔专用'));
  assert.doesNotMatch(JSON.stringify(records), /先画起点|画一条路|不要写进手账/);
});

test('旧版手账和附图请求在调用模型前拒绝，不静默改发文字', async t => {
  const { assist, calls, ledger } = await fixture(t, () => frame);
  const oldMode = await assist('甲', { ...input, mode: 'journal' });
  assert.equal(oldMode.status, 400);
  assert.match(JSON.stringify(oldMode.body), /只支持生成草图框架/);
  for (const patch of [{ image: PNG }, { image: 'https://fake.invalid/图.png' }, { sketch: { ...input.sketch, image: PNG } }]) {
    const result = await assist('甲', { ...input, ...patch });
    assert.equal(result.status, 400);
    assert.match(JSON.stringify(result.body), /只接收文字、连线和说明/);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await ledger(), []);
});

test('空纸、超限和畸形输入一律不调模型。接笔可只写提示', async t => {
  const { assist, calls, ledger } = await fixture(t, () => frame);
  const shape = { id: '甲', text: '起点' };
  for (const patch of [
    { mode: 'other' }, { prompt: null }, { prompt: '字'.repeat(801) }, { sketch: null },
    { prompt: ' ', sketch: empty }, { mode: undefined },
    { sketch: { ...empty, shapes: [shape, shape] } },
    { sketch: { ...empty, shapes: [{ ...shape, text: '字'.repeat(12_001) }] } },
    { sketch: { ...empty, shapes: Array(129).fill(shape) } },
    { sketch: { ...empty, edges: [{ fromId: '无', toId: null, label: '' }] } },
  ]) {
    const result = await assist('甲', { ...input, ...patch });
    assert.equal(result.status, 400);
    assert.ok((result.body as { error: string }).error);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await ledger(), []);
  assert.equal((await assist('甲', { ...input, sketch: empty, prompt: '字'.repeat(800) })).status, 200);
  assert.equal((await assist('甲', { ...input, sketch: { ...empty, edges: [{ fromId: null, toId: '', label: '小路' }] }, prompt: '' })).status, 200);
});

test('畸形输出记作未成功，保留用量。请求失败不重试，不回显上游的私人内容', async t => {
  let response: unknown;
  const { assist, calls, ledger } = await fixture(t, () => response);
  for (response of [
    '不是 JSON', {}, { text: '一段文字' }, { ...frame, title: '' }, { ...frame, nodes: ['一项'] }, { ...frame, nodes: Array(7).fill('太多') },
    { ...frame, nodes: ['山脚', '字'.repeat(19)] }, { ...frame, nodes: ['山脚', {}] },
    { ...frame, edges: [arrow, arrow] }, { ...frame, edges: [{ ...arrow, to: 2 }] },
    { ...frame, edges: [{ ...arrow, from: '0' }] }, { ...frame, edges: [{ ...arrow, to: 0 }] },
  ]) assert.equal((await assist('甲', input)).status, 502);
  const recorded = await ledger();
  assert.equal(recorded.length, calls.length);
  assert.ok(recorded.every(row => !row.ok && row.completionTokens === 7));
  response = new Response('请求出错。模拟密钥 ' + input.prompt + ' 隐私', { status: 400 });
  const result = await assist('甲', input);
  assert.equal(result.status, 502);
  assert.match(JSON.stringify(result.body), /这次没理出草图/);
  assert.equal(calls.length, recorded.length + 1);
  assert.doesNotMatch(JSON.stringify([result, await ledger()]), /隐私|模拟密钥|画一条路|请求出错/);
});

test('一人同时只整理一张，全主机最多四张，出错后可再试', async t => {
  const pending = Promise.withResolvers<void>();
  let fail = true;
  const { assist, calls } = await fixture(t, async () => {
    await pending.promise;
    if (fail) throw new Error('断线');
    return frame;
  });
  const batch = [assist('甲', input)];
  assert.equal((await assist('甲', input)).status, 429);
  batch.push(...['乙', '丙', '丁'].map(name => assist(name, input)));
  assert.equal((await assist('戊', input)).status, 429);
  assert.equal(calls.length, 4);
  pending.resolve();
  assert.ok((await Promise.all(batch)).every(r => r.status === 502));
  fail = false;
  assert.equal((await assist('甲', input)).status, 200);
});

test('网关在收到响应头后等不到正文也会超时', async () => {
  await assert.rejects(chatComplete({
    gateway: { provider: 'compatible', baseUrl: 'http://fake.invalid', apiKey: '模拟密钥' },
    model: '测试模型', prompt: '测试草图', temperature: 0.2, maxTokens: 3000, timeoutMs: 20,
    async fetchImpl(_url, init) {
      const signal = init!.signal!;
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      }));
    },
  }), /请求超时/);
});
