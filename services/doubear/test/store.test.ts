import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DayService, dateKey } from '../src/day.ts';
import { DouBearStore } from '../src/store.ts';

async function fresh() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-store-'));
  const db = new DouBearStore(root);
  return { root, db, day: new DayService(db, 'u-test') };
}

test('库：一天一条，重复 ensure 不新增', async () => {
  const { root, db, day } = await fresh();
  try {
    const d = new Date(2026, 9, 19);
    const a = await day.ensureDay(d);
    const b = await day.ensureDay(d);
    assert.equal(a.id, b.id);
    assert.equal(a.id, dateKey(d));
    assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM days').get().c, 1);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('库：原稿、相位、勾选/马克笔跨重启还在', async () => {
  const { root, db, day } = await fresh();
  const d = new Date(2026, 9, 19);
  try {
    const doc = await day.ensureDay(d);
    await day.setPhase(doc.id, 'working');
    await day.saveDraft(doc.id, '☑ 买咖啡豆\n\n普通一行');
    await day.setMarks(doc.id, { v: 1, hl: { 1: [[0, 2]] } });
  } finally {
    db.close();
  }

  const db2 = new DouBearStore(root);
  const day2 = new DayService(db2, 'u-test');
  try {
    const doc = await day2.ensureDay(d);
    assert.equal(await day2.getPhase(doc.id), 'working');
    assert.equal((await day2.readDraft(doc.id))?.markdown, '☑ 买咖啡豆\n\n普通一行');
    assert.deepEqual(await day2.getMarks(doc.id), { v: 1, hl: { 1: [[0, 2]] } });
  } finally {
    db2.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('库：一天一张卡，再下班是更新不是第二张', async () => {
  const { root, db, day } = await fresh();
  try {
    const doc = await day.ensureDay(new Date(2026, 9, 19));
    const a = await day.ensureCard(doc.id, { summary: '第一版', carry: '明天继续' });
    const b = await day.ensureCard(doc.id, { summary: '第二版', carry: '明天继续' });
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(await day.countCards(doc.id), 1);
    assert.deepEqual(await day.cardText(doc.id), { summary: '第二版', carry: '明天继续', structure: null, version: 2 });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('库：图片坐标、大小、角度、相框、叠放顺序都在库里', async () => {
  const { root, db, day } = await fresh();
  try {
    const doc = await day.ensureDay(new Date(2026, 9, 19));
    const one = await day.addImage(doc.id, 'a.png', { x: 40, y: 100 });
    const two = await day.addImage(doc.id, 'b.png', { x: 330, y: 100 });
    await day.setImagePlacement(one.id, { size: 140, rot: 15, frame: 'daisy' });
    await day.bringToFront(one.id);

    const list = await day.imagePlacements(doc.id);
    assert.equal(list.length, 2);
    const a = list.find((x) => x.id === one.id)!;
    assert.equal(a.x, 40);
    assert.equal(a.y, 100);
    assert.equal(a.size, 140);
    assert.equal(a.rot, 15);
    assert.equal(a.frame, 'daisy');
    assert.ok(a.order > list.find((x) => x.id === two.id)!.order, '拖过的在更上面');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('相纸：日期、八个完整字符、独立宽高和双胶带跨重启保留', async () => {
  const { root, db, day } = await fresh();
  let imageId;
  try {
    const doc = await day.ensureDay(new Date(2026, 10, 11));
    const image = await day.addImage(doc.id, 'photo.png', { frame: 'sage-tape' });
    imageId = image.id;
    assert.equal(image.labelDate, '11/11/2026');
    assert.equal(image.rot, 0);
    await day.setImagePlacement(image.id, { width: 360, height: 240, tapeLayout: 'sides', tapeCount: 2 });
    await day.setImageLabel(image.id, { labelDate: '11/12/2026', labelText: '👨‍👩‍👧‍👦河边的光很好看多余' });
  } finally { db.close(); }
  const reopened = new DouBearStore(root);
  try {
    const image = (await new DayService(reopened, 'u-test').imagePlacements('2026-11-11')).find((x) => x.id === imageId);
    assert.equal(image?.labelDate, '11/12/2026');
    assert.equal(image?.labelText, '👨‍👩‍👧‍👦河边的光很好看');
    assert.equal(image?.width, 360);
    assert.equal(image?.height, 240);
    assert.equal(image?.tapeCount, 2);
    assert.equal(image?.tapeLayout, 'sides');
  } finally { reopened.close(); await rm(root, { recursive: true, force: true }); }
});

test('日历元数据：旧 days 表自动补列，旧卡仍可读写', async () => {
  const { root, db, day } = await fresh();
  const doc = await day.ensureDay(new Date(2026, 9, 19));
  await day.ensureCard(doc.id, { summary: '旧卡', carry: '' });
  const file = db.file;
  db.close();
  const legacy = new DatabaseSync(file);
  for (const key of ['calendar_note_ai', 'calendar_note_manual', 'calendar_icon']) {
    legacy.exec(`ALTER TABLE days DROP COLUMN ${key}`);
  }
  legacy.close();
  const migrated = new DouBearStore(root);
  try {
    const row = migrated.getDay('u-test', doc.id)!;
    assert.equal(row.summary, '旧卡');
    assert.equal(row.calendar_note_ai, null);
    assert.equal(row.calendar_note_manual, null);
    assert.equal(row.calendar_icon, null);
    migrated.setCalendarMeta('u-test', doc.id, { noteManual: '补上的短记', icon: 'journal' });
    assert.equal(migrated.getDay('u-test', doc.id)!.calendar_note_manual, '补上的短记');
  } finally {
    migrated.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('相纸：旧表自动补列且旧照片和原稿不变', async () => {
  const { root, db, day } = await fresh();
  const doc = await day.ensureDay(new Date(2026, 9, 19));
  const image = await day.addImage(doc.id, 'legacy.png', { x: 40, y: 70, frame: 'daisy' });
  await day.saveDraft(doc.id, '原稿不动');
  const file = db.file;
  db.close();
  const legacy = new DatabaseSync(file);
  for (const key of ['label_date', 'label_text', 'width', 'height', 'tape_layout', 'tape_count']) legacy.exec(`ALTER TABLE images DROP COLUMN ${key}`);
  legacy.close();
  const migrated = new DouBearStore(root);
  try {
    const service = new DayService(migrated, 'u-test');
    const restored = (await service.imagePlacements(doc.id))[0];
    assert.equal(restored.id, image.id);
    assert.equal(restored.x, 40);
    assert.equal(restored.y, 70);
    assert.equal(restored.labelDate, '10/19/2026');
    assert.equal(restored.width, null);
    assert.equal((await service.readDraft(doc.id))?.markdown, '原稿不动');
    await service.setImagePlacement(image.id, { width: 320, height: 280 });
    assert.equal((await service.imagePlacements(doc.id))[0].width, 320);
  } finally { migrated.close(); await rm(root, { recursive: true, force: true }); }
});
