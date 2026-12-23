import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupNow, verifyBackupPhotos } from '../src/backup.ts';
import { EventLog } from '../src/events.ts';
import { NoteReview } from '../src/note-review.ts';
import { createNotesApi, NoteStore } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';

const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const assetId = 'ai-' + createHash('sha256').update(data).digest('hex');
const user = { id: 'alice', name: 'Alice' }, date = '2026-10-03', today = '2026-11-02';
const sample = { assetId, name: '画.png', data, ext: 'png', mime: 'image/png', workDate: date,
  caption: '清晨的海边', tags: ['海边', '水彩'] };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-wall-archive-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const store = new NoteStore(db.db, db.noteAssetsDir);
  const api = createNotesApi({ store, log: new EventLog(root), now: () => new Date(today + 'T03:00Z'),
    previewSketch: async () => assert.fail('照片墙不调用草图模型') });
  const request = (route: string, params = {}, body?: unknown) => api.handle({
    path: '/api/notes/' + route, method: body ? 'POST' : 'GET', query: new URLSearchParams(params), body, user,
  });
  return { root, db, store, request };
}

test('归档按原日期和标签上墙，备份保留副本，不创建历史手账、月历、每日整理或操作记录', async t => {
  const { root, db, store, request } = await fixture(t);
  assert.equal((await store.createWallPhoto(user.id, sample)).created, true);
  const photo = (await request('photos', { date, tag: '水彩' })).body as any;
  assert.equal(photo.items.length, 1);
  const item = photo.items[0];
  assert.equal(item.workDate, date);
  assert.equal(item.labelDate, date);
  assert.equal(item.labelText, sample.caption);
  assert.deepEqual(item.tags, [...sample.tags].sort());
  assert.deepEqual((await request('photos/image', { id: assetId, date, rowVersion: '1', expectedOwnerId: user.id })).file?.data, data);
  assert.equal(await store.readAsset('bob', assetId), null);
  assert.deepEqual(store.historyDates(user.id), []);
  assert.deepEqual(((await request('day', { date })).body as any).assets, []);
  assert.deepEqual(((await request('month', { month: date.slice(0, 7) })).body as any).days, []);
  assert.equal(db.db.prepare('SELECT 1 FROM note_ops').get(), undefined);
  const review = new NoteReview(db.db, store, async () => assert.fail('不该传给每日整理'), () => true);
  assert.equal((await review.preview(user.id, date, () => date)).status, 'empty');
  await review.tick(() => today);
  assert.equal(db.db.prepare('SELECT 1 FROM note_daily_reviews').get(), undefined);

  const backup = backupNow(root, { kind: 'manual' }).path;
  const copy = new DouBearStore(backup);
  try {
    verifyBackupPhotos(backup, copy.db);
    const restored = new NoteStore(copy.db, copy.noteAssetsDir);
    assert.equal(restored.getAsset(user.id, assetId)?.wall_only, 1);
    assert.deepEqual((await restored.readAsset(user.id, assetId))?.data, data);
  } finally { copy.close(); }
});

test('同图跨日手贴与归档合并展示，按日改签不串日，多来源均不可从墙上撕掉', async t => {
  const { store, request } = await fixture(t);
  await store.createWallPhoto(user.id, sample);
  const manual = 'photo-manual';
  assert.equal((await request('asset/create', {}, {
    assetId: manual, opId: 'upload-manual', workDate: today, name: '手贴.png', mime: sample.mime, data,
  })).status, 200);
  const list = async (scope: 'wall' | 'all', day?: string) =>
    ((await request('photos', { scope, ...(day && { date: day }) })).body as any).items;
  const wall = await list('wall');
  assert.equal(wall.length, 1);
  assert.deepEqual([wall[0].assetId, wall[0].copies, wall[0].protected, wall[0].tags],
    [manual, 2, true, [...sample.tags].sort()]);
  const ref = { scope: 'wall', expectedOwnerId: user.id, baseRow: 1 };
  assert.equal((await request('photos/tag', {}, { ...ref, assetId, date, action: 'add', tag: '仅归档日' })).status, 200);
  assert.deepEqual((await list('wall', today))[0].tags, []);
  assert.deepEqual((await list('all')).map((row: any) => [row.assetId, row.workDate, row.tags]),
    [[manual, today, []], [assetId, date, [...sample.tags, '仅归档日'].sort()]]);
  for (const [id, day] of [[manual, today], [assetId, date]]) {
    const row = (await list('wall', day))[0];
    assert.deepEqual([row.assetId, row.copies, row.protected], [id, 1, true]);
    assert.equal((await request('photos/purge', {}, { ...ref, assetId: id, date: day })).status, 409);
  }
  assert.deepEqual((await list('all')).map((row: any) => row.assetId), [manual, assetId]);
  assert.deepEqual(store.listAssetsByDate(user.id, date), []);
  assert.deepEqual(store.listAssetsByDate(user.id, today).map(row => row.asset_id), [manual]);
});

test('重复入墙保留修改过的标签，旧的画板入口不能认领，撕掉后不复活', async t => {
  const { store, request } = await fixture(t);
  const results = await Promise.all([store.createWallPhoto(user.id, sample), store.createWallPhoto(user.id, sample)]);
  assert.equal(results.filter(r => r.created).length, 1);
  assert.equal((await request('photos/tag', {}, { assetId, tag: '海边', action: 'remove' })).status, 200);
  assert.equal((await store.createWallPhoto(user.id, { ...sample, workDate: today })).created, false);
  assert.equal(((await request('photos', { tag: '海边' })).body as any).items.length, 0);
  assert.equal((await request('asset/delete', {}, { opId: 'delete-pic', assetId })).status, 404);
  assert.deepEqual(store.create(user.id, { noteId: 'note-old-1', workDate: date, opId: 'create-note',
    body: '', formatVersion: 2, placement: {}, imageAssetIds: [assetId] }), { error: 'images' });
  const { inspection } = (await request('photos', { date, assetId })).body as any;
  assert.equal((await request('photos/purge-confirmed', {}, {
    expectedOwnerId: user.id, workDate: date, assetId, inspection, baseRow: 1,
  })).status, 200);
  assert.equal((await store.createWallPhoto(user.id, sample)).created, false);
  assert.equal(store.getAsset(user.id, assetId)?.purged, 1);
  assert.equal(await store.readAsset(user.id, assetId), null);
  assert.deepEqual(store.deletionsByDate(user.id, date).assets, []);
});

test('归档拒绝非法数据，标签写入失败不留下图片、记录或半套标签', async t => {
  const { db, store } = await fixture(t);
  for (const patch of [{ workDate: '2026-02-29' }, { tags: [''] }, { tags: ['重复', '重复'] },
    { caption: '<img>' }, { name: '../图.png' }, { assetId: 'ai-' + '0'.repeat(64) }]) {
    await assert.rejects(store.createWallPhoto(user.id, { ...sample, ...patch }), /信息无效/);
  }
  db.db.exec(`CREATE TRIGGER fail_second_tag BEFORE INSERT ON note_photo_tags WHEN NEW.tag = '水彩'
    BEGIN SELECT RAISE(ABORT, '标签写入失败'); END`);
  await assert.rejects(store.createWallPhoto(user.id, sample), /标签写入失败/);
  assert.equal(store.getAsset(user.id, assetId), null);
  assert.equal(db.db.prepare('SELECT 1 FROM note_photo_tags').get(), undefined);
  assert.deepEqual(await readdir(join(db.noteAssetsDir, user.id)), []);
});

test('旧库升级保留普通相纸，公开上传接口不能指定只入墙', async t => {
  const { root, db, request } = await fixture(t);
  const ordinary = 'photo-manual';
  const upload = await request('asset/create', {}, { ...sample, assetId: ordinary, opId: 'op-normal',
    wall_only: 1, tags: ['忽略'], labelText: '手贴' });
  assert.equal(upload.status, 200);
  assert.equal(db.db.prepare('SELECT wall_only FROM note_assets').get()?.wall_only, 0);
  assert.equal(db.db.prepare('SELECT 1 FROM note_photo_tags').get(), undefined);
  db.db.exec('ALTER TABLE note_assets DROP COLUMN wall_only');
  const upgraded = new DouBearStore(root);
  try {
    const store = new NoteStore(upgraded.db, upgraded.noteAssetsDir);
    assert.equal(store.listAssetsByDate(user.id, date)[0].asset_id, ordinary);
    assert.equal(store.getBoardAsset(user.id, ordinary)?.label_text, '手贴');
    assert.deepEqual(await readFile(store.assetPath(store.getAsset(user.id, ordinary)!)!), data);
  } finally { upgraded.close(); }
});
