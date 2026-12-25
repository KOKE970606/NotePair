import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { backupOverdue, createAdmin, hostErrorPayload, BACKUP_OVERDUE_MS } from '../src/admin.ts';
import { AutoBackup, stamp } from '../src/backup.ts';
import { EventLog } from '../src/events.ts';
import { KnowledgeBase } from '../src/kb.ts';
import { appendModelCall } from '../src/ledger.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore } from '../src/notes.ts';
import { loadSettings, saveGateway, settingsPath } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';

const PW = `pw-${randomBytes(6).toString('hex')}`;
const SECRET = `正文-${randomBytes(4).toString('hex')}`;
const HASH = `hash-${randomBytes(6).toString('hex')}`;
const TODAY = '2026-11-24';

/** 起一个只挂管理页接口的小服务器；call 自己带着登录 cookie。 */
async function adminServer(admin: ReturnType<typeof createAdmin>) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body: any = {};
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
    }
    await admin.handle(req, res, url, body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let cookie = '';
  async function call(path: string, body?: any, method = body === undefined ? 'GET' : 'POST') {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set[0].split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) as any };
  }
  return { call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** 一个数据根：一个账号、几天的便利贴和整理、一份更新清单。 */
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-admin-host-'));
  const store = new DouBearStore(root);
  const user = store.createUser('小豆', 'salt', HASH);
  const db = store.db;
  const notes = new NoteStore(db, store.noteAssetsDir);
  const kb = new KnowledgeBase(db, notes, (async () => null) as never, () => true);
  const ts = new Date().toISOString();
  const note = (id: string, date: string, deleted = 0) => db.prepare(
    'INSERT INTO notes (user_id, note_id, work_date, body, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(user.id, id, date, SECRET, deleted, ts, ts);
  const review = (date: string, source: unknown, result: string | null, claim: string | null, retryAt: number) => db.prepare(
    'INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json, result_json, claim, retry_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(user.id, date, 'k', JSON.stringify(source), result, claim, retryAt);
  const some = { notes: [{ noteId: 'n', revision: 1, text: SECRET }], photos: [] };
  note('n23', '2026-11-23'); review('2026-11-23', some, JSON.stringify({ summary: SECRET, carry: '' }), null, 0); // 理好了
  note('n22', '2026-11-22'); review('2026-11-22', some, null, null, Date.now() + 60_000); // 失败了，一分钟后再试
  note('n21', '2026-11-21'); // 后台还没轮到：在排队
  note('n20', '2026-11-20'); review('2026-11-20', { notes: [], photos: [] }, null, null, 0); // 空的一天
  note('n19', '2026-11-19'); review('2026-11-19', some, null, 'c1', Date.now() + 15 * 60_000); // 正在理
  note('n16', '2026-11-16'); // 8 天前：不在这 7 天里
  note('gone', '2026-11-23', 1); // 撕掉的不数
  mkdirSync(join(root, 'desktop-updates'), { recursive: true });
  writeFileSync(join(root, 'desktop-updates', 'latest.json'), '﻿{"version":"0.3.0","files":[]}');
  const admin = createAdmin({
    root, db, kb: () => kb, today: () => TODAY, version: '9.9.9', startedAt: Date.now() - 65 * 60_000,
    timezone: 'Asia/Singapore', access: 'local', autoBackup: new AutoBackup(root), log: new EventLog(root),
  });
  return { root, store, admin };
}

test('Codex 收图仅单机可选，明确勾选才开，旧请求保留授权，关闭后不再授权', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-codex-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const counts = { state: 'running', archived: 12, skipped: 3, pending: 7 };
  const server = await adminServer(createAdmin({ root, solo: true, codexProgress: () => ({ ...counts, file: SECRET }) }));
  t.after(server.close);
  const read = async () => (await server.call('/api/admin/settings')).data;
  const save = (extra: object) => server.call('/api/admin/personal-model', { provider: 'mock', ...extra });
  assert.equal((await read()).codexPhotos, false);
  assert.equal((await read()).antigravityPhotos, false);
  assert.equal((await save({ antigravityPhotos: 1 })).status, 400);
  assert.equal((await save({ codexPhotos: 'true' })).status, 400);
  assert.equal((await read()).codexPhotos, false);
  assert.equal((await save({ codexPhotos: true })).data.codexPhotos, true);
  assert.equal(loadSettings(root).codexPhotos, true);
  assert.deepEqual((await read()).codexProgress, counts);
  assert.equal((await save({})).data.codexPhotos, true);
  assert.equal((await save({ provider: 'compatible', codexPhotos: false })).status, 400);
  assert.equal(loadSettings(root).codexPhotos, true);

  const endpoint = '/api/admin/photo-archive';
  const old = loadSettings(root);
  assert.deepEqual((await server.call(endpoint)).data, {
    codexPhotos: true, antigravityPhotos: false, codexProgress: counts,
  });
  for (const body of [{}, { codexPhotos: false }, { antigravityPhotos: 'false' }, { antigravityPhotos: true, apiKey: SECRET }]) {
    assert.equal((await server.call(endpoint, body)).status, 400);
    assert.deepEqual(loadSettings(root), old);
  }
  assert.deepEqual((await server.call(endpoint, { antigravityPhotos: true })).data, {
    codexPhotos: true, antigravityPhotos: true, codexProgress: counts,
  });
  assert.deepEqual(loadSettings(root), { ...old, antigravityPhotos: true });
  assert.equal((await save({})).data.antigravityPhotos, true);
  assert.equal((await save({ antigravityPhotos: false })).data.codexPhotos, true);
  assert.deepEqual(loadSettings(root), old);

  const other = await adminServer(createAdmin({ root, codexProgress: () => assert.fail('普通主机不读出图进度') }));
  t.after(other.close);
  await other.call('/api/admin/setup', { password: PW });
  const standard = await other.call('/api/admin/settings');
  assert.equal(standard.status, 200);
  assert.equal('codexPhotos' in standard.data || 'antigravityPhotos' in standard.data || 'codexProgress' in standard.data, false);
  assert.equal((await other.call(endpoint)).status, 404);
  assert.equal((await other.call(endpoint, { antigravityPhotos: true })).status, 404);
  assert.equal((await save({ provider: '', codexPhotos: false })).data.codexPhotos, false);
  assert.ok(!loadSettings(root).codexPhotos);
});

test('单机保存共用模型、接笔模型和提示词，省略保留、留白恢复，验证失败不写入', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-personal-sketch-'));
  const server = await adminServer(createAdmin({ root, solo: true }));
  const common = { provider: 'compatible', baseUrl: 'https://test.invalid/v1', model: '共用' };
  const configure = (extra: object) => server.call('/api/admin/personal-model', { ...common, ...extra });
  const calls = (data: any) => data.modules.flatMap((m: any) => m.calls);
  const sketch = (data: any) => calls(data).find((c: any) => c.id === 'sketch-assist');
  try {
    let r = await configure({ apiKey: SECRET });
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r.data).includes(SECRET));
    assert.ok(calls(r.data).every((c: any) => c.model.model === '共用' && c.configured));
    assert.equal(sketch(r.data).followsPersonal, true);
    const shipped = sketch(r.data).defaultPrompt;
    const custom = '第一行\n第二行';
    // 独立指定时恰好同名，换共用模型也不能跟着换。
    r = await configure({ sketchModel: '共用', sketchPrompt: ' 第一行\r\n第二行 ' });
    assert.equal(sketch(r.data).followsPersonal, false);
    r = await configure({ model: '共用二' });
    assert.equal(sketch(r.data).model.model, '共用');
    assert.equal(sketch(r.data).prompt, custom);
    assert.ok(calls(r.data).filter((c: any) => c.id !== 'sketch-assist').every((c: any) => c.model.model === '共用二'));
    const saved = loadSettings(root);
    for (const patch of [
      { sketchPrompt: '字'.repeat(12001) }, { sketchModel: {} },
      { baseUrl: 'https://other.invalid/v1', sketchModel: '另一台', sketchPrompt: '不保存' },
    ]) {
      assert.equal((await configure(patch)).status, 400);
      assert.deepEqual(loadSettings(root), saved);
    }
    for (const provider of ['mock', '']) {
      r = await server.call('/api/admin/personal-model', { provider });
      assert.equal(sketch(r.data).model.model, '共用');
      assert.equal(sketch(r.data).prompt, custom);
      assert.equal(sketch(r.data).configured, provider === 'mock');
      assert.equal(r.data.gateway.hasKey, false);
    }
    r = await configure({ apiKey: SECRET, model: '共用三', sketchModel: ' ', sketchPrompt: '' });
    assert.equal(sketch(r.data).followsPersonal, true);
    assert.equal(sketch(r.data).model.model, '共用三');
    assert.equal(sketch(r.data).prompt, shipped);
    r = await configure({ model: '共用四' });
    assert.equal(sketch(r.data).model.model, '共用四');
    assert.ok(!JSON.stringify(r.data).includes(SECRET));
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const solo of [false, true]) test((solo ? '单机' : '管理网关') + '保存和试连只在同址复用密钥，换址失败不落盘、不联网', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-gateway-language-'));
  const key = 'example-' + randomBytes(8).toString('hex');
  const newKey = 'second-' + randomBytes(8).toString('hex');
  const visits: string[] = [];
  const server = await adminServer(createAdmin({
    root, solo,
    fetchImpl: async (input, init) => {
      visits.push(String(input));
      const expected = String(input).startsWith('https://first.invalid/') ? key : newKey;
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + expected);
      return Response.json({ data: [{ id: 'model/云' }] });
    },
  }));
  const save = (body: object) => server.call(solo ? '/api/admin/personal-model' : '/api/admin/gateway', body);
  const original = { provider: 'compatible', baseUrl: 'https://first.invalid/v1', model: '共用' };
  const changed = { ...original, baseUrl: 'https://other.invalid/v1', model: '新模型' };
  try {
    if (!solo) await server.call('/api/admin/setup', { password: PW });
    assert.equal((await save(original)).status, 400);
    const saved = await save({ ...original, apiKey: key });
    assert.equal(saved.status, 200);
    assert.equal(JSON.stringify(saved.data).includes(key), false);
    assert.equal(saved.data.gateway.keyMasked, '••••' + key.slice(-4));
    const same = { ...original, baseUrl: '  ' + original.baseUrl + '/// ', apiKey: '  ' };
    assert.equal((await save(same)).status, 200);
    assert.equal(loadSettings(root).gateway.apiKey, key);
    assert.deepEqual((await server.call('/api/admin/test', same)).data.models, ['model/云']);
    const snapshot = await readFile(settingsPath(root), 'utf8');
    for (const patch of [
      changed, { ...changed, apiKey: '' }, { ...changed, apiKey: null }, { ...changed, apiKey: ' \t' },
      { ...changed, baseUrl: original.baseUrl + '/other' },
      { ...changed, baseUrl: 'https://first.invalid:8443/v1' },
      { ...changed, baseUrl: 'http://first.invalid/v1' },
    ]) {
      const rejected = await save(patch);
      assert.equal(rejected.status, 400);
      assert.deepEqual(rejected.data, { error: '为这个接口填入密钥' });
      assert.deepEqual((await server.call('/api/admin/test', patch)).data, { ok: false, error: '密钥还没填' });
    }
    assert.equal(await readFile(settingsPath(root), 'utf8'), snapshot);
    assert.deepEqual(visits, [original.baseUrl + '/models']);
    const explicit = { ...changed, apiKey: ' ' + newKey + ' ' };
    assert.deepEqual((await server.call('/api/admin/test', explicit)).data.models, ['model/云']);
    assert.equal(await readFile(settingsPath(root), 'utf8'), snapshot);
    const updated = await save(explicit);
    assert.equal(updated.status, 200);
    assert.equal(JSON.stringify(updated.data).includes(newKey), false);
    assert.deepEqual(loadSettings(root).gateway, { provider: 'compatible', baseUrl: changed.baseUrl, apiKey: newKey });
    assert.deepEqual((await server.call('/api/admin/test', changed)).data.models, ['model/云']);
    assert.equal((await save(original)).status, 400);
    assert.deepEqual(visits, [original.baseUrl, changed.baseUrl, changed.baseUrl].map(base => base + '/models'));
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin 主机/后台/备份/错误：没登录一律 401', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    for (const [path, body] of [['/api/admin/host'], ['/api/admin/background'], ['/api/admin/backups'], ['/api/admin/errors'], ['/api/admin/backups/run', {}]] as Array<[string, any?]>) {
      const r = await s.call(path, body);
      assert.equal(r.status, 401, path);
    }
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin 主机：版本、开了多久、库多大、各表行数、更新源版本、放行范围、时区；不带正文和密码散列', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    await s.call('/api/admin/setup', { password: PW });
    const r = await s.call('/api/admin/host');
    assert.equal(r.status, 200);
    const d = r.data;
    assert.equal(d.version, '9.9.9');
    assert.ok(d.uptimeMs >= 65 * 60_000 - 1000);
    assert.equal(d.root, root);
    assert.ok(d.db.bytes > 0);
    assert.equal(d.users, 1);
    const count = Object.fromEntries(d.tables.map((t: any) => [t.name, t.count]));
    assert.equal(count.notes, 6); // 7 张里撕掉一张
    assert.equal(count.note_daily_reviews, 4);
    assert.equal(count.kb_items, 0);
    assert.equal(count.letters, null); // 这个库里没建来信表
    assert.equal(d.updates, '0.3.0');
    assert.equal(d.access, 'local');
    assert.equal(d.timezone, 'Asia/Singapore');
    assert.equal(d.today, TODAY);
    const all = JSON.stringify(d);
    assert.ok(!all.includes(SECRET) && !all.includes(HASH));
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin 后台：7 天的每日整理各是什么样、没寄的星、两天多没有成功的自动备份标红', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    await s.call('/api/admin/setup', { password: PW });
    let r = await s.call('/api/admin/background');
    assert.equal(r.status, 200);
    assert.equal('counts' in r.data.review, false, '普通主机不返回单机账号的全历史统计');
    const days = Object.fromEntries(r.data.review.users[0].days.map((x: any) => [x.date, x.status]));
    assert.equal(r.data.review.users[0].user, '小豆');
    assert.deepEqual(days, {
      '2026-11-23': 'ready', '2026-11-22': 'failed', '2026-11-21': 'queued', '2026-11-20': 'empty', '2026-11-19': 'running',
    });
    assert.ok(r.data.review.users[0].days.find((x: any) => x.date === '2026-11-22').retryAt);
    assert.deepEqual(r.data.kb.users, [{ user: '小豆', pending: 0, due: 0, attempts: 0, nextAt: null, stopped: false }]);
    assert.ok(!JSON.stringify(r.data).includes(SECRET));
    // 还没有任何备份：标红。
    assert.equal(r.data.backup.on, true);
    assert.equal(r.data.backup.lastResult, null);
    assert.equal(r.data.backup.latestAuto, null);
    assert.equal(r.data.backup.overdue, true);

    // 最新一份自动备份是三天前的：还是标红。
    const into = join(root, 'backups');
    mkdirSync(join(into, `${stamp(new Date(Date.now() - 3 * 86_400_000))}_每日`), { recursive: true });
    r = await s.call('/api/admin/background');
    assert.equal(r.data.backup.overdue, true);
    assert.ok(r.data.backup.latest.daily.at);
    // 一小时前有一份「每月」（每月也是自动备份）：不标红。手动、发布前的不算自动备份。
    mkdirSync(join(into, `${stamp(new Date(Date.now() - 3_600_000))}_每月`), { recursive: true });
    mkdirSync(join(into, `${stamp(new Date())}_手动`), { recursive: true });
    r = await s.call('/api/admin/background');
    assert.equal(r.data.backup.overdue, false);
    assert.ok(r.data.backup.latest.monthly.at && r.data.backup.latest.manual.at);
    assert.equal(r.data.backup.latest.release, null);
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('单机后台按账号汇总全部历史，未入表的贴、相纸按日去重，重试日与七天表一致', async t => {
  const { root, store } = await setup();
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const db = store.db, user = store.getUserByName('小豆')!.id;
  const other = store.createUser('另一个账号', 'salt', HASH).id;
  const add = db.prepare(`INSERT INTO note_daily_reviews
    (user_id, work_date, source_key, source_json, result_json, attempts) VALUES (?, ?, 'k', ?, ?, ?)`);
  const source = JSON.stringify({ notes: [{ text: SECRET }], photos: [] });
  add.run(user, '2026-11-15', source, SECRET, 0);
  add.run(user, '2026-11-14', source, null, 5);
  add.run(user, '2026-11-13', source, null, 0);
  add.run(user, TODAY, source, SECRET, 0);
  add.run(user, '2026-11-25', source, SECRET, 0);
  add.run(other, '2026-11-15', source, SECRET, 0);
  db.prepare('UPDATE note_daily_reviews SET attempts = 5 WHERE work_date = ?').run('2026-11-22');
  const photo = db.prepare(`INSERT INTO note_assets (user_id,asset_id,work_date,name,mime,ext,byte_size,
    created_at,updated_at,wall_only,deleted,note_id) VALUES (?, ?, ?, '', 'image/png', 'png', 5, '', '', ?, ?, ?)`);
  photo.run(user, 'same-day-as-note', '2026-11-16', 0, 0, null);
  photo.run(user, 'first', '2026-11-12', 0, 0, null);
  photo.run(user, 'second', '2026-11-12', 0, 0, null);
  photo.run(user, 'archive', '2026-11-11', 1, 0, null);
  photo.run(user, 'deleted', '2026-11-10', 0, 1, null);
  photo.run(user, 'attached', '2026-11-09', 0, 0, 'paper');
  let enabled = false;
  const noteReview = new NoteReview(db, new NoteStore(db), async () => null, () => true,
    Date.now, () => enabled ? user : undefined);
  const s = await adminServer(createAdmin({ root, db, solo: true, soloUserId: user, today: () => TODAY, noteReview: () => noteReview }));
  t.after(s.close);
  const read = async () => (await s.call('/api/admin/background')).data.review;
  const r = await read();
  // 11/21、16、12 三天未入表，11/13 已入表待处理。今天和未来不在汇总中。
  assert.deepEqual(r.counts, { ready: 2, empty: 1, running: 1, waiting: 1, stopped: 1, queued: 4 });
  assert.equal(r.users.length, 1);
  assert.equal(r.users[0].days.find((day: any) => day.date === '2026-11-22').status, 'failed');
  assert.ok(!JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes('另一个账号'));
  assert.ok(!JSON.stringify(r).includes('2026-11-15'), '七天以外只计数');
  enabled = true;
  const recovered = await read();
  assert.deepEqual(recovered.counts, { ...r.counts, stopped: 0, queued: 5 });
});

test('单机只在实际改好共用模型或凭据时解除本账号等待，保留有效租约和已成功内容', async t => {
  const { root, store } = await setup();
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const db = store.db, user = store.getUserByName('小豆')!.id;
  const noteReview = new NoteReview(db, new NoteStore(db), async () => null, () => true);
  const s = await adminServer(createAdmin({ root, db, solo: true, soloUserId: user, noteReview: () => noteReview }));
  t.after(s.close);
  const save = (change: object) => s.call('/api/admin/personal-model', {
    provider: 'compatible', baseUrl: 'https://test.invalid/v1/', model: '模型甲', ...change,
  });
  const waiting = db.prepare('UPDATE note_daily_reviews SET attempts=5, retry_at=0 WHERE user_id=? AND work_date=?');
  const row = (date: string) => db.prepare('SELECT * FROM note_daily_reviews WHERE user_id=? AND work_date=?').get(user, date)!;
  const active = row('2026-11-19'), ready = row('2026-11-23');
  assert.equal((await save({ apiKey: 'test-key-one' })).status, 200);
  waiting.run(user, '2026-11-22');
  assert.equal((await save({ codexPhotos: true, sketchModel: '另一个模型' })).status, 200);
  assert.equal((await save({ baseUrl: 'https://other.invalid/v1' })).status, 400);
  assert.equal(row('2026-11-22').attempts, 5);
  assert.equal((await save({ apiKey: 'test-key-two' })).status, 200);
  assert.equal(row('2026-11-22').attempts, 0);
  waiting.run(user, '2026-11-22');
  assert.equal((await save({ model: '模型乙' })).status, 200);
  assert.equal(row('2026-11-22').attempts, 0);
  assert.deepEqual(row('2026-11-19'), active);
  assert.deepEqual(row('2026-11-23'), ready);
});

test('backupOverdue：没有、超过两天标红，两天以内不标', () => {
  const now = new Date('2026-11-24T12:00:00Z');
  assert.equal(backupOverdue(null, now), true);
  assert.equal(backupOverdue(new Date(now.getTime() - BACKUP_OVERDUE_MS - 1000), now), true);
  assert.equal(backupOverdue(new Date(now.getTime() - BACKUP_OVERDUE_MS + 1000), now), false);
});

test('备份目录不可读时后台仍能看，清单明确提示，恢复后能再读', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    await s.call('/api/admin/setup', { password: PW });
    const dir = join(root, 'backups');
    writeFileSync(dir, '模拟目录不可用');
    const bg = await s.call('/api/admin/background');
    assert.equal(bg.status, 200);
    assert.ok(bg.data.review.users.length);
    assert.match(bg.data.backup.readError, /备份目录/);
    assert.equal(bg.data.backup.overdue, null);
    const list = await s.call('/api/admin/backups');
    assert.equal(list.status, 503);
    assert.equal(list.data.error, bg.data.backup.readError);
    await rm(dir);
    const ok = await s.call('/api/admin/background');
    assert.equal(ok.data.backup.readError, undefined);
    assert.equal(ok.data.backup.overdue, true);
    assert.equal((await s.call('/api/admin/backups')).status, 200);
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin 备份：列出四种，「现在备一份」真的多出一份手动，有时间和大小', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    await s.call('/api/admin/setup', { password: PW });
    let r = await s.call('/api/admin/backups');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.kinds.map((k: any) => [k.label, k.keep, k.items.length]), [['每日', 14, 0], ['每月', 12, 0], ['发布前', 10, 0], ['手动', 10, 0]]);

    r = await s.call('/api/admin/backups/run', {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.result.name, /^\d{4}-\d{2}-\d{2}_\d{6}_手动$/);
    assert.equal(r.data.result.users, 1);
    const manual = r.data.kinds.find((k: any) => k.kind === 'manual');
    assert.equal(manual.items.length, 1);

    r = await s.call('/api/admin/backups');
    const item = r.data.kinds.find((k: any) => k.kind === 'manual').items[0];
    assert.equal(item.name, manual.items[0].name);
    assert.ok(item.at && Math.abs(Date.parse(item.at) - Date.now()) < 120_000);
    assert.ok(item.files > 0 && item.bytes > 0);
    assert.equal(r.data.kinds.find((k: any) => k.kind === 'daily').items.length, 0);
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin 错误记录：模型失败和主机报错合在一起，新的在前，各有来源；记错不带请求体和密钥', async () => {
  const { root, store, admin } = await setup();
  const s = await adminServer(admin);
  try {
    const key = `sk-${randomBytes(8).toString('hex')}`;
    await saveGateway(root, { provider: 'compatible', baseUrl: 'http://x', apiKey: key });
    await appendModelCall(root, {
      ts: '2026-11-20T01:00:00.000Z', business: 'daily-summary', model: 'chat-1',
      durationMs: 1, promptTokens: 0, completionTokens: 0, ok: false, reason: '接口返回 HTTP 500', draftKept: true,
    });
    const log = new EventLog(root);
    await log.append('note.save', { user: 'u', noteId: 'n', rev: 2 });
    // JSON 解析错的原话带着请求体：换成一句话。
    await log.append('error', hostErrorPayload(root, 'http', new SyntaxError(`Unexpected token, "${SECRET}" is not valid JSON`), { path: '/api/notes/save' }));
    await log.append('error', hostErrorPayload(root, 'kb', new Error(`连不上 Bearer ${key}`)));
    await log.append('error', { what: 'backup', message: '磁盘满了' });

    await s.call('/api/admin/setup', { password: PW });
    const r = await s.call('/api/admin/errors');
    assert.equal(r.status, 200);
    const items = r.data.items;
    assert.equal(items.length, 4);
    assert.deepEqual(items.map((it: any) => it.source), ['backup', 'host', 'host', 'model']);
    for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].ts >= items[i].ts);
    const http = items.find((it: any) => it.what === 'http');
    assert.equal(http.path, '/api/notes/save');
    assert.equal(http.reason, '请求体不是合法的 JSON');
    assert.match(items.find((it: any) => it.what === 'kb').reason, /••••/);
    assert.equal(items[3].business, 'daily-summary');
    assert.equal(items[3].draftKept, true);
    const all = JSON.stringify(r.data);
    assert.ok(!all.includes(SECRET) && !all.includes(key));
  } finally {
    await s.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('检核按钮受 5 次上限；后台能看到次数、下次时间和已停；保存网关或模型后清零；正式主机没有这个接口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-admin-sim-'));
  const store = new DouBearStore(root);
  const user = store.createUser('小豆', 'salt', HASH);
  const notes = new NoteStore(store.db);
  const body = JSON.stringify({ version: 2, text: '今天要记住', marks: { v: 1, hl: {}, star: { 0: 'star01' } }, images: [] });
  notes.create(user.id, { opId: 'op-sim', noteId: 'n-sim', workDate: TODAY, formatVersion: 2, body, placement: {} });
  let reviewCalls = 0;
  let kbCalls = 0;
  const review = new NoteReview(store.db, notes, async () => { reviewCalls++; return null; }, () => true);
  const kb = new KnowledgeBase(store.db, notes, (async () => { kbCalls++; return null; }) as never, () => true);
  const shared = {
    root, db: store.db, kb: () => kb, noteReview: () => review, today: () => TODAY,
    version: '9.9.9', startedAt: Date.now(), timezone: 'Asia/Singapore', access: 'local' as const,
  };
  const off = await adminServer(createAdmin({ ...shared, checkTools: false }));
  const on = await adminServer(createAdmin({ ...shared, checkTools: true }));
  try {
    await off.call('/api/admin/setup', { password: PW });
    await on.call('/api/admin/login', { password: PW });
    assert.equal((await off.call('/api/admin/background')).data.checkTools, false);
    assert.equal((await on.call('/api/admin/background')).data.checkTools, true);
    assert.equal((await off.call('/api/admin/background/simulate', {})).status, 404);
    assert.equal((await off.call('/api/admin/kb/simulate', {})).status, 404);

    for (let i = 1; i <= 5; i++) {
      const r = await on.call('/api/admin/background/simulate', {});
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.as, '2026-11-25');
      assert.equal(reviewCalls, i);
      assert.equal(kbCalls, i);
      if (i === 1) {
        const bg = await on.call('/api/admin/background');
        const day = bg.data.review.users[0].days.find((d: { date: string }) => d.date === TODAY);
        assert.equal(day.status, 'failed');
        assert.equal(day.attempts, 1);
        assert.ok(Date.parse(day.retryAt) > Date.now());
        assert.equal(bg.data.kb.users[0].attempts, 1);
        assert.equal(bg.data.kb.users[0].stopped, false);
        assert.ok(Date.parse(bg.data.kb.users[0].nextAt) > Date.now());
      }
    }
    const stopped = await on.call('/api/admin/background');
    const day = stopped.data.review.users[0].days.find((d: { date: string }) => d.date === TODAY);
    assert.equal(day.status, 'stopped');
    assert.equal(day.attempts, 5);
    assert.equal(stopped.data.kb.users[0].stopped, true);
    assert.equal(stopped.data.kb.users[0].attempts, 5);
    assert.equal(stopped.data.kb.users[0].nextAt, null);

    const sketch = await on.call('/api/admin/model', { call: 'sketch-assist', prompt: '分两步' });
    assert.equal(sketch.status, 200);
    await on.call('/api/admin/background/simulate', {});
    assert.equal(reviewCalls, 5, '调整接笔提示词不重启每日整理');
    assert.equal(kbCalls, 5, '调整接笔提示词不重启知识库');

    const saved = await on.call('/api/admin/model', { call: 'daily-summary', model: '没有这个模型' });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const cleared = store.db.prepare('SELECT attempts, retry_at FROM note_daily_reviews WHERE work_date = ?').get(TODAY) as { attempts: number; retry_at: number };
    assert.equal(cleared.attempts, 0);
    assert.equal(cleared.retry_at, 0);
    assert.deepEqual(kb.autoRetry(user.id), { attempts: 0, nextAt: null, stopped: false });
    await on.call('/api/admin/background/simulate', {});
    assert.equal(reviewCalls, 6, '保存模型后马上能再试');
    assert.equal(kbCalls, 6);

    const gateway = await on.call('/api/admin/gateway', { provider: 'mock', baseUrl: '', apiKey: '' });
    assert.equal(gateway.status, 200, JSON.stringify(gateway.data));
    const again = store.db.prepare('SELECT attempts, retry_at FROM note_daily_reviews WHERE work_date = ?').get(TODAY) as { attempts: number; retry_at: number };
    assert.equal(again.attempts, 0);
    assert.equal(again.retry_at, 0);
    assert.equal(kb.autoRetry(user.id).attempts, 0);
  } finally {
    await off.close();
    await on.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
