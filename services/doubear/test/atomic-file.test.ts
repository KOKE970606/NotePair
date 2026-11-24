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
