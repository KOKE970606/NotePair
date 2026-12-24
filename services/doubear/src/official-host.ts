// 只有官方自部署启动器拉起的主机才接受这组 IPC。单机、内部自用及开发主机不挂载升级入口。
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { backupNow } from './backup.ts';
import { isLocalNetwork, isLoopback } from './net.ts';

export type Identity = { channel: 'stable' | 'acceptance'; publicKey: string };
export type Notes = { zh: string; en: string };
type Kind = 'host' | 'client';
type Signed = {
  version: string; notes: Notes;
  files: Record<Kind, { name: string; size: number; sha256: string }>;
};
export type Envelope = { signed: Signed; signature: string };
export type VerifiedSource = {
  source: 'github' | 'cnb' | 'host'; version: string; kind: 'manifest' | 'solo' | Kind;
};
type DownloadDetail = {
  source: VerifiedSource['source']; stage: 'download' | 'probing' | 'switched' | 'verifying';
  speed?: number; eta?: number;
};
export type FeedOptions = {
  fetchImpl?: typeof fetch; signal?: AbortSignal; onVerified?: (info: VerifiedSource) => void;
  onProgress?: (bytes: number, total: number, detail: DownloadDetail) => void;
};
export type Feed = {
  validateIdentity(id: Identity): void;
  officialSource(id: Identity): string;
  compareVersions(left: string, right: string): number;
  discover(id: Identity, options?: FeedOptions & { version?: string }): Promise<Envelope | null>;
  verifyManifest(id: Identity, envelope: Envelope): Signed;
  download(id: Identity, envelope: Envelope, kind: Kind, file: string, options?: FeedOptions): Promise<string>;
  verifyFile(id: Identity, envelope: Envelope, kind: Kind, file: string): Promise<string>;
};
export type HostStatus = {
  phase: 'checking' | 'current' | 'offline' | 'ready' | 'downloading' | 'saving' | 'restarting'
    | 'updated' | 'downloadFailed' | 'busy' | 'backupFailed' | 'rolledBack';
  current: string; target?: string; notes?: Notes;
  preparing?: 'manifest' | 'rollback' | 'unpack';
  transfer?: DownloadDetail & {
    version: string; kind: Kind; rollback: boolean; bytes: number; total: number; switched: boolean;
  };
};
export type ClientRelease = { envelope: Envelope; path: string };

export function readHostIdentity(base: string): { identity: Identity; feed: Feed } {
  const config = JSON.parse(readFileSync(join(base, 'desktop', 'app-config.json'), 'utf8'));
  if (config.edition !== 'host' || !config.officialUpdate || config.localBuild) throw Error('不是官方自部署主机');
  const feed = createRequire(import.meta.url)(join(base, 'desktop', 'official-feed.cjs')) as Feed;
  feed.validateIdentity(config.officialUpdate);
  return { identity: config.officialUpdate, feed };
}

export function canInstall(status: HostStatus, version: unknown) {
  return !!version && version === status.target &&
    ['ready', 'downloadFailed', 'backupFailed', 'busy', 'rolledBack'].includes(status.phase);
}

export function hostBridge(base: string, root: string, version: string) {
  if (!process.connected || !process.env.DOUBEAR_HOST_PROBE) throw Error('请通过官方主机启动程序启动');
  const { identity, feed } = readHostIdentity(base);
  const clients = new Map<string, ClientRelease>();
  let status: HostStatus = { phase: 'checking', current: version };
  let sampleAt = 0;
  // 启动时先只响应父进程的探针。父进程完成健康检查并写入启用版本后才放开。
  let active = false, draining = false, pending = 0;
  const send = (message: object) => {
    if (process.connected) process.send!(message, () => {});
  };
  const bridge = {
    accepting: () => active && !draining,
    enter() { pending++; },
    leave() { pending--; },
    async finishWork() {
      draining = true;
      while (pending) await wait(75);
    },
    allowRead(req: IncomingMessage) {
      if (req.method !== 'GET' || !isLoopback(req.socket.remoteAddress || '')) return false;
      if (active && draining && req.url === '/api/admin/host-update') return true;
      return req.headers['x-notepair-probe'] === process.env.DOUBEAR_HOST_PROBE &&
        (req.url === '/api/version' || req.url === '/api/auth/status');
    },
    admin: {
      status() {
        // 传输中断没有新样本时，仍保留进度，但不沿用过时的速度和剩余时间。
        if (!status.transfer || performance.now() - sampleAt < 4000) return status;
        return { ...status, transfer: { ...status.transfer, speed: undefined, eta: undefined } };
      },
      install(target: string) {
        if (!bridge.accepting() || !canInstall(status, target) || !process.connected) return false;
        status = { ...status, phase: 'downloading', preparing: 'manifest' };
        send({ type: 'host-install', target });
        return true;
      },
    },
    async client(req: IncomingMessage, res: ServerResponse, url: URL) {
      const missing = () => res.writeHead(404).end();
      if (req.method !== 'GET' || !isLocalNetwork(req.socket.remoteAddress || '')) return missing();
      const selected = url.searchParams.get('version') ?? version;
      const release = clients.get(selected);
      if (!release) return missing();
      const { envelope, path } = release;
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (url.pathname === '/api/official-update/manifest') {
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(envelope));
      }
      if (url.pathname !== '/api/official-update/client' || !url.searchParams.has('version')) return missing();
      try {
        if (!lstatSync(path).isFile()) return missing();
        await feed.verifyFile(identity, envelope, 'client', path);
        res.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream',
          'Content-Length': envelope.signed.files.client.size });
        await pipeline(createReadStream(path), res);
      } catch {
        if (!res.headersSent) return missing();
        res.destroy();
      }
    },
    listen(port: number, startJobs: () => void, shutdown: () => void) {
      if (!process.connected) return shutdown();
      process.once('disconnect', shutdown);
      process.on('message', async raw => {
        const message = raw as { type: string; status: HostStatus; clients: ClientRelease[]; target: string };
        if (message.type === 'host-stop') return shutdown();
        if (message.type === 'host-activate' && !active) {
          for (const client of message.clients) {
            const signed = feed.verifyManifest(identity, client.envelope);
            if (feed.compareVersions(signed.version, version) <= 0) clients.set(signed.version, client);
          }
          status = message.status;
          active = true;
          startJobs();
          send({ type: 'host-active' });
        }
        if (message.type === 'host-status') {
          status = message.status;
          sampleAt = performance.now();
        }
        if (message.type === 'host-resume') draining = false;
        if (message.type !== 'host-prepare' || !bridge.accepting() || status.target !== message.target) return;
        // 暂停新任务，已接下的保存、附件和后台整理要全部结束。超时或备份失败直接继续用当前服务。
        draining = true;
        const deadline = Date.now() + 60_000;
        while (pending && Date.now() < deadline) await wait(75);
        let error = '';
        if (pending) error = 'busy';
        else {
          try { backupNow(root, { kind: 'release', note: message.target }); }
          catch { error = 'backupFailed'; }
        }
        if (error) draining = false;
        send({ type: 'host-prepared', error });
      });
      send({ type: 'host-listening', version, port });
    },
  };
  return bridge;
}
