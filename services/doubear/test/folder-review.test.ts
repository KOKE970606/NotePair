import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFolderSync } from '../src/folder-sync.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';

const day = '2026-11-28', today = () => '2026-12-03';

// 两个独立资料库共用一个临时交换目录，走实际收发和版本登记，不连接网盘或模型。
async function pair(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'np-folder-review-')));
  const folder = join(root, 'exchange');
  await mkdir(folder);
  const stores: DouBearStore[] = [];
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function machine(user: string) {
    const dir = join(root, user), store = new DouBearStore(dir);
    stores.push(store);
    const notes = new NoteStore(store.db, store.noteAssetsDir);
    const sync = createFolderSync({ root: dir, notes, user });
    assert.equal(await sync.control({ action: 'enable', folder, confirm: true }), 200);
    await sync.tick();
    function write(body: string, noteId = randomUUID() as string) {
      const current = notes.get(user, noteId);
      const input = { opId: randomUUID(), noteId, body, formatVersion: 1 };
      const result = current ? notes.saveBody(user, { ...input, baseRev: current.content_rev })
        : notes.create(user, { ...input, workDate: day, placement: {} });
      assert.ok(!('error' in result));
      return noteId;
    }
    return { notes, sync, write };
  }
  const a = await machine('alice'), b = await machine('bob');
  async function send(count = 1) {
    await a.sync.tick(true);
    await b.sync.tick(true);
    assert.equal(b.sync.status().received, count);
  }
  return { a, b, send };
}

test('实收历史贴只有手动整理成功后才随远端更新，清空正文后不再送模型', async t => {
  const { a, b, send } = await pair(t);
  const id = a.write('原稿');
  await send();
  const drafts: string[] = [];
  const review = new NoteReview(b.notes.db, b.notes, async ({ draft }) => {
    drafts.push(draft);
    return drafts.length === 1 ? null : { summary: draft, carry: '' };
  }, () => true);
  await review.tick(today);
  assert.deepEqual(drafts, []);
  assert.equal(await review.rerun('bob', day), 'failed');
  await review.tick(today);
  assert.deepEqual(drafts, ['原稿']);
  assert.equal(await review.rerun('bob', day), 'ready');
  a.write('更新稿', id);
  await send();
  await review.tick(today);
  await review.tick(today);
  assert.equal(review.read('bob', day).result?.summary, '更新稿');
  a.write('', id);
  await send();
  await review.tick(today);
  assert.deepEqual(review.read('bob', day), { status: 'pending', empty: true });
  assert.deepEqual(drafts, ['原稿', '原稿', '更新稿']);
});

test('混合日期更新失败后重启重试，保留已整理的实收贴，排除同日新收到的其他贴', async t => {
  const { a, b, send } = await pair(t);
  const id = a.write('外机旧稿');
  b.write('本机记录');
  await send();
  let now = Date.parse(today()), fail = false;
  const drafts: string[][] = [];
  const start = () => new NoteReview(b.notes.db, b.notes, async ({ draft }) => {
    drafts.push(draft.split('\n\n').sort());
    return fail ? null : { summary: draft, carry: '' };
  }, () => true, () => now);
  let review = start();
  await review.tick(today);
  assert.deepEqual(drafts, [['本机记录']]);
  assert.equal(await review.rerun('bob', day), 'ready');
  a.write('外机新稿', id);
  a.write('未整理过的另一张');
  await send(2);
  fail = true;
  await review.tick(today);
  assert.equal(review.read('bob', day).attempts, 1);
  fail = false;
  review = start();
  await review.tick(today);
  assert.equal(drafts.length, 3);
  now += 60_000;
  await review.tick(today);
  await review.tick(today);
  const expected = ['本机记录', '外机新稿'].sort();
  assert.deepEqual(drafts.slice(2), [expected, expected]);
  assert.deepEqual(review.read('bob', day).sources?.notes.map(n => n.text).sort(), expected);
});

test('本机补写时继续纳入已整理的实收相纸，保留同日另一张新相纸的隐私', async t => {
  const { a, b, send } = await pair(t);
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  async function addPhoto(labelText: string) {
    const assetId = randomUUID();
    const image = { assetId, x: 60, y: 60, width: 120, height: 110, frame: '', size: 100, rot: 0,
      tapeLayout: 'top', tapeCount: 1, labelDate: day, labelText };
    await a.notes.createAsset('alice', { assetId, image, workDate: day, name: 'sample.png', data,
      mime: 'image/png', ext: 'png', noteId: null, opId: randomUUID() });
  }
  await addPhoto('手动整理的相纸');
  await send();
  const captions: string[][] = [];
  const review = new NoteReview(b.notes.db, b.notes, async ({ draft, images = [] }) => {
    captions.push(images.map(image => image.note));
    return { summary: draft || '相纸', carry: '' };
  }, () => true);
  await review.tick(today);
  assert.deepEqual(captions, []);
  assert.equal(await review.rerun('bob', day), 'ready');
  await addPhoto('新到的相纸');
  await send();
  b.write('本机补写');
  await review.tick(today);
  await review.tick(today);
  assert.deepEqual(captions, [['手动整理的相纸'], ['手动整理的相纸']]);
  assert.equal(review.read('bob', day).result?.summary, '本机补写');
});
