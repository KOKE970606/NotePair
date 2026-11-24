import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { adminAccess, adminAllowed, isLocalNetwork, isLoopback } from '../src/net.ts';

const SERVICE = resolve(import.meta.dirname, '..');

test('管理页的地址判断：本机、局域网放行，公网不放行', () => {
  for (const a of ['127.0.0.1', '127.8.0.2', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(a), true, a);
  for (const a of ['192.168.1.5', '::ffff:192.168.1.5', '10.0.0.8', '172.16.0.1', '172.31.255.255', '169.254.3.4', 'fe80::1%12', 'fd12:3456::1']) {
    assert.equal(isLoopback(a), false, a);
    assert.equal(isLocalNetwork(a), true, a);
  }
  for (const a of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '11.0.0.1', '2001:db8::1', '::ffff:1.2.3.4', '', 'abc', '1.2.3.999']) {
    assert.equal(isLocalNetwork(a), false, a);
  }
  assert.equal(adminAccess(undefined), 'lan');
  assert.equal(adminAccess('local'), 'local');
  assert.equal(adminAccess('随便写'), 'lan', '写错了按默认的局域网');
  assert.equal(adminAllowed('192.168.1.5', 'lan'), true);
  assert.equal(adminAllowed('192.168.1.5', 'local'), false);
  assert.equal(adminAllowed('127.0.0.1', 'local'), true);
  assert.equal(adminAllowed('8.8.8.8', 'lan'), false);
  assert.equal(adminAllowed(undefined, 'lan'), false);
});

/** 本机的一个局域网 IPv4；没有网卡就跳过真连那一段。 */
function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) if (nic.family === 'IPv4' && !nic.internal && isLocalNetwork(nic.address)) return nic.address;
  }
  return null;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function startHost(root: string, access: string) {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE,
    env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: '0.0.0.0', DOUBEAR_TICK_MS: '600000', DOUBEAR_ADMIN_ACCESS: access },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const started = Date.now();
  while (Date.now() - started < 20000) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/auth/status`)).ok) break; } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { port, stop: async () => { child.kill(); await new Promise((r) => child.once('exit', r)); } };
}

test('管理页真连：只许本机时，从局域网地址打开是 404；默认局域网能打开；登录页照常', async (t) => {
  const lan = lanAddress();
  if (!lan) { t.skip('这台电脑没有局域网地址'); return; }
  const root = await mkdtemp(join(tmpdir(), 'doubear-net-'));
  try {
    const local = await startHost(root, 'local');
    try {
      assert.equal((await fetch(`http://127.0.0.1:${local.port}/admin`)).status, 200, '本机能开');
      assert.equal((await fetch(`http://127.0.0.1:${local.port}/api/admin/status`)).status, 200);
      assert.equal((await fetch(`http://${lan}:${local.port}/admin`)).status, 404, '局域网地址打不开');
      assert.equal((await fetch(`http://${lan}:${local.port}/api/admin/status`)).status, 404);
      assert.equal((await fetch(`http://${lan}:${local.port}/web/admin.html`)).status, 404, '换个路径也不行');
      assert.equal((await fetch(`http://${lan}:${local.port}/api/auth/status`)).status, 200, '登录页和便利贴接口照常');
    } finally { await local.stop(); }
    const lanHost = await startHost(root, '');
    try {
      assert.equal((await fetch(`http://${lan}:${lanHost.port}/admin`)).status, 200, '默认局域网能开');
      assert.equal((await fetch(`http://${lan}:${lanHost.port}/api/admin/status`)).status, 200);
    } finally { await lanHost.stop(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
