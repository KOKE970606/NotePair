import { createHash } from 'node:crypto';
import { listAntigravityImages, listCodexImages, photoDay, type CodexImage } from './codex-images.ts';
import { PHOTO_BATCH, photoAccess, reviewCodexBatch, type Pause, type PhotoSource } from './codex-vision.ts';
import type { FetchLike } from './gateway.ts';
import type { NoteStore } from './notes.ts';
import { visibleSketchReference } from './photo-wall.ts';
import { reviewLanguage } from './review-language.ts';
import { loadSettings } from './settings.ts';

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const MINUTE = 60_000;
type State = Pause | 'idle' | 'running' | 'missing';
type Photo = { key: string; data: Buffer; digest: string; date: string; jpeg: Buffer; preview: string; mime: string };
type SourceQueue = { source: PhotoSource; files: CodexImage[] };

// 列表与文件句柄只在本机存在。跨重启只记不可逆的来源指纹、内容摘要和处理结果。
function tracking(store: NoteStore, user: string) {
  const db = store.db;
  db.exec(
    'CREATE TABLE IF NOT EXISTS codex_photo_results (' +
    'user_id TEXT NOT NULL, source TEXT NOT NULL, digest TEXT NOT NULL, preview TEXT NOT NULL, ' +
    'kept INTEGER NOT NULL, PRIMARY KEY(user_id, source))'
  );
  const records = db.prepare('SELECT * FROM codex_photo_results WHERE user_id = ?').all(user);
  const known = new Set(records.map(r => String(r.source)));
  const digests = new Set(records.map(r => String(r.digest)));
  const previews = new Set(records.map(r => String(r.preview)).filter(Boolean));
  const archived = records.filter(r => r.kept).length;
  const put = db.prepare('INSERT OR IGNORE INTO codex_photo_results VALUES (?, ?, ?, ?, ?)');
  return {
    known, digests, previews, archived, skipped: known.size - archived,
    record(key: string, digest: string, preview: string, kept: boolean) {
      if (!put.run(user, key, digest, preview, Number(kept)).changes) return false;
      known.add(key);
      digests.add(digest);
      if (preview) previews.add(preview);
      return true;
    },
  };
}

// 手贴相纸与仍在板上的图片只在本机按原字节比对，不改标签，不送模型。
async function onWall(store: NoteStore, user: string, data: Buffer, digest: string, day: string) {
  if (store.getAsset(user, 'ai-' + digest)) return true; // 包括已撕掉的墓碑。
  const rows = store.db.prepare(`SELECT a.asset_id FROM note_assets a
    WHERE a.user_id=? AND a.byte_size=? AND a.mime IN ('image/png','image/jpeg')
      AND a.wall_only=0 AND a.deleted=0 AND a.purged=0
      AND (a.note_id IS NULL OR (a.work_date<=? AND ${visibleSketchReference()}))`).all(user, data.length, day);
  for (const row of rows) {
    const file = await store.readAsset(user, String(row.asset_id));
    if (file?.data.equals(data)) return true;
  }
  return false;
}

export function createCodexArchive(options: {
  root: string; user: string; store: NoteStore; today: () => string;
  thumbnail: (data: Buffer) => Promise<Buffer | null>;
  list?: () => Promise<CodexImage[]>; listAntigravity?: () => Promise<CodexImage[]>;
  now?: () => number; request?: FetchLike;
}) {
  const { root, user, store, today, thumbnail, list = listCodexImages, now = Date.now, request } = options;
  const sources = [
    ['Codex', list],
    ['Antigravity', options.listAntigravity ?? listAntigravityImages],
  ] as const;
  const stats = { state: 'off' as State, archived: 0, skipped: 0, pending: 0 };
  let log: ReturnType<typeof tracking> | undefined;
  let queues: SourceQueue[] = [];
  let scanned = '', next = 0, busy = false, stopped = false;
  const ready = (source: PhotoSource) => !stopped && photoAccess(loadSettings(root), source) === 'ready';

  function record(key: string, digest: string, preview: string, kept: boolean) {
    if (log!.record(key, digest, preview, kept)) {
      stats.pending--;
      if (kept) stats.archived++; else stats.skipped++;
    }
  }

  async function takeBatch({ source: origin, files: queue }: SourceQueue, day: string) {
    const batch: Photo[] = [];
    // 遇到大批重复文件也要让出主机，下一轮再继续。
    const count = Math.min(24, queue.length);
    for (let n = 0; n < count && batch.length < PHOTO_BATCH; n++) {
      if (!ready(origin)) break;
      const source = queue.shift()!;
      const data = await source.read();
      if (!data) continue; // 源文件尚未写完或发生替换，下次枚举重新判断。
      const digest = sha(data);
      if (log!.digests.has(digest) || await onWall(store, user, data, digest, day)) {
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
      batch.push({ key: source.key, data, digest, jpeg, preview, date: photoDay(data, source.day),
        mime: source.mime ?? 'image/png' });
    }
    return batch;
  }

  async function run(day: string, scanKey: string): Promise<State> {
    if (!log) {
      log = tracking(store, user);
      stats.archived = log.archived;
      stats.skipped = log.skipped;
    }
    if (scanned !== scanKey) {
      queues = [];
      stats.pending = 0;
      let found = false;
      for (const [source, enumerate] of sources) {
        if (!ready(source)) continue;
        try {
          const files = (await enumerate()).filter(f => !log!.known.has(f.key)).sort((a, b) => b.day.localeCompare(a.day));
          found = true;
          stats.pending += files.length;
          if (files.length) queues.push({ source, files });
        } catch (err) {
          // 本机可能只装了其中一个工具。
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
        }
      }
      if (!found) return 'missing';
      scanned = scanKey;
    }
    // 两个来源只共用去重记录，批次不混发。Codex 的重复项也在原队列内消化。
    const queue = queues[0];
    if (!queue) return 'idle';
    const { source } = queue;
    const batch = await takeBatch(queue, day);
    if (!ready(source)) return 'off';
    if (batch.length) {
      const answer = await reviewCodexBatch(root, reviewLanguage(store.db, user), batch.map(b => b.jpeg),
        () => !stopped && today() === day, request, source);
      if (typeof answer === 'string') return answer;
      for (const [n, photo] of batch.entries()) {
        if (!ready(source)) return 'off';
        const { digest, data, key, preview, date, mime } = photo;
        const tags = answer[n];
        let kept = false;
        if (tags && !(await onWall(store, user, data, digest, day))) {
          const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
          const saved = await store.createWallPhoto(user, {
            assetId: 'ai-' + digest, data, workDate: date, tags, caption: '',
            name: source + '-' + date + '-' + digest.slice(0, 10) + '.' + ext, mime, ext,
          });
          kept = saved.created;
        }
        record(key, digest, preview, kept);
      }
    }
    if (!queue.files.length) {
      queues.shift();
      // 仍有未写完的文件或解码失败时先重新检查本来源。
      if (stats.pending > queues.reduce((sum, q) => sum + q.files.length, 0)) return 'retry';
    }
    return queues.length ? 'running' : 'idle';
  }

  async function tick() {
    if (busy || stopped) return;
    const settings = loadSettings(root);
    const enabled = photoAccess(settings);
    if (enabled !== 'ready') {
      stats.state = enabled;
      queues = []; scanned = ''; stats.pending = 0; next = 0;
      return;
    }
    const day = today();
    const scanKey = [day, !!settings.codexPhotos, !!settings.antigravityPhotos].join('/');
    if (now() < next && !(stats.state === 'idle' && scanned !== scanKey)) return;
    if (stats.state === 'idle') scanned = '';
    busy = true;
    stats.state = 'running';
    try { stats.state = await run(day, scanKey); }
    catch (err) { stats.state = (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'retry'; }
    finally { busy = false; }
    if (stats.state === 'running') next = now() + MINUTE;
    else if (stats.state === 'idle') {
      // 全天不关机也能收到后来生成的新图；没有新图时不查询额度、不调用模型。
      next = now() + 60 * MINUTE;
    }
    else {
      // 离线、额度不足、写入失败都可恢复。已成功归档的内容不重新调用模型。
      queues = []; scanned = '';
      next = now() + (stats.state === 'limited' ? 60 : stats.state === 'off' ? 1 : 15) * MINUTE;
    }
  }

  return { tick, progress: () => ({ ...stats }), stop: () => { stopped = true; queues = []; } };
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
