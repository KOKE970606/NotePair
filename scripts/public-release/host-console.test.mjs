// 测试入口只使用一次性目录、虚拟网卡和替身启动器。不会绑定端口或打开窗口。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchConsole } from '../public-host/host-console.mjs';
import { isolatedEnv } from '../verify-local-solo.mjs';
import { repo } from './build.mjs';
import { checkHostEntry } from './verify.mjs';

const scripts = path.join(repo, 'scripts/public-host');
const windows = { skip: process.platform !== 'win32' };

function sample(t, lan = false) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'NotePair 启动 '));
  t.after(() => temp.remove());
  const base = temp.path, env = isolatedEnv(base, process.env);
  const root = path.join(env.LOCALAPPDATA, 'DouBearHost');
  const log = path.join(root, 'logs/host.log');
  const launcher = path.join(base, 'services/doubear/src/host-launcher.ts');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.mkdirSync(env.LOCALAPPDATA);
  fs.writeFileSync(path.join(base, 'package.json'), '{"type":"module"}');
  Object.assign(env, { DOUBEAR_HOST: lan ? '0.0.0.0' : '127.0.0.1', DOUBEAR_ADMIN_ACCESS: 'local',
    DOUBEAR_ROOT: path.join(root, 'journal'), DOUBEAR_WEB_PORT: '16831' });
  const output = [];
  return { base, env, log, launcher, output, print: s => output.push(s), text: () => output.join('\n') };
}

const noise = [
  "console.log(JSON.stringify({listening:'http://0.0.0.0:16831',db:'private.sqlite',root:'private'}));",
  "console.error('(node:123) ExperimentalWarning: SQLite is an experimental feature');",
  "console.error('(Use \u0060node --trace-warnings ...\u0060 to show where the warning was created)');",
  "console.log(JSON.stringify({backup:'monthly',files:2,removed:[]}));",
].join('\n');

test('本机和局域网只在正确的 IPC 就绪信号后显示地址，原始日志可查，正常停止无报错', async t => {
  for (const locale of ['zh-CN', 'en-US']) for (const lan of [false, true]) {
    const f = sample(t, lan);
    fs.writeFileSync(f.launcher, [
      noise,
      "process.send({type:'console-ready', port:9000});",
      "process.on('message',m=>{if(m.type==='console-stop')process.exit(0);});",
      "setTimeout(()=>{process.send({type:'console-ready',port:16831});process.send({type:'console-ready',port:16831});},50);",
      'setTimeout(()=>process.exit(9),6000);',
    ].join('\n'));
    let queries = 0;
    const host = launchConsole({ ...f, locale, interfaces() {
      queries++;
      return { 'Wi-Fi': [{ family: 'IPv4', address: '192.168.20.7', internal: false }] };
    } });
    try {
      assert.doesNotMatch(f.text(), /http|已就绪|is ready/);
      for (let i = 0; i < 200 && !f.text().includes('/admin'); i++) await delay(25);
      assert.equal(queries, lan ? 1 : 0);
      assert.equal(f.output.length, 2);
      assert.match(f.text(), locale === 'zh-CN' ? /主机已就绪/ : /host is ready/);
      const links = f.text().split('\n').filter(line => line.startsWith('http'));
      assert.deepEqual(links, ['http://127.0.0.1:16831/admin', 'http://127.0.0.1:16831',
        ...(lan ? ['http://192.168.20.7:16831'] : [])]);
      assert.doesNotMatch(f.text(), /9000|0\.0\.0\.0|private|sqlite|Experimental|backup|\uFFFD/i);
    } finally {
      host.stop();
      assert.equal(await host.done, 0);
    }
    assert.match(f.text(), /主机已停止|host stopped/);
    const log = fs.readFileSync(f.log,'utf8');
    for (const term of ['private.sqlite', 'ExperimentalWarning', '"backup"', '"listening"']) assert.ok(log.includes(term));
  }
});

test('已有其他监听者或伪造 stdout 不能产生就绪信息，分块的真实错误给出处理办法', async t => {
  const f = sample(t);
  fs.writeFileSync(f.launcher, [noise, "process.stderr.write('Error: listen EADDR');",
    "setTimeout(()=>{console.error('INUSE: private');process.exitCode=1},20);"].join('\n'));
  const runner = launchConsole({ ...f, locale: 'zh-CN' });
  assert.equal(await runner.done, 1);
  assert.match(f.text(), /启动失败（EADDRINUSE）/);
  assert.match(f.text(), /端口 16831 已被占用/);
  assert.doesNotMatch(f.text(), /已就绪|http|private/);
  assert.match(fs.readFileSync(f.log, 'utf8'), /EADDRINUSE/);
});

test('服务已启动后异常退出区分于启动失败，日志故障只提示一次，网卡读取失败有排查提示', async t => {
  const f = sample(t, true);
  fs.mkdirSync(path.dirname(f.log), { recursive: true });
  fs.mkdirSync(f.log);
  fs.writeFileSync(f.launcher, [noise, "process.send({type:'console-ready',port:16831},()=>process.exit(9));"].join('\n'));
  const runner = launchConsole({ ...f, locale: 'en-US', interfaces: () => { throw Error('private adapter'); } });
  assert.equal(await runner.done, 1);
  assert.equal(f.text().match(/Cannot write/g)?.length, 1);
  assert.match(f.text(), /ipconfig/);
  assert.match(f.text(), /stopped unexpectedly/);
  assert.doesNotMatch(f.text(), /failed to start|private|sqlite/i);
});

test('Windows 两个批处理真实经过 Node 包装，保留安全范围和非零退出码，失败时不枚举真实网卡', windows, t => {
  const f = sample(t);
  for (const name of ['Start.bat','Start-LAN.bat','host-console.mjs','host-messages.mjs']) {
    const data = fs.readFileSync(path.join(scripts,name));
    if (name.endsWith('.bat')) assert.ok(data.every(b => b < 128));
    fs.writeFileSync(path.join(f.base,name), data);
  }
  fs.copyFileSync(process.execPath, path.join(f.base,'node.exe'));
  fs.writeFileSync(f.launcher, [
    "import fs from 'node:fs';",
    "const {DOUBEAR_HOST:host,DOUBEAR_WEB_PORT:port,DOUBEAR_ROOT:root,DOUBEAR_ADMIN_ACCESS:admin}=process.env;",
    "fs.writeFileSync('received.json',JSON.stringify({host,port,root,admin,flag:process.argv[2]}));",
    noise, "console.error('Error: listen EADDRINUSE');process.exitCode=1;",
  ].join('\n'));
  for (const name of ['Start.bat','Start-LAN.bat']) {
    const env = { ...f.env, DOUBEAR_ADMIN_ACCESS:'lan', DOUBEAR_WEB_PORT:'12345', DOUBEAR_HOST:'invalid' };
    const r = spawnSync('cmd.exe',['/d','/c',name], { cwd:f.base,env,windowsHide:true,encoding:'utf8',input:'\r\n',timeout:30000 });
    assert.ifError(r.error);
    assert.equal(r.status,1,r.stderr);
    assert.match(r.stdout, /EADDRINUSE/);
    assert.match(r.stdout, /正在启动|Starting the NotePair host/);
    assert.match(r.stdout, /主机启动失败|host failed to start/);
    assert.doesNotMatch(r.stdout + r.stderr, /http|private|SQLite|Experimental|backup/i);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.base,'received.json'),'utf8')), {
      host: name === 'Start.bat' ? '127.0.0.1' : '0.0.0.0',port:'16831',root:f.env.DOUBEAR_ROOT,admin:'local',flag:'--public-console',
    });
  }
});

test('解包核对兼容旧入口，拒绝新主机脚本丢失、说明被替换或脚本误入桌面包', t => {
  const { base } = sample(t);
  const copy = (src, name) => {
    const file = path.join(base, name);
    fs.copyFileSync(path.join(src, name), file);
    return file;
  };
  const old = path.join(base, 'scripts/public-host');
  fs.mkdirSync(old, { recursive:true });
  fs.writeFileSync(path.join(old,'Start.bat'), 'node.exe services/doubear/src/host-launcher.ts');
  for (const name of ['Start-LAN.bat', '使用说明.md']) fs.copyFileSync(path.join(scripts,name),path.join(old,name));
  const files = ['Start.bat','Start-LAN.bat','使用说明.md'].map(name => copy(old, name));
  checkHostEntry(base, base, files, '0.7.0', true);
  assert.throws(() => checkHostEntry(base, base, files, '0.7.1', true));
  copy(scripts, 'Start.bat');
  files.push(copy(scripts, 'host-console.mjs'));
  const checkNew = () => checkHostEntry(repo, base, files, '0.7.1', true);
  assert.throws(checkNew);
  files.push(copy(scripts,'host-messages.mjs'));
  checkNew();
  assert.throws(() => checkHostEntry(repo, base, files, '0.7.1', false));
  fs.appendFileSync(path.join(base,'使用说明.md'), '已变更');
  assert.throws(checkNew);
});
