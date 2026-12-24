// 在一次性源码副本上离线构建多代三种官方包。只执行解包后的服务和升级检查，绝不启动桌面安装器。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { backupNow, copyTree } from '../services/doubear/src/backup.ts';
import { build, check, readJson, repo, snapshot, sha, validatedTag } from './public-release/build.mjs';
import { verify, seed, upgrade, extract } from './public-release/verify.mjs';
import { createKey, getIdentity } from './sign-official.mjs';
import { copyTools, isolatedEnv } from './verify-local-solo.mjs';

const require = createRequire(import.meta.url);
// 旧版必须来自原标签。只在临时目录为它嵌入当次检核公钥，不能修改任何更新代码。
const dual = import.meta.main && process.argv[2] === '--dual';
const transition = dual || (import.meta.main && process.argv[2] === '--from-070');
// 小包裹操作由正在运行的旧版决定，两代均使用本轮开发快照，绝不对外创建这两个测试版本。
const parcel = import.meta.main && process.argv[2] === '--parcel';
const [a, b] = transition ? ['0.7.0', '0.7.1'] : parcel ? ['0.7.2', '0.7.3'] : ['0.6.71', '0.6.72'];
const versions = dual ? [a, b, '0.7.2'] : [a, b];

async function main() {
  check(process.platform === 'win32' && process.arch === 'x64' && process.version === 'v24.14.0', '需要 Windows x64 和 Node.js v24.14.0。');
  check(fs.existsSync(path.join(repo, '.tmp/public-releases/Node-LICENSE.txt')), '需要已缓存的 Node 许可。');
  const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA, 'electron-builder/Cache');
  const assets = !transition && !parcel && process.argv[2] && path.resolve(process.argv[2]);
  const commit = transition ? validatedTag(a) : null;
  if (transition) check(commit === 'd9bc33353f9ec3d52510e98a5af0c79ba486055a', 'v0.7.0 与已核对的正式提交不一致。');
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'np-ab-'));
  const work = temp.path;
  console.log('隔离目录（请勿安装其中的程序） ' + work);
  try {
    await runChecks(work, cache, assets, commit);
  } catch (error) {
    for (const v of versions) {
      for (const suite of ['release', 'desktop', 'service']) {
        const file = path.join(work, v, suite + '.log');
        if (fs.existsSync(file) && error.message.includes(suite + '.log')) {
          console.error(v, suite, fs.readFileSync(file, 'utf8').slice(-2600));
        }
      }
    }
    throw error;
  } finally {
    // 版本过渡检核会生成数 GB 安装文件。成功或失败都回收此次创建的临时目录。
    process.chdir(path.dirname(work));
    temp.remove();
  }
}

async function runChecks(work, cache, assets, commit) {
  const env = isolatedEnv(work, process.env);
  fs.mkdirSync(env.LOCALAPPDATA);
  fs.mkdirSync(env.APPDATA);
  copyTools(cache, env.ELECTRON_BUILDER_CACHE);
  process.chdir(work);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  const key = path.join(work, 'offline-only.pem');
  createKey(key);
  const identity = getIdentity(transition ? 'stable' : 'acceptance', key);
  try {
    for (const version of versions) fs.mkdirSync(path.join(work, version));
    for (const [index, version] of versions.entries()) {
      const dir = path.join(work, version), src = path.join(dir, 'src');
      if (index === 0 || (transition && index === 1)) {
        snapshot(dir, index === 0 ? commit : null);
        // 下一代复用同一份开发快照，必须在编译和打包前复制。
        if (versions[index + 1] && (!transition || index === 1)) {
          copyTree(src, path.join(work, versions[index + 1], 'src'));
        }
      }
      console.log('构建 ' + version);
      const out = build(dir, src, version, { identity, keyFile: key });
      await verify(dir, src, out, version, index ? path.join(work, versions[index - 1], 'sample') : null, identity);
    }
  } finally { fs.rmSync(key, { force: true }); }
  if (transition) {
    const { stableReleases } = await import('./public-release/verify-downloads.mjs');
    const releases = await stableReleases(work, identity, commit, a, b);
    await exercise(work, releases);
    releases.checkRequests();
    if (dual) {
      await releases.verifyBoth(versions[2]);
      for (const source of ['cnb', 'github']) {
        const isolated = releases.only(source, versions[2]);
        console.log('隔离复验  0.7.1 → 0.7.2，仅可用 ' + source);
        await exercise(work, isolated);
        isolated.checkRequests();
      }
      await followOldLauncher(work, path.join(work, a, 'unpacked-Host/DouBear-Host'), releases.githubHistory);
    }
  } else {
    if (assets) await legacy(work, assets);
    else console.log('未指定 0.6.0 公开包目录，未检核首次手动过渡。');
    await exercise(work);
  }
}

// 用本次签出的原始字节模拟 GitHub，不替换任何验签、下载、解包、备份或主机切换逻辑。
function localReleases(work) {
  const api = 'https://api.github.com/repos/BearDouDou/NotePair/releases';
  const asset = 'https://github.com/BearDouDou/NotePair/releases/download/';
  let visible = [a];
  const release = v => ({ tag_name: 'np-check-v' + v, draft: false, prerelease: true });
  return {
    showB() { visible = [b, a]; },
    async fetchImpl(url) {
      if (url === api + '?per_page=30') return Response.json(visible.map(release));
      for (const v of visible) {
        const tag = release(v).tag_name;
        if (url === api + '/tags/' + tag) return Response.json(release(v));
        if (!url.startsWith(asset + tag + '/')) continue;
        const name = url.slice((asset + tag + '/').length);
        if (!['NotePair-update.json', 'DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip'].includes(name)) break;
        const file = path.join(work, v, 'packages', name.replace('-win-x64.', '-' + v + '-win-x64.'));
        return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { 'Content-Length': fs.statSync(file).size } });
      }
      throw Error('检核时不得访问其他地址');
    },
  };
}

function checkBackup(root, target) {
  const dir = path.join(root, 'backups');
  const copy = fs.readdirSync(dir).find(n => n.endsWith('_发布前-' + target));
  check(copy && fs.statSync(path.join(dir, copy, 'data/doubear.sqlite')).size > 0, '发布前未备份');
}

function desktop(work, base, { from, to, version = from, host, fetchImpl, service, notes }) {
  const kind = host ? 'client' : 'solo', name = host ? 'Client' : 'Solo';
  const bin = path.join(work, version, 'unpacked-' + name);
  const app = path.join(bin, 'resources/app'), exe = path.join(bin, 'DouBear' + name + '.exe');
  const config = readJson(path.join(app, 'app-config.json'));
  const identity = config.officialUpdate;
  const { createOfficialUpdate, eligible } = require(path.join(app, 'official-update.cjs'));
  const root = path.join(base, 'DouBear' + name);
  check(eligible({ packaged: true, platform: 'win32', arch: 'x64', argv: [], config, exe, base, root }), '桌面没有接入更新');
  let time = Date.now(), idle = false, allowed = false, quit = false, online = true, calls = 0;
  const states = [];
  // 覆盖旧版两小时与新版十分钟的查新间隔，不能把两次检查挤在同一轮。
  const step = 3 * 60 * 60 * 1000;
  const update = createOfficialUpdate({
    base, from: version, identity, kind, host, exe, now: () => time,
    onStatus: status => states.push(status),
    async fetchImpl(url, init) {
      calls++;
      if (!online) throw Error('模拟离线');
      if (host) {
        check(new URL(url).origin === host, '客户端不应向外请求此版本');
        return fetch(url, init);
      }
      return fetchImpl(url, init);
    },
    idleSeconds: () => idle ? 1200 : 0, inFront: () => !idle,
    available: () => !notes || (notes.hasVerifiedUser() && notes.readyForUpgrade()), quit: () => { quit = true; },
    flush: async () => notes ? notes.flush() : { ok: true, pending: 0 },
    backup: async target => service ? service.backupForUpgrade(target) : true,
  }, async request => {
    check(request.from === from && request.to === to && request.kind === kind, '安装目标不对');
    return { alive: () => true, go: () => { allowed = true; } };
  });
  update.start([]);
  return {
    async wait({ offline = false, busy = false } = {}) {
      online = !offline;
      idle = !busy;
      const before = calls;
      time += step;
      await update.check();
      check(calls > before && !quit && !update.requested(), name + ' 未查新或过早退出');
      if (parcel && busy) {
        const progress = states.filter(s => s.phase === 'downloading' && s.version === to).map(s => s.progress);
        check(progress[0] === 0 && progress.at(-1) === 1 && progress.some(n => n > 0 && n < 1)
          && update.status().phase === 'ready' && update.status().version === to, name + ' 缺少进度或就绪包裹');
        console.log(name + ' 真实包下载进度 ' + progress.length + ' 次，校验后点亮 ' + to);
      } else if (parcel && !notes) {
        check(update.status().phase === 'idle', name + ' 本版或未确认的主机不应显示可安装包裹');
      }
    },
    async install() {
      online = true;
      if (parcel && !notes) {
        check(!idle && await update.install() && quit && update.requested(), name + ' 点击后未请求换版');
        check(!await update.install() && update.status().phase === 'installing', '重复触发了安装');
        console.log(name + ' 在活动状态点击包裹请求更新，拒绝重复点击。');
      }
      idle = true;
      time += step;
      // 查新定时器和账号复核都可能正在进行。等待真实空闲判定，不能跳过身份和落盘检查。
      await until(async () => {
        await update.check();
        return quit && update.requested();
      }, name + ' 未在空闲时接受新版本', 15000);
      check(await update.beforeShutdown() && !allowed, '保存失败或过早放行');
      if (service) checkBackup(path.join(root, 'journal'), to);
      if (notes) check((await notes.shutdown({ requireSynced: true })).ok, '关闭前未完成补交');
      update.afterStop(service ? await service.stop() : true);
      check(allowed, name + ' 安装交接失败');
    },
  };
}

const credentials = { password: 'test-only-123456' };
const account = { name: '隔离检核', ...credentials };
const statusPath = '/api/admin/host-update';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, timeout = 90000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { if (await fn()) return; }
    catch (err) { last = err; }
    await pause(160);
  }
  throw Error(label, { cause: last });
}
export function hostApi(port) {
  const origin = 'http://127.0.0.1:' + port;
  async function request(route, cookie, data, denied = false) {
    const res = await fetch(origin + route, {
      headers: { 'Content-Type': 'application/json', Origin: origin, ...(cookie && { Cookie: cookie }) },
      ...(data && { method: 'POST', body: JSON.stringify(data) }),
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (denied) {
      await res.body?.cancel();
      return check([401, 403].includes(res.status), '普通用户不应能升级主机');
    }
    const result = await res.json();
    check(res.ok && !result.error, route + ' 失败 ' + res.status + ' ' + (result.error || ''));
    return { ...result, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  return { origin, request, version: async () => (await request('/api/version')).version };
}

export async function sampleHost(api) {
  const { request } = api;
  const admin = (await request('/api/admin/setup', null, credentials)).cookie;
  const user = (await request('/api/auth/register', null, account)).cookie;
  const { today, user: owner } = await request('/api/notes/status', user);
  const noteId = 'note-upgrade-check', body = '明天继续写';
  await request('/api/notes/create', user, { noteId, workDate: today, body, formatVersion: 1, opId: 'op-upgrade-host',
    placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 } });
  return { admin, user, today, owner: owner.id, noteId, body };
}

export async function checkHostSample({ request }, sample) {
  const { cookie } = await request('/api/auth/login', null, account);
  const { user } = await request('/api/notes/status', cookie);
  const { notes } = await request('/api/notes/day?date=' + sample.today, cookie);
  check(user.id === sample.owner && notes.some(n => n.noteId === sample.noteId && n.body === sample.body), '主机未保留原账本');
  return (await request('/api/admin/login', null, credentials)).cookie;
}

// 海外用户会继续运行 0.7.0 的首装启动器。两次只替换服务进程，保留同一数据根。
export async function followOldLauncher(work, base, githubHistory) {
  const { startOfficialHost } = await import(pathToFileURL(path.join(base, 'services/doubear/src/host-launcher.ts')).href);
  const root = path.join(fs.mkdtempSync(path.join(work, 'original-launcher-')), 'journal');
  let current = '0.7.0', latest = current;
  const options = { base, root, port: 0, host: '127.0.0.1', fetchImpl: githubHistory(() => latest) };
  let server = await startOfficialHost(options);
  try {
    const api = hostApi(server.port);
    const sample = await sampleHost(api);
    await server.check();
    for (const target of ['0.7.1', '0.7.2']) {
      latest = target;
      await server.check();
      const status = () => api.request(statusPath, sample.admin);
      await until(async () => (await status()).target === target, '原启动器未提示 ' + target, 5000);
      check(await api.version() === current, '管理员确认前已更换版本');
      await api.request(statusPath, sample.admin, { target });
      await until(async () => (await api.version()) === target, '原启动器升级失败 ' + target);
      checkBackup(root, target);
      // 管理员会话只在进程内有效。切版后用原密码重新登录，再核对结果，不能重复发起升级。
      sample.admin = await checkHostSample(api, sample);
      check((await status()).phase === 'updated', '原启动器没有确认升级 ' + target);
      current = target;
      console.log('通过  原启动器通过模拟 GitHub 切换至 ' + target + '，原账号和样例可读。');
    }
    await server.close();
    server = await startOfficialHost({ ...options, fetchImpl: async () => { throw Error('模拟离线'); } });
    const restarted = hostApi(server.port);
    check(await restarted.version() === current, '原入口离线重启后版本不符');
    await checkHostSample(restarted, sample);
    console.log('通过  0.7.0 原启动器连升两版，离线重开 0.7.2 成功。');
  } finally { await server.close(); }
}

// 让 A 的配套客户端在主机切换时保留一份未上传的本机稿。重连沿用登录会话，不向旧客户端伪造保存回执。
async function offlineDraft(work, dir, api, sample, from) {
  const file = path.join(work, from, 'unpacked-Client/resources/app/notes-local.cjs');
  const { createNotesDesktop } = require(file);
  let online = true;
  const notes = createNotesDesktop({
    serverUrl: api.origin, root: path.join(dir, 'DouBearClient/desktop'),
    async fetchImpl(url, init = {}) {
      check(new URL(url).origin === api.origin, '客户端连错主机');
      if (!online) throw Error('模拟离线');
      const headers = new Headers(init.headers);
      headers.set('Cookie', sample.user);
      return fetch(url, { ...init, headers, redirect: 'error' });
    },
  });
  try {
    check(await notes.start() && notes.hasVerifiedUser(), '客户端未能连上 A');
    check(notes.getNote(sample.noteId)?.body === sample.body, 'A 客户端没有旧记录');
    const body = '断网后补写，主机升级后自动同步';
    online = false;
    notes.edit(sample.noteId, body);
    const state = await notes.flush();
    check(state.ok && state.pending > 0 && !notes.readyForUpgrade(), '离线稿尚未安全保存或被误认为已同步');
    return {
      notes,
      async reconnect() {
        online = true;
        check(await notes._internals.settle() && notes.readyForUpgrade(), '主机切换后旧版客户端未补交草稿');
        const { notes: saved } = await api.request('/api/notes/day?date=' + sample.today, sample.user);
        check(saved.some(n => n.noteId === sample.noteId && n.body === body), '主机未收到原登录账号的离线稿');
        sample.body = body;
      },
    };
  } catch (error) {
    await notes.shutdown();
    throw error;
  }
}

export async function exercise(work, releases = localReleases(work)) {
  const { fetchImpl, showB, checkSources, from = a, to = b } = releases;
  const instance = (dir, opts) => desktop(work, dir, { from, to, ...opts });
  const resources = v => path.join(work, v, 'unpacked-Solo/resources');
  const base = path.join(work, from, 'unpacked-Host/DouBear-Host');
  const launcher = pathToFileURL(path.join(base, 'services/doubear/src/host-launcher.ts'));
  const { startOfficialHost } = await import(launcher.href);
  const dir = fs.mkdtempSync(path.join(work, 'run-'));
  const source = path.join(dir, 'DouBearSolo'), root = path.join(dir, 'server/journal');
  const { startSolo } = require(path.join(resources(from), 'app/public-edition.cjs'));
  await seed(resources(from), source, { noteId: 'sketch-upgrade-1234', body: JSON.stringify({
    kind: 'sketch', v: 1, title: '待续', autoCarry: true, edges: [], strokes: [],
    shapes: [{ id: 'first', kind: 'rect', text: '明天接着画', x: 64, y: 76, w: 160, h: 56, fontSize: 18, seed: 10 }],
  }) });
  const service = await startSolo({ base: resources(from), runtime: path.join(resources(from), 'node.exe'), root: path.join(source, 'journal') });
  const options = { base, root, port: 0, host: '127.0.0.1', fetchImpl };
  let server, draft;
  try {
    server = await startOfficialHost(options);
    const api = hostApi(server.port), { origin: host, request } = api;
    const sample = await sampleHost(api);
    const status = () => request(statusPath, sample.admin);
    await server.check();
    await until(async () => (await status()).phase === 'current', 'A 没有确认当前版本', 5000);
    const solo = instance(dir, { fetchImpl, service });
    const client = instance(dir, { host });
    const second = fs.mkdtempSync(path.join(dir, 'other-'));
    draft = await offlineDraft(work, second, api, sample, from);
    const other = instance(second, { host, notes: draft.notes });
    await solo.wait();
    await client.wait();
    await other.wait({ offline: true });
    check(await api.version() === from, '主机必须从 A 开始');
    console.log('通过  只有 A 时，单机、主机和客户端保持 A。');
    await showB();
    await server.check();
    await until(async () => {
      const view = await status();
      return view.phase === 'ready' && view.target === to;
    }, '未提示 B', 5000);
    await request(statusPath, sample.user, { target: to }, true);
    await client.wait();
    await solo.wait({ busy: true });
    await solo.install();
    await upgrade(resources(to), source, path.join(dir, 'readback'), to);
    await instance(dir, { fetchImpl, version: to }).wait();
    check(await api.version() === from, '点升级前主机不应离开 A');
    console.log('通过  单机' + (parcel ? '点击包裹' : '等待空闲') + '，确认发布前备份和停服后放行换包，新版保留涂鸦板和手账。同版不重装。');
    await request(statusPath, sample.admin, { target: to });
    await until(async () => (await api.version()) === to, '管理员确认后主机未就绪');
    await other.wait({ offline: true });
    await other.wait();
    await draft.reconnect();
    console.log('通过  A 版客户端在断网期间保存本机稿，重连后用原会话补交到 B，未同步前不安装。');
    checkBackup(root, to);
    await other.install();
    draft = undefined;
    await client.wait({ busy: true });
    await client.install();
    // 同一账号重新登录会使原会话失效。要先让离线端按原登录完成交稿和安装交接。
    const admin = await checkHostSample(api, sample);
    check((await request(statusPath, admin)).phase === 'updated', '主机状态不对');
    await instance(dir, { host, version: to }).wait();
    console.log('通过  只有管理员能确认，主机已备份并切到 B。两台客户端均核对主机发来的包，编辑中不退出，离线重连会补更。');
    checkSources?.({ dir, second, root });
    await server.close();
    server = await startOfficialHost({ ...options, fetchImpl: async () => { throw Error('模拟离线'); } });
    const restarted = hostApi(server.port);
    check(await restarted.version() === to, '离线重开后主机没有保留 B');
    await checkHostSample(restarted, sample);
    console.log('通过  从原入口离线重开主机仍是 B，管理员、用户和原便签可读。');
  } finally {
    await draft?.notes.shutdown();
    await service.stop();
    await server?.close();
  }
  console.log('已验证隔离包和真实服务。GitHub、窗口空闲与安装放行使用替身，未实装或上传。');
}

// 只允许已核对的旧公开包，以免把其他目录中的 node.exe 当作检核依赖。
const oldHashes = {
  Solo: '7294d8074655b3c9b5c17d9fc854ea131944eb3a6076ca7907b67d653fe53bed',
  Client: 'b21e59687c698c3042cc0d3ca7c1e28c8c8b5e62253c33924e008eee5c0e0c9b',
  Host: '28328675971b04b43e9d5031e1e26fb489b922b2063874301558618644e8d6dd',
};
export async function legacy(work, assets) {
  const dir = fs.mkdtempSync(path.join(work, 'legacy-'));
  for (const [edition, hash] of Object.entries(oldHashes)) {
    const file = path.join(assets, 'DouBear-' + edition + '-win-x64.' + (edition === 'Host' ? 'zip' : 'exe'));
    check(sha(file) === hash, '旧版摘要不符 ' + edition);
    extract(file, path.join(dir, edition));
    if (edition === 'Host') continue;
    const previous = readJson(path.join(dir, edition, 'resources/app/package.json'));
    const current = readJson(path.join(work, a, 'unpacked-' + edition, 'resources/app/package.json'));
    check(previous.version === '0.6.0' && previous.name === current.name &&
      previous.productName === current.productName, '旧版桌面身份已变化');
  }
  const folder = path.join(dir, 'DouBearSolo');
  await seed(path.join(dir, 'Solo/resources'), folder);
  backupNow(path.join(folder, 'journal'), { kind: 'release', note: a });
  await upgrade(path.join(work, a, 'unpacked-Solo/resources'), folder, path.join(dir, 'readback'), a);
  const base = path.join(dir, 'Host/DouBear-Host'), root = path.join(dir, 'server/journal');
  const child = spawn(path.join(base, 'node.exe'), [path.join(base, 'services/doubear/src/server.ts')], {
    windowsHide: true, cwd: base, stdio: ['ignore', 'pipe', 'inherit'], env: {
      ...process.env, DOUBEAR_ROOT: root, DOUBEAR_HOST: '127.0.0.1', DOUBEAR_WEB_PORT: '0', DOUBEAR_ADMIN_ACCESS: 'local',
    },
  });
  const finished = once(child, 'exit');
  let log = '', sample;
  child.stdout.on('data', data => { log += data; });
  try {
    await until(() => log.includes('"listening":'), '旧版主机未启动', 10000);
    const api = hostApi(Number(log.match(/"listening":"http:\/\/127\.0\.0\.1:(\d+)"/)[1]));
    check(await api.version() === '0.6.0', '旧主机版本不符');
    sample = await sampleHost(api);
    backupNow(root, { kind: 'release', note: a });
  } finally {
    child.kill();
    await finished;
  }
  const next = path.join(work, a, 'unpacked-Host/DouBear-Host');
  const { startOfficialHost } = await import(pathToFileURL(path.join(next, 'services/doubear/src/host-launcher.ts')).href);
  const server = await startOfficialHost({ base: next, root, host: '127.0.0.1', port: 0, fetchImpl: localReleases(work).fetchImpl });
  try {
    const api = hostApi(server.port);
    check(await api.version() === a, '未读到新版主机');
    await checkHostSample(api, sample);
    console.log('通过  旧公开包 0.6.0 → A，双端安装身份相同，单机和自部署主机备份后可读原手账，主机账号和管理员保留。');
  } finally { await server.close(); }
}

if (import.meta.main) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
