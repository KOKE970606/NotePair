import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWorkLark } from '../src/work-lark.ts';

const start = Date.parse('2026-12-21T00:00:00.250Z'), end = start + 10_000;
const options = { start, end, active: () => true };
const me = { identity: 'user', available: true, profile: '模拟配置', brand: 'feishu', appId: 'cli_demo',
  onBehalfOf: { openId: 'ou_me', userName: '样例甲' } };
const hit = (i: number, display_info = '完成了手册插画', meta = {}) => ({
  id: 'om_' + i, display_info,
  meta_data: { message_id: 'om_' + i, chat_id: 'oc_chat', type: 'text', from_id: 'ou_me',
    create_time: new Date(start + i).toISOString(), ...meta },
});
const ok = (items: unknown[], fields = {}) => ({ ok: true, identity: 'user', data: { items, has_more: false, ...fields } });
type Run = NonNullable<Parameters<typeof readWorkLark>[0]['run']>;

// 记录每次调用并按序给出合成响应，不启动 CLI，不访问账号或本地配置。
function fake(...answers: unknown[]) {
  const calls: { args: string[]; input: string; profile?: string }[] = [];
  const run: Run = async (args, input, _active, profile) => {
    calls.push({ args, input, profile });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { run, calls };
}

test('飞书仅以本人身份按发送人搜索，跨页去重、去高亮、按时间分组，不请求详情或其他接口', async () => {
  const a = hit(0), b = hit(2, '已<h>复核</h>新版动效'), c = hit(3, '确定试印', { chat_id: 'oc_different' });
  const mock = fake(me,
    ok([b, hit(4, '文件', { type: 'file' }), a, hit(-1)], { has_more: true, page_token: 'more+1=' }),
    ok([a, c, hit(10000)], { page_token: '末页游标无效' }), me);
  const { events, account, issue } = await readWorkLark({ ...options, run: mock.run });
  assert.equal(issue, undefined);
  assert.match(account!, /^[a-f0-9]{64}$/);
  assert.match(events[0].scope!, /^[a-f0-9]{64}$/);
  assert.equal(events[0].scope, events[1].scope);
  assert.notEqual(events[1].scope, events[2].scope);
  assert.deepEqual(events.map(({ scope, ...rest }) => rest), [
    { source: 'lark', project: '飞书', time: start, user: '完成了手册插画', selfSent: true },
    { source: 'lark', project: '飞书', time: start + 2, user: '已复核新版动效', selfSent: true },
    { source: 'lark', project: '飞书', time: start + 3, user: '确定试印', selfSent: true },
  ]);
  assert.doesNotMatch(JSON.stringify(events), /ou_|om_|oc_|cli_|样例|模拟|预览|@|more|<h>/);
  const { calls } = mock;
  assert.equal(calls.length, 4);
  const time_range = { start_time: '2026-12-21T00:00:00Z', end_time: '2026-12-21T00:00:11Z' };
  for (const { args, profile, input } of calls) {
    assert.deepEqual(args.slice(-2), ['--as', 'user']);
    assert.doesNotMatch(args.join(' '), /ou_|om_|oc_|cli_|样例|模拟|--output|download|--file|--yes/);
    if (args[0] === 'whoami') { assert.deepEqual(args, ['whoami', '--as', 'user']); continue; }
    assert.equal(profile, me.profile);
    assert.deepEqual(args.slice(0, 4), ['api', 'POST', '/open-apis/im/v1/messages/search', '--params']);
    assert.deepEqual(args.slice(5), ['--data', '-', '--jq', '.', '--as', 'user']);
    assert.deepEqual(JSON.parse(input), { query: '', filter: { from_types: ['user'], from_ids: ['ou_me'], time_range } });
  }
  assert.deepEqual(JSON.parse(calls[1].args[4]), { user_id_type: 'open_id', page_size: 30 });
  assert.deepEqual(JSON.parse(calls[2].args[4]), { user_id_type: 'open_id', page_size: 30, page_token: 'more+1=' });
});

test('他人发送、身份不符、附件或非纯文字命中在读取搜索片段前丢弃，忽略额外正文', async () => {
  const invalid = [{ from_id: 'ou_other' }, { from_id: 'ou_ME' }, { from_id: undefined }, { from_id: 'cli_bot' },
    { type: 'post' }, { type: 'file' }, { type: 'merge_forward' }, { type: 'image' },
    { deleted: true }, { parent_id: 'om_parent' }, { root_id: 'om_root' }, { message_id: 'om_wrong' }];
  const others = invalid.map((meta, i) => ({
    meta_data: hit(i, '', meta).meta_data, id: 'om_' + i,
    get display_info() { throw Error('不应读到他人消息或附件'); },
  }));
  const own = { ...hit(25, '已确认样稿', { create_time: '2026-12-21T08:00:02+08:00' }),
    get body() { throw Error('禁止读详情'); } };
  const mock = fake(me, ok([...others, own]), me);
  const result = await readWorkLark({ ...options, run: mock.run });
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.events.map(e => e.user), ['已确认样稿']);
  assert.equal(mock.calls.length, 3);
});

test('排除提及、引用、转发、未知标记、敏感内容及账号名，片段之外不取信息', async () => {
  const invalid = ['@样例甲 请审核', '@_user_11 请审核', '＠所有人 赶紧处理', '引用：他人内容', '回复:旧消息', '转发：评论',
    '准备好了\n> 旧内容', '文件在 D:\\user\\log', '私<h>钥</h>请保存', '联系 18700000000',
    '转告样例甲', '不要保留 ou_person', '点开<at>甲</at>', '转发 &lt;attachment&gt;', '请看 https://example.invalid',
    '系统 <h id="bad">信息', '拒绝合并 om_demo', '测试'.repeat(17000)];
  const mock = fake(me, ok(invalid.map((value, i) => hit(i, value))), me);
  const result = await readWorkLark({ ...options, run: mock.run });
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.events, []);
});

test('账号变化、机器人身份、权限异常和无效登录一律放弃，不传出错误细节或部分内容', async () => {
  const a = hit(1);
  const { account } = await readWorkLark({ ...options, run: fake(me, ok([]), me).run });
  for (const changed of [{ ...me, available: false }, { ...me, identity: 'bot' }, { ...me, appId: 'cli_new' },
    { ...me, profile: '个人二' }, { ...me, onBehalfOf: { openId: 'ou_ME' } }, { ...me, onBehalfOf: {} }]) {
    const mock = fake(changed);
    const blocked = { events: [], issue: 'unavailable' };
    assert.deepEqual(await readWorkLark({ ...options, run: mock.run, account }), blocked);
    assert.equal(mock.calls.length, 1);
    assert.deepEqual(await readWorkLark({ ...options, run: fake(me, ok([a]), changed).run }), blocked);
  }
  for (const bad of [{ ...ok([a]), identity: 'bot' }, { ...ok([a]), ok: false }, new Error('模拟私密内容')]) {
    assert.deepEqual(await readWorkLark({ ...options, run: fake(me, bad).run }), { events: [], issue: 'retry' });
  }
});

test('四页仍不全或服务器提示未查全时只返回分窗信号，缺少片段、异常格式和游标可重试', async () => {
  const more = (page_token?: string) => ok([hit(1)], { has_more: true, page_token });
  for (const mock of [fake(me, more('a'), more('b'), more('c'), more('d'), me), fake(me, ok([], { total: 2 }), me),
    fake(me, ok([], { notice: '模拟私密提示' }), me)]) {
    const result = await readWorkLark({ ...options, run: mock.run });
    assert.equal(result.issue, 'partial');
    assert.match(result.account!, /^[a-f0-9]{64}$/);
    assert.deepEqual(result.events, []);
    assert.ok(mock.calls.every(c => c.args[1] !== 'GET'));
  }
  for (const mock of [fake(me, more()), fake(me, more('loop'), more('loop')), fake(me, ok([{ display_info: '预览' }])),
    fake(me, ok([{ meta_data: hit(0).meta_data }]), me), fake(me, ok([hit(8, '片段', { create_time: 'wrong' })]), me)]) {
    assert.deepEqual(await readWorkLark({ ...options, run: mock.run }), { events: [], issue: 'retry' });
  }
});

test('飞书多页读取中停用或失败均丢弃已读结果，不继续请求', async () => {
  const many = Array.from({ length: 30 }, (_, i) => hit(i));
  for (const stop of [true, false]) {
    const mock = fake(me, ok(many, { has_more: true, page_token: 'next' }), new Error('中断'));
    const result = await readWorkLark({ ...options, active: () => !stop || mock.calls.length < 2, run: mock.run });
    assert.deepEqual(result, { events: [], issue: 'retry' });
    assert.equal(mock.calls.length, stop ? 2 : 3);
  }
  const never = fake();
  await readWorkLark({ ...options, run: never.run, active: () => false });
  assert.equal(never.calls.length, 0);
});
