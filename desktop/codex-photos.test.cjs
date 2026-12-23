const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { codexPreview } = require('./pen-photo-scan.cjs');

// 一张公开的测试色块，加上不能被传到模型的文本块。真实文件和会话完全不参与。
function example() {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const text = Buffer.from('tEXtCreation Time\0' + '2025-07-02');
  const chunk = Buffer.alloc(text.length + 8);
  chunk.writeUInt32BE(text.length - 4);
  text.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(text), chunk.length - 4);
  return Buffer.concat([image.subarray(0, 33), chunk, image.subarray(33)]);
}

function pixels() {
  return {
    createFromBuffer(bytes) {
      return { isEmpty: () => false, getSize: () => ({ width: 1024, height: 512 }),
        resize(size) {
          assert.equal(size.width, 448);
          assert.equal(size.height, 224);
          return { toBitmap: () => Buffer.alloc(size.width * size.height * 4, bytes[0] === 255 ? 43 : 42) };
        } };
    },
    createFromBitmap(data, size) {
      assert.deepEqual(size, { width: 448, height: 224 });
      assert.ok(!data.includes('Creation Time'));
      return { toJPEG: () => Buffer.from([255, 216, data[0], 255, 217]) };
    },
  };
}

test('缩略图只用重新编码的像素，解码失败没有原图回退', () => {
  assert.equal(codexPreview(pixels(), example()).length, 5);
  assert.equal(codexPreview(pixels(), Buffer.from('not a photo')), null);
  assert.throws(() => codexPreview({ createFromBuffer: () => null }, example()));
});

test('真实单机子进程和缩略图管道：隔离 Codex 源、模拟订阅、按日期和标签上墙，重启不重复', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-photos-test-'));
  const home = path.join(root, 'codex');
  const dir = path.join(home, 'generated_images', randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const original = path.join(dir, 'exec-' + randomUUID() + '.png');
  const input = example();
  fs.writeFileSync(original, input);
  const before = fs.statSync(original);
  const session = path.join(root, '.gemini', 'antigravity', 'brain', randomUUID());
  fs.mkdirSync(session, { recursive: true });
  const stamp = new Date(2025, 6, 3, 12).getTime();
  const generated = path.join(session, 'garden_art_' + stamp + '.jpg');
  // 带有注释的 JPEG 头，只供测试替身解码。缩略图必须重新编码，不能携带注释。
  const jpg = Buffer.concat([
    Buffer.from('ffd8fffe0022', 'hex'), Buffer.alloc(32, 65),
    Buffer.from('ffc0000b080001000101011100ffda0008010100003f003fffd9', 'hex'),
  ]);
  fs.writeFileSync(generated, jpg);
  fs.utimesSync(generated, stamp / 1000, stamp / 1000);
  // 仅在测试子进程拦住所有外网请求。运行真实主机和 IPC，但不读取线上账号。
  const mock = async () => {
    if ((await import('node:os')).homedir() !== process.env.HOME) throw Error('测试目录未隔离');
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/remains_percent')) return Response.json({
        base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
          current_interval_used_percent: '1%', current_interval_total_percent: '100%',
          current_weekly_used_percent: '1%', current_weekly_total_percent: '100%' }] });
      const body = JSON.parse(init.body);
      const content = body.messages[0].content;
      if (!String(url).endsWith('/chat/completions') || content.length !== 2 ||
          !['data:image/jpeg;base64,/9gq/9k=', 'data:image/jpeg;base64,/9gr/9k='].includes(content[1].image_url.url))
        throw Error('缩略图不符');
      return Response.json({ choices: [{ message: { content: '[{"n":1,"keep":true,"tags":["色块"]}]' } }] });
    };
  };
  const child = require('node:child_process');
  const spawn = child.spawn;
  t.mock.method(child, 'spawn', (exe, args, opts) => spawn(exe, [
    '--import', 'data:text/javascript,' + encodeURIComponent('await (' + mock.toString() + ')()'), ...args,
  ], { ...opts, env: { ...opts.env, CODEX_HOME: home, HOME: root, USERPROFILE: root,
    DOUBEAR_TICK_MS: '100', DOUBEAR_AUTO_BACKUP: '0' } }));
  const { startSolo } = require('./public-edition.cjs');
  const launch = () => startSolo({ runtime: process.execPath, root: path.join(root, 'host'),
    nativeImage: pixels(), base: path.resolve(__dirname, '..') });
  let host;
  t.after(async () => {
    await host?.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  host = await launch();
  const read = async suffix => {
    const result = await host.fetch(host.url + suffix);
    assert.equal(result.status, 200);
    return result.json();
  };
  const settings = '/api/admin/settings';
  const list = '/api/notes/photos?date=2025-07-02&tag=Codex';
  assert.equal((await read(settings)).codexPhotos, false);
  assert.deepEqual((await read(list)).items, []);
  const response = await host.fetch(host.url + '/api/admin/personal-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1',
      model: 'MiniMax-M3.1-Flash', apiKey: 'sk-cp-' + 'fixture', codexPhotos: true }),
  });
  assert.equal(response.status, 200);
  for (let i = 0; i < 60 && !(await read(settings)).codexProgress.archived; i++) {
    await new Promise(done => setTimeout(done, 100));
  }
  const progress = (await read(settings)).codexProgress;
  assert.equal(progress.archived, 1, JSON.stringify(progress));
  const [photo] = (await read(list)).items;
  assert.deepEqual(photo.tags, ['Codex', '色块']);
  assert.deepEqual((await read('/api/notes/day?date=2025-07-02')).assets, []);
  const saved = await host.fetch(host.url + '/api/notes/asset?id=' + photo.assetId);
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), input);
  await host.stop();
  host = await launch();
  assert.equal((await read(list)).items.length, 1);
  const archive = '/api/admin/photo-archive';
  assert.equal((await read(archive)).antigravityPhotos, false);
  const on = await host.fetch(host.url + archive, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ antigravityPhotos: true }),
  });
  assert.equal(on.status, 200);
  const receipt = await on.json();
  assert.ok(receipt.codexPhotos && receipt.antigravityPhotos);
  assert.ok(!('gateway' in receipt));
  for (let i = 0; i < 60 && (await read(archive)).codexProgress.archived < 2; i++) {
    await new Promise(done => setTimeout(done, 100));
  }
  assert.deepEqual((await read(archive)).codexProgress, { state: 'idle', archived: 2, skipped: 0, pending: 0 });
  const [second] = (await read('/api/notes/photos?date=2025-07-03&tag=Antigravity')).items;
  assert.deepEqual(second.tags, ['Antigravity', '色块']);
  const copy = await host.fetch(host.url + '/api/notes/asset?id=' + second.assetId);
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), jpg);
  assert.deepEqual(fs.readFileSync(generated), jpg);
  assert.equal(fs.statSync(generated).mtimeMs, stamp);
  assert.deepEqual(fs.readFileSync(original), input);
  assert.equal(fs.statSync(original).mtimeMs, before.mtimeMs);
});
