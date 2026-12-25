import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs, { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { openFirstPage } from '../src/first-page.ts';
import { createFolderContent, type FolderRef } from '../src/folder-content.ts';
import { verifyFolderImage } from '../src/folder-images.ts';
import { NOTE_COLORS, NoteStore, SKETCH_COLOR, WATER_COLOR } from '../src/notes.ts';
import { listWallPhotos, saveWallCaption, tagPhoto } from '../src/photo-wall.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkPaper } from '../src/work-paper.ts';

const date = '2026-11-18';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const hash = createHash('sha256').update(png).digest('hex');
const ref = (kind: FolderRef['kind'], id = 'fs-' + randomUUID()) => ({ kind, id });
const v2 = (text: string, marks = {}) => JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, ...marks }, images: [] });
const body = (shapes: object[], edges: object[] = []) => JSON.stringify({
  kind: 'sketch', v: 1, title: '手绘车票', canvasHeight: 684, shapes, edges, strokes: [
    { id: 'line', color: '#ffeedd', preset: 'pen-marker', points: [[80, 60, .2], [87, 65, .8]] },
  ],
});
const picture = { id: 'ticket', kind: 'image', assetId: 'ticket-source', x: 22, y: 84, w: 210, h: 140 };

function fixture(t: TestContext, user: string) {
  const root = mkdtempSync(join(tmpdir(), 'doubear-folder-content-'));
  const store = new DouBearStore(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const notes = new NoteStore(store.db, store.noteAssetsDir), content = createFolderContent(notes, user);
  const live = (target: FolderRef) => {
    const item = content.read(target);
    assert.equal(item.state, 'live');
    return item;
  };
  const add = async (assetId: string, noteId: string | null = null, data = png) => {
    await notes.createAsset(user, { opId: randomUUID(), assetId, noteId, workDate: date, data,
      name: 'sensitive-source.png', mime: 'image/png', ext: 'png', image: {
        assetId, labelText: '原图批注', labelDate: date, width: 240, height: 150, frame: 'pink-tape',
        x: 959, y: 651, size: 80, rot: 10, tapeLayout: 'sides', tapeCount: 2,
      } });
    const row = notes.getAsset(user, assetId)!;
    assert.equal(tagPhoto(notes, row, '车票', 'add').status, 200);
  };
  const create = (body: string, formatVersion = 1, color: string = NOTE_COLORS[0], noteId = randomUUID() as string) => {
    const res = notes.create(user, { opId: randomUUID(), noteId, workDate: date, body, formatVersion,
      placement: { x: 740, y: 820, color } });
    assert.ok(!('error' in res) && res.created);
    return ref('note', noteId);
  };
  return { user, root, notes, store, ...content, live, add, create };
}

test('文件夹原件：跨账号新旧格式、任务与签名保留，本地摆放和历史修订独立，删除后拒绝旧版', t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const text = '❖车站\n☐ 购票\n◐ 安检\n☑ 乘车';
  const marks = { hl: { 1: [[2, 4]] }, fold: [0], pri: [2], star: { 2: 'save' }, starNote: 'ab123', copySign: '票', skipReview: true };
  const source = a.create('第一版'), target = ref('note');
  const one = a.live(source);
  assert.deepEqual(a.validate(one.content), []);
  b.apply(target, one.content, one.blobs);
  assert.deepEqual(b.live(target).content, one.content);
  assert.equal(b.notes.get(a.user, target.id), null);
  const local = b.notes.get(b.user, target.id)!;
  assert.notEqual(local.x, 740);
  assert.notEqual(local.y, 820);
  const next = { ...one.content, body: v2(text, marks), format: 2 as const, color: NOTE_COLORS[3] };
  b.apply(target, next, one.blobs);
  b.apply(target, next, one.blobs);
  const changed = b.notes.get(b.user, target.id)!;
  assert.deepEqual([changed.body, changed.color, changed.x, changed.y, changed.content_rev],
    [v2(text, marks), NOTE_COLORS[3], local.x, local.y, 2]);
  assert.equal(b.notes.revision(b.user, target.id, 1)?.body, '第一版');
  assert.throws(() => b.apply(target, one.content, one.blobs));
  b.notes.setDeleted(b.user, { noteId: target.id, opId: randomUUID(), deleted: true });
  assert.throws(() => b.apply(target, next, one.blobs));
  assert.equal(b.read(target).state, 'deleted');
  assert.ok(b.list().some(r => r.id === target.id));
});

test('文件夹原件：对话记手账新建两张原生纸并保留 wj- 同号回执，空白手改仍能同步', t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  createWorkPaper(a.store.db, a.notes, a.user).apply(date, 'local-only', {
    title: '铁路', text: '已规划。', tasks: [{ label: '核对路线', state: 'doing' }], diagram: ['购票', '安检', '发车'],
  });
  assert.equal(a.list().length, 2);
  for (const source of a.list()) {
    const item = a.live(source), target = ref('note', 'wj-' + randomUUID());
    b.apply(target, item.content, item.blobs);
    assert.deepEqual(b.live(target).content, item.content);
    assert.ok(b.notes.getOp(b.user, target.id));
  }
  const elsewhere = a.create('');
  assert.equal(a.read(elsewhere).state, 'live');
  const hidden = v2('可见文字').replace('"text":', '"text":"不应随附","text":');
  const clean = a.live(a.create(hidden, 2)).content;
  assert.equal(clean.kind, 'note');
  assert.equal(clean.body, v2('可见文字'));
  assert.throws(() => a.validate({ ...clean, body: hidden }));
  for (const ref of [a.create('08:33', 1, WATER_COLOR), a.create(v2('复印', { autoCarry: true }), 2),
    a.create(v2('无效签', { html: '<b>' }), 2)]) assert.equal(a.read(ref).state, 'unsupported');
});

test('文件夹原件：只跳过未动的首日引导，编辑后发给另一台仍可继续写', t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const owner = a.store.createUser('首次打开', 'test', 'test').id;
  const adapter = createFolderContent(a.notes, owner);
  assert.equal(openFirstPage(a.notes, owner, date, { width: 940, height: 700, planeX: 650, language: 'zh-CN' }), true);
  const batch = adapter.list();
  assert.equal(batch.length, 3);
  assert.ok(batch.every(ref => adapter.read(ref).state === 'unsupported'));
  const board = a.notes.listByDate(owner, date).find(n => n.color === SKETCH_COLOR)!;
  const data = JSON.parse(board.body);
  data.shapes[0].text = '记录下第一件事';
  a.notes.saveBody(owner, { opId: randomUUID(), noteId: board.note_id, baseRev: 1, body: JSON.stringify(data), formatVersion: 1 });
  const edited = adapter.read(ref('note', board.note_id)), target = ref('note');
  assert.equal(edited.state, 'live');
  b.apply(target, edited.content, edited.blobs);
  assert.deepEqual(b.live(target).content, edited.content);
});

test('文件夹原件：板内同图多次引用只传一份，两层批注、标签、线条和可编辑图片归属保持', async t => {
  const a = fixture(t, 'alice'), b = fixture(t, 'bob');
  const target = ref('note'), source = a.create(body([]), 1, SKETCH_COLOR);
  await a.add(picture.assetId, source.id);
  const sheet = body([picture, { ...picture, id: 'copy', y: 290 },
    { id: 'dot', kind: 'sticker', art: 'ink', x: 33, y: 20, w: 42, h: 32, weight: 0, rim: '#ffffff', seed: 1 }],
    [{ id: 'arrow', fromId: picture.id, toId: 'dot', label: '标记', color: '#ffeedd' }]);
  a.notes.saveBody(a.user, { opId: randomUUID(), noteId: source.id, baseRev: 1, body: sheet, formatVersion: 1 });
  const edit = (text: string, version: number) => saveWallCaption(a.notes, a.user, date, {
    assetId: picture.assetId, workDate: date, noteId: source.id, baseRow: 1, captionVersion: version,
    labelText: text, expectedOwnerId: a.user, scope: 'wall',
  });
  assert.equal(edit('只在墙上写\n到站', 0).status, 200);
  assert.equal(a.list().length, 1);
  const first = a.live(source);
  assert.doesNotMatch(JSON.stringify(first.content), /sensitive-source|ticket-source|alice/);
  assert.deepEqual(a.validate(first.content), [hash]);
  b.apply(target, first.content, first.blobs);
  const local = b.notes.get(b.user, target.id)!;
  const shapes = JSON.parse(local.body).shapes;
  assert.equal(shapes[0].assetId, shapes[1].assetId);
  assert.notEqual(shapes[0].assetId, picture.assetId);
  const asset = b.notes.getAsset(b.user, shapes[0].assetId)!;
  assert.deepEqual([asset.note_id, asset.label_text, asset.wall_only], [target.id, '原图批注', 0]);
  assert.deepEqual((await b.notes.readAsset(b.user, asset.asset_id))?.data, png);
  assert.deepEqual(b.live(target).content, first.content);
  const wall = async () => ((await listWallPhotos(b.notes, b.user, date, new URLSearchParams())).body as any).items[0];
  assert.equal((await wall()).labelText, '只在墙上写\n到站');
  assert.equal(edit('', 1).status, 200);
  const next = a.live(source);
  b.apply(target, next.content, next.blobs);
  assert.equal((await wall()).labelText, '');
  assert.equal(b.notes.get(b.user, target.id)?.content_rev, local.content_rev);
  assert.equal(b.notes.listAssetsByDate(b.user, date, true).length, 1);
  assert.deepEqual(b.live(target).content, next.content);
});

test('文件夹原件：同图独立相纸与墙归档分别接收，标签批注可改，绝不回写原文件或混入画板', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const archive = ref('photo', 'ai-' + hash), paper = ref('photo');
  await a.notes.createWallPhoto(a.user, { assetId: archive.id, name: 'generated.png', data: png, mime: 'image/png',
    ext: 'png', workDate: date, tags: ['Codex'], caption: '车站' });
  await a.add(paper.id);
  const raw = a.live(archive);
  assert.throws(() => b.apply(ref('photo', 'ai-' + '0'.repeat(64)), raw.content, raw.blobs));
  b.apply(archive, raw.content, raw.blobs);
  assert.deepEqual(b.notes.historyDates(b.user), []);
  assert.equal(b.notes.getBoardAsset(b.user, archive.id), null);
  assert.deepEqual(b.live(archive).content, raw.content);
  assert.equal(raw.content.kind, 'photo');
  const edited = { ...raw.content, image: { ...raw.content.image, tags: ['改签'], labelText: '上海\n出站' } };
  b.apply(archive, edited, raw.blobs);
  assert.deepEqual(b.live(archive).content, edited);
  const item = a.live(paper), target = ref('photo');
  b.apply(target, item.content, item.blobs);
  const row = b.notes.getBoardAsset(b.user, target.id)!;
  assert.notEqual(row.x, 959);
  assert.deepEqual(b.live(target).content, item.content);
  assert.deepEqual((await b.notes.readAsset(b.user, target.id))?.data, png);
  b.notes.setAssetDeleted(b.user, { opId: randomUUID(), assetId: target.id, deleted: true });
  assert.equal(b.read(target).state, 'deleted');
  assert.throws(() => b.apply(target, item.content, item.blobs));
});

test('文件夹原件：拒绝跨路径、文件碰撞、链接、伪造图片与摘要，任何失败都不落相纸记录', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const source = ref('photo'), target = ref('photo');
  await a.add(source.id);
  const item = a.live(source);
  const bytes = item.blobs;
  const apply = () => b.apply(target, item.content, bytes);
  assert.throws(() => b.apply(ref('photo', '../outside'), item.content, bytes));
  assert.throws(() => b.apply(target, item.content, new Map([[hash, Buffer.from('not an image')]])));
  const dir = join(b.store.noteAssetsDir, b.user);
  mkdirSync(dir);
  const file = join(dir, target.id + '.png');
  writeFileSync(file, '本机已有文件');
  assert.throws(apply);
  assert.equal(readFileSync(file, 'utf8'), '本机已有文件');
  assert.deepEqual(b.list(), []);
  const c = fixture(t, 'c');
  symlinkSync(dir, join(c.store.noteAssetsDir, c.user), 'junction');
  assert.throws(() => c.apply(ref('photo'), item.content, bytes));
  assert.equal(readdirSync(dir).length, 1);
  const localPath = a.notes.assetPath(a.notes.getAsset(a.user, source.id)!)!;
  linkSync(localPath, join(a.root, 'outside'));
  assert.throws(() => item.blobs);
  assert.equal(a.read(source).state, 'unsupported');
});

test('文件夹原件：半写临时文件不占原名，同号归档只接回未提交的完整原图，不清理来源不明的文件', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), c = fixture(t, 'c');
  const refA = ref('photo', 'ai-' + hash);
  await a.notes.createWallPhoto(a.user, { assetId: refA.id, name: 'image.png', data: png, mime: 'image/png',
    ext: 'png', workDate: date, tags: [], caption: '' });
  const source = a.live(refA);
  const dir = join(b.store.noteAssetsDir, b.user), name = refA.id + '.png';
  mkdirSync(dir);
  const interrupted = '.np-' + randomUUID() + '.tmp';
  writeFileSync(join(dir, interrupted), png.subarray(0, 8));
  assert.throws(() => b.notes.tx(() => {
    b.apply(refA, source.content, source.blobs);
    throw Error('模拟安装后、外层提交前失败');
  }), /模拟安装后/);
  assert.equal(b.read(refA).state, 'missing');
  assert.deepEqual(readFileSync(join(dir, name)), png);
  b.apply(refA, source.content, source.blobs);
  assert.deepEqual(b.live(refA).content, source.content);
  assert.deepEqual(readdirSync(dir).sort(), [interrupted, name]);
  const elsewhere = join(c.store.noteAssetsDir, c.user);
  mkdirSync(elsewhere);
  const changed = Buffer.from(png);
  changed[34] ^= 1;
  writeFileSync(join(elsewhere, name), changed);
  assert.throws(() => c.apply(refA, source.content, source.blobs));
  assert.deepEqual(readdirSync(elsewhere), [name]);
  assert.deepEqual(readFileSync(join(elsewhere, name)), changed);
  assert.equal(c.read(refA).state, 'missing');
});

test('文件夹原件：伪造样式、未知键、未绑定附件、自定义贴纸和自动接力整张拒收', t => {
  const a = fixture(t, 'a');
  const card = { kind: 'note', date, body: body([]), format: 1, color: SKETCH_COLOR, images: [] };
  assert.deepEqual(a.validate(card), []);
  for (const edit of [
    { extra: true }, { body: body([picture]) }, { body: body([{ ...picture, assetId: '../outside' }]) },
    { body: body([{ ...picture, src: 'file:///x' }]) }, { body: body([{ ...picture, kind: 'text', fill: 'url(x)' }]) },
    { body: body([{ kind: 'sticker', id: 'i', art: 'u-' + randomUUID(), x: 0, y: 0, w: 10, h: 10, weight: 0, rim: '#dddddd', seed: 1 }]) },
    { body: JSON.stringify({ ...JSON.parse(card.body), autoCarry: true }) }, { date: '2026-02-29' },
  ]) assert.throws(() => a.validate({ ...card, ...edit }));
});

function chunk(type: string, value: string | Buffer) {
  const info = Buffer.concat([Buffer.from(type), Buffer.from(value)]), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(info.length - 4);
  crc.writeUInt32BE(crc32(info));
  return Buffer.concat([size, info, crc]);
}
const withChunks = (...chunks: Buffer[]) => Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]);
const exif = Buffer.from('49492a0008000000000000000000', 'hex');
// 模拟不透明的 JUMBF 内容，只检验传输保真，不判断来源声明真伪。
const jumb = Buffer.from('\0\0\0\0jumb\0\0\0\0jumd\0c2pa\0example');
jumb.writeUInt32BE(jumb.length);
jumb.writeUInt32BE(jumb.length - 8, 8);
function segment(marker: number, bytes: Buffer) {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([header, bytes]);
}
// 单像素灰度 JPEG，包含 APP11、EXIF、注释和完整的量化表、帧、霍夫曼表、扫描段。
const app11 = segment(0xeb, Buffer.concat([Buffer.from([0x4a, 0x50, 0, 1, 0, 0, 0, 1]), jumb]));
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app11,
  segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exif])), segment(0xfe, Buffer.from('prompt: example')),
  segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
  segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
  segment(0xc4, Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(16), Buffer.from([16, 1]), Buffer.alloc(16)])),
  segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x3f, 0xff, 0xd9])]);

test('私人目录原件跨库往返保留 PNG caBX、ICC、文字、EXIF 和 JPEG APP11 的全部字节', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const profile = Buffer.alloc(288 * 1024);
  profile.writeUInt32BE(profile.length);
  profile.write('acsp', 36);
  profile.write('token=local-example', 128);
  const embedded = withChunks(chunk('caBX', jumb), chunk('eXIf', exif),
    chunk('iCCP', Buffer.concat([Buffer.from('sRGB\0\0'), deflateSync(profile)])),
    chunk('tEXt', 'Prompt\0a picture'), chunk('iTXt', 'Comment\0\0\0zh-CN\0注释\0生成说明'),
    chunk('zTXt', Buffer.concat([Buffer.from('notes\0\0'), deflateSync('token=local-example')])));
  for (const [mime, ext, data] of [['image/png', 'png', embedded], ['image/jpeg', 'jpg', jpeg]] as const) {
    const digest = createHash('sha256').update(data).digest('hex');
    const archive = ref('photo', 'ai-' + digest);
    await a.notes.createWallPhoto(a.user, { assetId: archive.id, name: 'source.' + ext, workDate: date,
      mime, ext, data, tags: ['车票'], caption: '车站' });
    const src = a.live(archive);
    assert.doesNotMatch(JSON.stringify(src.content), /prompt|token|生成说明|source\./i);
    assert.deepEqual([...src.blobs.keys()], [digest]);
    b.apply(archive, src.content, src.blobs);
    const received = b.live(archive);
    assert.deepEqual((await b.notes.readAsset(b.user, archive.id))?.data, data);
    assert.deepEqual(received.blobs.get(digest), data);
    a.apply(archive, received.content, received.blobs);
    assert.deepEqual((await a.notes.readAsset(a.user, archive.id))?.data, data);
  }
});

test('原件须有完整图片容器，拒绝独立文件、截断、越界、坏校验、假关键块和尾随载荷', () => {
  const badCrc = withChunks(chunk('caBX', jumb));
  badCrc[41] ^= 1;
  const tooBig = Buffer.from(png.subarray(16, 29));
  tooBig.writeUInt32BE(16385);
  const badLength = Buffer.from(jpeg);
  badLength.writeUInt16BE(65535, 4);
  const idat = png.subarray(41, png.length - 16);
  const withPixels = (...parts: Buffer[]) => Buffer.concat([png.subarray(0, 33), ...parts, png.subarray(-12)]);
  const splitPixels = withPixels(chunk('IDAT', idat.subarray(0, 1)), chunk('IDAT', idat.subarray(1)));
  assert.equal(verifyFolderImage(splitPixels, 'image/png').ext, 'png');
  for (const data of [Buffer.from('token=local-example'), Buffer.from('sample.log'), jumb, jpeg,
    badCrc, withChunks(chunk('IHDR', png.subarray(16, 29))), withChunks(chunk('FAKE', 'abc')),
    withChunks(chunk('iCCP', 'profile\0\0invalid')), png.subarray(0, 8),
    Buffer.concat([png.subarray(0, 8), chunk('IHDR', tooBig), png.subarray(33)]),
    withPixels(chunk('caBX', jumb)), withPixels(chunk('IDAT', 'not an image')),
    withPixels(chunk('IDAT', idat), chunk('caBX', jumb), chunk('IDAT', idat))]) {
    assert.throws(() => verifyFolderImage(data, 'image/png'));
  }
  for (const data of [badLength, jpeg.subarray(0, -2), Buffer.concat([jpeg.subarray(0, 2), app11, jpeg.subarray(-2)])])
    assert.throws(() => verifyFolderImage(data, 'image/jpeg'));
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const commented = Buffer.concat([gif.subarray(0, -1), Buffer.from([0x21, 0xfe, 1, 66, 0, 59])]);
  assert.equal(verifyFolderImage(commented, 'image/gif').ext, 'gif');
  assert.throws(() => verifyFolderImage(commented.subarray(0, -2), 'image/gif'));
  const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const tagged = Buffer.concat([webp, Buffer.from('XMP '), Buffer.from([4, 0, 0, 0]), Buffer.from('test')]);
  tagged.writeUInt32LE(tagged.length - 8, 4);
  assert.equal(verifyFolderImage(tagged, 'image/webp').ext, 'webp');
  for (const [mime, data] of [['image/png', png], ['image/jpeg', jpeg], ['image/gif', gif], ['image/webp', webp]] as const)
    assert.throws(() => verifyFolderImage(Buffer.concat([data, Buffer.from('extra')]), mime));
});

test('仅缓存稳定原件的格式错误，临时读取失败重试，修复或变更后重新核验', async t => {
  const a = fixture(t, 'a'), source = ref('photo');
  const broken = Buffer.from(png);
  broken[45] ^= 1;
  await a.add(source.id, null, broken);
  const path = a.notes.assetPath(a.notes.getAsset(a.user, source.id)!)!;
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (fd: number) => {
    if (++reads === 1) throw Object.assign(new Error('模拟暂时不可读'), { code: 'EBUSY' });
    const bytes = read(fd);
    return reads === 2 ? bytes.subarray(0, -1) : bytes;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (let n = 0; n < 6; n++) assert.deepEqual(a.read(source), { state: 'unsupported', detail: 'image' });
  assert.equal(reads, 3);
  writeFileSync(path, png);
  fs.utimesSync(path, 1000, 1000);
  const item = a.live(source);
  assert.equal(a.live(source).state, 'live');
  assert.equal(reads, 4);
  assert.deepEqual(item.blobs.get(hash), png);
  assert.equal(reads, 5);
  writeFileSync(path, broken);
  fs.utimesSync(path, 2000, 2000);
  assert.throws(() => item.blobs);
  assert.equal(a.read(source).state, 'unsupported');
  assert.equal(reads, 6);
});
