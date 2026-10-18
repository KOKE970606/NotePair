import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig, parseToml } from '../src/config.ts';
import { SiyuanClient } from '../src/siyuan.ts';
import { DayService, dateKey, hpath } from '../src/day.ts';
import { Clockout, unconfiguredSummarizer } from '../src/clockout.ts';
import { EventLog } from '../src/events.ts';

// ---------- 单元：TOML 子集 ----------
test('toml: 解析段落与字符串/数字/布尔', () => {
  const t = parseToml(`
# 注释
[siyuan]
url = "http://127.0.0.1:6806"
token = "abc"
port = 6806
[models.low_frequency]
provider = "x"
enabled = true
`);
  assert.equal((t.siyuan as any).url, 'http://127.0.0.1:6806');
  assert.equal((t.siyuan as any).port, 6806);
  assert.equal((t.models as any).low_frequency.enabled, true);
});

// ---------- 集成：需要本机内核在跑 ----------
const cfg = loadConfig();
const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);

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

// 每次跑用一批独有日期，避免与历史数据互相干扰
const seed = Math.floor(Math.random() * 900);
function testDay(offset: number): Date {
  return new Date(2001, 0, 1 + seed + offset);
}

let notebook = '';
let day: DayService;
let log: EventLog;
const okSummary = async () => ({ summary: '今天整理了面包店记录。', carry: '明天把照片补进日记。' });

test('kernel: 版本可读', { skip }, async () => {
  assert.match(await su.version(), /^\d+\.\d+\.\d+/);
});

test('day: 同一天两次 ensureDay 得到同一篇', { skip }, async () => {
  notebook = await su.ensureNotebook('DouBear 自测');
  day = new DayService(su, notebook);
  log = new EventLog(cfg.paths.root);
  const d = testDay(0);
  const a = await day.ensureDay(d);
  const b = await day.ensureDay(d);
  assert.equal(a.id, b.id);
  assert.equal(a.date, dateKey(d));
  const ids = await su.idsByHPath(notebook, hpath(d));
  assert.equal(ids.length, 1);
});

test('draft: 反复保存仍是一个块，内容被更新', { skip }, async () => {
  const d = testDay(0);
  const doc = await day.ensureDay(d);
  const id1 = await day.saveDraft(doc.id, '第一版原稿');
  const id2 = await day.saveDraft(doc.id, '第二版原稿，改了两个地方');
  assert.equal(id1, id2);
  const read = await day.readDraft(doc.id);
  assert.equal(read?.markdown, '第二版原稿，改了两个地方');
});

test('clockout: 第一次下班生成唯一一张卡，原稿不删', { skip }, async () => {
  const d = testDay(1);
  const clock = new Clockout(day, log, okSummary);
  const doc = await day.ensureDay(d);
  await day.saveDraft(doc.id, '今天写了三段。');
  const r = await clock.clockOut(d);
  assert.equal(r.status, 'done');
  assert.equal(r.created, true);
  assert.equal(await day.countCards(doc.id), 1);
  assert.equal(await day.getPhase(doc.id), 'done');
  const draft = await day.readDraft(doc.id);
  assert.equal(draft?.markdown, '今天写了三段。', '纸页清空不等于删除原稿');
});

test('clockout: 再点一次只更新同一张卡', { skip }, async () => {
  const d = testDay(1);
  const clock = new Clockout(day, log, okSummary);
  const first = await clock.clockOut(d);
  assert.equal(first.created, false, '第二次不应新建');
  const doc = await day.ensureDay(d);
  assert.equal(await day.countCards(doc.id), 1);
  assert.ok(first.version >= 2);
});

test('clockout: 连点 7 次 + 并发 3 路，仍只有一张卡', { skip }, async () => {
  const d = testDay(2);
  const doc = await day.ensureDay(d);
  await day.saveDraft(doc.id, '并发下班测试。');
  const clock = new Clockout(day, log, okSummary);
  for (let i = 0; i < 7; i++) await clock.clockOut(d);
  await Promise.all([clock.clockOut(d), clock.clockOut(d), clock.clockOut(d)]);
  assert.equal(await day.countCards(doc.id), 1);
});

test('clockout: 没配模型时不造卡、原稿完好、相位待完成', { skip }, async () => {
  const d = testDay(3);
  const doc = await day.ensureDay(d);
  await day.saveDraft(doc.id, '模型不可用时写的字。');
  const clock = new Clockout(day, log, unconfiguredSummarizer);
  const r = await clock.clockOut(d);
  assert.equal(r.status, 'pending');
  assert.equal(await day.countCards(doc.id), 0, '不伪造卡片');
  assert.equal(await day.getPhase(doc.id), 'clockout_pending');
  assert.equal((await day.readDraft(doc.id))?.markdown, '模型不可用时写的字。');
});

test('clockout: 模型抛错也不丢稿、不造卡', { skip }, async () => {
  const d = testDay(4);
  const doc = await day.ensureDay(d);
  await day.saveDraft(doc.id, '模型超时前的字。');
  const clock = new Clockout(day, log, async () => {
    throw new Error('timeout');
  });
  const r = await clock.clockOut(d);
  assert.equal(r.status, 'pending');
  assert.match(String(r.reason), /timeout/);
  assert.equal(await day.countCards(doc.id), 0);
  assert.equal((await day.readDraft(doc.id))?.markdown, '模型超时前的字。');
});

test('image: 引用与位置能写进去、读回来', { skip }, async () => {
  const d = testDay(5);
  const doc = await day.ensureDay(d);
  await day.saveDraft(doc.id, '带一张图的一天。');
  const asset = await su.uploadAsset(new URL('../../../assets/art/town-v1/frame-daisy.png', import.meta.url).pathname.slice(1));
  assert.match(asset, /^assets\/.+\.png$/);
  const placed = await day.addImage(doc.id, asset, { order: 2 });
  assert.equal(placed.order, 2);
  const back = await day.imagePlacements(doc.id);
  const hit = back.find((x) => x.id === placed.id);
  assert.ok(hit);
  assert.equal(hit.asset, asset);
  assert.equal(hit.pos, placed.pos);
});

test('phase: 相位来自文档属性，不依赖 DouBear 索引', { skip }, async () => {
  const d = testDay(1);
  const doc = await day.ensureDay(d);
  const attrs = await su.getAttrs(doc.id);
  assert.equal(attrs['custom-doubear-phase'], 'done');
  assert.equal(attrs['custom-doubear-date'], dateKey(d));
  // .index 从未参与读取；删掉它也不影响这里的判断
  const fresh = new DayService(new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token), notebook);
  assert.equal(await fresh.getPhase(doc.id), 'done');
});
