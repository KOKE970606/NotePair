import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventLog } from '../src/events.ts';
import { NoteReview } from '../src/note-review.ts';
import { createNotesApi, NOTE_BODY_MAX, NoteStore, SKETCH_COLOR } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';

const owner = 'alice', monday = '2026-01-05', friday = '2026-01-09';
const paper = 'note-caption-board', picture = 'photo-caption-board';
const original = '雨前的湖面\n' + '🌧 湖边散步。'.repeat(70) + '最后一行。';
const sheet = (show: boolean) => JSON.stringify({ kind: 'sketch', v: 1, title: '周末', edges: [], strokes: [],
  shapes: [{ id: 'walk', kind: 'text', text: '走到桥头' },
    ...(show ? [{ id: 'pic', kind: 'image', assetId: picture, x: 20, y: 30, w: 80, h: 60 }] : [])] });

type Item = { assetId: string; workDate: string; noteId: string | null; rowVersion: number; captionVersion: number };
function request({ assetId, workDate, noteId, rowVersion, captionVersion }: Item, labelText: string) {
  return { expectedOwnerId: owner, scope: 'wall', assetId, workDate, noteId, baseRow: rowVersion, captionVersion, labelText };
}

async function fixture(t: TestContext, today = '2026-01-10') {
  const root = await mkdtemp(join(tmpdir(), 'doubear-caption-'));
  let db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const open = () => {
    const store = new NoteStore(db.db, db.noteAssetsDir);
    const api = createNotesApi({ store, log: new EventLog(root), now: () => new Date(today + 'T04:00:00Z'),
      previewSketch: async () => assert.fail('修改备注不应触发涂鸦预览') });
    return { store, api };
  };
  let host = open();
  function restart() {
    db.close();
    db = new DouBearStore(root);
    host = open();
  }
  const post = (path: string, body: object, id = owner) => host.api.handle({ method: 'POST',
    path: '/api/notes/' + path, body, query: new URLSearchParams(), user: { id, name: id } });
  async function get(path: string, id = owner) {
    const [route, params] = path.split('?');
    const res = await host.api.handle({ method: 'GET', path: '/api/notes/' + route, body: null,
      query: new URLSearchParams(params), user: { id, name: id } });
    assert.equal(res.status, 200, path);
    return res.body as any;
  }
  const wall = (date = '', user = owner) => get('photos?scope=wall' + (date && '&date=' + date), user);
  const row = (assetId: string, user = owner) => host.store.getAsset(user, assetId)!;
  const caption = (body: object, user = owner) => post('photos/caption', body, user);
  async function save(item: Item, labelText: string, version: number) {
    const { assetId, workDate, noteId } = item;
    const res = await caption(request(item, labelText));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, ownerId: owner, assetId, workDate, noteId, labelText,
      rowVersion: noteId === null ? version : item.rowVersion, captionVersion: version });
    return { ...item, rowVersion: noteId === null ? version : item.rowVersion, captionVersion: version, labelText };
  }
  async function add(assetId: string, workDate: string, labelText = original, noteId: string | null = null, user = owner) {
    const res = await post('asset/create', { assetId, workDate, noteId, opId: 'op-' + assetId,
      mime: 'image/gif', name: '湖边.gif', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      placement: { x: 34, y: 58, width: 192, height: 201, size: 110, rot: -6, frame: 'pink-tape',
        tapeLayout: 'sides', tapeCount: 2, labelDate: '一月', labelText } }, user);
    assert.equal(res.status, 200);
  }
  async function board(labelText: string, user = owner) {
    assert.equal((await post('create', { opId: 'op-create-board', noteId: paper, workDate: monday,
      formatVersion: 1, placement: { color: SKETCH_COLOR }, body: sheet(false) }, user)).status, 200);
    await add(picture, monday, labelText, paper, user);
    assert.equal((await post('save', { opId: 'op-add-image', noteId: paper, baseRev: 1,
      formatVersion: 1, body: sheet(true) }, user)).status, 200);
  }
  return { get db() { return db.db; }, get store() { return host.store; }, restart, post, get, wall, row, caption, save, add, board };
}

test('照片墙备注：跨日、同日同图且同文，分别改全墙和按日代表，标签、相纸样式及其他副本不动', async t => {
  const { db, add, post, get, row, wall, save } = await fixture(t);
  const early = 'photo-monday', other = 'photo-friday-a', latest = 'photo-friday-b';
  await add(early, monday);
  await add(other, friday);
  await add(latest, friday);
  // 固定旧时间，即使创建和保存恰好落在同一毫秒，也能检出漏写更新时间。
  db.exec("UPDATE note_assets SET updated_at = '2026-01-01T00:00:00Z'");
  for (const [assetId, tag] of [[early, '湖面'], [other, '散步'], [latest, '雨']]) {
    assert.equal((await post('photos/tag', { expectedOwnerId: owner, assetId, tag, action: 'add' })).status, 200);
  }
  const all = await wall(), top = all.items[0];
  assert.deepEqual([all.count, top.copies, top.assetId, top.protected, top.labelText, top.captionVersion],
    [1, 3, latest, true, original, 1]);
  assert.deepEqual(top.tags, ['散步', '湖面', '雨']);
  const first = row(early), second = row(other), before = row(latest);
  const edited = await save(top, '晴', 2);
  const after = row(latest);
  assert.notEqual(after.updated_at, before.updated_at);
  assert.deepEqual({ ...after }, { ...before, label_text: '晴', row_version: 2, updated_at: after.updated_at });
  assert.deepEqual(await wall(), { ...all, items: [edited] });
  assert.deepEqual(row(early), first);
  assert.deepEqual(row(other), second);
  const day = await get('day?date=' + friday);
  assert.equal(day.editable, false);
  assert.equal(day.assets.find((a: Item) => a.assetId === latest).placement.labelText, '晴');
  const past = (await wall(monday)).items[0];
  assert.deepEqual([past.assetId, past.tags, past.labelText], [early, ['湖面'], original]);
  const changed = await save(past, original + '\n下雨前', 2);
  assert.deepEqual((await wall(monday)).items[0], changed);
  assert.equal((await get('day?date=' + monday)).assets[0].placement.labelText, changed.labelText);
  assert.deepEqual(row(other), second);
  assert.deepEqual(row(latest), after);
  assert.deepEqual((await wall()).items[0], edited);
});

test('照片墙备注：逐字保留空白与多行，支持清空和正文上限；同文不写，CLI 仍只能补空', async t => {
  const { db, add, row, wall, post, save, caption } = await fixture(t);
  const id = 'photo-empty';
  await add(id, friday, '');
  const blank = (await wall()).items[0];
  const changes = () => db.prepare('SELECT total_changes() AS n').get()!.n;
  const count = changes();
  await save(blank, '', 1);
  assert.equal(changes(), count);
  const spaced = await save(blank, ' \n　 ', 2);
  assert.equal(row(id).label_text, spaced.labelText);
  const full = await save(spaced, '  第一行\n'.padEnd(NOTE_BODY_MAX - 1, '字') + '尾', 3);
  assert.equal((await wall()).items[0].labelText, full.labelText);
  const organize = (rowVersion: number) => post('photos/organize', { expectedOwnerId: owner,
    items: [{ id, date: friday, rowVersion, tags: [], add: [], remove: [], caption: 'CLI 补空' }] });
  assert.equal((await organize(3)).status, 409);
  const cleared = await save(full, '', 4);
  assert.equal(row(id).label_text, '');
  assert.equal((await organize(4)).status, 200);
  assert.equal((await caption(request(cleared, '旧版本'))).status, 409);
  assert.deepEqual((await wall()).items[0], { ...cleared, labelText: 'CLI 补空', rowVersion: 5, captionVersion: 5 });
});

test('照片墙备注：既有纪要与依据保留，手动重理读到新备注，其他内容变动仍会触发整理', async t => {
  const host = await fixture(t);
  await host.add('photo-reviewed', monday, '当时的文字');
  const calls: string[] = [];
  const start = () => new NoteReview(host.db, host.store, async input => {
    calls.push(JSON.stringify(input));
    return { summary: '散步', carry: '' };
  }, () => true);
  const today = () => '2026-01-10';
  let review = start();
  await review.tick(today);
  const before = review.read(owner, monday);
  assert.equal(before.status, 'ready');
  const first = await host.save((await host.wall()).items[0], '第一次改字', 2);
  const second = await host.save(first, '第二次改字', 3);
  host.restart();
  review = start();
  assert.deepEqual(review.read(owner, monday), before);
  await review.tick(today);
  assert.equal(calls.length, 1);
  assert.deepEqual(review.read(owner, monday), before);
  assert.equal(await review.rerun(owner, monday), 'ready');
  assert.match(calls[1], /第二次改字/);
  await host.add('photo-unrelated', monday, '另一张相纸');
  await host.save(second, '第三次改字', 4);
  assert.equal(review.read(owner, monday).status, 'pending');
  await review.tick(today);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /第三次改字/);
  assert.match(calls[2], /另一张相纸/);
});

test('照片墙备注：板图另记，保留原相纸文字、板稿、CLI 和每日整理；清空不回落到原文，重启仍有效', async t => {
  const host = await fixture(t);
  const { board, get, wall, row, caption, save, restart } = host;
  await board('入板前的相纸文字');
  const calls: string[] = [];
  const review = new NoteReview(host.db, host.store, async input => {
    calls.push(JSON.stringify(input));
    return { summary: '散步', carry: '' };
  }, () => true);
  const today = () => '2026-01-10';
  await review.tick(today);
  const previous = review.read(owner, monday);
  assert.equal(previous.status, 'ready');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /走到桥头/);
  const cli = 'photos?scope=all&metadata=1', day = 'day?date=' + monday;
  const metadata = await get(cli), snapshot = await get(day), asset = row(picture);
  assert.equal(metadata.items[0].labelText, '入板前的相纸文字');
  assert.equal('captionVersion' in metadata.items[0], false);
  const item = (await wall()).items[0];
  assert.deepEqual([item.noteId, item.protected, item.rowVersion, item.captionVersion, item.labelText],
    [paper, true, 1, 0, '入板前的相纸文字']);
  await save(item, item.labelText, 0);
  const edited = await save(item, original, 1);
  assert.deepEqual((await wall(monday)).items[0], edited);
  assert.equal((await caption(request(item, '另一台电脑的旧稿'))).status, 409);
  await save(edited, original, 1);
  assert.deepEqual(row(picture), asset);
  assert.deepEqual(await get(day), snapshot);
  assert.deepEqual(await get(cli), metadata);
  assert.deepEqual(review.read(owner, monday), previous);
  await review.tick(today);
  assert.equal(calls.length, 1);
  assert.deepEqual(review.read(owner, monday), previous);
  assert.equal(await review.rerun(owner, monday), 'ready');
  assert.deepEqual(calls, [calls[0], calls[0]], '主动重理也只应读到原来的涂鸦文字');
  const cleared = await save(edited, '', 2);
  restart();
  assert.deepEqual((await wall()).items[0], cleared);
  assert.deepEqual(row(picture), asset);
  assert.deepEqual(await get(day), snapshot);
  assert.deepEqual(await get(cli), metadata);
});

test('照片墙备注：两账号同板同图隔离，CLI 补空导致原图版本变化；移除组件、撕掉画板后拒写', async t => {
  const { board, post, get, wall, caption, save } = await fixture(t);
  await board('');
  await board('', 'bob');
  const initial = (await wall()).items[0], otherWall = await wall('', 'bob');
  const edited = await save(initial, '仅在我的墙上', 1);
  assert.equal((await caption(request(initial, '试写别人的图'), 'bob')).status, 401);
  assert.deepEqual(await wall('', 'bob'), otherWall);
  const organize = (rowVersion: number) => post('photos/organize', { expectedOwnerId: owner, items: [{
    id: picture, date: monday, noteId: paper, rowVersion, tags: [], add: [], remove: [], caption: '原资产补空',
  }] });
  assert.equal((await organize(1)).status, 200);
  assert.equal((await organize(2)).status, 409);
  assert.equal((await get('photos?scope=all&metadata=1')).items[0].labelText, '原资产补空');
  assert.equal((await caption(request(edited, '旧原图版本'))).status, 409);
  const current = (await wall()).items[0];
  assert.deepEqual(current, { ...edited, rowVersion: 2 });
  const stale = request(current, '不再可见');
  const setVisible = (show: boolean, baseRev: number) => post('save', { opId: 'op-show-' + baseRev,
    noteId: paper, baseRev, formatVersion: 1, body: sheet(show) });
  assert.equal((await setVisible(false, 2)).status, 200);
  assert.equal((await wall()).count, 0);
  assert.equal((await caption(stale)).status, 409);
  assert.equal((await setVisible(true, 3)).status, 200);
  assert.deepEqual((await wall()).items[0], current);
  assert.equal((await post('delete', { opId: 'op-delete-board', noteId: paper })).status, 200);
  assert.equal((await caption(stale)).status, 409);
  assert.equal((await post('restore', { opId: 'op-restore-board', noteId: paper })).status, 200);
  assert.deepEqual((await wall()).items[0], current);
});

test('照片墙备注：板图拖回面板只带原相纸文字，旧墙稿不能改动新归属，并发保存只接受一份', async t => {
  const { board, get, post, wall, caption, save } = await fixture(t, monday);
  await board('原相纸');
  const edited = await save((await wall()).items[0], '只给照片墙', 1);
  const placement = (await get('day')).attachedAssets[0].placement;
  const moved = await post('sketch-move', { expectedOwnerId: owner, opId: 'op-leave-board', noteId: paper,
    assetId: picture, baseRow: 1, baseRev: 2, toBoard: true, placement, body: sheet(false) });
  assert.equal(moved.status, 200);
  assert.equal((await caption(request(edited, '旧墙稿'))).status, 409);
  const item = (await wall()).items[0];
  assert.deepEqual([item.noteId, item.rowVersion, item.captionVersion, item.labelText], [null, 2, 2, '原相纸']);
  const drafts = ['并发稿甲', '并发稿乙'];
  const statuses = await Promise.all(drafts.map(async text => (await caption(request(item, text))).status));
  assert.deepEqual([...statuses].sort(), [200, 409]);
  const winner = drafts[statuses.indexOf(200)];
  assert.equal((await get('day')).assets[0].placement.labelText, winner);
  assert.deepEqual((await wall()).items[0], { ...item, rowVersion: 3, captionVersion: 3, labelText: winner });
});

test('照片墙备注：严查单条参数、账号、日期、所属与双版本，撕掉或永久删除后旧稿不能复活原件', async t => {
  const { add, row, wall, caption, post } = await fixture(t);
  const assetId = 'photo-permission';
  await add(assetId, monday);
  const before = row(assetId), item = (await wall()).items[0], valid = request(item, '想替换的字');
  for (const field of Object.keys(valid)) {
    const partial: Record<string, unknown> = { ...valid };
    delete partial[field];
    assert.equal((await caption(partial)).status, 400, '缺少 ' + field);
  }
  for (const patch of [
    { scope: 'all' }, { assetId: 'x' }, { workDate: '2026-02-31' }, { noteId: '' }, { noteId: 7 },
    { baseRow: '1' }, { baseRow: 0 }, { captionVersion: -1 }, { captionVersion: '1' }, { captionVersion: 0.5 },
    { labelText: null }, { labelText: ['文字'] }, { labelText: '<img>' }, { labelText: '字'.repeat(NOTE_BODY_MAX + 1) },
    { placement: { x: 11 } }, { tags: ['别的标签'] }, { items: [valid] },
  ]) {
    assert.equal((await caption({ ...valid, ...patch })).status, 400, Object.keys(patch)[0]);
  }
  assert.equal((await caption({ ...valid, expectedOwnerId: 'bob' })).status, 401);
  for (const patch of [{ workDate: friday }, { noteId: paper }, { baseRow: 2 }, { captionVersion: 2 }]) {
    assert.equal((await caption({ ...valid, ...patch })).status, 409, Object.keys(patch)[0]);
  }
  assert.deepEqual(row(assetId), before);
  assert.equal((await post('asset/delete', { opId: 'op-delete-photo', assetId })).status, 200);
  assert.equal((await caption(valid)).status, 409);
  assert.equal((await post('asset/restore', { opId: 'op-revive-photo', assetId })).status, 200);
  assert.equal((await caption(valid)).status, 409);
  const restored = (await wall()).items[0];
  assert.equal(restored.labelText, original);
  assert.equal((await post('photos/purge', { scope: 'wall', expectedOwnerId: owner, assetId, baseRow: restored.rowVersion })).status, 200);
  assert.equal((await caption(request(restored, '已经删掉了'))).status, 410);
  assert.equal(row(assetId).label_text, '');
  assert.equal((await wall()).count, 0);
});
