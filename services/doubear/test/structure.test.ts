import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DouBearStore } from '../src/store.ts';
import { DayService, dateKey } from '../src/day.ts';
import { Clockout } from '../src/clockout.ts';
import { SessionService } from '../src/session.ts';
import type { CardStructure } from '../src/card.ts';
import { mockAnswer, mockMinutes, parseCard } from '../src/model.ts';

const quietLog = { append: async () => undefined } as any;

function structure(parts: Partial<CardStructure> = {}): CardStructure {
  return {
    overview: '今天在写结构化整理。',
    sections: [{ title: '上午', text: '写了总结。' }],
    points: [{ text: '先有结构再谈检索', tags: ['结构'] }],
    memories: ['记得备份'],
    flow: '',
    todos: ['明天交报告'],
    tags: ['结构', '日记'],
    images: [],
    ...parts,
  };
}

async function fresh(): Promise<{ root: string; db: DouBearStore; day: DayService }> {
  const root = await mkdtemp(join(tmpdir(), 'doubear-structure-'));
  const db = new DouBearStore(root);
  return { root, db, day: new DayService(db, 'u-structure') };
}

test('结构：相纸只存库里的原文，卡上带章节/待续/标签', async () => {
  const { root, db, day } = await fresh();
  try {
    const doc = await day.ensureDay(new Date(2026, 9, 20, 12));
    const image = await day.addImage(doc.id, 'p.png', { labelDate: '10/20/2026', labelText: '河边的光' });
    assert.equal(image.labelText, '河边的光');

    let seenImages: unknown = null;
    const clockout = new Clockout(day, quietLog, async ({ images }) => {
      seenImages = images;
      return {
        summary: '今天在写结构化整理。',
        carry: '明天交报告',
        structure: structure({ images: [{ date: '瞎写', note: '模型改过的备注' }] }),
      };
    });
    const r = await clockout.clockOut(new Date(2026, 9, 20, 18));
    assert.equal(r.status, 'done');
    assert.deepEqual(seenImages, [{ date: '10/20/2026', note: '河边的光' }]);

    const card = await day.cardStructure(doc.id);
    assert.ok(card);
    assert.deepEqual(card!.images, [{ date: '10/20/2026', note: '河边的光' }]);
    assert.equal(card!.sections[0].title, '上午');
    assert.deepEqual(card!.todos, ['明天交报告']);
    assert.deepEqual(card!.tags, ['结构', '日记']);

    const text = await day.cardText(doc.id);
    assert.equal(text?.summary, '今天在写结构化整理。');
    assert.equal(text?.carry, '明天交报告');
    assert.equal(text?.structure?.tags.length, 2);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

function sessionFor(day: DayService, now: Date): SessionService {
  const resolver = {
    current: async () => null,
    saveFromDoc: async (docId: string) => ({ date: dateKey(now), docId, phase: 'working' }),
  };
  return new SessionService(
    day,
    { now: () => now } as any,
    { clear: () => undefined } as any,
    resolver as any,
    { clockOut: async () => ({}) } as any,
    quietLog,
  );
}

test('开场：想做来自待续，嘱咐来自记忆点，重叠知识点最多一条', async () => {
  const { root, db, day } = await fresh();
  try {
    const yesterday = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.ensureCard(yesterday.id, {
      summary: '昨天。',
      carry: '明天交报告',
      structure: structure({
        todos: ['明天交报告'],
        memories: ['记得备份'],
        tags: ['项目'],
      }),
    });
    await day.setPhase(yesterday.id, 'done');
    const earlier = await day.ensureDay(new Date(2026, 9, 19, 12));
    await day.ensureCard(earlier.id, {
      summary: '前天。',
      carry: '',
      structure: structure({
        points: [{ text: '早睡才写得动', tags: ['项目', '身体'] }],
        tags: ['项目'],
      }),
    });

    const now = new Date(2026, 9, 21, 9);
    await sessionFor(day, now).start();
    const today = await day.ensureDay(now);
    const draft = (await day.readDraft(today.id))?.markdown ?? '';
    assert.match(draft, /^承接昨天（10月20日 星期二）的整理。/);
    assert.match(draft, /今天想做：\n- 明天交报告/);
    assert.match(draft, /嘱咐：\n- 记得备份\n- 知识点：早睡才写得动/);
    assert.match(draft, /提醒：/);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('开场：旧卡没有结构时只用原来的待续文字', async () => {
  const { root, db, day } = await fresh();
  try {
    const yesterday = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.ensureCard(yesterday.id, { summary: '旧卡', carry: '旧待续' });
    await day.setPhase(yesterday.id, 'done');

    const now = new Date(2026, 9, 21, 9);
    await sessionFor(day, now).start();
    const today = await day.ensureDay(now);
    const draft = (await day.readDraft(today.id))?.markdown ?? '';
    assert.match(draft, /承接昨天（10月20日 星期二）的整理/);
    assert.match(draft, /今天想做：\n- 旧待续/);
    assert.match(draft, /嘱咐：\n\n提醒：/);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('开场：昨天待整理、无卡或未归档时保持空开场，不捏造内容', async () => {
  const { root, db, day } = await fresh();
  try {
    const pending = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.saveDraft(pending.id, '昨天写了，但总结没做完。');
    await day.setPhase(pending.id, 'clockout_pending');

    const now = new Date(2026, 9, 21, 9);
    await sessionFor(day, now).start();
    const today = await day.ensureDay(now);
    const draft = (await day.readDraft(today.id))?.markdown ?? '';
    assert.equal(draft.includes('承接昨天'), false);
    assert.equal(draft.includes('昨天写了'), false);
    assert.equal(draft, '今天想做：\n\n嘱咐：\n\n提醒：');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('开场：当天已有文字、勾选和用户编辑保留；重复上班不重复插入', async () => {
  const { root, db, day } = await fresh();
  try {
    const yesterday = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.ensureCard(yesterday.id, {
      summary: '昨天。',
      carry: '带一件事',
      structure: structure({ todos: ['带一件事', '带一件事'], memories: ['记住这个'] }),
    });
    await day.setPhase(yesterday.id, 'done');

    const now = new Date(2026, 9, 21, 9);
    const today = await day.ensureDay(now);
    await day.saveDraft(today.id, '今天已经写了一句。\n☑ 已经勾好的一项');
    const marks = { v: 1, hl: { 0: [[0, 2]] } };
    await day.setMarks(today.id, marks);

    await sessionFor(day, now).start();
    const first = (await day.readDraft(today.id))?.markdown ?? '';
    assert.equal((first.match(/今天想做：/g) ?? []).length, 1);
    assert.equal((first.match(/- 带一件事/g) ?? []).length, 1);
    assert.match(first, /今天已经写了一句。\n☑ 已经勾好的一项$/);
    assert.deepEqual(await day.getMarks(today.id), marks);

    await sessionFor(day, now).start();
    assert.equal((await day.readDraft(today.id))?.markdown, first);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('开场：昨天开始后重新归档、跨日和空字段都不重写今天已编辑的原稿', async () => {
  const { root, db, day } = await fresh();
  try {
    const yesterday = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.ensureCard(yesterday.id, {
      summary: '昨天。',
      carry: '旧待续',
      structure: structure({ todos: ['旧待续'], memories: ['旧记忆'] }),
    });
    await day.setPhase(yesterday.id, 'done');

    const now = new Date(2026, 9, 21, 9);
    await sessionFor(day, now).start();
    const today = await day.ensureDay(now);
    const first = (await day.readDraft(today.id))?.markdown ?? '';
    await day.saveDraft(today.id, `${first}\n\n用户补的一句话。`);

    // 昨天重新归档后，不再改今天已经开始的稿子。
    await day.ensureCard(yesterday.id, {
      summary: '昨天新版。',
      carry: '新待续',
      structure: structure({ todos: ['新待续'], memories: ['新记忆'] }),
    });
    await sessionFor(day, now).start();
    const second = (await day.readDraft(today.id))?.markdown ?? '';
    assert.match(second, /用户补的一句话。/);
    assert.equal(second.includes('新待续'), false);
    assert.equal(second.includes('旧待续'), true);

    // 跨日：00:05 上班承接的是“昨天”，不是更早的卡。
    await day.ensureCard(today.id, {
      summary: '21 日归档。',
      carry: '二十一待办',
      structure: structure({ todos: ['二十一待办'], memories: ['二十一记忆'] }),
    });
    await day.setPhase(today.id, 'done');
    const midnight = new Date(2026, 9, 22, 0, 5);
    await sessionFor(day, midnight).start();
    const next = await day.ensureDay(midnight);
    const draft = (await day.readDraft(next.id))?.markdown ?? '';
    assert.match(draft, /^承接昨天（10月21日 星期三）的整理/);
    assert.match(draft, /- 二十一待办/);
    assert.match(draft, /- 二十一记忆/);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('开场：结构存在但没有待办/记忆时只留空小标题', async () => {
  const { root, db, day } = await fresh();
  try {
    const yesterday = await day.ensureDay(new Date(2026, 9, 20, 12));
    await day.ensureCard(yesterday.id, {
      summary: '昨天。',
      carry: '',
      structure: structure({ todos: [], memories: [], points: [], tags: [] }),
    });
    await day.setPhase(yesterday.id, 'done');
    const now = new Date(2026, 9, 21, 9);
    await sessionFor(day, now).start();
    const today = await day.ensureDay(now);
    const draft = (await day.readDraft(today.id))?.markdown ?? '';
    assert.equal(draft.includes('承接昨天'), false);
    assert.equal(draft, '今天想做：\n\n嘱咐：\n\n提醒：');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('结构：旧库自动补 structure 列，旧卡仍可读', async () => {
  const { root, db, day } = await fresh();
  try {
    const doc = await day.ensureDay(new Date(2026, 9, 18, 12));
    await day.ensureCard(doc.id, { summary: '旧卡', carry: '旧待续' });
    const row = db.getDay('u-structure', doc.id);
    assert.equal(row?.structure, null);
    assert.equal((await day.cardText(doc.id))?.carry, '旧待续');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('结构不合规：旧两段 JSON 不收，没步骤时流程图为空', () => {
  assert.equal(parseCard('{"summary":"甲","carry":"乙"}'), null);
  assert.equal(parseCard('{"summary":"","carry":""}'), null);
  const noSteps = parseCard(mockAnswer('今天写了一点日记，没有先后步骤。'));
  assert.ok(noSteps);
  assert.equal(noSteps!.flow, '');
  const withSteps = parseCard(mockAnswer('先读原稿，然后归纳，最后落卡。'));
  assert.ok(withSteps);
  assert.match(withSteps!.flow, /先读原稿/);
});

test('模拟档的纪要式整理：一段一个主题，有先后才有流程，明天继续的算还要做', () => {
  const card = parseCard(mockMinutes('先读原稿，然后归纳，最后落卡。明天继续核对。'));
  assert.ok(card?.topics?.length);
  assert.deepEqual(card!.topics![0].flow, ['先读原稿', '然后归纳', '最后落卡']);
  assert.deepEqual(card!.todos, ['明天继续核对']);
});
