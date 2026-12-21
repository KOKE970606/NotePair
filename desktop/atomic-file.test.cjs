// 写文件工具：成功、覆盖、不留临时文件、出错就抛。各调用处写出去的字节和原来一样。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeDurable, writeTextSync } = require('./atomic-file.cjs');
const { LocalNoteStore } = require('./notes-local.cjs');
const { createLetterReads } = require('./letter-reads.cjs');
const { createKeyCount } = require('./keycount.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-atomic-'));
}

function tmpNames(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (name.name.includes('.tmp')) out.push(name.name);
    if (name.isDirectory()) out.push(...tmpNames(path.join(dir, name.name)));
  }
  return out;
}

test('writeDurable: 写成功、覆盖、没有遗留临时文件', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'note.json');
    await writeDurable(file, '甲\n');
    assert.equal(fs.readFileSync(file, 'utf8'), '甲\n');
    const bytes = Buffer.from([1, 2, 3, 255]);
    await writeDurable(file, bytes);
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('writeDurable: 目录不存在就抛', async () => {
  const dir = tempDir();
  try {
    await assert.rejects(writeDurable(path.join(dir, 'missing', 'a.json'), 'x'));
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('writeTextSync: 写成功、覆盖、会建目录、没有遗留临时文件', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'nested', 'pet.json');
    writeTextSync(file, '第一份\n');
    assert.equal(fs.readFileSync(file, 'utf8'), '第一份\n');
    writeTextSync(file, '第二份\n');
    assert.equal(fs.readFileSync(file, 'utf8'), '第二份\n');
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('writeTextSync: 目录建不出来就抛', () => {
  const dir = tempDir();
  try {
    const blocked = path.join(dir, 'blocked');
    fs.writeFileSync(blocked, 'x');
    assert.throws(() => writeTextSync(path.join(blocked, 'a.json'), '{}'));
    assert.equal(fs.readFileSync(blocked, 'utf8'), 'x');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('LocalNoteStore: 贴、原图、原图记录的字节不变', async () => {
  const dir = tempDir();
  try {
    const store = new LocalNoteStore(dir, 'http://127.0.0.1:9');
    const record = {
      noteId: 'n1', ownerId: 'user-1', workDate: '2026-11-24', source: null, created: true,
      synced: { body: '甲' }, desired: { body: '乙' }, op: null, updatedAt: '2026-11-24T00:00:00.000Z',
    };
    await store.write('user-1', record);
    const noteFile = path.join(store.userDir('user-1'), 'n1.json');
    const noteText = `${JSON.stringify({
      v: 1, noteId: 'n1', ownerId: 'user-1', workDate: '2026-11-24', source: null, created: true,
      synced: { body: '甲' }, desired: { body: '乙' }, op: null, updatedAt: '2026-11-24T00:00:00.000Z',
    })}\n`;
    assert.equal(fs.readFileSync(noteFile, 'utf8'), noteText);

    const bytes = Buffer.from([9, 8, 7]);
    await store.writeAssetBytes('user-1', 'pic-1', bytes);
    assert.deepEqual(fs.readFileSync(path.join(store.assetDir('user-1'), 'pic-1')), bytes);

    const asset = {
      assetId: 'pic-1', opId: 'op-1', ownerId: 'user-1', noteId: undefined, createNoteId: 'n1',
      syncedNoteId: null, workDate: '2026-11-24', name: '图.png', mime: 'image/png', ext: 'png',
      placement: { x: 1 }, createPlacement: { x: 1 }, syncedPlacement: null, rowVersion: 0,
      syncedDeleted: false, change: null, conflict: null, uploaded: false, deleted: false,
    };
    await store.writeAssetRecord('user-1', asset);
    const metaText = `${JSON.stringify({
      v: 1, assetId: 'pic-1', opId: 'op-1', ownerId: 'user-1', noteId: null, createNoteId: 'n1',
      syncedNoteId: null, workDate: '2026-11-24', name: '图.png', mime: 'image/png', ext: 'png',
      placement: { x: 1 }, createPlacement: { x: 1 }, syncedPlacement: null, rowVersion: 0,
      syncedDeleted: false, change: null, conflict: null, uploaded: false, deleted: false,
    })}\n`;
    assert.equal(fs.readFileSync(path.join(store.assetDir('user-1'), 'meta', 'pic-1.json'), 'utf8'), metaText);
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('来信读过记号仍是紧凑 JSON', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'letters-read.json');
    const key = '0.2.0@2026-11-18T03:00:00.000Z';
    const reads = createLetterReads(file);
    reads.mark(key, [{ key }]);
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ read: [key] }));
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('键鼠次数仍是紧凑 JSON，写成功才算存过', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'keys.json');
    const { EventEmitter } = require('node:events');
    const count = createKeyCount({
      file,
      now: () => new Date(2026, 10, 24, 8, 0, 0),
      exe: process.execPath,
      spawn() {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stdout.setEncoding = () => {};
        child.stdin = { end() {} };
        child.kill = () => child.emit('exit', 0);
        setImmediate(() => child.stdout.emit('data', 'ready\n2 3\n'));
        return child;
      },
      timers: { setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} },
    });
    count.start();
    await new Promise((done) => setImmediate(done));
    await count.stop();
    const text = fs.readFileSync(file, 'utf8');
    const state = JSON.parse(text);
    assert.equal(text, JSON.stringify(state));
    assert.equal(text.endsWith('\n'), false);
    assert.deepEqual(state.days['2026-11-24']['8'], [2, 3]);
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('桌宠位置和更新状态仍是两格缩进加换行', () => {
  const dir = tempDir();
  try {
    const value = { x: 12, y: 34, size: '75%' };
    const pretty = `${JSON.stringify(value, null, 2)}\n`;
    const call = 'writeTextSync(file, `${JSON.stringify(value, null, 2)}\\n`)';
    for (const name of ['main.cjs', 'updater.cjs']) {
      const src = fs.readFileSync(path.join(__dirname, name), 'utf8');
      assert.ok(src.includes(call), `${name} 的 writeJson 要交给 writeTextSync，并保持两格缩进加换行`);
    }
    const file = path.join(dir, 'pet.json');
    writeTextSync(file, pretty);
    assert.equal(fs.readFileSync(file, 'utf8'), pretty);
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "x": 12,\n  "y": 34,\n  "size": "75%"\n}\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('R3: writeDurable / writeTextSync 同毫秒并发独占写无冲突，失败后清理临时文件不残留', async () => {
  const dir = tempDir();
  try {
    const target = path.join(dir, 'concurrent.json');
    await Promise.all(Array.from({ length: 5 }, (_, i) => writeDurable(target, JSON.stringify({ i }))));
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.ok(parsed.i >= 0 && parsed.i < 5);
    assert.deepEqual(tmpNames(dir), []);

    // 目标已是目录时 rename 失败，应抛原错并清理本次创建的临时文件
    const dirTarget = path.join(dir, 'as-dir');
    fs.mkdirSync(dirTarget);
    await assert.rejects(writeDurable(dirTarget, 'bad'));
    assert.throws(() => writeTextSync(dirTarget, 'bad'));
    assert.deepEqual(tmpNames(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});
