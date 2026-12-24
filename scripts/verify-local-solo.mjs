// 检核当前分支的单机包。安装器只解包，签名配对和虚构手账均限本次临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { copyTree } from '../services/doubear/src/backup.ts';
import { check, filesUnder, readJson, repo } from './public-release/build.mjs';
import { extract, seed, upgrade } from './public-release/verify.mjs';
import { build } from './local-solo-build.cjs';

const require = createRequire(import.meta.url);
const from = '0.0.71', to = '0.0.72';

export function isolatedEnv(work, env) {
  // 不把日用手账、签名、发布凭证或自定义打包参数传给子进程。
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^(SystemRoot|windir|ComSpec|Path|PATHEXT|ProgramFiles(\(x86\))?|ProgramData|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(key)) clean[key] = value;
  }
  return {
    ...clean, APPDATA: path.join(work, 'roaming'), LOCALAPPDATA: path.join(work, 'local'),
    HOME: work, USERPROFILE: work, TMP: work, TEMP: work, ELECTRON_BUILDER_CACHE: path.join(work, 'cache'),
    PSModuleAnalysisCachePath: path.join(work, 'ModuleAnalysisCache'),
    DOUBEAR_ROOT: path.join(work, 'unused'), DOUBEAR_WEB_PORT: '0', DOUBEAR_VERIFY_LOCAL_SOLO: '1',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    CI: 'true', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '',
  };
}

export function copyTools(cache, dest) {
  // 只读已缓存的打包工具，构建器的锁和临时文件也留在副本。
  check(fs.existsSync(cache), '缺少 electron-builder 离线缓存。');
  for (const [folder, tool] of [['7zip@1.0.0', '7za.exe'], ['nsis-3.0.4.1', 'makensis.exe'], ['nsis-resources-3.4.1', 'WinShell.dll']]) {
    const dir = path.join(cache, folder);
    check(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
      && filesUnder(dir).some(f => path.basename(f) === tool), '缺少离线工具 ' + folder + ' / ' + tool);
    copyTree(dir, path.join(dest, folder));
  }
  for (const name of ['7zip-win-x64.tar.gz', 'nsis-3.0.4.1.7z', 'nsis-resources-3.4.1.7z']) {
    const file = fs.globSync('downloads/*/' + name, { cwd: cache })[0];
    check(file, '缺少离线缓存 ' + name);
    fs.mkdirSync(path.dirname(path.join(dest, file)), { recursive: true });
    fs.copyFileSync(path.join(cache, file), path.join(dest, file), fs.constants.COPYFILE_EXCL);
  }
}

// 真实查新、验签和备份。用替身模拟空闲、窗口保存、退出及安装放行，不启动安装助手。
export async function checkHandoff({ createLocalUpdate, base, exe, identity, service }) {
  let idle = 0, quit = false, allowed = false;
  const update = createLocalUpdate({
    base, identity, from, exe, idleSeconds: () => idle, inFront: () => false, available: () => true,
    quit: () => { quit = true; }, flush: async () => ({ ok: true, pending: 0 }),
    backup: version => service.backupForUpgrade(version),
  }, undefined, async request => {
    check(request.from === from && request.to === to, '查新的目标版本不符。');
    return { alive: () => true, go: () => { allowed = true; } };
  });
  update.start([]);
  await update.check();
  check(!quit && !update.requested(), '操作中不应退出。');
  idle = 1200;
  await update.check();
  check(quit && update.requested(), '空闲时 A 没有接受 B，请检查配对及新旧包签名。');
  console.log('通过  A 正在操作时继续等待，模拟空闲后查到 B，两个包的清单签名与文件摘要都已核对。');
  check(await update.beforeShutdown() && !allowed, '备份失败或放行过早。');
  const backups = path.join(base, 'DouBearSolo', 'journal', 'backups');
  const saved = fs.readdirSync(backups).find(n => n.endsWith('_发布前-' + to));
  check(saved && fs.statSync(path.join(backups, saved, 'data', 'doubear.sqlite')).size > 0, '未找到发布前备份。');
  update.afterStop(await service.stop());
  check(allowed, 'A 停止后未放行。');
  console.log('通过  已备份虚构手账，A 的内置服务安全停止，模拟换包已放行。');
  return path.join(backups, saved, 'data', 'doubear.sqlite');
}

async function main() {
  console.log('只检核本机单机版。只用虚构数据，不安装、不上传、不替换正在使用的程序。');
  check(process.platform === 'win32' && process.arch === 'x64' && process.version === 'v24.14.0',
    '请使用 Windows x64 及 Node.js v24.14.0。');
  const license = path.join(repo, '.tmp/public-releases/Node-LICENSE.txt');
  for (const file of [license, ...['.bin/electron-builder.cmd', 'electron/dist/version', 'electron/dist/electron.exe']
    .map(p => path.join(repo, 'desktop/node_modules', p))]) {
    check(fs.existsSync(file), '缺少本机打包依赖 ' + file);
  }
  const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA, 'electron-builder/Cache');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'NotePair-pack-'));
  console.log('本次检核目录（请勿运行其中的安装包） ' + work);
  const env = isolatedEnv(work, process.env);
  const base = env.LOCALAPPDATA, source = path.join(base, 'DouBearSolo');
  fs.mkdirSync(base);
  fs.mkdirSync(env.APPDATA);
  copyTools(cache, env.ELECTRON_BUILDER_CACHE);
  process.chdir(work);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);

  async function pack(name, version, pair) {
    console.log('正在打包 ' + name + '  ' + version + '，请等待…');
    const { file, identity } = await build({ repo, base, version, pair, license });
    const dest = path.join(work, name);
    extract(file, dest);
    const resources = path.join(dest, 'resources'), app = path.join(resources, 'app');
    const config = readJson(path.join(app, 'app-config.json'));
    const exe = path.join(dest, 'DouBearSolo.exe');
    const { eligible, createLocalUpdate } = require(path.join(app, 'local-solo-update.cjs'));
    check(eligible({ packaged: true, platform: 'win32', arch: 'x64', argv: [], config, exe, base, root: source })
      && identity.source === config.localBuild.source && identity.publicKey === config.localBuild.publicKey
      && readJson(path.join(app, 'package.json')).version === version, name + ' 的配对信息或版本不符。');
    console.log('通过  ' + name + ' 已打包，签名清单、包内配对和版本一致。');
    return { resources, app, exe, identity: config.localBuild, createLocalUpdate };
  }
  const a = await pack('A', from, true);
  const sketch = { noteId: 'sketch-upgrade-1234', body: JSON.stringify({
    kind: 'sketch', v: 1, title: '待续', autoCarry: true, edges: [], strokes: [],
    shapes: [{ id: 'first', kind: 'rect', text: '明天接着画', x: 64, y: 76, w: 160, h: 56, fontSize: 18, seed: 10 }],
  }) };
  await seed(a.resources, source, sketch);
  const { startSolo } = require(path.join(a.app, 'public-edition.cjs'));
  const service = await startSolo({ base: a.resources, runtime: path.join(a.resources, 'node.exe'), root: path.join(source, 'journal') });
  try {
    const b = await pack('B', to, false);
    const backup = await checkHandoff({ ...a, base, service });
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(backup, { readOnly: true });
    try {
      check(db.prepare('SELECT body FROM notes WHERE note_id = ?').get(sketch.noteId)?.body === sketch.body,
        '升级前备份中的涂鸦板缺失或有变化。');
    } finally { db.close(); }
    check(await upgrade(b.resources, source, path.join(work, 'readback'), to) === from, '旧手账版本不符。');
    console.log('通过  从备份和新版手账中分别读回了同一块涂鸦板，文字和自动接力标记一致。');
  } finally { await service.stop(); }
  console.log('保留本次检核目录（请勿运行其中的安装包） ' + work);
  console.log('本机打包检核通过。未实装，未验证窗口保存、安装器换包、重开及失败回退。');
}

if (import.meta.main) main().catch(error => {
  console.error('本机打包检核失败。' + error.message);
  process.exitCode = 1;
});
