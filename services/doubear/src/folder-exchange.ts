import { randomBytes, randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { createFolderContent, type FolderContent, type FolderRef, type LocalReason } from './folder-content.ts';
import { HEX, MAX_EVENT, sha, type openFolder } from './folder-files.ts';
import { privateContent, type PrivacyReason } from './folder-privacy.ts';
import { createFolderWork, folderWorkKey, validFolderWorkBody, type FolderWork } from './folder-work.ts';
import { SKETCH_COLOR, type NoteStore } from './notes.ts';

type Value = { content: FolderContent; work?: FolderWork; journal?: true };
type Change = { v: 1; item: string; parent: string | null; value: Value | null };
type Link = FolderRef & { item: string; head: string; base: string; copy: number };
type Files = Awaited<ReturnType<typeof openFolder>>;
type Reason = 'privacy' | 'unsupported' | 'unavailable' | 'protected' | 'deleted' | 'conflict' | 'malformed' | 'missing' | 'limit';
type Detail = PrivacyReason | LocalReason;
type Result = 'published' | 'received' | 'conflict' | 'same' | 'blocked';
const digest = (obj: unknown) => sha(JSON.stringify(obj));

// 只给未经手改的工作原件认等价父版本。项目、主题、任务、纸面均须相同，仅忽略片段回执。
function workBase(value: Value | null) {
  if (!value?.work || value.work.manual) return null;
  return digest([value.content, { ...value.work, seen: [] }]);
}

export function newProgress() {
  return {
    published: 0, received: 0, conflicts: 0, skipped: 0, pending: 0, invalid: 0,
    publishedTotal: 0, receivedTotal: 0, conflictTotal: 0, reasons: {} as Partial<Record<Reason, number>>,
    details: {} as Partial<Record<Detail, number>>,
  };
}
type Progress = ReturnType<typeof newProgress>;

class PrivateEntry extends Error {
  readonly detail: PrivacyReason;
  constructor(detail: PrivacyReason) { super('privacy'); this.detail = detail; }
}

function validateValue(value: Value) {
  if (!value || typeof value !== 'object' || Object.keys(value).some(k => k !== 'content' && k !== 'work' && k !== 'journal')) throw Error();
  const { content, work } = value;
  if (value.journal !== undefined && (value.journal !== true || work !== undefined || content.kind !== 'note')) throw Error();
  if (work !== undefined && (content.kind !== 'note' || !validFolderWorkBody(work, content.body, content.format) ||
      (content.color === SKETCH_COLOR) !== (work.kind === 'board'))) throw Error();
  const detail = privateContent(content);
  if (detail) throw new PrivateEntry(detail);
}

function decode(data: Buffer, validate: (v: unknown) => string[]) {
  const change = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as Change;
  if (change?.v !== 1 || Object.keys(change).length !== 4 || typeof change.item !== 'string' || !HEX.test(change.item) ||
      !(change.parent === null || typeof change.parent === 'string' && HEX.test(change.parent))) throw Error();
  if (change.value === null) {
    if (!change.parent) throw Error();
    return { change, hashes: [] as string[] };
  }
  const hashes = validate(change.value.content);
  validateValue(change.value);
  return { change, hashes };
}

// 一份手账可以有多个本机副本，但每一条修订只有一个父版本。与父版本分叉时留两份原生纸，
// 不按时钟、磁盘时间、文件到达顺序或机器名裁决。所有数据库动作按本机账号、配对目录隔离。
export function createExchange(notes: NoteStore, user: string) {
  const db = notes.db;
  const adapter = createFolderContent(notes, user);
  let work: ReturnType<typeof createFolderWork>;

  function trackReceived() {
    if (notes.fromFolder) return;
    const first = db.prepare('SELECT 1 FROM folder_entries WHERE user_id=? AND kind=? AND id=? AND received_rev=? LIMIT 1');
    notes.fromFolder = (owner, kind, id, rev) => !!first.get(owner, kind, id, rev);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='folder_entries'").get()) trackReceived();

  function totals(space: string, report: Progress) {
    db.exec('CREATE TABLE IF NOT EXISTS folder_entries (' +
      'user_id TEXT, space TEXT, kind TEXT, id TEXT, item TEXT, head TEXT, base TEXT, copy INTEGER,' +
      'received_rev INTEGER, PRIMARY KEY(user_id,space,kind,id));' +
      'CREATE INDEX IF NOT EXISTS folder_item ON folder_entries(user_id,space,item);' +
      'CREATE INDEX IF NOT EXISTS folder_received ON folder_entries(user_id,kind,id,received_rev);' +
      'CREATE TABLE IF NOT EXISTS folder_log (' +
      'user_id TEXT, space TEXT, hash TEXT, item TEXT, dead INTEGER, result TEXT, work_base TEXT, PRIMARY KEY(user_id,space,hash));' +
      'CREATE INDEX IF NOT EXISTS folder_dead ON folder_log(user_id,space,item,dead);');
    trackReceived();
    for (const { result, n } of db.prepare('SELECT result,COUNT(*) n FROM folder_log WHERE user_id=? AND space=? GROUP BY result')
      .all(user, space)) {
      if (result === 'published') report.publishedTotal += Number(n);
      if (result === 'received' || result === 'conflict') report.receivedTotal += Number(n);
      if (result === 'conflict') report.conflictTotal += Number(n);
    }
  }

  async function run(space: string, files: Files, active: () => boolean, report: Progress) {
    work ??= createFolderWork(notes, user);
    const args = [user, space];
    const itemQuery = db.prepare('SELECT * FROM folder_entries WHERE user_id=? AND space=? AND item=? ORDER BY copy');
    const local = db.prepare('SELECT * FROM folder_entries WHERE user_id=? AND space=? AND kind=? AND id=?');
    const byRef = (ref: FolderRef) => local.get(...args, ref.kind, ref.id) as Link | undefined;
    const save = db.prepare('INSERT INTO folder_entries VALUES(?,?,?,?,?,?,?,?,NULL) ON CONFLICT(user_id,space,kind,id) ' +
      'DO UPDATE SET head=excluded.head,base=excluded.base');
    const stamp = db.prepare('UPDATE folder_entries SET received_rev=? WHERE user_id=? AND space=? AND kind=? AND id=?');
    const log = db.prepare('INSERT INTO folder_log VALUES (?,?,?,?,?,?,?)');
    const priorWork = db.prepare('SELECT work_base FROM folder_log WHERE user_id=? AND space=? AND hash=? AND item=?');
    const lookup = db.prepare('SELECT item FROM folder_log WHERE user_id=? AND space=? AND hash=?');
    const seen = (hash: string) => lookup.get(...args, hash)?.item;
    const tombstone = db.prepare('SELECT 1 FROM folder_log WHERE user_id=? AND space=? AND item=? AND dead=1 LIMIT 1');
    const dead = (item: string) => !!tombstone.get(...args, item);
    const held = new Set<string>();

    function count(key: Reason, n = 1, detail?: Detail) {
      if (!n) return;
      if (detail) report.details[detail] = (report.details[detail] || 0) + n;
      report.reasons[key] = (report.reasons[key] || 0) + n;
      if (key === 'malformed') report.invalid += n;
      else if (key === 'missing' || key === 'limit' || key === 'unavailable') report.pending += n;
      else if (key !== 'conflict') report.skipped += n;
    }
    function remember(change: Change, hash: string, result: Result) {
      const basis = result === 'blocked' || result === 'conflict' ? null : workBase(change.value);
      log.run(...args, hash, change.item, Number(!change.value), result, basis);
      if (result === 'published') { report.published++; report.publishedTotal++; }
      if (result === 'received' || result === 'conflict') { report.received++; report.receivedTotal++; }
      if (result === 'conflict') { report.conflicts++; report.conflictTotal++; count('conflict'); }
    }

    function snapshot(ref: FolderRef) {
      const entry = adapter.read(ref);
      if (entry.state !== 'live') return entry;
      const meta = ref.kind === 'note' ? work.describe(ref.id) : undefined;
      // 「带到今天」没有自动跟进的索引。只同步其模型限制，不传机器上的复用链或原会话。
      const journal = !meta && ref.kind === 'note' && notes.isWorkNote(user, ref.id);
      const value: Value = { content: entry.content, ...(meta && { work: meta }), ...(journal && { journal: true }) };
      return { state: 'live' as const, value, base: digest(value), blobs: () => entry.blobs };
    }

    async function publish(ref: FolderRef) {
      const link = byRef(ref);
      if (link && held.has(link.item)) return;
      if (link && dead(link.item)) return count('deleted');
      const entry = snapshot(ref);
      if (entry.state === 'missing') return count('unavailable');
      if (entry.state === 'unsupported') return count('unsupported', 1, entry.detail);
      const deleted = entry.state === 'deleted';
      if (deleted && (!link?.head || link.copy)) return;
      if (!deleted && link?.base === entry.base) return;
      if (link?.copy) return count('protected');
      const value = deleted ? null : entry.value;
      if (value) {
        try { validateValue(value); }
        catch (err) { return err instanceof PrivateEntry ? count('privacy', 1, err.detail) : count('unsupported', 1, 'format'); }
      }
      const content = value?.content;
      const item = link?.item || (content?.kind === 'photo' && content.wall ? sha('wall:' + content.image.hash)
        : value?.work ? folderWorkKey(value.content.date, value.work) : randomBytes(32).toString('hex'));
      if (held.has(item)) return;
      if (dead(item)) return count('deleted');
      const change: Change = { v: 1, item, parent: link?.head || null, value };
      const data = Buffer.from(JSON.stringify(change));
      if (data.length > MAX_EVENT) return count('unsupported', 1, 'format');
      const hash = sha(data);
      if (!link) {
        // 在文件写入前预约身份。中断后同一原件重放，仍产生同一版本。
        save.run(...args, ref.kind, ref.id, item, '', '', 0);
      }
      if (!deleted) {
        const blobs = entry.blobs();
        for (const [key, bytes] of blobs) await files.putBlob(key, bytes);
        if (blobs.size && active()) {
          // 大图写入可能跨过用户的新一笔。旧版不再发布，下一轮重新取整张原件。
          const current = snapshot(ref);
          if (current.state !== 'live' || current.base !== entry.base) return count('unavailable');
        }
      }
      if (!active()) return;
      await files.putEvent(hash, data, deleted ? item : undefined);
      if (!active()) return;
      notes.tx(() => {
        save.run(...args, ref.kind, ref.id, item, hash, deleted ? '' : entry.base, 0);
        if (!seen(hash)) remember(change, hash, 'published');
      });
    }

    // 已经发布过的本机手改会改变 head，发布期间发生的改动则由现场重读与 base 比较保护。
    // 任何情况下都不按收到的文件删除本机内容，也不允许旧事件复活本机墓碑。
    function receive(change: Change, hash: string, blobs: Map<string, Buffer>) {
      const { item, parent, value } = change;
      if (!value || dead(item)) {
        remember(change, hash, 'blocked');
        count('deleted');
        return;
      }
      const { content, work: meta } = value;
      const rows = itemQuery.all(...args, item) as Link[];
      if (rows.some(r => r.kind !== content.kind)) throw Error();
      const wall = content.kind === 'photo' && content.wall;
      const wallId = wall ? 'ai-' + content.image.hash : '';
      const matched = meta ? work.find(content.date, meta) : wall && notes.getAsset(user, wallId) ? wallId : '';
      const head = rows.find(r => r.head === parent);
      let ref: FolderRef | undefined = head ?? rows[0] ?? (matched ? { kind: content.kind, id: matched } : undefined);
      let before: FolderWork | undefined, same = false, copy = !!head?.copy;
      if (ref) {
        const old = snapshot(ref);
        if (old.state === 'deleted' || old.state === 'missing') {
          remember(change, hash, 'blocked');
          count('deleted');
          return;
        }
        const link = byRef(ref);
        if (old.state === 'live') {
          before = old.value.work;
          same = digest(old.value.content) === digest(content);
          if (old.value.content.date !== content.date && !wall) throw Error();
        }
        const equivalent = !head && meta && parent && link && !link.copy && link.item === item &&
          old.state === 'live' && before && !before.manual && before.project === meta.project && before.topic === meta.topic &&
          priorWork.get(...args, parent, item)?.work_base === workBase(old.value);
        const safe = (head || equivalent) && old.state === 'live' && old.base === link?.base &&
          (copy || (!!meta === !!before && (!before || meta?.topic === before.topic && (!before.manual || meta.manual))));
        if (!same && !safe) {
          ref = undefined;
          before = undefined;
          copy = true;
        } else if (same && link && !head) {
          // 两地从同一事项独立整理到相同结果。只合并回执，不换掉本机的主题和同步链。
          if (meta && before) {
            work.record(link.id, meta, before);
            // 收到另一台的回执不算本机编辑。保留各自的版本号，避免来回发布合并回执。
            if (old.state === 'live' && old.base === link.base) {
              const after = snapshot(link);
              if (after.state !== 'live') throw Error();
              save.run(...args, link.kind, link.id, link.item, link.head, after.base, link.copy);
            }
          }
          remember(change, hash, 'same');
          return;
        }
      }
      // 冲突副本不参加自动跟进，但仍属于对话记手账，只能沿用该来源的模型授权。
      if (!ref) ref = { kind: content.kind, id: !copy && wall ? wallId : (meta || value.journal ? 'wj-' : 'fs-') + randomUUID() };
      // 换纸色或只改同图的标签不改变本机正文版本，不应把自己写的原稿改判成外机成品。
      const revision = (at: FolderRef) => at.kind === 'note' ? notes.get(user, at.id)?.content_rev : notes.getAsset(user, at.id)?.row_version;
      const previous = revision(ref);
      if (!same) adapter.apply(ref, content, blobs);
      if (!copy && meta) work.record(ref.id, meta, before);
      const after = snapshot(ref);
      if (after.state !== 'live') throw Error();
      save.run(...args, ref.kind, ref.id, item, hash, after.base, Number(copy));
      const rev = revision(ref);
      if (!same && rev !== undefined && rev !== previous) stamp.run(rev, ...args, ref.kind, ref.id);
      remember(change, hash, same ? 'same' : copy && !head?.copy ? 'conflict' : 'received');
    }

    const waiting = new Map<string, string[]>();
    const queue: string[] = [];
    const enqueue = (hash: string) => {
      const children = waiting.get(hash);
      if (children) {
        for (const child of children) queue.push(child);
        waiting.delete(hash);
      }
    };
    async function incoming(hash: string) {
      if (seen(hash)) return;
      const data = await files.readEvent(hash);
      if (!data || !active()) return count('missing');
      let decoded;
      try { decoded = decode(data, adapter.validate); }
      catch (err) { return err instanceof PrivateEntry ? count('privacy', 1, err.detail) : count('malformed'); }
      const { change, hashes } = decoded;
      if (files.tombstones.get(hash) !== (change.value === null ? change.item : undefined)) return count('malformed');
      if (change.value && held.has(change.item)) return;
      if (change.value && !dead(change.item) && change.parent) {
        const prior = seen(change.parent);
        if (!prior) {
          const children = waiting.get(change.parent) ?? [];
          children.push(hash);
          waiting.set(change.parent, children);
          return;
        }
        if (prior !== change.item) return count('malformed');
      }
      const blobs = new Map<string, Buffer>();
      if (!dead(change.item)) {
        let bytes = 0;
        for (const key of new Set(hashes)) {
          const found = await files.readBlob(key);
          if (!found) return count('missing');
          if ((bytes += found.length) > 48 * 1024 * 1024) return count('malformed');
          blobs.set(key, found);
        }
      }
      if (!active()) return;
      try { notes.tx(() => receive(change, hash, blobs)); }
      catch (err) {
        const message = (err as Error).message;
        return count(message === '当天画板已满' ? 'limit' : 'unavailable');
      }
      enqueue(hash);
    }

    // 等父版本的普通事件与标志分开。两者一起到一台空机时先记停用标志，
    // 本机即便同时有旧编辑也不能让已退役的身份重新发布。
    for (const [hash, item] of files.tombstones) {
      if (!active()) return;
      await incoming(hash);
      // 标志内容还在下载或已损坏时只隔离这个编号。不让先到的历史在新库中永久复活。
      if (!dead(item)) held.add(item);
    }
    count('unsupported', Number(db.prepare('SELECT COUNT(*) n FROM board_stickers WHERE user_id=? AND body IS NOT NULL').get(user)!.n), 'decoration');
    count('unsupported', Number(db.prepare('SELECT COUNT(*) n FROM folder_entries e JOIN note_assets a ' +
      "ON a.user_id=e.user_id AND a.asset_id=e.id WHERE e.user_id=? AND e.space=? AND e.kind='photo' AND a.note_id IS NOT NULL")
      .get(...args)!.n), 'ownership');
    let n = 0;
    for (const ref of adapter.list()) {
      if (!active()) return;
      if (++n % 40 === 0) await setImmediate();
      try { await publish(ref); }
      catch { count('unavailable'); }
    }
    for (const hash of files.events) if (!files.tombstones.has(hash) && !seen(hash)) queue.push(hash);
    for (let i = 0; i < queue.length && active(); i++) await incoming(queue[i]);
    for (const children of waiting.values()) count('missing', children.length);
  }
  return { run, totals };
}
