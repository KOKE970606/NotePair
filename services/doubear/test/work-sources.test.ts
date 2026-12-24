import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkSources } from '../src/work-sources.ts';

const start = Date.parse('2026-01-01T23:59:58Z');
const stamp = (n: number) => new Date(start + n * 1000).toISOString();
const row = (type: string, payload: object, n = 0) => ({ timestamp: stamp(n), type, payload });
const user = (text: string, n = 0) => row('response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text }, { type: 'input_image', image_url: '私人图片' }],
}, n);
const answer = (text: string, n = 3, phase = 'final_answer') => row('response_item', {
  type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }, { type: 'reasoning', text: '思考' }],
}, n);
const old = (type: string, message: string, n: number) => row('event_msg', { type, message }, n);
const lines = (...items: unknown[]) => items.map(x => JSON.stringify(x)).join('\n') + '\n';
const rollout = () => 'rollout-2026-01-01T23-59-58-' + randomUUID() + '.jsonl';
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'work-test-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 2 }));
  const dir = join(home, 'sessions', '2026', '01', '01'), archived = join(home, 'archived_sessions');
  await mkdir(dir, { recursive: true });
  await mkdir(archived);
  return { home, dir, archived, path: join(dir, rollout()), project: join(home, '手账应用') };
}

test('Codex 只收主会话的明确问答，去双写和注入，跨日按终答入账，追问保留目标', async t => {
  const { home, path, project } = await fixture(t);
  const data = lines(row('session_meta', { source: 'vscode', cwd: project, instructions: '私人指令' }),
    user('<environment_context>注入</environment_context>'), user('# AGENTS.md instructions for /demo\n注入'),
    user('调整窗口布局'), old('user_message', '调整窗口布局', 0),
    answer('中间步骤', 1, 'commentary'), row('response_item', { type: 'function_call_output', output: '私人输出' }),
    row('response_item', { role: 'developer', type: 'message', content: [{ type: 'input_text', text: '私人开发要求' }] }),
    answer('布局已调整\n密码：示例'), old('agent_message', '重复终答', 3), row('event_msg', { type: 'task_complete' }, 3),
    user('不对，改成三列', 4), answer('现在是三列。', 5),
    row('turn_context', { cwd: join(home, '网站') }, 6), user('安排下一版', 6));
  await writeFile(path, data);
  const result = await createWorkSources({ codexHome: home })();
  assert.deepEqual(result.roots, [project, join(home, '网站')]);
  assert.deepEqual(result.events.map(({ scope, ...rest }) => rest), [
    { source: 'codex', project: '手账应用', time: start + 3000, user: '调整窗口布局', reply: '布局已调整' },
    { source: 'codex', project: '手账应用', time: start + 5000, user: '调整窗口布局 → 不对，改成三列', reply: '现在是三列。' },
    { source: 'codex', project: '网站', time: start + 6000, user: '安排下一版' },
  ]);
  assert.equal(await readFile(path, 'utf8'), data);
});

test('旧版归档、长行跳过、尾行续写及缓存刷新，忽略子会话、分身和无用户的回复', async t => {
  const { home, dir, archived, project, path } = await fixture(t);
  const scan = createWorkSources({ codexHome: home });
  const ignored = lines(user('不能收集'), answer('不能输出'));
  for (const meta of [{ source: { subagent: { thread_spawn: {} } } }, { forked_from_id: randomUUID() }, { agent_role: 'worker' }]) {
    await writeFile(join(dir, rollout()), lines(row('session_meta', { ...meta, cwd: project })) + ignored);
  }
  await writeFile(join(dir, rollout()), lines(answer('未配对')));
  await writeFile(join(archived, rollout()), lines(old('user_message', '整理相册', 0),
    row('event_msg', { type: 'agent_message', message: '过程', phase: 'commentary' }, 1), old('agent_message', '相册已整理', 2)));
  const partial = JSON.stringify(answer('发布完毕', 7));
  await writeFile(path, lines(user('跨块'.repeat(300000)), user('发布版本', 5)) + partial.slice(0, -4));
  const first = await scan();
  assert.deepEqual(first.roots, []);
  assert.deepEqual(first.events.map(e => [e.user, e.reply]), [['整理相册', '相册已整理'], ['发布版本', undefined]]);
  first.events[0].user = '不能改写缓存';
  assert.equal((await scan()).events[0].user, '整理相册');
  await appendFile(path, partial.slice(-4));
  assert.equal((await scan()).events.at(-1)?.reply, '发布完毕');
  await writeFile(path, lines(user('重新开始', 8)));
  const { scope, ...rest } = (await scan()).events.at(-1)!;
  assert.match(scope!, /^[a-f0-9]{64}$/);
  assert.deepEqual(rest, { source: 'codex', project: 'Codex', time: start + 8000, user: '重新开始' });
});

test('提前终止、超长新提问及另起话题均不能拿别的回答冒充成果', async t => {
  const { home, path } = await fixture(t);
  const long = '长'.repeat(520 * 1024);
  await writeFile(path, lines(
    old('user_message', '安排界面', 0), old('agent_message', '正在排版', 1), row('event_msg', { type: 'turn_aborted' }, 2),
    user('需要重画头像', 3), user('整理文档', 4), answer('文档已整理', 5),
    user('检查剪贴板', 6), user(long, 7), answer('不能错配', 8),
    user('统计记录', 9), row('response_item', { type: 'function_call_output', output: long }, 10), answer('统计完毕', 11),
  ));
  const { events } = await createWorkSources({ codexHome: home })();
  assert.deepEqual(events.map(e => [e.user, e.reply]), [
    ['安排界面', undefined], ['需要重画头像', undefined], ['整理文档', '文档已整理'],
    ['检查剪贴板', undefined], ['统计记录', '统计完毕'],
  ]);
});

test('Antigravity 只收用户请求和无工具终答，不取思考、工作区之外的元数据或活动文件', async t => {
  const { home, project } = await fixture(t);
  const ag = (name: string, source: string, content: string, n: number, extra = {}) => ({
    type: name, created_at: stamp(n), status: 'DONE', source, content, thinking: '隐藏的规划', ...extra,
  });
  const homes = [join(home, 'antigravity'), join(home, 'antigravity-cli')];
  for (const [i, dir] of homes.entries()) {
    const logs = join(dir, 'brain', randomUUID(), '.system_generated', 'logs');
    await mkdir(logs, { recursive: true });
    const metadata = i ? 'cwd: ' + project : 'active file: ' + join(project, '私人文件.md');
    const request = '<USER_REQUEST>排查构建</USER_REQUEST>\n<ADDITIONAL_METADATA>' + metadata + '</ADDITIONAL_METADATA>';
    await writeFile(join(logs, 'transcript.jsonl'), lines(
      ag('PLANNER_RESPONSE', 'MODEL', '无用户不记录', 0),
      ag('USER_INPUT', 'USER_EXPLICIT', request, 1 + i),
      ag('PLANNER_RESPONSE', 'MODEL', '步骤', 2 + i, { tool_calls: [{ name: '执行' }] }),
      ag('PLANNER_RESPONSE', 'MODEL', '编译已通过', 3 + i, { tool_calls: [] }),
      ag('PLANNER_RESPONSE', 'MODEL', '在跑', 4 + i, { status: 'PENDING' }),
      ag('PLANNER_RESPONSE', 'MODEL', '私人工具', 5 + i, { tool_calls: [{}] })));
  }
  const result = await createWorkSources({ antigravityHomes: homes })();
  assert.deepEqual(result.roots, [project]);
  assert.deepEqual(result.events.map(({ scope, ...rest }) => rest), ['Antigravity', '手账应用'].map((name, i) => ({
    source: 'antigravity', project: name, user: '排查构建', reply: '编译已通过', time: start + (3 + i) * 1000,
  })));
});

test('扫描只在指定层级读取正常文件，拒绝链接、其它文件名和嵌套目录', async t => {
  const { home, dir, path } = await fixture(t);
  const text = lines(user('不允许'), answer('越界'));
  const nested = join(dir, 'subdir');
  await mkdir(nested);
  await writeFile(join(nested, rollout()), text);
  await writeFile(join(dir, 'other.jsonl'), text);
  await writeFile(path, text);
  await link(path, join(home, 'outside.jsonl'));
  await symlink(nested, join(home, 'sessions', '2026', '01', '02'), 'junction');
  const ag = join(home, 'brain', randomUUID());
  await mkdir(ag, { recursive: true });
  await mkdir(join(nested, 'logs'));
  await writeFile(join(nested, 'logs', 'transcript.jsonl'), text);
  await symlink(nested, join(ag, '.system_generated'), 'junction');
  assert.deepEqual(await createWorkSources({ codexHome: home, antigravityHomes: [home] })(), { events: [], roots: [] });
});

test('终答里的明确配图关联只留指纹和安全说明，拒绝其它会话、路径和工具结果', async t => {
  const { home, path } = await fixture(t);
  const thread = path.slice(-42, -6);
  const file = (id: string) => join(home, 'generated_images', id, 'ig_' + 'c'.repeat(28) + '.png').replaceAll('\\', '/');
  await writeFile(path, lines(user('画列车'), row('response_item', { type: 'function_call_output', output: '![工具里的图](' + file(thread) + ')' }),
    answer('![晨雾中的列车](' + file(thread) + ')\n![另一图](' + file(randomUUID()) + ')\n![密钥](' + file(thread) + ')')));
  const { events } = await createWorkSources({ codexHome: home })();
  assert.equal(events[0].pictures!.length, 1);
  assert.match(events[0].pictures![0].link, /^[a-f0-9]{64}$/);
  assert.equal(events[0].pictures![0].caption, '晨雾中的列车');
  assert.doesNotMatch(JSON.stringify(events), /工具里的图|generated_images|另一图|密钥/);
});
