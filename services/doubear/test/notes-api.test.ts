import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readModelCalls } from '../src/ledger.ts';

const SERVICE = resolve(import.meta.dirname, '..');

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function waitReady(base: string, timeout = 20000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const res = await fetch(`${base}/api/auth/status`);
      if (res.ok) return;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('测试服务没有按时启动');
}

async function register(base: string, name: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password: 'test-1234' }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie') ?? '';
  const token = cookie.match(/doubear_user=[^;]+/)?.[0];
  assert.ok(token, '注册后应有会话 cookie');
  return token;
}

async function call(base: string, cookie: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

const noteId = (suffix: string) => `note-test-${suffix}`;
const opId = (suffix: string) => `op-test-${suffix}`;

test('草图预览只认当前账号。隔离主机使用模拟档，不修改原图、不新建手账', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-sketch-http-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE, stdio: 'ignore', windowsHide: true,
    env: {
      ...process.env, DOUBEAR_ROOT: root, DOUBEAR_MODEL_SETTINGS_ROOT: root, DOUBEAR_WEB_PORT: String(port),
      DOUBEAR_HOST: '127.0.0.1', DOUBEAR_AUTO_BACKUP: '0', DOUBEAR_TICK_MS: '600000',
    },
  });
  try {
    await waitReady(base);
    const alice = await register(base, 'alice');
    const bob = await register(base, 'bob');
    const { today, user } = (await call(base, alice, 'GET', '/api/notes/status')).data;
    const sketch = {
      title: '赏花', shapes: [{ id: 'a', text: '河边' }, { id: 'b', text: '公园' }],
      edges: [{ fromId: 'a', toId: 'b', label: '走路' }],
    };
    const body = JSON.stringify({ kind: 'sketch', v: 1, ...sketch, strokes: [{ points: [[5, 6], [7, 8]] }] });
    const created = await call(base, alice, 'POST', '/api/notes/create', {
      opId: opId('make-sketch'), noteId: noteId('paper'), workDate: today, formatVersion: 1,
      body, placement: { color: '#ffffff', width: 640, height: 420 },
    });
    assert.equal(created.data.note.body, body);
    const day = () => call(base, alice, 'GET', '/api/notes/day?date=' + today);
    const before = await day();
    const path = '/api/notes/sketch-assist';
    const input = { expectedOwnerId: user.id, mode: 'frame', prompt: '', sketch };
    const preview = (cookie: string | null, patch: object = {}) => call(base, cookie, 'POST', path, { ...input, ...patch });
    assert.equal((await preview(null)).status, 401);
    assert.equal((await preview(bob)).status, 401);
    assert.equal((await preview(alice, { expectedOwnerId: undefined })).status, 401);
    assert.equal((await preview(alice)).status, 503);
    assert.equal((await call(base, alice, 'GET', path)).status, 404);
    const invalid = await fetch(base + path, { method: 'POST', headers: { Cookie: alice }, body: '{"secret":' });
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(await invalid.text(), /secret/);
    assert.equal((await preview(alice, { prompt: 'a'.repeat(1_000_000) })).status, 413);
    assert.deepEqual(await readModelCalls(root), []);
    const model = { call: 'sketch-assist', model: 'mock', prompt: '仅管理页可见的接笔提示词' };
    assert.equal((await call(base, alice, 'POST', '/api/admin/model', model)).status, 401);
    const setup = await fetch(base + '/api/admin/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: randomBytes(12).toString('hex') }),
    });
    assert.equal(setup.status, 200);
    const admin = setup.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call(base, admin, 'POST', '/api/admin/gateway', { provider: 'mock' })).status, 200);
    assert.equal((await call(base, admin, 'POST', '/api/admin/model', model)).status, 200);
    assert.equal((await preview(alice, { mode: 'journal' })).status, 400);
    assert.equal((await preview(alice, { image: 'data:image/png;base64,AAAA' })).status, 400);
    assert.deepEqual(await readModelCalls(root), []);
    assert.deepEqual(await preview(alice), {
      status: 200, data: { ok: true, frame: { title: '赏花', nodes: ['河边', '公园'], edges: [{ from: 0, to: 1, label: '走路' }] } },
    });
    assert.deepEqual(await day(), before);
    assert.deepEqual((await readModelCalls(root)).map(c => [c.business, c.model, c.ok]), [
      ['sketch-assist', 'mock', true],
    ]);
    const stats = await call(base, admin, 'GET', '/api/admin/stats');
    assert.deepEqual(stats.data.items.map((s: any) => [s.business, s.count, s.ok]), [['sketch-assist', 1, 1]]);
    assert.doesNotMatch(JSON.stringify(stats.data), /仅管理页可见|赏花/);
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴接口：幂等创建/保存、版本冲突、删除不复活、用户隔离', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-notes-http-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE,
    env: {
      ...process.env,
      DOUBEAR_ROOT: root,
      DOUBEAR_WEB_PORT: String(port),
      DOUBEAR_HOST: '127.0.0.1',
      DOUBEAR_TICK_MS: '600000',
      DOUBEAR_TIMEZONE: 'Asia/Singapore',
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    await waitReady(base);
    const alice = await register(base, 'alice');
    const bob = await register(base, 'bob');

    const loginPage = await fetch(base);
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /id="authForm"/);
    assert.equal((await call(base, alice, 'GET', '/api/day')).status, 404);

    // ---- 未登录 ----
    assert.equal((await call(base, null, 'GET', '/api/notes/status')).status, 401);
    assert.equal((await call(base, null, 'GET', '/api/notes/day')).status, 401);
    assert.equal((await call(base, null, 'POST', '/api/notes/create', {})).status, 401);

    // ---- 状态：只认会话身份 ----
    const st = await call(base, alice, 'GET', '/api/notes/status');
    assert.equal(st.status, 200);
    assert.equal(st.data.user.name, 'alice');
    assert.equal(st.data.timezone, 'Asia/Singapore');
    assert.match(st.data.today, /^\d{4}-\d{2}-\d{2}$/);
    const today = st.data.today;

    // 老桌面仍可写图章；新桌面的账号校验值只用于拒绝已换号的补传。
    const stamp = { date: today, weather: 'sun', mood: 'good' };
    assert.deepEqual((await call(base, alice, 'POST', '/api/notes/day-meta', stamp)).data, stamp);
    const upload = { ...stamp, expectedOwnerId: st.data.user.id, opId: opId('stamp') };
    assert.equal((await call(base, bob, 'POST', '/api/notes/day-meta', upload)).status, 401);
    assert.equal((await call(base, bob, 'GET', `/api/notes/day-meta?date=${today}&expectedOwnerId=${st.data.user.id}`)).status, 401);
    assert.equal((await call(base, bob, 'GET', `/api/notes/day-meta?date=${today}`)).data.weather, '');
    assert.equal((await call(base, alice, 'POST', '/api/notes/day-meta', upload)).status, 200);
    const later = { ...stamp, weather: 'rain' };
    await call(base, alice, 'POST', '/api/notes/day-meta', later);
    assert.deepEqual((await call(base, alice, 'POST', '/api/notes/day-meta', upload)).data, stamp);
    assert.deepEqual((await call(base, alice, 'GET', `/api/notes/day-meta?date=${today}`)).data, later);

    // ---- 创建：幂等重放只建一张 ----
    const createBody = {
      opId: opId('create-a1'),
      noteId: noteId('a1'),
      workDate: today,
      body: 'A 第一版',
      formatVersion: 1,
      placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 },
    };
    const c1 = await call(base, alice, 'POST', '/api/notes/create', createBody);
    assert.equal(c1.status, 200);
    assert.equal(c1.data.created, true);
    assert.equal(c1.data.note.contentRev, 1);
    // 回执丢失后的重试：同 opId、同正文，仍是同一张。
    const c2 = await call(base, alice, 'POST', '/api/notes/create', createBody);
    assert.equal(c2.status, 200);
    assert.equal(c2.data.created, true);
    assert.equal(c2.data.note.noteId, noteId('a1'));
    const dayAfterCreate = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(dayAfterCreate.data.notes.length, 1);

    // 不同 opId 但同 noteId：不建第二张，不覆盖正文。
    const c3 = await call(base, alice, 'POST', '/api/notes/create', { ...createBody, opId: opId('create-a1-retry'), body: '不该覆盖' });
    assert.equal(c3.status, 200);
    assert.equal(c3.data.note.body, 'A 第一版');

    // ---- 保存：同一正文重复提交不制造修订 ----
    const save1 = await call(base, alice, 'POST', '/api/notes/save', {
      opId: opId('save-a1'),
      noteId: noteId('a1'),
      baseRev: 1,
      body: 'A 第二版\n\n空行保留',
      formatVersion: 1,
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.data.note.contentRev, 2);
    const saveDup = await call(base, alice, 'POST', '/api/notes/save', {
      opId: opId('save-a1-dup'),
      noteId: noteId('a1'),
      baseRev: 2,
      body: 'A 第二版\n\n空行保留',
      formatVersion: 1,
    });
    assert.equal(saveDup.status, 200);
    assert.equal(saveDup.data.changed, false);
    assert.equal(saveDup.data.note.contentRev, 2);
    // 回执丢失后的重试：同 opId 直接回放，不重复加修订。
    const replay = await call(base, alice, 'POST', '/api/notes/save', {
      opId: opId('save-a1'),
      noteId: noteId('a1'),
      baseRev: 1,
      body: 'A 第二版\n\n空行保留',
      formatVersion: 1,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.note.contentRev, 2);

    // ---- 冲突：过期基准被拒，本机稿还在 ----
    const stale = await call(base, alice, 'POST', '/api/notes/save', {
      opId: opId('save-a1-stale'),
      noteId: noteId('a1'),
      baseRev: 1,
      body: '过期覆盖',
      formatVersion: 1,
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'conflict');
    assert.equal(stale.data.latest.contentRev, 2);
    assert.ok(Array.isArray(stale.data.revisions) && stale.data.revisions.length >= 2);
    const stillTwo = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(stillTwo.data.notes[0].body, 'A 第二版\n\n空行保留');

    // ---- 修订原文可取回 ----
    const rev1 = await call(base, alice, 'GET', `/api/notes/revision?noteId=${noteId('a1')}&rev=1`);
    assert.equal(rev1.status, 200);
    assert.equal(rev1.data.body, 'A 第一版');

    // ---- 摆放：只加行版本，不加内容修订 ----
    const place = await call(base, alice, 'POST', '/api/notes/placement', {
      opId: opId('place-a1'),
      noteId: noteId('a1'),
      baseRow: 2,
      placement: { x: 210, y: 220, width: 400, height: 320, color: '#dcecf4', z: 7 },
    });
    assert.equal(place.status, 200);
    assert.equal(place.data.note.contentRev, 2);
    assert.equal(place.data.note.rowVersion, 3);
    assert.equal(place.data.note.placement.color, '#dcecf4');

    // ---- 删除：迟到旧写不能复活 ----
    const del = await call(base, alice, 'POST', '/api/notes/delete', { opId: opId('del-a1'), noteId: noteId('a1') });
    assert.equal(del.status, 200);
    assert.equal(del.data.note.deleted, true);
    const assetId = 'asset-test-deletions';
    const createdAsset = await call(base, alice, 'POST', '/api/notes/asset/create', {
      assetId, opId: opId('picture'), name: 'test.gif', mime: 'image/gif', workDate: today,
      data: Buffer.from('GIF89a-test').toString('base64'),
    });
    assert.equal(createdAsset.status, 200);
    const hidden = await call(base, alice, 'POST', '/api/notes/asset/delete', { assetId, opId: opId('hide-picture') });
    assert.equal(hidden.status, 200);
    const afterDelete = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(afterDelete.data.notes.length, 0);
    assert.equal(afterDelete.data.ownerId, st.data.user.id);
    assert.deepEqual(afterDelete.data.deletions, {
      notes: [{ noteId: noteId('a1'), rowVersion: del.data.note.rowVersion }],
      assets: [{ assetId, rowVersion: hidden.data.asset.rowVersion }],
    });
    const none = { notes: [], assets: [] };
    assert.deepEqual((await call(base, alice, 'GET', '/api/notes/day?date=2000-01-01')).data.deletions, none);
    assert.deepEqual((await call(base, bob, 'GET', '/api/notes/day')).data.deletions, none);
    const late = await call(base, alice, 'POST', '/api/notes/save', {
      opId: opId('save-a1-late'),
      noteId: noteId('a1'),
      baseRev: 2,
      body: '删除后迟到的写',
      formatVersion: 1,
    });
    assert.equal(late.status, 409);
    assert.equal(late.data.code, 'deleted');
    const checkBack = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(checkBack.data.notes.length, 0);

    // ---- 恢复：同一贴同一正文回来 ----
    const restore = await call(base, alice, 'POST', '/api/notes/restore', { opId: opId('restore-a1'), noteId: noteId('a1') });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.note.deleted, false);
    assert.equal(restore.data.note.body, 'A 第二版\n\n空行保留');
    assert.equal(restore.data.note.placement.x, 210);
    const returned = await call(base, alice, 'POST', '/api/notes/asset/restore', { assetId, opId: opId('restore-picture') });
    assert.equal(returned.status, 200);
    assert.ok(returned.data.asset.rowVersion > hidden.data.asset.rowVersion);
    assert.deepEqual((await call(base, alice, 'GET', '/api/notes/day')).data.deletions, none);

    // ---- 用户隔离 ----
    const bobDay = await call(base, bob, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(bobDay.data.notes.length, 0);
    const bobRead = await call(base, bob, 'POST', '/api/notes/save', {
      opId: opId('save-bob'),
      noteId: noteId('a1'),
      baseRev: 2,
      body: 'bob 想改 alice 的贴',
      formatVersion: 1,
    });
    assert.equal(bobRead.status, 404);
    const bobDel = await call(base, bob, 'POST', '/api/notes/delete', { opId: opId('del-bob'), noteId: noteId('a1') });
    assert.equal(bobDel.status, 404);
    // alice 的贴仍完好。
    const aliceAgain = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(aliceAgain.data.notes.length, 1);
    assert.equal(aliceAgain.data.notes[0].body, 'A 第二版\n\n空行保留');

    // ---- 历史只列有内容的日子 ----
    const emptyDay = await call(base, alice, 'POST', '/api/notes/create', {
      opId: opId('create-empty'),
      noteId: noteId('empty'),
      workDate: today,
      body: '   ',
      formatVersion: 1,
    });
    assert.equal(emptyDay.status, 200);
    const hist = await call(base, alice, 'GET', '/api/notes/history');
    assert.equal(hist.status, 200);
    assert.deepEqual(
      hist.data.dates.map((r: any) => r.date),
      [today],
    );

    // ---- 非法输入明确拒绝，不悄悄解释成今天 ----
    assert.equal((await call(base, alice, 'GET', '/api/notes/day?date=2026-02-30')).status, 400);
    assert.equal((await call(base, alice, 'GET', `/api/notes/day?date=2999-01-01`)).status, 400);
    assert.equal(
      (
        await call(base, alice, 'POST', '/api/notes/create', {
          opId: opId('bad-date'),
          noteId: noteId('bad'),
          workDate: '2026-13-01',
          body: 'x',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call(base, alice, 'POST', '/api/notes/create', {
          opId: 'short',
          noteId: noteId('bad2'),
          workDate: today,
          body: 'x',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call(base, alice, 'POST', '/api/notes/create', {
          opId: opId('bad-format'),
          noteId: noteId('bad3'),
          workDate: today,
          body: '<b>x</b>',
          formatVersion: 2,
        })
      ).status,
      400,
    );
    assert.equal((await call(base, alice, 'GET', '/api/notes/revision?noteId=../evil&rev=1')).status, 400);

  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
    await rm(root, { recursive: true, force: true });
  }
});

test('照片墙 HTTP：历史、标签筛选、权限、永久删除及旧客户端重放', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-photo-http-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_MODEL_SETTINGS_ROOT: root, DOUBEAR_WEB_PORT: String(port),
      DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: '600000', DOUBEAR_AUTO_BACKUP: '0' },
  });
  try {
    await waitReady(base);
    const alice = await register(base, 'wall-alice');
    const bob = await register(base, 'wall-bob');
    const get = (path: string) => call(base, alice, 'GET', '/api/notes/' + path);
    const post = (path: string, input: unknown) => call(base, alice, 'POST', '/api/notes/' + path, input);
    const { today, user: { id: ownerId } } = (await get('status')).data;
    const assetId = 'photo-wall-history';
    const workDate = '2006-05-04';
    const bytes = Buffer.from('GIF89a-test');
    const original = {
      assetId, workDate, opId: opId('history'), data: bytes.toString('base64'), name: '参考.gif', mime: 'image/gif',
      labelText: '色彩参考\n这里要保留换行', labelDate: '5.4', width: 160, height: 405, frame: 'sage-tape',
      tapeCount: 2, tapeLayout: 'sides', rot: 2, size: 98,
    };
    const current = { ...original, assetId: 'photo-wall-today', workDate: today, opId: opId('today') };
    assert.equal((await post('asset/create', original)).status, 200);
    assert.equal((await post('asset/create', current)).status, 200);
    const path = join(root, 'data', 'note-assets', ownerId, assetId + '.gif');
    const first = (await get('photos?limit=1')).data;
    assert.equal(first.ownerId, ownerId);
    assert.equal(first.count, 2);
    assert.equal(first.bytes, 2 * bytes.length);
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].assetId, current.assetId);
    assert.ok(first.nextCursor);
    const last = (await get('photos?cursor=' + first.nextCursor)).data;
    assert.equal(last.nextCursor, null);
    assert.equal(last.items.length, 1);
    assert.deepEqual(last.items[0], {
      assetId, workDate, createdAt: last.items[0].createdAt, labelText: original.labelText, labelDate: '5.4',
      frame: 'sage-tape', tapeCount: 2, tapeLayout: 'sides', width: 160, height: 405, size: 98, rot: 2,
      name: original.name, mime: original.mime, bytes: bytes.length, rowVersion: 1, tags: [],
    });
    const tag = { assetId, tag: ' 构图 ', action: 'add' };
    const purge = { assetId, baseRow: 1, expectedOwnerId: ownerId };
    assert.equal((await call(base, null, 'GET', '/api/notes/photos')).status, 401);
    assert.equal((await call(base, bob, 'GET', '/api/notes/photos')).data.count, 0);
    assert.equal((await call(base, bob, 'POST', '/api/notes/photos/tag', tag)).status, 404);
    assert.equal((await call(base, bob, 'POST', '/api/notes/photos/purge', { assetId, baseRow: 1 })).status, 404);
    assert.equal((await get('photos?expectedOwnerId=someone-else')).status, 401);
    assert.equal((await get('asset?id=' + assetId + '&expectedOwnerId=someone-else')).status, 401);
    assert.equal((await post('photos/tag', { ...tag, expectedOwnerId: 'someone-else' })).status, 401);
    assert.equal((await post('photos/purge', { ...purge, expectedOwnerId: 'someone-else' })).status, 401);
    assert.equal((await post('photos/purge', { ...purge, assetId: '../other' })).status, 400);
    assert.equal((await post('photos/purge', { assetId })).status, 400);
    assert.equal((await post('photos/purge', { ...purge, baseRow: 2 })).status, 409);
    assert.deepEqual(await readFile(path), bytes);

    for (const bad of ['', '　', '多'.repeat(25), 'a\nb', 42]) {
      assert.equal((await post('photos/tag', { ...tag, tag: bad })).status, 400);
    }
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await post('photos/tag', tag)).data, { ok: true, assetId, tags: ['构图'] });
    }
    assert.deepEqual((await post('photos/tag', { ...tag, tag: '配色' })).data.tags, ['构图', '配色']);
    assert.equal((await post('photos/tag', { ...tag, assetId: current.assetId })).status, 200);
    const filtered = (await get('photos?tag=配色')).data;
    assert.equal(filtered.total, 1);
    assert.equal(filtered.count, 2);
    assert.equal(filtered.bytes, 2 * bytes.length);
    assert.deepEqual(filtered.tags, [{ name: '构图', count: 2 }, { name: '配色', count: 1 }]);
    assert.deepEqual(filtered.items[0].tags, ['构图', '配色']);
    assert.equal(filtered.items[0].rowVersion, 1);
    assert.equal((await get('photos?tag=未知')).data.total, 0);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await post('photos/tag', { ...tag, action: 'remove' })).data.tags, ['配色']);
    }

    const hide = { assetId, opId: opId('hide') };
    const restore = { assetId, opId: opId('restore') };
    assert.equal((await post('asset/delete', hide)).status, 200);
    assert.equal((await get('photos')).data.count, 1);
    assert.equal((await post('photos/purge', { ...purge, baseRow: 2 })).status, 404);
    assert.equal((await post('asset/restore', restore)).status, 200);
    assert.equal((await get('photos?tag=配色')).data.total, 1);
    assert.equal((await post('photos/purge', purge)).status, 409);
    const marker = { assetId, workDate, rowVersion: 4, purged: true };
    assert.deepEqual((await post('photos/purge', { ...purge, baseRow: 3 })).data, { ok: true, ...marker });
    await assert.rejects(readFile(path), { code: 'ENOENT' });
    assert.equal((await get('asset?id=' + assetId)).status, 404);
    const history = (await get('day?date=' + workDate)).data;
    assert.deepEqual(history.assets, []);
    assert.deepEqual(history.deletions.assets, [{ assetId, rowVersion: 4, purged: true }]);
    assert.deepEqual((await get('photos')).data.tags, [{ name: '构图', count: 1 }]);
    assert.equal((await get('photos')).data.bytes, bytes.length);
    for (const [route, payload] of [
      ['asset/create', original], ['asset/create', { ...original, opId: opId('recreate') }],
      ['asset/restore', restore], ['asset/restore', { ...restore, opId: opId('again') }],
      ['asset/place', { ...original, opId: opId('place'), baseRow: 4 }],
      ['asset/delete', hide], ['photos/tag', tag],
      ['asset/create', { ...current, opId: original.opId }],
    ] as const) {
      const retry = await post(route, payload);
      assert.equal(retry.status, 410);
      assert.equal(retry.data.assetId, assetId);
      assert.equal(retry.data.purged, true);
      assert.equal(retry.data.rowVersion, 4);
    }
    await assert.rejects(readFile(path), { code: 'ENOENT' });
    assert.equal((await get('asset?id=' + current.assetId)).status, 200);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    }
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴接口：会话被替换后旧 cookie 401，重启后数据仍在', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-notes-restart-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    DOUBEAR_ROOT: root,
    DOUBEAR_WEB_PORT: String(port),
    DOUBEAR_HOST: '127.0.0.1',
    DOUBEAR_TICK_MS: '600000',
    DOUBEAR_TIMEZONE: 'Asia/Singapore',
  };
  const start = () =>
    spawn(process.execPath, ['src/server.ts'], { cwd: SERVICE, env, stdio: 'ignore', windowsHide: true });

  let child = start();
  let oldCookie = '';
  let today = '';
  try {
    await waitReady(base);
    oldCookie = await register(base, 'carol');
    const st = await call(base, oldCookie, 'GET', '/api/notes/status');
    today = st.data.today;
    await call(base, oldCookie, 'POST', '/api/notes/create', {
      opId: opId('restart-create'),
      noteId: noteId('restart'),
      workDate: today,
      body: '重启后应该在',
      formatVersion: 1,
    });

    // 同账号再次登录：旧会话被替换。
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'carol', password: 'test-1234' }),
    });
    assert.equal(login.status, 200);
    const freshCookie = (login.headers.get('set-cookie') ?? '').match(/doubear_user=[^;]+/)?.[0];
    assert.ok(freshCookie);
    assert.equal((await call(base, oldCookie, 'GET', '/api/notes/status')).status, 401);
    assert.equal((await call(base, freshCookie, 'GET', '/api/notes/status')).status, 200);

    // 重启服务：正文与修订都在。
    child.kill();
    await new Promise((r) => child.once('exit', r));
    child = start();
    await waitReady(base);
    const relogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'carol', password: 'test-1234' }),
    });
    const cookie2 = (relogin.headers.get('set-cookie') ?? '').match(/doubear_user=[^;]+/)?.[0];
    assert.ok(cookie2);
    const day = await call(base, cookie2, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(day.data.notes.length, 1);
    assert.equal(day.data.notes[0].body, '重启后应该在');
    assert.equal(day.data.notes[0].contentRev, 1);
    const rev = await call(base, cookie2, 'GET', `/api/notes/revision?noteId=${noteId('restart')}&rev=1`);
    assert.equal(rev.data.body, '重启后应该在');
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
    await rm(root, { recursive: true, force: true });
  }
});
