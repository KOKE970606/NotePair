// 从一份备份还原主机数据。先停主机（双击 stop.bat），再运行：
//   node scripts/restore.mjs <备份文件夹>            只说要做什么，不动任何东西
//   node scripts/restore.mjs <备份文件夹> --yes      真的还原
// 可选：--root <数据根>（默认和主机一样找）、--port 6820（用来确认主机已经停了）。
//
// 原来的数据不删：数据根里和备份同名的那几样（data、config、model-calls…）整个挪到
// <数据根>\backups\还原前-<日期_时间>\，还原错了可以照样挪回来。
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { containsPath, copyTree, verifyBackupPhotos } from '../services/doubear/src/backup.ts';
import { defaultRoot, loadConfig } from '../services/doubear/src/config.ts';

function fail(text) {
  console.error(text);
  process.exit(1);
}

const argv = process.argv.slice(2);
const yes = argv.includes('--yes');
const opts = {};
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--yes') continue;
  if (argv[i].startsWith('--')) { opts[argv[i].slice(2)] = argv[++i]; continue; }
  rest.push(argv[i]);
}
if (rest.length !== 1) fail('用法：node scripts/restore.mjs <备份文件夹> [--yes] [--root <数据根>] [--port 6820]');

const backup = resolve(rest[0]);
const backupDb = join(backup, 'data', 'doubear.sqlite');
if (!existsSync(backupDb)) fail(`这不是一份手账熊备份（没有 data\\doubear.sqlite）：${backup}`);
const root = resolve(opts.root || loadConfig(process.env.DOUBEAR_ROOT || defaultRoot()).paths.root);
if (containsPath(join(root, 'data'), backup) || backup === root) fail('备份文件夹不能在要还原的 data 里面。');

// 备份本身先查一遍。
const check = new DatabaseSync(backupDb, { readOnly: true });
let integrity = '';
let users = 0;
let photoError = '';
try {
  integrity = String(check.prepare('PRAGMA integrity_check').get()?.integrity_check ?? '');
  users = Number(check.prepare('SELECT COUNT(*) AS c FROM users').get()?.c ?? 0);
  if (integrity === 'ok') {
    try { verifyBackupPhotos(backup, check); }
    catch (error) { photoError = error.message; }
  }
} finally { check.close(); }
if (integrity !== 'ok') fail(`这份备份的库检查没过，不还原：${integrity}`);
if (photoError) fail(`这份备份的相纸检查没过，不还原：${photoError}`);

// 主机还开着就不动：开着的主机会接着往旧库里写，或者把新放进去的库锁住。端口上有东西在听就算开着。
const port = Number(opts.port || process.env.DOUBEAR_WEB_PORT || 6820);
const running = await new Promise((done) => {
  const socket = connect({ host: '127.0.0.1', port });
  const finish = (value) => { socket.destroy(); done(value); };
  socket.setTimeout(2000, () => finish(false));
  socket.once('connect', () => finish(true));
  socket.once('error', () => finish(false));
});
if (running) fail(`端口 ${port} 上的主机还开着。先双击 stop.bat 停掉它，再还原。`);

const pad = (n) => String(n).padStart(2, '0');
const d = new Date();
const aside = join(root, 'backups', `还原前-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`);
const items = readdirSync(backup, { withFileTypes: true }).filter((e) => e.name !== '说明.txt' && !e.name.startsWith('.'));
// 自选备份位置可能嵌在将被整体挪走的目录里，先拦住，避免还原到一半找不到备份。
for (const item of items) {
  if (containsPath(join(root, item.name), backup)) fail('备份位于将被替换的文件夹里，请先复制整份到数据根以外再还原。');
}

console.log(`备份：${backup}（库检查通过，${users} 个账号）`);
console.log(`数据根：${root}`);
for (const item of items) {
  const current = join(root, item.name);
  console.log(`  ${item.name}：${existsSync(current) ? `原来的挪到 ${join(aside, item.name)}，` : ''}换成备份里的`);
}
console.log('  config\\doubear.toml（写着数据根在哪）：用这边原来的，不用备份里的');
if (!yes) {
  console.log('');
  console.log('还没动任何东西。确认无误后加 --yes 再运行一次。');
  process.exit(0);
}

mkdirSync(aside, { recursive: true });
// config\doubear.toml 写着数据根在哪：永远用目标这边原来的那份，不用备份里的。
// 不然把正式数据的备份还原到检核副本，副本主机会被它指回正式数据。
const pointer = (dir) => join(dir, 'config', 'doubear.toml');
const skipPointer = (entry, from) => from === join(backup, 'config') && entry.toLowerCase() === 'doubear.toml';
for (const item of items) {
  const current = join(root, item.name);
  if (existsSync(current)) renameSync(current, join(aside, item.name));
  copyTree(join(backup, item.name), current, skipPointer);
}
if (existsSync(pointer(aside))) copyTree(pointer(aside), pointer(root));
console.log('');
console.log('还原好了。双击 start.bat 起主机。');
console.log(`原来的数据在 ${aside}，还原错了可以照样挪回来。`);
