import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCodexArchive } from '../src/codex-archive.ts';
import { photoAccess, planRoom, readDecisions } from '../src/codex-vision.ts';
import type { CodexImage } from '../src/codex-images.ts';
import type { FetchLike } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { NoteStore } from '../src/notes.ts';
import { saveReviewLanguage } from '../src/review-language.ts';
import { defaultSettings, loadSettings, savePersonalModel } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';

const input = { provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash',
  apiKey: 'sk-cp-' + 'fixture', codexPhotos: true };
const quota = (five = '1%', week = '2%') => Response.json({ base_resp: { status_code: 0 }, model_remains: [{
  model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: five,
  current_weekly_total_percent: '100%', current_weekly_used_percent: week,
}] });
const response = (txt: string) => Response.json({ choices: [{ message: { content: txt } }],
  usage: { prompt_tokens: 15, completion_tokens: 25 } });
const png = (i: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('private-image-' + i)]);
const jpeg = (i: number) => Buffer.from([255, 216, i, 255, 217]);
const item = (i: number, day = '2024-04-11'): CodexImage => ({ day, key: 'anonymous-' + i, read: async () => png(i) });

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'solo-images-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const store = new NoteStore(db.db, db.noteAssetsDir);
  const mock = { clock: 0, day: '2025-05-15', scanned: 0, calls: 0, quotaCalls: 0,
    files: [item(1)], five: '1%', fail: false, bad: false, payload: [] as string[] };
  await savePersonalModel(root, input);
  const request: FetchLike = async (url, init) => {
    assert.equal(init?.redirect, 'error');
    if (String(url).endsWith('/remains_percent')) {
      mock.quotaCalls++;
      return quota(mock.five);
    }
    assert.equal(String(url), input.baseUrl + '/chat/completions');
    mock.calls++;
    mock.payload.push(String(init?.body));
    if (mock.fail) return new Response('secret-upstream-reply', { status: 429 });
    if (mock.bad) return response('[]');
    const images = JSON.parse(mock.payload.at(-1)!).messages[0].content.slice(1);
    return response(JSON.stringify(images.map((part: any, index: number) => {
      const keep = Buffer.from(part.image_url.url.split(',')[1], 'base64')[2] !== 2;
      return { n: index + 1, keep, tags: keep ? ['插画', '花园'] : [] };
    })));
  };
  const make = (overrides = {}) => createCodexArchive({
    root, store, user: 'alice', today: () => mock.day, now: () => mock.clock, request,
    list: async () => { mock.scanned++; return [...mock.files]; },
    thumbnail: async data => jpeg(Number(data.toString().split('-').at(-1))),
    ...overrides,
  });
  const rows = () => db.db.prepare('SELECT * FROM note_assets ORDER BY work_date DESC').all();
  return { mock, make, db, store, rows, root };
}

test('默认关闭、非官方地址、按量 Key、其他模型和模拟配置均不能枚举或发图', async t => {
  const { mock, root, make } = await fixture(t);
  assert.equal(photoAccess(defaultSettings()), 'off');
  const job = make();
  for (const change of [{ codexPhotos: false }, { apiKey: 'sk-paid' }, { model: 'anything' },
      { baseUrl: 'https://api.minimax.cn.attacker.invalid/v1' }, { baseUrl: 'http://api.minimax.cn/v1' },
      { provider: 'mock' }]) {
    await savePersonalModel(root, { ...input, ...change });
    await job.tick();
    assert.notEqual(job.progress().state, 'running');
  }
  assert.equal(mock.scanned + mock.calls + mock.quotaCalls, 0);
});

test('单机分批、按原日期归档，多次启动只处理新图。相同图和只有元数据不同的图各保留一张', async t => {
  const { mock, db, store, make, rows, root } = await fixture(t);
  const date = '2024-09-11';
  mock.files = [item(2), item(1, date), { ...item(1), key: 'same' },
    { ...item(9), read: async () => Buffer.from('fake-other-metadata-1') }];
  const job = make();
  await Promise.all([job.tick(), job.tick(), job.tick()]);
  assert.equal(mock.calls, 1);
  const [row] = rows();
  assert.equal(row.work_date, date);
  assert.equal(row.wall_only, 1);
  assert.deepEqual((await store.readAsset('alice', String(row.asset_id)))!.data, png(1));
  assert.deepEqual(db.db.prepare('SELECT tag FROM note_photo_tags ORDER BY tag').all().map(t => t.tag), ['Codex','插画','花园']);
  assert.equal(store.listAssetsByDate('alice', date).length, 0);
  const payload = mock.payload[0];
  assert.equal(JSON.parse(payload).messages[0].content.length, 3);
  assert.match(payload, /data:image\/jpeg;base64,/);
  assert.doesNotMatch(payload, /anonymous-|private-image|2024-09|alice|exec-|generated_images/);
  assert.ok(!payload.includes(png(1).toString('base64')));
  mock.clock += 60_000;
  await job.tick();
  assert.deepEqual(job.progress(), { state: 'idle', archived: 1, skipped: 3, pending: 0 });
  const after = make();
  await after.tick();
  assert.equal(mock.calls, 1);
  assert.equal(rows().length, 1);
  mock.files.push(item(3));
  mock.day = '2025-05-16';
  await after.tick();
  assert.equal(rows().length, 2);
  assert.equal(mock.calls, 2);
  assert.equal(loadSettings(root).codexPhotos, true);
});

test('先处理新图，每分钟最多一批。按天限额重启不清零，隔天补齐', async t => {
  const { mock, make, rows, db } = await fixture(t);
  mock.files = [item(6), item(7), item(8), item(9), item(10, '2024-11-06')];
  const job = make();
  await job.tick();
  assert.equal(rows().length, 4);
  assert.equal(rows()[0].work_date, '2024-11-06');
  assert.equal(job.progress().pending, 1);
  await job.tick();
  assert.equal(mock.calls, 1);
  db.db.exec('UPDATE codex_photo_budget SET requests=48');
  const after = make();
  await after.tick();
  assert.equal(after.progress().state, 'limited');
  assert.equal(mock.quotaCalls, 1);
  mock.day = '2025-05-16';
  await after.tick();
  assert.equal(rows().length, 5);
  assert.equal(after.progress().pending, 0);
  assert.equal(db.db.prepare('SELECT requests FROM codex_photo_budget').get()!.requests, 1);
});

test('额度不明或快用完均暂停，失败与错位输出不写图，恢复后重试。账本无图、密钥和模型返回', async t => {
  const { root, mock, make, rows } = await fixture(t);
  const settings = loadSettings(root);
  assert.equal(await planRoom(settings, async () => quota('1%', '88%')), 'limited');
  assert.equal(await planRoom(settings, async () => Response.json({})), 'retry');
  assert.equal(await planRoom(settings, async () => { throw Error('offline'); }), 'retry');
  mock.five = '85%';
  const job = make();
  await job.tick();
  assert.equal(job.progress().state, 'limited');
  assert.equal(mock.calls, 0);
  mock.clock += 3600_000;
  mock.five = '0%';
  mock.fail = true;
  await job.tick();
  assert.equal(job.progress().state, 'retry');
  mock.clock += 900_000;
  mock.fail = false;
  mock.bad = true;
  await job.tick();
  assert.equal(mock.calls, 2);
  assert.equal(rows().length, 0);
  mock.clock += 900_000;
  mock.bad = false;
  await job.tick();
  assert.equal(rows().length, 1);
  const calls = await readModelCalls(root);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.business === 'codex-photos'));
  assert.doesNotMatch(JSON.stringify(calls), /private-image|secret-upstream-reply|base64|sk-cp-|插画/);
});

test('查额度时用户关闭或更换地址，不向任何地址继续发图', async t => {
  const { root, make, rows } = await fixture(t);
  let calls = 0;
  const job = make({ request: async () => {
    calls++;
    await savePersonalModel(root, { ...input, codexPhotos: false });
    return quota();
  } });
  await job.tick();
  assert.equal(calls, 1);
  assert.equal(rows().length, 0);
});

test('无可用缩图不发送原图，离线恢复后补齐。语言沿用界面', async t => {
  const { mock, make, db, rows } = await fixture(t);
  saveReviewLanguage(db.db, 'alice', 'en');
  const job = make({ thumbnail: async () => null });
  await job.tick();
  assert.equal(mock.calls + mock.quotaCalls, 0);
  assert.equal(job.progress().state, 'retry');
  await make().tick();
  assert.match(mock.payload[0], /标签用英文/);
  assert.equal(rows().length, 1);
});

test('严格检查模型返回，拒绝重复编号、过长标签、注入和数量不匹配', () => {
  const ok = { n: 1, keep: true, tags: ['风景'] };
  assert.deepEqual(readDecisions(JSON.stringify([ok]), 1), [['Codex', '风景']]);
  for (const raw of [[ok, ok], [{ ...ok, n: 2 }], [{ ...ok, tags: ['https://bad.invalid'] }],
    [{ ...ok, tags: ['x'.repeat(25)] }], [{ ...ok, keep: 'yes' }], [], [{}]]) {
    assert.throws(() => readDecisions(JSON.stringify(raw), raw.length || 1));
  }
});
