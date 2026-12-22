'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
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

test('熊 CLI 日期范围须由主机复述，只看缩略图时不授予删图权', async () => {
  const s = fixture();
  const range = { command: 'photo list', from: date, to: today };
  await assert.rejects(s.pen(range), /日期范围/);
  Object.assign(s.page, { from: date, to: today, lookup: true });
  const [photo] = (await s.pen(range)).photos;
  assert.equal(photo.id, assetId);
  for (const patch of [{ date }, { from: '2026-02-31' }, { to: '2026-12-22' }, { from: today, to: date }])
    await assert.rejects(s.pen({ ...range, ...patch }), /起止日期/);
  const wrong = { ...plan(photo), command: 'photo preview', version: '0'.repeat(24) };
  await assert.rejects(s.pen(wrong), /有变化/);
  assert.equal(s.reads.at(-1).lookup, 1);
  for (const add of [[], [''], ['只'.repeat(25)], ['名称\n换行'], [45]]) {
    const item = { id: photo.id, date, version: photo.version, add };
    await assert.rejects(s.pen({ command: 'photo tags', data: JSON.stringify({ items: [item] }) }), /标签/);
  }
  assert.equal(s.deletes.length + s.dialogs.length, 0);
});

test('熊 CLI 查重列出板内引用，只建议保留和清理独立相纸', async () => {
  const s = fixture();
  const board = { ...item, noteId: 'sketch-test01' };
  s.page.items = [board];
  await assert.rejects(s.photo(), /范围/);
  Object.assign(s.page, { scope: 'all', lookup: true });
  const photo = await s.photo();
  assert.equal(photo.sketchId, board.noteId);
  await assert.rejects(s.run(plan(photo)));
  const groups = [{ keep: photo, remove: [{ ...photo, id: 'photo-other' }] }];
  await assert.rejects(s.run({ command: 'photo clean', data: JSON.stringify({ groups }) }), /独立相纸/);
  assert.equal(s.deletes.length + s.dialogs.length, 0);

  const rows = [board, { ...board, assetId: 'photo-wall-02', noteId: 'sketch-test02' }];
  const nativeImage = { createFromBuffer: () => ({
    isEmpty: () => false, getSize: () => ({ width: 640, height: 320 }),
    resize: size => ({ toPNG: () => Buffer.from('缩图'), getSize: () => size }),
  }) };
  const commands = createPhotoCommands({ nativeImage, notes: { photoOwner: () => owner,
    photoWall: async (_, query) => ({ status: 200, data: { ownerId: owner, scope: 'all', date, lookup: !!query.lookup,
      items: query.assetId ? rows.filter(row => row.assetId === query.assetId) : rows } }),
    penPhotoFile: async (row, digest) => {
      if (digest) return inspection;
      assert.equal(row.sketchId, board.noteId);
      return Buffer.from('原图');
    } } });
  const run = input => commands(input, { account: { user: s.user, today }, page: { date: today }, check() {} });
  const preview = await run({ ...plan(photo), command: 'photo preview' });
  assert.deepEqual([preview.photo.sketchId, preview.width, preview.height], [board.noteId, 480, 240]);
  const scan = () => run({ command: 'photo duplicates' });
  const only = await scan();
  assert.equal(only.potentialBytes, 0);
  assert.equal(only.exact[0].suggestedKeep, null);
  rows.push({ ...item, assetId: 'photo-wall-03' }, { ...item, assetId: 'photo-wall-04' });
  const mix = await scan();
  assert.equal(mix.exact[0].photos.length, 4);
  assert.equal(mix.exact[0].suggestedKeep, 'photo-wall-03');
  assert.equal(mix.potentialBytes, item.bytes);
});

test('79 张相纸一次预览完整分类，保留原话，过期和残缺回执不能冒充成功', async () => {
  const rows = Array.from({ length: 79 }, (_, i) => ({
    ...item, assetId: 'photo-sample-' + i, tags: i < 4 ? ['分镜', '熊'] : [], labelText: i < 4 ? '原话' : '',
  }));
  let written, time = 0;
  const notes = {
    photoOwner: () => owner,
    async photoWall(action, input) {
      if (action === 'list') {
        const start = Number(input.cursor || 0), end = start + input.limit;
        return { status: 200, data: { ownerId: owner, date, lookup: true,
          items: input.assetId ? rows.filter(r => r.assetId === input.assetId) : rows.slice(start, end),
          nextCursor: !input.assetId && end < rows.length ? String(end) : null } };
      }
      assert.equal(action, 'organize');
      written = input.items;
      return { status: 200, data: { ok: true, ownerId: owner, photos: input.items.map(({ id }) => ({ id, tags: ['分镜'] })) } };
    },
  };
  const invoke = createPhotoCommands({ notes, town: {}, now: () => time });
  const run = input => invoke(input, { account: { user: { id: owner, name: '测试' }, today }, page: { date: today }, check() {} });
  const photos = [];
  let cursor;
  do {
    const page = await run({ command: 'photo list', date, cursor });
    photos.push(...page.photos);
    cursor = page.nextCursor;
  } while (cursor);
  const items = photos.map(({ id, version }, i) => ({ id, version, date,
    ...(i < 4 ? { remove: ['熊'], caption: '不能覆盖' } : i === 78 ? {} : { add: ['分镜'], caption: '草图' }) }));
  const planAll = (input = items) => run({ command: 'photo organize', data: JSON.stringify({ items: input }) });
  const first = await planAll();
  assert.equal(first.overview.photos, 79);
  assert.deepEqual(first.overview.tags, [{ name: '分镜', count: 78 }]);
  assert.equal(first.overview.removals, 4);
  assert.equal(first.overview.captionsSkipped, 4);
  assert.equal(first.overview.captionsToFill, 74);
  assert.equal(first.overview.untagged, 1);
  assert.equal(written, undefined);
  time += 120001;
  await assert.rejects(run(apply(first)), /失效/);
  assert.equal(written, undefined);
  await assert.rejects(planAll([...items, items[0]]), /只能出现一次/);
  await assert.rejects(planAll([{ ...items[4], caption: ' ' }]), /批注/);
  const next = await planAll();
  await assert.rejects(run(apply(next)), /回执/);
  assert.equal(written.length, 78);
  assert.equal(written[0].caption, undefined);
  assert.equal(written[4].caption, '草图');
});

test('查重跨页分组，视觉相似不计入可释放字节，断开的会话不能续查', async () => {
  const { createScan } = require('./pen-photo-scan.cjs');
  const photos = [0, 1, 2, 3, 4, 5].map(i => ({ id: 'photo-' + i, date, tags: [], caption: '', bytes: 1 }));
  const values = [1, 2, 211, 1, 3];
  const nativeImage = { createFromBuffer: bytes => ({
    getSize: () => ({ width: 400, height: 300 }), isEmpty: () => bytes[0] === 3,
    resize: () => ({ toBitmap: () => Buffer.alloc(288, bytes[0]) }),
  }) };
  const scan = createScan({ penPhotoFile: async p => {
    if (p === photos[5]) throw Object.assign(Error('原图不可读'), { code: 'PHOTO_UNAVAILABLE' });
    return Buffer.from([values[photos.indexOf(p)]]);
  } }, nativeImage);
  const args = { owner, today, visual: true, verify() {}, list: async ({ cursor }) => cursor ?
    { photos: photos.slice(3) } : { photos: photos.slice(0, 3), nextCursor: 'page2' } };
  const { nextCursor: cursor } = await scan(args);
  assert.ok(cursor);
  await assert.rejects(scan({ ...args, cursor, owner: '换号' }), /变化/);
  const result = await scan({ ...args, cursor });
  assert.equal(result.scanned, 6);
  assert.deepEqual(result.unreadable, [photos[5].id]);
  assert.equal(result.potentialBytes, 1);
  assert.deepEqual(result.exact[0].photos, [photos[0], photos[3]]);
  assert.deepEqual(result.similar, [[photos[0], photos[1]]]);
  assert.deepEqual(result.visualSkipped, [photos[4].id]);
  await assert.rejects(scan({ ...args, cursor }), /变化/);
});

test('清理原生框用设备语言，取消不提交，中途断线精确返回已删、待核对和未尝试项', async () => {
  const ui = require('../assets/looseleaf/language.js').create('en');
  require('./photo-words.js').registerPhotoWords(ui);
  const rows = [1, 2, 3].map(i => ({ photo: { id: 'photo-' + i, date, rowVersion: 2, name: '图' + i },
    inspection, keep: { id: 'photo-0' } }));
  const calls = [];
  let answer = 0;
  const wall = createPhotoWall({ photoText: ui.t, ipcMain: { on() {}, handle() {} },
    store: { photoOwner: () => owner, photoWall: async (action, data) => {
      calls.push(data.assetId);
      if (calls.length === 2) throw Error('断线');
      return { status: 200, data: { ok: true, purged: true, workDate: date, assetId: data.assetId, rowVersion: 3 } };
    } },
    dialog: { showMessageBox: async options => {
      assert.equal(options.buttons[options.defaultId], 'Cancel');
      assert.match(options.message, /duplicates.*3/);
      assert.match(options.detail, /photo-3.*keep photo-0/);
      return { response: answer };
    } },
  });
  const applyBatch = () => wall.confirmCleanup({ owner, accountName: '甲', rows }, async () => {}, () => {});
  assert.equal((await applyBatch()).canceled, true);
  assert.deepEqual(calls, []);
  answer = 1;
  assert.deepEqual(await applyBatch(), { ok: false, error: '断线', removed: ['photo-1'], unverified: 'photo-2', notAttempted: ['photo-3'] });
  assert.deepEqual(calls, ['photo-1', 'photo-2']);
  calls.length = 0;
  const stopped = await wall.confirmCleanup({ owner, accountName: '甲', rows }, async () => {}, () => {
    if (calls.length) throw Error('调用方断开');
  });
  assert.deepEqual(stopped, { ok: false, error: '调用方断开', removed: ['photo-1'], unverified: null,
    notAttempted: ['photo-2', 'photo-3'] });
  assert.deepEqual(calls, ['photo-1']);
});

test('真实 CLI 按同一会话续查，缩略图只在调用侧新建 PNG 文件，不覆盖已有文件', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-photo-preview-'));
  const output = join(root, '图 1.png');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { listen } = require('./cli/transport.cjs');
  const requests = [];
  const pipe = await listen(root, input => {
    requests.push(input);
    if (input.command === 'photo preview') return { thumbnail: 'data:image/png;base64,' + png };
    return input.cursor ? { scanned: 31 } : { nextCursor: 'next' };
  });
  t.after(async () => { pipe.close(); await rm(root, { recursive: true, force: true }); });
  const run = require('node:util').promisify(require('node:child_process').execFile);
  const cli = async (...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', root, 'photo', ...args], { cwd: root, windowsHide: true })).stdout);
  assert.equal((await cli('duplicates', '--from', date, '--to', today, '--similar')).scanned, 31);
  assert.deepEqual(requests, [{ command: 'photo duplicates', from: date, to: today, similar: true },
    { command: 'photo duplicates', cursor: 'next' }]);
  const preview = () => cli('preview', '--date', date, '--id', assetId, '--version', 'a'.repeat(24), '--output', output);
  assert.deepEqual(await preview(), { ok: true, output });
  assert.equal(requests.at(-1).output, undefined);
  await assert.rejects(preview(), /EEXIST/);
  assert.equal((await readFile(output)).toString('base64'), png);
});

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
  assert.deepEqual(s.reads[0], { scope: 'all', date, tag: '手绘', cursor: 'last_page', limit: 30, metadata: 1 });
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
