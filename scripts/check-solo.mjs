// 只启动本仓库的 Electron。普通检核保留资料，模拟新用户在进程退出后清掉本次临时副本。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkSolo(args, launch = spawnSync, repo = resolve(import.meta.dirname, '..')) {
  const desktop = join(repo, 'desktop');
  const electron = join(desktop, 'node_modules/electron/dist/electron.exe');
  const firstDay = args.includes('--first-day-check');
  const en = firstDay && args.includes('--english');
  const text = (zh, english) => en ? english : zh;
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error(text('单机检核需要 Node.js 24 或更高版本。', 'Node.js 24 or later is required.'));
  }
  if (!existsSync(electron)) {
    throw new Error(text('缺少开发用的 Electron，请先在 desktop 目录运行 npm ci。', 'Electron is missing. Run npm ci in desktop.'));
  }
  const argv = [desktop, '--solo-check'];
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(DOUBEAR_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
  }
  env.DOUBEAR_CHECK_NODE = process.execPath;
  let run;
  if (firstDay) {
    argv.push('--first-day-check');
    if (en) argv.push('--english');
    console.log(text('模拟新用户 · 收起面板即可退出，本次手账不会保留。', 'First day · Hide the board to exit and discard this test journal.'));
    const parent = join(repo, '.tmp', 'solo-check');
    mkdirSync(parent, { recursive: true });
    if (relative(realpathSync(repo), realpathSync(parent)) !== join('.tmp', 'solo-check')) {
      throw new Error(text('没有启动，请检查临时目录的位置。', 'Check the test folder location and try again.'));
    }
    run = mkdtempSync(join(parent, 'first-'));
    env.DOUBEAR_FIRST_DAY_RUN = basename(run);
  } else {
    console.log('单机版检核 · 每次新开一份手账，保留在 .tmp/solo-check 下。');
    console.log('离线试用请选择「模拟」，不用填真实密钥。收起小镇即可退出。');
  }
  try {
    const result = launch(electron, argv, { env, stdio: firstDay ? 'ignore' : 'inherit' });
    if (result.error || result.status !== 0) throw new Error(text('单机版检核意外停止。', 'The standalone test stopped unexpectedly.'));
  } finally {
    // 仅移除本次 mkdtemp 创建的目录。绝不枚举或清空其它检核数据。
    if (run && lstatSync(run).isDirectory() && relative(realpathSync(repo), realpathSync(run)) === join('.tmp', 'solo-check', basename(run))) {
      rmSync(run, { recursive: true, force: true, maxRetries: 6, retryDelay: 180 });
    }
  }
}

// 兼容 24.0 / 24.1，它们还没有 import.meta.main。
if (process.argv[1] && !relative(process.argv[1], fileURLToPath(import.meta.url))) {
  try { checkSolo(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
