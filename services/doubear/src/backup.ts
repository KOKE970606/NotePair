/**
 * 备份主机数据。库用 VACUUM INTO 拷一份（主机开着也行），相纸只在备份间按内容复用，其他文件照原样复制。
 * 主机每天自动备一份（AutoBackup），发布前、手动双击 备份.bat 也走这里（scripts/backup.mjs）。
 *
 * 四种备份各自有上限，各删各的旧份，互不挤占：
 *   每日 14 份、每月 12 份（每个月第一次自动备份算「每月」）、发布前 10 份、手动 10 份。
 * 文件夹名：<日期_时间>_<种类>[-说明]，例如 2026-11-25_000312_每日、2026-11-25_101500_发布前-0.3.1。
 * 只认这种名字的文件夹，别的（还原前-…、自己放进去的）一律不碰。
 */
import { createHash } from 'node:crypto';
import fs, { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type BackupKind = 'daily' | 'monthly' | 'release' | 'manual';

export const BACKUP_KINDS: Record<BackupKind, { label: string; keep: number }> = {
  daily: { label: '每日', keep: 14 },
  monthly: { label: '每月', keep: 12 },
  release: { label: '发布前', keep: 10 },
  manual: { label: '手动', keep: 10 },
};

/** 数据根里不进备份的：备份自己、安装包（发布时能重做）、思源时期的旧东西（不会再变）。 */
const SKIP_TOP = new Set(['backups', 'desktop-updates', 'siyuan']);
/** 正在用的库文件：上面已经一致地拷过一份，不照搬。 */
const LIVE_DB = /^doubear\.sqlite(-wal|-shm|-journal)?$/i;

/**
 * 递归复制。不用 fs.cpSync：Node 24 在 Windows 上，目标路径里有中文时它会把文件夹名写成乱码，
 * 中文多了还会让进程直接崩掉。
 */
export function copyTree(
  from: string, to: string,
  skip: (entry: string, dir: string) => boolean = () => false,
  copy: (src: string, dest: string) => void = copyFileSync,
): void {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) {
      if (skip(entry, from)) continue;
      copyTree(join(from, entry), join(to, entry), skip, copy);
    }
    return;
  }
  copy(from, to);
}

function measure(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { const m = measure(path); files += m.files; bytes += m.bytes; }
    else { files++; bytes += statSync(path).size; }
  }
  return { files, bytes };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 本机时间的「日期_时间」。 */
export function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** 某一种备份的文件夹名长什么样。 */
function kindPattern(kind: BackupKind): RegExp {
  return new RegExp(`^\\d{4}-\\d{2}-\\d{2}_\\d{6}_${BACKUP_KINDS[kind].label}(-.+)?$`);
}

function backupDirectories(into: string): string[] {
  try {
    return readdirSync(into, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (error) {
    // 初次备份还没有目录。权限和其他读取错误交由调用方处理。
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** 某一种备份现有哪些，新的在前。 */
export function listBackups(into: string, kind: BackupKind): string[] {
  const pattern = kindPattern(kind);
  return backupDirectories(into).filter((name) => pattern.test(name)).sort().reverse();
}

/** 管理页一次读齐四种目录，同一页只展示同一轮结果。 */
export function backupGroups(into: string) {
  const names = backupDirectories(into).sort().reverse();
  return (Object.keys(BACKUP_KINDS) as BackupKind[]).map((kind) => {
    const pattern = kindPattern(kind);
    return { kind, names: names.filter((name) => pattern.test(name)) };
  });
}

export function defaultBackupDir(root: string): string {
  return join(root, 'backups');
}

/** 包括目录本身。Windows 路径可能只有盘符或目录名大小写不同。 */
export function containsPath(dir: string, target: string): boolean {
  const path = relative(dir, target);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

// 每份备份都有完整的相纸目录。校验清单只放在备份根，不进主机数据或还原后的目录。
const PHOTO_INDEX = '.相纸校验.json';
const PHOTO_PATH = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/;
type Photo = { path: string; sha256: string; source: string; stored: string };
const photosDir = (base: string) => join(base, 'data', 'note-assets');
const hashPhoto = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

function photoIndex(backup: string): Photo[] | null {
  const file = join(backup, PHOTO_INDEX);
  if (!existsSync(file)) return null;
  const photos = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(photos) || photos.some((p) => !p || typeof p.path !== 'string' || !PHOTO_PATH.test(p.path)
      || typeof p.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(p.sha256))) throw new Error('相纸校验清单损坏');
  return photos;
}

// 以已拷出的库为准。备份期间若原图被删除，不能把少图的快照当成成功。
function requiredPhotos(db: DatabaseSync): Map<string, number> {
  const required = new Map<string, number>();
  const columns = new Set(db.prepare('PRAGMA table_info(note_assets)').all().map((row) => row.name));
  if (columns.size === 0) return required; // 还没有相纸的早期库。
  if (columns.has('purged') && db.prepare('SELECT 1 FROM note_assets WHERE purged = 2 LIMIT 1').get()) {
    throw new Error('有相纸正在删除，请待主机完成核对后重试备份');
  }
  const active = columns.has('deleted') ? ' WHERE deleted = 0' : '';
  for (const row of db.prepare('SELECT user_id, asset_id, ext, byte_size FROM note_assets' + active).iterate()) {
    const path = `${row.user_id}/${row.asset_id}.${row.ext}`;
    if (!PHOTO_PATH.test(path)) throw new Error('相纸路径异常');
    required.set(path, Number(row.byte_size));
  }
  return required;
}

function checkRequired(backup: string, required: Map<string, number>, photos: Photo[] | null): void {
  const indexed = photos && new Set(photos.map((photo) => photo.path));
  for (const [path, size] of required) {
    const file = lstatSync(join(photosDir(backup), path), { throwIfNoEntry: false });
    if (!file?.isFile() || file.size !== size || (indexed && !indexed.has(path))) {
      throw new Error('相纸缺失或大小不符，请检查原图后重试：' + path);
    }
  }
}

/** 在挪动现有数据之前逐张验算。旧备份没有清单，仍查库中相纸是否齐全。 */
export function verifyBackupPhotos(backup: string, db: DatabaseSync): void {
  const photos = photoIndex(backup);
  checkRequired(backup, requiredPhotos(db), photos);
  for (const { path, sha256 } of photos ?? []) {
    const file = join(photosDir(backup), path);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || hashPhoto(file) !== sha256) {
      throw new Error('相纸校验失败：' + path);
    }
  }
}

function photoStat(file: string) {
  const info = lstatSync(file, { bigint: true });
  if (!info.isFile()) throw new Error('相纸必须是普通文件：' + file);
  const id = [info.dev, info.ino].join(':');
  const stamp = [id, info.size, info.mtimeNs].join(':');
  return { id, stamp, source: stamp + ':' + info.ctimeNs };
}

function backupPhotos(root: string, work: string, into: string, required: Map<string, number>): number {
  const source = photosDir(root);
  const photos: Photo[] = [];
  let reused = 0;
  const byPath = new Map<string, Photo>();
  const byHash = new Map<string, { file: string; stored: string }>();
  const previous = backupGroups(into).flatMap(({ names }) => names).sort();
  // 通常最近一份就有全部原图。遇到新内容再向前找，最多读各份的清单一次。
  function loadPrevious() {
    while (previous.length) {
      const backup = join(into, previous.pop()!);
      let index: Photo[] | null;
      try { index = photoIndex(backup); } catch { continue; } // 清单不可用时不从这份复用。
      if (!index) continue;
      for (const photo of index) {
        if (!byPath.has(photo.path)) byPath.set(photo.path, photo);
        if (!byHash.has(photo.sha256)) byHash.set(photo.sha256, { file: join(photosDir(backup), photo.path), stored: photo.stored });
      }
      break;
    }
  }
  loadPrevious();
  function savePhoto(from: string, to: string) {
    const path = relative(source, from).split(sep).join('/');
    if (!PHOTO_PATH.test(path)) return copyFileSync(from, to);
    const live = photoStat(from);
    const last = byPath.get(path);
    // 相纸一经保存不再改写。文件标识、大小、写入和变更时间都未变时，复用上次的摘要。
    const sha256 = last && last.source === live.source ? last.sha256 : hashPhoto(from);
    while (!byHash.has(sha256) && previous.length) loadPrevious();
    const match = byHash.get(sha256);
    let linked = false;
    if (match) {
      try {
        const old = photoStat(match.file);
        // 创建硬链接会改变 ctime，所以备份端只比对标识、大小和写入时间。
        if (old.id !== live.id && (old.stamp === match.stored || hashPhoto(match.file) === sha256)) {
          fs.linkSync(match.file, to);
          linked = true;
          reused++;
        }
      } catch { /* 文件系统不支持硬链接、旧份已淘汰等情况都重新复制。 */ }
    }
    if (!linked) {
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      if (hashPhoto(to) !== sha256) throw new Error('相纸复制校验失败：' + path);
    }
    const stored = photoStat(to).stamp;
    photos.push({ path, sha256, source: live.source, stored });
    byHash.set(sha256, { file: to, stored });
  }
  if (existsSync(source)) copyTree(source, photosDir(work), (name) => name.startsWith('.') && name.endsWith('.tmp'), savePhoto);
  checkRequired(work, required, photos);
  writeFileSync(join(work, PHOTO_INDEX), JSON.stringify(photos), 'utf8');
  return reused;
}

/** 文件夹名里的「日期_时间」（本机时间）换成时刻；认不出就是 null。 */
export function backupTime(name: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})_/.exec(name);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 管理页看的一份备份（只读）：时间、文件数、大小。大小先读 说明.txt 里备份时记下的，
 * 读不到（旧份、被人改过）才现算一遍。
 */
export function describeBackup(into: string, name: string): { name: string; at: string | null; files: number | null; bytes: number | null } {
  const at = backupTime(name)?.toISOString() ?? null;
  const dir = join(into, name);
  try {
    const text = readFileSync(join(dir, '说明.txt'), 'utf8');
    const m = /文件：(\d+) 个，共 ([\d.]+) MB/.exec(text);
    if (m) return { name, at, files: Number(m[1]), bytes: Math.round(Number(m[2]) * 1024 * 1024) };
  } catch { /* 没有说明，现算 */ }
  try {
    const size = measure(dir);
    return { name, at, ...size };
  } catch {
    return { name, at, files: null, bytes: null };
  }
}

export type BackupResult = { path: string; name: string; users: number; notes: number; files: number; bytes: number; removed: string[] };

/** 备一份，再按这一种的上限删掉多出来的旧份。失败抛错，半截的备份会清掉。 */
export function backupNow(rootIn: string, opts: { kind: BackupKind; note?: string; to?: string; now?: Date }): BackupResult {
  const root = resolve(rootIn);
  const kind = BACKUP_KINDS[opts.kind];
  if (!kind) throw new Error(`没有这种备份：${opts.kind}`);
  const liveDb = join(root, 'data', 'doubear.sqlite');
  if (!existsSync(liveDb)) throw new Error(`没找到主机库：${liveDb}`);
  const into = resolve(opts.to || defaultBackupDir(root));
  if (!relative(root, into) || containsPath(join(root, 'data'), into) || containsPath(join(root, 'config'), into)) throw new Error('备份不能放进 data 或 config 里面');
  // 自定义目的地也要排除，避免复制正在写入的目录。
  const skipTarget = (name: string, dir: string) => relative(join(dir, name), into) === '';
  const note = opts.note ? String(opts.note).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) : '';
  const now = opts.now ?? new Date();
  const name = `${stamp(now)}_${kind.label}${note ? `-${note}` : ''}`;
  const final = join(into, name);
  if (existsSync(final)) throw new Error(`已经有这个备份了：${final}`);
  mkdirSync(into, { recursive: true });
  const work = mkdtempSync(join(into, `.正在备份-${name}-`));
  let users = 0;
  let notes = 0;
  let size = { files: 0, bytes: 0 };

  try {
    // 1. 库：只读打开、整库拷出，拷完自己查一遍。坏的备份不算备份。
    mkdirSync(join(work, 'data'));
    const copyDb = join(work, 'data', 'doubear.sqlite');
    const live = new DatabaseSync(liveDb, { readOnly: true });
    try {
      live.exec('PRAGMA busy_timeout = 10000;');
      live.prepare('VACUUM INTO ?').run(copyDb);
    } finally { live.close(); }
    const check = new DatabaseSync(copyDb, { readOnly: true });
    let integrity = '';
    let required: Map<string, number>;
    try {
      integrity = String((check.prepare('PRAGMA integrity_check').get() as any)?.integrity_check ?? '');
      users = Number((check.prepare('SELECT COUNT(*) AS c FROM users').get() as any)?.c ?? 0);
      notes = Number((check.prepare('SELECT COUNT(*) AS c FROM notes WHERE deleted = 0').get() as any)?.c ?? 0);
      required = requiredPhotos(check);
    } finally { check.close(); }
    if (integrity !== 'ok') throw new Error(`拷出来的库检查没过：${integrity}`);

    // 2. 相纸按内容去重，其余文件照原样复制。
    const reused = backupPhotos(root, work, into, required);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (SKIP_TOP.has(entry.name.toLowerCase()) || entry.name.startsWith('.') || skipTarget(entry.name, root)) continue;
      const from = join(root, entry.name);
      if (!relative(join(root, 'data'), from) && entry.isDirectory()) {
        for (const inner of readdirSync(from)) {
          if (relative(photosDir(root), join(from, inner)) && !LIVE_DB.test(inner)) copyTree(join(from, inner), join(work, 'data', inner));
        }
        continue;
      }
      copyTree(from, join(work, entry.name), skipTarget);
    }

    size = measure(work);
    writeFileSync(join(work, '说明.txt'), [
      `NotePair 数据备份（${kind.label}${note ? ` · ${note}` : ''}）`,
      `备份时间：${now.toLocaleString('zh-CN', { hour12: false })}`,
      `数据根：${root}`,
      `库检查：通过（${users} 个账号，${notes} 张没撕掉的便利贴）`,
      `文件：${size.files} 个，共 ${mb(size.bytes)}`,
      `相纸：复用 ${reused} 张。上方大小按整份计算，备份间可能共享原图，请勿直接编辑备份。`,
      `这一种最多留 ${kind.keep} 份，多了自动删最旧的。`,
      '',
      '这里有模型密钥和管理密码散列，和数据一样保管好，不要发给别人。',
      '还原：先双击 stop.bat 停掉主机，再在仓库里运行',
      `  node scripts/restore.mjs "${final}"`,
      '先看它要做什么，确认后加 --yes 才真的还原。原来的数据不会删，会挪到 backups\\还原前-<时间>\\。',
      '',
    ].join('\r\n'), 'utf8');
    renameSync(work, final);
  } catch (error) {
    try { rmSync(work, { recursive: true, force: true }); } catch { /* 清理失败不覆盖原始备份异常 */ }
    throw error;
  }

  // 3. 只删这一种里多出来的旧份。主备份已落盘成功，旧份清理失败不推翻本次结果。
  const removed: string[] = [];
  for (const old of listBackups(into, opts.kind).slice(kind.keep)) {
    try {
      rmSync(join(into, old), { recursive: true, force: true });
      removed.push(old);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
      console.error('旧备份清理失败，本次新备份已保留', old, code);
    }
  }
  return { path: final, name, users, notes, files: size.files, bytes: size.bytes, removed };
}

/**
 * 主机的每日自动备份：每一拍看一眼，今天还没自动备过就备一份。
 * 这个月还没有「每月」那份时，今天这份就算「每月」（主机哪天停着也不会漏掉一个月）。
 * 失败了记一笔，过一阵再试；不影响主机别的事。
 */
export class AutoBackup {
  private running = false;
  private retryAt = 0;
  lastResult: { at: string; ok: boolean; name?: string; error?: string } | null = null;

  private readonly root: string;
  private readonly onError: (message: string) => void;
  private readonly now: () => Date;
  private readonly retryMs: number;

  constructor(root: string, onError: (message: string) => void = () => {}, now: () => Date = () => new Date(), retryMs = 10 * 60 * 1000) {
    this.root = root;
    this.onError = onError;
    this.now = now;
    this.retryMs = retryMs;
  }

  /** 今天该备哪一种；今天已经备过就是 null。 */
  due(d = this.now()): BackupKind | null {
    const today = stamp(d).slice(0, 10);
    const month = today.slice(0, 7);
    const names = backupDirectories(defaultBackupDir(this.root));
    const daily = kindPattern('daily');
    const monthly = kindPattern('monthly');
    if (names.some((n) => n.startsWith(today) && (daily.test(n) || monthly.test(n)))) return null;
    return names.some((n) => n.startsWith(month) && monthly.test(n)) ? 'daily' : 'monthly';
  }

  tick(): BackupResult | null {
    if (this.running || Date.now() < this.retryAt) return null;
    this.running = true;
    try {
      const now = this.now();
      const kind = this.due(now);
      if (!kind) return null;
      const result = backupNow(this.root, { kind, now });
      this.lastResult = { at: new Date().toISOString(), ok: true, name: result.name };
      this.retryAt = 0;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastResult = { at: new Date().toISOString(), ok: false, error: message };
      this.retryAt = Date.now() + this.retryMs;
      this.onError(message);
      return null;
    } finally {
      this.running = false;
    }
  }
}
