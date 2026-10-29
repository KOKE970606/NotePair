import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SERVICE = resolve(import.meta.dirname, '..');

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function waitReady(base: string, timeout = 15000): Promise<void> {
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

async function postDay(base: string, cookie: string, date: string, text: string, marks: unknown) {
  const res = await fetch(`${base}/api/day`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ date, text, marks }),
  });
  assert.equal(res.status, 200);
}

test('原文只读接口：按用户鉴权、格式一致、无写入副作用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-history-text-'));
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
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    await waitReady(base);
    const alice = await register(base, 'alice');
    const bob = await register(base, 'bob');
    const date = '2026-10-20';
    const aliceText = '今天上午写了原文。\n\n第二段保留空行。\n☑ 已完成的一项';
    const marks = { v: 1, hl: { 0: [[0, 2]] } };
    await postDay(base, alice, date, aliceText, marks);
    await postDay(base, bob, date, 'bob 同一天的原稿。', null);

    const before = await (
      await fetch(`${base}/api/day?date=${date}`, { headers: { Cookie: alice } })
    ).json();

    const res = await fetch(`${base}/api/history/text?date=${date}`, { headers: { Cookie: alice } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.date, date);
    assert.equal(data.hasDoc, true);
    assert.equal(data.text, aliceText);
    assert.deepEqual(data.marks, marks);

    // 同一天另一个用户读到自己的稿子，不串用户。
    const bobRes = await fetch(`${base}/api/history/text?date=${date}`, { headers: { Cookie: bob } });
    assert.equal(bobRes.status, 200);
    const bobData = await bobRes.json();
    assert.equal(bobData.text, 'bob 同一天的原稿。');
    assert.notEqual(bobData.text, aliceText);

    // alice 读一个只有 bob 有稿子的日期：看不到别人的内容。
    await postDay(base, bob, '2026-10-19', 'bob 另一天。', null);
    const other = await (
      await fetch(`${base}/api/history/text?date=2026-10-19`, { headers: { Cookie: alice } })
    ).json();
    assert.equal(other.hasDoc, false);
    assert.equal(other.text, '');

    // 空原稿与没有这一天的文档分开处理。
    await postDay(base, alice, '2026-10-18', '', null);
    const empty = await (
      await fetch(`${base}/api/history/text?date=2026-10-18`, { headers: { Cookie: alice } })
    ).json();
    assert.equal(empty.hasDoc, true);
    assert.equal(empty.text, '');
    const absent = await (
      await fetch(`${base}/api/history/text?date=2024-01-01`, { headers: { Cookie: alice } })
    ).json();
    assert.equal(absent.hasDoc, false);

    // 未登录、非法日期。
    assert.equal((await fetch(`${base}/api/history/text?date=${date}`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/history/text?date=2026-13-99`, { headers: { Cookie: alice } })).status,
      400,
    );

    // 读取前后原稿、相位、卡片状态都不变，也没有新建文档。
    const after = await (
      await fetch(`${base}/api/day?date=${date}`, { headers: { Cookie: alice } })
    ).json();
    assert.equal(after.draft, before.draft);
    assert.equal(after.phase, before.phase);
    assert.equal(after.hasCard, before.hasCard);
    assert.equal(after.marks?.hl?.[0]?.[0]?.[1], 2);

    const noDoc = await (
      await fetch(`${base}/api/day?date=2024-01-01`, { headers: { Cookie: alice } })
    ).json();
    assert.equal(noDoc.phase, null);
    assert.equal(noDoc.draft, '');
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
    await rm(root, { recursive: true, force: true });
  }
});
