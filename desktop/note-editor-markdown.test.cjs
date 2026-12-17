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

test('表格保留行列、空格、空单元格与转义符，前后可混排正文', async () => {
  const { pasteLines } = await load();
  const { readBlock, blockText } = await import('./note-editor/blocks.js');
  const rows = [['层', '管什么', '来源'], ['①', '部位|类型', 'I04'], ['②', '', '换行\n和反斜线\\']];
  const out = pasteLines('开头\n| 层 | 管什么 | 来源 |\n|:---|:---:|---:|\n| ① | 部位\\|类型 | I04 |\n| ② | | 换行<br>和反斜线\\\\ |\n结尾');
  assert.equal(out.length, 3);
  assert.deepEqual(out[1].block.rows, rows);
  rows.push(['   边界  ', '\t', '<br> &lt; &#32;']);
  const body = blockText({ kind: 'table', rows });
  assert.deepEqual(readBlock(body.split('\n'), 0).block.rows, rows);
  assert.equal(pasteLines('甲|乙\n---|---\n1|2')[0].block.rows[1][1], '2');
  assert.equal(pasteLines('```txt\n|a|b|\n|---|---|\n```').some(x => x.block), false);
});

test('宽表按补齐后的格数限制大小，超出时不截断导入', async () => {
  const { readTable } = await import('./note-editor/blocks.js');
  const lines = ['标题|'.repeat(100), '---|'.repeat(100), ...Array(19).fill('|内容|')];
  assert.equal(readTable(lines).block.rows.at(-1).length, 100);
  assert.equal(readTable([...lines, '|末行|']), null);
});

test('表格软件复制的制表符与格内换行可以直接粘贴', async () => {
  const { pasteLines } = await load();
  const [item] = pasteLines('时间\t内容\r\n周四\t"上午\n下午"\r\n');
  assert.deepEqual(item.block.rows, [['时间', '内容'], ['周四', '上午\n下午']]);
  assert.equal(pasteLines('\t- 要点')[0].block, undefined);
});

test('起点条件终点识别分支，普通表格保持表格，循环布局可收敛', async () => {
  const { pasteLines } = await load();
  const { readBlock, flowLevels, blockText } = await import('./note-editor/blocks.js');
  const input = '|起点|条件|终点|\n|--|--|--|\n|审核|是|通过|\n|审核|否|修改|\n|修改||审核|';
  const [item] = pasteLines(input);
  assert.deepEqual(item.block.nodes, ['审核', '通过', '修改']);
  assert.equal(item.block.edges[1].label, '否');
  assert.deepEqual(flowLevels(item.block), [0, 1, 1]);
  item.block.nodes.push('中文";<img>\n[]&|');
  item.block.edges[0].label = '是|否';
  assert.deepEqual(readBlock(blockText(item.block).split('\n'), 0).block, item.block);
  assert.equal(pasteLines(input.replace('条件', '时间'))[0].block.kind, 'table');
});

test('流程从节点四边延伸，右下左保存为两行，重开仍有箭头和条件', async () => {
  const { pasteLines } = await load();
  const { addFlowNode, blockText, readBlock } = await import('./note-editor/blocks.js');
  const block = pasteLines('```mermaid\nflowchart TD\nA[准备]\n```')[0].block;
  assert.equal(block.cells, undefined);
  assert.equal(addFlowNode(block, 0, 'right'), 1);
  assert.equal(addFlowNode(block, 1, 'down'), 2);
  assert.equal(addFlowNode(block, 2, 'left'), 3);
  block.nodes.splice(1, 3, '验收', '调整', '复验');
  block.edges[2].label = '改完';
  assert.deepEqual(block.cells, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.deepEqual(block.edges.map(e => [e.from, e.to]), [[0, 1], [1, 2], [2, 3]]);
  const saved = blockText(block);
  assert.deepEqual(readBlock(saved.split('\n'), 0).block, block);
  assert.deepEqual(pasteLines(saved)[0].block, block);
  assert.equal(addFlowNode(block, 0, 'up'), 4);
  assert.deepEqual(block.cells, [[0, 1], [1, 1], [1, 2], [0, 2], [0, 0]]);
  assert.equal(addFlowNode(block, 0, 'right'), 5);
  assert.deepEqual(block.cells, [[0, 1], [2, 1], [2, 2], [0, 2], [0, 0], [1, 1]]);
});

test('流程节点按文字估宽，窄贴让长节点让宽，短节点不拉宽', async () => {
  const { flowWidthPlan } = await import('./note-editor/blocks.js');
  const nodes = ['短', '这句话正好要写十个字', '这句话很长需要自然换行', '重试'];
  const edges = [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 3 }];
  const block = { nodes, edges, direction: 'TD', cells: [[0, 0], [1, 0], [1, 1], [0, 1]] };
  const wide = flowWidthPlan(block, 16, 420, 38);
  assert.deepEqual(wide.widths, [84, 180, 180, 84]);
  const narrow = flowWidthPlan(block, 16, 265, 38);
  assert.deepEqual(narrow.widths, [84, 101, 101, 84]);
  assert.equal(narrow.span, 265);
  for (const direction of ['TD', 'LR']) {
    const auto = flowWidthPlan({ nodes, edges, direction }, 16, 400, 38);
    assert.ok(auto.widths[0] <= 84);
    assert.ok(auto.widths.slice(1, 3).every(w => w <= 180));
  }
});

test('未指定方向的自动流程仍只保存 TD/LR，不写坐标', async () => {
  const { pasteLines } = await load();
  const { addFlowNode, blockText } = await import('./note-editor/blocks.js');
  const block = pasteLines('```mermaid\nflowchart LR\nA[准备] --> B[试用]\n```')[0].block;
  addFlowNode(block, 1);
  assert.equal(block.cells, undefined);
  assert.doesNotMatch(blockText(block), /doubear-grid/);
});

test('Mermaid 常用箭头、方向、串联与条件可导入，未支持的指令保留为文字', async () => {
  const { pasteLines } = await load();
  const text = '```mermaid\nflowchart LR\nA[准备] --> B{确认} -->|是| C(提交)\nB -- 否 --> D[修改]\n```';
  const flow = pasteLines(text)[0].block;
  assert.equal(flow.direction, 'LR');
  assert.deepEqual(flow.nodes, ['准备', '确认', '提交', '修改']);
  assert.deepEqual(flow.edges.map(e => e.label), ['', '是', '否']);
  assert.equal(pasteLines(text.replace('A[准备]', 'click A "url"'))[0].block, undefined);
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
