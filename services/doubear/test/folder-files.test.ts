import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { openFolder, pairFolder, sha } from '../src/folder-files.ts';

async function fixture(t: TestContext) {
  const tmp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'np-files-')));
  const folder = join(tmp, '独立目录'), root = join(tmp, 'solo', 'journal');
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  await fs.mkdir(folder);
  const pair = () => pairFolder(folder, root, new Set());
  const access = (target: Awaited<ReturnType<typeof pair>>) =>
    openFolder(target, root, () => true, () => assert.fail('不应有无效文件'));
  return { tmp, folder, root, pair, access };
}

// 用临时目录真实读写，只替换本测试进程内的目录项和文件句柄元数据。
function virtualDrive(t: TestContext, folder: string) {
  type Side = 'root' | 'parent' | 'folder' | 'file' | 'handle' | 'afterHandle' | 'afterFile';
  const { lstat, open } = fs;
  const drive = parse(folder).root;
  let fault: ((side: Side, stat: BigIntStats) => void) | undefined;
  let after = false;
  function report(side: Side, stat: BigIntStats) {
    stat.dev = 42n;
    stat.nlink = 0n;
    fault?.(side, stat);
    return stat;
  }
  t.mock.method(fs, 'lstat', async (path: string) => {
    const s = await lstat(path, { bigint: true });
    if (s.isDirectory()) return report(path === drive ? 'root' : path === folder ? 'folder' : 'parent', s);
    const side = after ? 'afterFile' : 'file';
    after = false;
    return report(side, s);
  });
  t.mock.method(fs, 'open', async (path: string, flags: string | number) => {
    const file = await open(path, flags);
    const stat = file.stat.bind(file);
    let read = false;
    t.mock.method(file, 'stat', async () => {
      after = read;
      read = true;
      return report(after ? 'afterHandle' : 'handle', await stat({ bigint: true }));
    });
    return file;
  });
  syncBuiltinESMExports();
  return (change: typeof fault) => { fault = change; after = false; };
}

test('Windows 同卷逐级零链接时可配对、重开、取回事件和原件，其他平台仍拒绝', async t => {
  const { folder, root, pair, access } = await fixture(t);
  virtualDrive(t, folder);
  if (process.platform !== 'win32') return assert.rejects(pair(), /folder/);
  const target = await pair();
  assert.deepEqual(await pairFolder(folder, root, new Set([target.space])), target);
  const first = await access(target);
  const event = Buffer.from('{"test":1}'), blob = Buffer.from([1, 2, 3]);
  await first.putEvent(sha(event), event);
  await first.putBlob(sha(blob), blob);
  const next = await access(target);
  assert.deepEqual(await next.readEvent(sha(event)), event);
  assert.deepEqual(await next.readBlob(sha(blob)), blob);
});

test('零链接卷拒绝混合路径、失效身份、符号链接、硬链接和读前读后不一致', { skip: process.platform !== 'win32' }, async t => {
  const { folder, pair, access } = await fixture(t);
  const target = await pair();
  const change = virtualDrive(t, folder);
  for (const [side, prop, value] of [
    ['root', 'nlink', 1n], ['parent', 'dev', 43n], ['folder', 'ino', 0n],
    ['file', 'dev', 43n], ['file', 'ino', 0n], ['file', 'nlink', 2n], ['file', 'isSymbolicLink', () => true],
    ['handle', 'nlink', 1n], ['handle', 'dev', 43n], ['handle', 'size', 1n], ['handle', 'ino', 0n],
    ['afterHandle', 'nlink', 2n], ['afterFile', 'ino', 0n],
  ] as const) {
    change((where, s) => { if (where === side) Object.assign(s, { [prop]: value }); });
    await assert.rejects(access(target), /folder/, side + '.' + prop);
  }
  change((where, s) => { if (where !== 'file' && where !== 'handle') s.nlink = 1n; });
  await assert.rejects(access(target), /folder/, '普通目录的零链接文件');
});

test('普通目录仍拒绝配对标志的真实硬链接', async t => {
  const { tmp, folder, pair, access } = await fixture(t);
  const target = await pair();
  await fs.link(join(folder, 'np1-' + target.space + '.id'), join(tmp, '副本'));
  await assert.rejects(access(target), /folder/);
});
