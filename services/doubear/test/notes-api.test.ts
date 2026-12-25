import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readModelCalls } from '../src/ledger.ts';
import { savePersonalModel } from '../src/settings.ts';
import { validSticker } from '../src/stickers.ts';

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
    const pref = '/api/notes/interface-language';
    const setLanguage = (cookie: string, language: string) => call(base, cookie, 'POST', pref, { expectedOwnerId: user.id, language });
    assert.equal((await call(base, null, 'GET', pref)).status, 401);
    assert.equal((await setLanguage(bob, 'en')).status, 401);
    assert.equal((await setLanguage(alice, 'fr')).status, 400);
    assert.deepEqual((await setLanguage(alice, 'en')).data, { ownerId: user.id, language: 'en' });
    assert.equal((await call(base, alice, 'GET', pref)).data.language, 'en');
    assert.equal((await call(base, bob, 'GET', pref)).data.language, 'zh-CN');
    assert.equal((await setLanguage(alice, 'auto')).status, 400);
    const requestReview = (cookie: string, interfaceLanguage: string) => call(base, cookie, 'POST', '/api/notes/review',
      { expectedOwnerId: user.id, date: today, interfaceLanguage });
    assert.equal((await requestReview(bob, 'zh-CN')).status, 401);
    assert.equal((await requestReview(alice, 'system')).status, 400);
    assert.equal((await call(base, alice, 'GET', pref)).data.language, 'en');
    assert.equal((await requestReview(alice, 'zh-CN')).status, 200);
    assert.equal((await call(base, alice, 'GET', pref)).data.language, 'zh-CN');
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

async function sketchApi(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-sketch-images-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_MODEL_SETTINGS_ROOT: root, DOUBEAR_WEB_PORT: String(port),
      DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: '600000', DOUBEAR_AUTO_BACKUP: '0' },
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    }
    await rm(root, { recursive: true, force: true });
  });
  await waitReady(base);
  const alice = await register(base, 'sketch-alice');
  const bob = await register(base, 'sketch-bob');
  const get = (path: string) => call(base, alice, 'GET', '/api/notes/' + path);
  const post = (path: string, input: unknown, cookie = alice) => call(base, cookie, 'POST', '/api/notes/' + path, input);
  const { today, user: { id: expectedOwnerId }, sketchImages } = (await get('status')).data;
  assert.equal(sketchImages, true);
  return { base, root, alice, bob, get, post, today, expectedOwnerId };
}

const sticker = { kind: 'sticker', id: 'b', art: 'bear-pencil', x: 17.5, y: 8, w: 53, h: 41, weight: 3, rim: '#feaC39', seed: 0 };
const stickerGif = { name: '小熊.gif', mime: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' };

test('回形针：隔离主机按能力返回，限制标题、纸色和附件，支持编辑、移动、撕掉恢复和跨日', async t => {
  const { get, post, today, expectedOwnerId, base, bob } = await sketchApi(t);
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const clip = { v: 1, kind: 'clip', title: '', color: 7, autoCarry: true };
  const placement = { x: 200, y: 670, width: 600, height: 700, color: '#fff4ca', z: 1 };
  const create = { opId: opId('pin'), noteId: noteId('pin'), workDate: yesterday, expectedOwnerId,
    placement, formatVersion: 1, body: JSON.stringify(clip) };
  assert.equal((await get('status')).data.paperClips, true);
  for (const invalid of [{ v: 2 }, { kind: 'sketch' }, { color: -1 }, { color: 8 }, { color: 1.2 },
    { title: '😀'.repeat(25) }, { title: '两\n行' }, { title: '\u2028' }, { title: null },
    { memo: '多余的备注' }, { autoCarry: 1 }, { starNote: 'star1' }, { images: [] }]) {
    const result = await post('create', { ...create, body: JSON.stringify({ ...clip, ...invalid }) });
    assert.equal(result.data.code, 'invalid_clip');
  }
  assert.equal((await post('create', { ...create, noteId: 'daily-plan-' + yesterday })).status, 400);
  assert.equal((await post('create', create, bob)).status, 401);
  const created = await post('create', create);
  assert.equal(created.status, 200);
  assert.deepEqual(created.data.note.placement, { ...placement, x: 0, width: 220, height: 180 });
  assert.equal(created.data.note.plainText, '');
  const day = 'day?date=' + yesterday;
  assert.deepEqual((await get(day)).data.notes, []);
  const enabled = day + '&paperClips=1';
  assert.deepEqual((await call(base, bob, 'GET', '/api/notes/' + enabled)).data.notes, []);
  assert.equal((await get(enabled)).data.paperClips, true);
  assert.deepEqual((await get('history')).data.dates, []);
  assert.deepEqual((await get('month?month=' + yesterday.slice(0, 7))).data.days, []);
  const edit = { opId: opId('update'), noteId: create.noteId, baseRev: 1, formatVersion: 1,
    body: JSON.stringify({ ...clip, title: '😀'.repeat(24), color: 0 }) };
  assert.equal((await post('save', { ...edit, body: '不能改成正文' })).status, 400);
  assert.equal((await post('save', { ...edit, formatVersion: 2,
    body: JSON.stringify({ version: 2, text: '正文', images: [], marks: { v: 1, hl: {} } }) })).status, 400);
  assert.equal((await post('save', edit)).data.note.contentRev, 2);
  const move = { opId: opId('move'), noteId: create.noteId, baseRow: 2, placement: { ...placement, y: 960 } };
  assert.equal((await post('placement', { ...move, placement: { color: '#fff0ad' } })).status, 400);
  assert.equal((await post('placement', move)).data.note.placement.y, 960);
  assert.equal((await post('asset/create', { ...stickerGif, workDate: yesterday, noteId: create.noteId,
    assetId: 'image-on-pin', opId: opId('image') })).status, 400);
  assert.equal((await post('delete', { noteId: create.noteId, opId: opId('tear') })).status, 200);
  assert.deepEqual((await get(enabled)).data.notes, []);
  assert.equal((await post('restore', { noteId: create.noteId, opId: opId('restore') })).status, 200);
  assert.equal((await get(enabled)).data.notes[0].body, edit.body);
  assert.deepEqual((await get('day')).data.notes, []);
  const incoming = (await get('day?paperClips=1')).data.notes;
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].body, edit.body);
  assert.equal(incoming[0].source.noteId, create.noteId);
  assert.equal((await post('create', { ...create, noteId: noteId('plain'), opId: opId('plain'),
    body: '普通纸', placement: { color: '#fff0ad' } })).status, 200);
  assert.equal((await post('placement', { ...move, noteId: noteId('plain'), opId: opId('paint'), baseRow: 1 })).status, 400);
});

test('首次进入只在新账号落一次真实纸张，隔离账号、日期和先于面板的记录', async t => {
  const { base, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  const page = { width: 1072, height: 762, language: 'zh-CN', planeX: 738, workDate: today, expectedOwnerId };
  const before = (await get('day')).data;
  assert.equal(before.firstPagePending, true);
  assert.deepEqual(before.notes, []);
  assert.equal((await post('first-page', page, bob)).status, 401);
  for (const invalid of [{ language: 'xx' }, { width: 0 }, { planeX: -1 }, { workDate: '1999-01-01' }]) {
    assert.equal((await post('first-page', { ...page, ...invalid })).status, 400);
  }
  const both = await Promise.all([post('first-page', page), post('first-page', page)]);
  assert.deepEqual(both.map(x => x.data.created).sort(), [false, true]);
  const day = (await get('day')).data;
  assert.equal(day.firstPagePending, false);
  assert.equal(day.notes.length, 3);
  assert.equal(day.assets.length, 0);
  assert.equal(day.stickerLibrary.length, 0);
  assert.deepEqual(day.stickers.map((s: {art:string}) => s.art).sort(), ['arrow-rise', 'notepair', 'spark']);
  const note = day.notes.find((n: {formatVersion:number}) => n.formatVersion === 2);
  assert.match(note.body, /今天想做的事/);
  assert.equal((await post('delete', { noteId: note.noteId, opId: opId('tear-first'), baseRow: note.rowVersion })).status, 200);
  assert.equal((await post('first-page', page)).data.created, false);
  assert.equal((await get('day')).data.notes.length, 2);
  const owner = (await call(base, bob, 'GET', '/api/notes/status')).data.user.id;
  await post('create', { opId: opId('earlier'), noteId: noteId('earlier'), workDate: today, formatVersion: 1, body: '写过了' }, bob);
  assert.equal((await post('first-page', { ...page, expectedOwnerId: owner }, bob)).data.created, false);
  assert.equal((await call(base, bob, 'GET', '/api/notes/day')).data.notes.length, 1);
});

test('原图上传：新旧格式共用操作编号、归属和原件，拒绝越权及不完整的表单', async t => {
  const { base, alice, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  assert.equal((await get('status')).data.multipartAsset, true);
  const bytes = Buffer.concat([Buffer.from(stickerGif.data, 'base64'), Buffer.from([255, 0, 13, 10])]);
  const meta = { expectedOwnerId, workDate: today, assetId: 'original-gif', opId: opId('binary'),
    name: '花市.gif', mime: stickerGif.mime, placement: { labelText: '小熊\n买花 🌷' } };
  const form = (fields: object = meta, data = bytes, type = meta.mime) => {
    const f = new FormData();
    f.set('meta', JSON.stringify(fields));
    f.set('file', new Blob([data], { type }), 'asset');
    return f;
  };
  const send = (body: FormData | string, cookie = alice, headers = {}) =>
    fetch(base + '/api/notes/asset/create', { method: 'POST', headers: { cookie, ...headers }, body });
  assert.equal((await send(form(), '')).status, 401);
  assert.equal((await send(form(), bob)).status, 401);
  const upload = await send(form());
  assert.equal(upload.status, 200);
  const first = await upload.json();
  assert.equal(first.asset.placement.labelText, meta.placement.labelText);
  const json = { ...meta, data: bytes.toString('base64') };
  assert.deepEqual((await post('asset/create', json)).data, first);
  const download = (cookie: string) => fetch(base + '/api/notes/asset?id=' + meta.assetId, { headers: { cookie } });
  assert.deepEqual(Buffer.from(await (await download(alice)).arrayBuffer()), bytes);
  assert.equal((await download(bob)).status, 404);

  const paper = noteId('multipart');
  assert.equal((await post('create', { noteId: paper, workDate: today, formatVersion: 1, opId: opId('board'),
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '花市', shapes: [], edges: [], strokes: [] }),
    placement: { color: '#ffffff' } })).status, 200);
  const attached = { ...meta, assetId: 'sketch-gif', noteId: paper, opId: opId('attached') };
  assert.equal((await send(form(attached))).status, 200);
  const legacy = { ...meta, assetId: 'legacy-gif', opId: opId('old') };
  const old = await post('asset/create', { ...legacy, data: json.data });
  assert.equal(old.status, 200);
  assert.deepEqual(await (await send(form(legacy))).json(), old.data);

  const invalid = { ...meta, opId: opId('bad'), assetId: 'bad-file' };
  for (const key of ['file', 'meta']) {
    const missing = form(invalid), duplicate = form(invalid);
    missing.delete(key);
    duplicate.append(key, duplicate.get(key)!);
    assert.equal((await send(missing)).status, 400);
    assert.equal((await send(duplicate)).status, 400);
  }
  const extra = form(invalid), broken = form(invalid);
  extra.append('other', 'x');
  broken.set('meta', '{"private":');
  for (const bad of [extra, broken, form({ ...invalid, expectedOwnerId: undefined }), form({ ...invalid, data: json.data }),
    form(invalid, bytes, 'image/png'), form(invalid, Buffer.alloc(0)), form(invalid, Buffer.from('broken'))]) {
    const res = await send(bad);
    assert.equal(res.status, 400);
    assert.doesNotMatch(await res.text(), /private/);
  }
  assert.equal((await send('broken', alice, { 'Content-Type': 'multipart/form-data' })).status, 400);
  assert.equal((await send('{"private":', alice, { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await post('asset/create', { ...invalid, data: bytes.toJSON() })).status, 400);
  assert.equal((await send(form({ ...invalid, name: 'x'.repeat(1_300_000) }))).status, 413);
  const huge = Buffer.alloc(12 * 1024 * 1024 + 1);
  bytes.copy(huge);
  assert.equal((await send(form(invalid, huge))).status, 413);
  assert.equal((await send(form({ ...invalid, name: 'x'.repeat(1_300_000) }, huge))).status, 413);
  const day = (await get('day?date=' + today)).data;
  assert.equal(day.assets.length, 2);
  assert.deepEqual(day.attachedAssets.map((a: any) => a.assetId), [attached.assetId]);
  const edge = { ...invalid, placement: { labelText: '花'.repeat(200_000) } };
  const allowed = await send(form(edge, huge.subarray(0, -1)));
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).asset.bytes, 12 * 1024 * 1024);
});

test('隔离主机把加星涂鸦板寄入知识库，跳过每日整理、过滤素材与样例，条目能定位原日原板', async t => {
  const { root, get, post, today, bob } = await sketchApi(t);
  const requests: string[] = [];
  const model = createHttpServer(async (req, res) => {
    let request = '';
    req.setEncoding('utf8');
    for await (const chunk of req) request += chunk;
    requests.push(request);
    const content = JSON.stringify({ items: [{ key: 'boardabc', parts: [
      { from: 1, to: 1, title: '骑车去公园', text: '从花店骑车到公园', tag: '出游' },
    ] }] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>(r => model.listen(0, '127.0.0.1', r));
  t.after(() => { model.close(); });
  const { port } = model.address() as { port: number };
  await savePersonalModel(root, { provider: 'compatible', model: 'local-test',
    baseUrl: 'http://127.0.0.1:' + port + '/v1', apiKey: 'local-test' });
  const id = noteId('private-kb'), assetId = 'private-photo';
  const blank = { kind: 'sketch', v: 1, title: '出游', skipReview: true, shapes: [], edges: [], strokes: [] };
  assert.equal((await post('create', { noteId: id, workDate: today, formatVersion: 1,
    opId: opId('make-kb'), placement: { color: '#ffffff' }, body: JSON.stringify(blank) })).status, 200);
  assert.equal((await post('asset/create', { ...stickerGif, noteId: id, assetId, workDate: today,
    opId: opId('photo-kb') })).status, 200);
  const body = JSON.stringify({ ...blank, starNote: 'boardabc', shapes: [
    { id: 'private-a', kind: 'rect', text: '花店' }, { id: 'private-b', kind: 'text', text: '公园' },
    { id: 'sample', kind: 'text', text: '忘掉样例', sampleText: '忘掉样例' },
    { id: 'pic', kind: 'image', assetId, x: 7, y: 7, w: 18, h: 33 }, sticker,
  ], edges: [
    { fromId: 'private-a', toId: 'private-b', label: '骑车' },
    { fromId: 'private-a', toId: 'pic', label: '图片说明' },
    { fromId: 'private-b', toId: sticker.id, label: '贴纸说明' },
    { fromId: 'private-a', toId: 'private-b', label: '示例关系', sampleLabel: '示例关系' },
  ], strokes: [{ points: [[12345, 6]] }] });
  assert.equal((await post('save', { opId: opId('save-kb'), noteId: id, baseRev: 1, body })).status, 200);
  assert.equal((await post('review', { date: today })).data.status, 'empty');
  assert.equal((await post('kb/run', {}, bob)).data.status, 'empty');
  assert.equal((await get('kb/overview')).data.pending, 1);
  assert.equal((await post('kb/run', {})).data.sent, 1);
  assert.equal((await post('kb/run', {})).data.status, 'empty');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /花店 → 公园（骑车）/);
  assert.doesNotMatch(requests[0], /private|示例关系|忘掉样例|12345|bear-pencil|图片说明|贴纸说明|小熊\.gif|R0lGODlh|strokes|assetId/);
  const overview = (await get('kb/overview')).data;
  assert.equal(overview.pending, 0);
  const [source] = (await get('kb/tag?id=' + overview.tags[0].id)).data.items;
  assert.deepEqual([source.kind, source.date, source.noteId], ['sketch', today, id]);
  const day = (await get('day?date=' + source.date)).data;
  assert.deepEqual(day.kbSent, ['boardabc']);
  assert.equal(day.notes.find((n: any) => n.noteId === source.noteId).body, body);
  // 隔离主机核对整库重排，不能跨账号、改原板、重复寄送或额外调用模型。
  const expectedOwnerId = (await get('status')).data.user.id;
  const topic = { name: '路线规划', itemIds: [source.id], summary: '· 花店到公园\n　· 骑车' };
  const request = { expectedOwnerId, version: overview.version, plan: { topics: [topic] } };
  assert.equal((await post('kb/plan', request, bob)).status, 401);
  const preview = await post('kb/plan', request);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.topics, [topic]);
  assert.deepEqual((await get('kb/overview')).data, overview);
  const confirm = { expectedOwnerId, id: preview.data.id };
  assert.equal((await post('kb/apply', confirm, bob)).status, 401);
  const applied = await post('kb/apply', confirm);
  assert.equal(applied.status, 200);
  assert.equal(applied.data.tags[0].name, topic.name);
  const changed = (await get('kb/tag?id=' + applied.data.tags[0].id)).data;
  assert.deepEqual(changed.items, [source]);
  assert.equal(changed.summary.text, topic.summary);
  assert.equal(changed.summary.fresh, true);
  assert.equal((await post('kb/apply', confirm)).status, 409);
  const removal = { expectedOwnerId, itemId: source.id, version: applied.data.version, plan: { summaries: [] } };
  assert.equal((await post('kb/remove', removal, bob)).status, 401);
  const remove = await post('kb/remove', removal);
  assert.equal(remove.status, 200);
  assert.deepEqual(remove.data.item, source);
  assert.equal(remove.data.affected[0].afterCount, 0);
  assert.equal(remove.data.affected[0].afterSummary, null);
  assert.deepEqual((await get('kb/tag?id=' + applied.data.tags[0].id)).data, changed);
  const commit = { expectedOwnerId, id: remove.data.id };
  assert.equal((await post('kb/apply', commit, bob)).status, 401);
  const removed = await post('kb/apply', commit);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removedItemId, source.id);
  assert.deepEqual((await get('kb/overview')).data.tags, []);
  assert.equal((await post('kb/run', {})).data.status, 'empty');
  const after = (await get('day?date=' + source.date)).data;
  assert.deepEqual(after.kbSent, day.kbSent);
  assert.equal(after.notes.find((n: any) => n.noteId === source.noteId).body, body);
  assert.equal(requests.length, 1);
});

test('隔离主机的整理卡返回当次涂鸦板来源，模拟接口只收到文字和关系，旧预览不混入新板', async t => {
  const { root, get, post, today, bob } = await sketchApi(t);
  const requests: string[] = [];
  const model = createHttpServer(async (req, res) => {
    let request = '';
    req.setEncoding('utf8');
    for await (const chunk of req) request += chunk;
    requests.push(request);
    const content = JSON.stringify({ topics: [{ title: '出游', items: [{ kind: 'fact', text: '公园散步' }] }] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>(r => model.listen(0, '127.0.0.1', r));
  t.after(() => { model.close(); });
  const { port } = model.address() as { port: number };
  await savePersonalModel(root, { provider: 'compatible', model: 'local-test',
    baseUrl: 'http://127.0.0.1:' + port + '/v1', apiKey: 'local-test' });
  const create = (id: string, workDate: string, text: string) => post('create', {
    opId: opId(id), noteId: noteId(id), workDate, formatVersion: 1, placement: { color: '#ffffff' },
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '出游', shapes: [
      { id: 'private-a', kind: 'text', text, x: 12345 },
      { id: 'private-b', kind: 'rect', text: '公园', y: 12345 },
      { id: 'private-c', kind: 'text', tplRole: 'hint', text: '示例路线' },
      { ...sticker, art: 'bear-pencil' },
    ], edges: [{ fromId: 'private-a', toId: 'private-b', label: '骑车' }], strokes: [{ points: [[12345, 5]] }] }),
  });
  const id = noteId('private-first');
  const first = await create('private-first', today, '花店');
  assert.equal(first.status, 200);
  const assetId = 'private-photo';
  assert.equal((await post('asset/create', { ...stickerGif, noteId: id, assetId, workDate: today,
    opId: opId('private-photo') })).status, 200);
  const sheet = JSON.parse(first.data.note.body);
  sheet.shapes.push({ kind: 'image', id: 'pic', assetId, x: 1, y: 2, w: 12, h: 13 });
  assert.equal((await post('save', { opId: opId('private-save'), noteId: id, baseRev: 1, body: JSON.stringify(sheet) })).status, 200);
  const review = await post('review', { date: today });
  assert.equal(review.data.status, 'ready');
  assert.deepEqual(review.data.sketchIds, [id]);
  assert.match(requests[0], /花店 → 公园（骑车）/);
  assert.doesNotMatch(requests[0], /private|示例路线|12345|bear-pencil|小熊\.gif|R0lGODlh|strokes|assetId|tplRole/);
  assert.deepEqual((await post('review', { date: today })).data.sketchIds, [id]);
  assert.equal((await post('review', { date: today }, bob)).data.status, 'empty');
  assert.equal((await create('private-next', today, '书店')).status, 200);
  assert.deepEqual((await get('review?date=' + today)).data.sketchIds, [id]);
  assert.equal(requests.length, 1);
  assert.deepEqual((await post('review', { date: today })).data.sketchIds, [id, noteId('private-next')]);
  const date = '2015-01-01';
  assert.equal((await create('private-past', date, '码头')).status, 200);
  assert.deepEqual((await post('review', { date })).data.sketchIds, [noteId('private-past')]);
  assert.deepEqual((await get('review?date=' + date)).data.sketchIds, [noteId('private-past')]);
  assert.equal(requests.length, 3);
});

test('贴纸库按账号共用原图，画板按日期保存实例，不计入手账、相纸或照片墙', async t => {
  const { base, alice, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  assert.equal((await get('status')).data.stickers, true);
  const other = (await call(base, bob, 'GET', '/api/notes/status')).data.user.id;
  const upload = { ...stickerGif, opId: opId('upload'), expectedOwnerId };
  const send = (patch: object) => post('sticker/upload', { ...upload, ...patch });
  assert.equal((await post('sticker/upload', upload, bob)).status, 401);
  assert.equal((await send({ expectedOwnerId: undefined })).status, 401);
  const oversized = Buffer.alloc(8 * 1024 * 1024 + 1);
  oversized.write('GIF89a');
  for (const patch of [{ mime: 'image/jpeg' }, { mime: 'image/svg+xml' }, { data: 'not-an-image' },
    { data: Buffer.from('\xc7IF89a', 'latin1').toString('base64') },
    { mime: 'constructor', data: Buffer.from('RIFF0000WEBP').toString('base64') },
    { data: oversized.toString('base64') }, { name: ' ' }]) assert.equal((await send(patch)).status, 400);
  const uploaded = await send({});
  assert.equal(uploaded.status, 200);
  assert.deepEqual(await send({}), uploaded);
  const { art, name, mime } = uploaded.data;
  assert.match(art, /^u-[a-f0-9-]{36}$/);
  assert.deepEqual([name, mime], [stickerGif.name, stickerGif.mime]);
  assert.equal((await send({ data: Buffer.from('GIF89a2').toString('base64') })).status, 400);
  const path = 'sticker/read?art=' + art + '&expectedOwnerId=';
  const res = await fetch(base + '/api/notes/' + path + expectedOwnerId, { headers: { Cookie: alice } });
  assert.equal(res.headers.get('content-type'), mime);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), Buffer.from(stickerGif.data, 'base64'));
  assert.equal((await get(path + other)).status, 401);
  assert.equal((await call(base, bob, 'GET', '/api/notes/' + path + other)).status, 404);

  const custom = { ...sticker, art };
  const place = { expectedOwnerId, workDate: today, id: custom.id, baseVersion: 0, sticker: custom, opId: opId('place') };
  const put = (patch: object) => post('sticker/place', { ...place, ...patch });
  assert.equal((await put({ workDate: '2005-05-05' })).data.code, 'day');
  assert.equal((await put({ opId: upload.opId })).status, 400);
  assert.equal((await post('sticker/place', { ...place, expectedOwnerId: other }, bob)).status, 400);
  for (const patch of [{ w: 0 }, { h: -1 }, { seed: -1 }, { weight: 2 }, { rim: '#fff' }, { version: 0 },
    { x: null }, { id: 'a' }, { art: 'unknown' }, { data: stickerGif.data }]) {
    assert.equal((await put({ sticker: { ...custom, ...patch } })).status, 400);
  }
  const placed = await put({});
  assert.deepEqual(placed.data.sticker, { ...custom, version: 1 });
  assert.deepEqual(await put({}), placed);
  const edited = { ...custom, x: 13, weight: 6, rim: '#ffffff' };
  const edit = { opId: opId('edit'), sticker: edited };
  assert.equal((await put(edit)).data.code, 'conflict');
  const updated = await put({ ...edit, baseVersion: 1 });
  assert.deepEqual(updated.data.sticker, { ...edited, version: 2 });
  assert.deepEqual(await put({}), placed, '旧请求重发不回滚新位置');
  const day = (await get('day')).data;
  assert.deepEqual(day.stickers, [updated.data.sticker]);
  assert.deepEqual(day.stickerLibrary, [{ art, name }]);
  assert.deepEqual([day.assets, day.attachedAssets, day.notes], [[], [], []]);
  const past = (await get('day?date=2005-05-05')).data;
  const bobDay = (await call(base, bob, 'GET', '/api/notes/day')).data;
  assert.deepEqual([past.stickers, past.stickerLibrary], [[], day.stickerLibrary]);
  assert.deepEqual([bobDay.stickers, bobDay.stickerLibrary], [[], []]);
  assert.equal((await get('photos')).data.count, 0);
  assert.deepEqual((await get('month?month=' + today.slice(0, 7))).data.days, []);
  assert.deepEqual((await get('history')).data.dates, []);
  const remove = { sticker: null, opId: opId('remove'), baseVersion: 2 };
  assert.equal((await put({ ...remove, baseVersion: 1 })).status, 409);
  assert.equal((await put(remove)).data.sticker, null);
  assert.equal((await put(remove)).status, 200);
  assert.deepEqual((await get('day')).data.stickers, []);
  assert.deepEqual((await get('day')).data.stickerLibrary, day.stickerLibrary);
  for (const [id, mime, head] of [['png', 'image/png', '\x89PNG\r\n\x1a\n'], ['jpeg', 'image/jpeg', '\xff\xd8\xff'],
    ['webp', 'image/webp', 'RIFF0000WEBP']]) {
    const data = Buffer.from(head, 'latin1').toString('base64');
    assert.equal((await send({ mime, data, opId: opId(id) })).status, 200);
  }
  assert.equal((await send({ opId: opId('limit'), data: oversized.subarray(0, -1).toString('base64') })).status, 200);
});

test('删除自定义图案跨日复核，拒绝跨账号、内置和过期范围，保留其他图案、连线和文字', async t => {
  const { base, get, post, today, expectedOwnerId, bob } = await sketchApi(t);
  const other = (await call(base, bob, 'GET', '/api/notes/status')).data.user.id;
  const upload = async (key: string) => (await post('sticker/upload', { ...stickerGif, opId: opId(key), expectedOwnerId })).data.art;
  const art = await upload('upload'), keep = await upload('keep');
  const sheet = { kind: 'sketch', v: 1, title: '旧画', shapes: [{ ...sticker, art }, { ...sticker, art, id: 'c' },
    { ...sticker, art: keep, id: 'k' }], edges: [{ id: 'edge', fromId: 'b', toId: 'k', label: '保留' }], strokes: [] };
  const old = '2006-01-01';
  const create = { opId: opId('sheet'), noteId: noteId('paper'), placement: { color: '#ffffff' },
    body: JSON.stringify(sheet), workDate: old, formatVersion: 1 };
  assert.equal((await post('create', create)).status, 200);
  const preview = () => post('sticker/delete-plan', { expectedOwnerId, opId: opId('plan'), art });
  const stale = (await preview()).data;
  assert.equal(stale.sketchCount, 2);
  assert.equal(stale.deleted, false);
  assert.equal(stale.notes, undefined);
  const place = { expectedOwnerId, workDate: today, id: sticker.id, baseVersion: 0, sticker: { ...sticker, art }, opId: opId('place') };
  assert.equal((await post('sticker/place', place)).status, 200);
  const del = { expectedOwnerId, art, opId: opId('delete'), version: stale.version };
  const remove = (patch = {}, cookie?: string) => post('sticker/delete', { ...del, ...patch }, cookie);
  assert.equal((await remove()).status, 409);
  assert.equal((await get('day')).data.stickers.length, 1);
  const plan = (await preview()).data;
  assert.deepEqual(plan.dates, [old, today]);
  del.version = plan.version;
  assert.equal((await remove({}, bob)).status, 401);
  assert.equal((await remove({ expectedOwnerId: other }, bob)).status, 409);
  assert.equal((await remove({ art: 'bear-pencil' })).status, 409);
  assert.equal((await remove({ version: undefined })).status, 400);
  const res = await remove();
  assert.equal(res.data.deleted, true);
  assert.deepEqual(await remove(), res);
  assert.equal((await remove({ art: keep })).status, 409);
  const day = (await get('day')).data;
  assert.deepEqual(day.stickers, []);
  assert.deepEqual(day.stickerLibrary.map((s: { art: string }) => s.art), [keep]);
  const past = (await get('day?date=' + old)).data.notes[0];
  assert.equal(past.contentRev, 2);
  const updated = JSON.parse(past.body);
  assert.deepEqual(updated.shapes, [sheet.shapes[2]]);
  assert.equal(updated.edges[0].fromId, null);
  assert.equal(updated.edges[0].toId, 'k');
  assert.equal(updated.edges[0].label, '保留');
  assert.equal((await get('sticker/read?art=' + art + '&expectedOwnerId=' + expectedOwnerId)).status, 404);
  assert.equal((await post('sticker/place', { ...place, opId: opId('retry') })).status, 400);
});

test('四页贴纸只接受已发行的两位编号，画板按原图案编号读回', async t => {
  const { get, post, today, expectedOwnerId } = await sketchApi(t);
  const day = (await get('day')).data;
  assert.equal(day.paperExtras, true);
  assert.equal(day.stickerSheets, true);
  const place = (art: string) => post('sticker/place', {
    expectedOwnerId, workDate: today, id: sticker.id, baseVersion: 0, sticker: { ...sticker, art }, opId: opId('place'),
  });
  for (const [page, last] of Object.entries({ daily: 45, you: 24, dou: 25, ai: 25 })) {
    const valid = (part: string) => validSticker({ ...sticker, art: 'np-' + page + '-' + part });
    assert.ok(valid('01') && valid(String(last)));
    for (const part of ['00', '1', '001', String(last + 1), '01.png']) assert.equal(valid(part), false);
  }
  assert.equal((await place('np-ai-26')).status, 400);
  assert.equal((await place('np-user-01')).status, 400);
  assert.equal((await place('np-ai-25')).status, 200);
  assert.equal((await get('day')).data.stickers[0].art, 'np-ai-25');
});

test('草图贴纸认自己的图案，带到今天保留同一引用，不能伪造外账号图案或把版号写入纸面', async t => {
  const { get, post, bob, today, expectedOwnerId } = await sketchApi(t);
  const { art } = (await post('sticker/upload', { ...stickerGif, opId: opId('upload'), expectedOwnerId })).data;
  const custom = { ...sticker, id: 'mine', art };
  const builtin = ['bear-pencil', 'stamp-bear', 'bird-1', 'cloud', 'sun-1', 'bear-sitting', 'tulip', 'daisy', 'smile-2', 'bird-2',
    'arrow-left', 'arrow-up', 'arrow-right', 'arrow-down', 'arrow-up-left', 'arrow-up-right', 'arrow-down-left', 'arrow-down-right',
    'np-daily-45', 'np-you-24', 'np-dou-25', 'np-ai-25']
    .map(art => ({ ...sticker, id: art, art }));
  const body = (...shapes: object[]) => JSON.stringify({ kind: 'sketch', v: 1, shapes, edges: [], strokes: [] });
  const create = { opId: opId('sheet'), noteId: noteId('paper'), placement: { color: '#ffffff' },
    body: body(custom, ...builtin), workDate: '2006-01-01', formatVersion: 1 };
  assert.equal((await post('create', create, bob)).status, 400);
  assert.equal((await post('create', { ...create, body: body(...builtin) }, bob)).status, 200);
  assert.equal((await post('create', create)).status, 200);
  const save = { opId: opId('save'), noteId: create.noteId, baseRev: 1, formatVersion: 1, body: create.body };
  assert.equal((await post('save', save, bob)).status, 400);
  for (const invalid of [body(custom, custom), body({ ...custom, version: 1 }), body({ ...custom, seed: 1.2 }),
    body({ ...custom, art: 'u-00000000-0000-0000-0000-000000000000' }), body({ ...sticker, id: '../abc' })]) {
    assert.equal((await post('save', { ...save, body: invalid })).status, 400);
  }
  const changed = body({ ...custom, w: 89, weight: 0 }, ...builtin);
  assert.equal((await post('save', { ...save, body: changed })).data.note.contentRev, 2);
  const copy = await post('reuse', { opId: opId('reuse'), noteId: noteId('copy'), sourceId: create.noteId, revision: 2, workDate: today });
  assert.equal(copy.data.note.body, changed);
  assert.deepEqual(copy.data.attachedAssets, []);
  assert.deepEqual((await get('day')).data.stickerLibrary, [{ art, name: stickerGif.name }]);
});

test('贴纸进出草图只换坐标，保留同图案其他实例，放开自己的线，拒绝过期版号和夹带改动', async t => {
  const { get, post, bob, today, expectedOwnerId } = await sketchApi(t);
  const { art } = (await post('sticker/upload', { ...stickerGif, opId: opId('upload'), expectedOwnerId })).data;
  const board = { ...sticker, art }, paper = noteId('move');
  const common = { expectedOwnerId, workDate: today, id: board.id };
  const place = { ...common, opId: opId('place'), sticker: board, baseVersion: 0 };
  assert.equal((await post('sticker/place', place)).data.sticker.version, 1);
  const other = { ...board, id: 'other', x: 200 };
  const sheet = { kind: 'sketch', v: 1, title: '熊', edges: [], shapes: [other], strokes: [{ points: [[5, 9], [1, 2]] }] };
  const create = { noteId: paper, workDate: today, formatVersion: 1, opId: opId('paper'),
    body: JSON.stringify(sheet), placement: { color: '#ffffff' } };
  assert.equal((await post('create', create)).status, 200);
  assert.equal((await post('create', { ...create, noteId: noteId('old'), opId: opId('old'), workDate: '2006-05-04' })).status, 200);
  assert.equal((await post('create', { ...create, noteId: noteId('color'), opId: opId('color'), placement: {} })).status, 200);
  const shape = { ...board, x: 70.5, y: 81 };
  const inside = { ...sheet, shapes: [other, shape] };
  const enter = { ...common, opId: opId('in'), sticker: board, baseVersion: 1,
    noteId: paper, baseRev: 1, toBoard: false, body: JSON.stringify(inside) };
  const move = (patch: object) => post('sticker/move', { ...enter, ...patch });
  assert.equal((await post('sticker/move', enter, bob)).status, 401);
  assert.equal((await move({ noteId: noteId('old') })).data.code, 'day');
  assert.equal((await move({ noteId: noteId('color') })).status, 404);
  assert.equal((await move({ opId: place.opId })).status, 400);
  assert.equal((await move({ baseRev: 2 })).status, 409);
  assert.equal((await move({ baseVersion: 2 })).status, 409);
  assert.equal((await move({ sticker: shape })).status, 409);
  for (const invalid of [sheet, { ...inside, title: '改字' }, { ...inside, strokes: [] },
    { ...inside, shapes: [shape, other] }, { ...inside, shapes: [other, { ...shape, weight: 6 }] },
    { ...inside, shapes: [other, { ...shape, art: 'cloud' }] }, { ...inside, shapes: [other, { ...shape, version: 1 }] }]) {
    assert.equal((await move({ body: JSON.stringify(invalid) })).status, 400);
  }
  const moved = await move({});
  assert.equal(moved.status, 200);
  assert.deepEqual(await move({}), moved);
  assert.deepEqual([moved.data.note.contentRev, moved.data.note.body, moved.data.sticker], [2, enter.body, null]);
  assert.deepEqual((await get('day')).data.stickers, []);

  const edge = { fromId: shape.id, toId: other.id, id: 'arrow', label: '一起', bendX: 13 };
  const linked = JSON.stringify({ ...inside, edges: [edge] });
  assert.equal((await post('save', { opId: opId('link'), noteId: paper, baseRev: 2, body: linked })).status, 200);
  const loose = { ...edge, fromId: null, fromPos: { x: 72, y: 85 } };
  const outside = { ...sheet, edges: [loose] };
  const returned = { ...board, x: 103, y: 124 };
  const leave = { opId: opId('leave'), toBoard: true, baseVersion: 0, baseRev: 3, sticker: returned, body: JSON.stringify(outside) };
  assert.equal((await move({ ...leave, sticker: { ...returned, w: 999 } })).status, 400);
  for (const invalid of [{ ...outside, edges: [edge] }, { ...outside, edges: [] }, { ...outside, shapes: [] },
    { ...outside, edges: [{ ...loose, label: '改字' }] }, { ...outside, edges: [{ ...loose, fromPos: { x: true, y: 1 } }] }]) {
    assert.equal((await move({ ...leave, body: JSON.stringify(invalid) })).status, 400);
  }
  const done = await move(leave);
  assert.equal(done.status, 200);
  assert.deepEqual(await move(leave), done);
  assert.deepEqual(done.data.sticker, { ...returned, version: 3 });
  assert.deepEqual([done.data.note.contentRev, done.data.note.body], [4, leave.body]);
  assert.equal((await post('sticker/place', { ...place, baseVersion: 1, opId: opId('stale') })).status, 409);
  assert.deepEqual((await get('day')).data.stickers, [done.data.sticker]);
  assert.equal((await get('revision?noteId=' + paper + '&rev=3')).data.body, linked);
});

test('草图图片 HTTP：只认同账号同张纸，带到今天只复制仍在用的原图，保留连线和旧修订', async t => {
  const { base, alice, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  const sourceId = noteId('sketch-origin');
  const workDate = '2006-05-04';
  const sheet = { kind: 'sketch', v: 1, title: '参考', edges: [{ fromId: 'text', toId: 'pic' }],
    strokes: [{ points: [[1, 3], [5, 7]] }] };
  const content = (...pictures: object[]) =>
    JSON.stringify({ ...sheet, shapes: [{ kind: 'text', id: 'text', text: '这里' }, ...pictures] });
  const origin = { noteId: sourceId, opId: opId('paper'), workDate, formatVersion: 1, body: content(), placement: { color: '#ffffff' } };
  const pic = { kind: 'image', id: 'pic', assetId: 'asset-sketch-a', x: 11, y: 20, w: 145, h: 67, seed: 1 };
  const removed = { ...pic, id: 'old', assetId: 'asset-sketch-old' };
  const create = { ...origin, expectedOwnerId };
  assert.equal((await post('create', create, bob)).status, 401);
  assert.equal((await post('create', { ...create, body: content(pic) })).data.code, 'image_reference');
  assert.equal((await post('create', create)).status, 200);
  assert.equal((await post('create', origin, bob)).status, 200);
  const upload = (assetId: string, paper: string | null = sourceId) => post('asset/create', {
    workDate, noteId: paper, assetId, opId: opId(assetId), expectedOwnerId, name: '参考.gif',
    mime: 'image/gif', data: Buffer.from('GIF89a-' + assetId).toString('base64'),
  });
  assert.equal((await upload(pic.assetId)).data.asset.noteId, sourceId);
  assert.equal((await upload(removed.assetId)).status, 200);
  assert.equal((await upload('asset-board', null)).status, 200);
  const otherId = noteId('second-paper');
  assert.equal((await post('create', { ...create, noteId: otherId, opId: opId('second') })).status, 200);
  const save = { noteId: sourceId, baseRev: 1, formatVersion: 1, opId: opId('save-images'), body: content(pic, removed) };
  assert.equal((await post('save', { ...save, expectedOwnerId }, bob)).status, 401);
  assert.equal((await post('save', save, bob)).data.code, 'image_reference');
  assert.equal((await post('save', { ...save, noteId: otherId })).data.code, 'image_reference');
  for (const invalid of [{ assetId: 'asset-board' }, { assetId: 'asset-missing' }, { assetId: '../asset-a' },
    { w: 0 }, { h: '123' }, { data: 'data:image/gif;base64,R0lGODlh' }, { src: 'file:///not-allowed' }]) {
    assert.equal((await post('save', { ...save, body: content({ ...pic, ...invalid }) })).data.code, 'image_reference');
  }
  assert.equal((await post('save', { ...save, expectedOwnerId })).data.note.contentRev, 2);
  const repeated = { ...pic, id: 'pic2', x: 230 };
  const body = content(pic, repeated);
  assert.equal((await post('save', { ...save, baseRev: 2, opId: opId('repeat'), body })).data.note.contentRev, 3);
  assert.equal((await get('revision?noteId=' + sourceId + '&rev=2')).data.body, save.body);
  assert.equal((await get('asset?id=' + removed.assetId)).status, 200);
  const move = { assetId: pic.assetId, opId: opId('detach'), baseRow: 1 };
  const placement = (await get('day?date=' + workDate)).data.attachedAssets[0].placement;
  assert.equal((await post('sketch-move', { ...move, expectedOwnerId, noteId: sourceId, baseRev: 3,
    toBoard: true, body: content(), placement: { ...placement, frame: 'daisy' } })).data.code, 'day');
  assert.equal((await post('asset/place', { ...move, placement, association: { noteId: sourceId, toBoard: true } })).status, 404);
  assert.equal((await post('asset/delete', move)).status, 404);
  assert.equal((await post('photos/purge', { ...move, expectedOwnerId })).status, 404);
  assert.equal((await post('placement', { noteId: sourceId, opId: opId('recolor'), baseRow: 3,
    placement: { color: '#fff0ad' } })).status, 400);
  assert.equal((await get('month?month=2006-05')).data.days[0].photos, 1);
  const reuse = { noteId: noteId('copy'), opId: opId('reuse'), sourceId, revision: 3, workDate: today, expectedOwnerId };
  assert.equal((await post('reuse', reuse, bob)).status, 401);
  const copied = await post('reuse', reuse);
  assert.equal(copied.status, 200);
  const { note, attachedAssets } = copied.data;
  assert.equal(attachedAssets.length, 1);
  const [asset] = attachedAssets;
  assert.deepEqual([asset.noteId, asset.workDate, asset.frame], [reuse.noteId, today, '']);
  assert.notEqual(asset.assetId, pic.assetId);
  assert.deepEqual(JSON.parse(note.body), JSON.parse(content(
    { ...pic, assetId: asset.assetId }, { ...repeated, assetId: asset.assetId })));
  assert.deepEqual((await post('reuse', reuse)).data.attachedAssets, attachedAssets);
  const day = (await get('day?date=' + today)).data;
  assert.deepEqual(day.attachedAssets, attachedAssets);
  assert.deepEqual(day.assets, []);
  assert.equal((await get('photos')).data.count, 1);
  const bytes = await fetch(base + asset.url, { headers: { Cookie: alice } });
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), Buffer.from('GIF89a-' + pic.assetId));
  assert.equal((await call(base, bob, 'GET', asset.url)).status, 404);
  assert.equal((await get('revision?noteId=' + sourceId + '&rev=3')).data.body, body);
});

test('相纸与草图双向移动同一原件，保留批注、样式和标签，只松开对应的连线端点', async t => {
  const { root, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  const paper = noteId('move'), assetId = 'photo-move-origin';
  const text = { id: 'topic', kind: 'text', text: '灯塔', x: 21, y: 45 };
  const sheet = { kind: 'sketch', v: 1, title: '旅行', shapes: [text], edges: [], strokes: [{ points: [[5, 6], [9, 10]] }] };
  const create = { noteId: paper, workDate: today, formatVersion: 1, opId: opId('paper'),
    body: JSON.stringify(sheet), placement: { color: '#ffffff' } };
  assert.equal((await post('create', create)).status, 200);
  const look = { x: 40, y: 65, width: 193, height: 226, rot: -6, size: 113, frame: 'pink-tape', tapeLayout: 'sides',
    tapeCount: 2, labelDate: '旅途第二天', labelText: '海边\n这条很长的批注需要跟着相纸一起回来。' };
  const data = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  assert.equal((await post('asset/create', { expectedOwnerId, assetId, opId: opId('photo'), workDate: today,
    mime: 'image/gif', name: '灯塔.gif', data, placement: look })).status, 200);
  assert.equal((await post('photos/tag', { expectedOwnerId, assetId, tag: '海边', action: 'add' })).status, 200);
  const dir = join(root, 'data', 'note-assets', expectedOwnerId), file = join(dir, assetId + '.gif');
  const original = await stat(file, { bigint: true });
  const picture = { kind: 'image', id: 'light', assetId, x: 11, y: 33, w: 120, h: 80, seed: 5 };
  const inside = { ...sheet, shapes: [text, picture] };
  const enter = { expectedOwnerId, assetId, noteId: paper, opId: opId('in'), baseRow: 1, baseRev: 1,
    toBoard: false, body: JSON.stringify(inside) };
  const move = (patch: object) => post('sketch-move', { ...enter, ...patch });
  assert.equal((await post('sketch-move', enter, bob)).status, 401);
  assert.equal((await move({ expectedOwnerId: undefined })).status, 401);
  assert.equal((await move({ baseRow: 2 })).data.code, 'conflict');
  assert.equal((await move({ baseRev: 2 })).data.code, 'conflict');
  assert.equal((await move({ placement: look })).status, 400);
  assert.equal((await move({ opId: create.opId })).status, 400);
  for (const invalid of [sheet, { ...inside, title: '顺手改题目' }, { ...inside, strokes: [] },
    { ...inside, shapes: [picture, text] }, { ...inside, shapes: [text, { ...picture, id: text.id }] },
    { ...inside, shapes: [text, { ...picture, assetId: 'another-photo' }] },
    { ...inside, shapes: [text, { ...picture, src: 'file:/bad' }] }]) {
    assert.equal((await move({ body: JSON.stringify(invalid) })).status, 400);
  }
  const moved = await move({});
  assert.equal(moved.status, 200);
  assert.deepEqual((await move({})).data, moved.data);
  assert.deepEqual([moved.data.note.contentRev, moved.data.asset.rowVersion, moved.data.asset.noteId], [2, 2, paper]);
  assert.deepEqual(moved.data.asset.placement, look);
  assert.equal((await get('photos')).data.count, 0);
  const inWall = (await get('photos?scope=wall')).data;
  assert.equal(inWall.count, 1);
  assert.deepEqual([inWall.items[0].assetId, inWall.items[0].noteId, inWall.items[0].protected], [assetId, paper, true]);
  assert.deepEqual((await get('day')).data.assets, []);
  assert.equal((await post('photos/purge', { expectedOwnerId, assetId, baseRow: 2 })).status, 404);

  const edges = [
    { id: 'a', fromId: 'topic', toId: 'light', toPos: { x: 5, y: 6 }, bendX: 2, label: '出发' },
    { id: 'b', fromId: 'again', toId: 'topic', bendY: 11, color: '#678' },
    { id: 'c', fromId: 'topic', toId: null, toPos: { x: 91, y: 47 } },
  ];
  const linked = { ...inside, shapes: [...inside.shapes, { ...picture, id: 'again', x: 222 }], edges };
  assert.equal((await post('save', { noteId: paper, opId: opId('connect'), baseRev: 2, formatVersion: 1,
    body: JSON.stringify(linked) })).status, 200);
  const loose = [{ ...edges[0], toId: null, toPos: { x: 12.5, y: 50 } },
    { ...edges[1], fromId: null, fromPos: { x: 10, y: 23 } }, edges[2]];
  const outside = { ...sheet, edges: loose };
  const placement = { ...look, x: 88, y: 204, width: 224, frame: 'daisy', size: 100, rot: 0, labelText: '', labelDate: today };
  const leave = { opId: opId('out'), baseRev: 3, baseRow: 2, toBoard: true, placement, body: JSON.stringify(outside) };
  assert.equal((await move({ ...leave, placement: undefined })).status, 400);
  for (const invalid of [{ ...inside, edges: loose }, { ...outside, edges }, { ...outside, edges: [] },
    { ...outside, edges: [{ ...loose[0], label: '改字' }, loose[1], loose[2]] },
    { ...outside, edges: [loose[0], { ...loose[1], fromPos: { x: '无效', y: 31 } }, loose[2]] }]) {
    assert.equal((await move({ ...leave, body: JSON.stringify(invalid) })).status, 400);
  }
  const restored = await move(leave);
  assert.equal(restored.status, 200);
  assert.deepEqual(await move(leave), restored);
  assert.deepEqual(restored.data.asset.placement, { ...look, x: 88, y: 204 });
  assert.deepEqual([restored.data.note.contentRev, restored.data.asset.rowVersion, restored.data.asset.assetId,
    restored.data.asset.noteId], [4, 3, assetId, null]);
  assert.equal((await get('revision?noteId=' + paper + '&rev=3')).data.body, JSON.stringify(linked));
  assert.deepEqual((await get('day')).data.attachedAssets, []);
  const outWall = (await get('photos?scope=wall')).data;
  assert.equal(outWall.count, 1);
  assert.deepEqual([outWall.items[0].assetId, outWall.items[0].noteId, outWall.items[0].protected], [assetId, null, false]);
  assert.deepEqual((await get('photos')).data.items.map((photo: any) => [photo.assetId, photo.tags]), [[assetId, ['海边']]]);
  assert.deepEqual(await readdir(dir), [assetId + '.gif']);
  assert.equal((await stat(file, { bigint: true })).ino, original.ino);
  assert.deepEqual(await readFile(file), Buffer.from(data, 'base64'));
  assert.equal((await post('photos/purge', { expectedOwnerId, assetId, baseRow: 3 })).status, 200);
  assert.equal((await move(leave)).status, 410);
});

test('照片墙 HTTP：只展示实际引用的板图，撤销、移除和撕掉原板改变可见性，保留原件和标签', async t => {
  const { base, alice, bob, get, post, today, expectedOwnerId } = await sketchApi(t);
  const paper = noteId('wall-board'), assetId = 'photo-wall-board';
  const image = { kind: 'image', id: 'pic', assetId, x: 20, y: 60, w: 100, h: 80 };
  const sheet = (...pictures: object[]) => JSON.stringify({ kind: 'sketch', v: 1, title: '板图',
    shapes: [sticker, ...pictures], edges: [], strokes: [] });
  assert.equal((await post('create', { noteId: paper, workDate: today, opId: opId('paper'), body: sheet(),
    formatVersion: 1, placement: { color: '#ffffff' } })).status, 200);
  assert.equal((await post('asset/create', { ...stickerGif, opId: opId('image'), workDate: today,
    expectedOwnerId, assetId, noteId: paper })).status, 200);
  const list = async () => (await get('photos?scope=wall')).data;
  const picture = 'photos/image?scope=all&expectedOwnerId=' + expectedOwnerId + '&id=' + assetId +
    '&date=' + today + '&rowVersion=1&noteId=' + paper;
  const digest = picture + '&digest=1';
  const save = (baseRev: number, ...pictures: object[]) => post('save', {
    noteId: paper, opId: opId('save-' + baseRev), baseRev, formatVersion: 1, body: sheet(...pictures),
  });
  const tag = { scope: 'wall', expectedOwnerId, assetId, tag: '板图', action: 'add' };
  assert.equal((await list()).count, 0);
  assert.equal((await get(digest)).status, 409);
  assert.equal((await post('photos/tag', tag)).status, 409);
  assert.equal((await save(1, image, { ...image, id: 'again' })).status, 200);
  assert.equal((await get('photos')).data.count, 0);
  assert.equal((await list()).count, 1);
  assert.equal((await list()).items[0].copies, 1);
  assert.equal((await list()).items[0].protected, true);
  const lookup = 'photos?scope=all&lookup=1&date=' + today + '&assetId=' + assetId;
  assert.equal((await get(lookup)).data.items[0].noteId, paper);
  assert.equal((await get(lookup.replace('&lookup=1', ''))).status, 409);
  assert.match((await get(digest)).data.digest, /^[a-f0-9]{64}$/);
  assert.equal((await get(digest.replace(paper, 'wrong-id'))).status, 409);
  const bytes = await fetch(base + '/api/notes/' + picture, { headers: { Cookie: alice } });
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), Buffer.from(stickerGif.data, 'base64'));
  assert.equal((await call(base, bob, 'GET', '/api/notes/' + digest)).status, 401);
  assert.equal((await post('photos/tag', tag, bob)).status, 401);
  assert.equal((await post('photos/purge', { scope: 'wall', expectedOwnerId, assetId, baseRow: 1 })).status, 409);
  assert.deepEqual((await post('photos/tag', tag)).data.tags, ['板图']);
  const target = { date: today, id: assetId, rowVersion: 1, noteId: paper, tags: ['板图'], add: ['蓝色'], remove: [] };
  const batch = (item: object) => post('photos/organize', { expectedOwnerId, items: [item] });
  assert.equal((await batch({ ...target, noteId: 'wrong-id' })).status, 409);
  assert.equal((await save(2)).status, 200);
  assert.deepEqual((await get(lookup)).data.items, []);
  assert.equal((await list()).count, 0);
  assert.equal((await get(digest)).status, 409);
  assert.equal((await batch(target)).status, 409);
  assert.equal((await save(3, image)).status, 200);
  assert.deepEqual((await list()).items[0].tags, ['板图']);
  assert.equal((await batch({ ...target, caption: '雨伞' })).status, 200);
  assert.equal((await list()).items[0].labelText, '雨伞');
  assert.equal((await post('delete', { noteId: paper, opId: opId('tear') })).status, 200);
  assert.equal((await list()).count, 0);
  assert.equal((await get(digest.replace('rowVersion=1', 'rowVersion=2'))).status, 409);
  assert.equal((await post('restore', { noteId: paper, opId: opId('restore') })).status, 200);
  assert.deepEqual((await list()).items[0].tags, ['板图', '蓝色']);
  assert.equal((await get('day')).data.notes[0].body, sheet(image));
});

test('照片墙 HTTP：按日期选代表图，再合并同图标签、组合筛选和翻页，按范围计数，保护多份来源', async t => {
  const { get, post, today, expectedOwnerId, root, base, bob } = await sketchApi(t);
  const old = '2006-01-01', mid = '2006-02-01', paper = noteId('wall-board');
  const upload = (assetId: string, workDate: string, suffix: string, noteId?: string, cookie?: string) =>
    post('asset/create', { assetId, workDate, noteId, opId: opId(assetId), mime: 'image/gif', name: '同名.gif',
      data: Buffer.from('GIF89a-' + suffix).toString('base64') }, cookie);
  const early = 'asset-early', board = 'asset-board', recent = 'asset-recent', other = 'asset-other';
  assert.equal((await upload(early, old, 'abc')).status, 200);
  assert.equal((await upload(other, mid, 'xyz')).status, 200);
  assert.equal((await upload(recent, today, 'abc')).status, 200);
  assert.equal((await upload(early, old, 'abc', undefined, bob)).status, 200);
  const content = { kind: 'sketch', v: 1, title: '灯塔', edges: [], strokes: [] };
  assert.equal((await post('create', { opId: opId('paper'), noteId: paper, workDate: old, formatVersion: 1,
    body: JSON.stringify({ ...content, shapes: [] }), placement: { color: '#ffffff' } })).status, 200);
  assert.equal((await upload(board, old, 'abc', paper)).status, 200);
  const image = { kind: 'image', id: 'pic', assetId: board, x: 20, y: 60, w: 100, h: 80 };
  assert.equal((await post('save', { noteId: paper, opId: opId('attach'), baseRev: 1, formatVersion: 1,
    body: JSON.stringify({ ...content, shapes: [image] }) })).status, 200);
  const all = async (args = '') => (await get('photos?scope=all' + args)).data;
  const wall = async (args = '') => (await get('photos?scope=wall' + args)).data;
  const items = (await all()).items;
  assert.equal(items.length, 4);
  assert.equal((await all()).scope, 'all');
  const tags: Record<string, string[]> = { [early]: ['旧图'], [other]: ['风景'], [board]: ['建筑'], [recent]: ['风景'] };
  assert.equal((await post('photos/tags', { expectedOwnerId, items: items.map((row: any) => ({
    id: row.assetId, date: row.workDate, rowVersion: row.rowVersion, noteId: row.noteId, tags: [], add: tags[row.assetId], remove: [],
  })) })).status, 200);
  const top = await wall('&limit=1');
  assert.deepEqual([top.scope, top.count, top.total, top.sourceCount, top.bytes, top.sourceBytes], ['wall', 2, 2, 4, 20, 40]);
  assert.equal(top.items[0].assetId, recent);
  assert.equal(top.items[0].copies, 3);
  assert.equal(top.items[0].protected, true);
  assert.deepEqual(top.items[0].tags, ['建筑', '旧图', '风景']);
  assert.ok(top.nextCursor);
  const next = await wall('&limit=1&cursor=' + top.nextCursor);
  assert.equal(next.items[0].assetId, other);
  assert.equal(next.items[0].protected, false);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(next.suggested, top.suggested);
  assert.deepEqual(next.tags, top.tags);
  assert.deepEqual(top.tags, [{ name: '风景', count: 2 }, { name: '建筑', count: 1 }, { name: '旧图', count: 1 }]);
  const filtered = await wall('&tag=建筑&tag=风景');
  assert.equal(filtered.total, 1);
  assert.equal(filtered.count, 2);
  assert.equal(filtered.items[0].assetId, recent);
  const span = await wall('&from=' + old + '&to=' + mid + '&limit=1');
  assert.equal(span.items[0].assetId, other);
  const second = await wall('&from=' + old + '&to=' + mid + '&cursor=' + span.nextCursor);
  assert.equal(second.items[0].workDate, old);
  assert.equal(second.items[0].copies, 2);
  assert.deepEqual(second.items[0].tags, ['建筑', '旧图']);
  const day = await wall('&date=' + today + '&tag=建筑');
  assert.deepEqual([day.date, day.count, day.total, day.tags], [today, 1, 0, [{ name: '风景', count: 1 }]]);
  assert.equal((await wall('&date=' + today)).items[0].protected, true);
  const wallRef = { scope: 'wall', expectedOwnerId, assetId: recent };
  assert.equal((await post('photos/purge', { ...wallRef, baseRow: 1 })).status, 409);
  assert.equal((await post('photos/tag', { ...wallRef, date: old, action: 'add', tag: '当天' })).status, 409);
  assert.equal((await post('photos/tag', { ...wallRef, assetId: board, date: old, action: 'add', tag: '当天' })).status, 200);
  assert.deepEqual((await all('&tag=当天')).items.map((item: any) => item.workDate), [old, old]);
  assert.equal((await post('photos/tag', { ...wallRef, action: 'add', tag: '项目' })).status, 200);
  assert.equal((await all('&tag=项目')).items.length, 3);
  assert.deepEqual((await call(base, bob, 'GET', '/api/notes/photos?scope=wall')).data.items[0].tags, []);
  assert.equal((await post('photos/tag', { ...wallRef, action: 'remove', tag: '建筑' })).status, 200);
  assert.deepEqual((await all('&tag=建筑')).items, []);
  assert.equal((await get('photos?scope=typo')).status, 400);
  assert.equal((await get('photos?scope=wall&date=2006-02-31')).status, 400);
  const file = join(root, 'data', 'note-assets', expectedOwnerId, recent + '.gif');
  await writeFile(file, Buffer.from('GIF89a-zzz'));
  assert.equal((await wall()).count, 3);
  await rm(file);
  assert.equal((await wall()).count, 3);
  assert.equal((await post('photos/purge', { ...wallRef, assetId: other, baseRow: 1 })).status, 200);
  assert.equal((await all()).items.length, 3);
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
    // CLI 预览只返回指定相纸。单独改标签不推进行版，过期预览仍须拒绝。
    const inspect = () => get('photos?metadata=1&date=' + workDate + '&assetId=' + assetId);
    const before = (await inspect()).data;
    assert.match(before.inspection, /^[a-f0-9]{64}$/);
    assert.equal(before.date, workDate);
    assert.deepEqual(before.items.map((item: any) => item.assetId), [assetId]);
    assert.equal((await get('photos?date=' + today + '&assetId=' + assetId)).status, 404);
    assert.equal((await get('photos?date=2006-02-31')).status, 400);
    const byDate = (await get('photos?date=' + workDate + '&tag=配色')).data;
    assert.deepEqual(byDate.items, before.items);
    assert.equal(byDate.inspection, undefined);
    const confirm = { ...purge, workDate, inspection: before.inspection };
    // 按手账日期含首尾，可跨页、叠加标签。历史相纸也能改签，不向其他账号暴露原图或摘要。
    const span = 'photos?from=' + workDate + '&to=' + today + '&tag=构图&limit=1';
    const page1 = (await get(span)).data;
    assert.deepEqual([page1.from, page1.to, page1.items[0].assetId], [workDate, today, current.assetId]);
    assert.deepEqual((await get(span + '&cursor=' + page1.nextCursor)).data.items, before.items);
    for (const args of ['from=' + today, 'to=' + today, 'from=' + today + '&to=' + workDate,
      'from=2006-02-31&to=' + today, 'from=' + workDate + '&to=' + today + '&date=' + today]) {
      assert.equal((await get('photos?' + args)).status, 400);
    }
    const image = 'photos/image?expectedOwnerId=' + ownerId + '&id=' + assetId + '&date=' + workDate + '&rowVersion=1&digest=1';
    assert.match((await get(image)).data.digest, /^[a-f0-9]{64}$/);
    assert.equal((await call(base, bob, 'GET', '/api/notes/' + image)).status, 401);
    assert.equal((await get(image.replace('rowVersion=1', 'rowVersion=2'))).status, 409);
    const firstRef = { id: assetId, date: workDate, rowVersion: 1, tags: ['构图', '配色'] };
    const keep = { id: current.assetId, date: today, rowVersion: 1, tags: ['构图'] };
    const change = { ...firstRef, add: ['参考', '雨天'], remove: ['配色'] };
    const batch = (items: unknown[]) => post('photos/tags', { expectedOwnerId: ownerId, items });
    assert.equal((await batch([change, { ...keep, tags: [], add: ['冲突'], remove: [] }])).status, 409);
    assert.equal((await batch([change, change])).status, 409);
    assert.equal((await batch([{ ...change, add: ['配色'] }])).status, 400);
    assert.equal((await batch([{ ...change, remove: [''] }])).status, 400);
    assert.deepEqual((await inspect()).data.items, before.items);
    assert.deepEqual((await batch([change])).data.photos[0].tags, ['参考', '构图', '雨天']);
    assert.equal((await batch([change])).status, 409);
    assert.equal((await batch([{ ...firstRef, tags: ['参考', '构图', '雨天'], add: ['配色'], remove: ['参考', '雨天'] }])).status, 200);
    const clean = (saved: unknown) => post('photos/purge-duplicate', { ...confirm, keep: saved });
    for (const invalid of [undefined, firstRef, { ...keep, tags: [] }, { ...keep, rowVersion: 2 }])
      assert.equal((await clean(invalid)).status, 409);
    const keeper = join(root, 'data', 'note-assets', ownerId, current.assetId + '.gif');
    await writeFile(keeper, Buffer.from('GIF89a-xxxx'));
    assert.equal((await clean(keep)).status, 409, '保留件同名同大小但内容变了');
    assert.deepEqual(await readFile(path), bytes);
    await writeFile(keeper, bytes);
    assert.equal((await post('photos/purge-confirmed', purge)).status, 400);
    assert.equal((await post('photos/purge-confirmed', { ...confirm, expectedOwnerId: undefined })).status, 400);
    assert.equal((await post('photos/purge-confirmed', { ...confirm, workDate: today })).status, 400);
    assert.equal((await post('photos/purge-confirmed', { ...confirm, expectedOwnerId: 'other' })).status, 401);
    assert.equal((await get('photos?tag=未知')).data.total, 0);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await post('photos/tag', { ...tag, action: 'remove' })).data.tags, ['配色']);
    }
    assert.equal((await post('photos/purge-confirmed', confirm)).status, 409);
    assert.deepEqual(await readFile(path), bytes);

    const hide = { assetId, opId: opId('hide') };
    const restore = { assetId, opId: opId('restore') };
    assert.equal((await post('asset/delete', hide)).status, 200);
    assert.equal((await get('photos')).data.count, 1);
    assert.equal((await post('photos/purge', { ...purge, baseRow: 2 })).status, 404);
    assert.equal((await post('asset/restore', restore)).status, 200);
    assert.equal((await get('photos?tag=配色')).data.total, 1);
    assert.equal((await post('photos/purge', purge)).status, 409);
    const marker = { assetId, workDate, rowVersion: 4, purged: true };
    const inspection = (await inspect()).data.inspection;
    assert.equal((await post('photos/purge-confirmed', { ...confirm, inspection })).status, 409);
    assert.deepEqual((await post('photos/purge-confirmed', { ...confirm, inspection, baseRow: 3 })).data, { ok: true, ...marker });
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
    const blank = { ...original, assetId: 'photo-history-blank', labelText: '  ', opId: opId('blank') };
    assert.equal((await post('asset/create', blank)).status, 200);
    const fill = { id: blank.assetId, date: workDate, rowVersion: 1, tags: [], add: ['海边'], remove: [], caption: '海边的小屋' };
    const organize = (items: unknown[]) => post('photos/organize', { expectedOwnerId: ownerId, items });
    assert.equal((await post('photos/organize', { expectedOwnerId: 'other', items: [fill] })).status, 401);
    assert.equal((await batch([fill])).status, 400);
    for (const caption of ['', '　', '<b>', '换\n行', '字'.repeat(501), true]) {
      assert.equal((await organize([{ ...fill, caption }])).status, 400);
    }
    assert.equal((await organize([fill, { ...keep, add: [], remove: [], caption: '不能覆盖' }])).status, 409);
    const again = async () => (await get('photos?date=' + workDate)).data.items[0];
    const unchanged = await again();
    assert.deepEqual(unchanged.tags, []);
    assert.equal(unchanged.labelText, '  ');
    assert.equal((await organize([fill])).status, 200);
    const filled = await again();
    assert.deepEqual(filled, { ...unchanged, tags: ['海边'], labelText: fill.caption, rowVersion: 2 });
    assert.equal((await organize([fill])).status, 409);
    assert.equal((await organize([{ ...fill, rowVersion: 2, tags: ['海边'], caption: '换一句' }])).status, 409);
    assert.equal((await get('day?date=' + workDate)).data.assets[0].placement.labelText, fill.caption);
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
