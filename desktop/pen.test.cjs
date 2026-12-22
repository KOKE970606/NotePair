const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { listen, send } = require('./cli/transport.cjs');
const { imageInfo } = require('./pen.cjs');
const { writePaper, setPaperStar, position, bounds, photoSize, paperSize, paperLocation } = require('./pen-paper.mjs');

test('沿用粘贴转换器，贴内表格和流程图后面的重点行号、追加的星都能保存', () => {
  const example = readFileSync(path.join(__dirname, 'cli', 'example.md'), 'utf8');
  const raw = JSON.parse(writePaper(example + '\n- [x] **收工**'));
  assert.match(raw.text, /^❖小熊的雨衣/);
  assert.match(raw.text, /〓这段先留着/);
  assert.ok(raw.text.includes('```table') && raw.text.includes('```mermaid'));
  const end = raw.text.split('\n').length - 1;
  assert.deepEqual(raw.marks.hl[end], [[0, 2]]);
  raw.marks.star = { [end]: 'abc123' };
  raw.marks.starNote = 'abc456';
  const prev = { body: JSON.stringify(raw), formatVersion: 2 };
  const after = JSON.parse(writePaper('再补**一点**', prev, 'append'));
  assert.deepEqual(after.marks.star, raw.marks.star);
  assert.deepEqual(after.marks.hl[end + 1], [[2, 4]]);
  assert.throws(() => writePaper('改掉星标行', prev), /星标/);
  assert.equal(JSON.parse(writePaper('新标题\n' + raw.text, prev)).marks.starNote, 'abc456');
  assert.throws(() => writePaper('哈'.repeat(100001)), /太多/);
  assert.throws(() => writePaper(' '));
});

test('整贴星不重排正文、不改行星、折叠、急急急、重点或图片，旧纯文本照原样保留', () => {
  const paper = { version: 2, text: '☐一行\n•另一行', marks: {
    v: 1, hl: { 0: [[0, 1]] }, star: { 1: 'old123' }, fold: [1], pri: [0],
  }, images: [{ assetId: 'sample' }] };
  const note = { formatVersion: 2, body: JSON.stringify(paper) };
  const body = setPaperStar(note, true);
  assert.equal(setPaperStar({ ...note, body }, true), body);
  assert.deepEqual(JSON.parse(setPaperStar({ ...note, body }, false)), paper);
  const old = { formatVersion: 1, body: '# 字面量 **不转格式**' };
  assert.equal(setPaperStar(old, false), old.body);
  assert.equal(JSON.parse(setPaperStar(old, true)).text, old.body);
});

test('短句、宽表、超长文、窄窗口和横竖相纸各按各的比例摆放', () => {
  const example = JSON.parse(writePaper(readFileSync(path.join(__dirname, 'cli', 'example.md'), 'utf8')));
  const small = paperSize('只有一句话', 1040);
  const big = paperSize(example.text, 1040);
  assert.ok(big.width > small.width && big.height > small.height && big.height <= 940);
  assert.ok(paperSize(example.text, 420).width <= 420);
  assert.equal(paperSize('长文'.repeat(5000), 1020).height, 940);
  assert.deepEqual(paperSize('短句', 800, 380, 300), { width: 380, height: 300 });
  const photo = photoSize({ width: 1600, height: 900 }, 1000);
  assert.ok(photo.width > photo.height);
  assert.ok(bounds({ ...photo, x: 0, y: 0, labelText: '第一行\n第二行' }, 900).height > photo.height);
  const near = { ...small, x: 16, y: 24 };
  const p = position(photo, [near], 1040, {}, near);
  assert.ok(p.x > near.x + near.width && p.y === near.y);
  const narrow = position(small, [near], 480, {}, near);
  assert.ok(narrow.y > near.y + near.height);
  assert.throws(() => position(small, [], 480, { x: 999, y: 0 }));
  assert.deepEqual(position(small, [near], 480, { x: 5, y: 12 }), { x: 5, y: 12 });
  const pile = [];
  for (let i = 0; i < 60; i++) {
    const size = { width: 220 + i * 13 % 500, height: 180 + i * 19 % 400 };
    const r = { ...size, ...position(size, pile, 1040) };
    assert.ok(pile.every(q => q.x + q.width <= r.x || r.x + r.width <= q.x || q.y + q.height <= r.y || r.y + r.height <= q.y));
    pile.push(r);
  }
});

test('随手记按表格内容选宽度，优先眼前空位，宽贴居中，回执指路', () => {
  const table = cell => paperSize(JSON.parse(writePaper('|起因|决定|\n|---|---|\n|不想复制|' + cell + '|')).text, 1072);
  assert.ok(table('直接把刚才聊出来的想法写成一张贴').width > table('直接写').width);
  assert.ok(table('长'.repeat(200)).width <= 760);
  const view = { top: 550, height: 640 };
  const big = { width: 736, height: 572 };
  const p = position(big, [], 1072, {}, null, view);
  assert.deepEqual(p, { x: 168, y: 574 });
  assert.equal(paperLocation({ ...big, ...p }, 1072, view), '当前画面中间');
  const small = { width: 298, height: 180 };
  const left = { ...small, x: 16, y: 570 };
  assert.deepEqual(position(small, [left], 1072, {}, null, view), { x: 336, y: 574 });
  const below = position(big, [{ ...big, ...p }], 1072, {}, null, view);
  assert.equal(paperLocation({ ...big, ...below }, 1072, view), '向下翻，中间');
  assert.equal(paperLocation({ ...big, ...below }, 1072, null), '今天画板中间');
  const above = { ...small, x: 16, y: 24 };
  const near = position(small, [above], 1072, {}, above, view);
  assert.equal(near.y, 24);
  assert.equal(paperLocation({ ...small, ...near }, 1072, view), '向上翻，中间');
});

test('GIF 和 WebP 按原画布尺寸摆放，三种 WebP 帧头都能读', () => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  assert.deepEqual(imageInfo(gif), { mime: 'image/gif', width: 1, height: 1 });
  for (const [type, head] of [['VP8 ', '7004009d012a78003c00'], ['VP8X', '000000007700003b0000'],
    ['VP8L', '2f77c00e000000000000']]) {
    const frame = Buffer.concat([Buffer.from('RIFF'), Buffer.from('16000000', 'hex'), Buffer.from('WEBP' + type),
      Buffer.from('0a000000' + head, 'hex')]);
    assert.deepEqual(imageInfo(frame), { mime: 'image/webp', width: 120, height: 60 });
  }
  assert.throws(() => imageInfo(Buffer.from('GIF89a')));
});

test('熊 CLI 默认只找唯一在运行的版本，忽略失效管道，多开或指定版本不在时不试写', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'doubear-running-'));
  const env = { ...process.env, APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: path.join(root, 'check') };
  const run = promisify(execFile);
  const cli = (...args) => run(process.execPath, [path.join(__dirname, 'cli', 'doubear.cjs'), ...args], { env, windowsHide: true });
  const calls = [];
  const servers = [];
  const open = async folder => {
    const dir = path.join(root, folder);
    mkdirSync(dir, { recursive: true });
    const server = await listen(dir, async input => {
      calls.push([folder, input]);
      return { id: folder, status: 'local' };
    });
    servers.push(server);
    return server;
  };
  t.after(() => { for (const s of servers) s.close(); rmSync(root, { recursive: true, force: true }); });
  await assert.rejects(cli('drink', 'water'), /没有找到正在运行/);
  const personal = await open('doubear-desktop');
  await cli('drink', 'water', 'milk');
  assert.deepEqual(calls, [['doubear-desktop', { command: 'drink', items: ['water', 'milk'] }]]);
  await assert.rejects(cli('--check', 'jot', '只给检核'), /没有找到指定版本/);
  await assert.rejects(cli('--profile=', 'jot', '不能改连'), /资料目录/);
  const check = await open('check/profile');
  await assert.rejects(cli('jot', '不应该写入'), /多个版本.*personal.*--check/);
  assert.equal(calls.length, 1);
  await cli('--check', 'jot', '只给检核');
  assert.equal(calls[1][0], 'check/profile');
  const file = path.join(root, 'check/profile/pen-session.json');
  const stale = readFileSync(file);
  check.close();
  writeFileSync(file, stale);
  await cli('jot', '只给运行的版本');
  assert.equal(calls[2][0], 'doubear-desktop');
  personal.close();
  for (const folder of ['DouBearSolo/desktop', 'DouBearClient/desktop']) {
    const app = await open(folder);
    assert.equal(JSON.parse((await cli('jot', '一张贴')).stdout).id, folder);
    app.close();
  }
  assert.equal(calls.length, 5);
});

test('两个命令共用同一脚本，旧版合并报错时只提示核对，不重发或假定登录失效', async t => {
  const { bin } = require('./cli/package.json');
  assert.deepEqual(bin, { doubear: 'doubear.cjs', notepair: 'doubear.cjs' });
  const root = mkdtempSync(path.join(tmpdir(), 'doubear-connect-'));
  const calls = [];
  const server = await listen(root, async input => {
    calls.push(input);
    throw Error('请确认桌面端已登录且能连接主机');
  });
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  await assert.rejects(promisify(execFile)(process.execPath,
    [path.join(__dirname, 'cli', bin.notepair), '--profile', root, 'status'], { cwd: root, windowsHide: true }), e => {
    assert.equal(e.code, 1);
    const result = JSON.parse(e.stderr);
    assert.equal(result.ok, false);
    assert.match(result.error, /旧版.*先检查主机.*status/);
    return true;
  });
  assert.deepEqual(calls, [{ command: 'status' }]);
});

test('命令行只开检核版时自动选择，显式目标和口令仍校验', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'doubear-pen-'));
  const home = path.join(root, 'profile');
  require('node:fs').mkdirSync(home);
  const run = promisify(execFile);
  const cli = (...args) => run(process.execPath, [path.join(__dirname, 'cli', 'doubear.cjs'), ...args],
    { env: { ...process.env, APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: root }, windowsHide: true });
  let active = 0;
  const calls = [];
  const server = await listen(home, async input => {
    calls.push(input);
    active++;
    await new Promise(done => setTimeout(done, 10));
    const parallel = active;
    active--;
    return { input, parallel, id: 'abc12345', status: 'local', location: '当前画面右侧', preview: input.text };
  });
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  await assert.rejects(cli('--check', '--target', 'solo', 'status'), /选一个目标/);
  const jot = await cli('jot', '# 灵感', '**对话本身**就是记录。', '- [ ] 试一次');
  assert.deepEqual(calls, [{ command: 'note create', text: '# 灵感\n**对话本身**就是记录。\n- [ ] 试一次' }]);
  assert.deepEqual(JSON.parse(jot.stdout), { ok: true, id: 'abc12345', status: 'local', location: '当前画面右侧' });
  await assert.rejects(cli('--target', 'personal', '--target', 'check', 'jot', '指定两次'), /选一个目标/);
  await assert.rejects(cli('--check', 'jot', '一句话', '--text', '多写了一次'), /只能选一种/);
  await assert.rejects(cli('--check', 'jot', '一句话', '--file', 'file.md'), /只能选一种/);
  assert.equal(calls.length, 1);
  await assert.rejects(cli('--check', 'drink', 'water', '--date', '2026-11-08'), /只接受饮品名/);
  const drinks = await cli('--check', 'drink', 'water', 'coffee', 'plaintea', 'tea');
  assert.deepEqual(JSON.parse(drinks.stdout).input, { command: 'drink', items: ['water', 'coffee', 'plaintea', 'tea'] });
  assert.equal(calls.length, 2, '水、咖啡、普通茶和奶茶只发一次');
  const result = await cli('--check', 'note', 'create', '--text', '测试中文', '--width', '340');
  assert.deepEqual(JSON.parse(result.stdout).input, { command: 'note create', text: '测试中文', width: 340 });
  assert.equal(JSON.parse((await cli('--check', 'note', 'create', '--text', '- [x] 测试')).stdout).input.text, '- [x] 测试');
  const copies = await Promise.all(Array.from({ length: 4 }, () => send(home, { command: 'status' })));
  assert.ok(copies.every(r => r.parallel === 1));
  const wrong = path.join(home, 'pen-session.json');
  const descriptor = JSON.parse(readFileSync(wrong));
  require('node:fs').writeFileSync(wrong, JSON.stringify({ ...descriptor, key: '0'.repeat(64) }));
  await assert.rejects(send(home, { command: 'status' }), /重新连接/);
  assert.ok(existsSync(wrong));
});

test('pen-sketch：官方色板自动纠偏禁粉、LR/TD/radial 自动排版与笔迹稀疏化', () => {
  const {
    SKETCH_FILLS, SKETCH_INKS, SAFE, nearestColor, compactPoints, buildSketch, applySketchPatch,
  } = require('./pen-sketch.cjs');

  // 1. nearestColor：含 #f2a7b5 熊口袋粉与常见别名映射
  const w1 = [];
  const mappedPink = nearestColor('#f2a7b5', SKETCH_FILLS, '#fff0ad', {}, w1, '填充色');
  assert.ok(SKETCH_FILLS.includes(mappedPink) && mappedPink !== '');
  assert.notEqual(mappedPink.toLowerCase(), '#f2a7b5');
  assert.equal(w1.length, 1);

  const w2 = [];
  const mappedInk = nearestColor('#f2a7b5', SKETCH_INKS, '#3d3228', {}, w2, '画笔色');
  assert.ok(SKETCH_INKS.includes(mappedInk));
  assert.equal(w2.length, 1);

  // 2. compactPoints：按 2.5px 稀疏化并保留 1 位小数
  const sparse = compactPoints([[10.12, 20.34, 0.555], [11.0, 20.8, 0.6], [18.49, 25.14, 0.7]]);
  assert.equal(sparse.length, 2);
  assert.deepEqual(sparse[0], [10.1, 20.3, 0.56]);
  assert.deepEqual(sparse[1], [18.5, 25.1, 0.7]);

  // 3. LR + 虚线分组 + 自由文字无填充 + 自然微弯箭头
  const builtLR = buildSketch({
    title: '视频构思',
    direction: 'LR',
    shapes: [
      { id: 'g1', kind: 'dashed', text: '准备区' },
      { id: 'a', kind: 'rect', group: 'g1', fill: '#f2a7b5', text: '痛点开场' },
      { id: 'b', kind: 'rect', group: 'g1', fill: '晴蓝', text: '实拍对比' },
      { id: 'c', kind: 'ellipse', fill: '嫩绿', size: 'lg', text: '剪成60秒' },
      { id: 'n', kind: 'text', fill: '#fff0ad', text: '旁注重点' },
    ],
    edges: [
      { fromId: 'a', toId: 'b', label: '切入' },
      { fromId: 'b', toId: 'c' },
    ],
    strokes: [
      { preset: 'pen-crayon', color: '#f2a7b5', points: [[20, 10], [80, 15]] },
    ],
  }, { room: 1080 });
  assert.ok(builtLR.warnings.some(m => m.includes('#f2a7b5')));
  assert.ok(builtLR.warnings.some(m => m.includes('自由文字')));
  const { sheet } = builtLR;
  const sa = sheet.shapes.find(s => s.id === 'a');
  const sb = sheet.shapes.find(s => s.id === 'b');
  const sg = sheet.shapes.find(s => s.id === 'g1');
  const sn = sheet.shapes.find(s => s.id === 'n');
  assert.equal(sn.fill, '');
  assert.ok(sa.x >= SAFE.left && sa.y >= SAFE.top);
  assert.ok(sb.x >= sa.x + sa.w, 'LR 同流向下游节点应排在右侧不重叠');
  assert.ok(sg.x <= sa.x && sg.y <= sa.y && sg.x + sg.w >= sb.x + sb.w && sg.y + sg.h >= sb.y + sb.h, '虚线分组框包住成员');
  assert.equal(sheet.edges.length, 2);
  assert.ok(sheet.edges[0].bendX !== 0 || sheet.edges[0].bendY !== 0, '箭头自动配微弯弧度');
  assert.notEqual(sheet.strokes[0].color.toLowerCase(), '#f2a7b5');

  // 4. TD 与 radial 排版各节点互不重叠
  for (const dir of ['TD', 'radial']) {
    const out = buildSketch({
      direction: dir,
      shapes: [
        { id: 'c', kind: 'ellipse', text: '核心主题' },
        { id: 'n1', kind: 'rect', text: '分支一' },
        { id: 'n2', kind: 'rect', text: '分支二' },
        { id: 'n3', kind: 'rect', text: '分支三' },
      ],
      edges: [{ fromId: 'c', toId: 'n1' }, { fromId: 'c', toId: 'n2' }, { fromId: 'n2', toId: 'n3' }],
    }, { room: 1080 });
    const shapes = out.sheet.shapes;
    for (let i = 0; i < shapes.length; i++) {
      assert.ok(shapes[i].x >= SAFE.left && shapes[i].y >= SAFE.top);
      for (let j = i + 1; j < shapes.length; j++) {
        const a = shapes[i], b = shapes[j];
        const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        assert.equal(overlap, false, `${dir} 布局下节点不能重叠`);
      }
    }
  }

  // 5. 超长拒收
  assert.throws(() => buildSketch({
    strokes: [{ preset: 'pen-fine', points: Array.from({ length: 16000 }, (_, i) => [i * 3, 100]) }],
  }), /太多/);

  // 6. applySketchPatch 增量修改保留已有笔迹，删框同时删关联边
  const patched = applySketchPatch(builtLR.body, {
    title: '修改后标题',
    addShapes: [{ id: 'd', kind: 'rect', fill: '丁香', text: '补充步骤' }],
    removeShapes: ['a'],
  });
  assert.equal(patched.sheet.title, '修改后标题');
  assert.equal(patched.sheet.strokes.length, 1, '保留原有手画笔迹');
  assert.ok(!patched.sheet.shapes.some(s => s.id === 'a'));
  assert.ok(!patched.sheet.edges.some(e => e.fromId === 'a' || e.toId === 'a'), '删框连带删关联箭头');
  assert.ok(patched.sheet.shapes.some(s => s.id === 'd'));
});

test('熊 CLI 画分支、长链和独立框，三种纸宽都保留原文、连线和工具栏空间', () => {
  const { buildSketch, SAFE } = require('./pen-sketch.cjs');
  for (const room of [460, 620, 1072]) {
    for (const graph of ['分支', '长链', '独立']) {
      const shapes = Array.from({ length: 6 }, (_, i) => ({ id: 'node' + i,
        text: graph === '分支' ? '去花市' : '坐在左边沿着海岸看灯塔和老码头的橘猫' }));
      const edges = graph === '独立' ? [] : shapes.slice(1).map((shape, i) => ({
        fromId: shapes[graph === '分支' ? 0 : i].id, toId: shape.id, label: '下一站',
      }));
      const out = buildSketch({ shapes, edges, direction: graph === '长链' ? 'TD' : 'LR' }, { room });
      const sheet = JSON.parse(out.body);
      assert.ok(out.width <= room && out.height <= 940);
      assert.deepEqual(sheet.edges.map(({ fromId, toId, label }) => ({ fromId, toId, label })), edges);
      assert.deepEqual(sheet.shapes.map(s => s.text), shapes.map(s => s.text));
      for (const s of sheet.shapes) {
        assert.ok(s.x >= SAFE.left && s.x + s.w <= out.width - SAFE.right);
        assert.ok(s.y >= SAFE.top && s.y + s.h <= out.height - SAFE.bottom);
        assert.ok(!sheet.shapes.some(t => t !== s && t.x < s.x + s.w && t.x + t.w > s.x &&
          t.y < s.y + s.h && t.y + t.h > s.y));
      }
    }
  }
});

test('熊 CLI 创建六步流程，默认方向按纸宽选择，重读时框、文字和连线都留在纸内', async () => {
  const { SAFE } = require('./pen-sketch.cjs');
  const shapes = ['挑选花材', '准备包装纸', '布置摊位', '接待第一位客人', '收款并记账', '收摊前清点库存']
    .map((text, i) => ({ id: 'n' + i, text }));
  const edges = shapes.slice(1).map((s, i) => ({ fromId: shapes[i].id, toId: s.id, label: '下一站' }));
  for (const room of [460, 620, 1072]) {
    const { pen } = memoryPen(room);
    const result = await pen({ command: 'sketch create', data: JSON.stringify({ shapes, edges }) });
    const { sketch } = await pen({ command: 'sketch read', id: result.id });
    assert.ok(result.width <= room && result.height <= 940);
    assert.deepEqual(sketch.shapes.map(s => s.text), shapes.map(s => s.text));
    assert.deepEqual(sketch.edges.map(({ fromId, toId, label }) => ({ fromId, toId, label })), edges);
    for (const [i, s] of sketch.shapes.entries()) {
      assert.ok(s.x >= SAFE.left && s.x + s.w <= result.width - SAFE.right);
      assert.ok(s.y >= SAFE.top && s.y + s.h <= result.height - SAFE.bottom);
      if (i) assert.ok(s.y > sketch.shapes[i - 1].y + sketch.shapes[i - 1].h);
    }
    assert.equal(result.warnings, undefined);
  }
});

test('流程只在默认横排放不下时换向，尊重指定方向、纸张尺寸、网格和手工坐标', () => {
  const { buildSketch, SAFE } = require('./pen-sketch.cjs');
  const shapes = ['挑花', '包装', '收款'].map((text, i) => ({ id: 'n' + i, text }));
  const edges = [{ fromId: 'n0', toId: 'n1' }, { fromId: 'n1', toId: 'n2' }];
  const make = (spec, opts) => buildSketch({ shapes, edges, ...spec }, { room: 1072, ...opts });
  const horizontal = out => out.sheet.shapes[0].x < out.sheet.shapes[1].x;
  assert.ok(horizontal(make()));
  assert.ok(!horizontal(make({}, { width: 460 })));
  const forced = make({ direction: 'LR' }, { width: 460 });
  assert.ok(horizontal(forced));
  assert.match(forced.warnings.join(''), /安全区/);
  assert.ok(!horizontal(make({ direction: 'TD' })));
  assert.ok(horizontal(make({ shapes: shapes.map((s, col) => ({ ...s, col, row: 0 })) }, { width: 460 })));
  const fixed = shapes.map((s, i) => ({ ...s, x: 40 + 130 * i, y: 80 + 42 * i }));
  const manual = make({ shapes: fixed }, { width: 460 });
  assert.deepEqual(manual.sheet.shapes.map(s => [s.x, s.y]), fixed.map(s => [s.x, s.y]));
  const small = make({}, { width: 460, height: 280 });
  assert.ok(horizontal(small));
  assert.match(small.warnings.join(''), /安全区/);
  const compact = make({}, { width: 460, height: 350 });
  assert.ok(!horizontal(compact));
  assert.equal(compact.height, 350);
  const last = compact.sheet.shapes.at(-1);
  assert.ok(last.y + last.h <= compact.height - SAFE.bottom);
  assert.deepEqual(compact.warnings, []);
  const grouped = make({ shapes: [{ id: 'g', kind: 'dashed', text: '出摊' },
    ...shapes.map(s => ({ ...s, group: 'g' }))] }, { width: 460 });
  const [frame, ...nodes] = grouped.sheet.shapes;
  assert.ok(frame.x + frame.w <= grouped.width - SAFE.right);
  assert.ok(nodes.every(s => s.x > frame.x && s.x + s.w < frame.x + frame.w &&
    s.y > frame.y && s.y + s.h < frame.y + frame.h));
  assert.deepEqual(grouped.warnings, []);
});

test('草图纸 JSON 更新未指定的手绘不抽点、不改压力、不平移', () => {
  const { buildSketch } = require('./pen-sketch.cjs');
  const original = buildSketch({
    shapes: [{ id: 'a', text: '原图' }],
    edges: [{ fromId: 'a', toPos: { x: 99, y: 183 } }],
  }).sheet;
  Object.assign(original.shapes[0], { x: 4.5, y: 20.5 });
  original.strokes.push({
    id: '手绘', preset: 'pen-fine', color: '#3d3228',
    points: [[10, 10, 0.01], [12.4, 10.6, 0.1], [15, 10, 0.35]],
  });
  const options = { previous: JSON.stringify(original), width: 640, height: 420 };
  const renamed = buildSketch({ title: '改名' }, options);
  assert.deepEqual(renamed.sheet, { ...original, title: '改名' });
  const replaced = buildSketch({ shapes: [{ id: 'a', text: '新图' }] }, options);
  assert.deepEqual(replaced.sheet.strokes, original.strokes);
  assert.equal(replaced.sheet.shapes[0].text, '新图');
  assert.deepEqual(buildSketch({ strokes: [] }, options).sheet.strokes, []);
});

test('草图里的图片可重排和调整尺寸，保留原编号、附件和连线，只有明确移除才解除引用', () => {
  const { buildSketch, applySketchPatch } = require('./pen-sketch.cjs');
  const image = { kind: 'image', id: 'p'.repeat(80), assetId: 'photo_001', x: 64, y: 75, w: 130.5, h: 96, seed: 51 };
  const box = { kind: 'rect', id: 'a', text: '海风', x: 280, y: 90 };
  const original = { title: '海边', shapes: [image, box], edges: [{ fromId: image.id, toId: box.id }] };
  const previous = JSON.stringify(original);
  const auto = buildSketch({}, { layout: 'auto', previous });
  const moved = auto.sheet.shapes[0];
  assert.deepEqual(moved, { ...image, x: moved.x, y: moved.y });
  assert.equal(auto.sheet.edges[0].fromId, image.id);
  assert.deepEqual(buildSketch({ shapes: [box] }, { previous }).sheet.shapes[0], image);
  assert.deepEqual(buildSketch({ shapes: [box, image] }, { previous }).sheet.shapes[1], image);
  const changed = applySketchPatch(previous, { updateShapes: [{ id: image.id, x: 80.5, w: 160, h: 115 }] });
  assert.deepEqual(changed.sheet.shapes[0], { ...image, x: 80.5, w: 160, h: 115 });
  const removed = applySketchPatch(changed.body, { removeShapes: [image.id] });
  assert.deepEqual(removed.sheet.shapes, [box]);
  assert.deepEqual(removed.sheet.edges, []);
});

test('草图命令不能伪造、复制或换绑原图片，不能写入路径、额外字段或无效尺寸', () => {
  const { buildSketch, applySketchPatch } = require('./pen-sketch.cjs');
  const image = { kind: 'image', id: 'p', assetId: 'photo_001', x: 40, y: 50, w: 100, h: 80, seed: 1 };
  const previous = JSON.stringify({ shapes: [image, { id: 'a', kind: 'rect' }] });
  assert.throws(() => buildSketch({ shapes: [image] }), /图片/);
  assert.throws(() => buildSketch({ shapes: [image, image] }, { previous }), /图片/);
  assert.throws(() => applySketchPatch(previous, { addShapes: [{ ...image, id: 'b' }] }), /图片/);
  assert.throws(() => applySketchPatch(previous, { updateShapes: [{ ...image, id: 'a' }] }), /图片/);
  for (const patch of [{ kind: 'rect' }, { assetId: 'photo_002' }, { seed: 9 }, { url: 'file:///example' },
    { text: '附加文字' }, { highlight: true }, { w: 0 }, { h: -1 }, { x: null }]) {
    assert.throws(() => buildSketch({ shapes: [{ ...image, ...patch }] }, { previous }), /图片/);
    assert.throws(() => applySketchPatch(previous, { updateShapes: [{ id: image.id, ...patch }] }), /图片/);
  }
  for (const bad of [{ ...image, id: 'p'.repeat(81) }, { ...image, assetId: '不合法' }]) {
    assert.throws(() => buildSketch({}, { layout: 'auto', previous: JSON.stringify({ shapes: [bad] }) }), /图片/);
  }
});

test('内置或自有贴纸可重排、移动、缩放和明确移除，漏传不丢贴纸或素材', () => {
  const { buildSketch, applySketchPatch, validSticker } = require('./pen-sketch.cjs');
  const bear = { kind: 'sticker', id: 's1', art: 'bear-pencil', x: 46, y: 64, w: 70, h: 70, weight: 6, rim: '#ffffff', seed: 0 };
  const custom = { ...bear, id: 'a_2', art: 'u-489133a9-3cd3-4f08-8668-e4ab4a1a5c51', x: 144.5, weight: 3, rim: '#74B29F' };
  const box = { id: 'f', kind: 'rect', text: '灯塔', x: 316, y: 136 };
  const previous = JSON.stringify({ shapes: [bear, custom, box], edges: [{ fromId: 'a_2', toId: 'f' }] });
  for (const dir of ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right']) {
    assert.ok(validSticker({ ...bear, art: 'arrow-' + dir }, []));
  }
  assert.equal(validSticker({ ...bear, art: 'arrow-unknown' }, []), false);
  assert.equal(validSticker(custom, []), false);
  assert.equal(validSticker(custom, [{ art: custom.art }]), true);
  assert.equal(validSticker({ ...custom, version: 1 }), false);
  assert.equal(validSticker({ ...custom, version: 1 }, [{ art: custom.art }], true), true);
  const auto = buildSketch({}, { layout: 'auto', previous });
  for (const [i, s] of [bear, custom].entries()) {
    const moved = auto.sheet.shapes[i];
    assert.deepEqual(moved, { ...s, x: moved.x, y: moved.y });
  }
  assert.deepEqual(buildSketch({ shapes: [box] }, { previous }).sheet.shapes.slice(0, 2), [bear, custom]);
  const changed = applySketchPatch(previous, { updateShapes: [{ id: custom.id, x: 128.5, w: 84, h: 85 }] });
  assert.deepEqual(changed.sheet.shapes[1], { ...custom, x: 128.5, w: 84, h: 85 });
  const removed = applySketchPatch(changed.body, { removeShapes: [custom.id] });
  assert.deepEqual(removed.sheet.shapes, [bear, box]);
  assert.deepEqual(removed.sheet.edges, []);
});

test('命令不能伪造贴纸、复制编号、换素材或改描边，也不能夹带其他字段', () => {
  const { buildSketch, applySketchPatch } = require('./pen-sketch.cjs');
  const sticker = { kind: 'sticker', id: 's1', art: 'bear-sitting', x: 42, y: 68, w: 63, h: 66, weight: 0, rim: '#ffffff', seed: 7 };
  const previous = JSON.stringify({ shapes: [sticker, { id: 'a', kind: 'rect' }] });
  assert.throws(() => buildSketch({ shapes: [sticker] }), /贴纸/);
  assert.throws(() => buildSketch({ shapes: [sticker, sticker] }, { previous }), /贴纸/);
  assert.throws(() => applySketchPatch(previous, { addShapes: [{ ...sticker, id: 'b' }] }), /贴纸/);
  assert.throws(() => applySketchPatch(previous, { updateShapes: [{ ...sticker, id: 'a' }] }), /贴纸/);
  for (const patch of [{ kind: 'text' }, { art: 'cloud' }, { weight: 6 }, { rim: '#ffee99' }, { seed: 8 },
    { assetId: 'photo_001' }, { highlight: false }, { version: 1 }, { src: 'file:///example' }, { w: 0 }, { h: -1 }, { x: null }]) {
    assert.throws(() => buildSketch({ shapes: [{ ...sticker, ...patch }] }, { previous }), /贴纸/);
    assert.throws(() => applySketchPatch(previous, { updateShapes: [{ id: sticker.id, ...patch }] }), /贴纸/);
  }
  for (const bad of [{ id: 'a'.repeat(81) }, { id: 'a/b' }, { art: 'u-abc' }, { seed: -1 }, { rim: '#fff' }, { weight: 4 }]) {
    assert.throws(() => buildSketch({}, { layout: 'auto', previous: JSON.stringify({ shapes: [{ ...sticker, ...bad }] }) }), /贴纸/);
  }
});

test('草图纸增量补框先找空位，再向下续纸，超出宽度时整次拒绝写入', async () => {
  const { buildSketch, SAFE } = require('./pen-sketch.cjs');
  const { createPen } = require('./pen.cjs');
  const { SKETCH_COLOR } = require('./note-kinds.cjs');
  const original = buildSketch({
    shapes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [{ fromId: 'a', toId: 'b' }, { fromId: 'b', toId: 'c' }],
  });
  const note = {
    noteId: 'demo', body: original.body, formatVersion: 1,
    placement: { x: 0, y: 0, width: original.width, height: original.height, color: SKETCH_COLOR },
  };
  const call = createPen({
    notes: {
      snapshot: () => ({ user: { id: 1 }, today: '2026-12-18' }),
      penDay: () => ({ date: '2026-12-18', notes: [note], assets: [] }),
      getNote: () => note,
      edit: (id, body) => { note.body = body; },
      flush: () => ({ unsaved: [] }),
    },
    available: () => true,
    town: { paperWidth: () => 1080, footprint: p => p, canEditPaper: () => true },
  });
  const id = note.noteId;
  const { sketch } = await call({ command: 'sketch read', id });
  const patch = (version, addShapes) => call({
    command: 'sketch patch', id, version, data: JSON.stringify({ addShapes }),
  });
  const saved = await patch(sketch.version, [{ id: 'd', text: '收尾' }]);
  const { shapes } = JSON.parse(note.body);
  assert.deepEqual(shapes.slice(0, 3), original.sheet.shapes);
  const d = shapes[3];
  assert.ok(d.x >= SAFE.left && d.x + d.w <= sketch.width - SAFE.right);
  assert.ok(d.y >= SAFE.top && d.y + d.h <= sketch.height - SAFE.bottom);
  assert.ok(shapes.slice(0, 3).every(s => s.x + s.w <= d.x || d.x + d.w <= s.x ||
    s.y + s.h <= d.y || d.y + d.h <= s.y));
  const tall = await patch(saved.version, [{ id: 'f', w: 584, h: 308 }]);
  assert.ok(tall.canvasHeight > tall.height);
  assert.equal(tall.height, sketch.height);
  assert.deepEqual(JSON.parse(note.body).shapes.slice(0, 4), shapes);
  const before = note.body;
  await assert.rejects(patch(tall.version, [{ id: 'e' }, { id: 'wide', w: sketch.width }]), /放不下/);
  assert.equal(note.body, before);
  note.placement.width = 600;
  const latest = await call({ command: 'sketch read', id });
  const moved = await patch(latest.sketch.version, [{ id: 'e', x: 490, y: 50 }]);
  assert.match(moved.warnings[0], /超出纸面/);
  const e = JSON.parse(note.body).shapes.at(-1);
  assert.ok(e.x + e.w <= note.placement.width - SAFE.right);
});

test('doubear.cjs CLI 透传 sketch/tape/day/photo 参数', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'doubear-pen2-'));
  const home = path.join(root, 'profile');
  require('node:fs').mkdirSync(home);
  const run = promisify(execFile);
  const cli = (...args) => run(process.execPath, [path.join(__dirname, 'cli', 'doubear.cjs'), ...args],
    { env: { ...process.env, APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: root }, windowsHide: true });
  const calls = [];
  const server = await listen(home, async input => { calls.push(input); return { input }; });
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

  await cli('--check', 'sketch', 'create', '--title', '草图1', '--json', '{"shapes":[]}', '--layout', 'auto');
  await cli('--check', 'tape', 'create', '--text', '阶段一', '--color', '晴蓝');
  await cli('--check', 'day', 'set', '--weather', '晴', '--mood', '不错');
  await cli('--check', 'photo', 'update', '--id', 'p1', '--rot', '-12', '--frame', 'daisy', '--tape-layout', 'top-left', '--tape-count', '2');

  assert.deepEqual(calls, [
    { command: 'sketch create', title: '草图1', data: '{"shapes":[]}', layout: 'auto' },
    { command: 'tape create', text: '阶段一', color: '晴蓝' },
    { command: 'day set', weather: '晴', mood: '不错' },
    { command: 'photo update', id: 'p1', rot: -12, frame: 'daisy', tapeLayout: 'top-left', tapeCount: 2 },
  ]);

  await cli('--check', 'note', 'create', '--text', '带标记', '--auto-carry', '--skip-review');
  await cli('--check', 'note', 'update', '--id', 'n1', '--version', 'v1', '--no-auto-carry');
  await cli('--check', 'sketch', 'patch', '--id', 's1', '--version', 'v1', '--auto-carry', '--no-skip-review');
  assert.deepEqual(calls.slice(4), [
    { command: 'note create', text: '带标记', autoCarry: true, skipReview: true },
    { command: 'note update', id: 'n1', version: 'v1', autoCarry: false },
    { command: 'sketch patch', id: 's1', version: 'v1', autoCarry: true, skipReview: false },
  ]);
  await assert.rejects(cli('--check', 'note', 'create', '--text', '冲突', '--auto-carry', '--no-auto-carry'));

  const data = JSON.stringify({ edits: { job0a: '借雨棚' } });
  await cli('--check', 'sketch', 'create', '--template', 'week', '--sections', '3', '--json', data, '--auto-carry');
  assert.deepEqual(calls.at(-1), { command: 'sketch create', template: 'week', sections: 3, data, autoCarry: true });
  await assert.rejects(cli('--check', 'sketch', 'create', '--template', 'week', '--sections', '2.5'), /sections/);
  await cli('--check', 'note', 'task', '--id', 'n', '--version', 'v1', '--line', '3', '--state', 'doing', '--no-urgent');
  await cli('--check', 'sticker', 'add', '--art', 'arrow-right', '--size', '64', '--key', 'a-b');
  await cli('--check', 'board', 'arrange', '--json', '{"items":[]}');
  await cli('--check', 'photo', 'plan', '--id', 'p', '--date', '2026-12-21', '--version', '2');
  await cli('--check', 'note', 'float', '--id', 'n', '--version', 'v1', '--side', 'left');
  assert.deepEqual(calls.slice(-5), [
    { command: 'note task', id: 'n', version: 'v1', line: 3, state: 'doing', urgent: false },
    { command: 'sticker add', art: 'arrow-right', size: 64, key: 'a-b' },
    { command: 'board arrange', data: '{"items":[]}' },
    { command: 'photo plan', id: 'p', date: '2026-12-21', version: '2' },
    { command: 'note float', id: 'n', version: 'v1', side: 'left' },
  ]);
  await assert.rejects(cli('--check', 'note', 'task', '--line', '0'), /行号/);
  await assert.rejects(cli('--check', 'note', 'task', '--urgent', '--no-urgent'), /不能同时/);
  await cli('--check', 'kb', 'plan', '--version', 'ver', '--json', '{"topics":[]}');
  await cli('--check', 'kb', 'apply', '--id', 'preview');
  assert.deepEqual(calls.slice(-2), [
    { command: 'kb plan', version: 'ver', data: '{"topics":[]}' },
    { command: 'kb apply', id: 'preview' },
  ]);
  const args = ['--check', 'kb', 'remove', '--id', 'entry1', '--version', 'ver'];
  const draft = '{"summaries":[{"tagId":"tag1","summary":"· 保留另一条"}]}';
  const file = path.join(root, '更新汇总.json');
  writeFileSync(file, draft);
  await cli(...args);
  await cli(...args, '--json', draft);
  await cli(...args, '--file', file);
  const piped = cli(...args, '--stdin');
  piped.child.stdin.end(draft);
  await piped;
  const remove = { command: 'kb remove', id: 'entry1', version: 'ver' };
  assert.deepEqual(calls.slice(-4), [remove, ...Array(3).fill({ ...remove, data: draft })]);
  await assert.rejects(cli(...args, '--file', file, '--json', draft), /选一种/);
});

test('熊 CLI 整理知识库只提交当前账号和预览编号，回执不明不重发', async () => {
  const id = require('node:crypto').randomUUID(), version = 'b'.repeat(64);
  const calls = [], plan = { topics: [{ name: '笔记', itemIds: ['a'], summary: '· 一件事' }] };
  const pen = require('./pen.cjs').createPen({
    available: () => true, town: { paperWidth: () => 900 },
    notes: {
      snapshot: () => ({ user: { id: 'me' }, today: '2026-12-22' }),
      penDay: () => ({ date: '2026-12-22' }),
      kb(method, url, body) {
        calls.push([method, url, body]);
        return calls.length === 1 ? { status: 200, data: { id } } : { status: 0 };
      },
    },
  });
  await assert.rejects(pen({ command: 'kb plan', version, data: '{' }), /JSON/);
  await assert.rejects(pen({ command: 'kb apply', id, data: '{}' }), /不接受/);
  assert.deepEqual(await pen({ command: 'kb plan', version, data: JSON.stringify(plan) }), { knowledge: { id } });
  await assert.rejects(pen({ command: 'kb apply', id }), /不要重发/);
  assert.deepEqual(calls, [
    ['POST', '/api/notes/kb/plan', { expectedOwnerId: 'me', version, plan }],
    ['POST', '/api/notes/kb/apply', { expectedOwnerId: 'me', id }],
  ]);
});

test('知识条目移除先预览缺项，再带汇总重做，确认只传新预览编号', async () => {
  const id = require('node:crypto').randomUUID(), version = 'a'.repeat(64);
  const remove = { command: 'kb remove', id: 'entry1', version };
  const plan = { summaries: [{ tagId: 'tag1', summary: '· 仍然保留' }] };
  const incomplete = {
    kind: 'remove', item: { id: 'entry1' }, version, id: null, expiresAt: null,
    affected: [{ tagId: 'tag1', beforeCount: 2, afterCount: 1 }], needsSummaries: ['tag1'],
  };
  const complete = { ...incomplete, needsSummaries: [], id, expiresAt: Date.now() + 900000 };
  const applied = { applied: true, removedItemId: 'entry1', version: 'b'.repeat(64) };
  const calls = [];
  let reply = { status: 200, data: incomplete };
  const pen = require('./pen.cjs').createPen({
    available: () => true, town: { paperWidth: () => 900 },
    notes: {
      snapshot: () => ({ user: { id: 'me' }, today: '2026-12-22' }),
      penDay: () => ({ date: '2026-12-22' }),
      kb(method, url, body) { calls.push([method, url, body]); return reply; },
    },
  });
  await assert.rejects(pen({ ...remove, id: '' }), /条目编号/);
  await assert.rejects(pen({ ...remove, version: 'old' }), /kb list/);
  await assert.rejects(pen({ ...remove, data: '{"topics":[]}' }), /summaries/);
  await assert.rejects(pen({ ...remove, data: '{"summaries":[],"itemId":"other"}' }), /summaries/);
  await assert.rejects(pen({ command: 'kb plan', version, data: JSON.stringify(plan) }), /topics/);
  assert.equal(calls.length, 0);
  const result = await pen(remove);
  assert.deepEqual(result.knowledge, incomplete);
  assert.match(result.warnings[0], /未移除.*补齐/);
  reply = { status: 200, data: complete };
  assert.deepEqual(await pen({ ...remove, data: JSON.stringify(plan) }), { knowledge: complete });
  reply = { status: 200, data: applied };
  assert.deepEqual(await pen({ command: 'kb apply', id }), { knowledge: applied });
  assert.deepEqual(calls, [
    ['POST', '/api/notes/kb/remove', { expectedOwnerId: 'me', itemId: 'entry1', version, plan: { summaries: [] } }],
    ['POST', '/api/notes/kb/remove', { expectedOwnerId: 'me', itemId: 'entry1', version, plan }],
    ['POST', '/api/notes/kb/apply', { expectedOwnerId: 'me', id }],
  ]);
  reply = { status: 404, data: { error: 'not found' } };
  await assert.rejects(pen(remove), /更新主机和桌面端/);
  reply = { status: 200, data: { ...complete, item: { id: 'other' } } };
  await assert.rejects(pen(remove), /无法核对/);
  reply = { status: 200, data: { ...incomplete, id } };
  await assert.rejects(pen(remove), /预览状态异常/);
  reply = { status: 200, data: { ...complete, affected: [] } };
  await assert.rejects(pen(remove), /无法核对/);
  reply = { status: 200, data: { ...complete, expiresAt: null } };
  await assert.rejects(pen(remove), /有效期/);
  reply = { status: 200, data: { applied: 'false' } };
  await assert.rejects(pen({ command: 'kb apply', id }), /不要重发/);
  assert.equal(calls.length, 9);
});

function memoryPen(width = 1080, today = '2026-12-19', interfaceLanguage) {
  const { createPen } = require('./pen.cjs');
  const store = [];
  let seq = 1;
  const pen = createPen({
    interfaceLanguage,
    notes: {
      snapshot: () => ({ user: { id: 1 }, today }),
      penDay: () => ({ date: today, notes: store, assets: [] }),
      getNote: id => store.find(n => n.noteId === id),
      add: async ({ body, formatVersion, ...placement }) => {
        const row = { noteId: `n-${seq++}`, body, formatVersion, placement, status: 'saved' };
        store.push(row);
        return row;
      },
      edit: (id, body, formatVersion) => {
        const row = store.find(n => n.noteId === id);
        row.body = body;
        row.formatVersion = formatVersion;
      },
      place: (id, placement) => {
        const row = store.find(n => n.noteId === id);
        row.placement = { ...row.placement, ...placement };
      },
      flush: async () => ({ unsaved: [] }),
    },
    available: () => true,
    town: { paperWidth: () => width, footprint: p => p, canEditPaper: async () => true },
  });
  return { pen, store };
}

test('逐项待办按原文行号和版本修改，完成清本行加急，重复文字、其他标记与图片保留', async () => {
  const { pen, store } = memoryPen();
  const { id } = await pen({ command: 'note create', text: '# 出门\n- [ ] 带伞\n- [ ] 带伞' });
  const paper = JSON.parse(store[0].body);
  paper.text = '❖出门\n☐ 带伞\n　　☐ 带伞';
  Object.assign(paper.marks, { fold: [2], pri: [1], hl: { 2: [[0, 2]] }, star: { 2: 'abc123' },
    starNote: 'abc456', autoCarry: true, skipReview: true });
  paper.images = [{ assetId: 'photo_001' }];
  store[0].body = JSON.stringify(paper);
  const read = async () => (await pen({ command: 'note read', id })).note;
  const before = await read();
  assert.deepEqual(before.tasks.map(t => t.line), [2, 3]);
  const edit = (version, args) => pen({ command: 'note task', id, version, line: 3, ...args });
  await assert.rejects(edit(before.version, { line: 1, urgent: true }), /行号/);
  await assert.rejects(edit(before.version, { state: 'unknown' }), /状态/);
  const doing = await edit(before.version, { state: 'doing', urgent: true });
  assert.equal(doing.task.urgent, true);
  assert.deepEqual((await read()).marks.pri, [1, 2]);
  await assert.rejects(edit(before.version, { state: 'done' }), /最新/);
  const normal = await edit(doing.version, { urgent: false });
  assert.deepEqual(normal.task, { line: 3, state: 'doing', text: '带伞', urgent: false });
  const again = await edit(normal.version, { urgent: true });
  const done = await edit(again.version, { state: 'done' });
  assert.equal(done.task.urgent, false);
  assert.equal((await edit(done.version, { state: 'done' })).changed, false);
  await assert.rejects(edit(done.version, { urgent: true }), /不能加急/);
  assert.deepEqual(JSON.parse(store[0].body), { ...paper, text: '❖出门\n☐ 带伞\n　　☑ 带伞' });
});

test('涂鸦板整板星可核对、重复加星不换键、局部修改保留星、扣星保留原板', async () => {
  const { pen, store } = memoryPen();
  const n = await pen({ command: 'sketch create', title: '同一个雨天', skipReview: true,
    data: JSON.stringify({ shapes: [{ id: 'a', kind: 'rect', text: '下雨' }] }) });
  const id = n.id;
  const star = await pen({ command: 'sketch star', id, version: n.version });
  assert.equal(star.kbState, 'pending');
  assert.equal((await pen({ command: 'note read', id })).note.starred, true);
  const key = JSON.parse(store[0].body).starNote;
  assert.match(key, /^[a-z0-9]{16}$/);
  assert.equal((await pen({ command: 'sketch star', id, version: star.version })).changed, false);
  await assert.rejects(pen({ command: 'sketch unstar', id, version: n.version }), /最新/);
  const patch = await pen({ command: 'sketch patch', id, version: star.version,
    data: JSON.stringify({ updateShapes: [{ id: 'a', text: '出太阳' }] }) });
  const now = (await pen({ command: 'sketch read', id })).sketch;
  assert.equal(now.starNote, key);
  assert.equal(now.skipReview, true);
  assert.equal((await pen({ command: 'sketch list' })).sketches[0].starred, true);
  const off = await pen({ command: 'sketch unstar', id, version: patch.version });
  assert.equal(off.kbState, 'none');
  const body = JSON.parse(store[0].body);
  assert.equal(body.starNote, undefined);
  assert.equal(body.shapes[0].text, '出太阳');
  assert.equal(body.skipReview, true);
});

test('pen 读写便利贴与涂鸦板的 autoCarry / skipReview 标记且改写不丢失', async () => {
  const { COLORS, SKETCH_COLOR } = require('./note-kinds.cjs');
  const { pen, store } = memoryPen();

  // 普通便利贴：创建带双标记 → 改文字保留双标记 → 仅关闭 autoCarry
  const created = await pen({ command: 'note create', text: '每天都要做的事', color: COLORS[0], autoCarry: true, skipReview: true });
  assert.equal(created.autoCarry, true);
  assert.equal(created.skipReview, true);
  const rewritten = await pen({ command: 'note update', id: created.id, version: created.version, text: '每天都要做的新事' });
  assert.equal(rewritten.autoCarry, true);
  assert.equal(rewritten.skipReview, true);
  const toggled = await pen({ command: 'note update', id: created.id, version: rewritten.version, autoCarry: false });
  assert.equal(toggled.autoCarry, false);
  assert.equal(toggled.skipReview, true);

  // 涂鸦板：创建带 autoCarry → 仅 patch skipReview（不传 data）→ list/read 均回传
  const sk = await pen({ command: 'sketch create', title: '每日看板', autoCarry: true });
  assert.equal(sk.autoCarry, true);
  assert.equal(sk.skipReview, false);
  const skPatched = await pen({ command: 'sketch patch', id: sk.id, version: sk.version, skipReview: true });
  assert.equal(skPatched.autoCarry, true);
  assert.equal(skPatched.skipReview, true);
  const skList = await pen({ command: 'sketch list' });
  assert.equal(skList.sketches[0].autoCarry, true);
  assert.equal(skList.sketches[0].skipReview, true);
  const skRead = await pen({ command: 'sketch read', id: sk.id });
  assert.equal(skRead.sketch.autoCarry, true);
  assert.equal(skRead.sketch.skipReview, true);
  assert.equal(store.find(r => r.noteId === sk.id).placement.color, SKETCH_COLOR);
});

test('熊 CLI 按手账当天铺周计划，窄画板等比适配，改字保留纸色、坐标、贴纸、原笔迹和开关', async () => {
  const { pen, store } = memoryPen(560, '2026-12-31');
  const created = await pen({
    command: 'sketch create', template: 'week', sections: 2, title: '逛市集',
    data: JSON.stringify({ edits: { job0a: '借雨棚' } }), autoCarry: true, skipReview: true,
  });
  assert.equal(created.width, 560);
  assert.match(created.warnings[0], /等比/);
  assert.equal(created.height, 597);
  const { id } = created;
  const { sketch } = await pen({ command: 'sketch read', id });
  const find = key => sketch.shapes.find(s => s.id === key);
  assert.equal(find('main').text, '逛市集');
  assert.equal(sketch.title, '逛市集');
  assert.equal(find('range').text, '12月28日 — 1月3日');
  assert.equal(find('job0a').text, '借雨棚');
  assert.equal(find('job0a').sampleText, '确认摊位');
  assert.equal(sketch.shapes.filter(s => s.kind === 'dashed').length, 2);
  assert.equal(sketch.edges.length, 0);
  assert.ok(sketch.strokes.length && sketch.shapes.some(s => s.kind === 'sticker'));
  assert.equal((await pen({ command: 'sketch list', query: '借雨棚' })).sketches[0].id, id);
  const updateShapes = [{ id: 'day0', text: '星期一' }, { id: 'job0b', text: '带水壶' }];
  const changed = await pen({ command: 'sketch patch', id, version: sketch.version, data: JSON.stringify({ updateShapes }) });
  assert.equal(changed.warnings, undefined);
  for (const patch of updateShapes) find(patch.id).text = patch.text;
  const saved = JSON.parse(store[0].body);
  assert.deepEqual(saved.shapes, sketch.shapes);
  assert.deepEqual(saved.strokes, sketch.strokes);
  assert.ok(saved.autoCarry && saved.skipReview);
  await assert.rejects(pen({ command: 'sketch patch', id, version: sketch.version, skipReview: false }), /version/);
  await pen({ command: 'sketch update', id, version: changed.version, skipReview: false });
  delete saved.skipReview;
  assert.deepEqual(JSON.parse(store[0].body), saved);
});

test('熊 CLI 新板跟随运行设备的语言，切换后的改字和整板更新仍继承原板示例', async () => {
  let locale = 'en';
  const { pen, store } = memoryPen(1080, '2026-01-01', () => locale);
  const week = await pen({ command: 'sketch create', template: 'week', data: JSON.stringify({ edits: { job0a: '去看牙' } }) });
  const get = id => JSON.parse(store.find(row => row.noteId === id).body);
  const find = (sheet, id) => sheet.shapes.find(s => s.id === id);
  const first = get(week.id);
  assert.equal(find(first, 'range').text, 'Dec 29 – Jan 4');
  assert.equal(find(first, 'job0a').text, '去看牙');
  assert.equal(find(first, 'job0a').sampleText, 'Book spot');
  assert.equal(Object.hasOwn(first, 'locale'), false);
  const flow = await pen({ command: 'sketch create', template: 'flow' });
  locale = 'zh-CN';
  const other = await pen({ command: 'sketch create', template: 'week' });
  assert.equal(find(get(other.id), 'job0a').sampleText, '确认摊位');
  assert.deepEqual(get(week.id), first);
  const changed = await pen({ command: 'sketch patch', id: flow.id, version: flow.version,
    data: JSON.stringify({ updateShapes: [{ id: 'rain', text: '下雪吗？' }], updateEdges: [{ id: 'toporch', label: '雪天' }] }) });
  const patched = get(flow.id);
  assert.equal(find(patched, 'rain').sampleText, 'Raining?');
  assert.equal(patched.edges.find(e => e.id === 'toporch').sampleLabel, 'Yes');
  await pen({ command: 'sketch update', id: flow.id, version: changed.version, skipReview: true });
  assert.deepEqual(get(flow.id), { ...patched, skipReview: true });
});

test('熊 CLI 拒绝无效模板、分区和样例改字，不能混用自动排版或嵌入贴纸', async () => {
  const { pen, store } = memoryPen();
  const create = values => pen({ command: 'sketch create', template: 'week', ...values });
  for (const options of [
    { template: 'unknown' }, { sections: 0 }, { sections: 5 }, { sections: 1.5 },
    { width: 480 }, { height: 400 }, { layout: 'auto' }, { data: '{"edits":[]}' },
    { data: '{"edits":{"unknown":"值"}}' }, { data: '{"edits":{"job0a":1}}' },
    { data: '{"shapes":[{"kind":"sticker","art":"bear-pencil"}]}' },
    { title: '一', data: '{"edits":{"main":"二"}}' },
  ]) await assert.rejects(create(options));
  await assert.rejects(pen({ command: 'sketch create', sections: 2 }), /template/);
  await assert.rejects(pen({ command: 'sketch create', data: '{"edits":{}}' }), /template/);
  await assert.rejects(pen({ command: 'sketch update', template: 'week' }), /template/);
  assert.equal(store.length, 0);
});

test('熊 CLI 修改旧分组模板的框内文字时仍保留所有分组与手绘元素', async () => {
  const { pen, store } = memoryPen();
  const { id } = await pen({ command: 'sketch create' });
  store[0].body = require('./doodle-templates.js').create({ kind: 'week', day: '2026-12-19' }, 640);
  const expected = JSON.parse(store[0].body);
  const label = expected.shapes.find(s => s.tplRole === 'label');
  const { sketch } = await pen({ command: 'sketch read', id });
  label.text = '星期一';
  await pen({ command: 'sketch patch', id, version: sketch.version,
    data: JSON.stringify({ updateShapes: [{ id: label.id, text: label.text }] }) });
  assert.deepEqual(JSON.parse(store[0].body), expected);
});

test('熊 CLI 创建的模板与模板册预览一致，逐个核对默认布局和一到四区', async () => {
  const { catalog, makeCard } = require('./doodle-cards.js');
  const day = '2026-12-19';
  const content = body => {
    const sheet = JSON.parse(body);
    // 每张贴纸有独立编号，画面由图案、位置和种子决定。
    for (const shape of sheet.shapes) if (shape.kind === 'sticker') delete shape.id;
    return sheet;
  };
  for (const locale of ['zh-CN', 'en']) for (const { kind, n } of catalog) {
    for (const options of [{}, ...[1, 2, 3, 4].map(sections => ({ sections }))]) {
      const { pen, store } = memoryPen(1080, day, () => locale);
      const preview = makeCard({ kind, day, n: options.sections ?? n, locale });
      const created = await pen({ command: 'sketch create', template: kind, ...options });
      assert.deepEqual([created.width, created.height], [672, 716]);
      assert.deepEqual(content(store[0].body), content(preview.body), kind);
    }
  }
});

test('熊 CLI 改导图小框和连线的字，保留真实端点与弯曲方向', async () => {
  const { pen, store } = memoryPen();
  const { id } = await pen({ command: 'sketch create', template: 'map', sections: 4,
    data: JSON.stringify({ edits: { hub: '小花铺', cat0: '纸品' } }) });
  const { sketch } = await pen({ command: 'sketch read', id });
  const link = sketch.edges.find(e => e.fromId === 'cat0' && e.toId === 'leaf0');
  const updateShapes = [{ id: 'leaf0', text: '新书签' }];
  const updateEdges = [{ id: link.id, label: '先试' }];
  await pen({ command: 'sketch patch', id, version: sketch.version, data: JSON.stringify({ updateShapes, updateEdges }) });
  const saved = JSON.parse(store[0].body);
  sketch.shapes.find(s => s.id === 'leaf0').text = '新书签';
  link.label = '先试';
  assert.deepEqual(saved.shapes, sketch.shapes);
  assert.deepEqual(saved.edges, sketch.edges);
  assert.deepEqual(saved.strokes, sketch.strokes);
});

test('熊 CLI 用连线编号改流程图分支条件，调整样式后也能分清样例原文', async () => {
  const { pen, store } = memoryPen();
  const { id, version } = await pen({ command: 'sketch create', template: 'flow',
    data: JSON.stringify({ edits: { rain: '下雪吗？', toporch: '雪天' } }) });
  const before = JSON.parse(store[0].body);
  const condition = before.edges.find(e => e.id === 'toporch');
  assert.equal(condition.label, '雪天');
  assert.equal(condition.sampleLabel, '是');
  const patch = {
    updateShapes: [{ id: 'rain', textColor: '蓝' }],
    updateEdges: [{ id: 'toporch', color: '红' }, { id: 'totree', label: '晴天' }],
  };
  await pen({ command: 'sketch patch', id, version, data: JSON.stringify(patch) });
  const after = JSON.parse(store[0].body);
  const decision = after.shapes.find(s => s.id === 'rain');
  assert.equal(decision.sampleText, '下雨吗？');
  assert.equal(decision.text, '下雪吗？');
  assert.equal(decision.accent, 'decision');
  assert.equal(after.edges.find(e => e.id === 'toporch').sampleLabel, '是');
  assert.deepEqual(after.edges.find(e => e.id === 'totree'), { ...before.edges.find(e => e.id === 'totree'), label: '晴天' });
});

test('熊 CLI 局部对齐以选区外框为准，等距固定首尾，图层、连线、未选组件和笔迹不动', async () => {
  const items = [
    { id: 'a', kind: 'rect', x: 45.5, y: 72, w: 120, h: 44, text: '左边', highlight: true },
    { id: 'b', kind: 'text', x: 199, y: 104, w: 79, h: 60, text: '中间' },
    { id: 'c', kind: 'sticker', x: 404, y: 330, w: 100, h: 80, art: 'daisy', weight: 0, rim: '#ffffff', seed: 3 },
    { id: 'd', kind: 'image', x: 0, y: 0, w: 160, h: 115, assetId: 'original-photo' },
  ];
  const modes = {
    left: ['x', 45.5, 45.5, 45.5], right: ['x', 384, 425, 404],
    top: ['y', 72, 72, 72], bottom: ['y', 366, 350, 330],
    centerX: ['x', 214.75, 235.25, 224.75], centerY: ['y', 219, 211, 201],
    spaceX: ['x', 45.5, 245.25, 404], spaceY: ['y', 72, 193, 330],
  };
  for (const [mode, [axis, ...positions]] of Object.entries(modes)) {
    const { pen, store } = memoryPen();
    const { id } = await pen({ command: 'sketch create', autoCarry: true, skipReview: true });
    const before = JSON.parse(store[0].body);
    before.shapes = items;
    before.edges = [{ id: 'e', fromId: 'b', toId: 'a', bendX: 4, bendY: -7 }];
    before.strokes = [{ id: 'p', preset: 'pen-fine', points: [[34, 45, .5], [38, 45, .6]] }];
    store[0].body = JSON.stringify(before);
    const { sketch } = await pen({ command: 'sketch read', id });
    const data = JSON.stringify({ align: { ids: ['c', 'a', 'b'], mode } });
    await pen({ command: 'sketch patch', id, version: sketch.version, data });
    const expected = structuredClone(before);
    positions.forEach((position, i) => { expected.shapes[i][axis] = position; });
    assert.deepEqual(JSON.parse(store[0].body), expected, mode);
  }
});

test('熊 CLI 局部对齐和增改框一起生效，编号错误、重复或净空不足时整次取消', async () => {
  const { pen, store } = memoryPen();
  const { id, version } = await pen({ command: 'sketch create', data: JSON.stringify({
    shapes: ['a', 'b', 'c'].map((id, i) => ({ id, x: 40 + 50 * i, y: 50 + i * 66, w: 100, h: 44 })),
  }) });
  const before = store[0].body;
  const patch = spec => pen({ command: 'sketch patch', id, version, data: JSON.stringify(spec) });
  for (const align of [null, { mode: 'unknown', ids: ['a', 'b'] }, { mode: 'top', ids: ['a', 'z'] },
    { mode: 'right', ids: ['b', 'b'] }, { mode: 'centerX', ids: ['b'] }, { mode: 'spaceY', ids: ['a', 'b'] },
    { mode: 'spaceX', ids: ['a', 'b', 'c'] }]) {
    await assert.rejects(patch({ updateShapes: [{ id: 'a', text: '不能写入' }], align }), /align|放不下/);
    assert.equal(store[0].body, before);
  }
  await patch({ addShapes: [{ id: 'd', x: 350, y: 221.5 }], updateShapes: [{ id: 'c', x: 91.5, y: 135 }],
    align: { mode: 'left', ids: ['c', 'd'] } });
  const shapes = JSON.parse(store[0].body).shapes;
  assert.deepEqual(shapes.slice(2).map(s => [s.x, s.y]), [[91.5, 135], [91.5, 221.5]]);
});

test('熊 CLI 保留单行 Tab 和旧标题默认高亮，切换形状和高亮不改坐标、尺寸、文字及连线', () => {
  const { buildSketch, applySketchPatch } = require('./pen-sketch.cjs');
  const original = buildSketch({
    shapes: [{ id: 'h', kind: 'text', accent: 'heading', text: '开销' },
      { id: 'r', kind: 'rect', text: '车费\t20 元', fill: '纸白', textColor: '灰蓝', highlight: true }],
    edges: [{ fromId: 'h', toId: 'r' }],
  });
  const [heading, rect] = original.sheet.shapes;
  assert.ok(!Object.hasOwn(heading, 'highlight'));
  assert.equal(rect.text, '车费\t20 元');
  assert.equal(rect.fill, '#fffefa');
  assert.equal(rect.textColor, '#35546a');
  assert.equal(rect.highlight, true);
  Object.assign(rect, { x: 123.5, y: 80.25, h: 39 });
  let body = JSON.stringify(original.sheet);
  for (const change of [{ kind: 'ellipse' }, { kind: 'rect', accent: 'decision' }, { accent: null },
    { kind: 'dashed' }, { kind: 'rect', text: '材料费\t', highlight: false }]) {
    const patch = { updateShapes: [{ id: 'h', highlight: false }, { id: 'r', ...change }] };
    const saved = applySketchPatch(body, patch);
    body = saved.body;
    const [title, item] = JSON.parse(body).shapes;
    assert.deepEqual(title, { ...heading, highlight: false });
    assert.equal(item.kind, change.kind ?? 'rect');
    assert.equal(item.accent, change.accent ?? undefined);
    assert.equal(item.highlight, change.highlight ?? true);
    assert.equal(item.fill, rect.fill);
    assert.equal(item.text, change.text ?? rect.text);
    assert.deepEqual([item.x, item.y, item.w, item.h], [123.5, 80.25, rect.w, 39]);
    assert.deepEqual(JSON.parse(body).edges, JSON.parse(original.body).edges);
    assert.deepEqual(saved.warnings, []);
  }
  assert.throws(() => buildSketch({ shapes: [{ highlight: 'false' }] }), /highlight/);
  assert.throws(() => applySketchPatch(body, { updateShapes: [{ id: 'r', highlight: 1 }] }), /highlight/);
});

test('熊 CLI 账本和编辑卡共用单个 Tab 分栏，允许一侧留空，不重算结余', async () => {
  const { columns, highlighted } = require('./doodle-templates.js');
  const { pen } = memoryPen();
  const { id } = await pen({ command: 'sketch create', template: 'ledger',
    data: JSON.stringify({ edits: { entry7: '车费\t20 元', entry6: '\t10 元', entry5: '摊位费\t' } }) });
  const { sketch } = await pen({ command: 'sketch read', id });
  const find = key => sketch.shapes.find(s => s.id === key);
  assert.ok(highlighted(find('main')));
  assert.deepEqual(columns(find('entry7')), ['车费', '20 元']);
  assert.deepEqual(columns(find('entry6')), ['', '10 元']);
  assert.deepEqual(columns(find('entry5')), ['摊位费', '']);
  assert.equal(find('balance').text, find('balance').sampleText);
  const updateShapes = [{ id: 'main', highlight: false }, { id: 'entry7', text: '车票\t', highlight: true }];
  await pen({ command: 'sketch patch', id, version: sketch.version, data: JSON.stringify({ updateShapes }) });
  const { sketch: read } = await pen({ command: 'sketch read', id });
  const entry = read.shapes.find(s => s.id === 'entry7');
  assert.ok(!highlighted(read.shapes.find(s => s.id === 'main')));
  assert.ok(highlighted(entry));
  assert.deepEqual(columns(entry), ['车票', '']);
  assert.deepEqual(read.shapes.find(s => s.id === 'balance'), find('balance'));
});

test('熊 CLI 与收藏共用五种文字色带，开关保留已选颜色，旧标题默认黄色', async () => {
  const { pen } = memoryPen();
  const { favorite, highlighted, palette } = require('./doodle-templates.js');
  const { sketchColors } = await pen({ command: 'status' });
  assert.deepEqual(sketchColors.ribbons, palette.ribbons);
  assert.equal(sketchColors.ribbons.length, 5);
  const { id } = await pen({ command: 'sketch create', template: 'ledger' });
  let { sketch } = await pen({ command: 'sketch read', id });
  const title = () => sketch.shapes.find(s => s.id === 'main');
  assert.ok(highlighted(title()));
  const change = async patch => {
    await pen({ command: 'sketch patch', id, version: sketch.version, data: JSON.stringify({ updateShapes: [{id: 'main', ...patch}] }) });
    ({ sketch } = await pen({command: 'sketch read', id}));
  };
  for (const color of palette.ribbons) {
    await change({highlightColor: color});
    assert.ok(highlighted(title()));
    assert.equal(title().highlightColor, color);
    assert.ok(favorite(sketch, sketch.width, sketch.height));
    await change({highlight: false});
    assert.equal(highlighted(title()), false);
    assert.equal(title().highlightColor, color);
  }
  await assert.rejects(change({ highlightColor: '#001122' }), /highlightColor/);
});

test('熊 CLI 返回新旧色板，模板字、边框、箭头和笔迹原色均可写入', async () => {
  const { pen } = memoryPen();
  const { sketchColors: { fills, text, inks } } = await pen({ command: 'status' });
  const { catalog, makeCard } = require('./doodle-cards.js');
  assert.ok(fills.includes('#fffefa'));
  for (const color of ['#2a2420', '#4a423b', '#3d3228', '#884a36', '#35546a', '#395f4d', '#5d5069', '#b88414', '#ffffff'])
    assert.ok(text.includes(color), color);
  for (const { kind } of catalog) {
    const sheet = JSON.parse(makeCard({ kind, day: '2026-12-19' }).body);
    for (const s of sheet.shapes.filter(s => s.kind !== 'sticker')) {
      assert.ok(fills.includes(s.fill), s.fill);
      assert.ok(text.includes(s.textColor), s.textColor);
      assert.ok(inks.includes(s.stroke), s.stroke);
    }
    for (const item of [...sheet.edges, ...sheet.strokes]) assert.ok(inks.includes(item.color), item.color);
    for (const e of sheet.edges) if (e.labelColor) assert.ok(text.includes(e.labelColor), e.labelColor);
  }
});
