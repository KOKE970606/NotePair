// 备份主机数据（主机开着也行）。逻辑都在 services/doubear/src/backup.ts，主机的每日自动备份用的也是它。
// 数据根的找法和主机一样：--root，否则 DOUBEAR_ROOT，否则 %USERPROFILE%\DouBear（数据根里的 config/doubear.toml 可以再挪）。
//
// 用法：
//   node scripts/backup.mjs                               手动备一份（双击 备份.bat 就是这个）
//   node scripts/backup.mjs --kind release --note 0.3.1   发布前那一份（publish.ps1 用）
//   node scripts/backup.mjs --to E:\手账熊备份              放到别的盘或同步文件夹（不和数据放在同一块盘更稳）
//
// 四种备份各自有上限、各删各的：每日 14、每月 12、发布前 10、手动 10。
// 不带：backups\ 自己、desktop-updates\（安装包）、siyuan\（思源时期的旧东西）。
// 还原：node scripts/restore.mjs <备份文件夹>（先停主机），见 docs/备份与还原.md。
import { resolve } from 'node:path';
import { BACKUP_KINDS, backupNow, mb } from '../services/doubear/src/backup.ts';
import { defaultRoot, loadConfig } from '../services/doubear/src/config.ts';

function fail(text) {
  console.error(text);
  process.exit(1);
}

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) fail(`看不懂的参数：${argv[i]}`);
  const value = argv[i + 1];
  if (value === undefined) fail(`${argv[i]} 后面要跟内容`);
  args[argv[i].slice(2)] = value;
  i++;
}
const kind = args.kind || 'manual';
if (!['manual', 'release'].includes(kind)) fail('--kind 只能是 manual（手动）或 release（发布前）；每日、每月由主机自己备');

const root = resolve(args.root || loadConfig(process.env.DOUBEAR_ROOT || defaultRoot()).paths.root);
try {
  const r = backupNow(root, { kind, note: args.note, to: args.to });
  console.log(`备份好了：${r.path}`);
  console.log(`  库检查通过（${r.users} 个账号，${r.notes} 张便利贴），${r.files} 个文件，${mb(r.bytes)}`);
  console.log(`  「${BACKUP_KINDS[kind].label}」最多留 ${BACKUP_KINDS[kind].keep} 份`);
  for (const old of r.removed) console.log(`  删掉最旧的：${old}`);
} catch (error) {
  fail(`备份没成功：${error.message}`);
}
