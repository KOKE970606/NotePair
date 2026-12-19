// M2 正式便利贴：本机可靠暂存、按贴串行提交、幂等重试、离线补传与账号隔离。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotesDesktop, cleanPlacement, dayKeyInZone, hostKeyOf, WATER_COLOR } = require('./notes-local.cjs');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');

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
      date, today: server.today, ownerId: `u-${server.current}`,
      notes: notes.filter(row => !row.deleted), assets: assets.filter(row => !row.deleted),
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
      return replied({ user: { id: `u-${server.current}`, name: server.current }, timezone: 'Asia/Singapore', today: server.today });
    }
    if (u.pathname === '/api/notes/day') {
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
    if (u.pathname === '/api/notes/sketch-assist' && server.assist) {
      if (body.expectedOwnerId !== `u-${server.current}`) return respond(401, { error: '账号已经切换，重新打开这张草图试试' });
      const { status, data } = await server.assist(body);
      return respond(status, data);
    }

    // 图片资源：同一 opId 幂等回放，同一 assetId 不重复建。
    if (u.pathname === '/api/notes/asset/create') {
      const hit = replay();
      if (hit) return hit;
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
    if (u.pathname === '/api/notes/asset/place') {
      const hit = replay();
      if (hit) return hit;
      const asset = server.assets.get(key(body.assetId));
      if (!asset) return respond(404, { error: '没有这张独立图片' });
      if (asset.deleted) return respond(409, { code: 'deleted', asset: copy(asset) });
      asset.placement = { ...(body.placement || body) };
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
  let clock = over.clock || new Date('2026-11-09T02:00:00Z');
  const controller = createNotesDesktop({
    root,
    serverUrl: 'http://127.0.0.1:6820',
    fetchImpl: server.fetch,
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
    localDir: () => path.join(root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'notes'),
  };
}

const assistInput = {
  mode: 'frame', prompt: '理出步骤',
  sketch: { title: '准备', shapes: [{ id: 'a', text: '备料' }], edges: [{ fromId: 'a', toId: null, label: '下一步' }] },
};

const assistFrame = { ok: true, frame: { title: '想法', nodes: ['备料', '下锅'], edges: [{ from: 0, to: 1, label: '然后' }] } };

test('接笔只发框架所需文字和连线，拒绝其他模式和附图，预览不建贴', async t => {
  const { controller, server } = setup(t);
  const store = createStickyNotesAdapter({ notes: controller });
  assert.match((await store.sketchAssist(assistInput)).error, /登录/);
  assert.equal(server.calls.length, 0);
  await store.start();
  await controller._internals.settle();
  const before = controller.snapshot().notes;
  server.assist = () => ({ status: 200, data: assistFrame });
  const { sketch } = assistInput;
  const input = { ...assistInput, expectedOwnerId: 'u-bob', url: '/api/notes/save', sketch: {
    ...sketch, strokes: ['笔迹不随文字发送'], shapes: [{ ...sketch.shapes[0], ink: '黑' }], edges: [{ ...sketch.edges[0], x: 12 }],
  } };
  for (const extra of [{ mode: 'journal' }, { image: 'data:image/png;base64,iVBORw0KGgo=' }, { image: null }]) {
    assert.match((await store.sketchAssist({ ...assistInput, ...extra })).error, /格式/);
  }
  assert.deepEqual(await store.sketchAssist(input), assistFrame);
  await controller._internals.settle();
  assert.deepEqual(controller.snapshot().notes, before);
  assert.deepEqual(server.calls.filter(call => call.path === '/api/notes/sketch-assist'), [{
    method: 'POST', path: '/api/notes/sketch-assist', body: { ...assistInput, expectedOwnerId: 'u-alice' },
  }]);
  server.assist = () => ({ status: 200, data: { ok: true, text: '缺少框架' } });
  assert.match((await store.sketchAssist(assistInput)).error, /暂时没能整理/);
});

test('整理草图遇到旧主机、断线和异常时不泄漏原始错误，不在恢复后补发', async t => {
  const { controller, server } = setup(t);
  await controller.start();
  await controller._internals.settle();
  const ask = () => controller.sketchAssist(assistInput);
  assert.match((await ask()).error, /更新主机/);
  server.online = false;
  assert.match((await ask()).error, /连不上主机/);
  server.online = true;
  server.assist = () => ({ status: 500, data: { error: '内部堆栈' } });
  assert.match((await ask()).error, /暂时没能整理/);
  server.assist = () => ({ status: 503, data: { error: '还没有配置模型' } });
  assert.deepEqual(await ask(), { error: '还没有配置模型' });
  server.current = 'bob';
  assert.match((await ask()).error, /账号已经切换/);
  assert.equal(controller.snapshot().needsLogin, true);
  assert.match((await ask()).error, /请先登录/);
  await controller.start();
  await controller._internals.settle();
  assert.equal(server.calls.filter(call => call.path === '/api/notes/sketch-assist').length, 5);
  server.current = null;
  assert.match((await ask()).error, /重新登录/);
  assert.equal(controller.snapshot().needsLogin, true);
});

test('接笔期间切号，迟到的框架和 401 都不影响新会话', async t => {
  const { controller, server } = setup(t);
  await controller.start();
  for (const status of [200, 401]) {
    const { promise, resolve } = Promise.withResolvers();
    server.assist = () => promise;
    const pending = controller.sketchAssist(assistInput);
    if (status === 200) server.current = 'bob';
    else controller.clearIdentity(); // 同一账号退出再登录，旧会话的 401 也不能让它再次退出。
    await controller.start();
    resolve({ status, data: status === 200 ? assistFrame : { error: '请先登录' } });
    assert.deepEqual(await pending, { error: '登录账号已变化' });
    assert.equal(controller.snapshot().needsLogin, false);
  }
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

test('饮品命令先核对整批，错名、历史、原记录异常和账号变化都不多记', async t => {
  const { createPen } = require('./pen.cjs');
  const { DRINK_COLORS } = require('./note-kinds.cjs');
  const { controller: notes, server } = setup(t);
  const call = createPen({ notes, available: () => true,
    town: { paperWidth: () => 990, paperViewport: () => null, footprint: p => p } });
  await notes.start();
  for (const items of [undefined, 'coffee', [], ['water', 'cola'], ['toString']]) {
    await assert.rejects(call({ command: 'drink', items }), /饮品名/);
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

test('图章离线改动按天保留，退出重开后换号不串，原账号联网后自动补齐', async t => {
  const { root, controller, server } = setup(t);
  const { today } = server, yesterday = '2026-11-08';
  await controller.start();
  server.online = false;
  await controller.dayMeta(today, { weather: 'sun', mood: 'good' });
  await controller.dayMeta(yesterday, { weather: 'rain', mood: 'low' });
  await controller.dayMeta(today, { weather: '', mood: 'great' });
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
    state, innerWidth: 1024, isHistory: () => false, announce: message => notices.push(message),
    document: {
      getElementById: id => id === 'stampPicker' ? picker : button,
      createElement: () => ({ setAttribute() {} }), addEventListener() {},
    },
    api: { dayMeta: async (date, patch) => {
      if (patch) return patch.weather === 'sun' ? oldWrite.promise : patch;
      return state.accountName === 'alice' ? oldRead.promise : { date, weather: 'cloud' };
    } },
  };
  const source = fs.readFileSync(path.join(__dirname, 'town-stamps.js'), 'utf8');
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
  assert.deepEqual(await h.controller.hiddenDrinks(['water', 'water', 'beer', 'coffee']), ['water', 'coffee']);
  const restarted = setup(t, { root: h.root, server: h.server });
  await restarted.controller.start();
  assert.deepEqual(await restarted.controller.hiddenDrinks(null), ['water', 'coffee'], '重开以后还藏着');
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
    calls.push({ path: pathname, body });
    const reply = (data, status = 200) => ({ status, json: async () => data });
    const ownerId = 'u-' + server.current;
    if (body.expectedOwnerId !== ownerId) return reply({}, 401);
    if (pathname === '/api/notes/photos') return reply({ ownerId, items: [{ ...item }] });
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

test('熊 CLI 支持草图纸全套、画板胶带、天气心情与今天相纸修改，不开放删除且摘要不吐原始 JSON', async t => {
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

  // 1. 草图纸 create/list/read/patch/update + note list 摘要 + 版本/编辑锁拦截 + 禁止 delete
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
  assert.match(noteList.notes[0].preview, /^草图纸「构思图」/);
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
