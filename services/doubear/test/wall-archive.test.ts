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

test('改同图组归档代表的备注不串到手贴原件和每日整理，重扫不覆盖，整组继续受保护', async t => {
  const { db, store, request } = await fixture(t);
  const manual = 'photo-manual', archive = { ...sample, tags: ['Codex', '花卉'] };
  assert.equal((await request('asset/create', {}, {
    assetId: manual, opId: 'upload-manual', workDate: date, name: '手贴.png', mime: sample.mime, data,
    placement: { x: 34, y: 58, width: 192, height: 201, size: 110, rot: -6, frame: 'pink-tape',
      tapeLayout: 'sides', tapeCount: 2, labelDate: '十月', labelText: '手贴原注' },
  })).status, 200);
  // 即使两份图片同毫秒入库，也固定归档图为同日最新代表。
  db.db.prepare('UPDATE note_assets SET created_at = ? WHERE asset_id = ?').run('2026-01-01T00:00:00Z', manual);
  await store.createWallPhoto(user.id, archive);
  const wall = async () => (await request('photos', 'scope=wall&topic=plants&tag=Codex')).body as any;
  const before = await wall(), top = before.items[0];
  assert.deepEqual([top.assetId, top.copies, top.protected, top.captionVersion], [assetId, 2, true, 1]);
  const calls: string[] = [];
  const review = new NoteReview(db.db, store, async input => {
    calls.push(JSON.stringify(input));
    return { summary: '散步', carry: '' };
  }, () => true);
  await review.tick(() => today);
  const saved = review.read(user.id, date);
  assert.equal(saved.status, 'ready');
  const change = { scope: 'wall', expectedOwnerId: user.id, assetId, workDate: date,
    noteId: null, baseRow: 1, captionVersion: 1, labelText: '归档新备注' };
  assert.equal((await request('photos/caption', {}, change)).status, 200);
  assert.equal((await request('photos/caption', {}, change)).status, 409);
  assert.equal((await store.createWallPhoto(user.id, archive)).created, false);
  const after = await wall(), row = after.items[0];
  assert.deepEqual([row.labelText, row.rowVersion, row.captionVersion, row.protected], [change.labelText, 2, 2, true]);
  assert.deepEqual(after.facets, before.facets);
  assert.equal(store.getBoardAsset(user.id, assetId), null);
  assert.equal(store.getAsset(user.id, manual)?.label_text, '手贴原注');
  assert.equal((await request('photos/purge', {}, { scope: 'wall', expectedOwnerId: user.id,
    assetId, date, baseRow: 2 })).status, 409);
  await review.tick(() => today);
  assert.equal(calls.length, 1);
  assert.deepEqual(review.read(user.id, date), saved);
  assert.equal(await review.rerun(user.id, date), 'ready');
  assert.match(calls[1], /手贴原注/);
  assert.doesNotMatch(calls.join(''), /清晨的海边|归档新备注/);
});

test('主题取日期内同图的标签并集，组合筛选跨页计数，切换来源保留其他条件', async t => {
  const { store, request } = await fixture(t);
  const oldTags = ['Codex', '花卉', '玫瑰', '像素画', '项目：测试', '游戏素材'];
  await store.createWallPhoto(user.id, { ...sample, tags: oldTags });
  const manual = 'photo-newer-copy';
  await request('asset/create', {}, {
    assetId: manual, opId: 'upload-duplicate', workDate: today, name: '手贴.png', mime: sample.mime, data,
  });
  assert.equal((await request('photos/tag', {}, { scope: 'wall', expectedOwnerId: user.id, baseRow: 1,
    assetId: manual, date: today, action: 'add', tag: '奶牛' })).status, 200);
  for (const tags of [['Antigravity', '花卉', '奶牛', '像素画'], ['Codex', '火车', '游戏素材']]) {
    const image = Buffer.from('GIF89a-test-' + tags[0]);
    await store.createWallPhoto(user.id, { ...sample, tags, workDate: today, data: image,
      name: '图.gif', ext: 'gif', mime: 'image/gif', assetId: 'ai-' + createHash('sha256').update(image).digest('hex') });
  }
  const wall = async (filter: string) => {
    const page = await request('photos', 'scope=wall&' + filter);
    assert.equal(page.status, 200);
    return page.body as any;
  };
  const cli = async () => (await request('photos', 'scope=all&metadata=1')).body as any;
  const before = await cli();
  assert.equal(before.items.length, 4);
  assert.equal(before.facets, undefined);
  const query = 'topic=animals&topic=plants&topic=plants&limit=1';
  const first = await wall(query), last = await wall(query + '&cursor=' + first.nextCursor);
  assert.deepEqual([first.count, first.sourceCount, first.total, first.items.length], [3, 4, 2, 1]);
  assert.equal(last.items.length, 1);
  assert.notEqual(first.items[0].assetId, last.items[0].assetId);
  assert.deepEqual(first.facets, last.facets);
  assert.deepEqual(first.suggested, last.suggested);
  assert.deepEqual(first.facets.topics, [
    { id: 'animals', count: 2, total: 2 }, { id: 'plants', count: 2, total: 2 }, { id: 'transport', count: 0, total: 1 },
  ]);
  const selected = await wall(query + '&tag=Codex');
  assert.equal(selected.total, 1);
  assert.deepEqual([selected.items[0].assetId, selected.items[0].copies, selected.items[0].protected],
    [manual, 2, true]);
  assert.deepEqual(selected.items[0].tags, [...oldTags, '奶牛'].sort());
  const facet = (page: any, name: string) => page.facets.tags.find((tag: any) => tag.name === name);
  assert.deepEqual(facet(selected, 'Antigravity'), { name: 'Antigravity', dimension: 'source', count: 1 });
  assert.equal(facet(selected, 'Codex').count, 1);
  assert.equal(selected.tags.find((tag: any) => tag.name === 'Codex').count, 2);
  for (const [name, dimension] of [['游戏素材', 'usage'], ['像素画', 'style'], ['玫瑰', 'content'], ['项目：测试', 'project']])
    assert.deepEqual(facet(selected, name), { name, dimension, count: 1 });
  assert.equal(facet(selected, '火车').count, 0);
  assert.equal((await wall(query + '&tag=Antigravity')).total, 1);
  assert.equal((await wall(query + '&tag=Codex&tag=Antigravity')).total, 0);
  const current = await wall('date=' + today + '&tag=Codex&topic=plants');
  assert.equal(current.total, 0);
  assert.equal(facet(current, 'Codex').count, 0);
  assert.equal(facet(current, 'Antigravity').count, 1);
  assert.equal(facet(current, '玫瑰'), undefined);
  assert.deepEqual(current.facets.topics.find((item: any) => item.id === 'plants'), { id: 'plants', count: 0, total: 1 });
  const past = await wall('from=' + date + '&to=' + date + '&topic=animals');
  assert.equal(past.total, 0);
  assert.deepEqual(past.facets.topics, [{ id: 'plants', count: 0, total: 1 }]);
  assert.equal((await wall('tag=花朵')).total, 0);
  assert.deepEqual(await cli(), before);
});

test('主题仅供照片墙查询，拒绝未知主题，原标签与主题合计去重后最多三十项', async t => {
  const { request } = await fixture(t);
  for (const query of ['topic=plants', 'scope=all&topic=plants', 'scope=wall&topic=',
    'scope=wall&topic=plants&topic=unknown', 'scope=wall&topic=Plants'])
    assert.equal((await request('photos', query)).status, 400, query);
  const filters = new URLSearchParams('scope=wall&topic=plants&topic=plants&tag=签0');
  for (let i = 0; i < 29; i++) filters.append('tag', '签' + i);
  assert.equal((await request('photos', filters)).status, 200);
  filters.append('tag', '签29');
  assert.equal((await request('photos', filters)).status, 400);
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
