import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeTextAtomic } from './atomic-file.ts';
import { createExchange, newProgress } from './folder-exchange.ts';
import { folderPath, openFolder, pairFolder, sha, type Target } from './folder-files.ts';
import type { NoteStore } from './notes.ts';

// 路径与授权不进入手账数据库、网盘或同步回执。恢复旧手账后要能匹配本机配对标志。
export function createFolderSync({ root, notes, user, now = Date.now, prepare }: {
  root: string; notes: NoteStore; user: string; now?: () => number; prepare?: () => Promise<void>;
}) {
  // 与现有备份、还原的顶层点文件排除规则一致，旧备份不能重新开启用户已停用的同步。
  const config = join(root, '.folder-sync.json');
  const owner = sha(JSON.stringify([root, user]));
  const db = notes.db;
  const interval = 120_000;
  let target: Target | undefined;
  let progress = newProgress();
  let lastRun: string | null = null;
  let issue: 'storage' | 'folder' | 'limit' | 'incomplete' | null = null;
  let current: Promise<void> | undefined;
  let next = 0, changing = false, stopped = false;

  function spaces() {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='folder_targets'").get()) return new Set<string>();
    return new Set(db.prepare('SELECT space FROM folder_targets WHERE user_id=?').all(user).map(r => String(r.space)));
  }

  try {
    const info = lstatSync(config);
    if (!info.isFile() || info.nlink !== 1 || info.size > 8192) throw Error();
    const value = JSON.parse(readFileSync(config, 'utf8'));
    if (value.owner !== owner) throw Error();
    if (value.enabled === true) {
      if (!spaces().has(value.space)) throw Error();
      target = { folder: folderPath(value.folder, root), space: value.space };
    } else if (value.enabled !== false) throw Error();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') issue = 'storage';
  }

  const enabled = () => !!target && !stopped;
  const exchange = createExchange(notes, user);

  function status() {
    const state = !enabled() ? 'off' : current ? 'running' : issue && issue !== 'incomplete' ? 'error' : 'idle';
    return { enabled: enabled(), state, lastRun, issue, ...progress, reasons: { ...progress.reasons }, details: { ...progress.details } };
  }

  async function run(pair: Target) {
    const active = () => !stopped && pair === target;
    const report = progress = newProgress();
    issue = null;
    let opening = true;
    try {
      exchange.totals(pair.space, report);
      const files = await openFolder(pair, root, active, () => {
        report.invalid++;
        report.reasons.malformed = (report.reasons.malformed || 0) + 1;
      });
      opening = false;
      if (active() && prepare) await prepare();
      if (!active()) return;
      await exchange.run(pair.space, files, active, report);
      if (!active()) return;
      if (report.invalid || report.pending || report.reasons.privacy || report.details.image || report.details.format) issue = 'incomplete';
    } catch (err) {
      if (active()) issue = (err as Error).message === 'limit' ? 'limit' : opening ? 'folder' : 'storage';
    } finally {
      if (active()) {
        lastRun = new Date(now()).toISOString();
        next = now() + interval;
      }
    }
  }

  function tick(force = false) {
    if (current) return current;
    if (!target || stopped || changing || (!force && now() < next)) return Promise.resolve();
    current = run(target).finally(() => { current = undefined; });
    return current;
  }

  async function control(input: unknown) {
    if (stopped || changing) return 503;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return 400;
    const { action, folder, confirm } = input as Record<string, unknown>;
    const count = Object.keys(input).length;
    if (action === 'now' && count === 1) {
      if (!target) return 409;
      void tick(true);
      return 200;
    }
    if (confirm !== true || !(action === 'enable' && count === 3 && typeof folder === 'string' ||
        action === 'disable' && count === 2)) return 400;
    changing = true;
    try {
      if (action === 'disable') {
        await writeTextAtomic(config, JSON.stringify({ enabled: false, owner }));
        target = undefined;
        await current;
        issue = lastRun = null;
        progress = newProgress();
        return 200;
      }
      let pair: Target;
      try {
        if (target && target.folder !== folderPath(folder, root)) return 409;
        if (target) return 200;
        pair = await pairFolder(folder, root, spaces());
      } catch { return 400; }
      db.exec('CREATE TABLE IF NOT EXISTS folder_targets (user_id TEXT, space TEXT, PRIMARY KEY(user_id,space))');
      db.prepare('INSERT OR IGNORE INTO folder_targets VALUES (?,?)').run(user, pair.space);
      await writeTextAtomic(config, JSON.stringify({ enabled: true, owner, ...pair }));
      target = pair;
      next = 0;
    } catch { return 503; }
    finally { changing = false; }
    void tick(true);
    return 200;
  }

  return { enabled, status, control, tick, stop() { stopped = true; } };
}
