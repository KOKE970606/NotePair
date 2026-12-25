// 两份独立单机库和本机管道，文件复制仅在本次临时目录内模拟 Drive 桌面版。
const test = require('node:test');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const { copyFile, mkdir, mkdtemp, readdir, realpath, rm, writeFile } = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const vm = require('node:vm');
const { createNotesDesktop } = require('./notes-local.cjs');
const { openPen } = require('./pen.cjs');

test('熊 CLI 文件夹同步：两台单机替身接续同一待办，收到带图涂鸦板与相纸，重开自动接收，停用不再发布',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'np-pair-')));
    const peers = [];
    t.after(async () => {
      for (const peer of peers) await peer.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    // 只改本次测试启动的单机子进程，连用户根、归档来源和 CLI 资料区也用替身。
    const profile = base => ({ HOME: base, USERPROFILE: base, APPDATA: base, LOCALAPPDATA: base, CODEX_HOME: join(base, '.codex'),
      DOUBEAR_CHECK_HOME: join(base, 'check') });
    const spawn = child.spawn;
    t.mock.method(child, 'spawn', (exe, args, opts) => spawn(exe, args, {
      ...opts, env: { ...opts.env, ...profile(root), DOUBEAR_AUTO_BACKUP: '0' },
    }));
    const { startSolo } = require('./public-edition.cjs');
    // 用真正的主进程回调，验证专用标头、固定接口及原有 JSON 请求头同时生效。
    const main = readFileSync(join(__dirname, 'main.cjs'), 'utf8');
    const bridge = main.slice(main.indexOf('folderSync: folderSyncEnabled ?'), main.indexOf('photoArchive: archiveEnabled ?'));
    const town = { paperWidth: () => 960, paperViewport: () => null, footprint: p => p, canEditPaper: () => true };
    async function computer(name) {
      const base = join(root, name), local = join(base, 'DouBearSolo'), desktop = join(local, 'desktop');
      const drive = join(base, '模拟同步');
      await mkdir(desktop, { recursive: true });
      await mkdir(drive);
      let host, notes, pipe;
      async function start() {
        host = await startSolo({ runtime: process.execPath, base: join(__dirname, '..'), root: join(local, 'journal'),
          nativeImage: {}, folderSync: true });
        const endpoint = host.url + '/api/admin/folder-sync';
        assert.equal((await host.fetch(endpoint)).status, 404);
        assert.equal((await fetch(endpoint, { headers: { 'x-notepair-cli': '1' } })).status, 404);
        notes = createNotesDesktop({ root: desktop, storeKey: 'doubear-solo', serverUrl: host.url, fetchImpl: host.fetch });
        assert.equal(await notes.start(), true);
        const { folderSync } = vm.runInNewContext('({' + bridge + '})', { personal: host, folderSyncEnabled: true });
        pipe = await openPen(desktop, { notes, town, available: () => true, folderSync });
      }
      async function close() {
        pipe?.close();
        await notes?.shutdown();
        await host?.stop();
        pipe = notes = host = null;
      }
      const cli = async (...args) => JSON.parse((await promisify(child.execFile)(process.execPath,
        [join(__dirname, 'cli/doubear.cjs'), '--target', 'solo', ...args],
        { env: profile(base), cwd: base, windowsHide: true })).stdout);
      async function wait(done) {
        let result;
        for (let i = 0; i < 60; i++) {
          result = await cli('sync', 'status');
          assert.notEqual(result.state, 'error', JSON.stringify(result));
          if (result.state === 'idle' && done(result)) return result;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.fail(JSON.stringify(result));
      }
      const peer = { start, close, cli, drive, wait, owner: () => notes.getVerifiedUserId(),
        image: (id, asset) => notes.sketchImageUrl(id, asset),
        settle: () => notes._internals.settle(), refresh: () => notes.start() };
      peers.push(peer);
      await start();
      assert.equal((await cli('sync', 'status')).enabled, false);
      assert.deepEqual(await readdir(drive), []);
      return peer;
    }
    async function deliver(from, to) {
      const known = new Set(await readdir(to.drive));
      for (const file of await readdir(from.drive)) {
        if (!known.has(file)) await copyFile(join(from.drive, file), join(to.drive, file));
      }
    }
    const a = await computer('甲'), b = await computer('乙');
    assert.notEqual(a.owner(), b.owner());
    const original = await a.cli('note', 'create', '--text', '# 花园\n- [ ] 给树苗浇水');
    const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    const file = join(root, '样本.gif');
    await writeFile(file, Buffer.from(gif, 'base64'));
    const board = await a.cli('sketch', 'create', '--title', '种植计划', '--json', JSON.stringify({
      shapes: [{ id: 's1', text: '种下' }, { id: 's2', text: '浇水' }], edges: [{ fromId: 's1', toId: 's2' }],
    }));
    await a.cli('sketch', 'image', 'add', '--id', board.id, '--version', board.version, '--file', file, '--width', '64');
    await a.cli('photo', 'add', '--file', file, '--caption', '第一天');
    assert.ok(await a.settle());
    for (const peer of peers) {
      assert.equal((await peer.cli('sync', 'enable', '--folder', peer.drive, '--confirm')).enabled, true);
      await peer.wait(s => peer === a ? s.publishedTotal > 0 : s.lastRun !== null);
    }
    const empty = await b.cli('sync', 'status');
    assert.equal(empty.receivedTotal, 0);
    await deliver(a, b);
    await b.cli('sync', 'now');
    await b.wait(s => s.receivedTotal > 0);
    await b.refresh();
    const photos = (await b.cli('photo', 'list')).photos;
    assert.equal(photos.length, 2);
    assert.equal(photos.find(p => !p.sketchId).caption, '第一天');
    const attached = photos.find(p => p.sketchId);
    const { sketch } = await b.cli('sketch', 'read', '--id', attached.sketchId);
    assert.equal(sketch.title, '种植计划');
    assert.equal(sketch.edges.length, 1);
    assert.ok(sketch.shapes.some(s => s.kind === 'image' && s.assetId === attached.id));
    assert.equal(await b.image(sketch.id, attached.id), 'data:image/gif;base64,' + gif);
    assert.equal((await readdir(b.drive)).filter(name => name.endsWith('.bin')).length, 1);
    const { id, date, version } = attached;
    const plan = await b.cli('photo', 'organize', '--json', JSON.stringify({
      items: [{ id, date, version, add: ['花圃'], caption: '树苗位置' }],
    }));
    assert.equal((await b.cli('photo', 'apply', '--id', plan.id)).applied, true);
    const list = await b.cli('note', 'list', '--query', '树苗');
    assert.equal(list.notes.length, 1);
    const { note } = await b.cli('note', 'read', '--id', list.notes[0].id);
    assert.equal(note.tasks[0].state, 'todo');
    await b.cli('note', 'task', '--id', note.id, '--version', note.version, '--line', '2', '--state', 'done');
    await b.cli('sync', 'now');
    await b.wait(s => s.publishedTotal > 0);
    await a.close();
    await deliver(b, a);
    await a.start();
    await a.wait(s => s.receivedTotal > 0);
    await a.refresh();
    const updated = await a.cli('note', 'read', '--id', original.id);
    assert.equal(updated.note.tasks[0].state, 'done');
    const tagged = (await a.cli('photo', 'list', '--tag', '花圃')).photos;
    assert.equal(tagged.length, 1);
    assert.equal(tagged[0].sketchId, board.id);
    assert.equal(tagged[0].caption, '树苗位置');
    // 两边离线各改一遍。即使入站事件恰好赶上本机待提交的编辑，也应保留两份。
    const remote = (await b.cli('note', 'read', '--id', note.id)).note;
    await a.cli('note', 'update', '--id', updated.note.id, '--version', updated.note.version, '--text', '花园北侧');
    await b.cli('note', 'update', '--id', remote.id, '--version', remote.version, '--text', '花园南侧');
    await b.cli('sync', 'now');
    await b.wait(s => s.published > 0);
    await deliver(b, a);
    await a.cli('sync', 'now');
    const conflict = await a.wait(s => s.conflicts === 1);
    assert.equal(conflict.conflictTotal, 1);
    await a.refresh();
    const both = (await a.cli('note', 'list', '--query', '花园')).notes;
    assert.deepEqual(both.map(p => p.preview).sort(), ['花园北侧', '花园南侧'].sort());
    assert.equal(both.find(p => p.id === original.id).preview, '花园北侧');
    await a.cli('sync', 'now');
    await a.wait(s => s.conflicts === 0 && s.conflictTotal === 1 && s.received === 0);
    assert.equal((await a.cli('sync', 'disable', '--confirm')).state, 'off');
    const files = await readdir(a.drive);
    await a.cli('jot', '留在甲机');
    await assert.rejects(a.cli('sync', 'now'), /sync status/);
    assert.deepEqual(await readdir(a.drive), files);
    assert.equal(readFileSync(file, 'base64'), gif);
  });
