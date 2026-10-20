import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DouBearStore } from '../src/store.ts';
import { DayService } from '../src/day.ts';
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

test('库：旧表迁移后 user_id 存在，旧日记与图片不丢', async () => {
  const root = await tempRoot();
  try {
    const dbFile = join(root, 'data', 'doubear.sqlite');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(root, 'data'), { recursive: true });
    const old = new DatabaseSync(dbFile);
    old.exec(`
      CREATE TABLE days (
        date TEXT PRIMARY KEY,
        phase TEXT NOT NULL DEFAULT 'not_started',
        draft TEXT NOT NULL DEFAULT '',
        marks TEXT, summary TEXT, carry TEXT,
        card_version INTEGER NOT NULL DEFAULT 0,
        opened INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE images (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        asset TEXT NOT NULL,
        x REAL, y REAL,
        size INTEGER NOT NULL DEFAULT 100,
        rot INTEGER NOT NULL DEFAULT 0,
        frame TEXT,
        created_at TEXT NOT NULL
      );
    `);
    old.prepare("INSERT INTO days (date, phase, draft, created_at, updated_at) VALUES ('2026-10-18','working','旧原稿','x','x')").run();
    old.prepare("INSERT INTO images (id, date, asset, x, y, created_at) VALUES ('img_old','2026-10-18','old.png',40,70,'x')").run();
    old.close();

    const db = new DouBearStore(root);
    try {
      const cols = (db.db.prepare('PRAGMA table_info(days)').all() as Array<{ name: string }>).map((c) => c.name);
      assert.ok(cols.includes('user_id'));
      assert.equal(db.getDay('', '2026-10-18')?.draft, '旧原稿');
      assert.equal(db.getImage('', 'img_old')?.asset, 'old.png');
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('用户：名字唯一，密码只存盐和哈希，第一个注册的人接手旧日记', async () => {
  const root = await tempRoot();
  const db = new DouBearStore(root);
  try {
    // 先把“换库前”的日记和图片写成没有用户
    db.ensureDay('', '2026-10-19');
    db.setDraft('', '2026-10-19', '换库前写的');
    db.addImage('', '2026-10-19', { asset: 'old.png', x: 40, y: 70 });

    const first = await register(db, '阿豆', 'pass-1234');
    assert.equal(first.user.name, '阿豆');
    assert.equal(db.getDay('', '2026-10-19'), null);
    assert.equal(db.getDay(first.user.id, '2026-10-19')?.draft, '换库前写的');
    assert.equal(db.findImageByAsset(first.user.id, 'old.png')?.asset, 'old.png');

    await assert.rejects(() => register(db, '阿豆', 'other-1234'), /已经有人用/);

    const second = await register(db, '小熊', 'pass-5678');
    assert.equal(db.getDay(second.user.id, '2026-10-19'), null, '后来的人从空日记开始');
    assert.equal(db.countUsers(), 2);
    assert.equal(db.firstUser()?.name, '阿豆');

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

test('隔离：同一天两个用户各写各的，仓库和图片互不可见', async () => {
  const root = await tempRoot();
  const db = new DouBearStore(root);
  try {
    const a = await register(db, '阿豆', 'pass-1234');
    const b = await register(db, '小熊', 'pass-5678');
    const dayA = new DayService(db, a.user.id);
    const dayB = new DayService(db, b.user.id);
    const d = new Date(2026, 9, 20);

    const docA = await dayA.ensureDay(d);
    const docB = await dayB.ensureDay(d);
    assert.equal(docA.id, docB.id, 'id 都是日期');
    await dayA.saveDraft(docA.id, '阿豆的日记');
    await dayB.saveDraft(docB.id, '小熊的日记');
    await dayA.ensureCard(docA.id, { summary: '阿豆的卡', carry: '' });
    await dayB.ensureCard(docB.id, { summary: '小熊的卡', carry: '' });

    assert.equal((await dayA.readDraft(docA.id))?.markdown, '阿豆的日记');
    assert.equal((await dayB.readDraft(docB.id))?.markdown, '小熊的日记');
    assert.equal(db.listCards(a.user.id).length, 1);
    assert.equal(db.listCards(b.user.id).length, 1);
    assert.equal(db.listCards(a.user.id)[0].summary, '阿豆的卡');

    const imgA = await dayA.addImage(docA.id, 'a.png', { x: 10, y: 20 });
    await dayB.addImage(docB.id, 'b.png', { x: 30, y: 40 });
    assert.equal((await dayA.imagePlacements(docA.id)).length, 1);
    assert.equal((await dayB.imagePlacements(docB.id)).length, 1);
    assert.equal(await dayB.deleteImage(imgA.id), undefined);
    assert.equal(db.getImage(a.user.id, imgA.id)?.asset, 'a.png', '别人删不掉');
    assert.equal(db.findImageByAsset(b.user.id, 'a.png'), null, '别人的图片地址读不到');

    // 凌晨收尾只看到自己的
    await dayA.setPhase(docA.id, 'working');
    assert.deepEqual(db.openDays(a.user.id).map((r) => r.user_id), [a.user.id]);
    assert.equal(db.openDays(b.user.id).length, 0);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
