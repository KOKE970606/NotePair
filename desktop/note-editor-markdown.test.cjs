// 粘贴时 Markdown 换成手账格式（用户 11-28）：note-editor/markdown.js 的纯计算。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, 'note-editor', 'markdown.js')).href);
const I = '　　';

test('AI 写的长文：标题、胶带、两层要点、加粗变画重点，分隔线和空行不要', async () => {
  const { pasteLines } = await load();
  const out = pasteLines([
    '# 总结',
    '',
    '## 1. 第一节',
    '',
    '- **快的矛盾**：思考的缓冲期没了。',
    '  - **【新增】刹车**：先写自己的一稿。',
    '- 普通一条',
    '',
    '---',
    '',
    '这件事是：**产出超出了我的认知**。',
  ].join('\n'));
  assert.deepEqual(out, [
    { line: '❖总结', hl: [] },
    { line: '〓1. 第一节', hl: [] },
    { line: '• 快的矛盾：思考的缓冲期没了。', hl: [[0, 4]] },
    { line: `${I}○ 【新增】刹车：先写自己的一稿。`, hl: [[0, 6]] },
    { line: '• 普通一条', hl: [] },
    { line: '这件事是：产出超出了我的认知。', hl: [[5, 14]] },
  ]);
});

test('序号底下缩进的接续行接在那一条后面；1) 也算序号；任务框、引用、三级标题', async () => {
  const { pasteLines } = await load();
  const out = pasteLines([
    '1. **第 1 节**：新增。',
    '   原因：新现象。',
    '1) 第二条',
    '- [ ] 待办',
    '- [x] 好了',
    '> 引用的话',
    '### 小标题',
  ].join('\n'));
  assert.deepEqual(out.map((o) => o.line), [
    '1. 第 1 节：新增。 原因：新现象。',
    '1. 第二条',
    '☐ 待办',
    '☑ 好了',
    '引用的话',
    '小标题',
  ]);
  assert.deepEqual(out[0].hl, [[0, 5]]);
  assert.deepEqual(out[6 - 1].hl, [[0, 3]], '三级及更深的标题整行画重点');
});

test('表格：每行一条要点，其余各格是子要点「表头：内容」', async () => {
  const { pasteLines } = await load();
  const out = pasteLines([
    '| 层 | 管什么 | 来自你的哪几条 |',
    '|---|---|---|',
    '| ① 大类模板 | 身体骨架：**部位类型** | I03、I04 |',
    '| ② 器官 |  | I06 |',
  ].join('\n'));
  assert.deepEqual(out, [
    { line: '• ① 大类模板', hl: [] },
    { line: `${I}○ 管什么：身体骨架：部位类型`, hl: [[9, 13]] },
    { line: `${I}○ 来自你的哪几条：I03、I04`, hl: [] },
    { line: '• ② 器官', hl: [] },
    { line: `${I}○ 来自你的哪几条：I06`, hl: [] },
  ]);
});

test('代码块里的原样放进来，块里的「- 」不换', async () => {
  const { pasteLines } = await load();
  const out = pasteLines(['## 例子', '```', '- 原样', '', '  缩进', '```'].join('\n'));
  assert.deepEqual(out.map((o) => o.line), ['〓例子', '- 原样', '', '  缩进']);
});

test('不像 Markdown 的纯文字：一行还是一行，空行留着；纸页自己的记号原样交给纸页认', async () => {
  const { pasteLines, looksLikeMarkdown } = await load();
  assert.equal(looksLikeMarkdown('今天天气不错\n\n-3度，#22 号，1.5 倍'), false);
  assert.deepEqual(pasteLines('第一行\n\n第三行').map((o) => o.line), ['第一行', '', '第三行']);
  assert.deepEqual(pasteLines('❖标题\n• 要点').map((o) => o.line), ['❖标题', '• 要点']);
});

test('字一个不动：去掉 Markdown 记号和纸页行首记号后，两边的字一样', async () => {
  const { pasteLines } = await load();
  const src = [
    'AI 阶段使用的总结（更新版）：执行快与真正高品质内容的对立统一',
    '',
    '## 4. AI 产出模式的区分（重写）',
    '',
    '**旧区分为什么失效**：旧版按输入的精细度来分。现在两头都变了：',
    '',
    '- **被驱动**',
    '  - 事前：什么都没有，AI 产出就是判断。',
    '- **复盘重心**：从“做成了什么”移到“哪里预测错了”。**奖励承认预测错误，而不只是容忍。**',
    '',
    '1. **全文**：删去“100% 取决于”。',
    '   原因：措辞收敛，判断本身不变。',
  ].join('\n');
  const strip = (s) => s.replace(/\*\*/g, '').replace(/^\s*(?:#+ |[-*+] |\d+\. |---$)/gm, '').replace(/\s+/g, '');
  const got = pasteLines(src).map((o) => o.line.replace(/^(?:　　)*(?:[❖〓]|[•○■] |\d+\. )/, '')).join('');
  assert.equal(got.replace(/\s+/g, ''), strip(src));
});

test('粘贴走这份规则，并且当场按纸页的行做出来（不等重开）', () => {
  const WRITE = fs.readFileSync(path.join(__dirname, 'note-editor', 'write.js'), 'utf8');
  assert.match(WRITE, /import \{ pasteLines \} from '\.\/markdown\.js'/);
  const paste = WRITE.slice(WRITE.indexOf("draft.addEventListener('paste'"), WRITE.indexOf('// 退格：光标在行首'));
  assert.match(paste, /pasteLines\(/);
  assert.match(paste, /buildLine\(/, '粘进来的行和打开时一样做成纸页的行');
  assert.match(paste, /renumber\(\)/);
});
