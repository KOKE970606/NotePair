import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeTextAtomic } from '../src/atomic-file.ts';
import { passwordPath, setPassword } from '../src/auth.ts';
import { loadSettings, saveGateway, settingsPath } from '../src/settings.ts';

const PW = `pw-${randomBytes(6).toString('hex')}`;

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'doubear-atomic-'));
}

async function tmpNames(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    if (name.includes('.tmp')) out.push(name);
  }
  return out;
}

test('writeTextAtomic: 写成功、覆盖、没有遗留临时文件', async () => {
  const root = await tempRoot();
  try {
    const file = join(root, 'config', 'models.json');
    await writeTextAtomic(file, '第一份\n');
    assert.equal(await readFile(file, 'utf8'), '第一份\n');
    await writeTextAtomic(file, '第二份\n');
    assert.equal(await readFile(file, 'utf8'), '第二份\n');
    assert.deepEqual(await tmpNames(join(root, 'config')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('writeTextAtomic: 目录建不出来就抛', async () => {
  const root = await tempRoot();
  try {
    const blocked = join(root, 'blocked');
    await writeFile(blocked, 'x');
    await assert.rejects(writeTextAtomic(join(blocked, 'a.json'), '{}\n'));
    assert.equal(await readFile(blocked, 'utf8'), 'x');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('settings: 写出去仍是两格缩进加换行', async () => {
  const root = await tempRoot();
  try {
    await saveGateway(root, { provider: 'mock' });
    const raw = await readFile(settingsPath(root), 'utf8');
    assert.equal(raw, `${JSON.stringify(loadSettings(root), null, 2)}\n`);
    assert.match(raw, /\n    "provider": "mock"/);
    assert.deepEqual(await tmpNames(join(root, 'config')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('auth: 密码文件仍是两格缩进加换行，不含明文', async () => {
  const root = await tempRoot();
  try {
    await setPassword(root, PW);
    const raw = await readFile(passwordPath(root), 'utf8');
    assert.equal(raw, `${JSON.stringify(JSON.parse(raw), null, 2)}\n`);
    assert.match(raw, /"algo": "scrypt"/);
    assert.ok(!raw.includes(PW));
    assert.deepEqual(await tmpNames(join(root, 'config')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('R3: writeTextAtomic 同毫秒 5 并发独占写无冲突，rename 失败清理临时文件', async () => {
  const root = await tempRoot();
  try {
    const file = join(root, 'concurrent.json');
    await Promise.all(Array.from({ length: 5 }, (_, i) => writeTextAtomic(file, JSON.stringify({ i }))));
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(parsed.i >= 0 && parsed.i < 5);
    assert.deepEqual(await tmpNames(root), []);

    const { mkdir } = await import('node:fs/promises');
    const dirTarget = join(root, 'is-dir');
    await mkdir(dirTarget);
    await assert.rejects(writeTextAtomic(dirTarget, 'bad'));
    assert.deepEqual(await tmpNames(root), []);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('R4: settings.json 损坏时拒绝静默覆写并保留原件', async () => {
  const root = await tempRoot();
  try {
    const file = settingsPath(root);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, 'config'), { recursive: true });
    await writeFile(file, '{broken-json', 'utf8');
    await assert.rejects(saveGateway(root, { provider: 'mock' }), /已损坏|保留原件/);
    assert.equal(await readFile(file, 'utf8'), '{broken-json');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
