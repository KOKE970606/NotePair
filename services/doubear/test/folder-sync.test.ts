import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFolderSync } from '../src/folder-sync.ts';
import { backupNow } from '../src/backup.ts';
import { sha } from '../src/folder-files.ts';
import { createFolderWork } from '../src/folder-work.ts';
import { KnowledgeBase } from '../src/kb.ts';
import { normalizeStructure } from '../src/card.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore, SKETCH_COLOR, WATER_COLOR } from '../src/notes.ts';
import { tagPhotos } from '../src/photo-wall.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkPaper } from '../src/work-paper.ts';

const day = '2026-11-28';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const task = (s: string) => JSON.stringify({ version: 2, text: s, marks: { v: 1, hl: {}, pri: [0] }, images: [] });

async function machine(t: TestContext) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'np-folder-')));
  const root = join(tmp, 'solo', 'journal'), folder = join(tmp, '独立目录');
  await mkdir(folder);
  const store = new DouBearStore(root), db = store.db;
  const user = store.createUser('个人', 'mock-salt', 'mock-password-hash').id;
  const notes = new NoteStore(db, store.noteAssetsDir);
  const now = { ms: Date.parse(day) };
  const start = () => createFolderSync({ notes, root, user, now: () => now.ms });
  const m = {
    tmp, root, folder, user, db, notes, now, sync: start(),
    async restart() { m.sync.stop(); m.sync = start(); await m.sync.tick(); },
    async enable() {
      assert.equal(await m.sync.control({ action: 'enable', folder, confirm: true }), 200);
      await m.sync.tick();
    },
    async run() { await m.sync.tick(true); return m.sync.status(); },
    list: () => notes.listByDate(user, day),
    add(body: string, formatVersion = 1, noteId = randomUUID() as string, color = '#fff0ad') {
      const saved = notes.create(user, { noteId, workDate: day, body, formatVersion, opId: randomUUID(),
        placement: { x: 717, y: 112, color } });
      assert.ok('created' in saved && saved.created);
      return noteId;
    },
    change(noteId: string, body: string) {
      const old = notes.get(user, noteId)!;
      assert.ok('ok' in notes.saveBody(user, { noteId, body, formatVersion: old.format_version,
        opId: randomUUID(), baseRev: old.content_rev }));
    },
    async names() { return readdir(folder); },
    async events() { return (await readdir(folder)).filter(s => s.endsWith('.json')); },
    async send(peer: { folder: string }, pick = (_: string) => true) {
      const known = new Set(await readdir(peer.folder));
      for (const name of await readdir(folder)) if (pick(name) && !known.has(name))
        await copyFile(join(folder, name), join(peer.folder, name));
    },
  };
  t.after(async () => { m.sync.stop(); await m.sync.tick(); store.close(); await rm(tmp, { force: true, recursive: true, maxRetries: 3 }); });
  return m;
}

test('独立旧库、同名号、跨机手改和任务状态双向接续。重放、定时、停用与重启不回传', async t => {
  const a = await machine(t), b = await machine(t);
  assert.notEqual(a.user, b.user);
  const id = a.add('旧纸上的想法', 1, 'same-local-id');
  const other = b.add(task('☐ 印刷校样'), 2, id);
  b.notes.create('other-account', { noteId: 'private-123', opId: randomUUID(), workDate: day,
    body: '其他账号原文', formatVersion: 1, placement: {} });
  await a.sync.tick();
  assert.equal(a.sync.status().enabled, false);
  assert.deepEqual(await a.names(), []);
  await a.enable();
  await b.enable();
  assert.equal(a.sync.status().published, 1);
  assert.equal(a.sync.status().received, 0);
  assert.equal(b.list().length, 1);
  await a.send(b);
  await b.send(a);
  await b.sync.tick();
  assert.equal(b.list().length, 1);
  b.now.ms += 120000;
  await b.sync.tick();
  assert.equal(b.sync.status().received, 1);
  await a.restart();
  assert.equal(a.list().length, 2);
  const bId = b.list().find(r => r.body === '旧纸上的想法')!.note_id;
  const aTask = a.list().find(r => r.note_id !== id)!;
  assert.notEqual(aTask.x, 717);
  assert.equal(aTask.body, task('☐ 印刷校样'));
  b.change(bId, '来自乙机的新手改');
  a.change(aTask.note_id, task('☑ 印刷校样'));
  await a.run(); await b.run();
  await a.send(b); await b.send(a);
  assert.equal((await b.run()).received, 1);
  assert.equal((await a.run()).received, 1);
  assert.equal(b.notes.get(b.user, other)!.body, task('☑ 印刷校样'));
  assert.equal(a.notes.get(a.user, id)!.body, '来自乙机的新手改');
  assert.equal(a.notes.get(a.user, id)!.x, 717);
  assert.equal(a.notes.get(a.user, id)!.content_rev, 2);
  const first = (await a.events())[0];
  await copyFile(join(a.folder, first), join(a.folder, first.replace('.json', ' (1).json')));
  const again = await a.run();
  assert.equal(again.published + again.received + again.conflicts + again.invalid, 0);
  assert.equal(again.receivedTotal, 2);
  assert.equal(await a.sync.control({ action: 'disable', confirm: true }), 200);
  a.change(id, '停用期间');
  await a.restart();
  assert.equal(a.sync.status().state, 'off');
  await a.enable();
  assert.equal(a.sync.status().published, 1);
  assert.equal(a.sync.status().publishedTotal, 3);
  await a.send(b); await b.run();
  assert.equal(b.notes.get(b.user, bId)!.body, '停用期间');
  assert.equal(b.list().length, 2);
});

test('离线时照常改。后继先到会等父版本，两地离线分叉保留本机原文和对方副本', async t => {
  const a = await machine(t), b = await machine(t);
  const id = a.add('初稿');
  await a.enable(); await b.enable();
  const parent = (await a.events())[0];
  const offline = join(a.tmp, '模拟断盘');
  await rename(a.folder, offline);
  a.change(id, '第二稿');
  assert.equal((await a.run()).issue, 'folder');
  assert.ok(!(await readdir(a.tmp)).includes('独立目录'));
  await rename(offline, a.folder);
  assert.equal((await a.run()).published, 1);
  await a.send(b, n => n !== parent);
  assert.equal((await b.run()).pending, 1);
  assert.equal(b.list().length, 0);
  await a.send(b);
  assert.equal((await b.run()).received, 2);
  assert.equal(b.list()[0].body, '第二稿');
  const bId = b.list()[0].note_id;
  a.change(id, '甲手改');
  b.change(bId, '乙手改');
  await a.run(); await a.send(b);
  assert.equal((await b.run()).conflicts, 1);
  await b.send(a);
  assert.equal((await a.run()).conflicts, 1);
  assert.equal(a.notes.get(a.user, id)!.body, '甲手改');
  assert.equal(b.notes.get(b.user, bId)!.body, '乙手改');
  for (const m of [a, b]) {
    assert.deepEqual(m.list().map(r => r.body).sort(), ['乙手改', '甲手改']);
    await m.restart();
    assert.equal(m.sync.status().published, 0);
    assert.equal(m.sync.status().conflictTotal, 1);
  }
  a.change(id, '甲继续改');
  await a.run(); await a.send(b); await b.run();
  assert.deepEqual(b.list().map(r => r.body).sort(), ['乙手改', '甲继续改']);
});

test('撕掉后旧事件和迟到的手改都不复活，停用标志不删除别机原件，第三机先看标志', async t => {
  const a = await machine(t), b = await machine(t), c = await machine(t);
  const id = a.add('原件');
  await a.enable(); await b.enable(); await c.enable();
  await a.send(b); await b.run();
  b.change(b.list()[0].note_id, '保留乙机');
  await b.run();
  a.notes.setDeleted(a.user, { opId: randomUUID(), noteId: id, deleted: true });
  await b.send(a);
  assert.equal((await a.run()).published, 1);
  assert.equal(a.list().length, 0);
  await a.send(b); await b.run();
  assert.equal(b.list()[0].body, '保留乙机');
  await a.send(c);
  const clean = await c.run();
  assert.equal(clean.received, 0);
  assert.equal(c.list().length, 0);
  await a.restart();
  assert.equal(a.list().length, 0);
  assert.ok(a.notes.get(a.user, id)!.deleted);
});

test('第三机先见到半个删除文件只延后对应条目，两版旧稿均不落纸，其余记录正常到达', async t => {
  const a = await machine(t), c = await machine(t);
  const id = a.add('已退役的第一版');
  await a.enable(); await c.enable();
  a.change(id, '已退役的第二版');
  await a.run();
  a.notes.setDeleted(a.user, { opId: randomUUID(), noteId: id, deleted: true });
  a.add('无关的新纸');
  await a.run();
  const name = (await a.events()).find(n => n.startsWith('np1-d-'))!;
  const marker = await readFile(join(a.folder, name));
  await a.send(c, n => n !== name);
  await writeFile(join(c.folder, name), marker.subarray(0, 16));
  const partial = await c.run();
  assert.equal(partial.pending, 1);
  assert.deepEqual(c.list().map(r => r.body), ['无关的新纸']);
  await writeFile(join(c.folder, name), marker);
  await c.restart();
  assert.equal(c.sync.status().pending, 0);
  assert.deepEqual(c.list().map(r => r.body), ['无关的新纸']);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM note_revisions').get()!.n, 1);
});

test('迟到的原图按摘要补收，板内重建本机引用，标签和批注回传，原图只写一次', async t => {
  const a = await machine(t), b = await machine(t);
  const assetId = 'ai-' + sha(png);
  const file = { assetId, name: 'Private-name.png', data: png, mime: 'image/png', ext: 'png', workDate: day };
  assert.ok((await a.notes.createWallPhoto(a.user, { ...file, tags: ['水彩'], caption: '' })).created);
  const board = { v: 1, kind: 'sketch', title: '线稿', shapes: [] as any[], strokes: [], edges: [] };
  const noteId = a.add(JSON.stringify(board), 1, 'private-board', SKETCH_COLOR);
  const image = { assetId: 'private-asset', x: 70, y: 50, width: 120, height: 110, frame: '', size: 100, rot: 0,
    tapeLayout: 'top', tapeCount: 1, labelDate: day, labelText: '板内原备注' };
  await a.notes.createAsset(a.user, { ...file, assetId: image.assetId, image, noteId, opId: randomUUID() });
  board.shapes.push({ id: 'art', kind: 'image', assetId: image.assetId, x: 1, y: 1, w: 120, h: 110 });
  a.change(noteId, JSON.stringify(board));
  await a.enable(); await b.enable();
  assert.equal(a.sync.status().published, 2);
  assert.equal((await a.names()).filter(f => f.endsWith('.bin')).length, 1);
  await a.send(b, n => !n.endsWith('.bin'));
  assert.equal((await b.run()).pending, 2);
  assert.equal(b.list().length, 0);
  await a.send(b);
  const received = await b.run();
  assert.equal(received.received, 2, JSON.stringify(received));
  const row = b.list()[0], localId = JSON.parse(row.body).shapes[0].assetId;
  assert.notEqual(localId, image.assetId);
  assert.equal(b.notes.getBoardAsset(b.user, localId)?.note_id, row.note_id);
  assert.deepEqual((await b.notes.readAsset(b.user, assetId))?.data, png);
  assert.deepEqual((await b.notes.readAsset(b.user, localId))?.data, png);
  assert.equal(b.notes.getAsset(b.user, assetId)?.wall_only, 1);
  assert.equal(tagPhotos(b.notes, b.user, day, [{ id: assetId, date: day, noteId: null,
    rowVersion: 1, tags: ['水彩'], add: ['封面'], remove: ['水彩'], caption: '在乙机补充' }], true).status, 200);
  b.db.prepare('INSERT INTO note_wall_captions VALUES (?,?,?,1)').run(b.user, localId, '板图墙备注');
  assert.equal((await b.run()).published, 2);
  await b.send(a); await a.run();
  assert.equal(a.notes.getAsset(a.user, assetId)!.label_text, '在乙机补充');
  assert.equal(a.db.prepare('SELECT tag FROM note_photo_tags WHERE user_id=? AND asset_id=?').get(a.user, assetId)?.tag, '封面');
  assert.equal(a.db.prepare('SELECT caption FROM note_wall_captions WHERE user_id=? AND asset_id=?').get(a.user, image.assetId)?.caption, '板图墙备注');
  assert.equal(a.notes.getAsset(a.user, image.assetId)!.label_text, '板内原备注');
  assert.equal((await a.run()).published, 0);
  assert.equal((await a.names()).filter(f => f.endsWith('.bin')).length, 1);
});

test('同项目不同路径的对话原件、流程板、三态任务接续，人工改后停写', async t => {
  const a = await machine(t), b = await machine(t);
  const p = createWorkPaper(a.db, a.notes, a.user);
  const x = createFolderWork(a.notes, a.user), y = createFolderWork(b.notes, b.user);
  const project = sha('git.example/same-project');
  x.link('私人路径摘要甲', project);
  const topic = { title: '排版', text: '已经试过双色印刷。', diagram: ['准备', '套印', '装订'],
    tasks: [{ label: '核对小册子封面的字距', state: 'doing' as const }] };
  p.apply(day, '私人路径摘要甲', topic);
  await a.enable(); await b.enable();
  await a.send(b);
  const result = await b.run();
  assert.equal(result.received, 2, JSON.stringify(result));
  const q = createWorkPaper(b.db, b.notes, b.user);
  const { scope } = y.link('不同的乙机路径', project);
  q.apply(day, scope, { ...topic, tasks: [{ ...topic.tasks[0], state: 'done' }] });
  assert.deepEqual(q.counts(), { notes: 1, boards: 1, open: 0 });
  await b.run(); await b.send(a);
  await a.run();
  const id = a.list().find(n => n.format_version === 2)!.note_id;
  assert.match(a.notes.get(a.user, id)!.body, /☑/);
  a.change(id, task('☐ 手动修改过'));
  await a.run(); await a.send(b); await b.run();
  q.apply(day, scope, { ...topic, text: '不可以覆盖手改' });
  assert.equal(b.list().find(r => r.format_version === 2)?.body, task('☐ 手动修改过'));
  assert.equal(b.list().length, 2);
});

test('收到未动的旧星标纸不会重跑日历或知识库，允许主动整理和本机手改后正常整理', async t => {
  const a = await machine(t), b = await machine(t);
  const note = (text: string) => JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, starNote: 'abcd1234' }, images: [] });
  a.add(note('旧星标'), 2);
  await a.enable(); await b.enable();
  await a.send(b); await b.run();
  let daily = 0, stars = 0;
  const review = new NoteReview(b.db, b.notes, async ({ draft }) => {
    daily++;
    return { summary: draft, carry: '', structure: normalizeStructure({ overview: draft }, [])! };
  }, () => true);
  const kb = new KnowledgeBase(b.db, b.notes, async () => { stars++; return null; }, () => true);
  const today = () => '2026-12-03';
  await review.tick(today); await kb.tick(today);
  assert.equal(daily + stars, 0);
  assert.equal(await review.rerun(b.user, day), 'ready');
  await review.tick(today);
  assert.equal(daily, 1);
  assert.equal(review.read(b.user, day).status, 'ready');
  b.change(b.list()[0].note_id, note('新内容'));
  await review.tick(today); await kb.tick(today);
  assert.equal(daily, 2);
  assert.equal(stars, 1);
});

test('普通网址、报销凭证和行末标点能同步，隐私跳过按固定原因计数，改好后自动续传', async t => {
  const a = await machine(t), b = await machine(t);
  const safe = ['美术资料 https://example.org/art', '参考 http://example.org:80/train', '报销凭证', '申请报销凭证；',
    '光影初稿;', 'Token Plan 剩余额度', '资料 https://example.org/home/projects/notes/board/december/cards'];
  for (const text of safe) a.add(text);
  const original = a.add('一张普通的纸');
  a.add('08:00', 1, 'water-clock', WATER_COLOR);
  await a.enable(); await b.enable(); await a.send(b); await b.run();
  assert.equal(a.sync.status().issue, null);
  assert.deepEqual(a.sync.status().details, { drink: 1 });
  assert.deepEqual(b.list().map(n => n.body).sort(), [...safe, '一张普通的纸'].sort());
  for (const [body, why] of [['C:/Users/local/file', 'path'], ['http://user:pw@example.com', 'credential'],
    ['https://example.org/art 后面还有 D:/local/test', 'path'], ['https://example.org/?q=' + 'z'.repeat(40), 'credential'],
    ['登录凭证：仅为测试', 'credential'], ['token=mock', 'credential'], ['https://example.org?access_token=mock', 'credential'],
    ['用户：问题\n助手：回答', 'conversation'], ['const x = 1;', 'code']]) {
    a.change(original, body);
    const status = await a.run();
    assert.equal(status.published, 0);
    assert.equal(status.issue, 'incomplete');
    assert.deepEqual(status.details, { drink: 1, [why]: 1 }, body);
    assert.deepEqual(status.reasons, { unsupported: 1, privacy: 1 });
  }
  a.change(original, '完成报销凭证整理；');
  a.now.ms += 120_000;
  await a.sync.tick(); await a.send(b); await b.run();
  assert.equal(a.sync.status().issue, null);
  assert.equal(a.sync.status().published, 1);
  assert.ok(b.list().some(n => n.body === '完成报销凭证整理；'));
});

test('只在外机换色不改变原作者的正文来源，也不让新收到的正文混入后台整理', async t => {
  const a = await machine(t), b = await machine(t);
  const id = a.add('自己的笔记');
  await a.enable(); await b.enable(); await a.send(b); await b.run();
  const row = b.list()[0];
  const saved = b.notes.savePlacement(b.user, { noteId: row.note_id, baseRow: row.row_version,
    opId: randomUUID(), placement: { x: row.x, y: row.y, width: row.width, height: row.height, color: '#f8dce1' } });
  assert.ok(!('error' in saved));
  await b.run(); await b.send(a); assert.equal((await a.run()).received, 1);
  assert.equal(a.notes.get(a.user, id)?.color, '#f8dce1');
  assert.equal(a.notes.fromFolder!(a.user, 'note', id, 1), false);
  assert.equal(b.notes.fromFolder!(b.user, 'note', row.note_id, 1), true);
  b.change(row.note_id, '在另一台写的新正文');
  await b.run(); await b.send(a); await a.run();
  assert.equal(a.notes.fromFolder!(a.user, 'note', id, 2), true);
});

test('对话记手账跨日复用和分叉都保留订阅模型限制，不复制本机来源或新建自动跟进', async t => {
  const a = await machine(t), b = await machine(t);
  const p = createWorkPaper(a.db, a.notes, a.user);
  p.apply(day, '本机范围', { title: '美术', text: '画好了雨中的车站。', tasks: [] });
  const original = a.list()[0], next = '2026-11-29';
  const clone = await a.notes.reuse(a.user, { opId: randomUUID(), noteId: randomUUID(), sourceId: original.note_id,
    revision: original.content_rev, workDate: next, today: () => next });
  assert.ok(!('error' in clone));
  await a.enable(); await b.enable(); await a.send(b); assert.equal((await b.run()).received, 2);
  const imported = b.notes.listByDate(b.user, next)[0];
  assert.ok(!imported.source_id && b.notes.isWorkNote(b.user, imported.note_id));
  assert.equal(createFolderWork(b.notes, b.user).describe(imported.note_id), undefined);
  assert.equal((await b.run()).published, 0);
  a.change(original.note_id, task('甲的改动'));
  b.change(b.list()[0].note_id, task('乙的改动'));
  await a.run(); await b.run(); await a.send(b);
  assert.equal((await b.run()).conflicts, 1);
  assert.equal(b.list().length, 2);
  assert.ok(b.list().every(n => b.notes.isWorkNote(b.user, n.note_id)));
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM work_papers').get()!.n, 1);
});

test('当天画板满只报告 limit，不越出边界或强行覆盖，腾出空位后重试', async t => {
  const a = await machine(t), b = await machine(t);
  a.add('等到有空位再摆');
  const id = b.add(JSON.stringify({ v: 1, kind: 'sketch', shapes: [], edges: [], strokes: [] }), 1, 'full-board', SKETCH_COLOR);
  const resize = (height: number) => assert.ok('ok' in b.notes.savePlacement(b.user, { noteId: id, opId: randomUUID(),
    baseRow: b.notes.get(b.user, id)!.row_version, placement: { x: 0, y: 0, width: 980, height, color: SKETCH_COLOR } }));
  resize(20000);
  await a.enable(); await b.enable(); await a.send(b);
  const full = await b.run();
  assert.equal(full.reasons.limit, 1);
  assert.equal(full.pending, 1);
  assert.equal(b.list().length, 1);
  resize(600);
  const recovered = await b.run();
  assert.equal(recovered.received, 1);
  assert.equal(recovered.pending, 0);
  assert.ok(b.list().find(r => r.note_id !== id)!.y >= 600);
});

test('本机授权不进主机备份，断盘后同路径出现另一个空文件夹不能自动发送', async t => {
  const m = await machine(t);
  m.add('资料留在本机');
  await m.enable();
  const backup = backupNow(m.root, { kind: 'manual' });
  assert.ok(!(await readdir(backup.path, { recursive: true })).some(name => name.includes('folder-sync')));
  await rename(m.folder, join(m.tmp, '真正的同步目录'));
  await mkdir(m.folder);
  m.change(m.list()[0].note_id, '不送到空目录');
  await m.restart();
  assert.equal(m.sync.status().issue, 'folder');
  assert.deepEqual(await m.names(), []);
});

test('隐私逐项隔离，目录不接受用户库、别名、链接、硬链接、半写文件或越界引用', async t => {
  const a = await machine(t), b = await machine(t);
  const enable = (folder: string) => a.sync.control({ action: 'enable', folder, confirm: true });
  assert.equal(await a.sync.control({ action: 'enable', folder: a.folder }), 400);
  assert.equal(await enable(a.root), 400);
  assert.equal(await enable(a.tmp), 400);
  assert.equal(await enable('..'), 400);
  const alias = join(a.tmp, 'alias');
  await symlink(a.folder, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await enable(alias), 400);
  await mkdir(join(a.tmp, 'other'));
  await writeFile(join(a.tmp, 'other', 'my-notes.txt'), 'private');
  assert.equal(await enable(join(a.tmp, 'other')), 400);
  a.add('普通手账');
  for (const text of ['Bearer mytoken', 'secret=sample', 'C:\\users\\fake\\repo', '/home/user/repo',
    'const x = 1;', 'user: 原始对话\nassistant: 原始对话', 'ghp_fakeapikey', 'sk-proj-abc', 'https://' + 'user:pw' + '@host.example'])
    a.add(task(text), 2);
  a.add('09:30', 1, 'water-clock', WATER_COLOR);
  await a.enable(); await b.enable();
  assert.equal(a.sync.status().reasons.privacy, 9);
  assert.equal(a.sync.status().reasons.unsupported, 1);
  assert.equal(a.sync.status().published, 1);
  const name = (await a.events())[0];
  const raw = await readFile(join(a.folder, name), 'utf8');
  for (const denied of [a.user, a.root, '原始对话', 'private', 'token', 'salt', 'row_version', 'placement'])
    assert.equal(raw.includes(denied), false);
  const bogus = JSON.parse(raw);
  bogus.value.content.body = 'malicious';
  bogus.value.content.path = '../../out';
  const forged = JSON.stringify(bogus);
  const file = (hash: string) => join(b.folder, 'np1-e-' + hash + '-1111111111111111.json');
  await writeFile(file(sha(forged)), forged);
  await writeFile(join(b.folder, name), '{');
  const sensitive = join(b.tmp, 'original.txt');
  await writeFile(sensitive, raw);
  await link(sensitive, file(sha(raw)));
  await writeFile(join(b.folder, 'go.cmd'), 'this must not run');
  const status = await b.run();
  assert.ok(status.invalid >= 3);
  assert.equal(status.received, 0);
  assert.equal(b.list().length, 0);
  assert.equal(await readFile(sensitive, 'utf8'), raw);
  await copyFile(join(a.folder, name), join(b.folder, name.replace('.json', ' (1).json')));
  assert.equal((await b.run()).received, 1);
  assert.equal(b.list()[0].body, '普通手账');
  assert.equal(await readFile(join(b.folder, name), 'utf8'), '{');
});
