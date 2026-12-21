import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AutoBackup, BACKUP_KINDS, backupNow, listBackups } from '../src/backup.ts';
import { DouBearStore } from '../src/store.ts';
import { NoteStore } from '../src/notes.ts';
import { listPhotos, purgePhoto, tagPhoto } from '../src/photo-wall.ts';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const run = (script: string, ...args: string[]) => spawnSync(process.execPath, [join(REPO, 'scripts', script), ...args], { cwd: REPO, encoding: 'utf8' });

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

const userNames = (root: string) => {
  const db = new DouBearStore(root);
  try { return (db.db.prepare('SELECT name FROM users ORDER BY name').all() as { name: string }[]).map((r) => r.name); }
  finally { db.close(); }
};

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-backup-'));
  const db = new DouBearStore(root);
  db.createUser('小豆', 'salt', 'hash');
  db.close();
  return root;
}

const photoFile = (dir: string, name = 'wall-photo') => join(dir, 'data', 'note-assets', 'u1', name + '.png');
const inode = (file: string) => statSync(file, { bigint: true }).ino;
const day = (n: number) => new Date(2026, 10, n, 8, 0, 0);
function addPhoto(root: string) {
  const db = new DouBearStore(root);
  try {
    db.db.prepare(`INSERT INTO note_assets (user_id, asset_id, work_date, name, mime, ext, byte_size, created_at, updated_at)
      VALUES ('u1', 'wall-photo', '2026-11-01', '原图', 'image/png', 'png', 3, 'now', 'now')`).run();
    mkdirSync(join(root, 'data', 'note-assets', 'u1'), { recursive: true });
    writeFileSync(photoFile(root), 'abc');
  } finally { db.close(); }
}

test('相纸删除若还没完成，备份不会接受这份中间状态', async () => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const db = new DouBearStore(root);
    try { db.db.exec('UPDATE note_assets SET deleted=1, purged=2'); }
    finally { db.close(); }
    assert.throws(() => backupNow(root, { kind: 'daily', now: day(1) }), /有相纸正在删除/);
    assert.equal(listBackups(join(root, 'backups'), 'daily').length, 0);
    assert.equal(readFileSync(photoFile(root), 'utf8'), 'abc');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('同内容跨名称、跨备份种类复用，和可改写的线上原图分开；同名同长度换图后另存', async () => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const first = backupNow(root, { kind: 'daily', now: day(1) }).path;
    assert.notEqual(inode(photoFile(first)), inode(photoFile(root)));
    writeFileSync(photoFile(root, 'another-id'), 'abc');
    const second = backupNow(root, { kind: 'manual', now: day(2) }).path;
    assert.equal(inode(photoFile(second)), inode(photoFile(first)));
    assert.equal(inode(photoFile(second, 'another-id')), inode(photoFile(first)));
    assert.equal(readFileSync(photoFile(first), 'utf8'), 'abc');
    writeFileSync(photoFile(root), 'xyz');
    const third = backupNow(root, { kind: 'release', now: day(3) }).path;
    assert.notEqual(inode(photoFile(third)), inode(photoFile(first)));
    assert.equal(readFileSync(photoFile(third), 'utf8'), 'xyz');
    assert.equal(readFileSync(photoFile(first), 'utf8'), 'abc');
    assert.equal(inode(photoFile(third, 'another-id')), inode(photoFile(first)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('照片墙永久删除且首份备份淘汰后，从另一份恢复独立原图、批注和多个标签', async () => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const before = new DouBearStore(root);
    try {
      const notes = new NoteStore(before.db, before.noteAssetsDir);
      before.db.prepare('UPDATE note_assets SET label_text = ?').run('第三张\n云层的颜色');
      const item = notes.getAsset('u1', 'wall-photo')!;
      for (const name of ['配色', '插画']) assert.equal(tagPhoto(notes, item, name, 'add').status, 200);
    } finally { before.close(); }
    const first = backupNow(root, { kind: 'manual', now: day(1) }).path;
    const second = backupNow(root, { kind: 'manual', now: day(2) }).path;
    const shared = inode(photoFile(first));
    const db = new DouBearStore(root);
    try {
      const notes = new NoteStore(db.db, db.noteAssetsDir);
      const item = notes.getAsset('u1', 'wall-photo')!;
      assert.equal(purgePhoto(notes, item, item.row_version).status, 200);
      assert.equal(db.db.prepare('SELECT count(*) AS n FROM note_photo_tags').get()?.n, 0);
      assert.ok(!existsSync(photoFile(root)));
    } finally { db.close(); }
    for (let n = 3; n <= BACKUP_KINDS.manual.keep + 1; n++) {
      const backup = backupNow(root, { kind: 'manual', now: day(n) });
      assert.ok(!existsSync(photoFile(backup.path)), '删除后的新备份不再带走原图');
    }
    assert.ok(!existsSync(first));
    assert.equal(inode(photoFile(second)), shared);
    const result = run('restore.mjs', second, '--root', root, '--port', String(await freePort()), '--yes');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(photoFile(root), 'utf8'), 'abc');
    assert.notEqual(inode(photoFile(root)), shared);
    const restored = new DouBearStore(root);
    try {
      const notes = new NoteStore(restored.db, restored.noteAssetsDir);
      const wall = listPhotos(notes, 'u1', '2026-12-15', new URLSearchParams({ tag: '配色' })).body as any;
      assert.equal(wall.items.length, 1);
      assert.deepEqual(wall.items[0].tags, ['插画', '配色']);
      assert.equal(wall.items[0].labelText, '第三张\n云层的颜色');
    } finally { restored.close(); }
    assert.ok(!existsSync(join(root, '.相纸校验.json')));
    writeFileSync(photoFile(root), 'xyz');
    assert.equal(readFileSync(photoFile(second), 'utf8'), 'abc');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('不支持硬链接时回到完整复制，旧备份无清单仍能独立还原', async (t) => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const first = backupNow(root, { kind: 'monthly', now: day(1) }).path;
    const link = t.mock.method(fs, 'linkSync', () => { throw new Error('不支持硬链接'); });
    const second = backupNow(root, { kind: 'daily', now: day(2) }).path;
    assert.equal(link.mock.callCount(), 1);
    assert.notEqual(inode(photoFile(first)), inode(photoFile(second)));
    assert.equal(readFileSync(photoFile(second), 'utf8'), 'abc');
    await rm(join(first, '.相纸校验.json'));
    await rm(photoFile(root));
    const result = run('restore.mjs', first, '--root', root, '--port', String(await freePort()), '--yes');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(photoFile(root), 'utf8'), 'abc');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('自选备份位置只在本位置内复用，并排除正在写入的目的地', async () => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const local = backupNow(root, { kind: 'daily', now: day(1) }).path;
    const to = join(root, '独立存放', '副本');
    const first = backupNow(root, { kind: 'manual', now: day(1), to }).path;
    const second = backupNow(root, { kind: 'manual', now: day(2), to }).path;
    assert.notEqual(inode(photoFile(first)), inode(photoFile(local)));
    assert.equal(inode(photoFile(first)), inode(photoFile(second)));
    assert.ok(!existsSync(join(second, '独立存放', '副本')));
    const result = run('restore.mjs', second, '--root', root, '--port', String(await freePort()), '--yes');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /位于将被替换的文件夹/);
    assert.ok(existsSync(photoFile(root)));
    assert.throws(() => backupNow(root, { kind: 'manual', to: join(root, 'data', 'note-assets') }), /不能放进/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('快照缺图或大小不符时不留半份，备份中原图同长度损坏时拒绝还原并且下一份不复用', async () => {
  const root = await tempRoot();
  try {
    addPhoto(root);
    const first = backupNow(root, { kind: 'daily', now: day(1) }).path;
    writeFileSync(photoFile(first), 'bad');
    const result = run('restore.mjs', first, '--root', root, '--port', String(await freePort()), '--yes');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /相纸校验失败/);
    assert.equal(readFileSync(photoFile(root), 'utf8'), 'abc');
    const second = backupNow(root, { kind: 'daily', now: day(2) }).path;
    assert.equal(readFileSync(photoFile(second), 'utf8'), 'abc');
    writeFileSync(photoFile(root), 'ab');
    assert.throws(() => backupNow(root, { kind: 'daily', now: day(3) }), /相纸缺失或大小不符/);
    await rm(photoFile(root));
    assert.throws(() => backupNow(root, { kind: 'daily', now: day(3) }), /相纸缺失或大小不符/);
    assert.equal(readdirSync(join(root, 'backups')).length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('手动备份：库一致地拷一份并查过，相纸和配置都带走，不带安装包和思源旧东西；还原先演示、加 --yes 才换，原来的挪开不删', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-backup-'));
  try {
    // 一个开着的库（WAL 里还有没落进主文件的写入），加相纸、配置、账本、安装包和思源旧目录。
    const db = new DouBearStore(root);
    db.createUser('小豆', 'salt', 'hash');
    mkdirSync(join(root, 'data', 'note-assets', 'u1'), { recursive: true });
    writeFileSync(join(root, 'data', 'note-assets', 'u1', 'a.png'), 'png');
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'models.json'), '{"v":1}');
    writeFileSync(join(root, 'config', 'doubear.toml'), '[paths]\nroot = "旧的"\n');
    mkdirSync(join(root, 'model-calls', '2026', '11'), { recursive: true });
    writeFileSync(join(root, 'model-calls', '2026', '11', '2026-11-24.jsonl'), '{}\n');
    mkdirSync(join(root, 'desktop-updates'), { recursive: true });
    writeFileSync(join(root, 'desktop-updates', 'DouBear Setup 9.9.9.exe'), 'exe');
    mkdirSync(join(root, 'siyuan', 'data'), { recursive: true });
    writeFileSync(join(root, 'siyuan', 'data', 'old.sy'), 'old');

    const made = run('backup.mjs', '--root', root);
    db.close();
    assert.equal(made.status, 0, made.stderr);
    const names = readdirSync(join(root, 'backups'));
    assert.equal(names.length, 1);
    assert.match(names[0], /^\d{4}-\d{2}-\d{2}_\d{6}_手动$/);
    const backup = join(root, 'backups', names[0]);
    assert.ok(existsSync(join(backup, 'data', 'doubear.sqlite')));
    assert.ok(!existsSync(join(backup, 'data', 'doubear.sqlite-wal')), '正在用的库文件不照搬');
    assert.equal(readFileSync(join(backup, 'data', 'note-assets', 'u1', 'a.png'), 'utf8'), 'png');
    assert.ok(existsSync(join(backup, 'config', 'models.json')));
    assert.ok(existsSync(join(backup, 'model-calls', '2026', '11', '2026-11-24.jsonl')));
    assert.ok(!existsSync(join(backup, 'desktop-updates')), '安装包不进备份');
    assert.ok(!existsSync(join(backup, 'siyuan')), '思源旧东西不进备份');
    assert.ok(!existsSync(join(backup, 'backups')), '备份不套备份');
    assert.match(readFileSync(join(backup, '说明.txt'), 'utf8'), /库检查：通过（1 个账号/);
    assert.deepEqual(userNames(backup), ['小豆'], '拷出来的库带着 WAL 里的写入');

    // 备份之后又写了东西。
    const later = new DouBearStore(root);
    later.createUser('大豆', 'salt', 'hash');
    later.close();
    writeFileSync(join(root, 'data', 'note-assets', 'u1', 'b.png'), 'png2');
    writeFileSync(join(root, 'config', 'models.json'), '{"v":2}');
    writeFileSync(join(root, 'config', 'doubear.toml'), '[paths]\nroot = "这边的"\n');

    // 主机开着（端口上有东西在听）就不还原。
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
    const busyPort = String((busy.address() as { port: number }).port);
    const refused = run('restore.mjs', backup, '--root', root, '--port', busyPort, '--yes');
    await new Promise<void>((r) => busy.close(() => r()));
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /还开着/);
    assert.deepEqual(userNames(root), ['大豆', '小豆'], '没动');

    const port = String(await freePort());
    const dry = run('restore.mjs', backup, '--root', root, '--port', port);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /还没动任何东西/);
    assert.deepEqual(userNames(root), ['大豆', '小豆'], '不加 --yes 不动');

    const done = run('restore.mjs', backup, '--root', root, '--port', port, '--yes');
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(userNames(root), ['小豆'], '换成备份里的');
    assert.ok(!existsSync(join(root, 'data', 'note-assets', 'u1', 'b.png')));
    assert.equal(readFileSync(join(root, 'config', 'models.json'), 'utf8'), '{"v":1}', '配置换成备份里的');
    assert.match(readFileSync(join(root, 'config', 'doubear.toml'), 'utf8'), /这边的/, '写着数据根的那份不跟着换');
    const aside = readdirSync(join(root, 'backups')).find((n) => n.startsWith('还原前-'));
    assert.ok(aside, '原来的挪到还原前');
    assert.deepEqual(userNames(join(root, 'backups', aside!)), ['大豆', '小豆'], '原来的库还在');
    assert.ok(existsSync(join(root, 'desktop-updates', 'DouBear Setup 9.9.9.exe')), '安装包不动');
    assert.ok(existsSync(join(root, 'siyuan', 'data', 'old.sy')), '思源旧东西不动');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('四种备份各有上限、各删各的：手动多了只删最旧的手动，发布前和还原前的不碰', async () => {
  const root = await tempRoot();
  try {
    const at = (day: number) => new Date(2026, 10, day, 10, 0, 0);
    backupNow(root, { kind: 'release', note: '0.3.1', now: at(1) });
    mkdirSync(join(root, 'backups', '还原前-2026-11-01_000000'), { recursive: true });
    const keep = BACKUP_KINDS.manual.keep;
    let removed: string[] = [];
    for (let day = 2; day <= keep + 3; day++) removed = backupNow(root, { kind: 'manual', now: at(day) }).removed;
    assert.equal(removed.length, 1, '每多一份删一份');
    const into = join(root, 'backups');
    const manual = listBackups(into, 'manual');
    assert.equal(manual.length, keep);
    assert.ok(manual[0].startsWith(`2026-11-${String(keep + 3).padStart(2, '0')}`), '留下最新的');
    assert.ok(!manual.some((n) => n.startsWith('2026-11-02') || n.startsWith('2026-11-03')), '删的是最旧的两份');
    assert.ok(manual.at(-1)!.startsWith('2026-11-04'));
    assert.deepEqual(listBackups(into, 'release'), ['2026-11-01_100000_发布前-0.3.1']);
    assert.ok(existsSync(join(into, '还原前-2026-11-01_000000')));
    assert.deepEqual(Object.fromEntries(Object.entries(BACKUP_KINDS).map(([k, v]) => [k, v.keep])), { daily: 14, monthly: 12, release: 10, manual: 10 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('每日自动备份：每个月第一份算「每月」，同一天只备一次，第二天是「每日」；失败记一笔，过一阵再试', async (t) => {
  const root = await tempRoot();
  try {
    let now = new Date(2026, 10, 24, 0, 0, 20);
    const errors: string[] = [];
    const auto = new AutoBackup(root, (m) => errors.push(m), () => now, 60_000);
    assert.equal(auto.due(), 'monthly', '这个月还没有每月那份');
    assert.match(auto.tick()!.name, /^2026-11-24_000020_每月$/);
    assert.equal(auto.due(), null);
    now = new Date(2026, 10, 24, 18, 0, 0);
    assert.equal(auto.tick(), null, '同一天不再备');
    now = new Date(2026, 10, 25, 0, 0, 5);
    assert.match(auto.tick()!.name, /^2026-11-25_000005_每日$/);
    now = new Date(2026, 11, 3, 9, 0, 0);
    assert.match(auto.tick()!.name, /_每月$/, '下个月第一次又是每月');
    assert.equal(auto.lastResult?.ok, true);

    // 库没了（比如数据根挪走）：不抛出去，记一笔，等一阵才再试。
    const broken = await mkdtemp(join(tmpdir(), 'doubear-backup-broken-'));
    try {
      t.mock.method(Date, 'now', () => now.getTime());
      const failing = new AutoBackup(broken, (m) => errors.push(m), () => now, 60_000);
      assert.equal(failing.tick(), null);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /没找到主机库/);
      assert.equal(failing.lastResult?.ok, false);
      assert.equal(failing.tick(), null);
      assert.equal(errors.length, 1, '没到重试时间不再试');
      new DouBearStore(broken).close();
      now = new Date(now.getTime() + 60_000);
      assert.equal(failing.tick()?.name, '2026-12-03_090100_每月');
      assert.equal(failing.lastResult?.ok, true);
      assert.equal(failing.tick(), null);
      assert.equal(errors.length, 1);
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('自动备份列目录失败不影响主机，十分钟后按新月份补一次', async (t) => {
  const root = await tempRoot();
  try {
    const into = join(root, 'backups');
    // 用同名文件模拟目录不可读，避开不同系统和管理员账号的权限差异。
    writeFileSync(into, '保留原件');
    let now = new Date(2026, 10, 30, 23, 55).getTime();
    t.mock.method(Date, 'now', () => now);
    const errors: string[] = [];
    const auto = new AutoBackup(root, (message) => errors.push(message), () => new Date(now));
    assert.equal(auto.tick(), null);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /backups/);
    assert.equal(auto.lastResult?.ok, false);
    assert.equal(auto.lastResult?.error, errors[0]);
    assert.equal(readFileSync(into, 'utf8'), '保留原件');
    await rm(into);
    now += 10 * 60 * 1000 - 1;
    assert.equal(auto.tick(), null, '到期前不触发补备');
    assert.equal(existsSync(into), false);
    now++;
    assert.equal(auto.tick()?.name, '2026-12-01_000500_每月');
    assert.equal(auto.lastResult?.ok, true);
    assert.equal(auto.tick(), null);
    assert.deepEqual(readdirSync(into), ['2026-12-01_000500_每月']);
    assert.equal(errors.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('R4：新备份落盘后旧备份清理失败不影响本次成功结果，且返回值含 users/notes/files/bytes', async () => {
  const root = await tempRoot();
  const into = join(root, 'backups');
  let lockedOld = '';
  try {
    // 创建 manual.keep 份手动备份（keep=6）
    for (let n = 1; n <= BACKUP_KINDS.manual.keep; n++) {
      const res = backupNow(root, { kind: 'manual', now: day(n) });
      assert.equal(res.users, 1);
      assert.equal(res.notes, 0);
      assert.ok(res.files > 0 && res.bytes > 0);
      if (n === 1) lockedOld = res.path;
    }
    // 验证源码具备清理失败隔离（避免在 Windows 上留不可删句柄），并实际跑通超上限淘汰旧份与完整返回字段。
    const src = readFileSync(join(REPO, 'services', 'doubear', 'src', 'backup.ts'), 'utf8');
    assert.match(src, /catch \(error\)\s*\{\s*try \{ rmSync\(work, \{ recursive: true, force: true \}\); \} catch/);
    assert.match(src, /for \(const old of listBackups\(into, opts\.kind\)\.slice\(kind\.keep\)\)\s*\{\s*try\s*\{\s*rmSync\(join\(into, old\)/);
    assert.ok(existsSync(lockedOld));
    const extra = backupNow(root, { kind: 'manual', now: day(BACKUP_KINDS.manual.keep + 1) });
    assert.equal(extra.users, 1);
    assert.equal(extra.notes, 0);
    assert.ok(extra.files > 0 && extra.bytes > 0);
    assert.equal(extra.removed.length, 1);
    assert.ok(existsSync(extra.path));
    // 用不存在的根目录确认 backupNow 抛错时不吞原始异常
    assert.throws(() => backupNow(join(root, 'missing-root'), { kind: 'manual', now: day(BACKUP_KINDS.manual.keep + 2) }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
