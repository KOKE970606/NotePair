import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { copyTree } from '../src/backup.ts';

// 不启动桌面或批处理。控制端只和本次创建的临时主机走 IPC，查新不会访问网络。
for (const official of [false, true]) test('包内启动器按实际就绪、停止、断开和故障反馈 ' + (official ? '官方' : '自编译'),
  { skip: process.platform !== 'win32' }, async t => {
    const work = mkdtempSync(join(tmpdir(), 'np-console-'));
    const service = resolve(import.meta.dirname, '..');
    const base = join(work, 'host'), app = join(base, 'services', 'doubear'), desktop = join(base, 'desktop');
    const children = new Set<ReturnType<typeof spawn>>();
    t.after(async () => {
      await Promise.all([...children].map(async child => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const closed = once(child, 'exit');
        child.kill();
        await closed;
      }));
      rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    });
    mkdirSync(desktop, { recursive: true });
    for (const item of ['src', 'prompts', 'package.json']) copyTree(join(service, item), join(app, item));
    writeFileSync(join(desktop, 'version.json'), JSON.stringify({ version: '0.7.1' }));
    if (official) {
      const { publicKey } = generateKeyPairSync('ed25519');
      const officialUpdate = { channel: 'stable', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
      writeFileSync(join(desktop, 'app-config.json'), JSON.stringify({ edition: 'host', officialUpdate }));
      copyFileSync(process.execPath, join(base, 'node.exe'));
      const shared = resolve(service, '../../desktop/official-feed.cjs');
      writeFileSync(join(desktop, 'official-feed.cjs'),
        'module.exports = { ...require(' + JSON.stringify(shared) + '), discover: async () => null };');
    }
    let run = 0;
    function start(port = 0) {
      const root = join(work, String(++run), 'journal');
      const child = spawn(process.execPath, [join(app, 'src/host-launcher.ts'), '--public-console'], {
        cwd: base, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_HOST: '127.0.0.1', DOUBEAR_WEB_PORT: String(port),
          DOUBEAR_ADMIN_ACCESS: 'local', DOUBEAR_MODEL_SETTINGS_ROOT: '', DOUBEAR_MANAGED_HOST: '',
          DOUBEAR_AUTO_BACKUP: '0', DOUBEAR_SOLO: '', NODE_OPTIONS: '', NODE_PATH: '' },
      });
      children.add(child);
      const messages: unknown[] = [];
      let stdout = '', stderr = '';
      child.stdout!.setEncoding('utf8').on('data', data => { stdout += data; });
      child.stderr!.setEncoding('utf8').on('data', data => { stderr += data; });
      child.on('message', message => messages.push(message));
      // Windows 下父端主动关闭 IPC 时，按进程退出及两条输出管道分别收尾。
      const closed = Promise.all([once(child, 'exit'), finished(child.stdout!), finished(child.stderr!)]).then(([[code]]) => {
        children.delete(child);
        return { code, stdout, stderr, messages };
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      const signal = controller.signal;
      t.after(() => clearTimeout(timer));
      return {
        child,
        async ready() {
          const [msg] = await once(child, 'message', { signal });
          assert.deepEqual(msg, { type: 'console-ready', port: msg.port });
          assert.ok(Number.isInteger(msg.port) && msg.port > 0);
          const res = await fetch('http://127.0.0.1:' + msg.port + '/api/version', { signal });
          assert.equal((await res.json()).version, '0.7.1');
          return msg.port;
        },
        async exit() {
          signal.throwIfAborted();
          return Promise.race([closed, once(signal, 'abort').then(() => assert.fail('控制端关闭后主机没有退出'))])
            .finally(() => clearTimeout(timer));
        },
      };
    }
    const first = start();
    const port = await first.ready();
    const conflict = await start(port).exit();
    assert.notEqual(conflict.code, 0);
    assert.deepEqual(conflict.messages, []);
    assert.match(conflict.stderr, /EADDRINUSE/);
    first.child.send({ type: 'console-stop' });
    const done = await first.exit();
    assert.equal(done.code, 0);
    assert.equal(done.messages.length, 1);
    assert.equal(JSON.parse(done.stdout.trim().split('\n')[0]).listening, 'http://127.0.0.1:' + port);
    const next = start(port);
    await next.ready();
    next.child.disconnect();
    assert.equal((await next.exit()).code, 0);
    const early = start(port);
    early.child.send({ type: 'console-stop' });
    assert.equal((await early.exit()).code, 0);
    const abandoned = start(port);
    abandoned.child.disconnect();
    assert.equal((await abandoned.exit()).code, 0);
    if (official) {
      appendFileSync(join(app, 'src/server.ts'),
        '\nprocess.on("message", msg => { if (msg.type === "host-activate") setTimeout(() => process.exit(23), 300); });\n');
      const failed = start(port);
      await failed.ready();
      const result = await failed.exit();
      assert.equal(result.code, 1);
      assert.match(result.stderr, /主机服务异常退出 23/);
    }
  });
