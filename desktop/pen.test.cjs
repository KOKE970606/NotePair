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
