import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NoteStore } from '../src/notes.ts';
import { listPhotos, listWallPhotos, photoGone, purgePhoto, tagPhoto } from '../src/photo-wall.ts';
import { DouBearStore } from '../src/store.ts';

test('照片墙按全墙新增覆盖推荐，组合取交集，翻页保持推荐，保留低频签', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-filter-'));
  const db = new DouBearStore(root);
  try {
    const store = new NoteStore(db.db, db.noteAssetsDir);
    const add = db.db.prepare(`INSERT INTO note_assets (user_id, asset_id, work_date, name, mime, ext, byte_size, created_at, updated_at)
      VALUES (?, ?, ?, '图.png', 'image/png', 'png', 8, 'now', 'now')`);
    const tag = db.db.prepare('INSERT INTO note_photo_tags (user_id, asset_id, tag) VALUES (?, ?, ?)');
    for (let i = 0; i < 79; i++) {
      const id = 'photo-' + String(100 - i);
      add.run('a', id, '2026-01-01');
      const names = ['全库', i < 65 ? '游戏' : i < 78 ? '花市' : 'Dawnwell'];
      if (i < 63) names.push('场景');
      if (i < 62) names.push('截图');
      if (i < 60) names.push('细节' + i);
      if (i < 65) names.push(['配色', '线稿', '夜景'][i % 3]);
      for (const name of names) tag.run('a', id, name);
    }
    add.run('b', 'photo-100', '2026-01-01');
    tag.run('b', 'photo-100', '别人的');
    add.run('a', 'photo-999', '2099-01-01');
    tag.run('a', 'photo-999', '未来');
    const list = (query = '') => listPhotos(store, 'a', '2026-01-01', new URLSearchParams(query));
    const first = list().body as any;
    assert.equal(first.tags.length, 69);
    assert.deepEqual(first.suggested, ['游戏', '花市', 'Dawnwell']);
    assert.deepEqual((list('cursor=' + first.nextCursor).body as any).suggested, first.suggested);
    const game = list('tag=游戏').body as any;
    assert.deepEqual([...game.suggested].sort(), ['配色', '线稿', '夜景'].sort());
    assert.equal(game.related.some((t: any) => ['游戏', '全库', '花市'].includes(t.name)), false);
    const both = list('tag=游戏&tag=场景').body as any;
    assert.equal(both.total, 63);
    assert.equal(both.items.length, 60);
    const end = list('tag=场景&tag=游戏&tag=游戏&cursor=' + both.nextCursor).body as any;
    assert.equal(end.items.length, 3);
    assert.deepEqual(end.suggested, both.suggested);
    assert.equal((list('tag=场景&tag=花市').body as any).total, 0);
    assert.equal(list('tag=游戏&tag=%00').status, 400);
    assert.equal((list('metadata=1').body as any).suggested, undefined);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('照片来源保留标签和筛选计数，不挤占五个内容推荐，选择来源后仍可按内容细分', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-wall-sources-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const store = new NoteStore(db.db, db.noteAssetsDir);
  const add = db.db.prepare(`INSERT INTO note_assets
    (user_id, asset_id, work_date, name, mime, ext, byte_size, wall_only, created_at, updated_at)
    VALUES ('alice', ?, '2026-01-01', '图.png', 'image/png', 'png', ?, 1, 'now', 'now')`);
  const tag = db.db.prepare("INSERT INTO note_photo_tags (user_id, asset_id, tag) VALUES ('alice', ?, ?)");
  const sources = ['Antigravity', 'Codex'], content = ['海报', '水彩', '夜景', '列车', '山林'].sort();
  let n = 0;
  for (const source of sources) for (const name of content) {
    const id = 'photo-src-' + ++n;
    add.run(id, 100 + n);
    tag.run(id, source);
    tag.run(id, name);
  }
  for (const scope of ['', 'all', 'wall']) {
    const list = async (filter = '') => {
      const query = new URLSearchParams(filter);
      if (scope) query.set('scope', scope);
      const read = scope === 'wall' ? listWallPhotos : listPhotos;
      const response = await read(store, 'alice', '2026-01-01', query);
      assert.equal(response.status, 200);
      return response.body as any;
    };
    const all = await list('limit=1');
    assert.deepEqual(all.suggested, content);
    for (const source of sources) {
      assert.equal(all.tags.find((item: any) => item.name === source).count, 5);
      const selected = await list('tag=' + source);
      assert.equal(selected.total, 5);
      assert.deepEqual(selected.suggested, content);
      const both = await list('tag=' + source + '&tag=水彩');
      assert.equal(both.total, 1);
      assert.deepEqual(both.items[0].tags, [source, '水彩']);
      assert.equal(both.items[0].rowVersion, 1);
    }
    const watercolor = await list('tag=水彩');
    assert.deepEqual(watercolor.suggested, []);
    assert.deepEqual(watercolor.related, sources.map(name => ({ name, count: 1 })));
  }
});

test('照片墙：升级已有万张相纸的库，按稳定游标跨页且不扫入软删、附图或未来相纸', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-wall-upgrade-'));
  let db = new DouBearStore(root);
  try {
    db.db.exec(`
      DROP TABLE note_photo_tags;
      DROP INDEX idx_photo_wall;
      ALTER TABLE note_assets DROP COLUMN purged;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 10003)
      INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size, deleted, created_at, updated_at)
      SELECT 'user-a', printf('photo-%05d', n), CASE WHEN n = 10001 THEN 'note-001' END,
        CASE WHEN n = 10002 THEN '2999-01-01' ELSE '2022-01-01' END, '图.png', 'image/png', 'png', 8,
        n = 10003, '2022-01-01T00:00:00Z', '2022-01-01T00:00:00Z' FROM seq;
    `);
    db.close();
    db = new DouBearStore(root);
    const store = new NoteStore(db.db, db.noteAssetsDir);
    const page = (query = '') => listPhotos(store, 'user-a', '2026-01-01', new URLSearchParams(query));
    for (const invalid of ['limit=0', 'limit=-3', 'limit=1.5', 'cursor=bogus', 'cursor=%2B%3F', 'tag= ']) {
      assert.equal(page(invalid).status, 400, invalid);
    }
    const first = page().body as any;
    assert.equal(first.count, 10_000);
    assert.equal(first.items.length, 60);
    assert.equal(first.bytes, 80_000);
    assert.equal(first.items[0].assetId, 'photo-10000');
    assert.equal(first.items.at(-1).assetId, 'photo-09941');
    assert.equal(store.getAsset('user-a', 'photo-10003')!.purged, 0);
    assert.equal(store.getAsset('user-a', 'photo-10003')!.deleted, 1);
    // 翻到第二页之前又入墙一张，上一页最后一张不会重复。
    db.db.prepare(`INSERT INTO note_assets (user_id, asset_id, work_date, name, mime, ext, byte_size, created_at, updated_at)
      VALUES ('user-a', 'photo-20000', '2026-01-01', '新图.png', 'image/png', 'png', 10, 'now', 'now')`).run();
    const second = page('limit=999&cursor=' + first.nextCursor).body as any;
    assert.equal(second.count, 10_001);
    assert.equal(second.items.length, 120);
    assert.equal(second.items[0].assetId, 'photo-09940');
    assert.equal(second.items.at(-1).assetId, 'photo-09821');
    assert.equal((page().body as any).items[0].assetId, 'photo-20000');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('照片墙：他处引用、文件替换、异常后缀与文件缺失均不删，不动标签和行版本', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-wall-protect-'));
  const db = new DouBearStore(root);
  try {
    const store = new NoteStore(db.db, db.noteAssetsDir);
    const userId = 'user-a';
    const assetId = 'photo-000001';
    const workDate = '2024-01-01';
    const image = { assetId, x: 30, y: 30, width: 200, height: 300, size: 100, rot: 0, frame: '',
      tapeLayout: 'top', tapeCount: 1, labelDate: '1.1', labelText: '测试' };
    const data = Buffer.from('GIF89a-test');
    await store.createAsset(userId, {
      assetId, workDate, opId: 'op-create-001', noteId: null, data, ext: 'gif', mime: 'image/gif', name: '图.gif', image,
    });
    const row = () => store.getAsset(userId, assetId)!;
    const path = store.assetPath(row())!;
    tagPhoto(store, row(), '收藏', 'add');
    const body = JSON.stringify({ version: 2, text: '旧贴', images: [image] });
    const noteId = 'note-000001';
    store.create(userId, { noteId, workDate, body, formatVersion: 2, imageAssetIds: [assetId], placement: {}, opId: 'op-note-001' });
    const inspect = () => listPhotos(store, userId, '2026-01-01', new URLSearchParams({ date: workDate, assetId }));
    assert.equal(inspect().status, 409);
    assert.equal(purgePhoto(store, row(), 1).status, 409);
    assert.deepEqual(await readFile(path), data);
    db.db.prepare('UPDATE notes SET deleted = 1 WHERE note_id = ?').run(noteId);
    assert.equal(purgePhoto(store, row(), 1).status, 409);
    db.db.prepare("UPDATE notes SET body = ?, color = '#ffffff', format_version = 1 WHERE note_id = ?")
      .run(JSON.stringify({ shapes: [{ kind: 'image', assetId }] }), noteId);
    assert.equal(inspect().status, 409);
    assert.equal(purgePhoto(store, row(), 1).status, 409);
    db.db.prepare('UPDATE notes SET body = ? WHERE note_id = ?').run('{"images":[]}', noteId);
    const inspection = (inspect().body as any).inspection;
    assert.match(inspection, /^[a-f0-9]{64}$/);
    await rm(path);
    await writeFile(path, Buffer.alloc(data.length));
    assert.equal(purgePhoto(store, row(), 1, inspection).status, 409);
    await writeFile(path, data);
    db.db.prepare("UPDATE note_assets SET ext = '../bad'").run();
    assert.equal(purgePhoto(store, row(), 1).status, 400);
    assert.deepEqual(await readFile(path), data);
    db.db.prepare("UPDATE note_assets SET ext = 'gif'").run();
    await writeFile(path, '已被替换');
    assert.equal(purgePhoto(store, row(), 1).status, 409);
    await rm(path);
    assert.equal(purgePhoto(store, row(), 1).status, 500);
    assert.equal(row().deleted, 0);
    assert.equal(row().purged, 0);
    assert.equal(row().row_version, 1);
    assert.equal(db.db.prepare('SELECT tag FROM note_photo_tags').get()?.tag, '收藏');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('照片墙：两次提交失败、文件被替换、删除前后主机中断都能安全收尾', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-wall-recovery-'));
  let db = new DouBearStore(root);
  try {
    let store = new NoteStore(db.db, db.noteAssetsDir);
    const userId = 'user-a', assetId = 'photo-restart', workDate = '2024-01-01', opId = 'op-restart';
    const image = { assetId, x: 30, y: 30, width: 200, height: 300, size: 100, rot: 0, frame: '',
      tapeLayout: 'top', tapeCount: 1, labelDate: '1.1', labelText: '不能丢掉备注' };
    const data = Buffer.from('GIF89a-test');
    await store.createAsset(userId, { assetId, workDate, opId, noteId: null, data, ext: 'gif', mime: 'image/gif', name: '图.gif', image });
    const row = () => store.getAsset(userId, assetId)!;
    const path = store.assetPath(row())!;
    tagPhoto(store, row(), '收藏', 'add');
    const restart = () => {
      db.close();
      db = new DouBearStore(root);
      store = new NoteStore(db.db, db.noteAssetsDir);
    };
    function interceptCommit(n: number, changeFile = false) {
      let count = 0;
      const exec = db.db.exec.bind(db.db);
      return t.mock.method(db.db, 'exec', (sql: string) => {
        if (sql === 'COMMIT' && ++count === n) {
          if (!changeFile) throw new Error('模拟提交失败');
          exec(sql);
          writeFileSync(path, '替换后的新文件');
          return;
        }
        exec(sql);
      });
    }

    // 第一次提交失败，或确认后文件变动，都不得继续删文件。
    for (const changeFile of [false, true]) {
      const mock = interceptCommit(1, changeFile);
      const attempt = purgePhoto(store, row(), 1);
      mock.mock.restore();
      assert.equal(attempt.status, 500);
      assert.equal(row().deleted, 0);
      assert.equal(row().purged, 0);
      assert.equal(row().row_version, 1);
      assert.deepEqual(await readFile(path), changeFile ? Buffer.from('替换后的新文件') : data);
    }

    // 已确认，尚未删文件就中断。启动时撤销本次标记，不在后台重试删除。
    await writeFile(path, data);
    db.db.prepare('UPDATE note_assets SET deleted = 1, purged = 2, row_version = 2').run();
    assert.equal(photoGone(row()).status, 503);
    assert.deepEqual(store.deletionsByDate(userId, workDate).assets, []);
    restart();
    assert.equal(row().deleted, 0);
    assert.equal(row().row_version, 1);
    assert.equal(row().label_text, image.labelText);
    assert.deepEqual(await readFile(path), data);
    assert.equal(db.db.prepare('SELECT tag FROM note_photo_tags').get()?.tag, '收藏');

    // 文件已删，最后一次数据库提交失败。核对前不能通知桌面永久删除，重启后才能发墓碑。
    const mock = interceptCommit(2);
    const attempt = purgePhoto(store, row(), 1);
    mock.mock.restore();
    assert.equal(attempt.status, 503);
    assert.equal((attempt.body as any).purged, undefined);
    assert.equal(row().purged, 2);
    assert.deepEqual(store.deletionsByDate(userId, workDate).assets, []);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
    restart();
    assert.equal(row().purged, 1);
    assert.equal(row().label_text, '');
    assert.equal(row().row_version, 2);
    assert.deepEqual(store.deletionsByDate(userId, workDate).assets, [{ assetId, rowVersion: 2, purged: true }]);
    assert.equal(db.db.prepare('SELECT tag FROM note_photo_tags').get(), undefined);
    assert.equal((store.getOp(userId, opId) as any).purged, true);
    assert.deepEqual(store.setAssetDeleted(userId, { assetId, opId: 'op-revive', deleted: false }), { error: 'missing' });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
