import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.ts';
import { SiyuanClient } from '../src/siyuan.ts';
import { dateKey, DayService, hpath } from '../src/day.ts';
import { Clockout } from '../src/clockout.ts';
import { EventLog } from '../src/events.ts';
import { SessionResolver, SessionStore } from '../src/state.ts';
import { SessionService } from '../src/session.ts';
import type { Clock } from '../src/clock.ts';

const cfg = loadConfig();
const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);
const root = cfg.paths.root;
const log = new EventLog(root);

async function kernelUp(): Promise<boolean> {
  try {
    await su.version();
    return true;
  } catch {
    return false;
  }
}
const up = await kernelUp();
const skip = up ? false : '思源内核没在跑，先执行 scripts/bootstrap.ps1';

const seed = Math.floor(Math.random() * 9000);
const okSummary = async () => ({ summary: '自动下班的总结。', carry: '明天继续。' });

// 跑完把临时库删掉，别在思源里攒一堆 “M2测试 …”
const createdNotebooks: string[] = [];
after(async () => {
  if (!up) return;
  const list = await su.listNotebooks();
  for (const name of createdNotebooks) {
    const hit = list.find((n) => n.name === name);
    if (hit) await su.api('/api/notebook/removeNotebook', { notebook: hit.id });
  }
});

/** 每个用例一个独立笔记本，避免重建时互相串库。 */
async function ctx(tag: string, start: Date) {
  const name = `DouBear M2测试 ${seed}-${tag}`;
  createdNotebooks.push(name);
  const notebook = await su.ensureNotebook(name);
  const day = new DayService(su, notebook);
  const store = new SessionStore(root);
  store.clear();
  let current = new Date(start.getTime());
  const clock: Clock & { set(d: Date): void } = {
    now: () => new Date(current.getTime()),
    set: (d: Date) => {
      current = new Date(d.getTime());
    },
  };
  const resolver = new SessionResolver(su, day, store, notebook, clock);
  const clockout = new Clockout(day, log, okSummary);
  const session = new SessionService(day, clock, store, resolver, clockout, log);
  return { notebook, day, store, clock, resolver, clockout, session };
}

// 用“今天往前二十天”附近的日期，恢复扫描才能看到它们
const baseDay = (() => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 20);
  return d;
})();
function dayAt(offset: number, h = 23, m = 0): Date {
  const d = new Date(baseDay);
  d.setDate(d.getDate() + offset);
  d.setHours(h, m, 0, 0);
  return d;
}

test('午夜：上班中跨 00:00，自动收在旧日期，原稿不丢', { skip }, async () => {
  const d = dayAt(1, 23, 50);
  const c = await ctx('midnight', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '差十分钟还没写完的原稿。');

  c.clock.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 5));
  const r = await c.session.tick();
  assert.equal(r.action, 'auto-clockout');
  assert.equal(r.date, dateKey(d));
  assert.equal(r.clockout?.status, 'done');

  // 卡片落在旧日期那篇上
  assert.equal(await c.day.countCards(doc.id), 1);
  assert.equal(await c.day.getPhase(doc.id), 'done');
  // 原稿逐字还在
  assert.equal((await c.day.readDraft(doc.id))?.markdown, '差十分钟还没写完的原稿。');
  // 没有为新的一天建文档
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12, 0, 0);
  assert.equal((await su.idsByHPath(c.notebook, hpath(tomorrow))).length, 0);
});

test('午夜：补算重复触发，仍只有一张卡', { skip }, async () => {
  const d = dayAt(2, 23, 55);
  const c = await ctx('midnight-twice', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '重复触发测试。');
  c.clock.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 5));
  await c.session.tick();
  c.clock.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 20));
  const r2 = await c.session.tick();
  // 收完之后指针已清空，第二次要么没事可做，要么只是在等
  assert.ok(r2.action === 'none' || r2.action === 'waiting', `unexpected ${r2.action}`);
  assert.equal(await c.day.countCards(doc.id), 1);
});

test('恢复：进程没了，新进程凭文档属性补做昨天的归档', { skip }, async () => {
  const d = dayAt(3, 23, 40);
  const c1 = await ctx('crash', d);
  await c1.session.start();
  const doc = await c1.day.ensureDay(d);
  await c1.day.saveDraft(doc.id, '写到一半进程就被关了。');

  // 全新的服务实例，模拟重启
  const c2 = await ctx('crash', new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 0, 0));
  const r = await c2.session.tick();
  assert.equal(r.action, 'auto-clockout');
  assert.equal(r.clockout?.docId, doc.id);
  assert.equal(await c2.day.countCards(doc.id), 1);
  assert.equal((await c2.day.readDraft(doc.id))?.markdown, '写到一半进程就被关了。');
});

test('恢复：归档中途崩（clocking_out），重跑续做且不重复', { skip }, async () => {
  const d = dayAt(4, 22, 0);
  const c = await ctx('clocking-out', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '归档到一半崩了。');
  await c.day.setPhase(doc.id, 'clocking_out');
  await c.resolver.saveFromDoc(doc.id);

  const r = await c.session.tick();
  assert.equal(r.action, 'resume');
  assert.equal(await c.day.countCards(doc.id), 1);
  assert.equal(await c.day.getPhase(doc.id), 'done');
});

test('恢复：删掉 state/session.json，仍能从文档找回未收尾的一天', { skip }, async () => {
  const d = dayAt(5, 23, 30);
  const c = await ctx('no-state', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '指针文件被删了。');
  c.store.clear();

  const fresh = new SessionResolver(su, c.day, c.store, c.notebook);
  const s = await fresh.current();
  assert.equal(s?.docId, doc.id);
  assert.equal(s?.phase, 'working');
});

test('加班：同一天取回原稿，再下班更新同一张卡', { skip }, async () => {
  const d = dayAt(6, 21, 0);
  const c = await ctx('overtime', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '第一版。');
  const first = await c.session.clockOutNow();
  assert.equal(first.created, true);
  assert.equal(await c.day.getPhase(doc.id), 'done');

  const ot = await c.session.overtime();
  assert.equal(ot.session.phase, 'working');
  assert.equal((await c.day.readDraft(doc.id))?.markdown, '第一版。');

  await c.day.saveDraft(doc.id, '加班补写的一段。');
  const second = await c.session.clockOutNow();
  assert.equal(second.created, false);
  assert.ok(second.version >= 2);
  assert.equal(await c.day.countCards(doc.id), 1);
  assert.equal((await c.day.readDraft(doc.id))?.markdown, '加班补写的一段。');
});

test('加班：过了 00:00 不再对当天有效', { skip }, async () => {
  const d = dayAt(7, 22, 0);
  const c = await ctx('overtime-late', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '下班后拖到第二天。');
  await c.session.clockOutNow();

  c.clock.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0, 0));
  await assert.rejects(() => c.session.overtime(), /跨日/);
});

test('上班：第二天开始时，先把昨天没结束的收掉再开今天', { skip }, async () => {
  const d = dayAt(8, 23, 58);
  const c = await ctx('start-next-day', d);
  await c.session.start();
  const yesterday = await c.day.ensureDay(d);
  await c.day.saveDraft(yesterday.id, '昨天没点下班。');

  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 30, 0);
  c.clock.set(next);
  const r = await c.session.start();
  assert.equal(await c.day.countCards(yesterday.id), 1);
  assert.equal(r.session.date, dateKey(next));
  assert.equal(await c.day.getPhase(r.session.docId), 'working');
});

test('指针：在别的日子保存正文，不能把今天的指针带走', { skip }, async () => {
  const c = await ctx('pointer-save', new Date());
  await c.session.start(); // 今天上班
  await c.session.clockOutNow(); // 今天下班（无模型 → pending）

  const other = new Date();
  other.setDate(other.getDate() + 1);
  const doc = await c.day.ensureDay(other);
  await c.day.saveDraft(doc.id, '在明天那一页写的字。');
  const s = await c.resolver.saveFromDoc(doc.id);
  assert.equal(s.date, dateKey(other), '返回的是那一天的会话');
  assert.equal((await c.day.readDraft(doc.id))?.markdown, '在明天那一页写的字。');

  // 指针还在今天，所以加班仍然可用
  const ot = await c.session.overtime();
  assert.equal(ot.session.date, dateKey(new Date()));
});

test('加班：指针丢了、今天已经做成卡片，也要能取回原稿', { skip }, async () => {
  const c = await ctx('overtime-nopointer', new Date());
  await c.session.start();
  const doc = await c.day.ensureDay(c.clock.now());
  await c.day.saveDraft(doc.id, '已经做成卡片的原稿。');
  await c.session.clockOutNow(); // 有总结 → done，并且生成了卡片
  assert.equal(await c.day.getPhase(doc.id), 'done');
  assert.equal(await c.day.countCards(doc.id), 1);

  c.store.clear(); // 指针丢了（正库就是这种：done 的日子重建不出来）
  const ot = await c.session.overtime();
  assert.equal(ot.docId, doc.id);
  assert.equal(await c.day.getPhase(doc.id), 'working');
  assert.equal((await c.day.readDraft(doc.id))?.markdown, '已经做成卡片的原稿。');
});

test('相位只认文档属性：清指针 + 新实例仍读得出 done', { skip }, async () => {
  const d = dayAt(9, 20, 0);
  const c = await ctx('phase-truth', d);
  await c.session.start();
  const doc = await c.day.ensureDay(d);
  await c.day.saveDraft(doc.id, '相位真相测试。');
  await c.session.clockOutNow();
  c.store.clear();
  const freshDay = new DayService(new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token), c.notebook);
  assert.equal(await freshDay.getPhase(doc.id), 'done');
});
