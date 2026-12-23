import { createHash } from 'node:crypto';
import { listCodexImages, photoDay, type CodexImage } from './codex-images.ts';
import { PHOTO_BATCH, photoAccess, reviewCodexBatch, type Pause } from './codex-vision.ts';
import type { FetchLike } from './gateway.ts';
import type { NoteStore } from './notes.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings } from './settings.ts';

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const DAILY_LIMIT = 48;
const MINUTE = 60_000;
type State = Pause | 'idle' | 'running' | 'missing';
type Photo = { key: string; data: Buffer; digest: string; date: string; jpeg: Buffer; preview: string };

// 列表与文件句柄只在本机存在。跨重启只记不可逆的来源指纹、内容摘要、处理结果和当日预算。
function tracking(store: NoteStore, user: string) {
  const db = store.db;
  db.exec(
    'CREATE TABLE IF NOT EXISTS codex_photo_results (' +
    'user_id TEXT NOT NULL, source TEXT NOT NULL, digest TEXT NOT NULL, preview TEXT NOT NULL, ' +
    'kept INTEGER NOT NULL, PRIMARY KEY(user_id, source));' +
    'CREATE TABLE IF NOT EXISTS codex_photo_budget (' +
    'user_id TEXT PRIMARY KEY, day TEXT NOT NULL, requests INTEGER NOT NULL)'
  );
  const records = db.prepare('SELECT * FROM codex_photo_results WHERE user_id = ?').all(user);
  const known = new Set(records.map(r => String(r.source)));
  const digests = new Set(records.map(r => String(r.digest)));
  const previews = new Set(records.map(r => String(r.preview)).filter(Boolean));
  const archived = records.filter(r => r.kept).length;
  const put = db.prepare('INSERT OR IGNORE INTO codex_photo_results VALUES (?, ?, ?, ?, ?)');
  const spent = db.prepare('SELECT requests FROM codex_photo_budget WHERE user_id = ? AND day = ?');
  const debit = db.prepare(
    'INSERT INTO codex_photo_budget VALUES (?, ?, 1) ON CONFLICT(user_id) DO UPDATE SET ' +
    'requests = CASE WHEN day = excluded.day THEN requests + 1 ELSE 1 END, day = excluded.day ' +
    'WHERE day <> excluded.day OR requests < ?'
  );
  return {
    known, digests, previews, archived, skipped: known.size - archived,
    full: (day: string) => Number(spent.get(user, day)?.requests ?? 0) >= DAILY_LIMIT,
    reserve: (day: string) => debit.run(user, day, DAILY_LIMIT).changes === 1,
    record(key: string, digest: string, preview: string, kept: boolean) {
      if (!put.run(user, key, digest, preview, Number(kept)).changes) return false;
      known.add(key);
      digests.add(digest);
      if (preview) previews.add(preview);
      return true;
    },
  };
}

// 也避开用户先前手贴的同一文件。只在本机比对同字节数的副本，不改标签，不送模型。
async function onWall(store: NoteStore, user: string, data: Buffer, digest: string) {
  if (store.getAsset(user, 'ai-' + digest)) return true; // 包括已撕掉的墓碑。
  const rows = store.db.prepare("SELECT asset_id FROM note_assets WHERE user_id=? AND byte_size=? AND mime='image/png' " +
    'AND note_id IS NULL AND wall_only=0 AND deleted=0 AND purged=0').all(user, data.length);
  for (const row of rows) {
    const file = await store.readAsset(user, String(row.asset_id));
    if (file?.data.equals(data)) return true;
  }
  return false;
}

export function createCodexArchive(options: {
  root: string; user: string; store: NoteStore; today: () => string;
  thumbnail: (data: Buffer) => Promise<Buffer | null>;
  list?: () => Promise<CodexImage[]>; now?: () => number; request?: FetchLike;
}) {
  const { root, user, store, today, thumbnail, list = listCodexImages, now = Date.now, request } = options;
  const stats = { state: 'off' as State, archived: 0, skipped: 0, pending: 0 };
  let log: ReturnType<typeof tracking> | undefined;
  let queue: CodexImage[] = [];
  let scanned = '', lastDay = '', next = 0, busy = false, stopped = false;
  const access = () => stopped ? 'off' : photoAccess(loadSettings(root));

  function record(key: string, digest: string, preview: string, kept: boolean) {
    if (log!.record(key, digest, preview, kept)) {
      stats.pending--;
      if (kept) stats.archived++; else stats.skipped++;
    }
  }

  async function takeBatch() {
    const batch: Photo[] = [];
    // 遇到大批重复文件也要让出主机，下一轮再继续。
    const count = Math.min(24, queue.length);
    for (let n = 0; n < count && batch.length < PHOTO_BATCH; n++) {
      if (access() !== 'ready') break;
      const source = queue.shift()!;
      const data = await source.read();
      if (!data) continue; // 源文件尚未写完或发生替换，下次枚举重新判断。
      const digest = sha(data);
      if (log!.digests.has(digest) || await onWall(store, user, data, digest)) {
        record(source.key, digest, '', false);
        continue;
      }
      if (batch.some(p => p.digest === digest)) { queue.push(source); continue; }
      const jpeg = await thumbnail(data);
      if (!jpeg) continue;
      const preview = sha(jpeg);
      if (log!.previews.has(preview)) {
        record(source.key, digest, preview, false);
        continue;
      }
      if (batch.some(p => p.preview === preview)) {
        // 代表图处理成功后才登记其副本，避免网络中断导致整组漏收。
        queue.push(source);
        continue;
      }
      batch.push({ key: source.key, data, digest, jpeg, preview, date: photoDay(data, source.day) });
    }
    return batch;
  }

  async function run(day: string): Promise<State> {
    if (!log) {
      log = tracking(store, user);
      stats.archived = log.archived;
      stats.skipped = log.skipped;
    }
    if (scanned !== day) {
      const files = await list();
      queue = files.filter(f => !log!.known.has(f.key)).sort((a, b) => b.day.localeCompare(a.day));
      stats.pending = queue.length;
      scanned = day;
    }
    if (!queue.length) return stats.pending ? 'retry' : 'idle';
    if (log.full(day)) return 'limited';
    const batch = await takeBatch();
    if (batch.length) {
      if (access() !== 'ready') return 'off';
      const answer = await reviewCodexBatch(root, reviewLanguage(store.db, user), batch.map(b => b.jpeg),
        () => !stopped && today() === day && log!.reserve(day), request);
      if (typeof answer === 'string') return answer;
      for (const [n, photo] of batch.entries()) {
        if (access() !== 'ready') return 'off';
        const { digest, data, key, preview, date } = photo;
        const tags = answer[n];
        let kept = false;
        if (tags && !(await onWall(store, user, data, digest))) {
          const saved = await store.createWallPhoto(user, {
            assetId: 'ai-' + digest, data, workDate: date, tags, caption: '',
            name: 'Codex-' + date + '-' + digest.slice(0, 10) + '.png', mime: 'image/png', ext: 'png',
          });
          kept = saved.created;
        }
        record(key, digest, preview, kept);
      }
    }
    return queue.length ? 'running' : stats.pending ? 'retry' : 'idle';
  }

  async function tick() {
    if (busy || stopped) return;
    const enabled = access();
    if (enabled !== 'ready') {
      stats.state = enabled;
      queue = []; scanned = ''; next = 0;
      return;
    }
    const day = today();
    if (lastDay !== day) { lastDay = day; next = 0; }
    if (now() < next) return;
    busy = true;
    stats.state = 'running';
    try { stats.state = await run(day); }
    catch (err) { stats.state = (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'retry'; }
    finally { busy = false; }
    if (stats.state === 'running') next = now() + MINUTE;
    else if (stats.state === 'idle') {
      // 全天不关机也能收到后来生成的新图；没有新图时不查询额度、不调用模型。
      scanned = '';
      next = now() + 60 * MINUTE;
    }
    else {
      // 离线、额度不足、写入失败都可恢复。已成功归档的内容不重新调用模型。
      queue = []; scanned = '';
      next = now() + (stats.state === 'limited' ? 60 : 15) * MINUTE;
    }
  }

  return { tick, progress: () => ({ ...stats }), stop: () => { stopped = true; queue = []; } };
}

// 使用启动单机版时已有的进程间管道。每次只解码一张，超时、退出或解码失败不发图。
let serial = 0;
export function desktopThumbnail(data: Buffer): Promise<Buffer | null> {
  return new Promise(resolve => {
    const id = ++serial;
    function finish(result: Buffer | null) {
      clearTimeout(timer);
      process.off('message', receive);
      resolve(result);
    }
    function receive(m: any) {
      if (m?.type === 'codex:jpeg' && m.id === id) finish(Buffer.isBuffer(m.jpeg) ? m.jpeg : null);
    }
    const timer = setTimeout(() => finish(null), 15_000);
    if (!process.connected || !process.send) return finish(null);
    process.on('message', receive);
    process.send({ type: 'codex:preview', id, data }, (error: Error | null) => { if (error) finish(null); });
  });
}
