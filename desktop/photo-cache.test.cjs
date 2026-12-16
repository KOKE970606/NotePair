const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PhotoCache } = require('./photo-cache.cjs');

function cacheSetup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-thumbs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resized = [];
  const nativeImage = {
    createFromBuffer: data => ({
      isEmpty: () => !data.length,
      getSize: () => ({ width: data[0] * 10, height: data[1] * 10 }),
      resize(size) { resized.push(size); return this; },
      toJPEG: () => Buffer.from([255, 216, ...data, 255, 217]),
    }),
  };
  const open = (host = 'a') => new PhotoCache({ root, host, nativeImage, maxBytes: 12 });
  const get = (cache, owner, id, fetch) => cache.get(owner, id, fetch, () => true);
  const file = (width, height) => ({ mime: 'image/jpeg', data: Buffer.from([width, height]) });
  return { root, open, resized, get, file };
}

test('照片墙缩图按长边等比缩小，不放大小图；重开复用，换主机和账号不串图', async t => {
  const { open, get, file, resized } = cacheSetup(t);
  const cache = open();
  const first = await get(cache, 'alice', 'photo1', () => file(100, 80));
  const again = open();
  assert.equal(await get(again, 'alice', 'photo1', () => assert.fail('不应再取原图')), first);
  assert.notEqual(await get(again, 'bob', 'photo1', () => file(50, 60)), first);
  assert.notEqual(await get(open('b'), 'alice', 'photo1', () => file(20, 30)), first);
  assert.deepEqual(resized, [{ width: 480 }, { height: 480 }]);
});

test('缩图容量有总上限，优先淘汰久未看过的图，坏缓存重建，不碰其他文件', async t => {
  const { open, get, file } = cacheSetup(t);
  const cache = open();
  const read = id => get(cache, 'alice', id, () => file(80, 90));
  await read('1');
  const other = path.join(cache.dir, 'other.txt');
  fs.writeFileSync(other, '留着');
  await read('2');
  await read('1');
  await read('3');
  const image = id => path.join(cache.dir, cache.key('alice', id));
  assert.equal(fs.existsSync(image('2')), false);
  assert.equal(fs.existsSync(image('1')), true);
  fs.writeFileSync(image('3'), '损坏');
  assert.match(await read('3'), /^data:image\/jpeg;base64,/);
  assert.equal(cache.bytes, 12);
  assert.equal(fs.readFileSync(other, 'utf8'), '留着');
  assert.equal(fs.readdirSync(cache.dir).filter(name => name.endsWith('.thumb')).length, 2);
});

test('同图并发只读一次原图，删除后迟到响应不会产生缩图或返回数据', async t => {
  const { open, get, file } = cacheSetup(t);
  const cache = open();
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const fetching = get(cache, 'alice', 'photo1', () => { started.resolve(); return finish.promise; });
  const duplicate = get(cache, 'alice', 'photo1', () => assert.fail('重复读取'));
  await started.promise;
  await cache.remove('alice', 'photo1');
  finish.resolve(file(60, 50));
  assert.deepEqual(await Promise.all([fetching, duplicate]), ['', '']);
  assert.deepEqual(fs.readdirSync(cache.dir), []);
});
