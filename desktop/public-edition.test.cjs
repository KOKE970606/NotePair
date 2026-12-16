const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startSolo, hostAddress } = require('./public-edition.cjs');

test('自部署只接受主机根地址，不把账号或查询参数带在地址里', () => {
  assert.equal(hostAddress(' http://127.0.0.1:16831/ '), 'http://127.0.0.1:16831');
  assert.equal(hostAddress('https://example.com/'), 'https://example.com');
  for (const bad of ['file:///x', 'http://user:pw@example.com', 'http://example.com/admin', 'https://example.com?k=1', '随便写']) {
    assert.equal(hostAddress(bad), null);
  }
});

test('单机版独立启动、拒绝外部访问、无注册写入，重开保留账号和记录，退出关闭服务', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-solo-'));
  const launch = () => startSolo({ runtime: process.execPath, root, base: path.resolve(__dirname, '..') });
  let one = await launch();
  t.after(async () => {
    await one.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const read = async p => {
    const r = await one.fetch(one.url + p);
    assert.equal(r.status, 200);
    return r.json();
  };
  for (const p of ['/api/notes/status', '/admin', '/api/admin/settings']) {
    assert.equal((await fetch(one.url + p)).status, 404);
  }
  assert.throws(() => one.fetch('https://example.com'), /断开/);
  assert.equal((await one.fetch(one.url + '/api/auth/register', { method: 'POST' })).status, 404);
  assert.equal((await read('/api/admin/status')).solo, true);
  assert.equal((await read('/api/admin/settings')).gateway.hasKey, false);
  const configure = body => one.fetch(one.url + '/api/admin/personal-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const gateway = { provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'example' };
  const configured = await configure({ ...gateway, apiKey: 'example-test-only' });
  assert.equal(configured.status, 200);
  const config = await configured.json();
  assert.equal(JSON.stringify(config).includes('example-test-only'), false);
  assert.ok(config.modules.flatMap(m => m.calls).every(c => c.configured && c.model.model === 'example'));
  assert.equal((await configure({ ...gateway, model: 'example2', apiKey: '' })).status, 200);
  assert.equal((await configure({ ...gateway, baseUrl: 'https://other.invalid/v1', apiKey: '' })).status, 400);
  assert.equal((await read('/api/admin/settings')).gateway.baseUrl, gateway.baseUrl);
  assert.equal((await configure({ provider: '' })).status, 200);
  assert.equal((await read('/api/admin/settings')).gateway.hasKey, false);
  const { user, today } = await read('/api/notes/status');
  assert.equal(user.name, '我的手账');
  const result = await one.fetch(one.url + '/api/notes/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId: 'op-test-solo', noteId: 'note-test-solo', workDate: today,
      body: '收拾桌面', formatVersion: 1, placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 } }),
  });
  assert.equal(result.status, 200);
  await one.stop();
  await assert.rejects(fetch(one.url + '/api/version'));
  one = await launch();
  assert.equal((await read('/api/notes/status')).user.id, user.id);
  const day = await read('/api/notes/day?date=' + today);
  assert.equal(day.notes[0].body, '收拾桌面');
  assert.ok(fs.existsSync(path.join(root, 'data', 'doubear.sqlite')));
});
