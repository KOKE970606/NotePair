const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { createTrayHelper, restoreDesktopOnce, REQUEST_TIMEOUT_MS, CONTEXT_MENU_TIMEOUT_MS, FILE_DRAG_TIMEOUT_MS, START_TIMEOUT_MS } = require('./tray-helper.cjs');

function scripted() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-helper-'));
  const exe = path.join(dir, 'tray-helper.exe');
  fs.writeFileSync(exe, '');
  const children = [];
  const scheduled = [];
  const spawnMock = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = {
      write(chunk) {
        child.written += chunk;
        child.emit('stdin', chunk);
      },
      end() { child.ended = true; },
    };
    child.kill = () => {
      child.killed = true;
      if (!child.emittedExit) {
        child.emittedExit = true;
        child.emit('exit', 1);
      }
    };
    child.written = '';
    children.push(child);
    return child;
  };
  const timers = {
    setTimeout(fn, ms) {
      const handle = { fn, ms, cleared: false };
      scheduled.push(handle);
      return handle;
    },
    clearTimeout(handle) { if (handle) handle.cleared = true; },
  };
  const helper = createTrayHelper({
    exe,
    inputLog: path.join(dir, 'input.log'),
    cacheDir: path.join(dir, 'cache'),
    spawn: spawnMock,
    timers,
  });
  return { dir, helper, children, scheduled };
}

async function untilReady(ctx) {
  const pending = ctx.helper.start();
  ctx.children.at(-1).stdout.emit('data', '{"type":"ready"}\n');
  await pending;
}

async function rejects(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    assert.match(error.message, pattern);
    return;
  }
  assert.fail('应当失败');
}

test('行协议按换行拆开，右键菜单不按普通超时掐掉', async () => {
  const ctx = scripted();
  const starting = ctx.helper.start();
  ctx.children[0].stdout.emit('data', '{"type":"rea');
  ctx.children[0].stdout.emit('data', 'dy"}\n');
  await starting;

  const menu = ctx.helper.openContextMenu('C:\\游戏\\a.lnk', 12, 34);
  const list = ctx.helper.listDesktopItems();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(REQUEST_TIMEOUT_MS, 5000);
  assert.equal(CONTEXT_MENU_TIMEOUT_MS, 120000);
  assert.ok(ctx.scheduled.some((timer) => timer.ms === 120000 && !timer.cleared));
  assert.ok(ctx.scheduled.some((timer) => timer.ms === 5000 && !timer.cleared));
  const requests = ctx.children[0].written.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(requests[0].cmd, 'contextMenu');
  assert.equal(requests[0].parsePath, 'C:\\游戏\\a.lnk');
  assert.equal(requests[0].x, 12);
  assert.equal(requests[1].cmd, 'list');
  assert.equal(requests[1].cacheDir, path.join(ctx.dir, 'cache'));

  for (const timer of ctx.scheduled) {
    if (!timer.cleared && timer.ms === 5000) timer.fn();
  }
  await rejects(list, /timeout/);
  let menuSettled = false;
  menu.then(() => { menuSettled = true; }, () => { menuSettled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(menuSettled, false, '右键菜单还在等用户点，不能被 5 秒超时掐掉');

  const menuId = requests[0].id;
  ctx.children[0].stdout.emit('data', `{"id":${menuId},"ok":true,"invo`);
  ctx.children[0].stdout.emit('data', 'ked":true}\n');
  assert.deepEqual(await menu, { invoked: true });
});

test('小助手意外退出会拒绝还在等的请求，重新拉起后还能用；stop 会发 quit', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const hanging = ctx.helper.launchItem('C:\\a.exe');
  ctx.children[0].emit('exit', 1);
  await rejects(hanging, /helper exited/);

  const again = ctx.helper.start();
  ctx.children[1].stdout.emit('data', '{"type":"ready"}\n');
  await again;
  const launch = ctx.helper.launchItem('C:\\b.exe');
  await new Promise((resolve) => setImmediate(resolve));
  const sent = JSON.parse(ctx.children[1].written.trim());
  assert.equal(sent.cmd, 'launch');
  assert.equal(sent.parsePath, 'C:\\b.exe');
  ctx.children[1].stdout.emit('data', `${JSON.stringify({ id: sent.id, ok: false, error: 'shell 2' })}\n`);
  assert.deepEqual(await launch, { ok: false, error: 'shell 2' });

  ctx.children[1].on('stdin', (chunk) => {
    const msg = JSON.parse(String(chunk).trim());
    if (msg.cmd !== 'quit') return;
    setImmediate(() => {
      ctx.children[1].stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true })}\n`);
      ctx.children[1].emit('exit', 0);
    });
  });
  await ctx.helper.stop();
  assert.match(ctx.children[1].written, /"cmd":"quit"/);
});

test('R1：onExit 仅报告当前运行中的意外退出，忽略旧进程晚到与主动 stop；restoreDesktopOnce 独立补救', async () => {
  const ctx = scripted();
  const exits = [];
  const off = ctx.helper.onExit((info) => exits.push(info));
  await untilReady(ctx);
  const first = ctx.children[0];
  first.emit('exit', 1);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].code, 1);

  await untilReady(ctx);
  const second = ctx.children[1];
  // 模拟旧进程晚到的 exit 事件
  first.emit('exit', 9);
  assert.equal(exits.length, 1);

  second.on('stdin', (chunk) => {
    const msg = JSON.parse(String(chunk).trim());
    if (msg.cmd === 'ensureStageVisible') {
      second.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, inputVisible: true, legacyRestored: false, zRestored: false, hostMismatch: true, desktopVisible: false })}\n`);
    } else if (msg.cmd === 'quit') {
      second.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true })}\n`);
      second.emit('exit', 0);
    }
  });
  const checked = await ctx.helper.ensureStageVisible(123);
  assert.equal(checked.hostMismatch, true);
  assert.equal(checked.desktopVisible, false);

  await ctx.helper.stop();
  assert.equal(exits.length, 1, '主动 stop 不触发意外退出回调');
  off();

  // restoreDesktopOnce 使用独立一次性进程
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-rescue-'));
  const exe = path.join(dir, 'tray-helper.exe');
  fs.writeFileSync(exe, '');
  const rescued = [];
  const ok = await restoreDesktopOnce({
    exe,
    spawn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdout.setEncoding = () => {};
      child.written = '';
      child.stdin = {
        write(chunk) {
          child.written += chunk;
          const msg = JSON.parse(String(chunk).trim());
          rescued.push(msg.cmd);
          if (msg.cmd === 'setDesktopVisible') {
            setImmediate(() => child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, found: true, visible: true })}\n`));
          } else if (msg.cmd === 'quit') {
            setImmediate(() => {
              child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true })}\n`);
              child.emit('exit', 0);
            });
          }
        },
        end() {},
      };
      child.kill = () => { child.killed = true; child.emit('exit', 1); };
      setImmediate(() => child.stdout.emit('data', '{"type":"ready"}\n'));
      return child;
    },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(ok, true);
  assert.deepEqual(rescued, ['setDesktopVisible', 'quit']);
});

test('小助手迟迟不报就绪，就在 5 秒后关掉', async () => {
  const ctx = scripted();
  const starting = ctx.helper.start();
  assert.equal(START_TIMEOUT_MS, 5000);
  const timer = ctx.scheduled.find((item) => item.ms === START_TIMEOUT_MS && !item.cleared);
  assert.ok(timer);
  timer.fn();
  await rejects(starting, /timeout/);
  assert.equal(ctx.children[0].killed, true);
});

test('小助手源码只走约定的接口，打包清单带上新文件', () => {
  const source = fs.readFileSync(path.join(__dirname, 'tray-helper', 'TrayHelper.cs'), 'utf8');
  const code = source.replace(/\/\/.*$/gm, '');
  assert.match(source, /Size = 272/);
  assert.match(source, /SHIL_JUMBO = 4/);
  assert.match(source, /SHIL_EXTRALARGE = 2/);
  assert.match(source, /IsPaddedTilePlate/);
  assert.match(source, /-v2\.png/);
  assert.match(source, /SHFileOperation/);
  assert.match(source, /SHQueryRecycleBinW/);
  assert.match(source, /FileRenameInfo/);
  assert.match(source, /-v2-empty\.png/);
  assert.match(source, /-v2-full\.png/);
  assert.match(source, /FOF_ALLOWUNDO/);
  assert.match(code, /FOF_ALLOWUNDO \| FOF_WANTNUKEWARNING/);
  assert.doesNotMatch(code, /FOF_NOCONFIRMATION|FOF_NOERRORUI|FOF_SILENT/);
  assert.match(code, /wasVisible = ShowWindow/);
  assert.match(source, /IShellLinkW/);
  assert.match(source, /IContextMenu/);
  assert.match(source, /hidDesktop/);
  assert.match(source, /WM_CANCELMODE/);
  assert.match(source, /hostMismatch/);
  assert.match(source, /desktopVisible/);
  assert.match(code, /ShowWindow\(list, visible \? SW_SHOW : SW_HIDE\)/);
  assert.match(code, /SEE_MASK_IDLIST = 0x00000004/);
  assert.match(code, /info\.lpVerb = null/);
  assert.match(code, /SetWindowPos\(hwnd, HWND_TOP,/);
  assert.match(code, /SetWindowPos\(hwnd, HWND_BOTTOM,/);
  assert.match(code, /PostMessage\(menuHwnd, 0, IntPtr\.Zero, IntPtr\.Zero\)/);
  assert.doesNotMatch(code, /WS_EX_NOACTIVATE/);
  assert.doesNotMatch(code, /VirtualAllocEx|IShellItemImageFactory|RegSetValue|Microsoft\.Win32\.Registry/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  for (const name of ['tray-store.cjs', 'tray-helper.cjs']) {
    assert.ok(pkg.build.files.includes(name), name);
  }
  assert.deepEqual(pkg.build.files.filter(name => name.startsWith('tray-helper/')), ['tray-helper/tray-helper.exe'], '只带收纳盒程序');
  assert.ok(pkg.build.extraResources.some((entry) => entry.from === '../assets/art/desktop-tray' && entry.to === 'assets/art/desktop-tray'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'art', 'desktop-tray', 'tray-work.png')));
  const check = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'check.ps1'), 'utf8');
  assert.match(check, /build-tray-helper\.ps1/);
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  assert.match(build, /build-tray-helper\.ps1'\) -Force/);
  assert.match(build, /tray-helper\\tray-helper\.exe/);
  assert.match(build, /assets\\art\\desktop-tray/);
});

function pngAlphaStats(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let interlace = 1;
  const idat = [];
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  assert.equal(colorType, 6, 'PNG 要带透明通道');
  assert.equal(interlace, 0);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  let cursor = 0;
  let prev = Buffer.alloc(stride);
  let transparent = 0;
  let opaque = 0;
  const paeth = (left, up, upLeft) => {
    const estimate = left + up - upLeft;
    const pa = Math.abs(estimate - left);
    const pb = Math.abs(estimate - up);
    const pc = Math.abs(estimate - upLeft);
    if (pa <= pb && pa <= pc) return left;
    if (pb <= pc) return up;
    return upLeft;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const scan = Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const value = raw[cursor + i];
      const left = i >= bpp ? scan[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      if (filter === 1) scan[i] = (value + left) & 255;
      else if (filter === 2) scan[i] = (value + up) & 255;
      else if (filter === 3) scan[i] = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) scan[i] = (value + paeth(left, up, upLeft)) & 255;
      else scan[i] = value;
    }
    cursor += stride;
    for (let x = 0; x < width; x += 1) {
      if (scan[x * 4 + 3] === 0) transparent += 1;
      else opaque += 1;
    }
    prev = scan;
  }
  return { transparent, opaque, width, height };
}

const helperExe = path.join(__dirname, 'tray-helper', 'tray-helper.exe');

test('输入状态通知不占用指令回执，日志只保留最近 64 条固定状态', async (t) => {
  const ctx = scripted();
  t.after(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));
  await untilReady(ctx);
  const proc = ctx.children[0];
  const rpc = ctx.helper.ensureStageVisible('123');
  await new Promise(resolve => setImmediate(resolve));
  const { id } = JSON.parse(proc.written);
  for (const state of ['私有文件名', 'order', ...Array(32).fill(['hidden', 'ready']).flat()]) {
    proc.stdout.emit('data', JSON.stringify({ type: 'stage-input', id, state, name: '私有文件名' }) + '\n');
  }
  proc.stdout.emit('data', JSON.stringify({ id, ok: true, zRestored: true, inputVisible: true }) + '\n');
  assert.deepEqual(await rpc, { zRestored: true, legacyRestored: false, inputVisible: true });
  const log = fs.readFileSync(path.join(ctx.dir, 'input.log'), 'utf8');
  assert.equal(log.trim().split('\n').length, 64);
  assert.match(log, /复核发现输入子窗隐藏/);
  assert.doesNotMatch(log, /私有文件名|桌面视图挡住舞台/);
});

test('收纳盒恢复隐藏和重建的输入子窗、被桌面视图挡住的舞台，保留其他窗口和解除后的状态', {
  skip: process.platform !== 'win32',
}, (t) => {
  const compiler = ['Framework64', 'Framework']
    .map(name => path.join(process.env.WINDIR, 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe'))
    .find(file => fs.existsSync(file));
  if (!compiler) return t.skip('本机没有 .NET Framework 编译器');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-input-'));
  const exe = path.join(dir, 'StageInputTest.exe');
  const options = { windowsHide: true, timeout: 30000 };
  try {
    execFileSync(compiler, ['/nologo', '/platform:x64', '/main:StageInputTest', '/r:System.Drawing.dll',
      '/r:System.Windows.Forms.dll', '/out:' + exe, path.join(__dirname, 'tray-helper', 'TrayHelper.cs'),
      path.join(__dirname, 'tray-helper', 'StageInputWatch.test.cs')], options);
    execFileSync(exe, [], options);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('枚举失败、缺项或重复不能覆盖已有桌面，完整空列表可交付', async (t) => {
  const ctx = scripted();
  t.after(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));
  await untilReady(ctx);
  const proc = ctx.children[0];
  async function list(response) {
    const pending = ctx.helper.listDesktopItems();
    await new Promise(resolve => setImmediate(resolve));
    const { id } = JSON.parse(proc.written.trim().split('\n').at(-1));
    proc.stdout.emit('data', JSON.stringify({ id, ...response }) + '\n');
    return pending;
  }
  const item = { key: 'a', name: '图', parsePath: 'Q:\\图.png', x: -12, y: 2, isVirtual: false, iconPath: '' };
  await assert.rejects(list({ ok: false, items: [] }), /list failed/);
  await assert.rejects(list({ ok: true }), /list failed/);
  await assert.rejects(list({ ok: true, items: [item, null] }), /incomplete/);
  await assert.rejects(list({ ok: true, items: [item, item] }), /incomplete/);
  await assert.rejects(list({ ok: true, items: [{ ...item, parsePath: '' }] }), /incomplete/);
  assert.deepEqual(await list({ ok: true, items: [] }), []);
  assert.deepEqual(await list({ ok: true, items: [item] }), [item]);
});

test('外拖独立超时，迟到成功不接管第二次拖动，未知窗口不冒充落点', async (t) => {
  const ctx = scripted();
  t.after(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));
  await untilReady(ctx);
  const proc = ctx.children[0];
  const pending = ctx.helper.dragFile(1, 'Q:\\a.png', 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(FILE_DRAG_TIMEOUT_MS, 18000);
  const timer = ctx.scheduled.find(item => !item.cleared && item.ms === FILE_DRAG_TIMEOUT_MS);
  timer.fn();
  await assert.rejects(pending, /timeout/);
  const other = ctx.helper.dragFile(1, 'Q:\\b.png', 2);
  const hover = ctx.helper.dragTarget(1);
  await new Promise(resolve => setImmediate(resolve));
  const [old, current, probe] = proc.written.trim().split('\n').map(line => JSON.parse(line));
  for (const message of [
    { id: old.id, ok: true, copied: true }, { id: current.id, ok: false, copied: true },
    { id: probe.id, ok: true, target: 'tooltip' },
  ]) proc.stdout.emit('data', JSON.stringify(message) + '\n');
  assert.deepEqual(await other, { ok: false, copied: false });
  assert.equal(await hover, null);
});

test('文件外拖的独立 STA 消息不会阻挡探测，旧助手不确认落点', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const input = ctx.children[0];
  const drag = ctx.helper.dragFile(11, 'Q:\\桌面\\中文.txt', 1234);
  const point = ctx.helper.dragTarget(11, { x: -21, y: 68 });
  await new Promise(resolve => setImmediate(resolve));
  const [first, second] = input.written.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(first, { cmd: 'dragFile', id: first.id, hwnd: '11', parsePath: 'Q:\\桌面\\中文.txt', at: 1234 });
  assert.deepEqual(second, { cmd: 'dragTarget', id: second.id, hwnd: '11', x: -21, y: 68 });
  input.stdout.emit('data', JSON.stringify({ id: second.id, ok: false, error: 'unknown' }) + '\n');
  assert.equal(await point, null);
  input.stdout.emit('data', JSON.stringify({ id: first.id, ok: true, copied: false }) + '\n');
  assert.deepEqual(await drag, { ok: true, copied: false });
});

test('Shell 变化通知不占用请求编号，订阅失败只报告限制', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const seen = [];
  ctx.helper.onShellChange(info => seen.push(info || 'change'));
  ctx.children[0].stdout.emit('data', '{"type":"shell-change"}\n{"type":"shell-watch","ok":false}\n');
  assert.deepEqual(seen, ['change', { watch: false }]);
});

test('Shell 先挂接再订阅能收到限制和首次变化，注销和旧进程晚到不重放', async t => {
  const ctx = scripted();
  t.after(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));
  await untilReady(ctx);
  const old = ctx.children[0];
  const signal = '{"type":"shell-change"}\n';
  old.stdout.emit('data', '{"type":"shell-watch","ok":false}\n' + signal.repeat(30));
  const seen = [];
  const unsubscribe = ctx.helper.onShellChange(info => seen.push(info || 'change'));
  assert.deepEqual(seen, [{ watch: false }, 'change']);
  unsubscribe();
  old.stdout.emit('data', signal);
  old.emit('exit', 1);
  await untilReady(ctx);
  old.stdout.emit('data', signal);
  ctx.helper.onShellChange(info => seen.push(info || 'new'));
  assert.deepEqual(seen, [{ watch: false }, 'change']);
  ctx.children[1].stdout.emit('data', signal);
  assert.deepEqual(seen, [{ watch: false }, 'change', 'new']);
});

test('外拖只转发已知状态，诊断不含文件名和接收端返回的原文', async t => {
  const ctx = scripted();
  t.after(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));
  await untilReady(ctx);
  const proc = ctx.children[0];
  for (const outcome of ['refused', 'cancel', 'start', 'timeout', 'unknown-window']) {
    const drag = ctx.helper.dragFile(11, 'Q:\\private.txt', 12);
    await new Promise(resolve => setImmediate(resolve));
    const { id } = JSON.parse(proc.written.trim().split('\n').at(-1));
    proc.stdout.emit('data', JSON.stringify({ id, ok: true, copied: false, outcome }) + '\n');
    assert.equal((await drag).outcome, outcome === 'unknown-window' ? undefined : outcome);
  }
  const log = fs.readFileSync(path.join(ctx.dir, 'input.log'), 'utf8');
  assert.match(log, /外部落点未确认复制/);
  assert.doesNotMatch(log, /private|unknown-window/);
});

test('模拟接收端读取原生 CF_HDROP，核对中文、快捷方式、只复制、取消和拖回', {
  skip: process.platform !== 'win32',
}, (t) => {
  const compiler = ['Framework64', 'Framework']
    .map(name => path.join(process.env.WINDIR, 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe'))
    .find(file => fs.existsSync(file));
  if (!compiler) return t.skip('本机没有 .NET Framework 编译器');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-drop-test-'));
  const exe = path.join(dir, 'FileDragTest.exe');
  const options = { windowsHide: true, timeout: 30000 };
  try {
    execFileSync(compiler, ['/nologo', '/platform:x64', '/main:FileDragTest', '/r:System.Drawing.dll',
      '/r:System.Windows.Forms.dll', '/out:' + exe, path.join(__dirname, 'tray-helper', 'TrayHelper.cs'),
      path.join(__dirname, 'tray-helper', 'FileDrag.test.cs'),
      path.join(__dirname, 'tray-helper', 'IsolatedDrop.test.cs'),
      path.join(__dirname, 'tray-helper', 'RecycleBin.test.cs'),
      path.join(__dirname, 'tray-helper', 'Rename.test.cs')], options);
    execFileSync(exe, [dir], options);
    if (process.argv.includes('--ole')) execFileSync(exe, [dir, '--ole'], options);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('实机只读列出桌面图标', {
  skip: process.platform !== 'win32' || !fs.existsSync(helperExe),
  timeout: 180000,
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-smoke-'));
  let stderr = '';
  let written = '';
  const helper = createTrayHelper({
    exe: helperExe,
    cacheDir: dir,
    spawn(exe, args) {
      const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (chunk, encoding, callback) => {
        written += chunk;
        return write(chunk, encoding, callback);
      };
      return child;
    },
  });
  try {
    await helper.start();
    const items = await helper.listDesktopItems();
    assert.ok(items.length > 0, `桌面条目应多于 0。\n${stderr}`);
    assert.equal(typeof items[0].key, 'string');
    assert.equal(typeof items[0].name, 'string');
    assert.equal(typeof items[0].parsePath, 'string');
    let stats = null;
    for (const item of items) {
      if (!item.iconPath || !fs.existsSync(item.iconPath)) continue;
      const one = pngAlphaStats(fs.readFileSync(item.iconPath));
      if (one.transparent > 0 && one.opaque > 0) {
        stats = one;
        break;
      }
    }
    assert.ok(stats, `至少一张图标 PNG 要同时有透明像素和不透明像素。\n${stderr}`);
    const tmpTargetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-shortcut-target-'));
    const tmpDeskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-shortcut-desk-'));
    const madeShortcut = await helper.createShortcut(tmpTargetDir, tmpDeskDir);
    assert.equal(madeShortcut.ok, true);
    assert.ok(fs.existsSync(madeShortcut.shortcutPath));
    assert.ok(madeShortcut.shortcutPath.endsWith('.lnk'));
    const resolvedMade = await helper.resolvePaths([madeShortcut.shortcutPath]);
    assert.equal(resolvedMade.length, 1);
    assert.equal(resolvedMade[0].parsePath, madeShortcut.shortcutPath);
    const badRecycle = await helper.recycleItem('::{645FF040-5081-101B-9F08-00AA002F954E}');
    assert.equal(badRecycle.ok, false);
    fs.rmSync(tmpTargetDir, { recursive: true, force: true });
    fs.rmSync(tmpDeskDir, { recursive: true, force: true });
    const claude = items.find((entry) => entry.name === 'Claude' && entry.iconPath && fs.existsSync(entry.iconPath));
    if (claude) {
      const cStats = pngAlphaStats(fs.readFileSync(claude.iconPath));
      assert.equal(cStats.width, 48, '带蓝底磁贴板的 Claude 应自动回退到 48px 原生桌面图');
    }
    const gimpOrChrome = items.find((entry) => /Google Chrome|WPS Office|Steam/i.test(entry.name) && entry.iconPath && fs.existsSync(entry.iconPath));
    if (gimpOrChrome) {
      const hiStats = pngAlphaStats(fs.readFileSync(gimpOrChrome.iconPath));
      assert.ok(hiStats.width >= 48);
    }
  } finally {
    await helper.stop();
  }
  assert.doesNotMatch(written, /setDesktopVisible/);
  assert.doesNotMatch(written, /contextMenu/);
  assert.match(written, /"cmd":"quit"/);
});

test('文件列表剪贴板往返保留中文与多项路径，读取不接受网页给的路径', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const files = ['C:\\Desktop\\画稿 1.png', 'C:\\Desktop\\手账.lnk'];
  const write = ctx.helper.copyFiles(files);
  const read = ctx.helper.clipboardFiles();
  await new Promise(resolve => setImmediate(resolve));
  const child = ctx.children[0];
  const [a, b] = child.written.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(a, { id: a.id, cmd: 'copyFiles', paths: files });
  assert.deepEqual(b, { id: b.id, cmd: 'clipboardFiles' });
  child.stdout.emit('data', JSON.stringify({ id: a.id, ok: true }) + '\n');
  child.stdout.emit('data', JSON.stringify({ id: b.id, ok: true, paths: files }) + '\n');
  assert.ok((await write).ok);
  assert.deepEqual(await read, files);
});

test('协议支持传双屏物理区域挂接、输入子窗自愈与安全移入回收站参数', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const attach = ctx.helper.attachDesktopLayer(Buffer.alloc(8, 2), { x: -1920, y: 0, width: 3840, height: 1040 });
  const ensure = ctx.helper.ensureStageVisible(Buffer.alloc(8, 2));
  const recycle = ctx.helper.recycleItem('C:\\Users\\a\\Desktop\\Demo.lnk');
  await new Promise((resolve) => setImmediate(resolve));
  const lines = ctx.children[0].written.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].cmd, 'attachDesktopLayer');
  assert.equal(lines[0].x, -1920);
  assert.equal(lines[0].width, 3840);
  assert.equal(lines[0].height, 1040);
  assert.equal(lines[1].cmd, 'ensureStageVisible');
  assert.ok(lines[1].hwnd);
  assert.equal(lines[2].cmd, 'recycleItem');
  assert.equal(lines[2].parsePath, 'C:\\Users\\a\\Desktop\\Demo.lnk');
  ctx.children[0].stdout.emit('data', `${JSON.stringify({ id: lines[0].id, ok: true, mode: 'setparent' })}\n`);
  ctx.children[0].stdout.emit('data', `${JSON.stringify({ id: lines[1].id, ok: true, legacyRestored: true, zRestored: false })}\n`);
  ctx.children[0].stdout.emit('data', `${JSON.stringify({ id: lines[2].id, ok: true })}\n`);
  assert.equal((await attach).mode, 'setparent');
  assert.deepEqual(await ensure, { legacyRestored: true, zRestored: false });
  assert.equal((await recycle).ok, true);
});

test('协议支持单项改名并回传新项目', async () => {
  const ctx = scripted();
  await untilReady(ctx);
  const rename = ctx.helper.renameItem('C:\\Users\\a\\Desktop\\海边.txt', '湖边.txt', '9007199254740993');
  await new Promise((resolve) => setImmediate(resolve));
  const line = JSON.parse(ctx.children[0].written.trim().split('\n').at(-1));
  assert.equal(line.cmd, 'renameItem');
  assert.equal(line.expectedIno, '9007199254740993');
  assert.equal(line.parsePath, 'C:\\Users\\a\\Desktop\\海边.txt');
  assert.equal(line.newName, '湖边.txt');
  ctx.children[0].stdout.emit('data', JSON.stringify({
    id: line.id, ok: true,
    item: { key: 'next', name: '湖边', parsePath: 'C:\\Users\\a\\Desktop\\湖边.txt', isVirtual: false, iconPath: '' },
  }) + '\n');
  assert.deepEqual(await rename, {
    ok: true,
    item: { key: 'next', name: '湖边', parsePath: 'C:\\Users\\a\\Desktop\\湖边.txt', isVirtual: false, iconPath: '' },
  });
});

test('TrayHelper 用 GetAncestor 复用同宿主 Attach、确保输入子窗可见', () => {
  const cs = fs.readFileSync(path.join(__dirname, 'tray-helper', 'TrayHelper.cs'), 'utf8');
  assert.match(cs, /static extern IntPtr GetAncestor\(IntPtr hwnd, uint flags\);/);
  assert.match(cs, /static bool EnsureLegacyChildVisible\(IntPtr hwnd\)/);
  assert.match(cs, /FindWindowEx\(hwnd, IntPtr\.Zero, "Chrome_RenderWidgetHostHWND", null\)/);
  assert.match(cs, /ShowWindowAsync\(legacy, SW_SHOWNOACTIVATE\)/);
  const attachBody = cs.slice(cs.indexOf('static void Attach('), cs.indexOf('static void Detach('));
  assert.match(attachBody, /existing != null && existing\.mode == "setparent" && GetAncestor\(hwnd, GA_PARENT\) == host/);
  assert.match(attachBody, /\\"reused\\":true/);
  assert.match(attachBody, /EnsureLegacyChildVisible\(hwnd\)/);
  assert.ok(attachBody.indexOf('GetAncestor(hwnd, GA_PARENT) == host') < attachBody.indexOf('Detach(hwnd, id, false)'));
});
