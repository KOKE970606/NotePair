// M2 正式便利贴：本机可靠暂存、按贴串行提交、幂等重试、离线补传与账号隔离。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotesDesktop, cleanPlacement, dayKeyInZone, hostKeyOf, WATER_COLOR, PLAIN_TEA_COLOR } = require('./notes-local.cjs');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
const { SKETCH_COLOR, CLIP_COLOR } = require('./note-kinds.cjs');

/**
 * 受控的主机替身：模拟幂等、版本冲突、删除、断线与 401。
 * 服务端真实规则另有 services/doubear/test/notes*.test.ts 覆盖，这里只验证桌面队列的行为。
 */
function fakeServer() {
  const server = {
    online: true,
    sessions: ['alice', 'bob'],
    current: 'alice',
    notes: new Map(), // `${user}:${noteId}` -> note
    assets: new Map(), // `${user}:${assetId}` -> 图片资源
    stamps: new Map(),
    ops: new Map(), // `${user}:${opId}` -> response
    calls: [],
    failNext: null,
  };
  const key = (noteId) => `${server.current}:${noteId}`;
  const copy = (note) => JSON.parse(JSON.stringify(note));
  server.day = date => {
    const rows = store => [...store.values()].filter(row => row.user === server.current && row.workDate === date);
    const notes = rows(server.notes), assets = rows(server.assets);
    const plan = server.notes.get(key(`daily-plan-${date}`));
    return copy({
      date, today: server.today, ownerId: `u-${server.current}`, paperClips: server.paperClips,
      notes: notes.filter(row => !row.deleted), assets: assets.filter(row => !row.deleted && row.noteId == null),
      attachedAssets: assets.filter(row => !row.deleted && row.noteId != null),
      deletedDailyPlan: plan?.deleted ? plan : undefined,
      deletions: {
        notes: notes.filter(row => row.deleted).map(({ noteId, rowVersion }) => ({ noteId, rowVersion })),
        assets: assets.filter(row => row.deleted).map(({ assetId, rowVersion }) => ({ assetId, rowVersion })),
      },
    });
  };

  server.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : {};
    server.calls.push({ method, path: u.pathname, body: copy(body) });
    if (!server.online) throw new Error('offline');
    if (server.failNext) {
      const failure = server.failNext;
      server.failNext = null;
      if (failure === 'drop') throw new Error('dropped');
      if (Number.isInteger(failure)) return respond(failure, { error: 'injected' });
    }
    if (!server.current) return respond(401, { error: '请先登录', needLogin: true });

    const replied = (payload) => respond(200, payload);
    const replay = () => {
      const saved = server.ops.get(`${server.current}:${body.opId}`);
      return saved ? replied(saved) : null;
    };

    if (u.pathname === '/api/notes/status') {
      return replied({ user: { id: `u-${server.current}`, name: server.current }, timezone: 'Asia/Singapore', today: server.today,
        sketchImages: server.sketchImages, stickers: !!server.sticker, multipartAsset: server.multipartAsset, paperClips: server.paperClips });
    }
    if (u.pathname === '/api/notes/day') {
      server.clipQuery = u.searchParams.get('paperClips');
      return replied(await server.day(u.searchParams.get('date')));
    }
    if (u.pathname === '/api/notes/day-meta') {
      const date = body.date || u.searchParams.get('date');
      if ((body.expectedOwnerId || u.searchParams.get('expectedOwnerId')) !== `u-${server.current}`) return respond(401, {});
      if (method === 'POST') {
        const hit = replay();
        if (hit) return hit;
        server.stamps.set(key(date), { date, weather: body.weather, mood: body.mood });
        server.ops.set(key(body.opId), server.stamps.get(key(date)));
      }
      return replied(server.stamps.get(key(date)) || { date, weather: '', mood: '' });
    }
    if (u.pathname === '/api/notes/history') return replied({ dates: [] });
    if (body.expectedOwnerId && body.expectedOwnerId !== `u-${server.current}`) return respond(401, { error: '账号已经切换' });
    if (u.pathname.startsWith('/api/notes/sticker/') && server.sticker) {
      if (method === 'GET') return server.sticker('read', Object.fromEntries(u.searchParams));
      const hit = replay();
      if (hit) return hit;
      const result = await server.sticker(u.pathname.split('/').pop(), body);
      if (!result) return respond(409, { code: 'conflict' });
      const ack = copy({ ok: true, opId: body.opId, ...result });
      server.ops.set(key(body.opId), ack);
      if (server.dropStickerAck) { server.dropStickerAck = false; throw new Error('贴纸已存，回执丢失'); }
      return replied(ack);
    }
    if (u.pathname === '/api/notes/sketch-move') {
      const hit = replay();
      if (hit) return hit;
      const note = server.notes.get(key(body.noteId));
      const image = server.assets.get(key(body.assetId));
      if (!image || !note || note.contentRev !== body.baseRev || image.rowVersion !== body.baseRow ||
          image.noteId !== (body.toBoard ? note.noteId : null)) return respond(409, { code: 'conflict' });
      note.contentRev++;
      note.rowVersion++;
      note.body = body.body;
      image.rowVersion++;
      image.noteId = body.toBoard ? null : note.noteId;
      if (body.toBoard) image.placement = body.placement;
      const ack = copy({ ok: true, opId: body.opId, note, asset: image });
      server.ops.set(key(body.opId), ack);
      if (server.dropMoveAck) { server.dropMoveAck = false; throw new Error('移动已完成，回执丢失'); }
      return replied(ack);
    }
    // 图片资源：同一 opId 幂等回放，同一 assetId 不重复建。
    if (u.pathname === '/api/notes/asset/create') {
      const hit = replay();
      if (hit) return hit;
      if (body.noteId && server.notes.get(key(body.noteId))?.workDate !== body.workDate) return respond(404, { error: '没有这张便利贴' });
      const existing = server.assets.get(key(body.assetId));
      if (existing) {
        const payload = { ok: true, opId: body.opId, created: false, asset: copy(existing) };
        server.ops.set(`${server.current}:${body.opId}`, payload);
        return replied(payload);
      }
      const asset = {
        user: server.current,
        assetId: body.assetId,
        noteId: body.noteId ?? null,
        mime: body.mime,
        name: body.name,
        workDate: body.workDate,
        placement: { ...body.placement },
        rowVersion: 1,
        deleted: false,
      };
      server.assets.set(key(body.assetId), asset);
      const payload = { ok: true, opId: body.opId, created: true, asset: copy(asset) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }
    if (u.pathname === '/api/notes/asset/place' || u.pathname === '/api/notes/asset/delete') {
      const hit = replay();
      if (hit) return hit;
      const asset = server.assets.get(key(body.assetId));
      if (!asset) return respond(404, { error: '没有这张独立图片' });
      if (asset.deleted) return respond(409, { code: 'deleted', asset: copy(asset) });
      if (u.pathname.endsWith('/delete')) asset.deleted = true;
      else asset.placement = { ...(body.placement || body) };
      asset.rowVersion += 1;
      const payload = { ok: true, opId: body.opId, asset: copy(asset) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }

    if (u.pathname === '/api/notes/create') {
      const hit = replay();
      if (hit) return hit;
      const existing = server.notes.get(key(body.noteId));
      if (existing) return replied({ ok: true, opId: body.opId, created: false, note: copy(existing) });
      // 和真主机一样：说是 v2 却不是结构正文，拒收。
      if (Number(body.formatVersion) === 2 && !String(body.body || '').trimStart().startsWith('{')) return respond(400, { error: '正文格式或长度不对' });
      const note = {
        user: server.current,
        noteId: body.noteId,
        workDate: body.workDate,
        body: body.body,
        formatVersion: Number(body.formatVersion) || 1,
        contentRev: 1,
        rowVersion: 1,
        deleted: false,
        placement: { ...body.placement },
      };
      server.notes.set(key(body.noteId), note);
      const payload = { ok: true, opId: body.opId, created: true, note: copy(note) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }

    if (u.pathname === '/api/notes/save') {
      const hit = replay();
      if (hit) return hit;
      const note = server.notes.get(key(body.noteId));
      if (!note) return respond(404, { error: '没有这张便利贴' });
      if (Number(body.formatVersion) === 2 && !String(body.body || '').trimStart().startsWith('{')) return respond(400, { error: '正文格式或长度不对' });
      if (note.deleted) return respond(409, { error: '这张便利贴已删除', code: 'deleted', note: copy(note) });
      if (note.body === body.body) {
        const payload = { ok: true, opId: body.opId, changed: false, note: copy(note) };
        server.ops.set(`${server.current}:${body.opId}`, payload);
        return replied(payload);
      }
      if (body.baseRev !== note.contentRev) {
        return respond(409, {
          error: '版本冲突',
          code: 'conflict',
          note: copy(note),
          latest: { contentRev: note.contentRev, rowVersion: note.rowVersion, body: note.body },
          revisions: [{ rev: note.contentRev, createdAt: '', length: note.body.length }],
        });
      }
      note.body = body.body;
      note.contentRev += 1;
      note.rowVersion += 1;
      const payload = { ok: true, opId: body.opId, changed: true, note: copy(note) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }

    if (u.pathname === '/api/notes/placement') {
      const hit = replay();
      if (hit) return hit;
      const note = server.notes.get(key(body.noteId));
      if (!note) return respond(404, { error: '没有这张便利贴' });
      if (Number(body.formatVersion) === 2 && !String(body.body || '').trimStart().startsWith('{')) return respond(400, { error: '正文格式或长度不对' });
      if (note.deleted) return respond(409, { error: '这张便利贴已删除', code: 'deleted', note: copy(note) });
      if (body.baseRow !== note.rowVersion) {
        return respond(409, {
          error: '版本冲突',
          code: 'conflict',
          note: copy(note),
          latest: { contentRev: note.contentRev, rowVersion: note.rowVersion, body: note.body },
          revisions: [],
        });
      }
      note.placement = { ...body.placement };
      note.rowVersion += 1;
      const payload = { ok: true, opId: body.opId, note: copy(note) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }

    if (u.pathname === '/api/notes/delete' || u.pathname === '/api/notes/restore') {
      const hit = replay();
      if (hit) return hit;
      const note = server.notes.get(key(body.noteId));
      if (!note) return respond(404, { error: '没有这张便利贴' });
      note.deleted = u.pathname.endsWith('/delete');
      note.rowVersion += 1;
      const payload = { ok: true, opId: body.opId, note: copy(note) };
      server.ops.set(`${server.current}:${body.opId}`, payload);
      return replied(payload);
    }

    return respond(404, { error: 'not found' });
  };

  function respond(status, payload) {
    return {
      status,
      json: async () => copy(payload),
    };
  }

  server.count = () => [...server.notes.values()].filter((n) => n.user === server.current).length;
  server.note = (noteId) => copy(server.notes.get(`${server.current}:${noteId}`));
  server.today = '2026-11-09';
  return server;
}

function setup(t, over = {}) {
  // over.root 让“重开”测试复用同一本机分区；默认每次新临时目录。
  const root = over.root || fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-m2-'));
  const server = over.server || fakeServer();
  const serverUrl = over.serverUrl || 'http://127.0.0.1:6820';
  let clock = over.clock || new Date('2026-11-09T02:00:00Z');
  const controller = createNotesDesktop({
    root,
    serverUrl,
    fetchImpl: server.fetch,
    interfaceLanguage: over.interfaceLanguage,
    nativeImage: over.nativeImage,
    now: () => new Date(clock),
    timezone: 'Asia/Singapore',
  });
  t.after(async () => {
    await controller.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    server,
    controller,
    advance: (value) => {
      clock = value;
    },
    localDir: () => path.join(root, 'sticky-m2', hostKeyOf(serverUrl), 'u-alice', 'notes'),
  };
}

test('回形针：离线新建重开、编辑和同号撤销撕掉，旧主机暂缓补传，普通贴与 CLI 不读取夹子', async t => {
  const serverUrl = 'http://mock.invalid', { controller, root, server } = setup(t, { serverUrl });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const add = { owner: 'alice', workDate: server.today, scope: store.snapshot().templateScope, action: 'create', y: 0, color: 7 };
  assert.equal(store.snapshot().paperClips, false);
  assert.equal((await store.clip(add)).ok, false);
  server.paperClips = true;
  await store.start();
  assert.equal(server.clipQuery, '1');
  assert.equal(store.snapshot().paperClips, true);
  await controller.shutdown();
  server.online = false;
  const reopen = () => setup(t, { serverUrl, root, server }).controller;
  const notes = reopen(), offline = createStickyNotesAdapter({ notes });
  await offline.start();
  for (const bad of [{ title: 'a\nb' }, { title: '\u0000' }, { title: '\ud83d' }, { title: '🌼'.repeat(25) }, { color: -1 }, { color: 8 }, { color: 2.5 },
    { autoCarry: 'yes' }, { y: 20001 }, { owner: 'bob' }, { scope: '' }, { workDate: '2026-11-08' }]) {
    assert.equal((await offline.clip({ ...add, ...bad })).ok, false);
  }
  const { id } = await offline.clip(add);
  assert.ok(id);
  assert.equal(offline.floating(id), null);
  assert.equal(await offline.add({ color: CLIP_COLOR }), null);
  assert.equal(offline.patch(id, { body: '普通文字' }).ok, false);
  assert.equal(offline.stars(id, '星').ok, false);
  offline.remove(id);
  assert.deepEqual(JSON.parse(notes.getNote(id).body), { v: 1, kind: 'clip', title: '', color: 7 });
  const action = { ...add, id, action: 'edit', title: '🌼'.repeat(24), autoCarry: true };
  assert.equal((await offline.clip(action)).ok, true);
  assert.equal((await offline.clip({ ...action, action: 'remove' })).ok, true);
  assert.equal(notes.getNote(id), null);
  await notes.shutdown();
  const again = reopen();
  await again.start();
  assert.equal((await again.clip({ ...action, action: 'restore' })).ok, true);
  assert.deepEqual(again.getNote(id).placement, { x: 0, y: 0, width: 220, height: 180, color: CLIP_COLOR, z: 0 });
  assert.equal(JSON.parse(again.getNote(id).body).title, action.title);
  server.online = true;
  server.paperClips = false;
  await again.start();
  await again._internals.settle(2);
  assert.equal(server.notes.size, 0);
  assert.equal(again.snapshot().paperClips, false);
  server.paperClips = true;
  await again.start();
  assert.equal(await again._internals.settle(), true);
  assert.equal(JSON.parse(server.note(id).body).autoCarry, true);
  assert.equal((await again.penDay()).notes.length, 0);
  server.online = false;
  assert.equal((await again.clip({ ...action, action: 'move', moves: [{ id, y: 555 }] })).ok, true);
  assert.equal((await again.clip({ ...action, action: 'remove' })).ok, true);
  server.online = true;
  assert.equal(await again._internals.settle(), true);
  assert.equal(server.note(id).deleted, true);
  assert.equal(server.note(id).placement.y, 555);
  assert.equal((await again.clip({ ...action, action: 'restore' })).ok, true);
  assert.equal(await again._internals.settle(), true);
  assert.equal(server.note(id).deleted, false);
  server.current = 'bob';
  await again.start();
  assert.equal((await again.clip({ ...add, owner: 'bob' })).ok, false);
  assert.equal(again.snapshot().notes.length, 0);
});

test('回形针：便签、板、照片和贴纸一次布局，校验整批后才移动，历史不能改字和大小', async t => {
  const { controller: notes, server } = setup(t, { serverUrl: 'http://mock.invalid' });
  const date = server.today, day = server.day;
  server.paperClips = true;
  server.assets.set('alice:clip-photo', { assetId: 'clip-photo', user: 'alice', workDate: date, noteId: null,
    rowVersion: 1, mime: 'image/png', deleted: false, placement: { x: 15, y: 50, labelText: '不覆盖批注' } });
  server.day = d => ({ ...day(d), stickerLibrary: [], stickers: [{ ...stickerShape, version: 1 }] });
  server.sticker = async (_, body) => ({ sticker: { ...body.sticker, version: body.baseVersion + 1 } });
  const store = createStickyNotesAdapter({ notes });
  await store.start();
  const paper = await store.add({ x: 18, y: 300 });
  const sketch = await store.add({ x: 80, y: 600, color: SKETCH_COLOR });
  const start = { owner: 'alice', workDate: date, scope: store.snapshot().templateScope, action: 'create', y: 250, color: 5, title: '分区' };
  const { id } = await store.clip(start);
  assert.ok(id);
  const moves = [{ id, y: 478 }, { id: paper.id, y: 580 }, { id: sketch.id, y: 880, height: 1000 },
    { id: 'clip-photo', y: 1910, rot: 12 }, { sticker: true, id: stickerShape.id, y: 2300 }];
  assert.equal((await store.clip({ ...start, moves: [...moves, { id: 'missing-001', y: 999 }] })).ok, false);
  assert.equal((await store.clip({ ...start, y: 251, moves })).ok, false);
  assert.equal(notes.getNote(id).placement.y, 250);
  assert.equal(notes.getNote(paper.id).placement.y, 300);
  assert.equal((await store.clip({ ...start, moves })).ok, true);
  assert.equal(await notes._internals.settle(), true);
  assert.equal(server.note(id).placement.y, 478);
  assert.equal(server.note(paper.id).placement.x, 18);
  assert.equal(server.note(paper.id).placement.y, 580);
  assert.equal(server.note(sketch.id).placement.height, 1000);
  assert.equal(server.note(sketch.id).body, sketch.body);
  const photo = server.assets.get('alice:clip-photo').placement;
  assert.deepEqual([photo.y, photo.rot, photo.labelText], [1910, 12, '不覆盖批注']);
  assert.equal(store.snapshot().stickers[0].y, 2300);
  server.sticker = async () => null;
  const partial = await store.clip({ ...start, action: 'move', moves: [{ id, y: 479 }, { ...moves.at(-1), y: 2301 }] });
  assert.equal(partial.stickerFailed, true);
  assert.equal(store.snapshot().stickers[0].y, 2300);
  assert.equal(await notes._internals.settle(), true);
  assert.equal(server.note(id).placement.y, 479);
  server.today = '2026-11-10';
  await notes.start();
  await notes.switchDate(date);
  assert.equal((await store.clip({ ...start, action: 'remove', id })).ok, false);
  assert.equal((await store.clip({ ...start, action: 'move', moves: [{ id, y: 480 }, { id: sketch.id, y: 900, height: 700 }] })).ok, true);
  assert.equal(notes.getNote(sketch.id).placement.height, 1000);
  assert.equal(notes.getNote(sketch.id).placement.y, 900);
  assert.equal(notes.getNote(id).placement.y, 480);
});

test('回形针：断网拔钉、另夹一枚并立即退出，重开先交完再查今日，饮品自动避开整行夹口', async t => {
  const serverUrl = 'http://mock.invalid', { controller, root, server } = setup(t, { serverUrl });
  server.paperClips = true;
  await controller.start();
  const add = { owner: 'alice', workDate: server.today, scope: controller.snapshot().templateScope,
    action: 'create', color: 3, y: 30, autoCarry: true };
  const { id } = await controller.clip(add);
  await controller.add({ x: 640, y: 30, color: WATER_COLOR });
  assert.equal(await controller._internals.settle(), true);
  server.online = false;
  await controller.clip({ ...add, id, action: 'edit', autoCarry: false });
  const second = await controller.clip({ ...add, y: 290, title: '明天' });
  assert.equal((await controller.shutdown()).ok, true);
  server.online = true;
  server.today = '2026-11-10';
  const day = server.day, checks = [];
  server.day = date => {
    if (date === server.today) {
      const old = server.note(id);
      const source = server.notes.get('alice:' + second.id);
      checks.push([JSON.parse(old.body).autoCarry, !!source && JSON.parse(source.body).autoCarry]);
      if (source) server.notes.set('alice:carried-clip', { ...source, noteId: 'carried-clip', workDate: date,
        placement: { ...source.placement, y: 30 } });
    }
    return day(date);
  };
  const next = setup(t, { serverUrl, root, server, clock: new Date('2026-11-10T01:00:00+08:00') }).controller;
  await next.start();
  await next._internals.settle();
  assert.deepEqual(checks[0], [false, true]);
  const water = next.getNote('water-' + server.today);
  assert.deepEqual([water.placement.x, water.placement.y], [640, 30 + 84 + 22]);
  assert.equal(JSON.parse(next.getNote('carried-clip').body).title, '明天');
});

test('涂鸦板外框可独立拉高到两万，离线重开和联机回执不覆盖高度或正文', async t => {
  const { controller, root, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '长纸', canvasHeight: 16_000, shapes: [], edges: [], strokes: [] });
  const sketch = await store.add({ color: SKETCH_COLOR, height: 520, body });
  assert.equal(sketch.height, 520);
  assert.equal((await controller.flush()).ok, true);
  server.online = false;
  store.patch(sketch.id, { height: 20_001 });
  assert.equal(controller.getNote(sketch.id).placement.height, 20_000);
  await controller.shutdown();
  const again = setup(t, { root, server }).controller;
  await again.start();
  assert.equal(again.getNote(sketch.id).placement.height, 20_000);
  server.online = true;
  await again.start();
  assert.equal((await again.flush()).ok, true);
  assert.equal(again.getNote(sketch.id).placement.height, 20_000);
  assert.equal(again.getNote(sketch.id).body, body);
  again.place(sketch.id, { height: 450 });
  assert.equal(again.getNote(sketch.id).placement.height, 450);
  assert.equal(again.getNote(sketch.id).body, body);
});

test('启动同步界面语言，连续切换取最新值，主动整理带发起设备的语言，退出后停止同步', async t => {
  const server = fakeServer(), original = server.fetch;
  const changes = [];
  const gate = Promise.withResolvers();
  server.fetch = async (url, init) => {
    if (url.endsWith('/interface-language')) {
      changes.push(JSON.parse(init.body));
      if (changes.length === 1) await gate.promise;
      if (!server.online) throw Error('offline');
      return { status: 200, json: async () => ({}) };
    }
    return original(url, init);
  };
  let locale = 'en';
  const { controller } = setup(t, { server, interfaceLanguage: () => locale });
  await controller.start();
  assert.deepEqual(changes, [{ expectedOwnerId: 'u-alice', language: 'en' }]);
  locale = 'zh-CN';
  const pending = controller.syncInterfaceLanguage();
  gate.resolve();
  await pending;
  assert.deepEqual(changes[1], { expectedOwnerId: 'u-alice', language: 'zh-CN' });
  await controller.readReview(server.today, true);
  await controller.kb('POST', '/api/notes/kb/run');
  await controller.kb('POST', '/api/notes/kb/summary', { interfaceLanguage: 'en', tagId: 'x' });
  const actions = server.calls.filter(c => ['/api/notes/review', '/api/notes/kb/run', '/api/notes/kb/summary'].includes(c.path));
  assert.equal(actions.length, 3);
  for (const { body } of actions) {
    assert.equal(body.interfaceLanguage, 'zh-CN');
    assert.equal(body.expectedOwnerId, 'u-alice');
  }
  controller.clearIdentity();
  locale = 'en';
  await controller.syncInterfaceLanguage();
  assert.equal(changes.length, 2);
  server.current = 'bob';
  await controller.start();
  assert.deepEqual(changes.at(-1), { expectedOwnerId: 'u-bob', language: 'en' });
  server.online = false;
  locale = 'zh-CN';
  await controller.syncInterfaceLanguage();
  server.online = true;
  await controller._internals.runDayCheck();
  await new Promise(resolve => setImmediate(resolve));
  await controller._internals.runDayCheck();
  assert.deepEqual(changes.slice(3), Array(2).fill({ expectedOwnerId: 'u-bob', language: 'zh-CN' }),
    '断线后重试一次，成功后不能每次轮询都盖过另一台电脑的设置');
});

test('命令行只碰登录账号，翻历史时仍写今天，正在编辑或版本变了不盖掉原稿', async t => {
  const { createPen } = require('./pen.cjs');
  const { controller: notes, server } = setup(t);
  let idle = true;
  const call = createPen({ notes, available: () => true, town: {
    paperWidth: () => 990, paperViewport: () => ({ top: 480, height: 640 }), footprint: p => p, canEditPaper: () => idle,
  } });
  const create = text => call({ command: 'note create', text });
  await assert.rejects(create('未登录'));
  await notes.start();
  const first = await create('# 一号');
  assert.equal(first.location, '当前画面左侧');
  assert.equal(first.y, 504);
  await notes.switchDate('2026-11-08');
  const next = await create('二号');
  assert.equal(next.location, '今天画板左侧');
  assert.ok(next.y + next.height <= first.y);
  assert.notEqual(next.color, first.color);
  assert.equal(notes.snapshot().viewDate, '2026-11-08');
  const read = await call({ command: 'note read', id: first.id });
  assert.equal(read.note.text, '❖一号');
  const edit = { command: 'note update', id: first.id, version: first.version, text: '改过的**正文**', x: 45, y: 68 };
  idle = false;
  await assert.rejects(call(edit), /正在编辑/);
  idle = true;
  const changed = await call(edit);
  assert.equal(changed.x, 45);
  assert.equal(changed.y, 68);
  await assert.rejects(call(edit), /version/);
  await assert.rejects(call({ ...edit, date: '2026-11-08' }), /不接受/);
  await assert.rejects(call({ command: 'photo add', name: '非图片.png', data: 'YWFh' }), /只支持/);
  await assert.rejects(call({ command: 'note delete', id: next.id }), /不认识/);
  await notes._internals.settle();
  const rows = await call({ command: 'note list', query: '改过' });
  assert.equal(rows.notes.length, 1);
  assert.equal(rows.notes[0].version, changed.version);
  assert.equal(JSON.parse(server.note(first.id).body).text, '改过的正文');
  server.current = 'bob';
  await assert.rejects(create('禁止跨号'), /登录/);
  assert.equal(server.count(), 0);
});

test('熊 CLI 整贴加星、扣星：真实命令行走临时管道，重复操作不换编号，不盖旧版本', async t => {
  const { openPen } = require('./pen.cjs');
  const { root, controller: notes, server } = setup(t);
  await notes.start();
  let idle = true;
  const pen = await openPen(root, { notes, available: () => true, town: {
    paperWidth: () => 990, paperViewport: () => null, footprint: p => p, canEditPaper: () => idle,
  } });
  const run = require('node:util').promisify(require('node:child_process').execFile);
  async function cli(...args) {
    const { stdout } = await run(process.execPath, [path.join(__dirname, 'cli', 'doubear.cjs'),
      '--profile', root, ...args], { windowsHide: true });
    return JSON.parse(stdout);
  }
  try {
    const { id } = await cli('jot', '# 雨衣', '- **留个开口**');
    const read = async () => (await cli('note', 'read', '--id', id)).note;
    const set = (action, version, ...args) => cli('note', action, '--id', id, '--version', version, ...args);
    const before = await read();
    idle = false;
    await assert.rejects(set('star', before.version), /正在编辑/);
    idle = true;
    await assert.rejects(set('star', before.version, '--date', '2026-11-08'), /不接受/);
    await assert.rejects(set('star', before.version, '--text', '不能改正文'), /不接受/);
    const added = await set('star', before.version);
    assert.ok(added.ok && added.starred && added.changed);
    await assert.rejects(set('unstar', before.version), /version/);
    const starred = await read();
    assert.equal(starred.starred, true);
    const key = starred.marks.starNote;
    assert.match(key, /^[a-z0-9]{4,16}$/);
    const again = await set('star', added.version);
    assert.equal(again.changed, false);
    assert.equal(again.version, added.version);
    await notes._internals.settle();
    assert.equal(JSON.parse(server.note(id).body).marks.starNote, key);
    const removed = await set('unstar', added.version);
    assert.ok(removed.ok && !removed.starred && removed.changed);
    assert.equal((await set('unstar', removed.version)).changed, false);
    await notes._internals.settle();
    assert.equal(JSON.parse(server.note(id).body).marks.starNote, undefined);
    const after = await read();
    assert.equal(after.starred, false);
    assert.equal(after.version, before.version);
    assert.deepEqual(after.marks, before.marks);
    assert.equal(after.text, before.text);
  } finally {
    pen.close();
  }
});

test('熊 CLI 首次对接只核对状态，断线、主机异常、登录失效各自提示，断线不试写', async t => {
  const { controller: notes, server } = setup(t);
  const call = require('./pen.cjs').createPen({ notes, available: () => true, town: { paperWidth: () => 1020 } });
  const status = () => call({ command: 'status' });
  await notes.start();
  await notes._internals.settle();
  server.calls.length = 0;
  server.online = false;
  await assert.rejects(status(), /联系不上主机.*status/);
  await assert.rejects(call({ command: 'drink', items: ['water', 'coffee'] }), /联系不上主机/);
  assert.equal(notes.snapshot().needsLogin, false);
  server.online = true;
  server.failNext = 503;
  await assert.rejects(status(), /HTTP 503/);
  assert.equal((await status()).account, 'alice');
  assert.equal(notes.snapshot().notes.length, 0);
  server.current = null;
  await assert.rejects(status(), /登录已失效/);
  assert.equal(notes.snapshot().needsLogin, true);
  assert.deepEqual(server.calls.map(c => [c.method, c.path]), Array(5).fill(['GET', '/api/notes/status']));
});

test('熊 CLI 核对时主机已换号，拒绝沿用旧账号', async t => {
  const { controller: notes, server } = setup(t);
  await notes.start();
  server.current = 'bob';
  await assert.rejects(notes.penDay(), /账号已切换/);
  assert.equal(notes.snapshot().needsLogin, true);
});

test('饮品命令一次追加水和咖啡，沿用原位置、当天时间与统计纸的纯文本格式', async t => {
  const { createPen } = require('./pen.cjs');
  const { DRINK_COLORS } = require('./note-kinds.cjs');
  const { controller: notes, server } = setup(t);
  const call = createPen({ notes, available: () => true, now: () => new Date('2026-11-09T02:00:00Z'),
    town: { paperWidth: () => 1020, paperViewport: () => null, footprint: p => p } });
  const drink = (...items) => call({ command: 'drink', items });
  await assert.rejects(drink('coffee'), /登录/);
  await notes.start();
  const water = await notes.add({ color: WATER_COLOR, x: 16, y: 11, width: 380, height: 180, body: '09:00\n09:00' });
  await notes.switchDate('2026-11-08');
  const result = await drink('water', 'coffee');
  assert.equal(result.date, '2026-11-09');
  assert.equal(result.time, '10:00');
  assert.deepEqual(result.drinks, { water: { added: 1, total: 3 }, coffee: { added: 1, total: 1 } });
  assert.equal(notes.snapshot().viewDate, '2026-11-08');
  const page = await notes.penDay();
  assert.equal(page.notes.length, 2);
  const coffee = page.notes.find(n => n.placement.color === DRINK_COLORS[1]);
  assert.deepEqual(notes.getNote(water.noteId).placement, water.placement);
  assert.ok(coffee.placement.x >= 16 + 440);
  await notes._internals.settle();
  assert.equal(server.note(water.noteId).body, '09:00\n09:00\n10:00');
  assert.equal(server.note(coffee.noteId).body, '10:00');
  assert.equal(server.note(coffee.noteId).formatVersion, 1);
  const more = await drink('coffee', 'coffee', 'tea', 'milk');
  assert.deepEqual(more.drinks.coffee, { added: 2, total: 3 });
  assert.equal((await notes.penDay()).notes.length, 4);
  await notes._internals.settle();
  assert.equal(server.note(coffee.noteId).body, '10:00\n10:00\n10:00');
  assert.deepEqual(notes.getNote(coffee.noteId).placement, coffee.placement);
});

test('饮品命令首次同记水、普通茶、奶茶，分开累加，次日只在原账号摆回水和普通茶', async t => {
  const { createPen } = require('./pen.cjs');
  const { controller: notes, server, root } = setup(t);
  const call = createPen({ notes, available: () => true, now: () => new Date('2026-11-09T02:00:00Z'),
    town: { paperWidth: () => 1020, paperViewport: () => null, footprint: p => p } });
  await notes.start();
  assert.equal(notes.snapshot().notes.length, 0);
  const first = await call({ command: 'drink', items: ['water', 'plaintea', 'tea', 'plaintea'] });
  assert.deepEqual(first.drinks, { water: { added: 1, total: 1 }, plaintea: { added: 2, total: 2 }, tea: { added: 1, total: 1 } });
  const next = await call({ command: 'drink', items: ['plaintea'] });
  assert.deepEqual(next.drinks, { plaintea: { added: 1, total: 3 } });
  assert.ok(await notes._internals.settle());
  const page = await notes.penDay();
  assert.equal(page.notes.length, 3);
  const tea = page.notes.find(n => n.placement.color === PLAIN_TEA_COLOR);
  const water = page.notes.find(n => n.placement.color === WATER_COLOR);
  assert.deepEqual([tea.placement.width, tea.placement.height, tea.formatVersion], [240, 180, 1]);
  assert.equal(server.note(tea.noteId).body, '10:00\n10:00\n10:00');
  assert.equal(server.note(page.notes.find(n => n.placement.color === '#ecd9bd').noteId).body, '10:00');
  await notes.shutdown();

  server.today = '2026-11-10';
  server.current = 'bob';
  const { controller: reopened } = setup(t, { root, server, clock: new Date('2026-11-10T02:00:00Z') });
  await reopened.start();
  assert.equal(reopened.snapshot().notes.length, 0, '别的账号不继承水或茶');
  server.current = 'alice';
  await reopened.start();
  assert.ok(await reopened._internals.settle());
  assert.equal(reopened.snapshot().notes.length, 2);
  for (const [id, original] of [['water-2026-11-10', water], ['plaintea-2026-11-10', tea]]) {
    const row = reopened.getNote(id);
    assert.deepEqual(row.placement, { ...original.placement, z: 0 });
    assert.deepEqual([row.body, row.formatVersion], ['', 1]);
  }
});

test('饮品命令先核对整批，错名、历史、原记录异常和账号变化都不多记', async t => {
  const { createPen } = require('./pen.cjs');
  const { DRINK_COLORS } = require('./note-kinds.cjs');
  const { controller: notes, server } = setup(t);
  const call = createPen({ notes, available: () => true,
    town: { paperWidth: () => 990, paperViewport: () => null, footprint: p => p } });
  await notes.start();
  for (const items of [undefined, 'coffee', [], ['water', 'cola'], ['toString']]) {
    await assert.rejects(call({ command: 'drink', items }), /饮品名.*plaintea/);
  }
  const both = { command: 'drink', items: ['water', 'coffee'] };
  await assert.rejects(call({ ...both, date: '2026-11-08' }), /不接受/);
  await assert.rejects(call({ ...both, text: '08:32' }), /不接受/);
  const old = await notes.add({ color: DRINK_COLORS[1], body: '保留原文' });
  await assert.rejects(call(both), /格式异常/);
  assert.equal((await notes.penDay()).notes.length, 1);
  assert.equal(notes.getNote(old.noteId).body, '保留原文');
  await notes._internals.settle();
  server.current = 'bob';
  await assert.rejects(call(both), /登录/);
  assert.equal(server.count(), 0);
});

test('三贴各自保存、互不串内容；新建后即可写', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const a = await h.controller.add({ x: 50, y: 60 });
  const b = await h.controller.add({ x: 400, y: 60 });
  const c = await h.controller.add({ x: 50, y: 400 });
  assert.ok(a && b && c);
  h.controller.edit(a.noteId, 'A 的内容');
  h.controller.edit(b.noteId, 'B 的内容\n\n空行也在');
  h.controller.edit(c.noteId, 'C 的内容');
  await h.controller._internals.settle();

  assert.equal(h.server.note(a.noteId).body, 'A 的内容');
  assert.equal(h.server.note(b.noteId).body, 'B 的内容\n\n空行也在');
  assert.equal(h.server.note(c.noteId).body, 'C 的内容');
  assert.equal(h.server.count(), 3);

  const state = h.controller.snapshot();
  assert.equal(state.notes.length, 3);
  assert.equal(state.editable, true);
  assert.equal(state.pending, 0);
});

test('本机先暂存：断线时输入仍写入本机文件，恢复后自动补传', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  // 先确认空贴已单独建好，避免首次编辑并入创建请求、只生成两版。
  assert.ok(await h.controller._internals.settle());
  assert.equal(h.server.note(note.noteId).contentRev, 1);
  h.controller.edit(note.noteId, '断网时写的字');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '断网时写的字');

  h.server.online = false;
  h.controller.edit(note.noteId, '断网时写的第二段');
  await h.controller._internals.settle();
  // 主机没收到，但本机文件里有。
  assert.equal(h.server.note(note.noteId).body, '断网时写的字');
  const state = h.controller.snapshot();
  assert.equal(state.notes[0].body, '断网时写的第二段');
  assert.notEqual(state.notes[0].status, 'saved');
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(onDisk.desired.body, '断网时写的第二段');

  // 恢复连接后补传，主机内容跟上，且不丢第二次输入。
  h.server.online = true;
  await h.controller.start();
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '断网时写的第二段');
  // 创建 1 版 + 两次正文修改 = 3 个修订。
  assert.equal(h.server.note(note.noteId).contentRev, 3);
});

test('回执丢失后重试：同一 opId 不重复建贴、不重复加修订', async (t) => {
  const server = fakeServer();
  const request = server.fetch;
  const dropAfterWrite = new Set(['/api/notes/create', '/api/notes/save']);
  server.fetch = async (url, init) => {
    const response = await request(url, init);
    if (response.status === 200 && dropAfterWrite.delete(new URL(url).pathname)) throw new Error('response lost');
    return response;
  };
  const h = setup(t, { server });
  await h.controller.start();

  // 创建请求服务端已写成功，但回包丢失。
  const note = await h.controller.add();
  await h.controller._internals.settle();
  assert.equal(h.server.count(), 1);
  const created = h.server.note(note.noteId);
  assert.equal(created.contentRev, 1);

  // 重试时用的还是同一个 opId，服务端回放，不会建第二张。
  const createCalls = h.server.calls.filter((c) => c.path === '/api/notes/create');
  assert.equal(new Set(createCalls.map((c) => c.body.opId)).size, 1);
  assert.equal(createCalls.length, 2, '创建应先失败一次、再原样重试一次');

  // 保存正文回包丢失：重试沿用同一 opId，不重复增加修订。
  h.controller.edit(note.noteId, '第一段改变');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '第一段改变');
  assert.equal(h.server.note(note.noteId).contentRev, 2);
  const saveCalls = h.server.calls.filter((c) => c.path === '/api/notes/save');
  // 同一次保存的重试共用一个 opId；不同的正文改动各算一次新操作。
  const byOp = new Map();
  for (const call of saveCalls) byOp.set(call.body.opId, (byOp.get(call.body.opId) || 0) + 1);
  assert.ok([...byOp.values()].some((count) => count === 2), '应有同一 opId 的重试');
  assert.equal(h.server.note(note.noteId).contentRev, 2);
});

test('同贴发送串行，上一版延迟回执不覆盖新版或阻塞另一张贴', async (t) => {
  const server = fakeServer();
  const request = server.fetch;
  const firstSent = Promise.withResolvers();
  const release = Promise.withResolvers();
  const otherSaved = Promise.withResolvers();
  server.fetch = async (url, init) => {
    const response = await request(url, init);
    if (new URL(url).pathname === '/api/notes/save') {
      const body = JSON.parse(init.body).body;
      if (body === 'A 第一版') {
        firstSent.resolve();
        await release.promise;
      }
      if (body === 'B 第一版') otherSaved.resolve();
    }
    return response;
  };
  const h = setup(t, { server });
  await h.controller.start();
  const a = await h.controller.add();
  const b = await h.controller.add();

  h.controller.edit(a.noteId, 'A 第一版');
  try {
    await Promise.all([firstSent.promise, new Promise(resolve => setTimeout(resolve, 350))]);
    h.controller.edit(a.noteId, 'A 第二版');
    h.controller.edit(b.noteId, 'B 第一版');
    await Promise.all([otherSaved.promise, new Promise(resolve => setTimeout(resolve, 350))]);
    assert.equal(h.server.note(a.noteId).body, 'A 第一版');
    assert.equal(h.controller.snapshot().notes.find(row => row.noteId === a.noteId).body, 'A 第二版');
  } finally {
    release.resolve();
  }
  await h.controller._internals.settle();
  assert.equal(h.server.note(a.noteId).body, 'A 第二版');
  assert.equal(h.server.note(b.noteId).body, 'B 第一版');

  // 模拟“A 的回包晚到”：状态里 A 仍是本机最新内容，而不是被旧回包覆盖。
  const state = h.controller.snapshot();
  const shownA = state.notes.find((n) => n.noteId === a.noteId);
  assert.equal(shownA.body, 'A 第二版');
});

test('版本冲突不自动覆盖：本机稿保留并可显式选择', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '本机的稿');
  await h.controller._internals.settle();

  // 另一台客户端先改了这张贴（服务端版本前进）。
  const remote = h.server.notes.get(`alice:${note.noteId}`);
  remote.body = '另一处的稿';
  remote.contentRev += 1;
  remote.rowVersion += 1;

  h.controller.edit(note.noteId, '本机后来的改动');
  await h.controller._internals.settle();
  const state = h.controller.snapshot();
  const row = state.notes.find((n) => n.noteId === note.noteId);
  assert.equal(row.status, 'conflict');
  assert.equal(row.body, '本机后来的改动');
  assert.equal(row.conflict.latest.body, '另一处的稿');
  // 服务端没被本机的旧基准覆盖。
  assert.equal(h.server.note(note.noteId).body, '另一处的稿');

  // 用户选择用本机这份：显式覆盖。
  await h.controller.resolveConflict(note.noteId, 'local');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '本机后来的改动');
  assert.equal(h.controller.snapshot().notes[0].status, 'saved');
});

test('删除与在途保存：迟到旧写不复活；撤销删除恢复同一贴', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '删除前的正文');
  await h.controller._internals.settle();

  h.controller.setDeleted(note.noteId, true);
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).deleted, true);
  assert.equal(h.controller.snapshot().notes.length, 0);

  // 删除后仍有迟到的保存请求：服务端与桌面都不应复活。
  h.controller.edit(note.noteId, '迟到旧写');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).deleted, true);
  assert.equal(h.server.note(note.noteId).body, '删除前的正文');

  h.controller.setDeleted(note.noteId, false);
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).deleted, false);
  assert.equal(h.server.note(note.noteId).body, '删除前的正文');
  assert.equal(h.controller.snapshot().notes.length, 1);
});

async function savedPair(t) {
  const h = setup(t);
  const { controller, server } = h;
  await controller.start();
  const { noteId } = await controller.add({ body: '原文' });
  const assetId = 'asset-sync-0001';
  await controller.uploadImage({ assetId, name: 'test.png', mime: 'image/png', data: pngData() });
  assert.equal(await controller._internals.settle(), true);
  const note = server.notes.get(`alice:${noteId}`), asset = server.assets.get(`alice:${assetId}`);
  for (const row of [note, asset]) { row.deleted = true; row.rowVersion++; }
  return { ...h, note, asset, noteId, assetId };
}

test('远端删除只认同日同账号较新标记，离线重开仍隐藏，主机恢复后再次可见', async t => {
  const { controller, root, server, note, asset, noteId, assetId } = await savedPair(t);
  const { today, day } = server;
  const snapshot = day(today);
  for (const response of [
    { date: today, notes: [], assets: [] }, // 旧主机
    { ...snapshot, ownerId: 'u-bob' },
    { ...snapshot, date: '2026-11-08' },
    { ...snapshot, deletions: { notes: [{ noteId, rowVersion: 1 }], assets: [{ assetId, rowVersion: '9' }] } },
  ]) {
    server.day = () => response;
    await controller.switchDate(today);
    assert.equal(controller.snapshot().notes.length, 1);
    assert.equal(controller.snapshot().assets.length, 1);
  }
  server.day = day;
  await controller.switchDate(today);
  assert.equal(controller.snapshot().notes.length, 0);
  assert.equal(controller.snapshot().assets.length, 0);
  assert.equal((await controller.shutdown()).pending, 0);
  assert.equal((await controller.localStore.list('u-alice'))[0].desired.body, '原文');
  assert.equal((await controller.localStore.readAssetBytes('u-alice', assetId)).toString('base64'), pngData());
  server.online = false;
  const again = setup(t, { root, server }).controller;
  await again.start();
  assert.equal(again.snapshot().notes.length + again.snapshot().assets.length, 0);
  server.online = true;
  for (const row of [note, asset]) { row.deleted = false; row.rowVersion++; }
  note.body = '主机还原';
  await again.start();
  assert.equal(again.getNote(noteId).body, '主机还原');
  assert.equal(again.snapshot().assets[0].assetId, assetId);
});

test('等删除标记时编辑、撤销、新建或收到较新的响应，旧响应都不能清掉本机记录', async t => {
  const { controller, server, noteId, assetId } = await savedPair(t);
  const { today, day } = server;
  const first = Promise.withResolvers();
  server.day = () => first.promise;
  const loading = controller.switchDate(today);
  controller.edit(noteId, '改了');
  controller.edit(noteId, '原文');
  await controller.saveAssetPatch(assetId, { x: 333 });
  const newNote = await controller.add({ body: '后来新建' });
  const deleted = day(today);
  deleted.deletions.notes.push({ noteId: newNote.noteId, rowVersion: 99 });
  first.resolve(deleted);
  await loading;
  assert.equal(controller.getNote(noteId).body, '原文');
  assert.equal(controller.getNote(newNote.noteId).body, '后来新建');
  assert.equal(controller.snapshot().assets[0].placement.x, 333);
  const late = Promise.withResolvers();
  server.day = () => late.promise;
  const stale = controller.switchDate(today);
  server.day = () => ({ date: today, notes: [] });
  await controller.switchDate(today);
  late.resolve(day(today));
  await stale;
  assert.ok(controller.getNote(noteId));
});

test('远端删除遇到离线稿和相纸改动，保留冲突，重启和换号不自动覆盖', async t => {
  const { controller, root, server, noteId, assetId } = await savedPair(t);
  server.online = false;
  controller.edit(noteId, '离线稿');
  await controller.saveAssetPatch(assetId, { x: 310 });
  await controller._internals.settle(1);
  server.online = true;
  await controller.switchDate(server.today);
  assert.equal(controller.getNote(noteId).body, '离线稿');
  assert.equal(controller.snapshot().assets[0].placement.x, 310);
  await controller._internals.settle();
  assert.equal(controller.getNote(noteId).status, 'conflict');
  assert.equal(controller.snapshot().assets[0].status, 'conflict');
  await controller.shutdown();
  const again = setup(t, { root, server }).controller;
  await again.start();
  assert.equal(again.getNote(noteId).status, 'conflict');
  assert.equal(again.snapshot().assets[0].status, 'conflict');
  server.current = 'bob';
  await again.start();
  assert.equal(again.snapshot().notes.length + again.snapshot().assets.length, 0);
});

test('没有待传稿的客户端离线重开，连回同一主机后能自动核对身份', async t => {
  const { root, controller, server } = setup(t);
  await controller.start();
  await controller.shutdown();
  server.online = false;
  const restored = setup(t, { root, server }).controller;
  await restored.start();
  await restored._internals.runDayCheck();
  assert.equal(restored.hasVerifiedUser(), false);
  server.online = true;
  await restored._internals.runDayCheck();
  assert.equal(restored.hasVerifiedUser(), true);
  await restored.flush();
  assert.equal(restored.readyForUpgrade(), true);
});

test('图章离线改动按天保留，退出重开后换号不串，原账号联网后自动补齐', async t => {
  const { root, controller, server } = setup(t);
  const { today } = server, yesterday = '2026-11-08';
  await controller.start();
  server.online = false;
  await controller.dayMeta(today, { weather: 'sun', mood: 'good' });
  await controller.dayMeta(yesterday, { weather: 'rain', mood: 'low' });
  await controller.dayMeta(today, { weather: '', mood: 'great' });
  // 自动升级不能越过未同步的本机队列，仍可编辑和正常退出。
  assert.equal(controller.readyForUpgrade(), false);
  assert.deepEqual(await controller.shutdown({ requireSynced: true }), { ok: false, pending: 2, unsaved: [] });
  assert.equal((await controller.dayMeta(today)).mood, 'great');
  assert.deepEqual(await controller.shutdown(), { ok: true, pending: 2, unsaved: [] });
  const again = setup(t, { root, server }).controller;
  await again.start();
  assert.deepEqual(await again.dayMeta(today), { date: today, weather: '', mood: 'great', pending: true });
  assert.equal((await again.dayMeta(yesterday)).weather, 'rain');
  server.current = 'bob';
  server.online = true;
  await again.start();
  assert.equal((await again.dayMeta(today)).mood, '');
  assert.equal(await again.dayMeta(today, { accountName: 'alice', weather: 'wind' }), null);
  assert.equal(server.stamps.size, 0);
  assert.equal((await again.shutdown()).pending, 0);
  server.current = 'alice';
  const restored = setup(t, { root, server }).controller;
  await restored.start();
  await restored._internals.settle();
  assert.deepEqual(server.stamps.get(`alice:${today}`), { date: today, weather: '', mood: 'great' });
  assert.equal(server.stamps.get(`alice:${yesterday}`).weather, 'rain');
  assert.equal((await restored.localStore.readDayMeta('u-alice')).size, 0);
  assert.equal((await restored.shutdown()).pending, 0);
});

test('图章先等本机写入再放行退出，写失败不报成功也不覆盖上一次选择', async t => {
  const { root, controller, server } = setup(t);
  await controller.start();
  server.online = false;
  const store = controller.localStore, write = store.writeDayMeta.bind(store);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  store.writeDayMeta = async (...args) => {
    started.resolve();
    await release.promise;
    return write(...args);
  };
  const saving = controller.dayMeta(server.today, { weather: 'rain', mood: 'good' });
  await started.promise;
  let closed = false;
  const closing = controller.shutdown().then(result => { closed = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  release.resolve();
  assert.ok(await saving);
  assert.equal((await closing).pending, 1);
  const again = setup(t, { root, server }).controller;
  await again.start();
  again.localStore.writeDayMeta = async () => { throw new Error('模拟磁盘不可写'); };
  assert.equal(await again.dayMeta(server.today, { weather: 'wind' }), null);
  assert.equal((await again.dayMeta(server.today)).weather, 'rain');
  assert.equal((await store.readDayMeta('u-alice')).get(server.today).mood, 'good');
});

test('图章在途时连续改章，旧回执不能抹掉新选择，收起不等网络', async t => {
  const server = fakeServer(), request = server.fetch;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let sending = 0;
  server.fetch = async (url, init) => {
    const result = await request(url, init);
    if (init.method === 'POST' && url.endsWith('/day-meta') && ++sending === 1) {
      started.resolve();
      await release.promise;
    }
    return result;
  };
  const { controller } = setup(t, { server });
  await controller.start();
  await controller.dayMeta(server.today, { weather: 'sun' });
  await started.promise;
  try {
    await Promise.all([
      controller.dayMeta(server.today, { weather: 'rain' }),
      controller.dayMeta(server.today, { weather: 'wind', mood: 'great' }),
    ]);
    assert.equal(sending, 1);
    assert.equal((await controller.dayMeta(server.today)).weather, 'wind');
    assert.equal((await controller.flush()).pending, 1);
  } finally { release.resolve(); }
  await controller._internals.settle();
  assert.equal(sending, 2);
  assert.equal(server.stamps.get(`alice:${server.today}`).weather, 'wind');
  assert.equal((await controller.localStore.readDayMeta('u-alice')).size, 0);
});

test('图章回执丢失后重启沿用原操作编号，不用旧选择覆盖另一台电脑的更新', async t => {
  const server = fakeServer(), request = server.fetch;
  const sent = Promise.withResolvers();
  let lost = true;
  server.fetch = async (url, init) => {
    const res = await request(url, init);
    if (lost && init.method === 'POST' && url.endsWith('/day-meta')) {
      lost = false;
      sent.resolve();
      throw new Error('回执丢失');
    }
    return res;
  };
  const { controller, root } = setup(t, { server });
  await controller.start();
  await controller.dayMeta(server.today, { weather: 'sun' });
  await sent.promise;
  assert.equal((await controller.shutdown()).pending, 1);
  server.stamps.set(`alice:${server.today}`, { date: server.today, weather: 'snow', mood: 'okay' });
  const again = setup(t, { server, root }).controller;
  await again.start();
  await again._internals.settle();
  const ops = server.calls.filter(call => call.path.endsWith('/day-meta') && call.method === 'POST');
  assert.equal(ops.length, 2);
  assert.ok(ops[0].body.opId);
  assert.equal(ops[0].body.opId, ops[1].body.opId);
  assert.equal((await again.dayMeta(server.today)).weather, 'snow');
  assert.equal((await again.flush()).pending, 0);
});

test('图章分区不符时不读取、不补传，也不用新选择覆盖异常原稿', async t => {
  const { controller, server } = setup(t);
  const file = controller.localStore.dayMetaFile('u-alice');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = JSON.stringify({ v: 1, ownerId: 'u-bob', entries: [{ date: server.today, weather: 'rain', mood: '', opId: 'stamp-other' }] });
  fs.writeFileSync(file, raw);
  await controller.start();
  assert.equal(await controller.dayMeta(server.today), null);
  assert.equal(await controller.dayMeta(server.today, { weather: 'wind' }), null);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  assert.equal(server.stamps.size, 0);
});

test('图章界面同日换号后重新读取，旧账号和旧选择的迟到回执不回滚当前选择', async () => {
  const options = [], notices = [];
  const button = {
    classList: { toggle() {} }, setAttribute() {}, addEventListener() {},
    getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
  };
  const picker = { style: {}, dataset: {}, hidden: true, append: item => options.push(item), set innerHTML(_) { options.length = 0; } };
  const state = { accountName: 'alice', editable: true };
  const oldRead = Promise.withResolvers(), oldWrite = Promise.withResolvers();
  const context = {
    NotePair: require('../assets/looseleaf/language.js').create('zh-CN'),
    state, innerWidth: 1024, isHistory: () => false, announce: message => notices.push(message),
    document: {
      getElementById: id => id === 'stampPicker' ? picker : button,
      createElement: () => ({ dataset: {}, setAttribute() {} }), addEventListener() {},
    },
    api: { dayMeta: async (date, patch) => {
      if (patch) return patch.weather === 'sun' ? oldWrite.promise : patch;
      return state.accountName === 'alice' ? oldRead.promise : { date, weather: 'cloud' };
    } },
  };
  const source = ['board-words.js', 'town-stamps.js'].map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
  const ui = require('node:vm').runInNewContext(source + '\n({ loadDayMeta, openStampPicker, current: () => dayMeta })', context);
  const date = '2026-11-09';
  const late = ui.loadDayMeta(date);
  state.accountName = 'bob';
  await ui.loadDayMeta(date);
  oldRead.resolve({ date, weather: 'snow' });
  await late;
  assert.equal(ui.current().weather, 'cloud');
  ui.openStampPicker('weather', button);
  const saving = options[0].onclick();
  ui.openStampPicker('weather', button);
  await options[2].onclick();
  oldWrite.resolve(null);
  await saving;
  assert.equal(ui.current().weather, 'rain');
  assert.equal(notices.length, 0);
});

test('上个账号的身份文件慢写不能覆盖后来确认的账号，也不能在登出后复活', async t => {
  const { controller } = setup(t);
  const local = controller.localStore;
  const fsp = require('node:fs/promises');
  const rename = fsp.rename;
  const target = path.join(local.base, 'last-identity.json');
  let gate;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (to === target && gate) {
      const held = gate;
      gate = null;
      held.started.resolve();
      await held.release.promise;
    }
    return rename(from, to);
  });
  for (const logout of [false, true]) {
    const held = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    gate = held;
    const first = local.rememberIdentity({ id: 'u-alice', name: 'alice' }, 'Asia/Singapore');
    await held.started.promise;
    const next = logout ? local.forgetIdentity() : local.rememberIdentity({ id: 'u-bob', name: 'bob' }, 'Asia/Singapore');
    // 让较新的操作有机会先落盘，模拟旧账号文件被占用。
    await Promise.race([next, new Promise(resolve => setTimeout(resolve, 30))]);
    held.release.resolve();
    await Promise.all([first, next]);
    assert.equal((await local.lastIdentity())?.id, logout ? undefined : 'u-bob');
  }
});

test('主动登出后，延迟到达的旧登录确认不能恢复本机账号', async t => {
  const server = fakeServer();
  const fetch = server.fetch;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = false;
  server.fetch = async (url, init) => {
    const result = await fetch(url, init);
    if (hold && new URL(url).pathname === '/api/notes/status') {
      started.resolve();
      await release.promise;
    }
    return result;
  };
  const { controller, root } = setup(t, { server });
  await controller.start();
  hold = true;
  const old = controller.start();
  await started.promise;
  controller.clearIdentity();
  await controller.localStore.forgetIdentity();
  release.resolve();
  assert.equal(await old, false);
  await controller.shutdown();
  assert.equal(controller.snapshot().user, null);
  assert.equal(await controller.localStore.lastIdentity(), null);
  server.online = false;
  const again = setup(t, { root, server }).controller;
  assert.equal(await again.start(), false);
  assert.equal(again.snapshot().user, null);
});

test('主动退出账号清空当前视图，重新登录仍能读回原稿', async (t) => {
  const { controller } = setup(t);
  await controller.start();
  const note = await controller.add({ body: '我的稿' });
  assert.ok(await controller._internals.settle());
  await controller.localStore.forgetIdentity();
  controller.clearIdentity();
  const state = controller.snapshot();
  assert.equal(state.user, null);
  assert.equal(state.needsLogin, true);
  assert.deepEqual(state.notes, []);
  await controller.start();
  assert.equal(controller.getNote(note.noteId).body, '我的稿');
});

test('换账号：A 的队列在 B 登录时不显示也不发送，A 重登后仍可恢复', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const a = await h.controller.add();
  h.controller.edit(a.noteId, 'A 的私密稿');

  // 还没提交主机就切到 B。
  h.server.online = false;
  await h.controller._internals.settle();
  h.server.online = true;
  h.server.current = 'bob';
  const callMark = h.server.calls.length;
  await h.controller._internals.settle();
  await h.controller.start();
  const bobState = h.controller.snapshot();
  assert.equal(bobState.user.name, 'bob');
  assert.equal(bobState.notes.length, 0);
  // B 登录之后发出的请求里，不能有任何一条带着 A 的正文。
  const leaked = h.server.calls
    .slice(callMark)
    .filter((c) => JSON.stringify(c.body || {}).includes('A 的私密稿'));
  assert.deepEqual(leaked, [], 'B 登录时不能发送 A 的稿');

  // A 重登：原稿还在本机分区并补传。
  h.server.current = 'alice';
  await h.controller.start();
  await h.controller._internals.settle();
  assert.equal(h.server.note(a.noteId).body, 'A 的私密稿');
  const aliceState = h.controller.snapshot();
  assert.equal(aliceState.user.name, 'alice');
  assert.equal(aliceState.notes.length, 1);
});

test('401 停止补传并保留本机稿；未登录不建贴', async (t) => {
  const h = setup(t);
  h.server.current = null;
  await h.controller.start();
  await h.controller._internals.settle();
  const state = h.controller.snapshot();
  assert.equal(state.needsLogin, true);
  assert.equal(await h.controller.add(), null);

  h.server.current = 'alice';
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '会话失效前写的');
  await h.controller._internals.settle();

  // 会话被替换：后续保存回 401，桌面停止补传并保留本机稿，界面转为需重新登录。
  h.server.current = null;
  h.controller.edit(note.noteId, '会话失效后继续写');
  await h.controller._internals.settle();
  const offline = h.controller.snapshot();
  assert.equal(offline.needsLogin, true);
  assert.equal(offline.editable, false, '会话失效后不继续以旧身份写');
  const shown = offline.notes.find((n) => n.noteId === note.noteId);
  // 失效前后写下的字都留在本机，不会被丢弃。
  assert.equal(shown.body, '会话失效后继续写');
  assert.notEqual(shown.status, 'saved', '没补传成功就不能显示已保存');
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(onDisk.desired.body, '会话失效后继续写');
  // 主机上仍是失效前那版，没有被旧会话写脏。
  assert.equal(h.server.notes.get(`alice:${note.noteId}`).body, '会话失效前写的');

  // 同一账号重新认证后，原稿继续补传。
  h.server.current = 'alice';
  await h.controller.start();
  await h.controller._internals.settle();
  assert.equal(h.controller.snapshot().needsLogin, false);
  assert.equal(h.server.note(note.noteId).body, '会话失效后继续写');
});

test('跨日：今天空白、昨天留在历史；离线跨日仍归昨天', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '昨天写的');
  await h.controller._internals.settle();

  // 离线跨日：昨天的稿保持昨天的 workDate。
  h.server.online = false;
  h.server.today = '2026-11-10';
  h.advance(new Date('2026-11-09T16:30:00Z')); // Asia/Singapore 已经是 11-10 00:30
  await h.controller.start();
  const after = h.controller.snapshot();
  assert.equal(after.today, '2026-11-10');
  assert.equal(after.viewDate, '2026-11-10');
  assert.equal(after.notes.length, 0, '新的一天从空白开始');
  assert.equal(after.history[0].date, '2026-11-09');

  // 回看昨天：原稿仍在，只读。
  h.server.online = true;
  await h.controller.start();
  await h.controller.switchDate('2026-11-09');
  const history = h.controller.snapshot();
  assert.equal(history.readOnly, true);
  assert.equal(history.notes[0].body, '昨天写的');
  assert.equal(h.server.note(note.noteId).workDate, '2026-11-09');

  // 今天的新贴归今天，昨天那条不变。
  await h.controller.switchDate('2026-11-10');
  const fresh = await h.controller.add();
  h.controller.edit(fresh.noteId, '今天写的');
  await h.controller._internals.settle();
  assert.equal(h.server.note(fresh.noteId).workDate, '2026-11-10');
  assert.equal(h.server.note(note.noteId).workDate, '2026-11-09');
});

test('并发启动也不会给空白日补建规划贴', async (t) => {
  const h = setup(t);
  await Promise.all([h.controller.start(), h.controller.start()]);
  await h.controller._internals.settle();
  assert.deepEqual(h.controller.snapshot().notes.map(note => note.noteId).filter(id => id.startsWith('daily-plan-')), []);
  assert.ok(![...h.server.notes.keys()].some(key => String(key).includes('daily-plan-')), '主机上也没有');
});

test('离线跨日先等输入法结束，保留昨日原稿，新贴重开后继续补传', async (t) => {
  const h = setup(t);
  await Promise.all([h.controller.start(), h.controller.start()]);
  await h.controller._internals.settle();
  const yesterday = await h.controller.add();
  h.controller.edit(yesterday.noteId, '昨天的亲笔规划');
  await h.controller._internals.settle();

  h.server.online = false;
  h.server.today = '2026-11-10';
  h.advance(new Date('2026-11-09T16:00:01Z'));
  h.controller.holdDay('ime', true);
  await h.controller.start();
  assert.equal(h.controller.snapshot().today, '2026-11-09');
  h.controller.holdDay('ime', false);
  await Promise.all([h.controller.start(), h.controller.start()]);
  const today = h.controller.snapshot();
  assert.deepEqual(today.notes, []);
  assert.equal(today.history[0].date, yesterday.workDate);
  const added = await h.controller.add({ body: '今天离线写的规划' });
  assert.ok((await h.controller.shutdown()).ok);

  const restarted = setup(t, { root: h.root, server: h.server, clock: new Date('2026-11-09T17:00:00Z') });
  await restarted.controller.start();
  assert.deepEqual(restarted.controller.snapshot().notes.map(note => note.body), ['今天离线写的规划']);
  h.server.online = true;
  await restarted.controller.start();
  assert.ok(await restarted.controller._internals.settle());
  assert.equal(h.server.note(added.noteId).body, '今天离线写的规划');
  await restarted.controller.switchDate(yesterday.workDate);
  assert.equal(restarted.controller.snapshot().notes[0].body, '昨天的亲笔规划');
});

test('喝水一排：用过之后，新的一天在老位置摆回空的一排；撕掉今天那排，之后不再摆回', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  assert.ok(!h.controller.snapshot().notes.some(note => note.placement.color === WATER_COLOR), '没用过的人看不到');
  const water = await h.controller.add({ color: WATER_COLOR, x: 420, y: 60, width: 380, height: 180 });
  // 0.2.2 检核时的 bug：喝水一排被按 v2 交出去。存储自己改回 v1，主机收得下。
  h.controller.edit(water.noteId, '09:10\n10:32', 2);
  h.controller.place(water.noteId, { x: 460, y: 80 });
  assert.ok(await h.controller._internals.settle());
  assert.deepEqual([h.server.note(water.noteId).body, h.server.note(water.noteId).formatVersion], ['09:10\n10:32', 1], '喝水记录存进主机');
  // 咖啡一排也按 v1 存；撕掉它不会让喝水忘了老位置，它自己也不会第二天自动摆回。
  const coffee = await h.controller.add({ color: '#e6d3bf', x: 40, y: 300, width: 240, height: 180 });
  h.controller.edit(coffee.noteId, '08:30', 2);
  assert.ok(await h.controller._internals.settle());
  assert.deepEqual([h.server.note(coffee.noteId).body, h.server.note(coffee.noteId).formatVersion], ['08:30', 1], '咖啡记录存进主机');
  h.controller.setDeleted(coffee.noteId, true);
  assert.ok(await h.controller._internals.settle());

  h.server.today = '2026-11-10';
  h.advance(new Date('2026-11-09T16:00:01Z'));
  await h.controller.start();
  assert.ok(await h.controller._internals.settle());
  const next = h.controller.snapshot().notes.filter(note => note.placement.color === WATER_COLOR);
  assert.deepEqual(next.map(note => [note.noteId, note.body, note.placement.x, note.placement.y]), [['water-2026-11-10', '', 460, 80]]);
  assert.equal(h.server.note('water-2026-11-10').workDate, '2026-11-10');
  assert.ok(!h.controller.snapshot().notes.some(note => note.placement.color === '#e6d3bf'), '咖啡不自动摆回');
  await h.controller.start();
  assert.equal(h.controller.snapshot().notes.filter(note => note.placement.color === WATER_COLOR).length, 1, '重开不多摆一排');

  h.controller.setDeleted('water-2026-11-10', true);
  assert.ok(await h.controller._internals.settle());
  h.server.today = '2026-11-11';
  h.advance(new Date('2026-11-10T16:00:01Z'));
  await h.controller.start();
  assert.ok(await h.controller._internals.settle());
  assert.ok(!h.controller.snapshot().notes.some(note => note.placement.color === WATER_COLOR), '撕掉以后不再摆回');
});

test('普通茶拖出后在原位置摆回，重复打开不新增，撕掉水和茶互不影响', async t => {
  const { controller: notes, server, advance } = setup(t);
  const openDay = async day => {
    // 模拟换日前等上一轮回执落盘，避免写入保护把换日推迟到下一次检查。
    assert.ok((await notes.flush()).ok);
    server.today = day;
    advance(new Date(day + 'T02:00:00Z'));
    await notes.start();
    assert.ok(await notes._internals.settle());
  };
  await notes.start();
  const tea = await notes.add({ color: PLAIN_TEA_COLOR, x: 45, y: 60, width: 240, height: 180 });
  notes.place(tea.noteId, { x: 75, y: 160 });
  await notes.add({ color: WATER_COLOR, x: 360, y: 60, width: 380, height: 180 });
  assert.ok(await notes._internals.settle());
  await openDay('2026-11-10');
  const id = 'plaintea-2026-11-10';
  assert.deepEqual(notes.getNote(id).placement, { x: 75, y: 160, width: 240, height: 180, color: PLAIN_TEA_COLOR, z: 0 });
  notes.edit(id, '08:20', 1);
  notes.setDeleted('water-2026-11-10', true);
  assert.ok(await notes._internals.settle());
  await openDay('2026-11-10');
  assert.deepEqual(notes.snapshot().notes.map(n => [n.noteId, n.body]), [[id, '08:20']]);
  await openDay('2026-11-11');
  assert.deepEqual(notes.snapshot().notes.map(n => [n.noteId, n.body]), [['plaintea-2026-11-11', '']]);
  notes.setDeleted('plaintea-2026-11-11', true);
  await notes.add({ color: WATER_COLOR, x: 360, y: 60, width: 380, height: 180 });
  assert.ok(await notes._internals.settle());
  await openDay('2026-11-12');
  assert.deepEqual(notes.snapshot().notes.map(n => n.noteId), ['water-2026-11-12']);
});

test('离线摆回的空茶栏不覆盖别处已记的茶，两端都记过的水保留冲突', async t => {
  const { controller: notes, root, server } = setup(t);
  await notes.start();
  await notes.add({ color: PLAIN_TEA_COLOR, x: 75, y: 40, width: 240, height: 180 });
  await notes.add({ color: WATER_COLOR, x: 390, y: 40, width: 380, height: 180 });
  assert.ok(await notes._internals.settle());
  await notes.shutdown();
  server.today = '2026-11-10';
  server.online = false;
  const { controller: offline } = setup(t, { root, server, clock: new Date('2026-11-10T02:00:00Z') });
  await offline.start();
  const tea = 'plaintea-2026-11-10', water = 'water-2026-11-10';
  offline.edit(water, '10:00', 1);
  await offline._internals.settle(1);
  server.online = true;
  for (const id of [tea, water]) {
    await server.fetch('http://host.test/api/notes/create', {
      method: 'POST', body: JSON.stringify({ noteId: id, opId: id, workDate: server.today,
        body: '09:00', formatVersion: 1, placement: { ...offline.getNote(id).placement, y: 230 } }),
    });
  }
  await offline.start();
  assert.ok(await offline._internals.settle());
  assert.deepEqual([offline.getNote(tea).body, offline.getNote(tea).placement.y], ['09:00', 230]);
  assert.deepEqual([offline.getNote(water).body, offline.getNote(water).status], ['10:00', 'conflict']);
  assert.deepEqual([server.note(tea).body, server.note(water).body], ['09:00', '09:00']);
});

test('水条只为今天将摆回的顶部位置预留，已带来的涂鸦板、纸、相纸和贴纸都不压，临时避让不改明天的位置', async t => {
  const server = fakeServer(), fetch = server.fetch, day = server.day, queries = [];
  const date = '2026-11-10';
  server.fetch = (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/notes/day') queries.push(searchParams.get('waterY'));
    return fetch(url, options);
  };
  const { controller, advance } = setup(t, { server });
  const visit = async next => {
    server.today = next;
    advance(new Date(next + 'T01:00:00+08:00'));
    await controller.start();
    await controller._internals.settle();
    return controller.snapshot().notes.find(n => n.placement.color === WATER_COLOR)?.placement;
  };
  await controller.start();
  assert.equal(queries.at(-1), null);
  await controller.add({ color: WATER_COLOR, x: 30, y: 96 });
  await controller._internals.settle();
  const paper = { user: 'alice', workDate: date, contentRev: 1, rowVersion: 1, formatVersion: 1, body: '' };
  // 只有最右侧按钮会压到副本。下方依次是便利贴、旋转相纸、贴纸。
  server.notes.set('alice:copy-board', { ...paper, noteId: 'copy-board', body: imageBody(),
    source: { noteId: 'old-board', date: '2026-11-09', revision: 1 },
    placement: { x: 465, y: 38, width: 460, height: 280, color: SKETCH_COLOR } });
  server.notes.set('alice:other-note', { ...paper, noteId: 'other-note', placement: { x: 30, y: 340, height: 180 } });
  server.assets.set('alice:photo-day', { ...paper, assetId: 'photo-day', mime: 'image/png',
    placement: { x: 30, y: 575, width: 300, height: 100, rot: 90 } });
  server.day = d => ({ ...day(d), stickerLibrary: [], stickers: d === date ? [{ ...stickerShape, version: 1, y: 800 }] : [] });
  const moved = await visit(date);
  assert.ok(queries.includes('96'));
  assert.deepEqual([moved.x, moved.y], [30, 902]);
  assert.deepEqual(await visit(date), moved, '已有水条不再移动');
  assert.equal(queries.at(-1), null);
  await controller.switchDate('2026-11-09');
  assert.equal(queries.at(-1), null);
  server.notes.set('alice:old-place', { ...paper, noteId: 'old-place', workDate: '2026-11-11', placement: { x: 40, y: 80 } });
  const home = await visit('2026-11-11');
  assert.deepEqual([home.x, home.y], [30, 96], '没有接力副本也不因其它纸改变原位');
  controller.place('water-2026-11-11', { y: 97 });
  await controller._internals.settle();
  queries.length = 0;
  assert.equal((await visit('2026-11-12')).y, 97);
  assert.ok(queries.length && queries.every(y => y === null));
});

test('水和普通茶避让接力副本时互相留位，记杯后次日仍回各自原位', async t => {
  const { controller: notes, server, advance } = setup(t);
  const visit = async (day, boardY) => {
    assert.ok(await notes._internals.settle());
    assert.ok((await notes.flush()).ok);
    server.today = day;
    advance(new Date(day + 'T02:00:00Z'));
    if (boardY !== undefined) server.notes.set('alice:copy-' + day, {
      user: 'alice', workDate: day, noteId: 'copy-' + day, contentRev: 1, rowVersion: 1, formatVersion: 1,
      body: imageBody(), source: { noteId: 'old-board', date: '2026-11-09', revision: 1 },
      placement: { x: 40, y: boardY, width: 460, height: 320, color: SKETCH_COLOR },
    });
    await notes.start();
    assert.ok(await notes._internals.settle());
    return ['water-', 'plaintea-'].map(prefix => notes.getNote(prefix + day).placement.y);
  };
  await notes.start();
  await notes.add({ color: WATER_COLOR, x: 40, y: 40, width: 380 });
  await notes.add({ color: PLAIN_TEA_COLOR, x: 40, y: 360, width: 240 });
  assert.deepEqual(await visit('2026-11-10', 0), [478, 360], '水避开副本，也给茶留位');
  notes.edit('water-2026-11-10', '10:00', 1);
  assert.deepEqual(await visit('2026-11-11', 360), [40, 242], '水回原位，茶避开副本');
  notes.edit('plaintea-2026-11-11', '11:00', 1);
  assert.deepEqual(await visit('2026-11-12'), [40, 360]);
});

test('原列已满不强塞水条，腾位后优先选上下最近空档', async t => {
  const { controller, server, advance } = setup(t);
  await controller.start();
  await controller.add({ color: WATER_COLOR, x: 40, y: 290 });
  await controller._internals.settle();
  server.today = '2026-11-10';
  advance(new Date('2026-11-10T00:00:01+08:00'));
  const copy = { user: 'alice', workDate: server.today, noteId: 'copy-full', contentRev: 1, rowVersion: 1,
    formatVersion: 1, body: imageBody(), source: { noteId: 'old-board', date: '2026-11-09', revision: 1 },
    placement: { x: 40, y: 0, width: 600, height: 20000, color: SKETCH_COLOR } };
  server.notes.set('alice:copy-full', copy);
  await controller.start();
  assert.equal(controller.getNote('water-2026-11-10'), null);
  copy.placement.y = 250;
  copy.placement.height = 500;
  copy.rowVersion++;
  await controller.start();
  const moved = controller.getNote('water-2026-11-10').placement;
  assert.deepEqual([moved.x, moved.y], [40, 132]);
});

test('涂鸦板历史补星严格只改顶层星，打开知识库和现在就理先同步，邮戳回到原板', async t => {
  const server = fakeServer();
  const id = 'sketch-yesterday', date = '2026-11-08';
  const sheet = { kind: 'sketch', v: 1, title: '旧板', autoCarry: true, skipReview: true,
    shapes: [{ id: 's', kind: 'text', text: '旧稿' }], edges: [], strokes: [{ points: [[2.3123, 4.59555]] }] };
  const raw = JSON.stringify(sheet);
  const starred = JSON.stringify({ ...sheet, starNote: 'boardstar1' });
  server.notes.set('alice:' + id, { user: 'alice', workDate: date, noteId: id, placement: { color: SKETCH_COLOR },
    contentRev: 1, rowVersion: 1, formatVersion: 1, body: raw });
  const day = server.day, request = server.fetch, kbSent = [];
  server.day = d => ({ ...day(d), kbSent: d === date ? kbSent : [] });
  server.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (!path.startsWith('/api/notes/kb/')) return request(url, options);
    const key = JSON.parse(server.note(id).body).starNote;
    if (path.endsWith('/run') && key) kbSent.push(key);
    return Response.json({ pending: key ? 1 : 0, sent: kbSent.length });
  };
  const { controller } = setup(t, { server });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  await store.view(date);
  for (const patch of [{ starNote: 12345 }, { starNote: '' }, { starNote: 'invalid!' },
      { skipReview: false }, { shapes: [] }, { edges: [{}] }, { strokes: [] }, { title: '改标题' }]) {
    assert.equal(store.stars(id, JSON.stringify({ ...sheet, starNote: 'boardstar1', ...patch })).ok, false);
  }
  assert.equal(controller.editStars(id, starred, 2).ok, false);
  assert.equal(store.stars(id, starred).ok, true);
  assert.equal((await store.kb('GET', '/api/notes/kb/overview')).data.pending, 1);
  assert.equal(server.note(id).body, starred);
  assert.equal(server.calls.filter(c => c.path === '/api/notes/save').at(-1).body.formatVersion, 1);
  assert.equal(store.stars(id, raw).ok, true);
  assert.equal((await store.kb('POST', '/api/notes/kb/run', {})).data.sent, 0);
  assert.equal(server.note(id).body, raw);
  assert.equal(store.stars(id, starred).ok, true);
  assert.equal((await store.kb('POST', '/api/notes/kb/run', {})).data.sent, 1);
  assert.deepEqual(store.snapshot().kbSent, ['boardstar1']);
});

test('补星：只差星的正文才收（字、马克笔、收起要点、图片都不许变），收了照常存进主机', async (t) => {
  const h = setup(t);
  await h.controller.start();
  const note = await h.controller.add({ x: 40, y: 40 });
  const v2 = (text, marks = {}) => JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, ...marks }, images: [] });
  h.controller.edit(note.noteId, v2('第一行\n第二行', { hl: { 0: [[0, 2]] } }), 2);
  assert.ok(await h.controller._internals.settle());

  const starred = v2('第一行\n第二行', { hl: { 0: [[0, 2]] }, star: { 1: 'abc123' }, starNote: 'note12' });
  assert.deepEqual(h.controller.editStars(note.noteId, starred, 2), { ok: true });
  assert.ok(await h.controller._internals.settle());
  assert.equal(h.server.note(note.noteId).body, starred, '星存进主机');

  for (const [label, body] of [
    ['改了字', v2('第一行改了\n第二行', { hl: { 0: [[0, 2]] }, star: { 1: 'abc123' } })],
    ['改了马克笔', v2('第一行\n第二行', { star: { 1: 'abc123' } })],
    ['改了收起要点', v2('第一行\n第二行', { hl: { 0: [[0, 2]] }, fold: [0], star: { 1: 'abc123' } })],
    ['坏 JSON', '{"version":2,'],
  ]) {
    assert.equal(h.controller.editStars(note.noteId, body, 2).ok, false, label);
  }
  assert.equal(h.controller.snapshot().notes.find(n => n.noteId === note.noteId).body, starred, '不收的不改');
  // v1 的旧纯文本也能补星：变成 v2，字一样。
  const old = await h.controller.add({ x: 80, y: 80 });
  h.controller.edit(old.noteId, '旧的一行', 1);
  assert.ok(await h.controller._internals.settle());
  assert.equal(h.controller.editStars(old.noteId, v2('旧的一行', { starNote: 'old123' }), 2).ok, true);

  // Batch 3：补星校验不得漏掉 autoCarry / skipReview 标记。
  const flagged = await h.controller.add({ x: 100, y: 100 });
  const baseFlagBody = v2('有标记的一张', { autoCarry: true, skipReview: true });
  h.controller.edit(flagged.noteId, baseFlagBody, 2);
  assert.equal(h.controller.editStars(flagged.noteId, v2('有标记的一张', { autoCarry: false, skipReview: true, starNote: 's111' }), 2).ok, false, '改了 autoCarry 必须拒绝');
  assert.equal(h.controller.editStars(flagged.noteId, v2('有标记的一张', { autoCarry: true, skipReview: false, starNote: 's222' }), 2).ok, false, '改了 skipReview 必须拒绝');
  assert.equal(h.controller.editStars(flagged.noteId, v2('有标记的一张', { autoCarry: true, skipReview: true, starNote: 's333' }), 2).ok, true, '保持原标记仅补星应放行');
  assert.equal((await h.controller.flush()).ok, true);
});

test('过去的日子挪位置（用户 11-25）：只收 x、y，存进主机；今天的贴、别的字段都不走这条路', async (t) => {
  const h = setup(t);
  await h.controller.start();
  const note = await h.controller.add({ x: 40, y: 40 });
  h.controller.edit(note.noteId, '昨天的一张', 1);
  assert.ok(await h.controller._internals.settle());
  assert.equal(h.controller.placeHistory(note.noteId, { x: 300, y: 200 }).ok, false, '今天的贴走平常的摆放');
  h.server.today = '2026-11-11';
  h.advance(new Date('2026-11-10T16:00:01Z'));
  await h.controller.start();
  assert.ok(await h.controller._internals.settle());
  await h.controller.switchDate('2026-11-10');
  const before = h.server.note(note.noteId);
  assert.deepEqual(h.controller.placeHistory(note.noteId, { x: 300, y: 200, width: 999, color: '#000000' }), { ok: true });
  assert.ok(await h.controller._internals.settle());
  const after = h.server.note(note.noteId);
  assert.deepEqual([after.placement.x, after.placement.y], [300, 200], '位置存进主机');
  assert.deepEqual([after.placement.width, after.placement.color, after.body], [before.placement.width, before.placement.color, before.body], '大小、颜色、字都不动');
  assert.equal(h.controller.placeHistory(note.noteId, { width: 500 }).ok, false, '没有 x、y 的不收');
  assert.equal(h.controller.placeHistory('no-such-note', { x: 1, y: 1 }).ok, false);
});

test('昨天的相纸可以离线挪位置，重开补交后原日期、尺寸、胶带和多行批注不变', async t => {
  const { controller, server, root } = setup(t);
  const adapter = createStickyNotesAdapter({ notes: controller });
  const assetId = 'past-photo-01', date = '2026-11-08';
  const placement = { x: 50, y: 40, width: 260, height: 270, size: 100, rot: -15, frame: 'sage-tape',
    tapeLayout: 'top-right', tapeCount: 2, labelDate: date, labelText: '雨后\n路边的小花' };
  server.assets.set('alice:' + assetId, { assetId, user: 'alice', workDate: date, noteId: null, rowVersion: 1, deleted: false, placement });
  await adapter.start();
  await adapter.view(date);
  assert.equal(adapter.snapshot().editable, false);
  assert.equal(adapter.patch(assetId, { rot: 90 }).ok, false);
  assert.equal((await controller.saveAssetPatch(assetId, { deleted: true, labelText: '' })).ok, false);
  server.online = false;
  const moved = await adapter.moveHistory(assetId, { x: 234, y: 321, rot: 90, width: 1000, labelText: '', deleted: true }, 'photo');
  assert.equal(moved.ok, true);
  const expected = { ...placement, x: 234, y: 321 };
  assert.deepEqual(adapter.snapshot().items[0].placement, expected);
  await adapter.view('2026-11-07');
  assert.equal((await adapter.moveHistory(assetId, { x: 1 }, 'photo')).ok, false);
  await controller.shutdown();
  server.online = true;
  const next = setup(t, { server, root }).controller;
  await next.start();
  assert.ok(await next._internals.settle());
  const stored = server.assets.get('alice:' + assetId);
  assert.deepEqual(stored.placement, expected);
  assert.equal(stored.workDate, date);
  assert.equal(stored.rowVersion, 2);
  assert.equal(stored.deleted, false);
  await next.switchDate(date);
  assert.deepEqual(next.snapshot().assets[0].placement, expected);
});

test('统计纸藏起来的饮品：每个账号记在本机，重开还在；不认识的饮品不收，清空就忘掉', async (t) => {
  const h = setup(t);
  await h.controller.start();
  assert.deepEqual(await h.controller.hiddenDrinks(null), []);
  assert.deepEqual(await h.controller.hiddenDrinks(['water', 'water', 'beer', 'coffee', 'tea', 'plaintea']), ['water', 'coffee', 'tea', 'plaintea']);
  const restarted = setup(t, { root: h.root, server: h.server });
  await restarted.controller.start();
  assert.deepEqual(await restarted.controller.hiddenDrinks(null), ['water', 'coffee', 'tea', 'plaintea'], '重开以后还藏着');
  assert.deepEqual(await restarted.controller.hiddenDrinks([]), []);
  const tools = JSON.parse(fs.readFileSync(path.join(h.root, 'sticky-m2', 'tools.json'), 'utf8'));
  assert.equal(tools['u-alice'].hiddenDrinks, undefined, '清空后不留空字段');
});

// 模拟旧版设备已有的规划贴，新版只读写已有内容，不主动新建。
async function seedOldPlan(server, body) {
  const noteId = `daily-plan-${server.today}`;
  const response = await server.fetch('http://host.test/api/notes/create', {
    method: 'POST', body: JSON.stringify({ noteId, opId: 'old-plan', workDate: server.today, body, placement: cleanPlacement({}) }),
  });
  assert.equal(response.status, 200);
  return noteId;
}

test('能读旧版的规划贴，删除后新设备不补建', async (t) => {
  const server = fakeServer();
  const id = await seedOldPlan(server, '另一端已填写');
  const second = setup(t, { server });
  await second.controller.start();
  assert.equal(second.controller.snapshot().notes[0].body, '另一端已填写');
  second.controller.setDeleted(id, true);
  await second.controller._internals.settle();
  const third = setup(t, { server });
  await third.controller.start();
  assert.equal(third.controller.snapshot().notes.length, 0);
  assert.equal(server.note(id).deleted, true);
});

test('离线规划补传遇到另一端先填写，保留本机稿和主机稿', async (t) => {
  const host = setup(t);
  await host.controller.start();
  await host.controller._internals.settle();
  const id = `daily-plan-${host.server.today}`;
  const blank = { body: '', formatVersion: 1, placement: cleanPlacement({}), deleted: false };
  // 直接写入旧版本尚未成功创建的离线稿，走正式的分区恢复路径。
  await host.controller.localStore.write('u-alice', {
    ownerId: 'u-alice', workDate: host.server.today, noteId: id, created: false,
    synced: { ...blank, contentRev: 0, rowVersion: 0 }, desired: { ...blank, body: '本机离线填写' },
  });
  await host.controller.shutdown();
  host.server.online = false;
  const offline = setup(t, { root: host.root, server: host.server });
  await offline.controller.start();
  // 先让离线这台真的在断线时试发一次，再恢复联网。
  await offline.controller._internals.settle(1);

  host.server.online = true;
  await seedOldPlan(host.server, '另一台先提交');
  await offline.controller.start();
  assert.equal(host.server.note(id).body, '另一台先提交');
  await offline.controller._internals.settle();
  assert.equal(offline.controller.snapshot().notes[0].body, '本机离线填写');
  assert.equal(offline.controller.snapshot().notes[0].status, 'conflict');
  assert.equal(host.server.note(id).body, '另一台先提交');
});

test('正常收起前等待本机落盘；本机写失败时不报假成功', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '要落盘的字');

  const result = await h.controller.flush();
  assert.equal(result.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(onDisk.desired.body, '要落盘的字');

  // 让本机目录不可写：状态必须显示“未保存”，不能假装成功。
  await h.controller.start();
  h.controller.edit(note.noteId, '写不进去的字');
  const dir = h.localDir();
  const target = path.join(dir, `${note.noteId}.json`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true }); // 用同名目录占位，写入必然失败
  h.controller.edit(note.noteId, '这段一定写不进本机');
  await h.controller._internals.settle();
  const state = h.controller.snapshot();
  const row = state.notes.find((n) => n.noteId === note.noteId);
  assert.equal(row.status, 'unsaved');
  assert.match(state.error, /本机暂存失败/);
  const hidden = await h.controller.flush();
  assert.equal(hidden.ok, false, '本机没写成功时不能放行收起');
});

test('正式与样例隔离：不读写 M1 文件', async (t) => {
  const h = setup(t);
  const m1 = path.join(h.root, 'sticky-m1.json');
  fs.writeFileSync(m1, JSON.stringify({ version: 1, items: [{ id: 'old-1', html: 'M1 旧内容' }] }), 'utf8');
  const before = fs.readFileSync(m1, 'utf8');
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '正式内容');
  await h.controller._internals.settle();
  assert.equal(fs.readFileSync(m1, 'utf8'), before, 'M1 文件不能被正式模式改写');
  assert.equal(fs.existsSync(path.join(h.root, 'sticky-m1-mode.json')), false);
  // 正式稿写在自己的分区里。
  assert.ok(fs.existsSync(path.join(h.localDir(), `${note.noteId}.json`)));
});

test('迁移/打包覆盖：新文件进入应用清单，页面引用齐全', () => {
  const packageFiles = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'))).build.files;
  const expected = ['notes-local.cjs', 'sticky-notes-adapter.cjs', 'town.html', 'town.css', 'town.js'];
  for (const name of expected) {
    assert.ok(packageFiles.includes(name), `${name} 在 package.json`);
    assert.ok(fs.existsSync(path.join(__dirname, name)), `${name} 存在`);
  }
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  assert.ok(html.includes('town.css'));
  assert.ok(html.includes('town.js'));
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.ok(main.includes("require('./notes-local.cjs')"));
});

test('日界与摆放清洗：时区取自然日，越界值被夹住', () => {
  assert.equal(dayKeyInZone(new Date('2026-11-09T16:30:00Z'), 'Asia/Singapore'), '2026-11-10');
  assert.equal(dayKeyInZone(new Date('2026-11-09T15:59:00Z'), 'Asia/Singapore'), '2026-11-09');
  const p = cleanPlacement({ x: -10, y: 90000, width: 9999, height: 1, color: '#123', z: -5 });
  assert.equal(p.x, 0);
  assert.equal(p.y, 20_000);
  assert.equal(p.width, 760);
  assert.equal(p.height, 180);
  assert.equal(p.color, '#fff0ad');
  assert.equal(p.z, 0);
});

test('旧主机没有便利贴接口：明确提示，不静默降级为样例，也不假装已保存', async (t) => {
  const server = fakeServer();
  server.fetch = async () => ({ status: 404, json: async () => ({ error: 'not found' }) });
  const { controller, root } = setup(t, { server });
  await controller.start();
  const state = controller.snapshot();
  assert.equal(state.needsLogin, false);
  assert.equal(state.editable, false);
  assert.match(state.error, /旧版本/);
  assert.equal(await controller.add(), null, '旧主机上不能新建并假装保存');
  // 不写 M1 样例文件，也不创建样例数据。
  assert.equal(fs.existsSync(path.join(root, 'sticky-m1.json')), false);
});

test('断线重开：按上次确认过的账号接回本机稿，不发送、不归给别的账号', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '已经保存到主机的第一版');
  await h.controller._internals.settle();
  // 服务已确认过身份，本机记下 last-identity。
  const identityFile = path.join(h.root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'last-identity.json');
  assert.ok(fs.existsSync(identityFile), '服务确认身份后应记下本机身份');

  // 断线后再写：只有本机稿，服务没有这一版。
  h.server.online = false;
  h.controller.edit(note.noteId, '断线后写下的，只在本地');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '已经保存到主机的第一版');
  const localOnly = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(localOnly.desired.body, '断线后写下的，只在本地');

  // 模拟“进程被杀后重开”：新实例、同一 root，但主机仍不可达。
  const { controller: second } = setup(t, { root: h.root, server: h.server });
  await second.start();
  const state = second.snapshot();
  assert.equal(state.user?.id, 'u-alice', '应按上次确认的账号接回');
  assert.equal(state.notes.length, 1);
  assert.equal(state.notes[0].body, '断线后写下的，只在本地');
  assert.notEqual(state.notes[0].status, 'saved', '没补传成功前不能显示已保存');

  // 恢复连接后自动补传，且不重复建贴。
  h.server.online = true;
  await second.start();
  await second._internals.settle();
  assert.equal(h.server.count(), 1);
  assert.equal(h.server.note(note.noteId).body, '断线后写下的，只在本地');
});

test('旧日补传：昨天没提交成功的创建/修改，跨日后仍归昨天，且不阻塞今天', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();

  // 断线状态下新建并写入：创建请求根本没发出去。
  h.server.online = false;
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '昨天写了一半');
  await h.controller._internals.settle();
  assert.equal(h.server.count(), 0, '断线时主机上还没有这张贴');
  assert.equal(h.controller.snapshot().notes[0].workDate, '2026-11-09');

  // 跨日：先不补传，今天应当空白且可以立刻写。
  h.server.today = '2026-11-10';
  h.advance(new Date('2026-11-09T16:40:00Z'));
  h.server.online = true;
  const todayState = h.controller.snapshot();
  assert.equal(todayState.today, '2026-11-10');
  assert.equal(todayState.notes.length, 0, '跨日后今天空白');
  const fresh = await h.controller.add();
  h.controller.edit(fresh.noteId, '今天新写');
  await h.controller._internals.settle();

  // 昨天的队列仍在，补传后仍归昨天，不变成今天的新贴。
  await h.controller.start();
  await h.controller._internals.settle();
  const yRow = h.server.notes.get(`alice:${note.noteId}`);
  assert.equal(yRow.workDate, '2026-11-09', '补传不能改归属');
  assert.equal(yRow.body, '昨天写了一半');
  const tRow = h.server.notes.get(`alice:${fresh.noteId}`);
  assert.equal(tRow.workDate, '2026-11-10');

  // 昨天在历史里可见，今天仍只有今天那张。
  const history = h.controller.snapshot().history;
  assert.ok(history.some((row) => row.date === '2026-11-09'));
  await h.controller.switchDate('2026-11-09');
  const yView = h.controller.snapshot();
  assert.equal(yView.readOnly, true);
  assert.equal(yView.notes[0].body, '昨天写了一半');
  // 历史里不提供新建（回到今天才行）。
  await h.controller.switchDate('2026-11-10');
  assert.equal(await h.controller.add({ body: '今天第二张' }) !== null, true);
});

test('退出流程：flush 等到本机写完成才返回，本机写失败时 ok=false', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '退出前最后一段');
  // 不手动 settle：直接 flush 必须自己等到落盘完成。
  const result = await h.controller.flush();
  assert.equal(result.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(onDisk.desired.body, '退出前最后一段');

  // 本机目录不可写：flush 必须报 ok=false，让调用方拒绝退出/收起。
  const dir = h.localDir();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, `${note.noteId}.json`), { recursive: true });
  h.controller.edit(note.noteId, '这段写不进本机');
  const blocked = await h.controller.flush();
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.unsaved, [note.noteId]);
});

/* ---------------- 2B：图片先落本机、断线重开与幂等补传 ---------------- */

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const pngData = () => PNG_BYTES.toString('base64');

const imageShape = (assetId, id = '插图') => ({ id, kind: 'image', assetId, x: 30, y: 60, w: 96, h: 64, seed: 9 });
const imageBody = (...shapes) => JSON.stringify({ kind: 'sketch', v: 1, title: '春游', shapes, edges: [], strokes: [] });
const sketchUpload = (paper, assetId) => ({ assetId, noteId: paper.id, workDate: paper.day, name: '花.png', mime: 'image/png', data: pngData() });

const customArt = 'u-00000000-1234-1234-1234-123456789abc';
const stickerShape = { kind: 'sticker', id: 'leaf_1', art: 'tulip', x: 20, y: 44, w: 70, h: 80, weight: 3, rim: '#fff7DF', seed: 9 };
const stickerDay = { owner: 'alice', workDate: '2026-11-09' };

test('整纸剪贴通道与本机草稿联测，三类纸在同步回执后仍能撤销', async t => {
  const { controller } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const ipc = new (require('node:events').EventEmitter)();
  ipc.handle = (name, fn) => { ipc[name] = fn; };
  const ops = require('./town-paper-ops.cjs').installPaperOps(ipc, store, () => store.snapshot(),
    (state, data) => state.editable && state.accountName === data.owner && state.today === data.workDate);
  t.after(store.subscribe(ops.sync));
  const note = await store.add({});
  const sketch = await store.add({ color: SKETCH_COLOR, body: imageBody(), width: 700, height: 470 });
  const photo = 'photo-full-sheet';
  assert.ok((await store.uploadImage({ ...sketchUpload(note, photo), noteId: null })).ok);
  const find = id => store.snapshot().items.find(item => item.id === id);
  const { accountName: owner, today: workDate } = store.snapshot();
  for (const id of [note.id, sketch.id, photo]) {
    const { x, y } = find(id);
    for (const cut of [true, false]) {
      const data = { owner, workDate, token: require('node:crypto').randomUUID() };
      ipc.emit('town:paper-copy', {}, { ...data, id, cut });
      const result = await ipc['town:paper-paste']({}, { ...data, x: 120, y: 9900 });
      assert.ok(result.ok, id);
      assert.equal(result.id === id, cut);
      assert.equal(find(result.id).y, 9900);
      assert.ok(await controller._internals.settle());
      assert.ok(ipc['town:paper-undo']({}, { ...data, id: result.id }).ok, id);
      if (!cut) assert.equal(find(result.id), undefined);
      assert.deepEqual([find(id).x, find(id).y], [x, y]);
    }
  }
});

test('整纸复制便利贴和独立相纸：保留样式、正文和批注，副本单独编辑和删除', async t => {
  const { controller, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ width: 420, height: 350, color: '#e4dff3' });
  const marks = { v: 1, hl: { 0: [[0, 2]] }, pri: [0], fold: [], skipReview: true };
  const original = { version: 2, text: '春游', images: [], marks: { ...marks, star: { 0: 'abc123' }, starNote: 'memo12', autoCarry: true } };
  const body = JSON.stringify(original);
  assert.equal(store.patch(paper.id, { body }).ok, true);
  const point = { x: 210, y: 780 };
  const copy = await store.duplicatePaper(paper.id, point, () => true);
  assert.equal(copy.ok, true);
  const note = store.floating(copy.id);
  assert.notEqual(copy.id, paper.id);
  assert.deepEqual(JSON.parse(note.body), { ...original, marks });
  assert.equal(note.formatVersion, 2);
  assert.deepEqual([note.x, note.y, note.width, note.height, note.color], [210, 780, 420, 350, paper.color]);
  assert.equal(store.floating(paper.id).body, body);

  const placement = { x: 440, y: 322, width: 280, height: 220, size: 120, rot: 8, frame: 'sage-tape',
    tapeLayout: 'sides', tapeCount: 2, labelDate: paper.day, labelText: '花开了' };
  const photoId = 'photo-original-01';
  await store.uploadImage({ ...sketchUpload(paper, photoId), noteId: null, placement });
  const photo = await store.duplicatePaper(photoId, point, () => true);
  assert.equal(photo.ok, true);
  assert.notEqual(photo.id, photoId);
  const find = id => store.snapshot().items.find(item => item.id === id);
  assert.deepEqual(find(photo.id).placement, { ...placement, ...point });
  assert.equal(await store.assetUrl(photo.id), 'data:image/png;base64,' + pngData());
  assert.equal(store.patch(photo.id, { labelText: '第二张' }).ok, true);
  assert.equal(find(photo.id).placement.labelText, '第二张');
  assert.deepEqual(find(photoId).placement, placement);
  assert.equal(await controller._internals.settle(), true);
  assert.equal(server.assets.get('alice:' + photo.id).placement.labelText, '第二张');
  store.remove(photo.id);
  store.remove(copy.id);
  assert.equal(await controller._internals.settle(), true);
  assert.equal(server.assets.get('alice:' + photo.id).deleted, true);
  assert.equal(server.assets.get('alice:' + photoId).deleted, false);
  assert.equal(server.note(copy.id).deleted, true);
  assert.equal(server.note(paper.id).body, body);
});

test('整纸复制另一台电脑上传的相纸，断线复用原图缓存，翻页和换号中止本次落盘', async t => {
  const server = fakeServer();
  const id = 'other-device-01', workDate = '2026-11-09';
  server.assets.set('alice:' + id, { assetId: id, user: 'alice', workDate, noteId: null, name: '花.png',
    mime: 'image/png', rowVersion: 1, placement: { labelText: '春\n天' } });
  const fetch = server.fetch;
  server.fetch = async (url, init) => server.online && new URL(url).pathname === '/api/notes/asset'
    ? { status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => PNG_BYTES }
    : fetch(url, init);
  const { controller } = setup(t, { server });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  assert.equal(await store.assetUrl(id), 'data:image/png;base64,' + pngData());
  assert.equal((await store.flush()).ok, true);
  const local = controller.localStore;
  assert.equal(await local.readAssetBytes('u-alice', id), null);
  server.online = false;
  const point = { x: 150, y: 240 };
  const copy = await store.duplicatePaper(id, point, () => true);
  assert.equal(copy.ok, true);
  assert.deepEqual(await local.readAssetBytes('u-alice', copy.id), PNG_BYTES);
  server.online = true;
  assert.equal(await controller._internals.settle(), true);
  assert.equal(server.assets.get('alice:' + copy.id).placement.labelText, '春\n天');
  const write = local.writeAssetBytes.bind(local);
  for (const change of ['day', 'account']) {
    const ready = Promise.withResolvers(), resume = Promise.withResolvers();
    local.writeAssetBytes = async (owner, next, data) => {
      await write(owner, next, data);
      ready.resolve(next);
      await resume.promise;
    };
    const pending = store.duplicatePaper(copy.id, point, () => true);
    const next = await ready.promise;
    try {
      if (change === 'day') await store.view('2026-11-08');
      else { server.current = 'bob'; await store.start(); }
    } finally { resume.resolve(); }
    assert.equal((await pending).ok, false);
    assert.equal(await local.readAssetBytes('u-alice', next), null);
    assert.equal(await local.readAssetBytes('u-bob', next), null);
    assert.equal(server.assets.size, 2);
    assert.equal(store.snapshot().items.length, 0);
    if (change === 'day') await store.view(workDate);
  }
});

test('整纸复制未上传的带图涂鸦板，离线重开仍可读，编辑、补传、撤销均不动原件', async t => {
  const { controller, server, root } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  server.online = false;
  const paper = await store.add({ color: SKETCH_COLOR, width: 700, height: 950 });
  const first = 'source-photo-01';
  assert.equal((await store.uploadImage(sketchUpload(paper, first))).ok, true);
  const sheet = { ...JSON.parse(imageBody(stickerShape, imageShape(first), imageShape(first, '图二'))),
    edges: [{ fromId: stickerShape.id, toId: '图二' }], autoCarry: true, starNote: 'star01', skipReview: true };
  const body = JSON.stringify(sheet);
  assert.equal(store.patch(paper.id, { body }).ok, true);
  const copy = await store.duplicatePaper(paper.id, { x: 12, y: 1400 }, () => true);
  assert.equal(copy.ok, true);
  const copied = JSON.parse(store.floating(copy.id).body);
  const [sticker, picture, other] = copied.shapes;
  assert.notEqual(sticker.id, stickerShape.id);
  assert.deepEqual(copied.edges, [{ fromId: sticker.id, toId: '图二' }]);
  assert.equal(copied.autoCarry, undefined);
  assert.equal(copied.starNote, undefined);
  assert.equal(copied.skipReview, true);
  assert.notEqual(picture.assetId, first);
  assert.equal(other.assetId, picture.assetId);
  assert.equal(await store.sketchImageUrl(copy.id, first), '');
  assert.equal(await store.sketchImageUrl(paper.id, picture.assetId), '');
  const edited = JSON.stringify({ ...copied, title: '第二张' });
  assert.equal(store.patch(copy.id, { body: edited }).ok, true);
  assert.equal((await store.flush()).ok, true);
  await controller.shutdown();
  assert.equal(server.assets.size, 0);
  const restored = setup(t, { server, root }).controller;
  const reopened = createStickyNotesAdapter({ notes: restored });
  await reopened.start();
  assert.equal(reopened.floating(copy.id).body, edited);
  assert.equal(await reopened.sketchImageUrl(copy.id, picture.assetId), 'data:image/png;base64,' + pngData());
  server.online = true;
  await reopened.start();
  assert.equal(await restored._internals.settle(), true);
  assert.equal(server.assets.size, 2);
  assert.equal(server.assets.get('alice:' + picture.assetId).noteId, copy.id);
  assert.equal(server.note(copy.id).body, edited);
  reopened.remove(copy.id);
  assert.equal(await restored._internals.settle(), true);
  assert.equal(server.note(copy.id).deleted, true);
  assert.equal(server.note(paper.id).body, body);
  assert.equal(await reopened.sketchImageUrl(paper.id, first), 'data:image/png;base64,' + pngData());
});

test('整纸复制途中失效或落盘出错，不发布半张纸，清掉本次新图，保留原图', async t => {
  const { controller, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const ids = ['paper-image-01', 'paper-image-02'];
  for (const id of ids) await store.uploadImage(sketchUpload(paper, id));
  const body = imageBody(imageShape(ids[0]), imageShape(ids[1], '图二'));
  assert.equal(store.patch(paper.id, { body }).ok, true);
  assert.equal(await controller._internals.settle(), true);
  const local = controller.localStore;
  const write = local.write.bind(local);
  const bytes = local.writeAssetBytes.bind(local);
  for (const fail of [true, false]) {
    const staged = [];
    let valid = true;
    local.writeAssetBytes = async (owner, id, data) => {
      staged.push(id);
      await bytes(owner, id, data);
      if (fail && staged.length === 2) throw Error('模拟磁盘已满');
    };
    local.write = async (owner, record) => { await write(owner, record); valid = false; };
    const result = await store.duplicatePaper(paper.id, { x: 123, y: 456 }, () => valid);
    assert.equal(result.ok, false);
    assert.equal(staged.length, 2);
    assert.equal((await local.list('u-alice')).length, 1);
    assert.deepEqual((await local.listAssetRecords('u-alice')).map(a => a.assetId).sort(), ids);
    for (const id of staged) assert.equal(await local.readAssetBytes('u-alice', id), null);
    assert.equal(store.snapshot().items.length, 1);
    assert.equal(store.floating(paper.id).body, body);
  }
  assert.equal(server.notes.size, 1);
  assert.equal(server.assets.size, 2);
});

test('收藏模板的本机分区隔离主机和账号，断线重开仍能取到同一册', async t => {
  const { controller, root, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  assert.equal(store.snapshot().templateScope, '');
  await store.start();
  const scope = store.snapshot().templateScope;
  assert.match(scope, /^[0-9a-f]{64}$/);
  server.current = 'bob';
  await store.start();
  assert.notEqual(store.snapshot().templateScope, scope);
  server.current = null;
  await store.start();
  assert.equal(store.snapshot().templateScope, '');
  server.current = 'alice';
  await store.start();
  assert.equal(store.snapshot().templateScope, scope);
  await controller.shutdown();
  server.online = false;
  const offline = setup(t, { root, server }).controller;
  await offline.start();
  assert.equal(offline.snapshot().templateScope, scope);
  await offline.shutdown();
  server.online = true;
  const other = setup(t, { root, server, serverUrl: 'http://second-host.test' }).controller;
  await other.start();
  assert.notEqual(other.snapshot().templateScope, scope);
});

test('贴纸上传只记一次，可立即入纸，画板翻历史时浮窗仍可用，断线重开只取本账号缓存', async t => {
  const { controller, root, server, localDir } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  server.sticker = async (_, { name, mime }) => ({ art: customArt, name, mime });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const flower = { ...stickerShape, art: customArt };
  const upload = { ...stickerDay, action: 'upload', name: '花.png', mime: 'image/png', data: pngData() };
  const read = { ...stickerDay, action: 'read', art: customArt };
  const pic = { ok: true, url: 'data:image/png;base64,' + pngData() };
  assert.equal(store.patch(paper.id, { body: imageBody(flower) }).ok, false, '未入库的图案不能写进纸');
  assert.equal(store.patch(paper.id, { body: imageBody(stickerShape) }).ok, true);
  await store.view('2026-11-08');
  for (const patch of [{ workDate: '2026-11-08' }, { mime: 'image/gif' }, { owner: 'bob' }, { data: '../私密' }]) {
    assert.equal((await store.sticker({ ...upload, ...patch })).ok, false);
  }
  server.dropStickerAck = true;
  assert.deepEqual(await store.sticker(upload), { ok: true, art: customArt });
  const uploads = server.calls.filter(row => row.path.endsWith('sticker/upload'));
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0].body.expectedOwnerId, 'u-alice');
  assert.equal(uploads[0].body.opId, uploads[1].body.opId);
  assert.deepEqual(store.snapshot().stickerLibrary, [{ art: customArt, name: '花.png' }]);
  assert.deepEqual(await store.sticker({ ...read, workDate: '2026-11-08' }), pic);
  assert.equal(store.patch(paper.id, { body: imageBody(flower) }, true).ok, true);
  assert.equal(await controller._internals.settle(), true);
  assert.equal(server.note(paper.id).body, imageBody(flower));
  await controller.shutdown();
  server.online = false;
  const again = createStickyNotesAdapter({ notes: setup(t, { root, server }).controller });
  await again.start();
  assert.deepEqual(await again.sticker(read), pic);
  const cache = path.join(path.dirname(localDir()), 'stickers');
  assert.deepEqual(fs.readFileSync(path.join(cache, customArt)), PNG_BYTES);
  assert.ok(!fs.readFileSync(path.join(cache, 'index.json'), 'utf8').includes(pngData()));
  const builtin = { ...stickerShape, id: 'cloud-2', art: 'cloud' };
  assert.equal(again.patch(paper.id, { body: imageBody(flower, stickerShape) }).ok, false, '同一纸内实例编号不能重复');
  for (const patch of [{ version: 0 }, { weight: 5 }, { rim: '#fff' }, { data: pngData() }, { art: '未知' }]) {
    assert.equal(again.patch(paper.id, { body: imageBody({ ...flower, ...patch }) }).ok, false);
  }
  assert.equal(again.patch(paper.id, { body: imageBody(flower, builtin) }).ok, true, '普通草图离线可编辑');
  server.online = true;
  server.current = 'bob';
  await again.start();
  assert.deepEqual(again.snapshot().stickerLibrary, []);
  assert.equal((await again.sticker(read)).ok, false);
  assert.equal((await again.sticker({ ...read, owner: 'bob' })).ok, false);
  assert.equal(server.calls.filter(row => row.path.endsWith('sticker/read')).length, 0);
});

test('画板贴纸独立摆放与删除，入纸去掉版本，拖回沿用原编号和主机新版本，失败不留补传', async t => {
  const { controller, server } = setup(t);
  let version = 0;
  server.sticker = async (action, input) => {
    const note = action === 'move' && server.notes.get('alice:' + input.noteId);
    if (note) { note.contentRev++; note.rowVersion++; note.body = input.body; }
    version++;
    return { sticker: !input.sticker || (note && !input.toBoard) ? null : { ...input.sticker, version }, note };
  };
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const place = { ...stickerDay, action: 'place', sticker: { ...stickerShape, version: 0 } };
  assert.equal((await store.sticker(place)).ok, true);
  assert.deepEqual(store.snapshot().items, []);
  assert.deepEqual(store.snapshot().stickers, [{ ...stickerShape, version: 1 }]);
  assert.equal((await store.sticker(place)).ok, false, '旧行版不覆盖');
  const changed = { ...stickerShape, version: 1, x: 80 };
  assert.equal((await store.sticker({ ...place, sticker: changed })).ok, true);
  const row = store.snapshot().stickers[0];
  const paper = await store.add({ color: SKETCH_COLOR });
  const input = { ...stickerDay, action: 'move', noteId: paper.id, original: paper.body, body: imageBody(stickerShape), toBoard: false, sticker: row };
  assert.equal((await store.sticker({ ...input, sticker: { ...row, x: 42 } })).ok, false, '入纸时仍须核对原画板坐标');
  const counts = [];
  store.subscribe(state => counts.push(state.stickers.length + JSON.parse(state.items.find(item => item.id === paper.id).body).shapes.length));
  server.dropStickerAck = true;
  assert.equal((await store.sticker(input)).ok, true);
  const moves = server.calls.filter(row => row.path.endsWith('sticker/move'));
  assert.equal(moves.length, 2);
  assert.deepEqual(moves[0].body, moves[1].body);
  assert.equal(moves[0].body.baseRev, 1);
  assert.equal(moves[0].body.baseVersion, 2);
  assert.deepEqual(moves[0].body.sticker, { ...stickerShape, x: 80 });
  assert.deepEqual(store.snapshot().stickers, []);
  assert.equal(store.floating(paper.id).body, input.body);
  const out = { ...input, original: input.body, body: input.original, toBoard: true, sticker: place.sticker };
  assert.equal((await store.sticker({ ...out, original: input.original })).ok, false);
  server.online = false;
  assert.match((await store.sticker(out)).error, /连上主机/);
  server.online = true;
  await controller._internals.settle();
  assert.equal(server.calls.filter(row => row.path.endsWith('sticker/move')).length, 2);
  assert.equal((await store.sticker(out)).ok, true);
  assert.deepEqual(store.snapshot().stickers, [{ ...stickerShape, version: 4 }]);
  assert.equal(store.floating(paper.id).body, paper.body);
  assert.ok(counts.length > 0 && counts.every(n => n === 1), '同一轮广播里只有一张贴纸');
  assert.equal((await store.sticker({ ...place, sticker: store.snapshot().stickers[0], remove: true })).ok, true);
  assert.deepEqual(store.snapshot().stickers, []);
});

test('另一台桌面从主机读入历史贴纸，切号后丢弃迟到原图，不把旧图写进新账号', async t => {
  const { controller, server, localDir } = setup(t);
  const day = server.day, date = '2026-11-08';
  const row = { ...stickerShape, art: customArt, version: 9 };
  const receive = Promise.withResolvers(), finish = Promise.withResolvers();
  server.day = d => ({ ...day(d), stickers: d === date ? [row] : [],
    stickerLibrary: server.current === 'alice' ? [{ art: customArt, name: '一朵花' }] : [] });
  server.sticker = async (action, query) => {
    receive.resolve({ action, query });
    await finish.promise;
    return new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } });
  };
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  await store.view(date);
  assert.deepEqual(store.snapshot().stickers, [row]);
  assert.deepEqual(store.snapshot().items, []);
  assert.equal((await store.sticker({ ...stickerDay, action: 'place', sticker: row, workDate: date, remove: true })).ok, false);
  const pending = store.sticker({ ...stickerDay, workDate: date, action: 'read', art: customArt });
  try {
    assert.deepEqual(await receive.promise, { action: 'read', query: { expectedOwnerId: 'u-alice', art: customArt } });
    server.current = 'bob';
    await store.start();
  } finally { finish.resolve(); }
  assert.equal((await pending).ok, false);
  assert.deepEqual(store.snapshot().stickers, []);
  assert.deepEqual(store.snapshot().stickerLibrary, []);
  assert.equal(fs.existsSync(path.join(localDir(), '..', '..', 'u-bob', 'stickers', customArt)), false);
});

test('草图与画板互拖只改同一原图的归属，丢回执不重复移动，保留原相纸尺寸、样式和多行批注', async t => {
  const { server, root, controller } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const assetId = 'move-same-asset';
  const first = imageShape(assetId);
  const original = imageBody(first, imageShape(assetId, '另一处'));
  assert.equal((await store.uploadImage(sketchUpload(paper, assetId))).ok, true);
  assert.equal(store.patch(paper.id, { body: original }).ok, true);
  const placement = { x: 90, y: 100, width: 240, height: 260, frame: 'yellow-tape', tapeLayout: 'sides', tapeCount: 2 };
  const out = { noteId: paper.id, assetId, workDate: paper.day, owner: 'alice', original, body: paper.body, toBoard: true, placement };
  const back = { noteId: paper.id, assetId, workDate: paper.day, owner: 'alice', original: paper.body, body: imageBody(first), toBoard: false };
  const photo = () => store.snapshot().items.find(row => row.kind === 'photo');
  const snapshots = [];
  store.subscribe(state => {
    const hasPhoto = state.items.some(row => row.id === assetId);
    const onPaper = state.items.find(row => row.id === paper.id)?.body.includes(assetId);
    snapshots.push([hasPhoto, onPaper]);
  });
  server.dropMoveAck = true;
  assert.equal((await store.moveSketchImage(out)).ok, true);
  assert.equal(photo().id, assetId);
  assert.equal(photo().placement.frame, placement.frame);
  assert.equal(photo().placement.labelDate, paper.day);
  assert.equal(await store.sketchImageUrl(paper.id, assetId), '');
  const labelText = '第一行\n第二行\n第三行';
  const previous = { width: 320, height: 300, size: 85, rot: -12, frame: 'pink-tape', tapeLayout: 'top-left', tapeCount: 1,
    labelText, labelDate: '秋天' };
  assert.equal(store.patch(assetId, previous).ok, true);
  assert.equal((await store.moveSketchImage(back)).ok, true, '先补齐刚改过的相纸批注和样式');
  assert.equal(photo(), undefined);
  assert.equal(await store.assetUrl(assetId), '');
  assert.equal(await store.sketchImageUrl(paper.id, assetId), 'data:image/png;base64,' + pngData());
  assert.equal((await store.moveSketchImage({ ...out, original: back.body })).ok, true);
  assert.deepEqual(photo().placement, { ...previous, x: 50, y: 80 });
  assert.equal(snapshots.every(([onBoard, onPaper]) => onBoard !== onPaper), true, '一次广播只能出现在一边');
  const moves = server.calls.filter(c => c.path === '/api/notes/sketch-move').map(c => c.body);
  assert.deepEqual(moves.map(m => [m.toBoard, m.baseRev, m.baseRow]), [[true, 2, 1], [true, 2, 1], [false, 3, 3], [true, 4, 4]]);
  assert.deepEqual(moves[0], moves[1]);
  assert.equal(Object.hasOwn(moves[2], 'placement'), false);
  assert.equal(moves.every(m => m.expectedOwnerId === 'u-alice' && m.assetId === assetId && !Object.hasOwn(m, 'data')), true);
  assert.equal(server.calls.filter(c => c.path === '/api/notes/asset/create').length, 1);
  assert.equal(server.assets.size, 1);
  assert.equal((await store.flush()).pending, 0);
  await controller.shutdown();
  server.online = false;
  const offline = createStickyNotesAdapter({ notes: setup(t, { root, server }).controller });
  await offline.start();
  assert.equal(offline.floating(paper.id).body, paper.body);
  assert.equal(await offline.assetUrl(assetId), 'data:image/png;base64,' + pngData());
  assert.deepEqual(offline.snapshot().items.find(row => row.id === assetId).placement, { ...previous, x: 50, y: 80 });
});

test('移动相纸遇到错账号、日期、旧稿、断线或版本冲突，原图留在原处，不排队重发', async t => {
  const { server, controller } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const assetId = 'stay-on-board-001';
  await store.uploadImage({ ...sketchUpload(paper, assetId), noteId: null });
  await controller._internals.settle();
  const move = { owner: 'alice', workDate: paper.day, noteId: paper.id, assetId, original: paper.body,
    body: imageBody(imageShape(assetId)), toBoard: false };
  for (const patch of [{ owner: 'bob' }, { workDate: '2026-11-08' }, { original: imageBody() }, { body: paper.body }]) {
    assert.equal((await store.moveSketchImage({ ...move, ...patch })).ok, false);
  }
  server.online = false;
  assert.match((await store.moveSketchImage(move)).error, /连上主机/);
  server.online = true;
  assert.equal(server.calls.some(c => c.path === '/api/notes/sketch-move'), false);
  server.assets.get('alice:' + assetId).rowVersion++;
  assert.equal((await store.moveSketchImage(move)).ok, false);
  assert.equal(await controller._internals.settle(), true);
  assert.equal((await store.flush()).pending, 0);
  assert.equal(store.floating(paper.id).body, paper.body);
  assert.equal(await store.sketchImageUrl(paper.id, assetId), '');
  assert.equal(await store.assetUrl(assetId), 'data:image/png;base64,' + pngData());
  assert.equal(server.calls.filter(c => c.path === '/api/notes/sketch-move').length, 1);
});

test('等待移动回执时避免同纸重入、覆盖相纸和提前刷新，切号丢弃迟到回执', async t => {
  const server = fakeServer();
  const fetch = server.fetch;
  const received = Promise.withResolvers(), finish = Promise.withResolvers();
  server.fetch = async (url, init) => {
    const reply = await fetch(url, init);
    if (new URL(url).pathname === '/api/notes/sketch-move') {
      received.resolve();
      await finish.promise;
    }
    return reply;
  };
  const { controller } = setup(t, { server });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const assetId = 'moving-still-001';
  await store.uploadImage({ ...sketchUpload(paper, assetId), noteId: null });
  const move = { owner: 'alice', workDate: paper.day, noteId: paper.id, assetId, original: paper.body,
    body: imageBody(imageShape(assetId)), toBoard: false };
  const delayed = store.moveSketchImage(move);
  try {
    await received.promise;
    assert.equal((await store.moveSketchImage(move)).ok, false);
    assert.equal((await controller.saveAssetPatch(assetId, { x: 425 })).ok, false);
    await store.start();
    assert.equal(store.floating(paper.id).body, paper.body);
    assert.equal(await store.assetUrl(assetId), 'data:image/png;base64,' + pngData());
    server.current = 'bob';
    await store.start();
  } finally { finish.resolve(); }
  assert.equal((await delayed).ok, false);
  assert.deepEqual(store.snapshot().items, []);
  assert.equal(await store.sketchImageUrl(paper.id, assetId), '');
  assert.equal(await controller.localStore.readAssetBytes('u-bob', assetId), null);
  server.current = 'alice';
  await store.start();
  assert.equal(store.floating(paper.id).body, move.body);
  assert.equal(await store.assetUrl(assetId), '');
  assert.equal(await store.sketchImageUrl(paper.id, assetId), 'data:image/png;base64,' + pngData());
  assert.equal(server.calls.filter(c => c.path === '/api/notes/sketch-move').length, 1);
});

test('草图离线建纸插图，跨日重开按建纸、传图、存完整正文的顺序补交', async t => {
  const { server, root, controller } = setup(t);
  await controller.start();
  await controller.shutdown();
  server.online = false;
  const offline = setup(t, { server, root }).controller;
  const store = createStickyNotesAdapter({ notes: offline });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const assetId = 'sketch-offline-001';
  const label = { kind: 'rect', id: '框', text: '花' };
  const body = imageBody(label, imageShape(assetId));
  assert.equal((await store.uploadImage(sketchUpload(paper, assetId))).ok, true);
  assert.equal(store.patch(paper.id, { body }).ok, true);
  assert.equal((await store.flush()).ok, true);
  const [meta] = await offline.localStore.listAssetRecords('u-alice');
  assert.equal(meta.noteId, paper.id);
  assert.equal(meta.uploaded, false);
  assert.equal(JSON.stringify(await offline.localStore.list('u-alice')).includes(pngData()), false);
  await offline.shutdown();

  server.today = '2026-11-10';
  const restored = setup(t, { server, root, clock: new Date('2026-11-10T02:00Z') }).controller;
  const reopened = createStickyNotesAdapter({ notes: restored });
  await reopened.start();
  await reopened.view(paper.day);
  assert.deepEqual(reopened.snapshot().items.map(row => row.kind), ['note']);
  assert.equal(reopened.snapshot().items[0].body, body);
  assert.equal(await reopened.sketchImageUrl(paper.id, assetId), 'data:image/png;base64,' + pngData());
  assert.equal((await reopened.uploadImage(sketchUpload(paper, 'sketch-hist-002'))).ok, false);
  server.calls.length = 0;
  server.online = true;
  await reopened.start();
  assert.equal(await restored._internals.settle(), true);
  const calls = server.calls.filter(call => call.method === 'POST');
  assert.deepEqual(calls.map(call => call.path), ['/api/notes/create', '/api/notes/asset/create', '/api/notes/save']);
  assert.equal(calls.every(call => call.body.expectedOwnerId === 'u-alice' && call.body.noteId === paper.id), true);
  assert.equal(calls[0].body.body, imageBody(label));
  assert.equal(calls[1].body.workDate, paper.day);
  assert.equal(calls[1].body.opId, meta.opId);
  assert.equal(calls[1].body.data, pngData());
  assert.equal(server.note(paper.id).body, body);
  assert.equal(server.note(paper.id).contentRev, 2);
});

test('草图离线插图后马上撕掉，先补交原图与完整正文，撤回撕纸后原图仍在', async t => {
  const { controller, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  await controller._internals.settle();
  server.online = false;
  const first = 'sketch-first-001', second = 'sketch-second-02';
  for (const assetId of [first, second]) assert.equal((await store.uploadImage(sketchUpload(paper, assetId))).ok, true);
  const body = imageBody(imageShape(first));
  assert.equal(store.patch(paper.id, { body: imageBody(imageShape(first), imageShape(second, '另一张')) }).ok, true);
  assert.equal(store.patch(paper.id, { body }).ok, true);
  store.remove(paper.id);
  await store.flush();
  server.calls.length = 0;
  server.online = true;
  await store.start();
  assert.equal(await controller._internals.settle(), true);
  const posts = server.calls.filter(c => c.method === 'POST');
  assert.equal(posts.at(-1).path, '/api/notes/delete');
  assert.equal(server.note(paper.id).deleted, true);
  assert.equal(server.note(paper.id).body, body);
  assert.equal(await store.sketchImageUrl(paper.id, first), '');
  controller.setDeleted(paper.id, false);
  assert.equal(await controller._internals.settle(), true);
  assert.equal(server.note(paper.id).deleted, false);
  assert.equal(server.assets.size, 2);
  assert.equal(await store.sketchImageUrl(paper.id, first), 'data:image/png;base64,' + pngData());
});

test('历史页里今天的浮窗插图，丢失回执继续补传，撤销重做不复制图片也不改相纸', async t => {
  const server = fakeServer();
  const fetch = server.fetch;
  const assetId = 'sketch-float-001';
  let lost = false;
  server.fetch = async (url, init) => {
    const result = await fetch(url, init);
    if (!lost && new URL(url).pathname === '/api/notes/asset/create' && JSON.parse(init.body).assetId === assetId) {
      lost = true;
      throw new Error('回执丢失');
    }
    return result;
  };
  const { controller } = setup(t, { server });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  const paper = await store.add({ color: SKETCH_COLOR });
  const other = await store.add({ color: SKETCH_COLOR });
  const text = await store.add();
  const photoId = 'photo-board-0101';
  const photo = { ...sketchUpload(paper, photoId), noteId: null };
  assert.equal((await store.uploadImage(photo)).ok, true);
  assert.equal(await controller._internals.settle(), true);
  assert.equal((await store.uploadImage(sketchUpload(text, assetId))).ok, false);
  assert.equal((await store.uploadImage(sketchUpload(paper, photoId))).ok, false);
  assert.equal((await store.uploadImage({ ...sketchUpload(paper, assetId), workDate: '2026-11-08' })).ok, false);
  await store.view('2026-11-08');
  assert.equal((await store.uploadImage(sketchUpload(paper, assetId))).ok, true);
  assert.equal(await store.sketchImageUrl(other.id, assetId), '');
  assert.equal(await store.sketchImageUrl(paper.id, photoId), '');
  assert.equal(await store.assetUrl(assetId), '');
  const shape = imageShape(assetId);
  for (const invalid of [imageShape(photoId), { ...shape, src: pngData() }, { ...shape, w: 0 }]) {
    assert.equal(store.patch(paper.id, { body: imageBody(invalid) }, true).ok, false);
  }
  assert.equal(store.floating(paper.id).body, paper.body);
  const body = imageBody(shape, imageShape(assetId, '同一张图'));
  for (const value of [body, imageBody(), body]) {
    const before = controller.snapshot().sketchPhotoKey;
    assert.equal(store.patch(paper.id, { body: value }, true).ok, true);
    const pending = controller.snapshot().sketchPhotoKey;
    assert.notEqual(pending, before, '跨日浮窗增减板图，照片墙立即刷新');
    assert.equal(await controller._internals.settle(), true);
    assert.notEqual(controller.snapshot().sketchPhotoKey, pending, '最后一张移除后也要等到主机确认再刷新');
    assert.equal(server.note(paper.id).body, value);
    assert.equal(await store.sketchImageUrl(paper.id, assetId), 'data:image/png;base64,' + pngData());
  }
  const calls = server.calls.filter(c => c.method === 'POST' && c.body.noteId === paper.id);
  assert.deepEqual(calls.map(c => c.path), ['/api/notes/create', '/api/notes/asset/create', '/api/notes/asset/create',
    '/api/notes/save', '/api/notes/save', '/api/notes/save']);
  assert.equal(calls[1].body.opId, calls[2].body.opId);
  assert.equal(server.assets.size, 2);
  const visible = controller.snapshot().sketchPhotoKey;
  assert.equal(store.patch(paper.id, { body: imageBody({ ...shape, x: shape.x + 5 }) }, true).ok, true);
  assert.equal(await controller._internals.settle(), true);
  assert.equal(controller.snapshot().sketchPhotoKey, visible, '同一原图重复引用或移动，不重读照片墙');
  assert.deepEqual((await controller.penDay()).assets.map(row => row.assetId), [photoId]);
  await store.view(paper.day);
  assert.equal(store.placePhoto(assetId, { x: 20 }).ok, false);
  assert.deepEqual(store.snapshot().items.filter(item => item.kind === 'photo').map(item => item.id), [photoId]);
  assert.equal(await store.assetUrl(photoId), 'data:image/png;base64,' + pngData());
});

test('换电脑按需取草图原图，切号时丢弃迟到结果，带到今天换编号且能离线重开', async t => {
  const server = fakeServer();
  const source = { user: 'alice', noteId: 'sketch-older-002', workDate: '2026-11-08', formatVersion: 1,
    placement: { color: SKETCH_COLOR }, contentRev: 1, rowVersion: 1,
    body: imageBody(imageShape('sketch-source-01'), imageShape('sketch-source-02', '第二张')) };
  const image = { user: 'alice', assetId: 'sketch-source-01', noteId: source.noteId, workDate: source.workDate, mime: 'image/png', rowVersion: 1 };
  const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  server.notes.set('alice:' + source.noteId, source);
  server.assets.set('alice:' + image.assetId, image);
  server.assets.set('alice:sketch-source-02', { ...image, assetId: 'sketch-source-02', mime: 'image/gif' });
  const requested = Promise.withResolvers(), finish = Promise.withResolvers();
  let reads = 0;
  const fetch = server.fetch;
  server.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (server.online && pathname === '/api/notes/asset') {
      reads++;
      requested.resolve(searchParams.get('expectedOwnerId'));
      await finish.promise;
      if (searchParams.get('id') === 'sketch-source-02') return {
        status: 200, headers: { get: () => 'image/gif' }, arrayBuffer: async () => Buffer.from(gif, 'base64'),
      };
      return { status: 200, headers: { get: () => image.mime }, arrayBuffer: async () => PNG_BYTES };
    }
    if (pathname === '/api/notes/reuse') {
      const { noteId, workDate, expectedOwnerId } = JSON.parse(init.body);
      const asset = { ...image, assetId: 'sketch-copied-01', noteId, workDate };
      const other = { ...asset, assetId: 'sketch-copied-02', mime: 'image/gif' };
      const note = { ...source, noteId, workDate, body: imageBody(imageShape(asset.assetId), imageShape(other.assetId, '第二张')) };
      server.notes.set('alice:' + noteId, note);
      server.assets.set('alice:' + asset.assetId, asset);
      server.assets.set('alice:' + other.assetId, other);
      return { status: expectedOwnerId === 'u-alice' ? 200 : 401, json: async () => ({ note, attachedAssets: [other, asset] }) };
    }
    return fetch(url, init);
  };
  const { root, controller } = setup(t, { server });
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  await store.view(source.workDate);
  assert.equal(reads, 0);
  const delayed = store.sketchImageUrl(source.noteId, image.assetId);
  assert.equal(await requested.promise, 'u-alice');
  server.current = 'bob';
  await store.start();
  finish.resolve();
  assert.equal(await delayed, '');
  assert.equal(await store.sketchImageUrl(source.noteId, image.assetId), '');
  assert.equal(await controller.localStore.readAssetBytes('u-bob', image.assetId), null);
  server.current = 'alice';
  await store.start();
  await store.view(source.workDate);
  assert.equal(await store.sketchImageUrl(source.noteId, image.assetId), 'data:image/png;base64,' + pngData());
  assert.equal(await store.sketchImageUrl(source.noteId, 'sketch-source-02'), 'data:image/gif;base64,' + gif);
  await store.flush();
  assert.match((await store.reuseHistory(source.noteId)).error, /更新主机/);
  assert.equal(server.notes.size, 1, '旧主机不应先建一张缺图副本');
  server.sketchImages = true;
  const { note } = await store.reuseHistory(source.noteId);
  assert.equal(store.snapshot().viewDate, source.workDate);
  assert.equal(store.snapshot().items[0].body, source.body);
  assert.equal(note.body, imageBody(imageShape('sketch-copied-01'), imageShape('sketch-copied-02', '第二张')));
  assert.equal(await store.sketchImageUrl(note.id, image.assetId), '');
  assert.equal(await store.sketchImageUrl(source.noteId, 'sketch-copied-01'), '');
  await store.view(store.snapshot().today);
  assert.deepEqual(store.snapshot().items.map(item => [item.id, item.body]), [[note.id, note.body]]);
  await controller.shutdown();
  server.online = false;
  const again = setup(t, { root, server }).controller;
  const offline = createStickyNotesAdapter({ notes: again });
  await offline.start();
  assert.equal(offline.floating(note.id).body, note.body);
  assert.equal(await offline.sketchImageUrl(note.id, 'sketch-copied-01'), 'data:image/png;base64,' + pngData());
  assert.equal(await offline.sketchImageUrl(note.id, 'sketch-copied-02'), 'data:image/gif;base64,' + gif);
  assert.equal(await offline.sketchImageUrl(source.noteId, image.assetId), 'data:image/png;base64,' + pngData());
  assert.equal(reads, 3);
});

async function wallSetup(t, { upload = true } = {}) {
  const server = fakeServer();
  const fetch = server.fetch;
  const assetId = 'asset-wall-0001';
  const item = { assetId, rowVersion: 1, workDate: server.today, mime: 'image/png' };
  const marker = { assetId, rowVersion: 2, workDate: server.today, purged: true };
  const calls = [];
  server.fetch = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (server.gone && pathname === '/api/notes/asset/place') return { status: 410, json: async () => marker };
    if (!pathname.startsWith('/api/notes/photos') && pathname !== '/api/notes/asset') return fetch(url, init);
    const body = init.body ? JSON.parse(init.body) : Object.fromEntries(searchParams);
    if (searchParams.getAll('tag').length > 1) body.tag = searchParams.getAll('tag');
    if (searchParams.getAll('topic').length > 1) body.topic = searchParams.getAll('topic');
    calls.push({ path: pathname, body });
    const reply = (data, status = 200) => ({ status, json: async () => data });
    const ownerId = 'u-' + server.current;
    if (body.expectedOwnerId !== ownerId) return reply({}, 401);
    if (pathname === '/api/notes/photos') return reply({ ownerId, items: [{ ...item }], ...server.wallPage });
    if (pathname === '/api/notes/photos/tag') return reply({ ok: true, assetId, tags: [body.tag] });
    if (pathname === '/api/notes/photos/purge') return reply(await (server.purge?.() || { ok: true, ...marker }));
    return { status: 200, headers: { get: () => item.mime }, arrayBuffer: async () => server.image?.() || PNG_BYTES };
  };
  const nativeImage = { createFromBuffer: () => ({
    isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toPNG: () => PNG_BYTES,
  }) };
  const h = setup(t, { server, nativeImage });
  const adapter = createStickyNotesAdapter({ notes: h.controller });
  assert.equal(adapter.photoOwner(), null);
  await adapter.start();
  if (upload) {
    await h.controller.uploadImage({ assetId, mime: item.mime, data: pngData() });
    assert.equal(await h.controller._internals.settle(), true);
  }
  return { ...h, adapter, assetId, marker, calls };
}

test('照片墙只可读本次账号列出的图，标签与翻页只转发允许的字段，换号丢弃迟到的原图', async t => {
  const { adapter, server, assetId, calls } = await wallSetup(t, { upload: false });
  assert.equal(adapter.photoOwner(), 'u-alice');
  assert.equal(await adapter.photoImage(assetId, true), '');
  assert.equal((await adapter.photoWall('unknown')).status, 400);
  assert.equal((await adapter.photoWall('list', { tag: '线稿 & 色彩', cursor: 'a+b', limit: 60, url: '忽略' })).status, 200);
  assert.deepEqual(calls[0].body, { expectedOwnerId: 'u-alice', tag: '线稿 & 色彩', cursor: 'a+b', limit: '60' });
  assert.equal((await adapter.photoWall('tag', { assetId, tag: '日常', action: 'add', expectedOwnerId: 'u-bob' })).status, 200);
  assert.deepEqual(calls[1].body, { expectedOwnerId: 'u-alice', assetId, tag: '日常', action: 'add' });
  const pair = ['线稿 & 色彩', '游戏,场景'];
  assert.equal((await adapter.photoWall('list', { tag: pair })).status, 200);
  assert.deepEqual(calls[2].body, { expectedOwnerId: 'u-alice', tag: pair });
  assert.equal((await adapter.photoWall('list', { tag: ['游戏', null] })).status, 400);
  const sent = Promise.withResolvers(), done = Promise.withResolvers();
  server.image = () => { sent.resolve(); return done.promise; };
  const pending = adapter.photoImage(assetId, true);
  await sent.promise;
  server.current = 'bob';
  await adapter.start();
  done.resolve(PNG_BYTES);
  assert.equal(await pending, '');
  assert.equal(adapter.photoOwner(), 'u-bob');
  assert.equal(await adapter.photoImage(assetId, true), '');
  server.current = 'alice';
  assert.equal((await adapter.photoWall('list')).status, 401);
  assert.equal(adapter.photoOwner(), null);
});

test('照片墙按重复参数转交主题，拒绝旧主机忽略条件后的列表和原图权限', async t => {
  const { adapter, server, assetId, calls } = await wallSetup(t, { upload: false });
  const list = input => adapter.photoWall('list', { scope: 'wall', ...input });
  for (const topics of [null, 'plants', [null], [''], ['plants&tag=别的']])
    assert.equal((await list({ topics })).status, 400);
  assert.equal((await list({ scope: 'all', topics: ['plants'] })).status, 400);
  assert.equal((await list({ tag: Array.from({ length: 30 }, (_, n) => '签' + n), topics: ['plants'] })).status, 400);
  assert.equal(calls.length, 0);
  const input = { tag: ['像素画', 'Codex'], topics: ['animals', 'plants', 'plants'], cursor: 'next' };
  assert.equal((await list(input)).status, 502);
  assert.deepEqual(calls[0].body, { expectedOwnerId: 'u-alice', scope: 'wall', cursor: 'next',
    tag: input.tag, topic: ['animals', 'plants'] });
  server.wallPage = { scope: 'wall', total: 1 };
  assert.equal((await list(input)).status, 502);
  const topics = [{ id: 'plants', count: 1, total: 4 }, { id: 'animals', count: 0, total: 2 }];
  server.wallPage.facets = { tags: [], topics };
  assert.equal((await list(input)).status, 502);
  assert.equal(await adapter.photoImage(assetId, true), '');
  topics[1].count = 1;
  assert.deepEqual((await list(input)).data.facets, server.wallPage.facets);
  assert.equal(await adapter.photoImage(assetId, true), 'data:image/png;base64,' + pngData());
  server.wallPage = { scope: 'wall', total: 0, items: [], facets: { tags: [], topics: [] } };
  assert.equal((await list({ tag: Array(31).fill('像素画'), topics: ['plants'] })).status, 200);
  server.wallPage = {};
  assert.equal((await list({ topics: [] })).status, 200);
  assert.deepEqual(calls.at(-1).body, { expectedOwnerId: 'u-alice', scope: 'wall' });
});

test('墙上读取未在本机打开过的历史板图，须核实主机能力和来源，换号丢弃回执', async t => {
  const { adapter, server, assetId, calls } = await wallSetup(t, { upload: false });
  const noteId = 'sketch-wall-001', workDate = '2025-02-28';
  const item = { assetId, noteId, workDate, mime: 'image/png', bytes: PNG_BYTES.length, rowVersion: 2 };
  const list = () => adapter.photoWall('list', { scope: 'wall' });
  assert.equal((await adapter.photoWall('list', { scope: 'invalid' })).status, 400);
  assert.equal((await list()).data.items.length, 1); // 老主机的独立相纸
  assert.equal(calls[0].body.scope, 'wall');
  assert.equal(await adapter.photoImage(assetId, true), 'data:image/png;base64,' + pngData());
  const historical = { ...item, assetId: 'asset-historical-01' };
  server.wallPage = { items: [historical] };
  assert.deepEqual((await list()).data.items, []);
  assert.equal(await adapter.photoImage(historical.assetId, true), '');
  server.wallPage.scope = 'all';
  assert.equal((await list()).status, 502);
  server.wallPage.scope = 'wall';
  assert.deepEqual((await list()).data.items, [historical]);
  assert.equal(await adapter.photoImage(historical.assetId), 'data:image/png;base64,' + pngData());
  assert.deepEqual(calls.at(-1), { path: '/api/notes/photos/image',
    body: { expectedOwnerId: 'u-alice', scope: 'all', noteId, date: workDate, rowVersion: '2', digest: '0', id: historical.assetId } });
  assert.equal((await adapter.photoWall('tag', { scope: 'wall', assetId: historical.assetId, date: workDate, action: 'add', tag: '壁纸' })).status, 200);
  assert.equal(calls.at(-1).body.scope, 'wall');
  assert.equal(calls.at(-1).body.date, workDate);
  assert.equal((await adapter.photoWall('purge', { scope: 'wall', assetId: historical.assetId, baseRow: 2 })).status, 409);
  const sent = Promise.withResolvers(), done = Promise.withResolvers();
  server.image = () => { sent.resolve(); return done.promise; };
  const pending = adapter.photoImage(historical.assetId, true);
  await sent.promise;
  server.current = 'bob';
  await adapter.start();
  done.resolve(PNG_BYTES);
  assert.equal(await pending, '');
  assert.equal(await adapter.photoImage(historical.assetId), '');
});

test('照片墙多来源组不允许永久删除，独立图删除保留墙范围', async t => {
  const { adapter, server, assetId, calls } = await wallSetup(t);
  const single = { assetId, rowVersion: 1, workDate: server.today, mime: 'image/png' };
  const purge = () => adapter.photoWall('purge', { scope: 'wall', assetId, baseRow: 1 });
  for (const protection of [{ copies: 2 }, { copies: 1, protected: true }]) {
    server.wallPage = { scope: 'wall', items: [{ ...single, ...protection }] };
    await adapter.photoWall('list', { scope: 'wall' });
    assert.equal((await purge()).status, 409);
    assert.equal(calls.at(-1).path, '/api/notes/photos');
  }
  server.wallPage.items = [single];
  await adapter.photoWall('list', { scope: 'wall' });
  assert.equal((await purge()).status, 200);
  assert.equal(calls.at(-1).body.scope, 'wall');
});

test('照片墙永久删除清理画板、原图和缩图，迟到的日数据、撤销和离线重开都不复活', async t => {
  const { root, controller, server, adapter, assetId } = await wallSetup(t);
  await adapter.photoWall('list');
  const src = 'data:image/png;base64,' + pngData();
  assert.equal(await adapter.assetUrl(assetId), src);
  assert.equal(await adapter.photoImage(assetId), src);
  assert.equal(await adapter.photoImage(assetId, true), src);
  const cache = path.join(root, 'photo-cache');
  assert.equal(fs.readdirSync(cache).length, 1);
  const day = server.day(server.today);
  const stale = Promise.withResolvers();
  server.day = () => stale.promise;
  const loading = controller.switchDate(server.today);
  const received = Promise.withResolvers(), finish = Promise.withResolvers();
  server.purge = () => { received.resolve(); return finish.promise; };
  const deleting = adapter.photoWall('purge', { assetId, baseRow: 1 });
  await received.promise;
  assert.equal((await controller.saveAssetPatch(assetId, { x: 400 })).ok, false);
  finish.resolve({ ok: true, assetId, purged: true, workDate: server.today, rowVersion: 2 });
  assert.equal((await deleting).status, 200);
  stale.resolve(day);
  await loading;
  assert.deepEqual(adapter.snapshot().items, []);
  assert.equal(await adapter.assetUrl(assetId), '');
  assert.equal(await adapter.photoImage(assetId), '');
  assert.equal(await controller.localStore.readAssetBytes('u-alice', assetId), null);
  assert.deepEqual(await controller.localStore.listAssetRecords('u-alice'), []);
  assert.deepEqual(fs.readdirSync(cache), []);
  assert.equal((await controller.saveAssetPatch(assetId, { deleted: false })).ok, false);
  assert.equal((await controller.uploadImage({ assetId, mime: 'image/png', data: pngData() })).ok, false);
  await controller.shutdown();
  server.online = false;
  const again = setup(t, { server, root }).controller;
  await again.start();
  assert.deepEqual(again.snapshot().assets, []);
});

test('远端永久删除只采信同日、同账号、更高版本的明确标记，普通撕掉仍留原图', async t => {
  const { controller, server, assetId, marker } = await wallSetup(t);
  const update = async (change, ownerId = 'u-alice') => {
    server.day = date => ({ date, ownerId, notes: [], assets: [], deletions: { notes: [], assets: [change] } });
    await controller.switchDate(server.today);
  };
  await update(marker, 'u-bob');
  await update({ ...marker, rowVersion: 1 });
  await update({ ...marker, workDate: '2026-11-08' });
  assert.equal(controller.snapshot().assets.length, 1);
  await update({ ...marker, purged: false });
  assert.equal(controller.snapshot().assets.length, 0);
  assert.deepEqual(await controller.localStore.readAssetBytes('u-alice', assetId), PNG_BYTES);
  await update({ ...marker, rowVersion: 3 });
  assert.equal(await controller.localStore.readAssetBytes('u-alice', assetId), null);
  assert.deepEqual(await controller.localStore.listAssetRecords('u-alice'), []);
});

test('等待删除回执时换号只清原账号，新账号同名相纸不受影响', async t => {
  const { controller, server, adapter, assetId, marker } = await wallSetup(t);
  await adapter.photoWall('list');
  const received = Promise.withResolvers(), finish = Promise.withResolvers();
  server.purge = () => { received.resolve(); return finish.promise; };
  const deleting = adapter.photoWall('purge', { assetId, baseRow: 1 });
  await received.promise;
  server.current = 'bob';
  await adapter.start();
  assert.equal((await controller.uploadImage({ assetId, mime: 'image/png', data: pngData() })).ok, true);
  assert.equal(await controller._internals.settle(), true);
  finish.resolve({ ok: true, ...marker });
  assert.equal((await deleting).status, 401);
  assert.equal(await controller.localStore.readAssetBytes('u-alice', assetId), null);
  assert.deepEqual(await controller.localStore.readAssetBytes('u-bob', assetId), PNG_BYTES);
  assert.equal(adapter.snapshot().items[0].id, assetId);
});

test('未上传的本机修改拒绝永久删除，别处已删时隔离原稿，重开不再补传', async t => {
  const { root, controller, server, adapter, assetId, marker, calls } = await wallSetup(t);
  await adapter.photoWall('list');
  await controller.saveAssetPatch(assetId, { labelText: '本机还没传' });
  assert.equal((await adapter.photoWall('purge', { assetId, baseRow: 1 })).status, 409);
  assert.equal(calls.filter(call => call.path === '/api/notes/photos/purge').length, 0);
  server.day = date => ({ date, ownerId: 'u-alice', notes: [], assets: [], deletions: { notes: [], assets: [marker] } });
  await controller.switchDate(server.today);
  assert.equal(controller.snapshot().assets.length, 0);
  assert.deepEqual(await controller.localStore.readAssetBytes('u-alice', assetId), PNG_BYTES);
  const [draft] = await controller.localStore.listAssetRecords('u-alice');
  assert.equal(draft.placement.labelText, '本机还没传');
  assert.equal(draft.purged, true);
  await controller.shutdown();
  const again = setup(t, { root, server }).controller;
  await again.start();
  assert.equal(await again._internals.settle(), true);
  assert.deepEqual(again.snapshot().assets, []);
  assert.equal(server.calls.filter(call => call.path === '/api/notes/asset/place').length, 0);
});

test('旧摆放补传收到主机 410 时保留未传稿并停止重试', async t => {
  const { controller, server, assetId } = await wallSetup(t);
  server.gone = true;
  await controller.saveAssetPatch(assetId, { x: 321 });
  assert.equal(await controller._internals.settle(), true);
  assert.deepEqual(controller.snapshot().assets, []);
  const [draft] = await controller.localStore.listAssetRecords('u-alice');
  assert.equal(draft.purged, true);
  assert.equal(draft.placement.x, 321);
});

test('原图被占用时留下清理标记，离线重开继续清理，不带回画板', async t => {
  const { adapter, root, server, controller, assetId } = await wallSetup(t);
  const file = path.join(controller.localStore.assetDir('u-alice'), assetId);
  await adapter.photoWall('list');
  const unlink = fs.promises.unlink;
  const busy = t.mock.method(fs.promises, 'unlink', async target => {
    if (target === file) throw Object.assign(new Error('文件被占用'), { code: 'EBUSY' });
    return unlink(target);
  });
  try {
    assert.equal((await adapter.photoWall('purge', { assetId, baseRow: 1 })).status, 200);
    assert.deepEqual(controller.snapshot().assets, []);
    assert.equal(fs.existsSync(file), true);
    const [retry] = await controller.localStore.listAssetRecords('u-alice');
    assert.deepEqual(retry, { v: 1, ownerId: 'u-alice', assetId, purged: true });
  } finally { busy.mock.restore(); }
  await controller.shutdown();
  server.online = false;
  const next = setup(t, { root, server }).controller;
  await next.start();
  assert.deepEqual(next.snapshot().assets, []);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await next.localStore.listAssetRecords('u-alice'), []);
});

test('2B 图片先落本机：断线也能收下并显示，主机没有记录', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  h.server.online = false;
  const staged = await h.controller.uploadImage({
    assetId: 'asset-local-0001', noteId: null, workDate: h.server.today,
    name: 'shot.png', mime: 'image/png', data: pngData(), placement: { x: 30, y: 40, width: 160, height: 200 },
  });
  assert.equal(staged.ok, true, '断线时也要先收下并落本机');
  assert.equal(staged.staged, true);
  // 主机没有这张图。
  assert.equal(h.server.assets.size, 0);
  // 本机有原图字节和元数据。
  const dir = path.join(h.root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'assets');
  assert.ok(fs.existsSync(path.join(dir, 'asset-local-0001')));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta', 'asset-local-0001.json'), 'utf8'));
  assert.equal(meta.assetId, 'asset-local-0001');
  assert.equal(meta.uploaded, false);
  assert.ok(meta.opId, 'opId 必须在本机保存，重开后才能用同一次操作补传');
  // 页面可见且标为本地。
  const shown = h.controller.snapshot().assets.find((a) => a.assetId === 'asset-local-0001');
  assert.ok(shown, '断线时画板仍要能显示这张图');
  assert.equal(shown.status, 'local');
});

test('2B 断线重开：新实例从本机分区恢复图片，恢复上线后补传成功', async (t) => {
  const first = setup(t);
  await first.controller.start();
  await first.controller._internals.settle();
  first.server.online = false;
  await first.controller.uploadImage({
    assetId: 'asset-offline-01', noteId: null, workDate: first.server.today,
    name: 'off.png', mime: 'image/png', data: pngData(), placement: { x: 12, y: 14, width: 160, height: 200 },
  });
  const metaDir = path.join(first.root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'assets');
  const opIdBefore = JSON.parse(fs.readFileSync(path.join(metaDir, 'meta', 'asset-offline-01.json'), 'utf8')).opId;
  await first.controller.shutdown();

  // 新实例读同一分区（模拟重开），仍然离线。
  const second = setup(t, { server: first.server, root: first.root });
  await second.controller.start();
  await second.controller._internals.settle();
  const restored = second.controller.snapshot().assets.find((a) => a.assetId === 'asset-offline-01');
  assert.ok(restored, '重开后本机图片必须能画回来');
  assert.equal(restored.status, 'local');

  // 恢复上线后自动补传，且沿用本机 opId。
  second.server.online = true;
  await second.controller.start();
  await second.controller._internals.settle();
  assert.ok(second.server.assets.size >= 1, '恢复上线后应补传到主机');
  const sent = second.server.calls.filter((c) => c.path === '/api/notes/asset/create').map((c) => c.body.opId);
  assert.ok(sent.includes(opIdBefore), '补传必须沿用本机保存的 opId');
});

test('原图补传限制并行数和在途字节，等待不阻塞落盘，超大图不会挤在同一批', async t => {
  const server = fakeServer(), original = server.fetch;
  server.multipartAsset = true;
  let active = 0, bytes = 0, peak = 0, peakBytes = 0;
  const gate = Promise.withResolvers();
  const sent = [];
  server.fetch = async (url, init) => {
    if (!url.endsWith('/api/notes/asset/create')) return original(url, init);
    const meta = JSON.parse(init.body.get('meta'));
    const size = init.body.get('file').size;
    sent.push(meta.assetId);
    peak = Math.max(peak, ++active);
    bytes += size;
    peakBytes = Math.max(peakBytes, bytes);
    await gate.promise;
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    bytes -= size;
    return original(url, { ...init, body: JSON.stringify({ ...meta, data: pngData() }) });
  };
  const { controller } = setup(t, { server });
  await controller.start();
  const add = async (assetId, data) => {
    const staged = await controller.uploadImage({ assetId, name: '图.png', mime: 'image/png', data });
    assert.ok(staged.staged, staged.error);
  };
  const large = Buffer.alloc(7 * 1024 * 1024);
  PNG_BYTES.copy(large);
  try {
    await Promise.all(Array.from({ length: 7 }, (_, i) => add('small-image-' + i, pngData())));
    await add('large-first', large.toString('base64'));
    await add('large-second', large.toString('base64'));
    await add('large-third', large.toString('base64'));
    assert.equal((await controller.flush()).ok, true);
  } finally { gate.resolve(); }
  assert.ok(await controller._internals.settle());
  assert.equal(peak, 4);
  assert.ok(peakBytes <= 16 * 1024 * 1024, String(peakBytes));
  assert.equal(sent.length, 10);
  assert.equal(server.assets.size, 10);
});

test('切号撤回排队的原图，不把旧图传进新账号，回到原账号仍能补传', async t => {
  const server = fakeServer(), original = server.fetch;
  const hold = Promise.withResolvers(), busy = Promise.withResolvers();
  const sent = [];
  server.fetch = async (url, init) => {
    if (!url.endsWith('/api/notes/asset/create')) return original(url, init);
    const { expectedOwnerId, assetId } = JSON.parse(init.body);
    sent.push([server.current, expectedOwnerId, assetId]);
    const result = await original(url, init);
    if (sent.length === 4) busy.resolve();
    await hold.promise;
    return result;
  };
  const { controller } = setup(t, { server });
  await controller.start();
  const add = assetId => controller.uploadImage({ assetId, name: '图.png', mime: 'image/png', data: pngData() });
  try {
    await Promise.all([1, 2, 3, 4].map(id => add('alice-img-' + id)));
    await busy.promise;
    assert.ok((await add('alice-wait')).staged);
    server.current = 'bob';
    await controller.start();
    assert.ok((await add('bob-image')).staged);
  } finally { hold.resolve(); }
  assert.ok(await controller._internals.settle());
  assert.ok(!sent.some(([, , asset]) => asset === 'alice-wait'));
  assert.ok(server.assets.has('bob:bob-image'));
  server.current = 'alice';
  await controller.start();
  assert.ok(await controller._internals.settle());
  assert.ok(server.assets.has('alice:alice-wait'));
  assert.ok(sent.every(([user, owner]) => owner === 'u-' + user));
});

test('图片按当前主机能力发送，回执丢失后主机回退仍沿用同一编号与字节', async t => {
  const server = fakeServer();
  server.multipartAsset = true;
  const original = server.fetch, uploads = [];
  server.fetch = async (url, init) => {
    if (!url.endsWith('/api/notes/asset/create')) return original(url, init);
    uploads.push(init.body);
    if (!(init.body instanceof FormData)) return original(url, init);
    const meta = JSON.parse(init.body.get('meta'));
    const data = Buffer.from(await init.body.get('file').arrayBuffer()).toString('base64');
    const result = await original(url, { ...init, body: JSON.stringify({ ...meta, data }) });
    if (uploads.length === 1) {
      server.multipartAsset = 'true';
      throw new Error('回执丢失，重连后不再声明二进制能力');
    }
    return result;
  };
  const { controller } = setup(t, { server });
  await controller.start();
  const photo = { assetId: 'multipart-drop', name: '雏菊.png', mime: 'image/png', data: pngData() };
  assert.ok((await controller.uploadImage(photo)).ok);
  assert.ok(await controller._internals.settle());
  assert.equal(uploads.length, 2);
  assert.ok(uploads[0] instanceof FormData);
  const first = JSON.parse(uploads[0].get('meta'));
  assert.equal(first.expectedOwnerId, 'u-alice');
  assert.equal(first.data, undefined);
  assert.equal(uploads[0].get('file').type, photo.mime);
  assert.deepEqual(JSON.parse(uploads[1]), { ...first, data: photo.data });
  assert.equal(server.assets.size, 1);
  assert.equal(controller.snapshot().assets[0].status, 'saved');
});

test('图片格式协商：主机回退或明确不支持表单时重新核对身份，拒收坏图不换格式重投', async t => {
  for (const status of [500, 415, 400]) {
    const server = fakeServer();
    server.multipartAsset = true;
    const original = server.fetch, calls = [];
    server.fetch = async (url, init) => {
      if (url.endsWith('/api/notes/status')) calls.push('status');
      if (url.endsWith('/api/notes/asset/create')) {
        calls.push(init.body instanceof FormData ? 'form' : 'json');
        if (init.body instanceof FormData) {
          if (status === 500) server.multipartAsset = undefined;
          return { status, json: async () => ({ error: '模拟主机响应' }) };
        }
      }
      return original(url, init);
    };
    const { controller } = setup(t, { server });
    await controller.start();
    await controller._internals.settle();
    const image = { assetId: 'binary-test-' + status, name: '花.png', mime: 'image/png', data: pngData() };
    assert.ok((await controller.uploadImage(image)).ok);
    await controller._internals.settle();
    assert.deepEqual(calls.slice(calls.indexOf('form')), status === 400 ? ['form'] : ['form', 'status', 'json']);
    assert.equal(server.assets.size, status === 400 ? 0 : 1);
  }
});

test('2B 幂等补传：回执丢失后重试同一 opId，不产生重复资源', async (t) => {
  const server = fakeServer();
  // 服务端写入成功，但第一次回执在返回途中丢失。
  const original = server.fetch;
  let dropped = false;
  server.fetch = async (url, init) => {
    const response = await original(url, init);
    if (!dropped && new URL(url).pathname === '/api/notes/asset/create') {
      dropped = true;
      throw new Error('response lost');
    }
    return response;
  };
  const h = setup(t, { server });
  await h.controller.start();
  const staged = await h.controller.uploadImage({
    assetId: 'asset-idem-0001', noteId: null, workDate: h.server.today,
    name: 'idem.png', mime: 'image/png', data: pngData(), placement: { x: 5, y: 6, width: 160, height: 200 },
  });
  assert.equal(staged.ok, true);
  assert.ok(await h.controller._internals.settle());
  assert.ok(dropped, '应真实模拟过一次回执丢失');
  const ids = server.calls.filter(call => call.path === '/api/notes/asset/create').map(call => call.body.opId);
  assert.ok(ids.length >= 2, '丢失回执后必须重试');
  assert.equal(server.assets.size, 1, '同一 assetId 只能有一份资源');
  assert.equal(h.controller.snapshot().assets.find(asset => asset.assetId === 'asset-idem-0001').status, 'saved');
  // 读取本机恢复稿，确认 opId 自始至终没变（重开也能用同一次操作）。
  const metaDir = path.join(h.root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'assets', 'meta');
  const meta = JSON.parse(fs.readFileSync(path.join(metaDir, 'asset-idem-0001.json'), 'utf8'));
  assert.ok(meta.opId, 'opId 必须落本机');
  assert.deepEqual([...new Set(ids)], [meta.opId], '每次发送都沿用落盘的 opId');
  assert.equal(meta.uploaded, true, '补传成功后本机状态要更新');
});

test('2B 本机写失败：图片不报成功，flush 也不放行退出', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  const store = h.controller.localStore;
  const realWrite = store.writeAssetBytes.bind(store);
  store.writeAssetBytes = async () => { throw new Error('disk full'); };
  const staged = await h.controller.uploadImage({
    assetId: 'asset-diskfail1', noteId: null, workDate: h.server.today,
    name: 'fail.png', mime: 'image/png', data: pngData(), placement: { x: 1, y: 2, width: 160, height: 200 },
  });
  assert.equal(staged.ok, false, '本机写失败必须明确失败');
  assert.match(staged.error, /本机暂存失败/);
  store.writeAssetBytes = realWrite;
});

test('独立相纸摆放写入失败会保留现场并拦住退出，写入恢复后续传', async (t) => {
  const h = setup(t);
  await h.controller.start();
  const assetId = 'asset-layout-r2-01';
  const caption = '午后散步时在公园遇见了一只小猫。\n'.repeat(12);
  await h.controller.uploadImage({ assetId, mime: 'image/png', data: pngData() });
  await h.controller._internals.settle();
  const store = h.controller.localStore;
  const write = store.writeAssetRecord.bind(store);
  store.writeAssetRecord = async () => { throw new Error('disk full'); };
  try {
    assert.equal((await h.controller.saveAssetPatch(assetId, { x: 221, rot: 45, labelText: caption })).ok, false);
    const draft = h.controller.snapshot().assets.find(row => row.assetId === assetId);
    assert.equal(draft.placement.x, 221);
    assert.equal(draft.status, 'unsaved');
    assert.equal((await h.controller.flush()).ok, false);
  } finally {
    store.writeAssetRecord = write;
  }
  assert.equal((await h.controller.flush()).ok, true);
  await h.controller._internals.settle();
  const placement = h.server.assets.get(`alice:${assetId}`).placement;
  assert.deepEqual([placement.x, placement.rot, placement.labelText], [221, 45, caption]);
});

test('没登录时提示「请先登录」，登录成功后提示清掉，不留到登录以后', async (t) => {
  const h = setup(t);
  h.server.current = null;
  await h.controller.start();
  assert.equal(h.controller.snapshot().needsLogin, true);
  assert.equal(h.controller.snapshot().error, '请先登录');
  h.server.current = 'alice';
  await h.controller.start();
  assert.equal(h.controller.snapshot().needsLogin, false);
  assert.equal(h.controller.snapshot().error, '');
});

test('带到今天（12-05）：历史复用与整理卡带到今天都不强切回今天，普通历史新建仍拦住', async (t) => {
  const s = fakeServer();
  const oldNote = {
    user: 'alice',
    noteId: 'note-hist-0001',
    workDate: '2026-11-08',
    body: JSON.stringify({ version: 2, text: '昨天的想法', marks: { v: 1, hl: {} }, images: [] }),
    formatVersion: 2,
    contentRev: 1,
    rowVersion: 1,
    deleted: false,
    placement: { x: 40, y: 40, width: 300, height: 270, color: '#fff0ad', z: 1 },
  };
  s.notes.set('alice:note-hist-0001', oldNote);
  s.reuseNote = (noteId, body) => ({
    user: 'alice',
    noteId,
    workDate: body.workDate,
    body: oldNote.body,
    formatVersion: 2,
    contentRev: 1,
    rowVersion: 1,
    deleted: false,
    placement: { x: 60, y: 60, width: 300, height: 270, color: '#fff0ad', z: 2 },
  });
  const baseFetch = s.fetch;
  s.fetch = async (url, init = {}) => {
    if (new URL(url).pathname === '/api/notes/reuse') {
      const body = JSON.parse(init.body || '{}');
      const created = s.reuseNote(body.noteId, body);
      s.notes.set(`alice:${created.noteId}`, created);
      return { status: 200, json: async () => ({ ok: true, opId: body.opId, note: JSON.parse(JSON.stringify(created)) }) };
    }
    return baseFetch(url, init);
  };
  const h = setup(t, { server: s });
  await h.controller.start();
  await h.controller.switchDate('2026-11-08');
  assert.equal(h.controller.snapshot().viewDate, '2026-11-08');

  const reused = await h.controller.reuseHistory('note-hist-0001');
  assert.equal(reused.ok, true);
  assert.equal(reused.show, false, '留在过去这一天，不跳回今天');
  assert.equal(h.controller.snapshot().viewDate, '2026-11-08');
  assert.equal(reused.note.workDate, s.today);
  assert.equal(h.controller._internals.records.has(reused.note.noteId), true);

  assert.equal(await h.controller.add({}), null, '历史页普通新建照旧被拦住');
  const reviewBody = JSON.stringify({ version: 2, text: '❖ 11月8日还挂着的\n☐ 写测试', marks: { v: 1, hl: {} }, images: [] });
  const carried = await h.controller.add({ body: reviewBody, formatVersion: 2, toToday: true });
  assert.ok(carried);
  assert.equal(carried.workDate, s.today);
  assert.equal(h.controller.snapshot().viewDate, '2026-11-08', '整理卡带到今天也不强切回今天');
  await h.controller.switchDate(s.today);
  assert.equal(h.controller.snapshot().notes.some(n => n.noteId === reused.note.noteId), true);
  assert.equal(h.controller.snapshot().notes.some(n => n.noteId === carried.noteId), true);
});

test('熊 CLI 支持涂鸦板全套、画板胶带、天气心情与今天相纸修改，不开放删除且摘要不吐原始 JSON', async t => {
  const { createPen } = require('./pen.cjs');
  const { SKETCH_COLOR, TAPE_COLORS } = require('./note-kinds.cjs');
  const { controller: notes, server } = setup(t);
  let idle = true;
  const call = createPen({
    notes,
    nativeImage: { createFromBuffer: () => ({ getSize: () => ({ width: 240, height: 180 }) }) },
    available: () => true,
    town: {
      paperWidth: () => 1080,
      paperViewport: () => ({ top: 0, height: 800 }),
      footprint: p => (TAPE_COLORS.includes(p.color) ? { width: 240, height: 46 } : p),
      canEditPaper: () => idle,
    },
  });
  await notes.start();

  // 1. 涂鸦板 create/list/read/patch/update + note list 摘要 + 版本/编辑锁拦截 + 禁止 delete
  const created = await call({
    command: 'sketch create',
    title: '构思图',
    data: JSON.stringify({
      direction: 'LR',
      shapes: [
        { id: 's1', kind: 'rect', fill: '#f2a7b5', text: '痛点' },
        { id: 's2', kind: 'ellipse', fill: '晴蓝', text: '方案' },
      ],
      edges: [{ fromId: 's1', toId: 's2', label: '推导' }],
      strokes: [{ preset: 'pen-crayon', color: '#e9b935', points: [[40, 60], [120, 62]] }],
    }),
  });
  assert.equal(created.title, '构思图');
  assert.equal(created.counts.shapes, 2);
  assert.equal(created.counts.edges, 1);
  assert.equal(created.counts.strokes, 1);
  assert.ok(created.warnings?.length >= 1, '非官方粉色应自动纠偏并回传 warnings');

  const sketchList = await call({ command: 'sketch list', query: '痛点' });
  assert.equal(sketchList.sketches.length, 1);
  assert.equal(sketchList.sketches[0].id, created.id);

  const noteList = await call({ command: 'note list', query: '推导' });
  assert.equal(noteList.notes.length, 1);
  assert.equal(noteList.notes[0].kind, 'sketch');
  assert.match(noteList.notes[0].preview, /^涂鸦板「构思图」/);
  assert.ok(!noteList.notes[0].preview.includes('"shapes"'), 'note list 摘要不吐原始 JSON');

  idle = false;
  await assert.rejects(call({ command: 'sketch patch', id: created.id, version: created.version, data: '{}' }), /正在编辑/);
  idle = true;

  const patched = await call({
    command: 'sketch patch',
    id: created.id,
    version: created.version,
    data: JSON.stringify({
      addShapes: [{ id: 's3', kind: 'rect', fill: '嫩绿', text: '定稿' }],
      addEdges: [{ fromId: 's2', toId: 's3' }],
    }),
  });
  assert.equal(patched.counts.shapes, 3);
  assert.equal(patched.counts.edges, 2);
  assert.equal(patched.counts.strokes, 1, '增量改图保留原有笔迹');

  await assert.rejects(call({ command: 'sketch patch', id: created.id, version: created.version, data: '{}' }), /version/);
  await assert.rejects(call({ command: 'sketch delete', id: created.id }), /不认识/);

  const renamed = await call({ command: 'sketch update', id: created.id, version: patched.version, title: '终版构思' });
  assert.equal(renamed.title, '终版构思');
  assert.equal(renamed.counts.shapes, 3);

  const readBack = await call({ command: 'sketch read', id: created.id });
  assert.equal(readBack.sketch.title, '终版构思');
  assert.equal(notes.getNote(created.id).placement.color, SKETCH_COLOR);

  // 2. 画板胶带 create/update + 颜色纠偏
  const tape = await call({ command: 'tape create', text: '准备区', color: '#1122ee' });
  assert.equal(tape.kind, 'tape');
  assert.ok(TAPE_COLORS.includes(tape.color));
  assert.ok(tape.warnings?.length >= 1);
  const tapeUpdated = await call({ command: 'tape update', id: tape.id, version: tape.version, text: '已改胶带', color: '薄荷绿' });
  assert.equal(tapeUpdated.color, '#9cc5a1');
  assert.equal((await call({ command: 'note read', id: tape.id })).note.text, '已改胶带');

  // 3. 天气心情 day set/read（单独修改不清空另一项）
  await call({ command: 'day set', weather: '晴' });
  const dayRes = await call({ command: 'day set', mood: '很开心' });
  assert.equal(dayRes.weather, 'sun');
  assert.equal(dayRes.mood, 'great');
  const dayRead = await call({ command: 'day read' });
  assert.deepEqual(dayRead, { date: server.today, weather: 'sun', mood: 'great' });
  await call({ command: 'day set', weather: '阴', mood: '很开心' });
  assert.deepEqual(await call({ command: 'day read' }), { date: server.today, weather: 'cloud', mood: 'great' });

  // 4. 独立相纸：翻到历史日期后仍能用 photo update 修改今天相纸的批注/边框/角度
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const photo = await call({ command: 'photo add', name: 'snap.png', data: png, caption: '初稿' });
  await notes.switchDate('2026-11-08');
  assert.equal(notes.snapshot().viewDate, '2026-11-08');
  const photoUpdated = await call({
    command: 'photo update',
    id: photo.id,
    caption: '补一句新批注',
    frame: '雏菊',
    tapeLayout: 'top-left',
    tapeCount: 2,
    rot: -12,
  });
  assert.equal(photoUpdated.photo.labelText, '补一句新批注');
  assert.equal(photoUpdated.photo.frame, 'daisy');
  assert.equal(photoUpdated.photo.tapeLayout, 'top-left');
  assert.equal(photoUpdated.photo.tapeCount, 2);
  assert.equal(photoUpdated.photo.rot, -12);
});

test('跨日首次拉取后立刻显示自动带来的涂鸦板，不等下一次轮询', async t => {
  const { controller, server, advance } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  await store.start();
  await controller.flush();
  controller.setBeforeDayRollover(async () => ({ ok: true }));
  advance(new Date('2026-11-10T00:00:05+08:00'));
  server.today = '2026-11-10';
  const noteId = 'ac-0123456789abcdef01234567';
  const body = JSON.stringify({ kind: 'sketch', v: 1, title: '跨日', autoCarry: true,
    shapes: [{ id: 's', kind: 'text', text: '继续写' }, stickerShape], edges: [], strokes: [] });
  server.notes.set('alice:' + noteId, { user: 'alice', workDate: server.today, noteId,
    placement: { color: SKETCH_COLOR }, contentRev: 1, rowVersion: 1, formatVersion: 1, body });
  await controller._internals.runDayCheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.snapshot().notes[0]?.noteId, noteId);
  assert.equal(store.snapshot().viewDate, server.today);
  assert.deepEqual(store.snapshot().items.map(item => [item.id, item.body]), [[noteId, body]]);
  assert.equal(store.patch(noteId, { body: body.replace('继续写', '写完了') }).ok, true);
});

test('R2：runDayCheck 跨日前置钩子失败时暂缓切日，成功后再切换 today', async (t) => {
  const s = fakeServer();
  let clock = new Date('2026-11-09T23:59:50+08:00');
  s.today = '2026-11-09';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-r2-rollover-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctrl = createNotesDesktop({ root, serverUrl: 'http://127.0.0.1:6899', fetchImpl: s.fetch, now: () => clock });
  t.after(() => ctrl.shutdown());
  await ctrl.start();
  await ctrl.flush();
  let calls = 0;
  let allow = false;
  ctrl.setBeforeDayRollover(async () => { calls += 1; return { ok: allow }; });
  clock = new Date('2026-11-10T12:00:05+08:00');
  s.today = '2026-11-10';
  await ctrl._internals.runDayCheck();
  assert.equal(calls, 1, '跨日前应先调用前置钩子');
  assert.equal(ctrl.snapshot().today, '2026-11-09', '前置 flush 未通过时不得切日');
  allow = true;
  await ctrl._internals.runDayCheck();
  assert.equal(calls, 2);
  assert.equal(ctrl.snapshot().today, '2026-11-10', '前置 flush 通过后应正常切日');
});

test('R3：400 永久拒收停止循环并持久化防重启重放；后续或新稿立即清除 rejected 并同步；超时真 abort', async (t) => {
  const s = fakeServer();
  s.today = '2026-11-09';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-r3-4xx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let rejectBad = true;
  const sentBodies = [];
  const customFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/notes/create' || pathname === '/api/notes/save') {
      const payload = JSON.parse(init.body || '{}');
      sentBodies.push({ pathname, body: payload.body, opId: payload.opId });
      if (rejectBad && String(payload.body).includes('坏稿')) {
        return { status: 400, json: async () => ({ error: '正文格式无效' }) };
      }
    }
    return s.fetch(url, init);
  };
  const c1 = createNotesDesktop({ root, serverUrl: 'http://127.0.0.1:6899', fetchImpl: customFetch, now: () => new Date('2026-11-09T12:00:00+08:00') });
  await c1.start();
  const created = await c1.add({ body: '坏稿', formatVersion: 1 });
  await c1._internals.settle();
  const countAfterReject = sentBodies.length;
  assert.equal(countAfterReject, 1);
  // 再跑 settle 不应循环重发同一坏稿
  await c1._internals.settle();
  assert.equal(sentBodies.length, 1);
  await c1.shutdown();

  // 重启后也不得重放已知坏稿
  const c2 = createNotesDesktop({ root, serverUrl: 'http://127.0.0.1:6899', fetchImpl: customFetch, now: () => new Date('2026-11-09T12:01:00+08:00') });
  t.after(() => c2.shutdown());
  await c2.start();
  await c2._internals.settle();
  assert.equal(sentBodies.length, 1, '重启后不得循环重放已被 400 拒收的坏稿');

  // 用户改写为合法新稿后，立刻清除 rejected 并提交成功
  rejectBad = false;
  await c2.edit(created.noteId, '修好的正文', 1);
  await c2._internals.settle();
  assert.equal(sentBodies.length, 2);
  assert.equal(sentBodies[1].body, '修好的正文');
  assert.equal(s.notes.get(`alice:${created.noteId}`)?.body, '修好的正文');

  // 验证 request 超时真正中止 AbortSignal
  let aborted = false;
  const cTimeout = createNotesDesktop({
    root, serverUrl: 'http://127.0.0.1:6899',
    timeouts: { defaultMs: 30 },
    fetchImpl: async (url, init = {}) => {
      if (new URL(url).pathname === '/api/notes/create') {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => { aborted = true; reject(init.signal.reason); });
        });
      }
      return s.fetch(url, init);
    },
    now: () => new Date('2026-11-09T12:02:00+08:00'),
  });
  t.after(() => cTimeout.shutdown());
  await cTimeout.start();
  await cTimeout.add({ body: '超时测试', formatVersion: 1 });
  await cTimeout._internals.settle(2);
  assert.equal(aborted, true, '请求超时应真正 abort AbortSignal');

  // 校验 main.cjs 登出失败时不会提前删 last-identity.json
  const mainSrc = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const logoutIdx = mainSrc.indexOf('/api/auth/logout');
  const forgetIdx = mainSrc.indexOf('forgetIdentity()');
  assert.ok(logoutIdx > 0 && forgetIdx > logoutIdx, 'forgetIdentity 必须在登出成功响应之后执行');
});

test('创建回执未到就撕掉，便签和相纸被明确拒收后均停止重放，重开后仍可恢复改写', async t => {
  const server = fakeServer();
  const fetch = server.fetch;
  const attempts = { note: [], photo: [] };
  let offline = true;
  server.fetch = async (url, init) => {
    const route = new URL(url).pathname;
    const calls = route === '/api/notes/create' ? attempts.note :
      route === '/api/notes/asset/create' ? attempts.photo : null;
    if (calls) {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      if ((payload.body ?? payload.placement.labelText) === '旧稿') {
        return { status: offline ? 503 : 400, json: async () => ({ error: '拒收' }) };
      }
    }
    return fetch(url, init);
  };
  const { root, controller: first } = setup(t, { server });
  await first.start();
  const { noteId } = await first.add({ body: '旧稿', formatVersion: 1 });
  const assetId = 'asset-rejected-before-tear';
  await first.uploadImage({ assetId, name: 'test.png', mime: 'image/png', data: pngData(), placement: { labelText: '旧稿' } });
  await first._internals.settle(1);
  // 首次暂存后可能已自动尝试补传。只计断网结束后发出的请求。
  const originalIds = [attempts.note[0].opId, attempts.photo[0].opId];
  attempts.note.length = attempts.photo.length = 0;
  offline = false;
  first.setDeleted(noteId, true);
  await first.saveAssetPatch(assetId, { deleted: true });
  await first._internals.settle(4);
  await first.shutdown();
  const { controller: again } = setup(t, { server, root });
  await again.start();
  await again._internals.settle(3);
  assert.deepEqual([attempts.note.length, attempts.photo.length], [1, 1], '明确拒收后不再重发创建请求');
  assert.deepEqual([attempts.note[0].opId, attempts.photo[0].opId], originalIds);
  again.setDeleted(noteId, false);
  await again.edit(noteId, '新稿', 1);
  await again.saveAssetPatch(assetId, { deleted: false, labelText: '新稿' });
  await again._internals.settle(4);
  assert.equal(server.notes.get('alice:' + noteId)?.body, '新稿');
  assert.equal(server.assets.get('alice:' + assetId)?.placement.labelText, '新稿');
  for (const calls of Object.values(attempts)) {
    assert.equal(calls.length, 2, '改写后直接发新版');
    assert.notEqual(calls[1].opId, calls[0].opId);
  }
});

test('R3返工：旧稿 503 后编辑新稿、旧 op 重试返回 400 不得误拒新稿（save / create / 重启恢复 / asset）', async (t) => {
  const s = fakeServer();
  s.today = '2026-11-09';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-r3-rework-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1) save：旧稿先 503，用户改新稿，旧 op 重试回 400 → 新稿不得被误拒且必须同步
  let saveAttempts = 0;
  const saveBodies = [];
  const saveFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/notes/save') {
      const payload = JSON.parse(init.body || '{}');
      saveBodies.push(payload.body);
      if (payload.body === '旧坏稿') {
        saveAttempts++;
        if (saveAttempts === 1) return { status: 503, json: async () => ({ error: '暂时不可用' }) };
        return { status: 400, json: async () => ({ error: '旧稿格式无效' }) };
      }
    }
    return s.fetch(url, init);
  };
  const cSave = createNotesDesktop({ root: path.join(root, 'save'), serverUrl: 'http://127.0.0.1:6899', fetchImpl: saveFetch, now: () => new Date('2026-11-09T12:00:00+08:00') });
  t.after(() => cSave.shutdown());
  await cSave.start();
  const note = await cSave.add({ body: '初始正文', formatVersion: 1 });
  await cSave._internals.settle();
  await cSave.edit(note.noteId, '旧坏稿', 1);
  await cSave._internals.settle(1);
  assert.equal(saveAttempts, 1);
  // 503 后用户编辑出新稿，旧 op 仍在 record.op 中等待重试
  await cSave.edit(note.noteId, '合法新稿', 1);
  // 手动触发一次重试：发送的仍是旧 op（'旧坏稿'），服务端回 400，随后应自动补发'合法新稿'
  await cSave._internals.settle(3);
  assert.equal(saveAttempts, 2, '旧 op 应按原快照重试并返回 400');
  assert.equal(s.notes.get(`alice:${note.noteId}`)?.body, '合法新稿', '新稿不得被旧 op 的 400 误拒，必须同步成功');
  assert.equal(cSave.getNote(note.noteId)?.status, 'saved');

  // 2) create + 重启恢复：旧建稿 503 落盘 → 重启 → 改新稿 → 旧 op 重试 400 → 新稿成功；未改的坏稿重启后仍保持 rejected
  let createAttempts = 0;
  let createBadAttempts = 0;
  const createFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/notes/create') {
      const payload = JSON.parse(init.body || '{}');
      if (payload.body === '旧坏建稿') {
        createAttempts++;
        if (createAttempts === 1) return { status: 503, json: async () => ({ error: '暂时不可用' }) };
        return { status: 400, json: async () => ({ error: '旧建稿无效' }) };
      }
      if (payload.body === '一直坏建稿') {
        createBadAttempts++;
        return { status: 400, json: async () => ({ error: '一直无效' }) };
      }
    }
    return s.fetch(url, init);
  };
  const createRoot = path.join(root, 'create');
  const cCreate1 = createNotesDesktop({ root: createRoot, serverUrl: 'http://127.0.0.1:6899', fetchImpl: createFetch, now: () => new Date('2026-11-09T12:00:00+08:00') });
  await cCreate1.start();
  // 先收妥永久拒收，避免等第二张落盘时第一张已经收到 503，手动推进一轮就提前重试了。
  const badNote = await cCreate1.add({ body: '一直坏建稿', formatVersion: 1 });
  await cCreate1._internals.settle(1);
  const cNote = await cCreate1.add({ body: '旧坏建稿', formatVersion: 1 });
  await cCreate1._internals.settle(1);
  assert.equal(createAttempts, 1);
  assert.equal(createBadAttempts, 1);
  await cCreate1.shutdown();

  const cCreate2 = createNotesDesktop({ root: createRoot, serverUrl: 'http://127.0.0.1:6899', fetchImpl: createFetch, now: () => new Date('2026-11-09T12:01:00+08:00') });
  t.after(() => cCreate2.shutdown());
  await cCreate2.start();
  await cCreate2.edit(cNote.noteId, '重启后新稿', 1);
  await cCreate2._internals.settle(3);
  assert.equal(createAttempts, 2, '重启后应重放落盘的旧建稿 op 并收到 400');
  assert.equal(s.notes.get(`alice:${cNote.noteId}`)?.body, '重启后新稿', '重启后编辑的新稿不得被旧 create 400 误拒');
  assert.equal(cCreate2.getNote(cNote.noteId)?.status, 'saved');
  assert.equal(createBadAttempts, 1, '未修改的坏稿重启后仍应保持 rejected 不重放');

  // 3) asset/place 与 asset/create：旧摆放/旧创建先 503，用户改新摆放，旧请求重试回 400 → 新摆放必须同步
  let assetPlaceAttempts = 0;
  let assetCreateAttempts = 0;
  let badAssetAttempts = 0;
  const assetFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/notes/asset/place') {
      const payload = JSON.parse(init.body || '{}');
      if (payload.placement?.labelText === '旧坏批注') {
        assetPlaceAttempts++;
        if (assetPlaceAttempts === 1) return { status: 503, json: async () => ({ error: '暂时不可用' }) };
        return { status: 400, json: async () => ({ error: '旧批注无效' }) };
      }
    }
    if (pathname === '/api/notes/asset/create') {
      const payload = JSON.parse(init.body || '{}');
      if (payload.placement?.labelText === '旧坏创建') {
        assetCreateAttempts++;
        if (assetCreateAttempts === 1) return { status: 503, json: async () => ({ error: '暂时不可用' }) };
        return { status: 400, json: async () => ({ error: '旧创建无效' }) };
      }
      if (payload.placement?.labelText === '永远坏图') {
        badAssetAttempts++;
        return { status: 400, json: async () => ({ error: '坏图片' }) };
      }
    }
    return s.fetch(url, init);
  };
  const cAsset = createNotesDesktop({ root: path.join(root, 'asset'), serverUrl: 'http://127.0.0.1:6899', fetchImpl: assetFetch, now: () => new Date('2026-11-09T12:00:00+08:00') });
  t.after(() => cAsset.shutdown());
  await cAsset.start();

  // asset/place
  const a1 = 'asset-r3-place-0001';
  await cAsset.uploadImage({ assetId: a1, name: 'p1.png', mime: 'image/png', data: pngData(), placement: { labelText: '初始' } });
  await cAsset._internals.settle(3);
  assert.equal(s.assets.has(`alice:${a1}`), true);
  await cAsset.saveAssetPatch(a1, { labelText: '旧坏批注' });
  await cAsset._internals.settle(1);
  assert.equal(assetPlaceAttempts, 1);
  await cAsset.saveAssetPatch(a1, { labelText: '新合法批注' });
  await cAsset._internals.settle(3);
  assert.equal(assetPlaceAttempts, 2);
  assert.equal(s.assets.get(`alice:${a1}`)?.placement?.labelText, '新合法批注', 'asset/place 新摆放不得被旧 400 误拒');

  // asset/create
  const a2 = 'asset-r3-create-0002';
  await cAsset.uploadImage({ assetId: a2, name: 'p2.png', mime: 'image/png', data: pngData(), placement: { labelText: '旧坏创建' } });
  await cAsset._internals.settle(1);
  assert.equal(assetCreateAttempts, 1);
  await cAsset.saveAssetPatch(a2, { labelText: '新合法创建' });
  await cAsset._internals.settle(3);
  assert.equal(assetCreateAttempts, 2);
  assert.equal(s.assets.get(`alice:${a2}`)?.placement?.labelText, '新合法创建', 'asset/create 新摆放不得被旧 400 误拒');

  // 未修改的坏图片仍保持 rejected
  const a3 = 'asset-r3-bad-0003';
  await cAsset.uploadImage({ assetId: a3, name: 'bad.png', mime: 'image/png', data: pngData(), placement: { labelText: '永远坏图' } });
  await cAsset._internals.settle(3);
  assert.equal(badAssetAttempts, 1, '未修改的坏图片被 400 拒收后不应循环重放');
});
