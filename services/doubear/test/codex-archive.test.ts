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
import { NoteStore, SKETCH_COLOR } from '../src/notes.ts';
import { canonicalPhotoTag } from '../src/photo-labels.ts';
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
  return { mock, make, db, store, rows, root, request };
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

for (const source of ['独立相纸', '在用板图', '刚移出板面', '已撕掉的板', '其他账号', '未来日期', '同大小不同图', '识图时贴上板']) {
  test('归档按原文件查重，保留手贴图及其批注和标签：' + source, async t => {
    const { store, db, mock, make, rows, request } = await fixture(t);
    // 两张同为 68 字节的单像素 PNG，一黑一白。
    const input = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const data = source === '同大小不同图'
      ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64') : input;
    const user = source === '其他账号' ? 'bob' : 'alice';
    const workDate = source === '未来日期' ? '2025-05-16' : '2024-12-20';
    const assetId = 'manual-image', noteId = source === '独立相纸' ? null : 'manual-board';
    const board = (show: boolean) => JSON.stringify({ kind: 'sketch', v: 1, title: '画', strokes: [], edges: [],
      shapes: show ? [{ id: 'pic', kind: 'image', assetId, x: 10, y: 10, w: 100, h: 100 }] : [] });
    if (noteId) store.create(user, { noteId, workDate, body: board(false), formatVersion: 1,
      opId: 'create-board', placement: { color: SKETCH_COLOR } });
    await store.createAsset(user, { assetId, noteId, workDate, data, mime: 'image/png', ext: 'png',
      name: '手贴.png', opId: 'upload-image', image: { assetId, x: 10, y: 10, width: 100, height: 100,
        size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: workDate, labelText: '手写批注' } });
    db.db.prepare('INSERT INTO note_photo_tags VALUES (?,?,?)').run(user, assetId, '手贴签');
    function showImage(show: boolean) {
      assert.ok('ok' in store.saveBody(user, { noteId: noteId!, baseRev: show ? 1 : 2, body: board(show),
        formatVersion: 1, opId: show ? 'show-image' : 'hide-image' }));
    }
    const late = source === '识图时贴上板';
    if (noteId && !late) showImage(true);
    if (source === '刚移出板面') showImage(false);
    if (source === '已撕掉的板') store.setDeleted(user, { noteId: noteId!, deleted: true, opId: 'tear-board' });
    mock.files = [{ ...item(1), read: async () => Buffer.from(input) }];
    let previews = 0;
    const job = make({ thumbnail: async () => { previews++; return jpeg(1); },
      request: async (...args: Parameters<FetchLike>) => {
        const reply = await request(...args);
        if (late && mock.calls) showImage(true);
        return reply;
      } });
    await job.tick();
    const known = source === '独立相纸' || source === '在用板图';
    assert.deepEqual([previews, mock.quotaCalls, mock.calls], known ? [0, 0, 0] : [1, 1, 1]);
    assert.equal(rows().filter(r => r.wall_only).length, Number(!known && !late));
    assert.equal(job.progress().skipped, Number(known || late));
    assert.deepEqual((await store.readAsset(user, assetId))?.data, data);
    assert.equal(store.getAsset(user, assetId)?.label_text, '手写批注');
    assert.deepEqual(db.db.prepare('SELECT tag FROM note_photo_tags WHERE user_id=? AND asset_id=?')
      .all(user, assetId).map(r => r.tag), ['手贴签']);
  });
}

test('新图优先，一分钟一批。旧版当天已计满 48 次也可继续，重启不重新识图', async t => {
  const { mock, make, rows, db } = await fixture(t);
  mock.files = [item(6), item(7), item(8), item(9), item(10, '2024-11-06')];
  const job = make();
  await job.tick();
  assert.equal(rows().length, 4);
  assert.equal(rows()[0].work_date, '2024-11-06');
  assert.equal(job.progress().pending, 1);
  await job.tick();
  assert.equal(mock.calls, 1);
  assert.equal(db.db.prepare("SELECT name FROM sqlite_master WHERE name='codex_photo_budget'").get(), undefined);
  db.db.exec("CREATE TABLE codex_photo_budget(user_id TEXT PRIMARY KEY, day TEXT, requests INTEGER);" +
    "INSERT INTO codex_photo_budget VALUES ('alice', '2025-05-15', 48)");
  const after = make();
  await after.tick();
  assert.equal(after.progress().state, 'idle');
  assert.equal(mock.quotaCalls, 2);
  assert.equal(rows().length, 5);
  assert.equal(after.progress().pending, 0);
  assert.equal(db.db.prepare('SELECT requests FROM codex_photo_budget').get()!.requests, 48);
  mock.files.push(item(11));
  mock.clock += 3600_000;
  await after.tick();
  assert.equal(rows().length, 6);
});

test('同一手账日连跑 49 批，第 50 批仍核对订阅额度，恢复后续跑', async t => {
  const { mock, make } = await fixture(t);
  mock.files = Array.from({ length: 200 }, (_, i) => item(i + 4));
  const job = make();
  for (let i = 0; i < 49; i++) {
    await job.tick();
    assert.equal(mock.calls, i + 1);
    mock.clock += 60_000;
  }
  assert.deepEqual(job.progress(), { state: 'running', archived: 196, skipped: 0, pending: 4 });
  mock.five = '85%';
  await job.tick();
  assert.equal(job.progress().state, 'limited');
  assert.equal(mock.calls, 49);
  assert.equal(mock.quotaCalls, 50);
  mock.five = '0%';
  mock.clock += 3600_000;
  await job.tick();
  assert.deepEqual(job.progress(), { state: 'idle', archived: 200, skipped: 0, pending: 0 });
  assert.equal(mock.calls, 50);
  assert.equal(mock.quotaCalls, 51);
});

test('Codex 先跑完再读 Antigravity，跨来源查重，JPEG 只上传缩略图、保留日期和源图格式', async t => {
  const { root, mock, make, db, rows, store } = await fixture(t);
  await savePersonalModel(root, { ...input, antigravityPhotos: true });
  mock.files = [item(1), { ...item(1), key: 'copy' }, item(3), item(4), item(5), item(6)];
  const original = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from('private-original-9')]);
  let reads = 0;
  const ag: CodexImage = { day: '2025-01-02', key: 'private-ag', mime: 'image/jpeg',
    read: async () => { reads++; return original; } };
  const listAntigravity = async () => [ag, { ...item(3), key: 'from-both' }];
  const job = make({ listAntigravity });
  await job.tick();
  assert.equal(reads, 0);
  assert.equal(job.progress().pending, 4);
  mock.clock += 60_000;
  await job.tick();
  assert.equal(reads, 0);
  assert.equal(job.progress().pending, 2);
  mock.clock += 60_000;
  await job.tick();
  assert.equal(reads, 1);
  assert.equal(mock.calls, 3);
  assert.deepEqual(job.progress(), { state: 'idle', archived: 6, skipped: 2, pending: 0 });
  const [row] = rows();
  assert.equal(row.mime, 'image/jpeg');
  assert.match(String(row.name), /^Antigravity-2025-01-02-[a-f0-9]+\.jpg$/);
  assert.equal(row.work_date, ag.day);
  assert.deepEqual((await store.readAsset('alice', String(row.asset_id)))!.data, original);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM note_photo_tags WHERE tag='Antigravity'").get()!.n, 1);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM note_photo_tags WHERE tag='Codex'").get()!.n, 5);
  assert.doesNotMatch(mock.payload.at(-1)!, /private-ag|Antigravity|2025-01|original/);
  assert.ok(!mock.payload.at(-1)!.includes(original.toString('base64')));
  await make({ listAntigravity }).tick();
  assert.equal(reads, 1);
  assert.equal(mock.calls, 3);
});

test('旧开关不授权新来源，单独开关互不影响，查额度时关闭 Antigravity 不会向模型发图', async t => {
  const { root, mock, make, request } = await fixture(t);
  let scans = 0;
  const listAntigravity = async () => { scans++; return [item(8)]; };
  await make({ listAntigravity }).tick();
  assert.equal(scans, 0);
  await savePersonalModel(root, { ...input, antigravityPhotos: true });
  const job = make({ listAntigravity, request: async (url: URL, init: RequestInit) => {
    await savePersonalModel(root, { ...input, antigravityPhotos: false });
    return request(url, init);
  } });
  await job.tick();
  assert.equal(scans, 1);
  assert.equal(mock.calls, 1);
  assert.equal(mock.quotaCalls, 2);
  assert.equal(job.progress().state, 'off');
  await savePersonalModel(root, { ...input, codexPhotos: false, antigravityPhotos: true });
  await make({ listAntigravity, list: async () => assert.fail('没有授权的 Codex 不应扫描') }).tick();
  assert.equal(scans, 2);
  assert.equal(mock.calls, 2);
});

test('Codex 失败后先重试这一批，尚未轮到的 Antigravity 不读文件', async t => {
  const { root, mock, make } = await fixture(t);
  await savePersonalModel(root, { ...input, antigravityPhotos: true });
  let reads = 0;
  const job = make({ listAntigravity: async () => [{ ...item(7), read: async () => { reads++; return png(7); } }] });
  mock.fail = true;
  await job.tick();
  assert.equal(job.progress().state, 'retry');
  mock.fail = false;
  mock.clock += 900_000;
  await job.tick();
  assert.equal(reads, 0);
  assert.equal(job.progress().pending, 1);
  mock.clock += 60_000;
  await job.tick();
  assert.equal(reads, 1);
  assert.equal(job.progress().state, 'idle');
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
  assert.match(mock.payload[0], /Pixel art/);
  assert.equal(rows().length, 1);
});

test('新归档只把整词近义签合为一个，来源由本机指定，重启不重传', async t => {
  const { make, db, rows } = await fixture(t);
  let calls = 0;
  const job = make({ request: async (url: URL, init: RequestInit) => {
    if (String(url).endsWith('/remains_percent')) return quota();
    calls++;
    assert.match(String(init.body), /像素画/);
    return response(JSON.stringify([{ n: 1, keep: true, tags: ['Antigravity', '像素风', '像素艺术', '像素角色'] }]));
  } });
  await job.tick();
  assert.equal(calls, 1);
  assert.equal(rows().length, 1);
  assert.deepEqual(db.db.prepare('SELECT tag FROM note_photo_tags ORDER BY tag').all().map(t => t.tag),
    ['Codex', '像素画', '像素角色']);
  await make({ request: async () => assert.fail('不应重传') }).tick();
  assert.equal(rows().length, 1);
});

test('近义词按记录语言合并，保留检索细节，不接受只有来源的识图结果', () => {
  const keep = (tags: string[]) => readDecisions(JSON.stringify([{ n: 1, keep: true, tags }]), 1, 'Antigravity');
  assert.deepEqual(keep(['像素插画', '像素画', '游戏UI', 'codex']), [['Antigravity', '像素画', '游戏界面']]);
  assert.deepEqual(keep(['Pixel Art', 'pixel illustration', 'Game interface', 'Game UI']),
    [['Antigravity', 'Pixel art', 'Game UI']]);
  assert.deepEqual(keep(['像素图标', '角色设计稿', '角色设计', '动作帧']), [['Antigravity', '像素图标', '角色设计', '动作帧']]);
  assert.deepEqual(keep(['像素风格', '像素风', '像素艺术', '像素画']), [['Antigravity', '像素画']]);
  assert.deepEqual(keep(['火车', '项目：测试', 'Project：Travel']), [['Antigravity', '火车']]);
  assert.throws(() => keep(['antigravity', 'Codex']), /内容标签/);
  for (const tag of ['Pixel icons', '水彩插画', '手绘风', '像素游戏素材', 'Codex 界面']) {
    assert.equal(canonicalPhotoTag(tag), tag);
  }
});

test('严格检查模型返回，拒绝重复编号、过长标签、注入和数量不匹配', () => {
  const ok = { n: 1, keep: true, tags: ['风景'] };
  assert.deepEqual(readDecisions(JSON.stringify([ok]), 1), [['Codex', '风景']]);
  for (const raw of [[ok, ok], [{ ...ok, n: 2 }], [{ ...ok, tags: ['https://bad.invalid'] }],
    [{ ...ok, tags: ['x'.repeat(25)] }], [{ ...ok, keep: 'yes' }], [], [{}]]) {
    assert.throws(() => readDecisions(JSON.stringify(raw), raw.length || 1));
  }
});
