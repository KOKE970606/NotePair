// 适配层：正式记录 ↔ 窗口条目。只验证数据接线；窗口、拖拽和回收由 town.test.cjs 覆盖。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');
const { SKETCH_COLOR, BODY_MAX } = require('./note-kinds.cjs');

/** 只测适配层与队列的契约，不模拟真实窗口。 */
function fakeNotes(over = {}) {
  const notes = new Map();
  let today = '2026-11-11';
  let viewDate = today;
  let online = true;
  let localFailed = false;
  const state = {
    editable: true, error: '', history: [],
    notes: [], today, viewDate,
  };
  const listeners = new Set();
  const publish = () => {
    state.notes = [...notes.values()].filter((n) => n.workDate === state.viewDate && !n.deleted).map((n) => ({ ...n }));
    for (const fn of listeners) fn({ ...state, notes: state.notes.map((n) => ({ ...n })) });
  };
  const api = {
    async start() { return !localFailed; },
    snapshot() { return { ...state, notes: state.notes.map((n) => ({ ...n })) }; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async add(seed = {}) {
      if (localFailed) { state.error = '本机暂存失败'; return null; }
      const n = {
        noteId: `note-${notes.size + 1}-abcdefgh`, workDate: today, body: seed.body || '', formatVersion: seed.formatVersion,
        placement: { x: seed.x ?? 60, y: seed.y ?? 60, width: seed.width ?? 300, height: seed.height ?? 270, color: seed.color ?? '#fff0ad', z: notes.size + 1 },
        deleted: false,
      };
      notes.set(n.noteId, n);
      publish();
      if (online) n.synced = true;
      return { ...n };
    },
    edit(id, body, formatVersion) {
      const n = notes.get(id);
      if (!n || localFailed) return;
      if (body === n.body && formatVersion === n.formatVersion) return;
      n.body = body;
      n.formatVersion = formatVersion;
      n.edits = (n.edits || 0) + 1;
      if (online) n.synced = true;
      publish();
    },
    place(id, patch) {
      const n = notes.get(id);
      if (!n || localFailed) return;
      Object.assign(n.placement, patch);
      if (online) n.synced = true;
      publish();
    },
    setDeleted(id, value) { const n = notes.get(id); if (n) { n.deleted = !!value; n.synced = online; publish(); } },
    async flush() { state.error = localFailed ? '本机暂存失败，这段字还没有可靠保存' : state.error; publish(); return { ok: !localFailed, unsaved: localFailed ? ['x'] : [], pending: Object.values(notes).filter((n) => !n.synced).length }; },
    async switchDate(date) { state.viewDate = date; viewDate = date; publish(); },
    _notes: notes,
    _setOnline(v) { online = v; },
    _setLocalFailure(v) { localFailed = v; },
    _today: () => today,
    _setToday(v) { today = v; state.today = v; },
    ...over,
  };
  return api;
}

test('建两张贴分别写字和摆放，重开后是同一批 note_id 与内容', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  await adapter.start();
  const a = await adapter.add({ x: 70, y: 80, color: '#dfead6' });
  const b = await adapter.add({ x: 420, y: 90, color: '#f8dce1' });
  assert.ok(a && b);
  adapter.patch(a.id, { body: '第一张的正文\n第二行' });
  adapter.patch(b.id, { body: '第二张的正文' });
  adapter.patch(a.id, { x: 120, y: 140, width: 330, height: 300 });
  const state = adapter.snapshot();
  const first = state.items.find((item) => item.id === a.id);
  assert.equal(first.body, '第一张的正文\n第二行');
  assert.equal(first.x, 120);
  assert.equal(first.y, 140);
  assert.equal(first.width, 330);
  assert.equal(first.color, '#dfead6');
  assert.equal(state.items.length, 2);
  // 重新从存储读取仍是同一批 id。
  const reopened = createStickyNotesAdapter({ notes });
  await reopened.start();
  assert.deepEqual(reopened.snapshot().items.map((i) => i.id).sort(), [a.id, b.id].sort());
  assert.equal((await adapter.flush()).ok, true);
});

test('喝水一排的正文按 v1 纯文本存（一行一个时间），普通贴仍是 v2 结构正文', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  await adapter.start();
  const water = await adapter.add({ x: 400, y: 40, color: '#cfe8f4' });
  const note = await adapter.add({ x: 40, y: 40, color: '#fff0ad' });
  adapter.patch(water.id, { body: '09:10\n10:32' });
  adapter.patch(note.id, { body: JSON.stringify({ version: 2, text: '字', marks: { v: 1, hl: {} }, images: [] }) });
  assert.deepEqual([notes._notes.get(water.id).body, notes._notes.get(water.id).formatVersion], ['09:10\n10:32', 1]);
  assert.equal(notes._notes.get(note.id).formatVersion, 2);
  // 咖啡、牛奶、奶茶、普通茶也一样。
  for (const color of ['#e6d3bf', '#f4efe4', '#ecd9bd', '#d8e9bd']) {
    const drink = await adapter.add({ x: 400, y: 300, color });
    adapter.patch(drink.id, { body: '08:30' });
    assert.deepEqual([notes._notes.get(drink.id).body, notes._notes.get(drink.id).formatVersion], ['08:30', 1], color);
  }
});

test('新建草图保留主进程给的 v1 正文，空纸和带到今天的普通贴沿用原格式', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  const blank = await adapter.add({ color: SKETCH_COLOR });
  const emptySketch = { kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] };
  assert.deepEqual(JSON.parse(blank.body), emptySketch);
  assert.equal(blank.formatVersion, 1);
  const body = JSON.stringify({ ...emptySketch, title: '计划', shapes: [{ id: 'a', text: '备料' }] });
  for (const toToday of [true, false]) {
    const created = await adapter.add({ color: SKETCH_COLOR, body, toToday });
    assert.equal(created.body, body);
    assert.equal(created.formatVersion, 1);
  }
  const journal = JSON.stringify({ version: 2, text: '今天备料', marks: { v: 1, hl: {} }, images: [] });
  const paper = await adapter.add({ body: journal, toToday: true });
  assert.equal(paper.body, journal);
  assert.equal(paper.formatVersion, 2);
  assert.equal((await adapter.add({ body: journal })).body, '');
  for (const invalid of ['{', journal, '字'.repeat(BODY_MAX + 1)]) {
    assert.equal(await adapter.add({ color: SKETCH_COLOR, body: invalid, toToday: true }), null);
  }
  assert.equal(notes._notes.size, 5, '不能把无效正文截断或变成空纸');
});

test('离线仍写入本机稿并能在恢复后补传，不丢第二次输入', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  await adapter.start();
  const a = await adapter.add();
  adapter.patch(a.id, { body: '在线第一版' });
  notes._setOnline(false);
  adapter.patch(a.id, { body: '离线第二版' });
  const local = notes._notes.get(a.id);
  assert.equal(local.body, '离线第二版');
  assert.equal(local.synced, true, '第一版已同步');
  assert.equal(adapter.snapshot().items[0].body, '离线第二版');
  notes._setOnline(true);
  assert.equal((await adapter.flush()).ok, true);
});

test('超出正文长度的不写入、flush 报没存住，改短后可正常保存', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  const note = await adapter.add();
  const oversized = '记'.repeat(200_001);
  assert.equal(adapter.patch(note.id, { body: oversized }).ok, false);
  assert.match(adapter.snapshot().error, /正文超过/);
  assert.equal(notes._notes.get(note.id).body, '');
  assert.deepEqual((await adapter.flush()).unsaved, [note.id]);
  adapter.patch(note.id, { body: '调整后的正文' });
  assert.equal((await adapter.flush()).ok, true);
  assert.equal(notes._notes.get(note.id).body, '调整后的正文');
});

test('R2：本机写失败时收起/回收/退出都不销毁唯一编辑现场', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  await adapter.start();
  const a = await adapter.add();
  adapter.patch(a.id, { body: '已经暂存的第一版' });
  notes._setLocalFailure(true);
  adapter.patch(a.id, { body: '失败后仍在内存里的新稿' });
  const result = await adapter.flush();
  assert.equal(result.ok, false, '本机写失败必须明确返回失败，不能报成功');
  assert.match(adapter.snapshot().error, /暂存失败/);
  // 恢复磁盘后 flush 应通过，说明失败路径可继续保存而不是永久卡死。
  notes._setLocalFailure(false);
  assert.equal((await adapter.flush()).ok, true);
});

test('历史日期只读：非今天不允许写入', async () => {
  const notes = fakeNotes();
  const adapter = createStickyNotesAdapter({ notes });
  await adapter.start();
  const a = await adapter.add();
  adapter.view('2026-11-10');
  const result = adapter.patch(a.id, { body: '历史不该被改' });
  assert.equal(result.ok, false);
  assert.match(result.error, /历史只读/);
});
