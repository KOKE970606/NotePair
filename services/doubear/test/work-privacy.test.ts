import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanProject, cleanReportProse, cleanWorkText } from '../src/work-privacy.ts';

test('工作节选按行排除凭据、联系方式、路径和原始日志，先过滤再截断', () => {
  const unsafe = [
    '本行不能保留 API_KEY=demo', '凭据 credential: unusable', '密码：虚构口令', 'sk-cp-test-only',
    'Authorization: Bearer demo', 'ghp_example', 'cookie: sid=demo', 'token：演示', '验证码 123456',
    '邮箱 test@example.invalid', '电话 +86 139 0000 0000', '路由 192.168.100.9',
    '从 C:\\Users\\demo\\private folder 获取', '拷贝 /tmp/demo/name.txt', '打开 https://example.invalid/path',
    'git push origin main', 'stdout: 终端内容', '[INFO] 日志内容', 'Traceback (most recent call last):',
    '数据 { "hidden": "demo" }', '    print("代码片段")', 'a'.repeat(512),
  ];
  assert.equal(cleanWorkText(['修复标签筛选。', ...unsafe, '已通过回归。'].join('\n'), 90), '修复标签筛选。 已通过回归。');
  assert.equal(cleanWorkText('隐私行很长，过了截断线才出现 credential', 5), '');
  assert.equal(cleanWorkText('口令：\n这行也不能保留\n保留这一行', 40), '保留这一行');
  assert.equal(cleanWorkText('凭据：ｔｏｋｅｎ', 40), '');
  assert.equal(cleanWorkText('a\u200bpiK\u200cey', 40), '');
  assert.equal(cleanWorkText('一次修复导出问题。', 4), '一次修复');
  assert.equal(cleanWorkText({ content: '字段' }, 50), '');
  for (const ordinary of ['Git 工具支持增量同步', 'At last the tests pass.', 'Set up archive filters', 'Keyboard settings', 'Update diagrams']) {
    assert.equal(cleanWorkText(ordinary, 120), ordinary);
  }
});

test('仅保留可见正文和明确回答，排除附件、工具、隐藏推理、脚本与提示注入', () => {
  const query = '# Files mentioned by the user:\n## private.png: C:/demo/private.png\nImage attachment: true\n## My request:\n帮我调整主题\n<image name="demo">图片</image>';
  assert.equal(cleanWorkText(query, 100), '帮我调整主题');
  const reply = '<think>内部\n思考</think>已处理[导出问题](https://example.invalid)\n~~~ts\n函数内部\n~~~\n完成。\n<oai-mem-citation>私密引用</oai-mem-citation>';
  assert.equal(cleanWorkText(reply, 100), '已处理导出问题 完成。');
  for (const msg of ['# AGENTS.md instructions for /demo\n错误的用户请求', '<environment_context>隐藏字段</environment_context>',
    '<tool_result>\n工具消息\n</tool_result>', '~~~\n未闭合代码', '<analysis>思考', '{"user": "私密字段"}']) {
    assert.equal(cleanWorkText(msg, 300), '');
  }
  const choices = [
    { questionItemId: 'opaque', question: '偏好颜色', answer: '使用淡绿色', internal: '隐藏域' },
    { question: '请输入密码', answer: '不能进入记录' },
    { question: '服务器地址', answer: 'https://example.invalid/private' },
  ];
  const raw = JSON.stringify(choices);
  assert.equal(cleanWorkText('<send_user_message_question_reply>\n' + raw + '\n</send_user_message_question_reply>', 100), '使用淡绿色');
  assert.equal(cleanWorkText(raw, 100), '使用淡绿色');
});

test('项目名去掉父目录和账号，隐藏目录、网址及不安全的名称留空', () => {
  assert.equal(cleanProject('F:\\demo\\work\\AI-Journal-Diary-DouBear'), 'AI-Journal-Diary-DouBear');
  assert.equal(cleanProject('/home/demo/project/手账 2/'), '手账 2');
  assert.equal(cleanProject('F:/archive/Git 工作台'), 'Git 工作台');
  for (const input of ['C:/Users/someone', '/home/owner', '/tmp/.hidden', 'https://example.invalid/demo',
    'C:/work/token-sample', 'C:/work/a@b', 'C:/work/..']) assert.equal(cleanProject(input), '');
});

test('回顾按句舍弃斜杠和文件名，保留普通中英文标点，原始对话仍按整行过滤', () => {
  for (const [raw, expected] of [
    ['初稿完成。检查 UI/UX。确认还要调整！', '初稿完成。确认还要调整！'],
    ['已确认：绘本《夜色》。“新版”通过；保留？（待试印）；', '已确认：绘本《夜色》。“新版”通过；保留？（待试印）。'],
    ['"Draft" passed. Tested Node.js v24. Ready for review!', '“Draft” passed. Ready for review!'],
    ['读取 C:\\private\\test.txt。只保留结论。', '只保留结论。'],
    ['已确认。总共 3／3 项。', '已确认。'],
    ['UI/UX 测试。', ''],
  ]) {
    assert.equal(cleanReportProse(raw, 300), expected);
    assert.equal(cleanWorkText(expected, 300), expected);
    assert.equal(cleanWorkText(raw, 300), '');
  }
  assert.equal(cleanReportProse('先试印。改用深蓝。', 4), '先试印。');
});

test('回顾先整行或整块拦截隐私和注入，不能通过拆句或截断留下片段', () => {
  for (const unsafe of [
    '不要留下。API_KEY=demo。修改了 UI/UX。', '前半句。ＡＰＩ＿ＫＥＹ：示例。',
    '前半句。联系 test@example.invalid。后半句。', '前半句。电话 139 0000 0000。',
    '前半句。路由 192.168.100.9。', '前半句。pass**word 是示例。检查 Node.js。',
    '口令：\n前半句。检查 Node.js。', 'stdout: 读取 Node.js。后半句。',
    'git push origin main。查看 /tmp/result。', 'AGENTS.md instructions for /demo\n其他内容',
    '<think>内部</think>后半句。', '~~~js\n代码片段。读取 /tmp/demo。\n~~~',
    '"git push origin main"', '"stdout: 隐藏日志"', '    内部代码。后半句。',
    '{"story":"不能从嵌套对象提取。"}', '"field": "内部数据"',
  ]) {
    assert.equal(cleanReportProse(unsafe, 300), '');
    assert.equal(cleanReportProse(unsafe, 3), '');
  }
  assert.equal(cleanReportProse('已完稿。\n前半句。密码：示例。\n准备试印。', 300), '已完稿。 准备试印。');
});
