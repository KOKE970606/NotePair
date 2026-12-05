// M2 正式便利贴：本机可靠暂存、按贴串行提交、幂等重试、离线补传与账号隔离。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotesDesktop, cleanPlacement, dayKeyInZone, hostKeyOf, WATER_COLOR } = require('./notes-local.cjs');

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
    ops: new Map(), // `${user}:${opId}` -> response
    calls: [],
    failNext: null,
  };
  const key = (noteId) => `${server.current}:${noteId}`;
  const copy = (note) => JSON.parse(JSON.stringify(note));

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
      const date = u.searchParams.get('date');
      const notes = [...server.notes.values()].filter(
        (n) => n.user === server.current && n.workDate === date && !n.deleted,
      );
      const plan = server.notes.get(key(`daily-plan-${date}`));
      return replied({ date, today: server.today, notes: notes.map(copy), deletedDailyPlan: plan?.deleted ? copy(plan) : undefined });
    }
    if (u.pathname === '/api/notes/history') return replied({ dates: [] });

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
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.visible = false;
      this.destroyed = false;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.sent = [];
      this.webContents.id = windows.length + 1;
      this.webContents.send = (channel, payload) => this.webContents.sent.push({ channel, payload });
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.isLoading = () => false;
      windows.push(this);
    }
    loadFile() {}
    isDestroyed() { return this.destroyed; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
    getBounds() { return { x: 100, y: 100, width: 1000, height: 720 }; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipc = new EventEmitter();
  const handlers = new Map();
  ipc.handle = (name, fn) => handlers.set(name, fn);
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  let clock = over.clock || new Date('2026-11-09T02:00:00Z');
  const controller = createNotesDesktop({
    BrowserWindow: Window,
    ipcMain: ipc,
    screen: { getPrimaryDisplay: () => ({ workArea: area }) },
    root,
    serverUrl: 'http://127.0.0.1:6820',
    fetchImpl: server.fetch,
    openDiary: () => {},
    now: () => new Date(clock),
    timezone: 'Asia/Singapore',
    dailyPlanning: over.dailyPlanning,
    dailyPlanNote: over.dailyPlanNote,
  });
  t.after(() => {
    void controller.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    server,
    windows,
    controller,
    ipc,
    handlers,
    event: (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame }),
    advance: (value) => {
      clock = value;
    },
    localDir: () => path.join(root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'notes'),
  };
}

test('三贴各自保存、互不串内容；新建后即可写', async (t) => {
  const h = setup(t);
  await h.controller.show(true);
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
  await h.controller.show(true);
  await h.controller._internals.settle();
  const note = await h.controller.add();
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
  await h.controller.retryAll();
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
  await h.controller.show(true);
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
  await h.controller.show(true);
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

test('换账号：A 的队列在 B 登录时不显示也不发送，A 重登后仍可恢复', async (t) => {
  const h = setup(t);
  await h.controller.show(true);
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
  await h.controller.retryAll();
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
  await h.controller.retryAll();
  await h.controller._internals.settle();
  assert.equal(h.server.note(a.noteId).body, 'A 的私密稿');
  const aliceState = h.controller.snapshot();
  assert.equal(aliceState.user.name, 'alice');
  assert.equal(aliceState.notes.length, 1);
});

test('401 停止补传并保留本机稿；未登录不建贴', async (t) => {
  const h = setup(t);
  h.server.current = null;
  await h.controller.show(true);
  await h.controller._internals.settle();
  const state = h.controller.snapshot();
  assert.equal(state.needsLogin, true);
  assert.equal(await h.controller.add(), null);

  h.server.current = 'alice';
  await h.controller.retryAll();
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
  await h.controller.retryAll();
  await h.controller._internals.settle();
  assert.equal(h.controller.snapshot().needsLogin, false);
  assert.equal(h.server.note(note.noteId).body, '会话失效后继续写');
});

test('跨日：今天空白、昨天留在历史；离线跨日仍归昨天', async (t) => {
  const h = setup(t);
  await h.controller.show(true);
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '昨天写的');
  await h.controller._internals.settle();

  // 离线跨日：昨天的稿保持昨天的 workDate。
  h.server.online = false;
  h.server.today = '2026-11-10';
  h.advance(new Date('2026-11-09T16:30:00Z')); // Asia/Singapore 已经是 11-10 00:30
  await h.controller.retryAll();
  const after = h.controller.snapshot();
  assert.equal(after.today, '2026-11-10');
  assert.equal(after.viewDate, '2026-11-10');
  assert.equal(after.notes.length, 0, '新的一天从空白开始');
  assert.equal(after.history[0].date, '2026-11-09');

  // 回看昨天：原稿仍在，只读。
  h.server.online = true;
  await h.controller.show(true);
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

test('空的一天不再自动摆规划贴（用户 11-26）：dailyPlanNote 关掉时今天什么都不建', async (t) => {
  const h = setup(t, { dailyPlanning: true, dailyPlanNote: false });
  await h.controller.start();
  await h.controller._internals.settle();
  assert.deepEqual(h.controller.snapshot().notes.map(note => note.noteId).filter(id => id.startsWith('daily-plan-')), []);
  assert.ok(![...h.server.notes.keys()].some(key => String(key).includes('daily-plan-')), '主机上也没有');
});

test('小镇日界：离线保留昨日原稿，今日规划同一账号每天只生成一次', async (t) => {
  const h = setup(t, { dailyPlanning: true });
  await Promise.all([h.controller.start(), h.controller.start()]);
  await h.controller._internals.settle();
  const yesterday = h.controller.snapshot().notes[0];
  assert.equal(yesterday.noteId, 'daily-plan-2026-11-09');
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
  assert.deepEqual(today.notes.map(note => [note.noteId, note.body]), [['daily-plan-2026-11-10', '']]);
  assert.equal(today.history[0].date, yesterday.workDate);
  h.controller.edit(today.notes[0].noteId, '今天离线写的规划');
  assert.ok((await h.controller.shutdown()).ok);

  const restarted = setup(t, { dailyPlanning: true, root: h.root, server: h.server, clock: new Date('2026-11-09T17:00:00Z') });
  await restarted.controller.start();
  assert.deepEqual(restarted.controller.snapshot().notes.map(note => note.body), ['今天离线写的规划']);
  h.server.online = true;
  await restarted.controller.start();
  assert.ok(await restarted.controller._internals.settle());
  assert.equal(h.server.note('daily-plan-2026-11-10').body, '今天离线写的规划');
  await restarted.controller.switchDate(yesterday.workDate);
  assert.equal(restarted.controller.snapshot().notes[0].body, '昨天的亲笔规划');
});

test('喝水一排：用过之后，新的一天在老位置摆回空的一排；撕掉今天那排，之后不再摆回', async (t) => {
  const h = setup(t, { dailyPlanning: true });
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

test('规划贴并发重开不覆盖另一端，删除后在新设备上也不补建', async (t) => {
  const first = setup(t, { dailyPlanning: true });
  await first.controller.start();
  await first.controller._internals.settle();
  const id = 'daily-plan-2026-11-09';
  first.controller.edit(id, '另一端已填写');
  await first.controller._internals.settle();
  const second = setup(t, { dailyPlanning: true, server: first.server });
  await second.controller.start();
  assert.equal(second.controller.snapshot().notes[0].body, '另一端已填写');
  second.controller.setDeleted(id, true);
  await second.controller._internals.settle();
  const third = setup(t, { dailyPlanning: true, server: first.server });
  await third.controller.start();
  assert.equal(third.controller.snapshot().notes.length, 0);
  assert.equal(first.server.note(id).deleted, true);
});

test('离线规划补传遇到另一端先填写，保留本机稿和主机稿', async (t) => {
  const host = setup(t);
  await host.controller.start();
  await host.controller._internals.settle();
  await host.controller.shutdown();
  host.server.online = false;
  const offline = setup(t, { root: host.root, server: host.server, dailyPlanning: true });
  await offline.controller.start();
  const id = 'daily-plan-2026-11-09';
  offline.controller.edit(id, '本机离线填写');
  // 先让离线这台真的在断线时试发一次，再恢复联网。
  await offline.controller._internals.settle(1);

  host.server.online = true;
  const online = setup(t, { server: host.server, dailyPlanning: true });
  await online.controller.start();
  online.controller.edit(id, '另一台先提交');
  await online.controller._internals.settle();
  await offline.controller.start();
  assert.equal(host.server.note(id).body, '另一台先提交');
  await offline.controller._internals.settle();
  assert.equal(offline.controller.snapshot().notes[0].body, '本机离线填写');
  assert.equal(offline.controller.snapshot().notes[0].status, 'conflict');
  assert.equal(host.server.note(id).body, '另一台先提交');
});

test('正常收起前等待本机落盘；本机写失败时不报假成功', async (t) => {
  const h = setup(t);
  await h.controller.show(true);
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '要落盘的字');

  const result = await h.controller.show(false);
  assert.equal(result.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(onDisk.desired.body, '要落盘的字');

  // 让本机目录不可写：状态必须显示“未保存”，不能假装成功。
  await h.controller.show(true);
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
  const hidden = await h.controller.show(false);
  assert.equal(hidden.ok, false, '本机没写成功时不能放行收起');
});

test('正式与样例隔离：不读写 M1 文件', async (t) => {
  const h = setup(t);
  const m1 = path.join(h.root, 'sticky-m1.json');
  fs.writeFileSync(m1, JSON.stringify({ version: 1, items: [{ id: 'old-1', html: 'M1 旧内容' }] }), 'utf8');
  const before = fs.readFileSync(m1, 'utf8');
  await h.controller.show(true);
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-m2-old-'));
  const windows = [];
  class Window extends require('node:events').EventEmitter {
    constructor(options) {
      super();
      this.visible = false;
      this.webContents = new (require('node:events').EventEmitter)();
      this.webContents.mainFrame = {};
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
      windows.push(this);
    }
    loadFile() {}
    isDestroyed() { return !!this.destroyed; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipc = new (require('node:events').EventEmitter)();
  ipc.handle = () => {};
  // 旧主机：/api/notes/* 一律 404，也不能读用户。
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/status') {
      return { status: 200, json: async () => ({ user: { id: 'u-old', name: 'old' }, hasUsers: true }) };
    }
    return { status: 404, json: async () => ({ error: 'not found' }) };
  };
  const controller = createNotesDesktop({
    BrowserWindow: Window,
    ipcMain: ipc,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }) },
    root,
    serverUrl: 'http://127.0.0.1:1',
    fetchImpl,
    openDiary: () => {},
    now: () => new Date('2026-11-09T02:00:00Z'),
  });
  t.after(() => {
    void controller.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await controller.show(true);
  await new Promise((r) => setTimeout(r, 200));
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
  await h.controller.show(true);
  await h.controller._internals.settle();
  const note = await h.controller.add();
  h.controller.edit(note.noteId, '已经保存到主机的第一版');
  await h.controller._internals.settle();
  // 服务已确认过身份，本机记下 last-identity。
  const identityFile = path.join(h.root, 'sticky-m2', require('./notes-local.cjs').hostKeyOf('http://127.0.0.1:6820'), 'last-identity.json');
  assert.ok(fs.existsSync(identityFile), '服务确认身份后应记下本机身份');

  // 断线后再写：只有本机稿，服务没有这一版。
  h.server.online = false;
  h.controller.edit(note.noteId, '断线后写下的，只在本地');
  await h.controller._internals.settle();
  assert.equal(h.server.note(note.noteId).body, '已经保存到主机的第一版');
  const localOnly = JSON.parse(fs.readFileSync(path.join(h.localDir(), `${note.noteId}.json`), 'utf8'));
  assert.equal(localOnly.desired.body, '断线后写下的，只在本地');

  // 模拟“进程被杀后重开”：新实例、同一 root，但主机仍不可达。
  const windows = [];
  class Window extends (require('node:events').EventEmitter) {
    constructor() {
      super();
      this.visible = false;
      this.webContents = new (require('node:events').EventEmitter)();
      this.webContents.mainFrame = {};
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
      windows.push(this);
    }
    loadFile() {}
    isDestroyed() { return !!this.destroyed; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipc = new (require('node:events').EventEmitter)();
  ipc.handle = () => {};
  const second = createNotesDesktop({
    BrowserWindow: Window,
    ipcMain: ipc,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }) },
    root: h.root,
    serverUrl: 'http://127.0.0.1:6820',
    fetchImpl: h.server.fetch,
    openDiary: () => {},
    now: () => new Date('2026-11-09T02:00:00Z'),
    timezone: 'Asia/Singapore',
  });
  t.after(() => void second.shutdown());
  await second.show(true);
  await new Promise((r) => setTimeout(r, 300));
  const state = second.snapshot();
  assert.equal(state.user?.id, 'u-alice', '应按上次确认的账号接回');
  assert.equal(state.notes.length, 1);
  assert.equal(state.notes[0].body, '断线后写下的，只在本地');
  assert.notEqual(state.notes[0].status, 'saved', '没补传成功前不能显示已保存');

  // 恢复连接后自动补传，且不重复建贴。
  h.server.online = true;
  await second.retryAll();
  await second._internals.settle();
  assert.equal(h.server.count(), 1);
  assert.equal(h.server.note(note.noteId).body, '断线后写下的，只在本地');
});

test('旧日补传：昨天没提交成功的创建/修改，跨日后仍归昨天，且不阻塞今天', async (t) => {
  const h = setup(t);
  await h.controller.show(true);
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
  await h.controller.retryAll();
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
  await h.controller.show(true);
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
  await second.controller.retryAll();
  await second.controller._internals.settle();
  assert.ok(second.server.assets.size >= 1, '恢复上线后应补传到主机');
  const sent = second.server.calls.filter((c) => c.path === '/api/notes/asset/create').map((c) => c.body.opId);
  assert.ok(sent.includes(opIdBefore), '补传必须沿用本机保存的 opId');
});

test('2B 幂等补传：回执丢失后重试同一 opId，不产生重复资源', async (t) => {
  const h = setup(t);
  await h.controller.start();
  await h.controller._internals.settle();
  // 服务端写入成功，但第一次回执在返回途中丢失。
  const original = h.server.fetch;
  let dropped = false;
  h.server.fetch = async (url, init) => {
    const response = await original(url, init);
    if (!dropped && new URL(url).pathname === '/api/notes/asset/create') {
      dropped = true;
      throw new Error('response lost');
    }
    return response;
  };
  const staged = await h.controller.uploadImage({
    assetId: 'asset-idem-0001', noteId: null, workDate: h.server.today,
    name: 'idem.png', mime: 'image/png', data: pngData(), placement: { x: 5, y: 6, width: 160, height: 200 },
  });
  assert.equal(staged.ok, true);
  await h.controller._internals.settle();
  const debug = h.controller._internals.assetDebug();
  // 重试完成后：服务端只有一份资源，本机记录了同一个 opId。
  assert.equal(h.server.assets.size, 1, '同一 assetId 只能有一份资源');
  assert.equal(debug.records[0].uploaded, true, '回执丢失后必须能补传成功');
  assert.equal(debug.records[0].id, 'asset-idem-0001');
  // 读取本机恢复稿，确认 opId 自始至终没变（重开也能用同一次操作）。
  const metaDir = path.join(h.root, 'sticky-m2', hostKeyOf('http://127.0.0.1:6820'), 'u-alice', 'assets', 'meta');
  const meta = JSON.parse(fs.readFileSync(path.join(metaDir, 'asset-idem-0001.json'), 'utf8'));
  assert.ok(meta.opId, 'opId 必须落本机');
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
  await h.controller.uploadImage({ assetId, mime: 'image/png', data: pngData() });
  await h.controller._internals.settle();
  const store = h.controller.localStore;
  const write = store.writeAssetRecord.bind(store);
  store.writeAssetRecord = async () => { throw new Error('disk full'); };
  try {
    assert.equal((await h.controller.saveAssetPatch(assetId, { x: 221, rot: 45, labelText: '纸上记' })).ok, false);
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
  assert.deepEqual([placement.x, placement.rot, placement.labelText], [221, 45, '纸上记']);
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
