// 只启动本仓库的 Electron，隔离目录由主进程分配。单机服务随小镇一起退出。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const desktop = resolve(import.meta.dirname, '../desktop');
const electron = resolve(desktop, 'node_modules/electron/dist/electron.exe');
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('单机检核需要 Node.js 24 或更高版本。');
  process.exitCode = 1;
} else if (!existsSync(electron)) {
  console.error('缺少开发用的 Electron，请先在 desktop 目录运行 npm ci。');
  process.exitCode = 1;
} else {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(DOUBEAR_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
  }
  env.DOUBEAR_CHECK_NODE = process.execPath;
  console.log('单机版检核 · 每次新开一份空白手账，保留在 .tmp/solo-check 下。');
  console.log('离线试用请选择「模拟」，不用填真实密钥。收起小镇即可退出。');
  const result = spawnSync(electron, [desktop, '--solo-check'], { env, stdio: 'inherit' });
  if (result.error) console.error('单机版检核没有启动。', result.error.message);
  process.exitCode = result.status ?? 1;
}
