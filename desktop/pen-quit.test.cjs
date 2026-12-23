const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { openPen } = require('./pen.cjs');
const { listen } = require('./cli/transport.cjs');

const options = {
  available: () => true, town: { paperWidth: () => 840 },
  notes: {
    snapshot: () => ({ user: { id: 'test', name: '临时账号' }, today: '2026-12-23' }),
    penDay: async () => ({ date: '2026-12-23', notes: [], assets: [] }),
  },
};

// 只在测试派生的进程里开服务。先模拟保存失败和异常，第三次才关闭入口并延迟自然退出。
async function serve(profile) {
  let attempts = 0;
  const pipe = await openPen(profile, {
    ...options,
    async requestQuit(afterReply) {
      if (++attempts === 1) return false;
      if (attempts === 2) throw Error('模拟落盘异常');
      pipe.close();
      afterReply(() => setTimeout(() => { if (process.connected) process.disconnect(); }, 300));
      return true;
    },
  });
  // 父测试提早结束或未收到回执时也正常释放监听，不能让子进程留在后台。
  process.once('disconnect', () => pipe.close());
  setTimeout(() => {
    process.exitCode = 2;
    if (process.connected) process.disconnect();
  }, 12000).unref();
  process.send('ready');
}

if (process.send && process.argv[2] === 'quit-child') {
  void serve(process.argv[3]);
  return;
}

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'pen-quit-'));
  // 连自动选目标都只能找到这个临时目录内的会话。
  const env = { ...process.env, APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: join(root, 'check') };
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup) await close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const run = promisify(execFile);
  const cli = async (...args) => JSON.parse((await run(process.execPath, [join(__dirname, 'cli/doubear.cjs'), ...args],
    { env, cwd: root, windowsHide: true })).stdout);
  return { root, env, cleanup, cli };
}

function refused(promise, reason) {
  return assert.rejects(promise, e => {
    assert.equal(e.code, 1);
    assert.equal(e.stdout, '');
    assert.match(e.stderr, reason);
    return true;
  });
}

test('quit 保存失败后仍可查询并重试，收到回执还要等原进程退出', async t => {
  const { root, env, cleanup, cli } = await sandbox(t);
  const child = fork(__filename, ['quit-child', root], { env, cwd: root, execArgv: [], windowsHide: true });
  const exited = once(child, 'exit');
  cleanup.push(async () => {
    if (child.connected) child.disconnect();
    await exited;
  });
  assert.equal((await Promise.race([once(child, 'message'), exited]))[0], 'ready');
  const call = (...args) => cli('--profile', root, ...args);
  await refused(call('quit', '--date', '2026-12-23'), /只接受目标/);
  await refused(call('quit', '--file', '不能读取'), /只接受目标/);
  for (const failure of [/未能确认保存/, /模拟落盘异常/]) {
    await refused(call('quit'), failure);
    assert.equal((await call('status')).account, '临时账号');
  }
  assert.deepEqual(await call('quit'), { ok: true, quit: true });
  assert.equal(child.exitCode, 0, '不能在服务停止监听但原进程仍存活时报告成功');
  await refused(call('status'), /没有找到指定版本/);
});

test('quit 自动选择时拒绝多开，明确目标也不能绕过退出能力和账号校验', async t => {
  const { root, cleanup, cli } = await sandbox(t);
  let calls = 0;
  const personal = join(root, 'doubear-desktop'), solo = join(root, 'DouBearSolo', 'desktop');
  for (const dir of [personal, solo]) {
    await mkdir(dir, { recursive: true });
    const pipe = await openPen(dir, dir === solo ? options : {
      ...options, available: () => false, requestQuit: async () => { calls++; return false; },
    });
    cleanup.push(() => pipe.close());
  }
  await refused(cli('quit'), /多个版本/);
  await refused(cli('--target', 'solo', 'quit'), /不支持/);
  await refused(cli('--target', 'personal', 'quit'), /账号或日期不可用/);
  assert.equal(calls, 0);
  assert.equal((await cli('--profile', solo, 'status')).ok, true);
});

test('quit 缺少有效确认或临时管道已断开时均不报告成功', async t => {
  const { root, cleanup, cli } = await sandbox(t);
  let reply = { quit: true };
  const pipe = await listen(root, async () => reply);
  cleanup.push(() => pipe.close());
  const quit = () => cli('--profile', root, 'quit');
  await refused(quit(), /退出回执/);
  reply = { quitting: true, pid: 0 };
  await refused(quit(), /退出回执/);
  const file = join(root, 'pen-session.json');
  const stale = await readFile(file);
  pipe.close();
  await writeFile(file, stale);
  await refused(quit(), /未收到退出回执/);
});
