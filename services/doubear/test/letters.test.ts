import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DouBearStore } from '../src/store.ts';
import { LetterStore, compareLetterNumbers, cleanLetter, letterAdvice } from '../src/letters.ts';

const SERVICE = resolve(import.meta.dirname, '..');
const REPO = resolve(SERVICE, '..', '..');

const LETTER = {
  number: '0.2.0',
  series: '纸会回信',
  title: '熊开始写信了',
  opening: '以后有什么新变化，熊会写信告诉你。',
  changes: ['左上角的小信封里，攒着熊写的每一封信', '每天的整理像一页纪要', '整理卡上能「再理一次」'],
};

async function tempStore(now?: () => Date) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-letters-'));
  const db = new DouBearStore(root);
  return { root, db, letters: new LetterStore(db.db, { timezone: 'Asia/Singapore', now }) };
}

test('来信：编号、长度、寄出必填都在一处校验；建议只提醒不拦', () => {
  assert.throws(() => cleanLetter({ number: '0.2' }), /三段数字/);
  assert.throws(() => cleanLetter({ number: 'v0.2.0' }), /三段数字/);
  assert.equal(cleanLetter({ number: ' 0.02.1 ' }).number, '0.2.1');
  assert.equal(cleanLetter({ number: '0.2.1' }).major, '0.2');
  assert.throws(() => cleanLetter({ number: '0.2.0', title: '很'.repeat(25) }), /标题太长/);
  assert.throws(() => cleanLetter({ number: '0.2.0', changes: Array(7).fill('一条') }), /最多 6 条/);
  assert.throws(() => cleanLetter({ number: '0.2.0', series: '纸会回信', title: '标题' }, { forSend: true }), /至少写一条变化/);
  // 空行去掉，多余空白压成一个。
  assert.deepEqual(cleanLetter({ number: '0.2.0', changes: ['  第一条  ', '', '第\n二条'] }).changes, ['第一条', '第 二条']);
  assert.deepEqual(letterAdvice(LETTER), []);
  assert.deepEqual(letterAdvice({ ...LETTER, changes: ['只有一条'] }), ['变化建议写 3 到 5 条']);
  assert.ok(letterAdvice({ ...LETTER, title: '一二三四五六七八九十一二三' }).includes('标题建议 12 字以内'));
  // 从新到旧：0.10.0 在 0.9.9 前。
  assert.deepEqual(['0.1.0', '0.10.0', '0.2.1', '0.9.9', '0.2.0'].sort(compareLetterNumbers), ['0.10.0', '0.9.9', '0.2.1', '0.2.0', '0.1.0']);
});

test('来信：存草稿、寄出、改错字、收回、只删草稿；草稿不给用户看', async () => {
  let clock = new Date('2026-11-18T03:00:00Z');
  const { root, db, letters } = await tempStore(() => clock);
  try {
    const draft = letters.save(LETTER);
    assert.equal(draft.status, 'draft');
    assert.equal(draft.sentAt, null);
    assert.deepEqual(letters.forReader(), [], '正式读法看不到草稿');
    const preview = letters.forReader({ drafts: true });
    assert.equal(preview.length, 1);
    assert.equal(preview[0].draft, true);
    assert.equal(preview[0].key, '0.2.0@draft');

    // 编号唯一；同一大版本共用系列名，没写就沿用。
    assert.throws(() => letters.save({ ...LETTER }), /已经有一封/);
    assert.throws(() => letters.save({ ...LETTER, number: '0.2.1', series: '别的名字' }), /同一大版本/);
    const second = letters.save({ number: '0.2.1', title: '第二封' });
    assert.equal(second.series, '纸会回信');
    letters.save({ number: '0.1.0', series: '新的开始', title: '熊来了', changes: ['一', '二', '三'] });
    assert.deepEqual(letters.list().map(row => row.number), ['0.2.1', '0.2.0', '0.1.0']);

    assert.throws(() => letters.send(second.id), /至少写一条变化/);
    const sent = letters.send(draft.id);
    assert.equal(sent.status, 'sent');
    assert.equal(sent.sentAt, clock.toISOString());
    const reader = letters.forReader();
    assert.deepEqual(reader.map(row => row.number), ['0.2.0']);
    assert.equal(reader[0].date, '2026-11-18');
    assert.equal(reader[0].draft, undefined);
    assert.equal(reader[0].key, `0.2.0@${clock.toISOString()}`);

    // 寄出的可以改错字，仍是寄出、寄出时间不变；寄出的不能直接删。
    clock = new Date('2026-11-19T03:00:00Z');
    const fixed = letters.save({ ...LETTER, id: sent.id, title: '熊开始写信啦' });
    assert.equal(fixed.status, 'sent');
    assert.equal(fixed.sentAt, sent.sentAt);
    assert.throws(() => letters.save({ ...LETTER, id: sent.id, changes: [] }), /至少写一条变化/);
    assert.throws(() => letters.removeDraft(sent.id), /先收回/);

    // 收回：用户那边就没了；再寄出算一封新到的信（key 变了，封蜡会再亮）。
    letters.recall(sent.id);
    assert.deepEqual(letters.forReader(), []);
    const again = letters.send(sent.id);
    assert.notEqual(letters.forReader()[0].key, reader[0].key);
    assert.equal(again.sentAt, clock.toISOString());

    letters.removeDraft(second.id);
    assert.equal(letters.get(second.id), null);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function startHost(root: string, extra: Record<string, string> = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE,
    env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: '600000', DOUBEAR_LETTER_DRAFTS: '', ...extra },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const started = Date.now();
  while (Date.now() - started < 20000) {
    try { if ((await fetch(`${base}/api/auth/status`)).ok) break; } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  const call = async (method: string, path: string, cookie: string | null, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const cookieOut = res.headers.get('set-cookie')?.split(';')[0] ?? null;
    return { status: res.status, data: await res.json().catch(() => null) as any, cookie: cookieOut };
  };
  const stop = async () => {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  };
  return { call, stop };
}

test('来信接口：登录用户只读已寄出；管理页存草稿、寄出、收回、删草稿；检核主机带上草稿', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-letters-http-'));
  let host = await startHost(root);
  try {
    let r = await host.call('GET', '/api/letters', null);
    assert.equal(r.status, 401, '没登录读不到');
    r = await host.call('POST', '/api/auth/register', null, { name: '读信的人', password: 'test-1234' });
    const user = r.cookie!;
    r = await host.call('POST', '/api/admin/letters/save', null, LETTER);
    assert.equal(r.status, 401, '管理接口要先登录');
    r = await host.call('POST', '/api/admin/setup', null, { password: 'admin-pw' });
    const admin = r.cookie!;

    r = await host.call('POST', '/api/admin/letters/save', admin, { number: '0.2', title: '错的' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /三段数字/);
    r = await host.call('POST', '/api/admin/letters/save', admin, LETTER);
    assert.equal(r.status, 200);
    const id = r.data.letter.id;
    assert.equal(r.data.letter.status, 'draft');
    assert.deepEqual(r.data.letter.advice, []);
    r = await host.call('GET', '/api/letters', user);
    assert.deepEqual(r.data.letters, [], '正式主机不给用户看草稿');

    r = await host.call('POST', '/api/admin/letters/send', admin, { ...LETTER, id, title: '熊开始写信啦' });
    assert.equal(r.data.letter.status, 'sent');
    r = await host.call('GET', '/api/letters', user);
    assert.equal(r.data.letters.length, 1);
    assert.equal(r.data.letters[0].title, '熊开始写信啦');
    assert.deepEqual(r.data.letters[0].changes, LETTER.changes);
    assert.equal(r.data.letters[0].draft, undefined);

    r = await host.call('POST', '/api/admin/letters/delete', admin, { id });
    assert.equal(r.status, 409, '寄出的不能直接删');
    r = await host.call('POST', '/api/admin/letters/recall', admin, { id });
    assert.equal(r.data.letter.status, 'draft');
    r = await host.call('GET', '/api/letters', user);
    assert.deepEqual(r.data.letters, []);

    // 没存过的表单直接寄出：先存后寄。
    r = await host.call('POST', '/api/admin/letters/send', admin, { ...LETTER, number: '0.1.0', series: '新的开始', title: '熊来了' });
    assert.equal(r.data.letter.status, 'sent');
    r = await host.call('GET', '/api/admin/letters', admin);
    assert.deepEqual(r.data.items.map((row: any) => `${row.number}:${row.status}`), ['0.2.0:draft', '0.1.0:sent']);

    // 检核主机：同一份库，读接口带上草稿并标明。
    await host.stop();
    host = await startHost(root, { DOUBEAR_LETTER_DRAFTS: '1' });
    r = await host.call('GET', '/api/letters', user);
    assert.deepEqual(r.data.letters.map((row: any) => [row.number, row.draft === true]), [['0.2.0', true], ['0.1.0', false]]);

    r = await host.call('POST', '/api/admin/login', null, { password: 'admin-pw' });
    r = await host.call('POST', '/api/admin/letters/delete', r.cookie, { id });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.items.map((row: any) => row.number), ['0.1.0']);
  } finally {
    await host.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('本机寄信脚本：默认写草稿，显式 --send 才寄出；寄出的要先收回才能改', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-letters-script-'));
  new DouBearStore(root).close();
  const run = (...args: string[]) => spawnSync(process.execPath, [join(REPO, 'scripts', 'letter.mjs'), ...args], {
    cwd: REPO, env: { ...process.env, DOUBEAR_ROOT: root }, encoding: 'utf8',
  });
  const check = () => {
    const db = new DouBearStore(root);
    try { return new LetterStore(db.db).list(); } finally { db.close(); }
  };
  try {
    const file = join(root, 'letter.json');
    await writeFile(file, '﻿' + JSON.stringify(LETTER), 'utf8');
    let r = run('draft', file);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /写好草稿/);
    assert.deepEqual(check().map(row => [row.number, row.status]), [['0.2.0', 'draft']]);

    r = run('draft', '--number', '0.1.0', '--series', '新的开始', '--title', '熊来了', '--opening', '从今天起。',
      '--change', '一', '--change', '二', '--change', '三', '--send');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /寄出了/);
    assert.equal(check().find(row => row.number === '0.1.0')?.status, 'sent');

    r = run('draft', '--number', '0.1.0', '--title', '改一下');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /已经寄出了/);

    assert.equal(run('send', '0.2.0').status, 0);
    assert.equal(run('recall', '0.1.0').status, 0);
    assert.deepEqual(check().map(row => [row.number, row.status]), [['0.2.0', 'sent'], ['0.1.0', 'draft']]);

    r = run('list');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /0\.2\.0 · 纸会回信 ·「熊开始写信了」 已寄出/);

    r = run('draft', '--number', 'x');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /三段数字/);

    // 找不到主机库就停下，不在别处新建一份。
    const empty = await mkdtemp(join(tmpdir(), 'doubear-letters-empty-'));
    r = spawnSync(process.execPath, [join(REPO, 'scripts', 'letter.mjs'), 'list'], { cwd: REPO, env: { ...process.env, DOUBEAR_ROOT: empty }, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /没找到主机库/);
    await rm(empty, { recursive: true, force: true });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
