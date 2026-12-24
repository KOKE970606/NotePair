// Start.bat 始终指向首装目录。只切换带签名的程序版本，手账和备份留在原位置。
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeTextAtomic } from './atomic-file.ts';
import { extractHost } from './host-archive.ts';
import { canInstall, readHostIdentity, type ClientRelease, type Envelope, type FeedOptions,
  type HostStatus, type VerifiedSource } from './official-host.ts';

type Options = {
  base: string; root: string; port: number; host: '127.0.0.1' | '0.0.0.0';
  fetchImpl?: typeof fetch;
  onUnexpectedExit?: () => void;
};
type Cached = { version: string; folder: string };
type Message = { type: string; version?: string; port?: number; target?: string; error?: 'busy' | 'backupFailed' };
type Running = { program: string; child: ChildProcess; version: string };
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const versionAt = (dir: string) => read(join(dir, 'desktop', 'version.json')).version as string;

function directory(dir: string) {
  if (!lstatSync(dir).isDirectory()) throw Error('升级目录无效');
  return dir;
}

function send(child: ChildProcess, data: object) {
  if (child.connected) child.send(data, () => {});
}

function receive(child: ChildProcess, type: string, timeout = 30_000) {
  return new Promise<Message>((accept, reject) => {
    const timer = setTimeout(failed, timeout);
    function clear() {
      clearTimeout(timer);
      child.off('message', readMessage);
      child.off('exit', failed);
      child.off('error', failed);
    }
    function failed() { clear(); reject(Error('主机未响应 ' + type)); }
    function readMessage(message: Message) {
      if (message.type !== type) return;
      clear();
      accept(message);
    }
    child.on('message', readMessage);
    child.once('exit', failed);
    child.once('error', failed);
    if (!child.connected) failed();
  });
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((accept, reject) => {
    const timeout = setTimeout(() => reject(Error('主机尚未退出')), 30_000);
    child.once('exit', () => { clearTimeout(timeout); accept(); });
    send(child, { type: 'host-stop' });
  });
}

export async function startOfficialHost(options: Options) {
  const { base, root, host, fetchImpl } = options;
  const { identity, feed } = readHostIdentity(base);
  const initial = versionAt(base);
  feed.compareVersions(initial, initial);
  const parent = join(dirname(root), 'updates');
  mkdirSync(parent, { recursive: true });
  const home = join(directory(parent), identity.channel + '-' + feed.officialSource(identity).slice(-16));
  mkdirSync(home, { recursive: true });
  const pointer = join(directory(home), 'active.json');
  const controller = new AbortController();
  let port = options.port;
  let running: Running | undefined, offered: Envelope | undefined;
  let operation: Promise<void> | undefined, checking: Promise<void> | undefined;
  let status: HostStatus = { phase: 'checking', current: initial };
  let closed = false;

  // 只留最近一次核验成功的来源，不保存下载地址。回退文件单独记录，不覆盖本次更新。
  async function transfer<T>(run: (options: FeedOptions) => Promise<T>, rollback = false) {
    let verified: VerifiedSource | undefined;
    const result = await run({ fetchImpl, signal: controller.signal, onVerified(info) { verified = info; } });
    if (verified && identity.channel === 'stable') {
      const { source, version, kind } = verified;
      try {
        if (!['github', 'cnb'].includes(source) || !['manifest', 'host', 'client'].includes(kind)) return result;
        directory(parent);
        const file = join(directory(home), 'source-' + (rollback ? 'rollback-' : '') + kind + '.json');
        const prior = lstatSync(file, { throwIfNoEntry: false });
        if (!prior || prior.isFile()) {
          await writeTextAtomic(file, JSON.stringify({ source, version, kind, at: new Date().toISOString() }));
        }
      } catch {
        // 诊断记录不参与信任判断，写入失败不应阻止查新或安装。
      }
    }
    return result;
  }

  // 只信任首装包固定的公钥和渠道。缓存文件夹名来自本机临时目录，版本取自已验签清单。
  function cached(entry: Cached): ClientRelease {
    if (!/^pkg-[a-zA-Z0-9]{6}$/.test(entry.folder)) throw Error('无效更新缓存');
    const dir = directory(join(home, entry.folder));
    const envelope = read(join(dir, 'manifest.json'));
    if (feed.verifyManifest(identity, envelope).version !== entry.version) throw Error('缓存版本不符');
    return { envelope, path: join(dir, 'client.exe') };
  }
  function load(): Cached[] {
    if (!existsSync(pointer)) return [];
    try {
      const stored = read(pointer);
      if (!Array.isArray(stored)) throw Error('主机版本记录损坏');
      return stored.filter((entry: Cached, index: number) => {
        try { cached(entry); return true; }
        catch {
          if (index === 0) status = { phase: 'rolledBack', current: initial };
          return false;
        }
      });
    } catch {
      status = { phase: 'rolledBack', current: initial };
      return [];
    }
  }
  let history = load();
  async function unpack(entry: Cached) {
    const { envelope, path } = cached(entry);
    const archive = join(dirname(path), 'host.zip');
    await feed.verifyFile(identity, envelope, 'host', archive);
    const program = await extractHost(archive, home);
    try {
      const config = read(join(program, 'desktop', 'app-config.json'));
      if (versionAt(program) !== entry.version || config.edition !== 'host' || config.localBuild ||
          feed.officialSource(config.officialUpdate) !== feed.officialSource(identity) ||
          !lstatSync(join(program, 'node.exe')).isFile() ||
          !lstatSync(join(program, 'services', 'doubear', 'src', 'server.ts')).isFile()) throw Error('主机包版本或类型不符');
      return program;
    } catch (error) {
      await discard(program);
      throw error;
    }
  }
  // 只清理本次操作创建的临时目录，不递归处理来自配置或请求的路径。
  async function discard(dir: string) {
    if (dirname(dir) !== home || !/^(run|pkg)-[a-zA-Z0-9]{6}$/.test(dir.slice(home.length + 1))) return;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  async function stage(envelope: Envelope, includeHost: boolean, temporary: string[], rollback = false): Promise<Cached> {
    const { version } = feed.verifyManifest(identity, envelope);
    const { current, target, notes } = status;
    const dir = await mkdtemp(join(home, 'pkg-'));
    temporary.push(dir);
    for (const kind of includeHost ? ['host', 'client'] as const : ['client'] as const) {
      const path = join(dir, kind === 'client' ? 'client.exe' : 'host.zip');
      // 只给管理页当前文件的有效字节。阶段、首块、切源立刻通知，连续数据限频以免阻塞主机 IPC。
      let last: HostStatus['transfer'], sentAt = 0;
      const onProgress: FeedOptions['onProgress'] = (bytes, total, detail) => {
        const { source, speed, eta } = detail;
        const stage = bytes === total ? 'verifying' : detail.stage;
        const now = performance.now();
        if (last && last.source === source && last.stage === stage &&
            last.bytes > 0 && bytes >= last.bytes && now - sentAt < 250) return;
        const switched = stage === 'switched' || !!last && (last.switched || last.source !== source);
        last = { version, kind, rollback, bytes, total, source, stage, speed, eta, switched };
        sentAt = now;
        update({ current, target, notes, phase: 'downloading', transfer: last });
      };
      await transfer(network => feed.download(identity, envelope, kind, path, { ...network, onProgress }), rollback);
      await feed.verifyFile(identity, envelope, kind, path);
    }
    await writeTextAtomic(join(dir, 'manifest.json'), JSON.stringify(envelope));
    return { version, folder: dir.slice(home.length + 1) };
  }

  function update(next: HostStatus) {
    status = next;
    if (running) send(running.child, { type: 'host-status', status });
  }
  async function discover() {
    try {
      const envelope = await transfer(network => feed.discover(identity, network));
      if (closed || operation) return;
      const current = status.current;
      if (envelope && feed.compareVersions(envelope.signed.version, current) > 0) {
        const { version, notes } = feed.verifyManifest(identity, envelope);
        if (version !== status.target || envelope.signature !== offered?.signature) {
          update({ phase: 'ready', current, target: version, notes });
        }
        offered = envelope;
      } else if (status.phase !== 'updated' && status.phase !== 'rolledBack') {
        offered = undefined;
        update({ phase: 'current', current });
      }
    } catch {
      if (!closed && !operation && !offered && !['updated', 'rolledBack'].includes(status.phase)) {
        update({ phase: 'offline', current: status.current });
      }
    }
  }
  function check() {
    if (closed || operation) return Promise.resolve();
    return checking ??= discover().finally(() => { checking = undefined; });
  }

  async function launch(program: string, version: string): Promise<Running> {
    const secret = randomBytes(32).toString('hex');
    const child = spawn(join(program, 'node.exe'), [join(program, 'services', 'doubear', 'src', 'server.ts')], {
      cwd: program, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: host,
        DOUBEAR_ADMIN_ACCESS: 'local', DOUBEAR_MANAGED_HOST: '1', DOUBEAR_HOST_PROBE: secret,
        DOUBEAR_SOLO: '', DOUBEAR_CHECK_TOOLS: '', DOUBEAR_MODEL_SETTINGS_ROOT: '', NODE_PATH: '', NODE_OPTIONS: '' },
    });
    // Windows 拒绝启动损坏的二进制时，进程可能在可监听 IPC 前就已断开。
    child.on('error', error => console.error('主机进程错误', (error as NodeJS.ErrnoException).code));
    try {
      const ready = await receive(child, 'host-listening');
      if (ready.version !== version || !ready.port || (port && ready.port !== port)) throw Error('主机版本或端口不符');
      port = ready.port;
      async function probe(url: string) {
        const response = await fetch('http://127.0.0.1:' + port + url, {
          redirect: 'error', headers: { 'x-notepair-probe': secret }, signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw Error('主机健康检查未通过');
        return response.json();
      }
      if ((await probe('/api/version')).version !== version ||
          typeof (await probe('/api/auth/status')).hasUsers !== 'boolean') throw Error('主机健康检查未通过');
      return { child, program, version };
    } catch (error) {
      await stop(child);
      throw error;
    }
  }

  async function activate(server: Running, versions: Cached[], next: HostStatus) {
    const { child, version } = server;
    try {
      const clients = versions.filter(v => feed.compareVersions(v.version, version) <= 0).map(cached);
      const active = receive(child, 'host-active');
      send(child, { type: 'host-activate', status: next, clients });
      await active;
    } catch (error) {
      await stop(child);
      throw error;
    }
    running = server;
    history = versions;
    status = next;
    if (options.onUnexpectedExit) child.once('exit', (code, signal) => {
      // 正常停服与升版都会退出旧进程。只报告已启用、仍应提供服务的进程意外退出。
      if (closed || child !== running?.child || status.phase === 'restarting') return;
      console.error('主机服务异常退出', signal || code);
      options.onUnexpectedExit!();
    });
    child.on('message', async (msg: Message) => {
      // 失败反馈可能比临时包清理快。等清理结束再接受管理员的下一次点击。
      if (msg.type !== 'host-install') return;
      if (operation) await operation;
      if (child !== running?.child || closed || operation ||
          !offered || !canInstall(status, msg.target) || offered.signed.version !== msg.target) {
        if (child === running?.child) update(status);
        return;
      }
      operation = install(server, offered).catch(error => {
        console.error('主机恢复失败，请重新运行启动程序', (error as Error).message);
        process.exitCode = 1;
        options.onUnexpectedExit?.();
      }).finally(() => { operation = undefined; });
    });
  }

  async function install(old: Running, envelope: Envelope) {
    const target = envelope.signed.version;
    const temporary: string[] = [];
    let program: string | undefined;
    let candidate: Running | undefined;
    let switched = false;
    const versionInfo = { current: old.version, target, notes: envelope.signed.notes };
    update({ ...versionInfo, phase: 'downloading', preparing: 'manifest' });
    try {
      if (feed.compareVersions(target, old.version) <= 0) throw Error('不能重复安装或回退');
      if (identity.channel === 'stable') {
        // 管理员只确认自己看到的那一版。撤回、换签、两源冲突或离线时，原主机继续服务。
        const current = await transfer(network => feed.discover(identity, network));
        if (!current || current.signature !== envelope.signature) throw Error('更新清单已变化');
        envelope = current;
      }
      const latest = await stage(envelope, true, temporary);
      const versions = [latest, ...history.filter(v => feed.compareVersions(v.version, old.version) <= 0)];
      // 首次升级时把旧客户端一起留在局域网内，方便在离线电脑上补更或恢复。
      update({ ...versionInfo, phase: 'downloading', preparing: 'rollback' });
      const previous = versions.findIndex(v => v.version === old.version);
      if (previous < 0) {
        const from = await transfer(network => feed.discover(identity, { ...network, version: old.version }), true);
        if (!from || from.signed.version !== old.version) throw Error('找不到对应的旧版');
        versions.splice(1, 0, await stage(from, false, temporary, true));
      } else {
        // 缓存受损时仍需为离线设备保留可用的回退包。重取同一套签名文件，不改正在服务的旧缓存。
        const previousClient = cached(versions[previous]);
        try {
          await feed.verifyFile(identity, previousClient.envelope, 'client', previousClient.path);
        } catch {
          versions[previous] = await stage(previousClient.envelope, old.version !== initial, temporary, true);
        }
      }
      update({ ...versionInfo, phase: 'downloading', preparing: 'unpack' });
      program = await unpack(latest);
      if (closed) return;
      update({ ...versionInfo, phase: 'saving' });
      const prepared = receive(old.child, 'host-prepared', 10 * 60_000);
      send(old.child, { type: 'host-prepare', target });
      const { error } = await prepared;
      if (error) return update({ ...status, phase: error });
      if (closed) return;
      update({ ...status, phase: 'restarting' });
      await stop(old.child);
      running = undefined;
      candidate = await launch(program, target);
      // 换指针前：新主机能读到原库，但还没有一台客户端能连接它。
      await writeTextAtomic(pointer, JSON.stringify(versions));
      switched = true;
      await activate(candidate, versions, { phase: 'updated', current: target });
      offered = undefined;
      temporary.length = 0;
      program = undefined;
      if (old.program !== base) await discard(old.program);
    } catch {
      if (running) {
        send(old.child, { type: 'host-resume' });
        update({ ...versionInfo, phase: status.phase === 'saving' ? 'backupFailed' : 'downloadFailed' });
      } else {
        if (candidate) await stop(candidate.child);
        // 即使磁盘写满也要恢复旧服务，不能因为重写指针再次失败就留在停服状态。
        if (switched) await writeTextAtomic(pointer, JSON.stringify(history)).catch(() => {});
        await activate(await launch(old.program, old.version), history, { ...status, phase: 'rolledBack' });
      }
    } finally {
      if (program) await discard(program);
      for (const dir of temporary) await discard(dir);
    }
  }

  // 原来的启动入口随时可重开；优先选已验收的版本。断电遗留的临时目录没有被指针选中，不会执行。
  for (const entry of history) {
    if (feed.compareVersions(entry.version, initial) <= 0) continue;
    let program: string | undefined;
    try {
      program = await unpack(entry);
      await activate(await launch(program, entry.version), history, { ...status, current: entry.version });
      break;
    } catch {
      if (program) await discard(program);
      status = { phase: 'rolledBack', current: initial };
    }
  }
  if (!running) await activate(await launch(base, initial), history, status);
  void check();
  const timer = setInterval(() => void check(), identity.channel === 'acceptance' ? 4 * 60_000 : 30 * 60_000);
  timer.unref();
  return {
    port, check,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      controller.abort();
      await Promise.allSettled([checking, operation]);
      if (!running) return;
      await stop(running.child);
      if (running.program !== base) await discard(running.program);
    },
  };
}

if (import.meta.main) {
  const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const config = join(base, 'desktop', 'app-config.json');
  const controlled = process.argv[2] === '--public-console' && !!process.send;
  const shutdown = new AbortController();
  const requestStop = () => shutdown.abort();
  if (controlled) {
    // 先接管停止请求，避免解包、探测期间关掉启动窗口却留下后台主机。
    process.on('message', msg => { if ((msg as Message)?.type === 'console-stop') requestStop(); });
    process.once('disconnect', requestStop);
    process.once('SIGINT', requestStop);
    process.once('SIGTERM', requestStop);
  }
  let host: { port: number; close(): Promise<void> } | undefined;
  if (!existsSync(config) || !read(config).officialUpdate) {
    // 非官方自编译包保留原来的运行方式。
    const service = await import('./server.ts');
    if (controlled) host = await service.publicHostController();
  } else {
    if (!process.env.DOUBEAR_ROOT || !process.env.DOUBEAR_WEB_PORT) throw Error('请从主机启动程序进入');
    host = await startOfficialHost({
      base, root: resolve(process.env.DOUBEAR_ROOT), port: Number(process.env.DOUBEAR_WEB_PORT),
      host: process.env.DOUBEAR_HOST === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
      onUnexpectedExit: controlled ? () => { process.exitCode = 1; requestStop(); } : undefined,
    });
  }
  if (host && controlled) {
    // 官方主机到这里已经通过探测并收到 host-active。原 JSON 日志继续走标准输出。
    if (!shutdown.signal.aborted && process.connected) {
      const stopped = once(shutdown.signal, 'abort');
      process.send!({ type: 'console-ready', port: host.port }, error => { if (error) requestStop(); });
      await stopped;
    }
    await host.close();
    if (process.connected) process.disconnect();
  } else if (host) {
    process.once('SIGINT', () => void host.close());
    process.once('SIGTERM', () => void host.close());
  }
}
