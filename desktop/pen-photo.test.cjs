'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createPen } = require('./pen.cjs');
const { createPhotoCommands } = require('./pen-photo.cjs');
const { createPhotoWall } = require('./photo-window.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');

const today = '2026-12-21', date = '2026-12-18', assetId = 'photo-wall-01', owner = 'user-one';
const item = { assetId, workDate: date, rowVersion: 3, tags: ['手绘'], labelText: '示意图', name: '参考.png',
  mime: 'image/png', bytes: 100, createdAt: '2026-12-18T04:00:00Z', url: '不能返回原图地址', data: '不能返回原图' };
const inspection = 'a'.repeat(64);
const plan = photo => ({ command: 'photo plan', id: photo.id, date: photo.date, version: photo.version });
const apply = preview => ({ command: 'photo apply', id: preview.id });

// 只使用会话、主机和原生对话框替身。即使窗口模块误开真窗口，也会因缺少 BrowserWindow 而报错。
function fixture(photoText) {
  const state = {
    user: { id: owner, name: '用户甲' }, today, time: Date.parse(today), opened: 0,
    page: { ownerId: owner, date, items: [structuredClone(item)], inspection },
    reads: [], deletes: [], dialogs: [], answer: () => 1,
  };
  const notes = {
    snapshot: () => ({ user: state.user, today: state.today }),
    photoOwner: () => state.user.id,
    penDay: async requested => { assert.equal(requested, undefined); return { date: state.today }; },
    async photoWall(action, input) {
      if (action === 'list') {
        state.reads.push(input);
        return state.block || { status: 200, data: structuredClone(state.page) };
      }
      assert.equal(action, 'purge');
      state.deletes.push(input);
      return state.result || { status: 200, data: { assetId, workDate: date, rowVersion: 4, purged: true, ok: true } };
    },
  };
  const wall = createPhotoWall({ photoText, ipcMain: { handle() {}, on() {} }, store: notes,
    dialog: { async showMessageBox(options) {
      state.dialogs.push(options);
      return { response: await state.answer() };
    } },
  });
  const town = { openPhotos: () => !!++state.opened, confirmPhotoPurge: wall.confirmPurge };
  const commands = createPhotoCommands({ notes, town, now: () => state.time });
  state.pen = createPen({ notes, town, available: () => true });
  state.run = input => {
    const account = notes.snapshot();
    return commands(input, { account, page: { date: state.today }, check() {
      if (state.user.id !== account.user.id || state.today !== account.today) throw Error('账号或日期变了');
    } });
  };
  state.photo = async () => (await state.run({ command: 'photo list' })).photos[0];
  state.preview = async () => state.run(plan(await state.photo()));
  return state;
}

test('英文原生确认保留账号、日期、文件名、编号和影响，CLI 预览不随界面变化', async () => {
  const ui = require('../assets/looseleaf/language.js').create('en');
  require('./photo-words.js').registerPhotoWords(ui);
  const s = fixture(ui.t);
  s.answer = () => 0;
  const preview = await s.preview();
  assert.equal(preview.impact, (await fixture().preview()).impact);
  await s.run(apply(preview));
  const [dialog] = s.dialogs;
  assert.equal(dialog.title, 'NotePair · Delete photo');
  assert.equal(dialog.message, 'Permanently delete this photo?');
  assert.equal(dialog.buttons[dialog.defaultId], 'Cancel');
  assert.equal(dialog.defaultId, dialog.cancelId);
  for (const text of ['用户甲', date, item.name, 'ID ' + assetId, 'caption', 'tags', 'host', 'cannot be undone', 'unaffected', 'backups']) {
    assert.ok(dialog.detail.includes(text));
  }
  assert.equal(s.deletes.length, 0);
});

test('熊 CLI 照片墙只按页列元数据，原生框确认后按目标重读并只删一次', async () => {
  const s = fixture();
  assert.deepEqual(await s.pen({ command: 'photo open' }), { opened: true });
  assert.equal(s.opened, 1);
  assert.equal(s.reads.length, 0);
  s.page.nextCursor = 'next_page';
  const list = await s.pen({ command: 'photo list', date, tag: '手绘', cursor: 'last_page' });
  assert.deepEqual(s.reads[0], { date, tag: '手绘', cursor: 'last_page', limit: 30, metadata: 1 });
  assert.equal(list.nextCursor, 'next_page');
  assert.equal(list.photos.length, 1);
  assert.doesNotMatch(JSON.stringify(list), /不能返回|inspection/);
  const [photo] = list.photos;
  assert.equal(photo.date, date);
  assert.equal(photo.caption, item.labelText);
  const preview = await s.pen(plan(photo));
  assert.match(preview.impact, /标签.*主机原图.*不能撤销.*源文件不受影响.*备份/);
  assert.equal(preview.inspection, undefined);
  assert.equal(s.dialogs.length + s.deletes.length, 0);
  await assert.rejects(s.pen({ ...apply(preview), version: photo.version }), /不接受/);
  assert.deepEqual(await s.pen(apply(preview)), { id: assetId, date, rowVersion: 4, purged: true });
  assert.equal(s.dialogs.length, 1);
  const [dialog] = s.dialogs;
  assert.equal(dialog.defaultId, dialog.cancelId);
  assert.equal(dialog.buttons[dialog.defaultId], '取消');
  assert.ok(dialog.signal instanceof AbortSignal);
  for (const text of ['用户甲', date, assetId, item.name, preview.impact]) assert.ok(dialog.detail.includes(text));
  assert.equal(s.reads.length, 4);
  for (const read of s.reads.slice(1)) assert.deepEqual(read, { date, assetId, metadata: 1, limit: 1 });
  assert.deepEqual(s.deletes, [{ assetId, baseRow: 3, workDate: date, inspection }]);
  await assert.rejects(s.pen(apply(preview)), /预览/);
});

test('熊 CLI 照片仅预览匹配的账号、日期、编号和版本，旧主机或不完整答复不删除', async () => {
  const s = fixture(), photo = await s.photo();
  for (const patch of [{ date: undefined }, { date: '2026-02-30' }, { id: '../错误' }, { id: 'photo-another' },
    { version: undefined }, { version: '0'.repeat(24) }, { date: today }]) {
    await assert.rejects(s.run({ ...plan(photo), ...patch }));
  }
  for (const patch of [{ date: undefined }, { inspection: undefined }, { ownerId: 'user-two' },
    { items: [] }, { items: [item, item] }, { items: [{ ...item, noteId: 'sketch-123' }] }]) {
    const data = s.page;
    s.page = { ...data, ...patch };
    await assert.rejects(s.run(plan(photo)));
    s.page = data;
  }
  s.block = { status: 409, data: { error: '其他记录在用这张相纸' } };
  await assert.rejects(s.run(plan(photo)), /在用/);
  assert.equal(s.dialogs.length + s.deletes.length, 0);
});

test('熊 CLI 删除照片的预览仅保留最新一份，两分钟失效，换号换日、取消和重复执行均不删除', async () => {
  const s = fixture();
  const old = await s.preview(), latest = await s.preview();
  await assert.rejects(s.run(apply(old)), /预览/);
  s.time += 120_000;
  await assert.rejects(s.run(apply(latest)), /失效/);
  for (const change of [{ user: { id: 'user-two' } }, { today: '2026-12-22' }]) {
    const preview = await s.preview(), saved = { user: s.user, today: s.today };
    Object.assign(s, change);
    await assert.rejects(s.run(apply(preview)), /失效/);
    Object.assign(s, saved);
    await assert.rejects(s.run(apply(preview)), /预览/);
  }
  assert.equal(s.dialogs.length, 0);
  const preview = await s.preview();
  s.answer = () => 0;
  const first = s.run(apply(preview));
  await assert.rejects(s.run(apply(preview)), /预览/);
  assert.deepEqual(await first, { canceled: true, purged: false, id: assetId, date });
  assert.equal(s.deletes.length, 0);
});

test('熊 CLI 原生确认前后都检查相纸、标签、原图和账号，冲突不重发', async () => {
  for (const change of [s => s.page.items[0].tags.push('新标签'), s => ++s.page.items[0].rowVersion,
    s => { s.page.inspection = 'c'.repeat(64); }, s => { s.time += 120_000; },
    s => { s.user = { id: 'user-two' }; }, s => { s.block = { status: 409, data: { error: '正在同步' } }; }]) {
    for (const before of [true, false]) {
      const s = fixture(), preview = await s.preview();
      if (before) change(s);
      else s.answer = () => { change(s); return 1; };
      await assert.rejects(s.run(apply(preview)));
      assert.equal(s.dialogs.length, before ? 0 : 1);
      assert.equal(s.deletes.length, 0);
    }
  }
  for (const result of [{ status: 409, data: { error: '相纸有变化' } }, { status: 200, data: { ok: true, purged: true } }]) {
    const s = fixture(), preview = await s.preview();
    s.result = result;
    await assert.rejects(s.run(apply(preview)), /变化|回执/);
    await assert.rejects(s.run(apply(preview)), /预览/);
    assert.equal(s.deletes.length, 1);
  }
});

test('熊 CLI 原生确认超过 20 秒即使收到迟到的同意也不会删除', async t => {
  const s = fixture(), preview = await s.preview();
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 20_000);
    return controller.signal;
  });
  s.answer = () => { controller.abort(); return 1; };
  assert.equal((await s.run(apply(preview))).canceled, true);
  assert.equal(s.deletes.length, 0);
  await assert.rejects(s.run(apply(preview)), /预览/);
});

test('熊 CLI 照片走本机暂存和主机确认专用路径，有未上传的改动或引用时保留原图', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-pen-photo-'));
  const requests = [];
  const user = { id: owner, name: '用户甲' }, current = { ...item, workDate: today };
  const notes = createNotesDesktop({ root, serverUrl: 'https://photos.invalid', now: () => new Date(today),
    fetchImpl: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const reply = data => ({ status: 200, json: async () => data });
      if (pathname === '/api/notes/status') return reply({ user, today });
      if (pathname === '/api/notes/day') return reply({ ownerId: owner, date: today, notes: [], assets: [current] });
      if (pathname === '/api/notes/history') return reply({ dates: [] });
      requests.push([pathname, init.body ? JSON.parse(init.body) : Object.fromEntries(searchParams)]);
      if (pathname === '/api/notes/photos') return reply({ ownerId: owner, date: today, inspection, items: [current] });
      if (pathname === '/api/notes/photos/purge-confirmed') {
        return reply({ ok: true, assetId, workDate: today, rowVersion: 4, purged: true });
      }
      throw Error('没有授权的测试请求');
    } });
  t.after(async () => { await notes.shutdown(); await rm(root, { recursive: true, force: true }); });
  assert.equal(await notes.start(), true);
  const query = { date: today, assetId, limit: 1, metadata: 1 };
  const purge = { assetId, workDate: today, baseRow: 3, inspection };
  assert.equal((await notes.photoWall('list', query)).status, 200);
  assert.deepEqual(requests[0][1], { expectedOwnerId: owner, date: today, assetId, limit: '1', metadata: '1' });
  const pending = await notes.add({ body: JSON.stringify({ version: 2, text: '', images: [{ assetId }] }), formatVersion: 2 });
  assert.equal((await notes.photoWall('list', query)).status, 409);
  assert.equal((await notes.photoWall('purge', purge)).status, 409);
  await notes.edit(pending.noteId, '已移除旧引用', 1);
  const placement = notes.snapshot().assets[0].placement;
  assert.ok((await notes.saveAssetPatch(assetId, { x: placement.x + 10 })).ok);
  assert.equal((await notes.photoWall('list', query)).status, 409);
  assert.equal((await notes.photoWall('purge', purge)).status, 409);
  assert.ok((await notes.saveAssetPatch(assetId, { x: placement.x })).ok);
  assert.equal((await notes.photoWall('purge', purge)).status, 200);
  assert.deepEqual(requests.filter(([route]) => route.includes('/purge')),
    [['/api/notes/photos/purge-confirmed', { expectedOwnerId: owner, ...purge }]]);
  assert.deepEqual(notes.snapshot().assets, []);
});
