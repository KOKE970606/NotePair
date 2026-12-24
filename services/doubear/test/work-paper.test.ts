import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { paperTasks, setPaperTask, unpack } from '../../../desktop/pen-paper.mjs';
import sketch from '../../../desktop/pen-sketch.cjs';
import { NoteReview, sketchDraft } from '../src/note-review.ts';
import { NoteStore, noteView, parseNoteBody, SKETCH_COLOR, type NoteRow } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkPaper, type WorkTopic } from '../src/work-paper.ts';

const user = 'writer', scope = 'test-project', day = '2026-12-01', next = '2026-12-02', later = '2026-12-03';
const label = '核对车厢里的检票顺序';
const topic = (state: 'todo' | 'doing' | 'done' = 'todo', text = '车厢布局已确定。'): WorkTopic =>
  ({ title: '列车检票', text, tasks: [{ label, state }] });
const steps = ['乘客上车', '出示车票', '核对座位'];
const read = (row: NoteRow) => paperTasks(unpack(noteView(row))).map(({ text, state }) => [text, state]);
const textOf = (row: NoteRow) => noteView(row).plainText;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'doubear-work-paper-'));
  const store = new DouBearStore(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const db = store.db, notes = new NoteStore(db);
  const list = (date = day) => notes.listByDate(user, date);
  const paper = createWorkPaper(db, notes, user);
  return { db, notes, list, ...paper };
}

test('原生正文和涂鸦板可再编辑，桌面和每日整理能读到任务、文字与真实连线', async t => {
  const { db, notes, list, apply, counts } = fixture(t);
  const input: WorkTopic = { ...topic(), diagram: steps };
  input.tasks.push({ label: '开门', state: 'doing' }, { label: '点灯', state: 'done' });
  apply(day, scope, input);
  createWorkPaper(db, notes, user).apply(day, scope, input);
  const note = list().find(n => n.color !== SKETCH_COLOR)!, board = list().find(n => n.color === SKETCH_COLOR)!;
  assert.deepEqual(counts(), { notes: 1, boards: 1, open: 2 });
  assert.ok(list().every(n => n.note_id.startsWith('wj-')));
  assert.equal(note.format_version, 2);
  assert.ok(parseNoteBody(note.body, 2));
  assert.deepEqual(read(note), [[label, 'todo'], ['开门', 'doing'], ['点灯', 'done']]);
  assert.match(setPaperTask(noteView(note), { line: 3, state: 'done' }).body, /☑ 核对车厢里的检票顺序/);
  assert.equal(board.format_version, 1);
  const sheet = sketch.parseSketch(board.body);
  assert.equal(sheet.v, 1);
  assert.deepEqual(sheet.shapes.map(s => s.text), steps);
  assert.equal(sheet.edges.length, 2);
  assert.ok(sheet.shapes.every(s => s.x >= 28 && s.x + s.w <= board.width - 28 && s.y >= 48 && s.y + s.h <= board.height - 64));
  const edit = sketch.applySketchPatch(board.body, { updateShapes: [{ id: sheet.shapes[1].id, text: '出示通行证' }] }, board);
  assert.deepEqual(edit.warnings, []);
  assert.match(sketchDraft(edit.body), /乘客上车 → 出示通行证/);
  assert.equal(note.row_version, 1);
  assert.equal(board.row_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM note_ops').get()!.n, 2);
  let seen = '';
  const review = new NoteReview(db, notes, async ({ draft }) => {
    seen = draft;
    return { summary: '', carry: '' };
  }, () => true);
  const result = await review.preview(user, day, () => day);
  assert.equal(result.status, 'ready');
  if (result.status === 'ready') assert.deepEqual(result.sketchIds, [board.note_id]);
  assert.match(seen, /◐ 开门/);
  assert.match(seen, /出示车票 → 核对座位/);
  assert.doesNotMatch(seen, /test-project|fromId|canvasHeight/);
});

test('同日按规范化标题或唯一的具体事项合并，保留旧事实和其他任务，迟到重放不回退', t => {
  const { apply, list, counts, hints } = fixture(t);
  apply(day, scope, { ...topic(), tasks: [...topic().tasks, { label: '试灯', state: 'doing' }] });
  apply(day, scope, { ...topic('doing'), title: '列 车 检 票。' });
  apply(day, scope, { title: '检票流程', text: '检查过车门。车厢布局已确定。', tasks: [
    { label: '核对车厢里的 检票顺序。', state: 'done' }, { label, state: 'todo' },
  ] });
  apply(day, scope, topic());
  assert.deepEqual(counts(), { notes: 1, boards: 0, open: 1 });
  assert.deepEqual(read(list()[0]), [[label, 'done'], ['试灯', 'doing']]);
  assert.equal(textOf(list()[0]), '❖列车检票\n• 车厢布局已确定。\n• 检查过车门。\n☑ ' + label + '\n◐ 试灯');
  assert.equal(list()[0].content_rev, 3);
  assert.deepEqual(hints(day, scope), [{ title: '列车检票', labels: ['试灯'] }]);
  apply(next, scope, { title: '检票流程', text: '添了站牌。', tasks: [] });
  assert.deepEqual(hints(next, scope), [{ title: '检票流程', labels: ['试灯'] }]);
});

test('跨日只写确切进展，乱序补记按各自日期落笔；未提及的未完成事项不丢失', t => {
  const { apply, list, counts, hints } = fixture(t);
  apply(later, scope, topic('done', '已核对全部座位。'));
  const saved = list(later);
  apply(day, scope, topic());
  const first = list();
  assert.deepEqual(hints(day, scope), [{ title: '列车检票', labels: [label] }]);
  apply(next, scope, topic('todo', ''));
  assert.equal(list(next).length, 0);
  apply(next, scope, topic('todo', '更换了车门。'));
  assert.deepEqual(read(list(next)[0]), []);
  assert.deepEqual(hints(next, scope), [{ title: '列车检票', labels: [label] }]);
  apply(next, scope, topic('doing', '开始检查。'));
  assert.deepEqual(read(list(next)[0]), [[label, 'doing']]);
  assert.match(textOf(list(next)[0]), /更换了车门。/);
  assert.deepEqual(list(), first);
  assert.deepEqual(list(later), saved);
  apply('2026-12-04', scope, topic('todo', '站台已换色。'));
  assert.deepEqual(read(list('2026-12-04')[0]), []);
  assert.deepEqual(counts(), { notes: 4, boards: 0, open: 0 });
  assert.deepEqual(hints(later, scope), [{ title: '列车检票', labels: [] }]);
});

test('账号、来源和同名短事项相互隔离，不改已有手写贴或覆盖已有画板', t => {
  const { db, notes, apply, counts, list, hints } = fixture(t);
  notes.create(user, { noteId: 'original', opId: randomUUID(), workDate: day, formatVersion: 1,
    body: '❖列车检票\n☐ ' + label, placement: { x: 0, y: 0, width: 420, height: 280 } });
  notes.create(user, { noteId: 'whiteboard', opId: randomUUID(), workDate: day, formatVersion: 1,
    body: '{}', placement: { x: 450, y: 0, width: 480, height: 360, color: SKETCH_COLOR } });
  const before = list();
  const other = createWorkPaper(db, notes, 'other');
  other.apply(day, scope, topic('done'));
  apply(day, scope, { ...topic(), diagram: steps });
  apply(day, 'other-source', topic('done'));
  for (const title of ['任务甲', '任务乙']) apply(day, scope, { title, text: '', tasks: [{ label: '测试', state: 'todo' }] });
  assert.deepEqual(counts(), { notes: 4, boards: 1, open: 3 });
  assert.deepEqual(other.counts(), { notes: 1, boards: 0, open: 0 });
  assert.equal(hints(day, scope).length, 3);
  assert.equal(hints(day, 'unknown').length, 0);
  for (const row of before) assert.deepEqual(notes.get(user, row.note_id), row);
  for (const a of list()) for (const b of list()) if (a.note_id !== b.note_id) {
    assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height);
  }
});

test('长事项同时出现在两个已有主题时，不猜测第三个标题属于哪一张', t => {
  const { apply, counts, list } = fixture(t);
  for (const title of ['去程', '返程']) apply(day, scope, { title, text: '准备检票。', tasks: [] });
  for (const title of ['去程', '返程']) apply(day, scope, { ...topic(), title });
  const before = list();
  apply(next, scope, { ...topic('done'), title: '临时加班车' });
  assert.deepEqual(list(), before);
  assert.deepEqual(counts(), { notes: 3, boards: 0, open: 2 });
  assert.match(textOf(list(next)[0]), /^❖临时加班车/);
  assert.deepEqual(read(list(next)[0]), [[label, 'done']]);
});

for (const action of ['改写', '移动', '撕掉', '撕后拼回', '接力']) {
  test(action + '后不覆盖、不复活，不提示手写信息，不在其他日期重复跟进原任务', async t => {
    const { notes, apply, list, hints, counts } = fixture(t);
    apply(day, scope, topic());
    const row = list()[0], noteId = row.note_id;
    if (action === '改写') notes.saveBody(user, { noteId, opId: randomUUID(), baseRev: 1, formatVersion: 2,
      body: row.body.replace(label, '手写内容') });
    else if (action === '移动') notes.savePlacement(user, { noteId, opId: randomUUID(), baseRow: 1, placement: { x: 88 } });
    else if (action === '接力') {
      await notes.reuse(user, { sourceId: noteId, revision: 1, opId: randomUUID(), noteId: 'manual-copy', workDate: next, today: () => next });
    } else {
      notes.setDeleted(user, { noteId, opId: randomUUID(), deleted: true });
      if (action === '撕后拼回') notes.setDeleted(user, { noteId, opId: randomUUID(), deleted: false });
    }
    const snapshot = notes.get(user, noteId), following = list(next);
    apply(day, scope, { ...topic('done', '补充'), diagram: steps });
    assert.deepEqual(notes.get(user, noteId), snapshot);
    assert.equal(list().length, action === '撕掉' ? 0 : 1);
    assert.deepEqual(hints(day, scope), []);
    assert.equal(counts().open, 0);
    apply(next, scope, topic('done', action === '接力' ? '接力后的新信息' : ''));
    assert.deepEqual(list(next), following);
  });
}

test('只为 3 至 5 个简短且不同的步骤画图，手改板独立受保护', t => {
  const { apply, list, notes, counts } = fixture(t);
  for (const diagram of [steps.slice(1), [...steps, ...steps], ['一', '二', '一'], ['一', '', '三'], ['一', '长'.repeat(24), '三']]) {
    apply(day, scope, { ...topic(), diagram });
  }
  assert.equal(counts().boards, 0);
  apply(day, scope, { ...topic(), diagram: steps });
  const board = list().find(n => n.color === SKETCH_COLOR)!;
  const edited = board.body.replace('出示车票', '手写文字');
  notes.saveBody(user, { opId: randomUUID(), noteId: board.note_id, baseRev: 1, formatVersion: 1, body: edited });
  apply(day, scope, { ...topic('done'), diagram: [...steps, '检票完成'] });
  assert.equal(notes.get(user, board.note_id)!.body, edited);
  assert.deepEqual(counts(), { notes: 1, boards: 1, open: 0 });
});

test('回放旧流程不覆盖已补充的步骤或生成重复修订', t => {
  const { apply, list } = fixture(t);
  const first = { ...topic(), diagram: steps };
  apply(day, scope, first);
  const more = [...steps, '检票完成', '返回座位'];
  apply(day, scope, { ...topic('done'), diagram: more });
  apply(day, scope, first);
  const board = list().find(n => n.color === SKETCH_COLOR)!;
  assert.equal(board.content_rev, 2);
  const sheet = sketch.parseSketch(board.body);
  assert.deepEqual(sheet.shapes.map(s => s.text), more);
  assert.equal(sheet.edges.length, 4);
  assert.ok(sheet.canvasHeight > board.height);
});

test('读取后到保存前发生拖动时回滚自动修订，保留本人的位置和旧原稿', t => {
  const { notes, apply, list } = fixture(t);
  apply(day, scope, topic());
  const before = list()[0];
  const save = notes.saveBody.bind(notes);
  t.mock.method(notes, 'saveBody', (...args: Parameters<NoteStore['saveBody']>) => {
    notes.savePlacement(user, { noteId: before.note_id, opId: randomUUID(), baseRow: 1, placement: { x: 388 } });
    return save(...args);
  });
  assert.throws(() => apply(day, scope, topic('done')), /原件已更改/);
  apply(day, scope, topic('done'));
  assert.equal(list()[0].body, before.body);
  assert.equal(list()[0].content_rev, 1);
  assert.equal(list()[0].row_version, 2);
  assert.equal(list()[0].x, 388);
});

test('原生创建中断、索引写入失败均能重放，不出现重复原件或部分进度', t => {
  const { db, notes, list, apply, counts } = fixture(t);
  const input = { ...topic(), diagram: steps };
  db.exec(`CREATE TEMP TRIGGER fail_note BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT, 'interrupt'); END`);
  assert.throws(() => apply(day, scope, { ...topic(), tasks: [{ label: '未落纸的任务', state: 'doing' }] }), /interrupt/);
  assert.deepEqual(counts(), { notes: 0, boards: 0, open: 0 });
  db.exec('DROP TRIGGER fail_note');
  db.exec(`CREATE TEMP TRIGGER fail_create BEFORE INSERT ON notes WHEN NEW.color='#ffffff'
    BEGIN SELECT RAISE(ABORT, 'interrupt'); END`);
  assert.throws(() => apply(day, scope, input), /interrupt/);
  assert.deepEqual(counts(), { notes: 1, boards: 0, open: 1 });
  db.exec('DROP TRIGGER fail_create');
  createWorkPaper(db, notes, user).apply(day, scope, input);
  assert.deepEqual(counts(), { notes: 1, boards: 1, open: 1 });
  const before = list();
  db.exec(`CREATE TEMP TRIGGER fail_task BEFORE UPDATE ON work_tasks BEGIN SELECT RAISE(ABORT, 'interrupt'); END`);
  assert.throws(() => apply(day, scope, topic('done')), /interrupt/);
  assert.deepEqual(list(), before);
  assert.equal(counts().open, 1);
  db.exec('DROP TRIGGER fail_task');
  apply(day, scope, topic('done'));
  assert.deepEqual(counts(), { notes: 1, boards: 1, open: 0 });
});
