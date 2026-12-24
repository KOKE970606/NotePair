// 只在主机包的两个启动脚本里使用。机器调用仍可直接运行 host-launcher.ts，保留原输出。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { language, starting, ready, stopped, failure, runtimeFailure, logUnavailable, diagnosticWarning } from './host-messages.mjs';

// 只追加到主机自己的诊断文件。一个旧日志供排查上次启动，日常小日志跨启动保留。
function diagnostics(root, unavailable) {
  const folder = join(dirname(root), 'logs');
  const file = join(folder, 'host.log');
  let fd, warned = false;
  function close() {
    if (fd === undefined) return;
    try { fs.closeSync(fd); } catch { /* 写入失败时不影响主机退出。 */ }
    fd = undefined;
  }
  function report() {
    close();
    if (!warned) unavailable();
    warned = true;
  }
  function write(text) {
    if (fd === undefined) return;
    try { fs.writeFileSync(fd, text); } catch { report(); }
  }
  try {
    if (!isAbsolute(root)) throw Error('主机目录无效');
    const parent = dirname(root);
    fs.mkdirSync(parent, { recursive: true });
    if (!fs.lstatSync(parent).isDirectory()) throw Error('主机目录不能是链接');
    fs.mkdirSync(folder, { recursive: true });
    if (!fs.lstatSync(folder).isDirectory()) throw Error('日志目录不能是链接');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('日志文件无效');
    if (stat?.size > 2 * 1024 * 1024) {
      const prior = join(folder, 'host.previous.log');
      const old = fs.lstatSync(prior, { throwIfNoEntry: false });
      if (!old || (old.isFile() && old.nlink === 1)) fs.renameSync(file, prior);
    }
    fd = fs.openSync(file, 'a', 0o600);
    write('\n[' + new Date().toISOString() + '] NotePair\n');
  } catch { report(); }
  return { write, close };
}

export function launchConsole({
  base = import.meta.dirname, env = process.env, locale = Intl.DateTimeFormat().resolvedOptions().locale,
  interfaces = os.networkInterfaces, print = console.log,
} = {}) {
  const lang = language(locale);
  const lan = env.DOUBEAR_HOST === '0.0.0.0';
  const requested = Number(env.DOUBEAR_WEB_PORT);
  const root = env.DOUBEAR_ROOT;
  print(starting(lang, lan));
  if (!root || !isAbsolute(root) || !Number.isInteger(requested) || requested < 0 || requested > 65535) {
    print(failure(lang, 'EINVAL', requested));
    return { stop() {}, done: Promise.resolve(1) };
  }
  const log = diagnostics(root, () => print(logUnavailable(lang)));
  let child, active = false, stopping = false, warned = false, code;
  function error(err) {
    log.write(String(err.stack || err) + '\n');
    code ||= err.code;
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    if (child?.connected) child.send({ type: 'console-stop' }, () => {});
  }
  const done = new Promise(resolve => {
    function finish(exit) {
      log.write('[' + new Date().toISOString() + '] exit ' + exit + '\n');
      log.close();
      if (stopping && (exit === 0 || exit === null)) {
        print(stopped(lang));
        return resolve(0);
      }
      print(active ? runtimeFailure(lang, code || exit || 'HOST_EXIT') : failure(lang, code || 'HOST_EXIT', requested));
      resolve(1);
    }
    try {
      child = spawn(process.execPath, [join(base, 'services/doubear/src/host-launcher.ts'), '--public-console'], {
        cwd: base, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
    } catch (err) { error(err); return finish(1); }
    child.on('error', error);
    child.stdout.on('data', log.write);
    child.stderr.on('data', log.write);
    const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
    lines.on('line', line => {
      if (!line.trim() || /^\(node:\d+\) ExperimentalWarning: SQLite|^\(Use .node .*--trace-warnings/.test(line)) return;
      const reason = line.match(/\b(EADDRINUSE|EADDRNOTAVAIL|EACCES|EPERM|ENOENT|ENOSPC|SQLITE_[A-Z_]+|ERR_[A-Z_]+)\b/);
      if (reason && !code) code = reason[1];
      if (active && !stopping && !warned) {
        warned = true;
        print(diagnosticWarning(lang));
      }
    });
    // 不能用 stdout 里的旧 JSON 或一个碰巧能打开的端口推断就绪。
    child.on('message', message => {
      if (stopping || message?.type !== 'console-ready') return;
      const port = message.port;
      if (!Number.isInteger(port) || port < 1 || port > 65535 || (requested && requested !== port)) return;
      code = undefined;
      if (active) return;
      active = true;
      let cards = {};
      if (lan) {
        try { cards = interfaces(); } catch (err) { log.write(String(err) + '\n'); }
      }
      print(ready(lang, lan, port, cards));
    });
    // close 在两个管道都已读完后触发，端口冲突等晚到的诊断不会被丢弃。
    child.once('close', finish);
  });
  return { stop, done };
}

if (import.meta.main) {
  const host = launchConsole();
  process.on('SIGINT', host.stop);
  process.on('SIGTERM', host.stop);
  process.exitCode = await host.done;
}
