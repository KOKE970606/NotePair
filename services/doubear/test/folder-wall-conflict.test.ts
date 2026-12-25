import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { sha } from '../src/folder-files.ts';
import { createFolderSync } from '../src/folder-sync.ts';
import { NoteStore, SKETCH_COLOR } from '../src/notes.ts';
import { changeWallPhoto, listWallPhotos, saveWallCaption } from '../src/photo-wall.ts';
import { DouBearStore } from '../src/store.ts';

const day = '2026-11-28';
const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const photo = { data, workDate: day, name: '花.png', mime: 'image/png', ext: 'png' };
type Item = { assetId: string; noteId: string | null; labelText: string; tags: string[]; rowVersion: number;
  captionVersion: number; copies: number; protected: boolean };

async function pair(t: TestContext) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'np-wall-conflict-')));
  const folder = join(tmp, '同步');
  await mkdir(folder);
  function machine(name: string) {
    const root = join(tmp, name);
    const store = new DouBearStore(root);
    const user = store.createUser('个人', 'mock-salt', 'mock-hash').id;
    const notes = new NoteStore(store.db, store.noteAssetsDir);
    const sync = createFolderSync({ root, user, notes });
    return {
      user, notes, sync,
      async close() { sync.stop(); await sync.tick(); store.close(); },
      async enable() {
        assert.equal(await sync.control({ action: 'enable', folder, confirm: true }), 200);
        await sync.tick();
        assert.equal(sync.status().issue, null);
      },
      async run() { await sync.tick(true); return sync.status(); },
      async wall(query = '') {
        const result = await listWallPhotos(notes, user, day, new URLSearchParams('scope=wall&' + query));
        assert.equal(result.status, 200);
        return (result.body as { items: Item[] }).items;
      },
      caption(item: Item, labelText: string) {
        assert.equal(saveWallCaption(notes, user, day, { scope: 'wall', expectedOwnerId: user,
          assetId: item.assetId, noteId: item.noteId, baseRow: item.rowVersion, workDate: day,
          captionVersion: item.captionVersion, labelText }).status, 200);
      },
      async tag(item: Item, tag: string) {
        const row = notes.getAsset(user, item.assetId)!;
        assert.equal((await changeWallPhoto(notes, row, day, 'tag', { baseRow: row.row_version, tag, action: 'add' })).status, 200);
      },
      async add(noteId: string | null = null) {
        const assetId = randomUUID();
        const image = { assetId, x: 60, y: 60, width: 120, height: 110, frame: '', size: 100, rot: 0,
          tapeLayout: 'top', tapeCount: 1, labelDate: day, labelText: '' };
        await notes.createAsset(user, { ...photo, assetId, image, noteId, opId: randomUUID() });
        return assetId;
      },
    };
  }
  const a = machine('甲'), b = machine('乙');
  t.after(async () => { await a.close(); await b.close(); await rm(tmp, { recursive: true, force: true, maxRetries: 3 }); });
  return { a, b };
}

for (const kind of ['归档相纸', '普通相纸', '涂鸦板图片']) {
  test(kind + '双机批注分叉后分开显示和改签，副本改动不回传，保留同图删除保护', async t => {
    const { a, b } = await pair(t);
    if (kind === '归档相纸') {
      await a.notes.createWallPhoto(a.user, { ...photo, assetId: 'ai-' + sha(data), caption: '', tags: [] });
    } else if (kind === '普通相纸') {
      await a.add();
    } else {
      const noteId = randomUUID();
      const board = { v: 1, kind: 'sketch', title: '花', shapes: [] as object[], strokes: [], edges: [] };
      a.notes.create(a.user, { noteId, workDate: day, body: JSON.stringify(board), formatVersion: 1,
        opId: randomUUID(), placement: { color: SKETCH_COLOR } });
      const assetId = await a.add(noteId);
      board.shapes.push({ id: 'art', kind: 'image', assetId, x: 1, y: 1, w: 120, h: 110 });
      a.notes.saveBody(a.user, { noteId, body: JSON.stringify(board), formatVersion: 1, opId: randomUUID(), baseRev: 1 });
    }
    await a.enable();
    await b.enable();
    const [first] = await a.wall(), [second] = await b.wall();
    a.caption(first, '甲稿');
    b.caption(second, '乙稿');
    assert.equal((await a.run()).published, 1);
    assert.equal((await b.run()).conflicts, 1);
    assert.equal((await a.run()).conflicts, 1);
    for (const m of [a, b]) {
      const items = await m.wall('date=' + day);
      assert.deepEqual(items.map(i => i.labelText).sort(), ['乙稿', '甲稿']);
      for (const item of items) {
        assert.equal(item.copies, 1);
        assert.equal(item.protected, true);
        const row = m.notes.getAsset(m.user, item.assetId)!;
        assert.equal(row.wall_only, Number(kind === '归档相纸'));
        assert.equal((await changeWallPhoto(m.notes, row, day, 'purge', { baseRow: row.row_version })).status, 409);
      }
    }
    const copy = (await a.wall()).find(i => i.assetId !== first.assetId)!;
    await a.tag(copy, '副本签');
    a.caption(copy, '本机留稿');
    assert.deepEqual((await a.wall('tag=副本签')).map(i => i.labelText), ['本机留稿']);
    assert.equal((await a.run()).published, 0);
    assert.equal((await b.run()).received, 0);
    assert.deepEqual(await b.wall('tag=副本签'), []);
    const main = (await a.wall()).find(i => i.assetId === first.assetId)!;
    await a.tag(main, '原件签');
    assert.deepEqual((await a.wall('tag=原件签')).map(i => i.labelText), ['甲稿']);
    assert.equal((await a.run()).published, 1);
    await b.run();
    assert.deepEqual((await b.wall('tag=原件签')).map(i => i.labelText), ['甲稿']);
    assert.deepEqual(await b.wall('tag=副本签'), []);

    // 停用后仍隔离历史冲突。后来手贴的同图继续与普通来源合并，不能带上冲突分支。
    assert.equal(await a.sync.control({ action: 'disable', confirm: true }), 200);
    const duplicate = await a.add();
    const regular = (await a.wall()).find(i => i.assetId !== copy.assetId)!;
    assert.equal(regular.copies, 2);
    assert.deepEqual(regular.tags, ['原件签']);
    await a.tag(regular, '合并签');
    const tagged = a.notes.db.prepare('SELECT asset_id FROM note_photo_tags WHERE user_id=? AND tag=?')
      .all(a.user, '合并签').map(row => row.asset_id);
    assert.deepEqual(tagged.sort(), [first.assetId, duplicate].sort());
    assert.deepEqual((await a.wall('tag=副本签')).map(i => i.tags), [['副本签']]);
  });
}
