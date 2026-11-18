import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DouBearStore } from '../src/store.ts';
import {
  USER_COOKIE,
  clearedUserCookie,
  login,
  logout,
  register,
  sessionUser,
  userCookie,
} from '../src/users.ts';

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'doubear-users-'));
}

function cookie(token: string): string {
  return `${USER_COOKIE}=${token}`;
}

test('用户：名字唯一，密码只存盐和哈希', async () => {
  const root = await tempRoot();
  const db = new DouBearStore(root);
  try {
    const first = await register(db, '阿豆', 'pass-1234');
    assert.equal(first.user.name, '阿豆');
    await assert.rejects(() => register(db, '阿豆', 'other-1234'), /已经有人用/);

    await register(db, '小熊', 'pass-5678');
    assert.equal(db.countUsers(), 2);

    const row = db.getUserByName('阿豆')!;
    assert.ok(row.salt && row.hash);
    assert.ok(!JSON.stringify(row).includes('pass-1234'));
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('会话：一个用户只有一个会话，再次登录换掉旧的', async () => {
  const root = await tempRoot();
  const db = new DouBearStore(root);
  try {
    await register(db, '阿豆', 'pass-1234');
    const a = await login(db, '阿豆', 'pass-1234');
    const b = await login(db, '阿豆', 'pass-1234');
    assert.ok(a && b);
    assert.notEqual(a!.token, b!.token);
    assert.equal(sessionUser(db, cookie(a!.token)), null, '旧会话失效');
    assert.equal(sessionUser(db, cookie(b!.token))?.name, '阿豆');

    logout(db, cookie(b!.token));
    assert.equal(sessionUser(db, cookie(b!.token)), null);
    assert.match(userCookie('t'), /HttpOnly/);
    assert.match(userCookie('t'), /SameSite=Strict/);
    assert.match(clearedUserCookie(), /Max-Age=0/);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
