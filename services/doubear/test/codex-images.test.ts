import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { listCodexImages, photoDay } from '../src/codex-images.ts';

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// 只在临时目录内组装单像素 PNG 和 EXIF，不触碰真实 Codex 文件。
function png(metadata?: Buffer, width = 1, height = 1) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    ...(metadata ? [chunk('eXIf', metadata)] : []),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 255, 255]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function exif(value: string, order: 'LE' | 'BE', tag = 0x9003) {
  const data = Buffer.alloc(64);
  data.write(order === 'LE' ? 'II' : 'MM');
  data[`writeUInt16${order}`](42, 2);
  data[`writeUInt32${order}`](8, 4);
  data[`writeUInt16${order}`](1, 8);
  data[`writeUInt16${order}`](0x8769, 10);
  data[`writeUInt16${order}`](4, 12);
  data[`writeUInt32${order}`](1, 14);
  data[`writeUInt32${order}`](26, 18);
  data[`writeUInt16${order}`](1, 26);
  data[`writeUInt16${order}`](tag, 28);
  data[`writeUInt16${order}`](2, 30);
  data[`writeUInt32${order}`](20, 32);
  data[`writeUInt32${order}`](44, 36);
  data.write(value, 44);
  return data;
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'doubear-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'generated_images'), dir = join(root, randomUUID());
  await mkdir(dir, { recursive: true });
  return { home, root, dir, file: join(dir, `exec-${randomUUID()}.png`) };
}

test('只列指定 Codex 根里标准命名的生成图，读取不改变原图或时间，指纹跨扫描稳定', async t => {
  const { home, root, dir, file } = await fixture(t);
  const original = png();
  const saved = new Date(2021, 2, 4, 0, 2);
  await mkdir(join(root, 'uploads'));
  await mkdir(join(dir, 'copy'));
  const names = [file, join(dir, 'ig_' + 'a2'.repeat(25) + '.png'), join(dir, 'call_' + 'azT4'.repeat(6) + '.png'),
    join(dir, 'note.txt'), join(dir, 'art.png'), join(dir, 'exec-user.png'), join(dir, 'exec-' + randomUUID() + '.jpg'),
    ...[root, join(root, 'uploads'), join(dir, 'copy')].map(d => join(d, 'exec-' + randomUUID() + '.png'))];
  for (const path of names) {
    await writeFile(path, original);
    await utimes(path, saved, saved);
  }
  const before = await stat(file);
  const sources = await listCodexImages(home);
  assert.equal(sources.length, 3);
  assert.equal(new Set(sources.map(s => s.key)).size, 3);
  for (const source of sources) {
    assert.match(source.key, /^[a-f0-9]{64}$/);
    assert.equal(source.day, '2021-03-04');
    assert.deepEqual(await source.read(), original);
  }
  assert.deepEqual((await listCodexImages(home)).map(s => s.key).sort(), sources.map(s => s.key).sort());
  assert.deepEqual(await readFile(file), original);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
});

test('缺失、空目录和目录链接可区分，硬链接及借道别处的会话目录不入选', async t => {
  const { home, root, file } = await fixture(t);
  await assert.rejects(listCodexImages('relative'), { code: 'EINVAL' });
  await assert.rejects(listCodexImages(join(home, 'absent')), { code: 'ENOENT' });
  assert.deepEqual(await listCodexImages(home), []);
  const outside = join(home, 'other');
  await mkdir(outside);
  const other = join(outside, 'exec-' + randomUUID() + '.png');
  await writeFile(other, png());
  await link(other, file);
  await symlink(outside, join(root, randomUUID()), 'junction');
  await symlink(outside, join(home, 'alias'), 'junction');
  await assert.rejects(listCodexImages(join(home, 'alias')), { code: 'EINVAL' });
  assert.deepEqual(await listCodexImages(home), []);
});

test('自动读取 CODEX_HOME，只处理该根内的生成图', async t => {
  const { home, file } = await fixture(t);
  await writeFile(file, png());
  const previous = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = home;
    const sources = await listCodexImages();
    assert.equal(sources.length, 1);
    assert.deepEqual(await sources[0].read(), png());
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test('同路径覆盖后旧快照失效，新版本会重扫，拒绝半张、伪图、超限像素和超大文件', async t => {
  const { home, file } = await fixture(t);
  await writeFile(file, png());
  const [before] = await listCodexImages(home);
  const replacement = png(exif('2024:02:29 23:59:59', 'LE'));
  await writeFile(file, replacement);
  assert.equal(await before.read(), null);
  const [current] = await listCodexImages(home);
  assert.notEqual(before.key, current.key);
  assert.deepEqual(await current.read(), replacement);
  const corrupt = png();
  corrupt[19] ^= 1;
  for (const data of [png().subarray(0, -4), Buffer.alloc(80), corrupt, png(undefined, 8193), png(undefined, 5000, 5000)]) {
    await writeFile(file, data);
    assert.equal(await (await listCodexImages(home))[0].read(), null);
  }
  await truncate(file, 12 * 1024 * 1024 + 1);
  assert.deepEqual(await listCodexImages(home), []);
});

test('拍摄日取 EXIF 当地日期，缺少时也识别数字化日期，无效、未来、越界时沿用生成日', () => {
  const fallback = '2025-07-10';
  assert.equal(photoDay(png(exif('2024:02:29 00:02:00', 'LE')), fallback), '2024-02-29');
  assert.equal(photoDay(png(exif('2021:01:01 23:59:59', 'BE', 0x9004)), fallback), '2021-01-01');
  const broken = exif('2023:01:01 11:00:00', 'BE');
  broken.writeUInt32BE(0xffffffff, 36);
  for (const value of [undefined, Buffer.alloc(4), broken, exif('2023:02:29 01:00:00', 'LE'),
    exif('2999:12:31 23:59:59', 'BE'), exif('2024:06:03 25:15:01', 'BE')]) {
    assert.equal(photoDay(png(value), fallback), fallback);
  }
});

test('优先取拍摄日，其次按本地日历解析 PNG 创建时间，忽略其它文本', () => {
  const fallback = '2025-07-10';
  const time = new Date(2020, 4, 3, 0, 1, 2);
  function withText(text: string, metadata?: Buffer) {
    const data = png(metadata);
    return Buffer.concat([data.subarray(0, 33), chunk('tEXt', Buffer.from(text)), data.subarray(33)]);
  }
  for (const stamp of [time.toISOString(), time.toUTCString(), '2020-05-03']) {
    const text = 'Creation Time\0' + stamp;
    assert.equal(photoDay(withText(text), fallback), '2020-05-03');
    assert.equal(photoDay(withText(text, exif('2018:01:01 23:05:05', 'LE')), fallback), '2018-01-01');
  }
  assert.equal(photoDay(withText('Comment\0' + time.toISOString()), fallback), fallback);
  assert.equal(photoDay(withText('Creation Time\0' + '2022-02-29'), fallback), fallback);
});
