// 从命名管道到真实单机主机。临时手账只含本用例的数据，窗口和删除确认都用替身。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtemp, rm } = require('node:fs/promises');
const { createNotesDesktop } = require('./notes-local.cjs');
const { createPhotoWall } = require('./photo-window.cjs');
const { openPen } = require('./pen.cjs');
const { send } = require('./cli/transport.cjs');

test('隔离手账：勾选、排两板、贴原生箭头、加星、找图和确认删除，重读主机没有照片副本', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-pen-workflows-'));
  const host = fork(join(__dirname, '../services/doubear/src/server.ts'), [], {
    cwd: root, windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: { ...process.env, DOUBEAR_ROOT: join(root, 'service'), DOUBEAR_SOLO: '1', DOUBEAR_TICK_MS: '600000' },
  });
  let notes, pipe;
  t.after(async () => {
    pipe?.close();
    await notes?.shutdown();
    if (host.connected) host.disconnect();
    if (host.exitCode === null && !host.signalCode) await once(host, 'exit');
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const [ready] = await once(host, 'message', { signal: AbortSignal.timeout(10000) });
  assert.equal(ready.type, 'ready');
  const serverUrl = 'http://127.0.0.1:' + ready.port;
  const uploads = [];
  const client = () => createNotesDesktop({ root: join(root, 'profile'), serverUrl,
    fetchImpl: (url, init) => {
      if (url.endsWith('/api/notes/asset/create')) uploads.push(init);
      return fetch(url, { ...init, headers: { ...init.headers, 'x-doubear-local': ready.ticket } });
    },
  });
  notes = client();
  assert.ok(await notes.start());
  const today = notes.snapshot().today;
  let answer = 0, opened = 0, width = 1072;
  const makeWall = () => createPhotoWall({ store: notes, ipcMain: { handle() {}, on() {} },
    dialog: { showMessageBox: async () => ({ response: answer }) } });
  const wall = makeWall();
  const town = { paperWidth: () => width, paperViewport: () => null, footprint: p => p,
    canEditPaper: async () => true, confirmPhotoPurge: wall.confirmPurge, confirmPhotoCleanup: wall.confirmCleanup,
    openPhotos: () => ++opened };
  pipe = await openPen(root, { notes, town, available: () => true });
  const call = async (command, args) => {
    const result = await send(root, { command, ...args });
    if (!result.ok) throw Error(result.error);
    return result;
  };
  const n = await call('note create', { text: '# 搭花摊\n- [ ] 带伞\n- [ ] 拿花瓶' });
  const task = await call('note task', { id: n.id, version: n.version, line: 2, state: 'doing', urgent: true });
  const sketch = title => call('sketch create', { title, width: 460, height: 310,
    data: JSON.stringify({ shapes: [{ id: 'a', text: '下雨' }, { id: 'b', text: title }], edges: [{ fromId: 'a', toId: 'b' }] }) });
  const a = await sketch('搭棚'), b = await sketch('改在室内');
  const star = await call('sketch star', { id: a.id, version: a.version });
  const bear = await call('sticker add', { art: 'bear-pencil', sketch: a.id, version: star.version,
    x: 45, y: 66, size: 48, key: 'umbrella' });
  assert.ok(bear.changed);
  const arrange = items => call('board arrange', {
    data: JSON.stringify({ items: items.map(({ id, version }) => ({ id, version })), arrow: true }),
  });
  await assert.rejects(arrange([n, a, b]), /重新核对/);
  const result = await arrange([task, { id: a.id, version: bear.version }, b]);
  assert.equal(result.arrow.art, 'arrow-right');
  const [intro, left, right] = result.items;
  assert.ok(intro.y + n.height <= left.y && left.x + a.width < result.arrow.x && result.arrow.x + result.arrow.w < right.x);
  assert.equal((await arrange(result.items)).arrow.id, result.arrow.id);
  assert.equal((await call('sticker list')).stickers.length, 1);
  assert.equal((await call('photo list')).photos.length, 0);
  const wallArrow = result.arrow;
  await call('sticker remove', { id: wallArrow.id, version: wallArrow.version });
  width = 800;
  const vertical = await arrange(result.items);
  assert.equal(vertical.arrow.art, 'arrow-down');
  assert.ok(vertical.items[1].y + a.height < vertical.arrow.y && vertical.arrow.y + vertical.arrow.h < vertical.items[2].y);
  assert.ok(await notes._internals.settle());
  await call('photo open');
  assert.equal(opened, 1);
  const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const photo = await call('photo add', { name: '雨伞.gif', data: gif, caption: '临时样张' });
  assert.ok(await notes._internals.settle());
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].body instanceof FormData);
  assert.equal(uploads[0].headers['Content-Type'], undefined);
  const original = await fetch(serverUrl + '/api/notes/asset?id=' + photo.id, { headers: { 'x-doubear-local': ready.ticket } });
  assert.equal(original.status, 200);
  assert.equal(Buffer.from(await original.arrayBuffer()).toString('base64'), gif);
  const list = async () => (await call('photo list', { date: today })).photos;
  const [row] = await list();
  assert.equal(row.id, photo.id);
  const plan = () => call('photo plan', { id: row.id, version: row.version, date: today });
  const first = await plan();
  assert.ok((await call('photo apply', { id: first.id })).canceled);
  assert.equal((await list()).length, 1);
  answer = 1;
  const next = await plan();
  assert.ok((await call('photo apply', { id: next.id })).purged);
  assert.deepEqual(await list(), []);
  assert.ok(await notes._internals.settle());
  pipe.close();
  await notes.shutdown();
  notes = client();
  assert.ok(await notes.start());
  town.confirmPhotoCleanup = makeWall().confirmCleanup;
  pipe = await openPen(root, { notes, town, available: () => true });
  assert.equal((await call('note read', { id: n.id })).note.tasks[0].urgent, true);
  const reread = (await call('sketch read', { id: a.id })).sketch;
  assert.equal(reread.starred, true);
  assert.equal(reread.shapes.find(s => s.kind === 'sticker').art, 'bear-pencil');
  assert.equal((await call('sticker list')).stickers.length, 1);
  assert.equal((await list()).length, 0);

  // 隔离样本经过真实主机、桌面存储、命名管道与 CLI。三个副本只有名称、批注不同。
  const run = require('node:util').promisify(require('node:child_process').execFile);
  const cli = async (...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', root, 'photo', ...args], { cwd: root, windowsHide: true })).stdout);
  const ref = ({ id, date, version }) => ({ id, date, version });
  const apply = plan => cli('apply', '--id', plan.id);
  const organize = items => cli('organize', '--json', JSON.stringify({ items }));
  const wallItems = async () => (await notes.photoWall('list', { scope: 'wall', date: today })).data.items;
  // 真实文件经 CLI 送到指定板。照片墙可读和整理，不能当成独立相纸删除。
  const file = join(root, '参考图.gif');
  const fs = require('node:fs/promises');
  await fs.writeFile(file, Buffer.from(gif, 'base64'));
  const image = async (action, version, ...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', root, 'sketch', 'image', action, '--id', a.id,
      '--version', version, ...args], { cwd: root, windowsHide: true })).stdout);
  const readBoard = async () => (await call('sketch read', { id: a.id })).sketch;
  await assert.rejects(image('add', reread.version, '--file', file, '--x', '30'));
  await assert.rejects(image('add', reread.version, '--file', file, '--width', '1200'));
  assert.equal((await readBoard()).version, reread.version);
  const beforeImage = notes.snapshot().sketchPhotoKey;
  const added = await image('add', reread.version, '--file', file, '--width', '64', '--x', '180', '--y', '120');
  assert.equal(added.shape.kind, 'image');
  assert.equal(added.shape.h, 64);
  assert.ok(await notes._internals.settle());
  assert.deepEqual((await readBoard()).shapes.at(-1), added.shape);
  assert.match(await notes.sketchImageUrl(a.id, added.shape.assetId), /^data:image\/gif;base64,/);
  assert.equal(await notes.sketchImageUrl(b.id, added.shape.assetId), '');
  const imageKey = notes.snapshot().sketchPhotoKey;
  assert.notEqual(imageKey, beforeImage);
  const [boardImage] = await list();
  assert.equal(boardImage.sketchId, a.id);
  assert.equal(boardImage.id, added.shape.assetId);
  assert.equal(notes.snapshot().assets.length, 0);
  assert.equal(await notes.photoImage(boardImage.id, true), '');
  const [onWall] = await wallItems();
  assert.equal(onWall.assetId, boardImage.id);
  assert.equal(onWall.protected, true);
  assert.equal(await notes.photoImage(boardImage.id, true), 'data:image/gif;base64,' + gif);
  assert.equal((await notes.photoWall('purge', { scope: 'wall', assetId: boardImage.id, baseRow: boardImage.rowVersion })).status, 409);
  await assert.rejects(call('photo plan', ref(boardImage)));
  assert.equal((await cli('duplicates')).scanned, 1);
  assert.equal((await apply(await organize([{ ...ref(boardImage), caption: '板内参考', add: ['图案'] }]))).applied, true);
  const [editedImage] = await list();
  assert.equal(editedImage.caption, '板内参考');
  assert.deepEqual(editedImage.tags, ['图案']);
  assert.notEqual(notes.snapshot().sketchPhotoKey, imageKey);
  assert.equal((await wallItems())[0].rowVersion, editedImage.rowVersion);
  await assert.rejects(image('remove', reread.version, '--shape', added.shape.id));
  for (const shape of [added.shape.assetId, 'a', bear.id]) {
    await assert.rejects(call('sketch image remove', { id: a.id, version: added.version, shape }), /图片组件/);
  }
  const linked = await call('sketch patch', { id: a.id, version: added.version,
    data: JSON.stringify({ addEdges: [{ id: 'link', fromId: 'a', toId: added.shape.id }] }) });
  const beforeRemoval = await readBoard();
  const removed = await image('remove', linked.version, '--shape', added.shape.id);
  assert.equal(removed.removed, added.shape.id);
  assert.deepEqual(removed.removedEdges, ['link']);
  assert.ok(await notes._internals.settle());
  const afterRemoval = await readBoard();
  assert.deepEqual(afterRemoval.shapes, beforeRemoval.shapes.filter(s => s.id !== added.shape.id));
  assert.deepEqual(afterRemoval.edges, beforeRemoval.edges.filter(e => e.id !== 'link'));
  assert.equal(afterRemoval.starred, true);
  assert.equal((await fs.readFile(file)).toString('base64'), gif);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await wallItems(), []);
  assert.equal(await notes.photoImage(editedImage.id, true), '');
  await assert.rejects(notes.penPhotoFile(editedImage, true));
  for (const name of ['甲', '乙', '丙']) {
    await call('photo add', { name: name + '.gif', data: gif, caption: name === '甲' ? '保留我的批注' : '' });
    assert.ok(await notes._internals.settle());
  }
  const range = ['--from', '2000-01-01', '--to', today];
  const all = (await cli('list', ...range)).photos;
  assert.equal(all.length, 3);
  const grouped = await wallItems();
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].copies, 3);
  assert.equal(grouped[0].protected, true);
  for (const action of ['add', 'remove']) {
    const result = await notes.photoWall('tag', { scope: 'wall', assetId: grouped[0].assetId, tag: '整组', action });
    assert.equal(result.status, 200);
    assert.ok((await list()).every(photo => photo.tags.includes('整组') === (action === 'add')));
  }
  const edit = (items) => cli('tags', '--json', JSON.stringify({ items }));
  const labels = await edit(all.map(row => ({ ...ref(row), add: ['图案', '草图', '图案'] })));
  assert.deepEqual(labels.changes[0].after, ['图案', '草图']);
  assert.ok((await list()).every(row => !row.tags.length));
  assert.equal((await apply(labels)).applied, true);
  await assert.rejects(apply(labels), /预览/);
  await assert.rejects(edit([{ ...ref(all[0]), add: ['失效'] }]), /变化/);
  const tagged = (await cli('list', ...range, '--tag', '图案')).photos;
  assert.equal(tagged.length, 3);
  await apply(await edit([{ ...ref(tagged[0]), remove: ['草图'], add: ['收藏'] }]));
  assert.deepEqual((await cli('list', '--tag', '收藏')).photos[0].tags, ['图案', '收藏']);
  const scan = await cli('duplicates', ...range);
  assert.equal(scan.scanned, 3);
  assert.equal(scan.potentialBytes, Buffer.from(gif, 'base64').length * 2);
  const [group] = scan.exact;
  const [keep, ...others] = group.photos;
  assert.equal(group.suggestedKeep, keep.id);
  assert.equal(keep.name, '甲.gif');
  const clean = () => cli('clean', '--json', JSON.stringify({ groups: [{ keep: ref(keep), remove: others.map(ref) }] }));
  answer = 0;
  assert.equal((await apply(await clean())).canceled, true);
  assert.equal((await list()).length, 3);
  answer = 1;
  const done = await apply(await clean());
  assert.deepEqual(done.removed, others.map(p => p.id));
  assert.deepEqual((await list()).map(p => p.id), [keep.id]);
  assert.equal((await cli('duplicates', '--similar')).potentialBytes, 0);

  // 已有批注的只改标签，空白的补一句。预览和提交都经过真实 CLI。
  const blank = await call('photo add', { name: '空白.gif', data: gif });
  assert.ok(await notes._internals.settle());
  const fill = (await list()).map(p => ({ ...ref(p), caption: '展台上的雨伞', add: ['花市'] }));
  const preview = await organize(fill);
  assert.equal(preview.overview.captionsToFill, 1);
  assert.equal(preview.overview.captionsSkipped, 1);
  assert.deepEqual(preview.overview.newInSelection, ['花市']);
  assert.equal(preview.overview.tags[0].count, 2);
  assert.ok((await list()).every(p => !p.tags.includes('花市')));
  assert.equal((await apply(preview)).applied, true);
  await assert.rejects(apply(preview), /预览/);
  const saved = await list();
  assert.equal(saved.find(p => p.id === keep.id).caption, '保留我的批注');
  assert.equal(saved.find(p => p.id === blank.id).caption, '展台上的雨伞');
  assert.equal(notes.snapshot().assets.find(p => p.assetId === blank.id).placement.labelText, '展台上的雨伞');
  assert.ok(saved.every(p => p.tags.includes('花市')));
  const skip = await organize(saved.map(p => ({ ...ref(p), caption: '不能覆盖' })));
  assert.equal(skip.unchanged, true);
  assert.equal(skip.id, undefined);
  assert.equal(skip.overview.captionsSkipped, 2);
  await assert.rejects(organize(fill), /变化/);

  // 两个 CLI 命令走真实文件、临时主机和本机缓存。确认框只用替身。
  let warning;
  town.confirmStickerDelete = createPhotoWall({ store: notes, ipcMain: { handle() {}, on() {} },
    dialog: { async showMessageBox(options) { warning = options; return { response: answer }; } } }).confirmStickerDelete;
  const sticker = async (...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', root, 'sticker', ...args], { cwd: root, windowsHide: true })).stdout);
  const imported = await sticker('import', '--file', file, '--name', '伞花');
  assert.equal(imported.imported, true);
  const { art } = imported;
  const contains = async () => (await call('sticker list')).library.some(s => s.art === art && s.name === '伞花');
  assert.ok(await contains());
  assert.ok(!(await call('sticker list')).stickers.some(s => s.art === art));
  await call('sticker add', { art, x: 10, y: 15 });
  await call('sticker add', { art, sketch: a.id, version: (await readBoard()).version, x: 150, y: 125, size: 44 });
  assert.ok(await notes._internals.settle());
  await assert.rejects(call('sticker delete', { art: 'tulip' }), /自定义/);
  const previewArt = () => sticker('delete', '--art', art);
  const deleteArt = p => sticker('delete', '--art', art, '--version', p.version);
  const firstArt = await previewArt();
  assert.equal(warning, undefined);
  assert.deepEqual([firstArt.preview, firstArt.boardCount, firstArt.sketchCount, firstArt.total], [true, 1, 1, 2]);
  answer = 0;
  assert.equal((await deleteArt(firstArt)).canceled, true);
  assert.equal(warning.defaultId, 0);
  assert.equal(warning.cancelId, 0);
  assert.match(warning.message, /伞花.*2/);
  assert.ok(warning.detail.includes(today));
  assert.ok(await contains());
  await assert.rejects(deleteArt(firstArt));
  const changedArt = await previewArt();
  await call('sticker add', { art, x: 140, y: 50 });
  answer = 1;
  await assert.rejects(deleteArt(changedArt));
  assert.ok(await contains());
  const confirmed = await deleteArt(await previewArt());
  assert.equal(confirmed.deleted, true);
  assert.equal(confirmed.removed, 3);
  assert.equal(await contains(), false);
  assert.ok(!(await readBoard()).shapes.some(s => s.art === art));
  assert.ok((await readBoard()).shapes.some(s => s.art === 'bear-pencil'));
  assert.ok(!(await call('sticker list')).stickers.some(s => s.art === art));
  const unused = await sticker('import', '--file', file);
  assert.equal(unused.name, '参考图.gif');
  const unusedPlan = await sticker('delete', '--art', unused.art);
  assert.equal(unusedPlan.total, 0);
  assert.deepEqual(unusedPlan.dates, []);
  const deletedUnused = await sticker('delete', '--art', unused.art, '--version', unusedPlan.version);
  assert.equal(deletedUnused.deleted, true);
  assert.equal(deletedUnused.removed, 0);
  assert.match(warning.message, /未使用.*参考图/);
  // 长板经真实主机落盘，导出用测试色块代替离屏绘制，覆盖 PNG 分段、命名管道和文件防覆盖。
  const taller = await call('sketch update', { id: a.id, version: (await readBoard()).version, height: 20000 });
  assert.equal(taller.canvasHeight, 20000);
  assert.ok(taller.height <= 940);
  assert.ok(await notes._internals.settle());
  assert.equal((await readBoard()).canvasHeight, 20000);
  const { encodePng } = require('./sketch-export.cjs');
  const bands = [];
  town.exportSketch = async ({ item, scale, check }) => {
    check();
    assert.equal(JSON.parse(item.body).canvasHeight, 20000);
    assert.equal(scale, 2);
    const png = await encodePng(8, 1029, async (top, rows) => {
      bands.push(top);
      return { bitmap: Buffer.alloc(36 * rows, top ? 255 : 0), stride: 36 };
    });
    return { png };
  };
  const output = join(root, '长图.png');
  const save = async (...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', root, 'sketch', 'export', '--id', a.id,
      '--version', taller.version, '--output', output, ...args], { cwd: root, windowsHide: true })).stdout);
  await assert.rejects(save('--scale', '3'), /倍率/);
  await assert.rejects(call('sketch export', { id: a.id, version: 'old' }), /版本/);
  const rendered = await save();
  assert.deepEqual([rendered.width, rendered.height, rendered.output], [8, 1029, output]);
  const bytes = await fs.readFile(output);
  const chunks = [];
  for (let i = 8; i < bytes.length; i += 12 + bytes.readUInt32BE(i)) {
    if (bytes.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(bytes.subarray(i + 8, i + 8 + bytes.readUInt32BE(i)));
  }
  const pixels = require('node:zlib').inflateSync(Buffer.concat(chunks));
  assert.equal(pixels.length, 25 * 1029);
  assert.deepEqual([...pixels.subarray(25 * 1024, 25 * 1024 + 5)], [1, 255, 255, 255, 0]);
  await assert.rejects(save(), /已存在/);
  assert.deepEqual(bands, [0, 1024]);
  assert.equal((await fs.readFile(file)).toString('base64'), gif);
  assert.deepEqual(await list(), saved);
});
