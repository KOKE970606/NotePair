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
  const drinks = await cli('--check', 'drink', 'water', 'coffee');
  assert.deepEqual(JSON.parse(drinks.stdout).input, { command: 'drink', items: ['water', 'coffee'] });
  assert.equal(calls.length, 2, '水和咖啡只发一次');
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
    { text: '附加文字' }, { w: 0 }, { h: -1 }, { x: null }]) {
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
    { assetId: 'photo_001' }, { version: 1 }, { src: 'file:///example' }, { w: 0 }, { h: -1 }, { x: null }]) {
    assert.throws(() => buildSketch({ shapes: [{ ...sticker, ...patch }] }, { previous }), /贴纸/);
    assert.throws(() => applySketchPatch(previous, { updateShapes: [{ id: sticker.id, ...patch }] }), /贴纸/);
  }
  for (const bad of [{ id: 'a'.repeat(81) }, { id: 'a/b' }, { art: 'u-abc' }, { seed: -1 }, { rim: '#fff' }, { weight: 4 }]) {
    assert.throws(() => buildSketch({}, { layout: 'auto', previous: JSON.stringify({ shapes: [{ ...sticker, ...bad }] }) }), /贴纸/);
  }
});

test('草图纸增量补框按原纸尺寸找空位，放不下时整次拒绝写入', async () => {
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
  const before = note.body;
  await assert.rejects(patch(saved.version, [{ id: 'e' }, { id: 'f', w: 584, h: 308 }]), /放不下/);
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
});
