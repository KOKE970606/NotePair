import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DouBearStore } from '../src/store.ts';

async function fresh() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-calendar-'));
  const db = new DouBearStore(root);
  return { root, db };
}

test('月历查询：按用户和半开日期区间返回归档/待整理，不串用户', async () => {
  const { root, db } = await fresh();
  try {
    const alice = db.createUser('alice', 's', 'h');
    const bob = db.createUser('bob', 's', 'h');

    // alice：10-01 归档，10-02 有原稿待整理，09-30 不在本月区间。
    db.setCard(alice.id, '2026-10-01', { summary: 'alice 十月初', carry: '' });
    db.setPhase(alice.id, '2026-10-01', 'done');
    db.setPhase(alice.id, '2026-10-02', 'working');
    db.setDraft(alice.id, '2026-10-02', '有原稿但还没整理');
    db.setCard(alice.id, '2026-09-30', { summary: 'alice 九月末', carry: '' });
    // 只有空行的 not_started 不应出现在月历里。
    db.setPhase(alice.id, '2026-10-03', 'not_started');
    // bob 同一天也有卡，不能出现在 alice 的月历里。
    db.setCard(bob.id, '2026-10-01', { summary: 'bob 十月初', carry: '' });
    db.setPhase(bob.id, '2026-10-01', 'done');

    const aliceOct = db.listCalendarMonth(alice.id, '2026-10-01', '2026-11-01');
    assert.deepEqual(
      aliceOct.map((r) => [r.date, r.version, r.phase, r.has_draft]),
      [
        ['2026-10-01', 1, 'done', 0],
        ['2026-10-02', 0, 'working', 1],
      ],
    );

    const bobOct = db.listCalendarMonth(bob.id, '2026-10-01', '2026-11-01');
    assert.deepEqual(
      bobOct.map((r) => r.date),
      ['2026-10-01'],
    );
    assert.equal(db.listCalendarMonth(alice.id, '2026-11-01', '2026-12-01').length, 0);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('日历元数据：人工短记/图标按用户日期保存，重归档不覆盖', async () => {
  const { root, db } = await fresh();
  try {
    const alice = db.createUser('alice', 's', 'h');
    const bob = db.createUser('bob', 's', 'h');
    db.setCard(alice.id, '2026-10-07', { summary: '第一版', carry: '' });
    db.setPhase(alice.id, '2026-10-07', 'done');
    db.setCalendarMeta(alice.id, '2026-10-07', { noteManual: '读完一章', icon: 'journal' });

    let row = db.getDay(alice.id, '2026-10-07')!;
    assert.equal(row.calendar_note_manual, '读完一章');
    assert.equal(row.calendar_icon, 'journal');
    const month = db.listCalendarMonth(alice.id, '2026-10-01', '2026-11-01');
    assert.equal(month[0].calendar_note_manual, '读完一章');
    assert.equal(month[0].calendar_icon, 'journal');

    // 重新归档只更新卡内容，不碰人工短记/图标。
    db.setCard(alice.id, '2026-10-07', { summary: '第二版', carry: '' });
    row = db.getDay(alice.id, '2026-10-07')!;
    assert.equal(row.summary, '第二版');
    assert.equal(row.card_version, 2);
    assert.equal(row.calendar_note_manual, '读完一章');
    assert.equal(row.calendar_icon, 'journal');

    // 另一个用户同一天不受影响。
    db.setCard(bob.id, '2026-10-07', { summary: 'bob', carry: '' });
    db.setCalendarMeta(bob.id, '2026-10-07', { noteManual: 'bob 的短记', icon: 'journal' });
    assert.equal(db.getDay(bob.id, '2026-10-07')!.calendar_note_manual, 'bob 的短记');
    assert.equal(db.getDay(alice.id, '2026-10-07')!.calendar_note_manual, '读完一章');

    // 清空人工值后存 null；旧卡仍可读。
    db.setCalendarMeta(alice.id, '2026-10-07', { noteManual: null, icon: null });
    row = db.getDay(alice.id, '2026-10-07')!;
    assert.equal(row.calendar_note_manual, null);
    assert.equal(row.calendar_icon, null);
    assert.equal(row.summary, '第二版');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('月历查询：不受最近 60 张列表上限影响，早期月份仍完整', async () => {
  const { root, db } = await fresh();
  try {
    const alice = db.createUser('alice', 's', 'h');
    // 早月一张卡。
    db.setCard(alice.id, '2024-02-15', { summary: '早期卡', carry: '' });
    // 之后压 65 张更新卡；listCards 默认只保留最近 60 张。
    for (let i = 0; i < 65; i += 1) {
      const d = new Date(2026, 0, 1 + i, 12, 0, 0, 0);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      db.setCard(alice.id, key, { summary: `近期卡 ${i + 1}`, carry: '' });
    }
    assert.equal(db.listCards(alice.id).length, 60);
    assert.equal(db.listCards(alice.id).some((r) => r.date === '2024-02-15'), false);

    const early = db.listCalendarMonth(alice.id, '2024-02-01', '2024-03-01');
    assert.deepEqual(
      early.map((r) => r.date),
      ['2024-02-15'],
    );

    // 2026-01 的 31 天全部完整返回，不截断。
    const january = db.listCalendarMonth(alice.id, '2026-01-01', '2026-02-01');
    assert.equal(january.length, 31);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
