// 检核用的数据副本：把正在用的数据库安全地拷一份（主机开着也行），配置一并带上。
// 上一次检核里登录过的会话会留到新副本里，免得每次检核都要重新登录。
// 用法：node scripts/check-copy.mjs <正在用的数据根> <检核数据根>
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [source, target] = process.argv.slice(2);
if (!source || !target) throw new Error('用法：node scripts/check-copy.mjs <正在用的数据根> <检核数据根>');
const sourceDb = join(source, 'data', 'doubear.sqlite');
if (!existsSync(sourceDb)) throw new Error(`找不到正在用的数据库：${sourceDb}`);
mkdirSync(join(target, 'data'), { recursive: true });
const targetDb = join(target, 'data', 'doubear.sqlite');

// 上一次检核登录过的会话。
let sessions = [];
if (existsSync(targetDb)) {
  const old = new DatabaseSync(targetDb, { readOnly: true });
  try { sessions = old.prepare('SELECT * FROM user_sessions').all(); } catch { sessions = []; }
  old.close();
}

// 只读打开、整库拷出：不碰正在用的那份，也不会拷到写了一半的状态。
const fresh = `${targetDb}.new`;
rmSync(fresh, { force: true });
const live = new DatabaseSync(sourceDb, { readOnly: true });
live.prepare('VACUUM INTO ?').run(fresh);
live.close();
for (const suffix of ['', '-wal', '-shm']) rmSync(targetDb + suffix, { force: true });
renameSync(fresh, targetDb);

if (sessions.length) {
  const copy = new DatabaseSync(targetDb);
  const known = copy.prepare('SELECT 1 FROM users WHERE id = ?');
  const drop = copy.prepare('DELETE FROM user_sessions WHERE user_id = ? OR token_hash = ?');
  const keep = copy.prepare('INSERT INTO user_sessions (user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)');
  for (const row of sessions) {
    if (!known.get(row.user_id)) continue;
    drop.run(row.user_id, row.token_hash);
    keep.run(row.user_id, row.token_hash, row.created_at, row.expires_at);
  }
  copy.close();
}

// 配置（模型设置等）一并带上；doubear.toml 里写死了正在用的数据根，不能带，否则检核主机会写回真数据。
mkdirSync(join(target, 'config'), { recursive: true });
if (existsSync(join(source, 'config'))) {
  cpSync(join(source, 'config'), join(target, 'config'), {
    recursive: true, force: true, filter: path => !/doubear\.toml$/i.test(path),
  });
}
rmSync(join(target, 'config', 'doubear.toml'), { force: true });
console.log(`数据副本已更新：${target}`);
