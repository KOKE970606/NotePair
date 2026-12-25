// 隔离服务、账号和 Electron 资料。--installed <exe> 启动安装版，--experience 自由体验。
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { access, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = resolve(import.meta.dirname, '..');
const experience = process.argv.includes('--experience');
const realReview = process.argv.includes('--real-review');
// --history：历史原件拖出成今天的新贴；也确认「找记录」「来源」的痕迹都没了（0.3 删掉）。
const source = process.argv.includes('--history');
const dailyReview = source || realReview || process.argv.includes('--daily-review');
const reviewFlag = (realReview ? ' --real-review' : dailyReview && !source ? ' --daily-review' : '') + (source ? ' --history' : '');
let modelSettingsRoot = '';
const installedFlag = process.argv.indexOf('--installed');
const installed = installedFlag >= 0 ? resolve(process.argv[installedFlag + 1]) : null;
const resumeFlag = process.argv.indexOf('--resume');
const resume = resumeFlag >= 0 ? resolve(process.argv[resumeFlag + 1]) : null;
if (resume && (!installed || !experience)) throw new Error('--resume 只用于安装版隔离体验');
if (resume) await access(join(resume, 'entry', 'entry.cjs'));
const root = resume ?? await mkdtemp(join(tmpdir(), 'doubear-seg1-'));
const profile = join(root, 'profile');
const fixture = join(root, 'entry');
// 只有统一小镇一种形态；--town 仍可写，含义不变。
const town = true;
const native = process.argv.includes('--native') || experience;
const name = 'seg1-test';
const password = 'seg1-local-password';
const PHOTO_CAPTION = '午后随手拍，绕了点远路去公园看花。\n回来时雨刚停，叶子上还挂着一颗颗小水珠。';
const children = [];
const connections = new Set();
const require = createRequire(import.meta.url);

async function waitFor(label, read, timeout = 12_000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw new Error(`等待超时：${label}`, { cause: lastError });
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('调试连接超时'));
        this.ws.close();
      }, 5000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', error => { clearTimeout(timer); reject(error); }, { once: true });
    });
    this.ws.addEventListener('message', ({ data }) => {
      const { id, error, result } = JSON.parse(data);
      const callbacks = this.pending.get(id);
      if (!callbacks) return;
      this.pending.delete(id);
      clearTimeout(callbacks.timer);
      error ? callbacks.reject(new Error(error.message)) : callbacks.resolve(result);
    });
    this.ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('调试连接已关闭'));
      }
      this.pending.clear();
      connections.delete(this);
    });
    connections.add(this);
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`调试调用超时：${method}`));
      }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }

  close() { this.ws.close(); }
}

function launch(executable, args, options) {
  const child = spawn(executable, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-6000); });
  child.errors = () => errors;
  child.on('error', (error) => { errors += error.message; });
  children.push(child);
  return child;
}

function running(child) { return child.exitCode === null && child.signalCode === null; }
async function targets(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
}

async function target(port, label, match, timeout) {
  const entry = await waitFor(label, async () => (await targets(port)).find(match), timeout);
  return new Cdp(entry.webSocketDebuggerUrl);
}

const boardTarget = ({ url }) => url.includes('town.html') && !url.includes('note=');
const floatTarget = ({ url }) => url.includes('town.html?note=');
const expr = JSON.stringify;
const noteState = (page) => page.eval('window.doubearTown?.get()');
const noteSelector = (id) => `.note[data-id="${id}"]`;

async function typeNote(page, id, content, wholeNote = false) {
  const selector = `${noteSelector(id)} .editor`;
  await waitFor(`贴纸编辑器就绪：${id}`, () => page.eval(`(() => {
    const editor = document.querySelector(${expr(selector)});
    if (editor?.contentEditable !== 'true') return false;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(${wholeNote} ? editor : editor.querySelector('p[data-line]') || editor);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return true;
  })()`));
  await page.send('Input.insertText', { text: content });
  await waitFor('输入已显示', () => page.eval(`document.querySelector(${expr(selector)}).textContent === ${expr(content)}`));
}

// 可解码的 1×1 浅蓝色 PNG，既查窗口显示，也比对从隔离主机读回的原始字节。
const testPngHex = '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63b8f2eaff7f00091003bda24342e30000000049454e44ae426082';
async function dropTestImage(page, selector, x = 0, y = 0) {
  await page.eval(`(() => {
    const hex = ${expr(testPngHex)};
    const bytes = Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], 'smoke.png', { type: 'image/png' }));
    const element = document.querySelector(${expr(selector)});
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer, clientX: box.left + ${x}, clientY: box.top + ${y},
    }));
  })()`);
}

async function startElectron() {
  if (installed) {
    await access(installed);
    const port = await freePort();
    const child = launch(installed, [
      `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
      ...(!experience ? ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] : []),
    ], {
      env: { ...process.env, DOUBEAR_SERVER_URL: base },
    });
    const pet = await target(port, '安装版桌宠', ({ url }) => /\/pet\.html$/.test(url));
    await waitFor('安装版桌宠就绪', () => pet.eval("document.readyState === 'complete' && !!document.getElementById('pet') && !!window.doubear"));
    return { child, port, pet };
  }
  const [port, inspector] = await Promise.all([freePort(), freePort()]);
  const child = launch(require('../desktop/node_modules/electron'), [
    fixture, '--town-test', `--remote-debugging-port=${port}`, `--inspect=127.0.0.1:${inspector}`,
    ...(!experience ? ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] : []),
  ], { env: { ...process.env, DOUBEAR_SERVER_URL: base, DOUBEAR_TEST_USER_DATA: profile } });
  const [pet, main] = await Promise.all([
    target(port, '桌宠', ({ url }) => /\/pet\.html(?:\?|$)/.test(url)),
    target(inspector, '测试主进程', () => true),
  ]);
  await waitFor('桌宠页面就绪', () => pet.eval("document.readyState === 'complete' && !!document.getElementById('pet') && !!window.doubear"));
  return { child, port, pet, main };
}

async function openMenu({ main, pet }, label) {
  await pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))");
  await waitFor(`桌宠菜单 ${label}`, () => main.eval(`globalThis.seg1.click(${expr(label)})`));
}

async function dragBoard({ main }, page, id) {
  const source = await main.eval("globalThis.seg1.bounds('town.html')");
  assert.ok(source, '拖拽来源窗口仍存在');
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + 80},y:${source.y + 120}}`);
  await page.eval(`window.doubearTown.dragStart({id:${expr(id)},x:20,y:14})`);
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + source.width + 36},y:${source.y + 125}}`);
  return () => page.eval('window.doubearTown.dragEnd()');
}

/** 像真实单击那样选中或取消选中桌宠，页面状态与主进程一起变。 */
async function selectPet({ pet }, value) {
  const selected = await pet.eval("document.getElementById('pet').classList.contains('is-selected')");
  if (selected === value) return;
  await pet.eval(`(() => {
    document.getElementById('pet').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { button: 0 }));
  })()`);
}

async function dragPet({ main }, page, selector) {
  const point = await page.eval(`(() => {
    const r = document.querySelector(${expr(selector)}).getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
  })()`);
  const source = await main.eval("globalThis.seg1.bounds('pet.html')");
  assert.ok(source, '拖拽来源窗口仍存在');
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + point.x},y:${source.y + point.y}}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
  const moved = { x: point.x + 15, y: point.y + 15 };
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...moved, button: 'left', buttons: 1 });
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + source.width + 36},y:${source.y + 125}}`);
  return () => page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...moved, button: 'left', clickCount: 1 });
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
async function startService() {
  launch(process.execPath, ['src/server.ts'], {
    cwd: join(repo, 'services', 'doubear'),
    env: { ...process.env, DOUBEAR_ROOT: join(root, 'service'), DOUBEAR_MODEL_SETTINGS_ROOT: modelSettingsRoot,
      DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: dailyReview ? '700' : '600000' },
  });
  await waitFor('隔离服务启动', async () => (await fetch(`${base}/api/auth/status`)).ok);
}

try {
  console.log(`隔离资料 ${root}`);
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'doubear-seg1-test', main: 'entry.cjs' }));
  // 只在临时启动器中观察窗口、记录菜单回调和替代屏幕光标。
  await writeFile(join(fixture, 'entry.cjs'), `
    const { app, BrowserWindow, Menu, clipboard, screen, session } = require('electron');
    // 隔离启动器拦截纯文本复制，不读写用户的系统剪贴板。
    let menu, copied = '';
    clipboard.writeText = text => { copied = text; };
    clipboard.readText = () => copied;
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function (...args) {
      menu = this;
      if (globalThis.seg1.useNativeMenu) return popup.apply(this, args);
    };
    const findWindow = file => BrowserWindow.getAllWindows().find(w => {
      const url = new URL(w.webContents.getURL() || 'about:blank');
      return url.pathname.endsWith('/' + file) && !url.searchParams.has('note');
    });
    globalThis.seg1 = {
      useNativeMenu: ${native},
      bounds: file => findWindow(file)?.getBounds(),
      visible: file => findWindow(file)?.isVisible(),
      displayCount: () => screen.getAllDisplays().length,
      putPetAtEdge: (display, bottom) => {
        const area = screen.getAllDisplays()[display].workArea;
        const pet = findWindow('pet.html');
        const { width, height } = pet.getBounds();
        pet.setPosition(bottom ? area.x + area.width - width : area.x, bottom ? area.y + area.height - height : area.y);
        return { bounds: pet.getBounds(), area };
      },
      focused: suffix => BrowserWindow.getFocusedWindow()?.webContents.getURL().endsWith(suffix),
      focusBoard: () => findWindow('town.html')?.focus(),
      menuLabels: () => menu?.items.map(item => item.label),
      clipboard: () => copied,
      request: path => session.defaultSession.fetch(${expr(base)} + path, { credentials: 'include' })
        .then(response => response.ok ? response.json() : null),
      assetHex: async id => {
        const r = await session.defaultSession.fetch(${expr(base)} + '/api/notes/asset?id=' + encodeURIComponent(id), { credentials: 'include' });
        return r.ok ? Buffer.from(await r.arrayBuffer()).toString('hex') : null;
      },
      click: label => {
        const item = menu?.items.flatMap(item => [item, ...(item.submenu?.items || [])]).find(item => item.label === label);
        if (!item) return false;
        menu = null;
        item.click({});
        return true;
      },
    };
    if (!${native}) app.whenReady().then(() => {
      const getCursor = screen.getCursorScreenPoint.bind(screen);
      screen.getCursorScreenPoint = () => globalThis.seg1.cursor ?? getCursor();
    });
    require(${expr(join(repo, 'desktop', 'main.cjs'))});
  `);

  if (realReview) {
    const { loadConfig } = await import('../services/doubear/src/config.ts');
    const { loadSettings, isConfigured } = await import('../services/doubear/src/settings.ts');
    modelSettingsRoot = loadConfig(process.env.DOUBEAR_ROOT).paths.root;
    const settings = loadSettings(modelSettingsRoot);
    if (settings.gateway.provider !== 'compatible' || !isConfigured(settings)) throw new Error('本机未配置真实模型网关');
  } else if (dailyReview && !resume) {
    const { saveGateway, saveDailySummary } = await import('../services/doubear/src/settings.ts');
    const serviceRoot = join(root, 'service');
    await saveGateway(serviceRoot, { provider: 'mock' });
    await saveDailySummary(serviceRoot, { model: 'mock' });
  }
  await startService();
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }),
  });
  assert.equal(response.status, resume ? 409 : 200);
  if (dailyReview && !resume) await seedDailyReview(response.headers.get('set-cookie').split(';')[0]);
  const { user } = await response.json();
  const app = await startElectron();
  await app.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  // 没登录时双击小熊直接打开登录页；身份还没查完时可能先出现小镇，再从小镇点登录。
  const loginPage = ({ url }) => url.startsWith(base);
  const opened = await waitFor('小镇或登录页打开', async () => {
    const list = await targets(app.port);
    return list.find(loginPage) || list.find(boardTarget);
  });
  let townBoard = null;
  let needsLogin = true;
  if (boardTarget(opened)) {
    townBoard = new Cdp(opened.webSocketDebuggerUrl);
    const state = await waitFor('小镇账号状态就绪', async () => {
      const current = await noteState(townBoard);
      return (current?.needsLogin || (resume && current?.editable)) && current;
    });
    needsLogin = state.needsLogin;
    if (needsLogin) {
      await waitFor('小镇登录按钮已接好', () => townBoard.eval("typeof document.getElementById('exit')?.onclick === 'function'"));
      await townBoard.eval("document.getElementById('exit').click()");
    }
  }
  let diary;
  if (needsLogin) {
    diary = await target(app.port, '登录页', loginPage);
    await waitFor('登录表单可用', () => diary.eval("document.body.dataset.state === 'logged_out'"));
    await diary.eval(`document.getElementById('authName').value = ${expr(name)};
      document.getElementById('authPw').value = ${expr(password)};
      document.getElementById('authForm').requestSubmit();`);
  }
  townBoard ??= await target(app.port, '登录后的小镇', boardTarget);
  await waitFor('同源登录状态确认账号', async () => {
    if (installed) return (await noteState(townBoard))?.accountName === name;
    const state = await app.main.eval("globalThis.seg1.request('/api/auth/status')");
    return state?.user?.id === user.id;
  });
  console.log('PASS 同一 Electron 实例通过既有登录表单取得隔离账号');

  if (experience) {
    if (app.main) await app.main.eval('globalThis.seg1.useNativeMenu = false');
    const board = await target(app.port, '正式贴纸窗口', boardTarget);
    await waitFor('正式贴纸可编辑且已显示', async () =>
      (await noteState(board))?.editable && (!app.main || await app.main.eval("globalThis.seg1.visible('town.html')")));
    if (dailyReview && !resume) await waitFor('测试规划已填入', async () =>
      (await noteState(board)).items.some(item => item.id.startsWith('daily-plan-') && item.body), 60_000);
    if (app.main) await app.main.eval('globalThis.seg1.useNativeMenu = true');
    for (const connection of connections) connection.close();
    console.log(`READY ${town ? 'NotePair' : '正式贴纸'}已打开，可自由体验，退出桌宠后关闭隔离服务`);
    if (installed) console.log(`继续同一份验收资料：node scripts/verify-town.mjs --installed "${installed}" --experience${reviewFlag} --resume "${root}"`);
    if (running(app.child)) await once(app.child, 'exit');
    assert.equal(app.child.exitCode, 0);
  } else if (source) {
    await verifySource(app, townBoard);
  } else if (dailyReview) {
    await verifyDailyReview(app, townBoard);
  } else if (installed) {
    await verifyInstalled(app, townBoard);
  } else {
    await verifyTown(app, townBoard);
  }
} catch (error) {
  console.error(error);
  for (const child of children) {
    const errors = child.errors();
    if (errors) console.error(errors);
  }
  process.exitCode = 1;
} finally {
  for (const connection of connections) connection.close();
  for (const child of children) if (running(child)) child.kill();
}

async function seedDailyReview(cookie) {
  const request = (pathname, body) => fetch(base + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const { today } = await (await request('/api/notes/status')).json();
  const date = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const note = await request('/api/notes/create', {
    opId: 'daily-fixture-note-create', noteId: 'daily-fixture-original', workDate: date, formatVersion: 1,
    body: '今天试内部报表。旧流程先下载 CSV，再核对两列，最后手动发给团队。新流程可以在界面导出，暂时没有自动发送。决定这周先走新流程，由值班同事手动发。\n明天继续核对归档，验证空报表能否导出。\n别忘了回看午后的照片。',
    placement: { x: 44, y: 46 },
  });
  assert.equal(note.status, 200);
  const photo = await request('/api/notes/asset/create', {
    opId: 'daily-fixture-photo-create', assetId: 'daily-fixture-photo', noteId: null, workDate: date,
    name: '午后的照片.png', mime: 'image/png',
    data: (await readFile(join(repo, 'desktop', 'assets', 'pet.png'))).toString('base64'),
    placement: { x: 370, y: 62, width: 220, height: 235, frame: 'sage-tape', labelDate: date, labelText: '午后小熊' },
  });
  assert.equal(photo.status, 200);
  if (!source) return;
  const original = (await note.json()).note;
  const image = { assetId: 'memory-attached-photo', x: 10, y: 25, width: 110, height: 125, size: 100, rot: 15,
    frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, labelDate: date, labelText: '原件里的相纸' };
  const { assetId, ...placement } = image;
  assert.equal((await request('/api/notes/asset/create', {
    opId: 'memory-attached-create', assetId, noteId: original.noteId, workDate: date,
    name: '原件相纸.png', mime: 'image/png',
    data: (await readFile(join(repo, 'desktop', 'assets', 'pet.png'))).toString('base64'),
    placement,
  })).status, 200);
  assert.equal((await request('/api/notes/save', {
    opId: 'memory-original-edit', noteId: original.noteId, baseRev: 1, formatVersion: 2,
    body: JSON.stringify({ version: 2, text: original.body, marks: { v: 1, hl: {} }, images: [image] }),
  })).status, 200);
}

async function verifySource(app, board) {
  const originalId = 'daily-fixture-original';
  const originalSelector = noteSelector(originalId);
  const plan = await waitFor('隔离测试规划已生成', async () => {
    const current = await noteState(board);
    return current?.items.find(row => row.id.startsWith('daily-plan-') && row.body);
  }, 60_000);
  const date = new Date(Date.parse(plan.day) - 86_400_000).toISOString().slice(0, 10);
  // 「找记录」0.3 删掉了：没有弹窗、没有「找相关」，整理卡上的彩铅分组名只是标题。
  assert.equal(await board.eval("!!document.getElementById('memoryDialog') || typeof window.doubearTown.memory === 'function'"), false, '找记录的弹窗和通道都没了');
  await board.eval(`window.doubearTown.view(${expr(date)})`);
  await waitFor('翻到昨天', async () => (await noteState(board))?.viewDate === date && (await noteState(board)).items.some(row => row.id === originalId));
  await board.eval("document.getElementById('openDailyReview').click()");
  await waitFor('昨天的整理卡：彩铅标题只是字', () => board.eval("document.getElementById('dailyReview').open && !!document.querySelector('.review-minutes h4 span, .review-tags span') && !document.querySelector('.review-minutes h4 button, .review-tags button, .review-tag-edit')"));
  await board.eval("document.getElementById('dailyReview').close()");
  await board.eval(`document.querySelector(${expr(originalSelector)}).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  await board.eval(`document.querySelector(${expr(originalSelector + ' .tools .more')}).click()`);
  const entries = await board.eval(`Array.from(document.querySelectorAll(${expr(originalSelector + ' .more-menu .menu-item span')})).map(span => span.textContent)`);
  assert.ok(!entries.includes('找相关') && !entries.includes('来源') && entries.includes('带到今天'), `历史原件的「⋯」里没有找相关、来源：${entries}`);
  await board.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const grip = await board.eval(`(() => {
    const r = document.querySelector(${expr(originalSelector + ' .grip')}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 10, outside: innerWidth + 35 };
  })()`);
  for (const [type, x, buttons] of [['mousePressed', grip.x, 1], ['mouseMoved', grip.outside, 1], ['mouseReleased', grip.outside, 0]]) {
    await board.send('Input.dispatchMouseEvent', { type, x, y: grip.y, button: 'left', buttons, clickCount: 1 })
      .catch(error => { throw new Error(`历史原件拖拽 ${type} 未完成`, { cause: error }); });
  }
  const copy = await waitFor('拖历史便利贴出窗后今天出现新 ID 和来源', async () => {
    const state = await noteState(board);
    return state.viewDate === plan.day && state.items.find(item => item.source?.noteId === originalId && item.id !== originalId);
  });
  assert.equal(copy.source.revision, 2);
  const floating = await target(app.port, '历史原件的独立副本浮窗', ({ url }) => url.includes('note=' + copy.id));
  await floating.eval("window.doubearTown.recycle(new URLSearchParams(location.search).get('note'))");
  await waitFor('副本回收后可继续编辑', async () => !(await noteState(board)).detached.includes(copy.id));
  await board.eval(`document.querySelector(${expr(noteSelector(copy.id))}).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  await board.eval(`document.querySelector(${expr(noteSelector(copy.id) + ' .tools .more')}).click()`);
  const copyEntries = await board.eval(`Array.from(document.querySelectorAll(${expr(noteSelector(copy.id) + ' .more-menu .menu-item span')})).map(span => span.textContent)`);
  assert.ok(!copyEntries.includes('来源'), `拖出来的新贴「⋯」里没有来源：${copyEntries}`);
  await board.eval(`window.doubearTown.view(${expr(date)})`);
  await waitFor('原件未改', async () => {
    const state = await noteState(board);
    return state.viewDate === date && state.items.find(item => item.id === originalId)?.revision === 2;
  });
  console.log('PASS 找记录、来源已删干净；历史原件拖出成今天的新贴，原件未改');
  await app.pet.eval('window.doubear.quit()').catch(error => { if (running(app.child)) throw error; });
  if (app.main) app.main.close();
  await waitFor('验收版正常退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
}

async function verifyDailyReview(app, board) {
  const plan = await waitFor('当天规划由测试整理填入', async () => {
    const current = await noteState(board);
    return current?.items.find(row => row.id.startsWith('daily-plan-') && row.body);
  }, 60_000);
  const date = new Date(Date.parse(plan.day) - 86_400_000).toISOString().slice(0, 10);
  await waitFor('归档日期进入日历菜单', async () => (await noteState(board)).historyDates.includes(date));
  // 月历现在是小镇窗口里的一本纸质月历：摊开、等那天的记号出来、点那一格。
  await board.eval('openBook({ clientX: 360, clientY: 300 })');
  const day = `#monthBook .book-day[data-date="${date}"]`;
  await waitFor('月历里那一天有记录、可以点', () => board.eval(`(() => {
    const cell = document.querySelector(${expr(day)});
    return !!cell && !cell.disabled && !!cell.querySelector('.book-dots');
  })()`));
  assert.equal(await board.eval("document.querySelectorAll('#bookGrid > *').length"), 42, '月历固定六行');
  await board.eval(`document.querySelector(${expr(day)}).click()`);
  await waitFor('点日期后月历收起', () => board.eval("document.getElementById('monthBook').hidden"));
  await waitFor('昨天原稿与相纸可回看', async () => {
    const current = await noteState(board);
    return current.viewDate === date && !current.editable &&
      current.items.some(row => row.id === 'daily-fixture-original') && current.items.some(row => row.id === 'daily-fixture-photo');
  });
  await board.eval("document.getElementById('openDailyReview').click()");
  await waitFor('每日整理按实际内容排版', () => board.eval(`(() => {
    const dialog = document.getElementById('dailyReview');
    // 纪要式：按主题分点，没有一段话的概览；旧报表那段有先后，画成一串步骤。
    return dialog.open && !dialog.querySelector('.review-overview') && dialog.querySelectorAll('.review-minutes section').length > 0
      && !!dialog.querySelector('.review-minutes h4 span') && !!dialog.querySelector('.review-chain li')
      && !dialog.textContent.includes('定位原贴')${realReview ? " && !!dialog.querySelector('.review-table table')" : ''};
  })()`));
  if (process.argv.includes('--preview')) {
    const { data } = await board.send('Page.captureScreenshot', { format: 'png' });
    await mkdir(join(repo, '.tmp'), { recursive: true });
    await writeFile(join(repo, '.tmp', 'm5-review-preview.png'), Buffer.from(data, 'base64'));
  }
  // 关闭旁边的小图标：过去的日子再理一次，理完照样是纪要。
  await board.eval("document.querySelector('#dailyReview .review-rerun').click()");
  await waitFor('过去的日子可以再理一次', () => board.eval(`(() => {
    const dialog = document.getElementById('dailyReview');
    return dialog.open && !dialog.querySelector('.review-rerun').hidden && dialog.querySelectorAll('.review-minutes section').length > 0
      && !dialog.querySelector('.review-slip');
  })()`), 60_000);
  await board.eval("document.getElementById('dailyReview').close(); document.getElementById('backToToday').click()");
  await waitFor('回到今天只有同一张计划', async () => {
    const current = await noteState(board);
    return current.viewDate === plan.day && current.items.length === 1 && current.items[0].id === plan.id;
  });
  const note = await board.eval("window.doubearTown.add({x:390,y:52})");
  await typeNote(board, note.id, '午休确认更新文档。明天继续完善操作步骤。');
  // 当天不再展示总结卡牌（整理盒子隐藏，且无法打开当天总结卡）。
  await waitFor('今天不展示整理盒子且无法打开当天总结卡', () => board.eval(`(() => {
    document.getElementById('openDailyReview').click();
    return document.getElementById('kitBox').hidden && !document.getElementById('dailyReview').open;
  })()`));
  assert.equal((await noteState(board)).items.find(item => item.id === plan.id).body, plan.body);
  console.log('PASS 点月历日期直达日记、结构化纪要、回到今日、当天不展示总结卡且不改规划');
  await app.pet.eval('window.doubear.quit()').catch(error => { if (running(app.child)) throw error; });
  if (app.main) app.main.close();
  await waitFor('体验版正常退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
}

async function verifyInstalled(app, board) {
  await waitFor('安装版登录后回到同一小镇', async () => (await noteState(board))?.editable
    && (await targets(app.port)).every(entry => !entry.url.startsWith(base)));
  await waitFor('安装版顶部只有日期栏', () => board.eval("!document.querySelector('#townScene img') && !document.getElementById('townScene').hidden"));
  const fonts = await board.eval(`Promise.all([
    document.fonts.load('16px "Kevin Sans"', 'DouBear'),
    document.fonts.load('16px "LXGW WenKai Lite"', '有熊'),
  ]).then(groups => groups.map(group => group.some(font => font.status === 'loaded')))`);
  assert.deepEqual(fonts, [true, true]);
  console.log('PASS 安装版默认进入小镇，登录原窗返回，顶部只有日期栏，两套字体加载');

  await board.eval(`(() => {
    const board = document.getElementById('board');
    const rect = board.getBoundingClientRect();
    board.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: rect.left + 65, clientY: rect.top + 58 }));
  })()`);
  const note = await waitFor('安装版空白处建贴', async () =>
    (await noteState(board))?.items.find(row => row.kind === 'note' && !row.id.startsWith('daily-plan-')));
  await typeNote(board, note.id, '安装版中文内容');
  await dropTestImage(board, '.editor');
  // 图片只在画板上：拖到贴上的图落成画板相纸，贴里不放图。
  const dropped = await waitFor('安装版拖到贴上的图落在画板上', async () => (await noteState(board))?.items.find(row => row.kind === 'photo'));
  const image = `${noteSelector(dropped.id)} img`;
  await waitFor('安装版画板相纸原图显示', () => board.eval(`document.querySelector(${expr(image)})?.naturalWidth > 0`));

  await app.pet.eval('window.doubear.quit()').catch(error => { if (running(app.child)) throw error; });
  await waitFor('安装版退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
  const reopened = await startElectron();
  await reopened.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  const restored = await target(reopened.port, '安装版重开后的小镇', boardTarget);
  await waitFor('安装版重开后正文和图恢复', async () => {
    const state = await noteState(restored);
    return state?.editable && state.items.some(row => row.id === note.id && row.body.includes('安装版中文内容') && !row.body.includes(dropped.id))
      && await restored.eval(`document.querySelector(${expr(image)})?.naturalWidth > 0`);
  });
  await reopened.pet.eval('window.doubear.quit()').catch(error => { if (running(reopened.child)) throw error; });
  await waitFor('安装版重开后退出', () => !running(reopened.child));
  assert.equal(reopened.child.exitCode, 0);
  console.log('PASS 安装版建贴、写中文、往贴上拖图落到画板，正常退出重开后同 ID 正文和画板原图恢复');
}

/** 来信：有已寄出的信时小信封有封蜡；点开显示目录和信封；拆开一封看到标题与几条变化；都读过、放回后封蜡消失。 */
async function verifyLetters(board) {
  // 两封主机样例始终保留。随包信按实际桌面版本累计，补丁版可以一封也不新增。
  const release = require('../desktop/release-letters.cjs').releaseLetters();
  const lang = await board.eval("document.documentElement.lang === 'en' ? 'en' : 'zh'");
  const expected = new Map([['v0.2.0', { title: '熊开始写信了', changes: 3 }], ['v0.1.0', { title: '熊来了', changes: 3 }]]);
  for (const letter of release.letters) {
    const copy = lang === 'en' ? letter.en : letter;
    expected.set('v' + letter.number, { title: copy.title, changes: copy.changes.length });
  }
  const admin = await fetch(`${base}/api/admin/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'seg1-admin' }) });
  const cookie = admin.headers.get('set-cookie').split(';')[0];
  const send = async letter => {
    const response = await fetch(`${base}/api/admin/letters/send`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(letter) });
    assert.equal(response.status, 200, '管理页寄出来信');
  };
  await send({ number: '0.1.0', series: '新的开始', title: '熊来了', opening: '从今天起，桌上多了一只会帮你收纸的熊。', changes: ['从小熊手里拉一张纸，随手写', '桌面贴想贴哪就贴哪', '每天的纸都收进小镇'] });
  await send({ number: '0.2.0', series: '纸会回信', title: '熊开始写信了', opening: '以后有什么新变化，熊会写信告诉你。', changes: ['左上角的小信封里攒着信', '每天的整理像一页纪要', '整理卡上能再理一次'] });
  // 草稿不给正式主机的用户看。
  await fetch(`${base}/api/admin/letters/save`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ number: '0.2.1', title: '还没寄' }) });
  await board.eval("window.dispatchEvent(new Event('focus'))");
  await waitFor('有没读过的信：小信封上有封蜡', () => board.eval(`(() => {
    const button = document.getElementById('letters');
    const seal = button.querySelector('.bar-seal');
    return !button.hidden && button.classList.contains('has-unread') && seal.getBoundingClientRect().width > 0;
  })()`));
  // 「新版」包裹平时藏着（有更新时才出来），只数看得见的。
  const nav = await board.eval("Array.from(document.querySelectorAll('.bar nav button')).filter(b => !b.hidden).map(b => b.id)");
  assert.deepEqual(nav, ['paperPlane', 'openHandbook', 'letters', 'exit', 'boardSize', 'hide'],
    '右上角依次为纸飞机、手册、信封、账号、最大化和收起');
  assert.equal(await board.eval("!!document.querySelector('#kit #letters, .more-menu #letters')"), false);

  await board.eval("document.getElementById('letters').click()");
  const list = await waitFor('来信目录就绪，信仍封着', () => board.eval(`(() => {
    const rows = Array.from(document.querySelectorAll('#letterPile .letter-card'));
    if (document.getElementById('letterStack').hidden || rows.length !== ${expected.size} || !document.querySelector('#letterCover .letter-envelope')) return null;
    return { titles: rows.map(c => c.querySelector('.letter-row-title').textContent),
      numbers: rows.map(c => c.querySelector('.letter-row-number').textContent),
      unread: rows.filter(c => c.classList.contains('is-unread')).length,
      drafts: document.querySelectorAll('#letterPile .letter-draft').length };
  })()`));
  assert.deepEqual(new Set(list.numbers), new Set(expected.keys()));
  assert.ok(list.numbers.indexOf('v0.2.0') < list.numbers.indexOf('v0.1.0'), '主机信按寄出时间倒序');
  assert.deepEqual(list.titles, list.numbers.map(number => expected.get(number).title));
  assert.equal(list.unread, expected.size);
  assert.equal(list.drafts, 0, '正式主机不露草稿');
  assert.equal(await board.eval("document.getElementById('letterTheme').textContent"), release.theme[lang]);
  await shot(board, 'letters-1-stack.png');
  for (const [key, index] of [['ArrowRight', 1], ['ArrowLeft', 0]]) {
    await board.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${expr(key)}, bubbles:true}))`);
    await waitFor('方向键预选时保持未读', () => board.eval(`document.activeElement === document.querySelectorAll('#letterPile .letter-card')[${index}] && document.querySelectorAll('#letterPile .is-unread').length === ${expected.size}`));
  }
  for (const [index, number] of list.numbers.entries()) {
    const { title, changes } = expected.get(number);
    await board.eval(index ? `document.querySelectorAll('#letterPile .letter-card')[${index}].click()` : "document.getElementById('letterCover').click()");
    const sheet = await waitFor(`拆开「${title}」：看到标题与几条变化`, () => board.eval(`(() => {
      const paper = document.querySelector('#letterSheet .letter-sheet');
      if (!paper || document.getElementById('letterSheet').dataset.state !== 'open') return null; // 三拍走完才算拆开
      const box = paper.getBoundingClientRect();
      return { title: paper.querySelector('.letter-title').textContent, changes: paper.querySelectorAll('.letter-changes li').length,
        sign: paper.querySelector('.letter-sign').textContent, width: box.width, inside: box.left >= 0 && box.right <= innerWidth,
        tear: !!paper.querySelector('[aria-label*="撕"], .tear') };
    })()`), 8000);
    assert.equal(sheet.title, title);
    assert.equal(sheet.changes, changes);
    assert.equal(await board.eval("document.getElementById('letterVersion').textContent"), release.version, '翻旧信仍显示当前桌面版本');
    assert.match(sheet.sign, /^(有熊|YouBear)$/);
    assert.ok(sheet.inside && sheet.width > 200, '信纸摊开在窗口里');
    assert.equal(sheet.tear, false, '来信不能撕');
    if (index === 0) await shot(board, 'letters-2-open.png');
    await board.eval("document.querySelector('#letterSheet .letter-title').click()");
    assert.ok(await board.eval("!document.getElementById('letterSheet').hidden && !document.getElementById('letterStack').hidden"), '正文点击不关信');
  }
  await waitFor('都读过：封蜡消失', () => board.eval("!document.getElementById('letters').classList.contains('has-unread')"));
  const reads = JSON.parse(await readFile(join(profile, 'letters-read.json'), 'utf8'));
  assert.equal(reads.read.length, expected.size, '读过只记在本机 userData');
  for (const letter of release.letters) assert.ok(reads.read.includes(letter.key));
  await board.eval("document.getElementById('letterClose').click()");
  await waitFor('点叉收起来信', () => board.eval("document.getElementById('letterStack').hidden && document.getElementById('letterVeil').hidden"));
  console.log('PASS 来信：封蜡、预选、拆信、切换、已读后封蜡消失、读过记在本机');
}

async function shot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = join(root, name);
  await writeFile(file, Buffer.from(data, 'base64'));
  console.log(`截图 ${file}`);
}

// 经真正的命令行、窗口、本机队列和隔离主机走一遍。只指定本轮临时资料，绝不猜正式版。
async function verifyPen(app, board) {
  const pen = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      [join(repo, 'desktop/cli/doubear.cjs'), '--profile', profile, ...args], { windowsHide: true, timeout: 15000 });
    const reply = JSON.parse(stdout);
    assert.equal(reply.ok, true);
    return reply;
  };
  const status = await pen('status');
  assert.equal(status.account, name);
  const paper = await pen('note', 'create', '--file', join(repo, 'desktop/cli/example.md'), '--color', '#dcecf4');
  const photo = await pen('photo', 'add', '--file', join(repo, 'desktop/assets/pet.png'), '--near', paper.id, '--caption', '试一试，贴在旁边');
  const sel = noteSelector(paper.id);
  await waitFor('外部写入的正文和独立相纸出现', () => board.eval(`(() => {
    const n = document.querySelector(${expr(sel)});
    return n?.querySelector('p[data-head]') && n.querySelector('p[data-tape]') && n.querySelector('mark.hl')
      && n.querySelector('.paper-table') && n.querySelector('.paper-flow')
      && document.querySelector(${expr(noteSelector(photo.id) + ' img')})?.naturalWidth > 0;
  })()`));
  assert.ok(photo.x >= paper.x + paper.width || photo.y >= paper.y + paper.height);
  await waitFor('小镇打开动效结束并加载字体', () => board.eval(
    "document.body.style.opacity !== '0' && document.fonts.status === 'loaded' && !document.body.getAnimations().length"));
  const [kb, stats] = await Promise.all([pen('kb', 'list'), pen('stats')]);
  assert.ok(Array.isArray(kb.knowledge.tags));
  assert.ok(stats.drinks && stats.keys);
  await shot(board, 'pen-sample.png');
  const prior = (await noteState(board)).items.map(({ id, body }) => [id, body]);
  await openMenu(app, 'English');
  await waitFor('切到英文，面板同步更新', () => board.eval(`document.documentElement.lang === 'en' &&
    document.title === 'NotePair · Board' && document.querySelector('#kitPad').getAttribute('aria-label') === 'Pull out a sticky note'`));
  await shot(board, 'board-en.png');
  await waitFor('英文界面同步给主机整理', () => app.main.eval("globalThis.seg1.request('/api/notes/interface-language').then(r => r?.language === 'en')"));
  await openMenu(app, '简体中文');
  await waitFor('切回简中', () => board.eval("document.documentElement.lang === 'zh-CN' && document.title === 'NotePair · 面板'"));
  await waitFor('简中界面同步给主机整理', () => app.main.eval("globalThis.seg1.request('/api/notes/interface-language').then(r => r?.language === 'zh-CN')"));
  assert.deepEqual((await noteState(board)).items.map(({ id, body }) => [id, body]), prior);
  console.log('PASS 面板中英切换、原文保持、AI 整理跟随界面');

  const draft = expr(sel + ' .editor');
  await board.eval(`document.querySelector(${draft}).focus()`);
  const append = () => pen('note', 'append', '--id', paper.id, '--version', paper.version, '--text', '- [x] 口袋留好了');
  await assert.rejects(append(), /正在编辑/);
  await board.eval(`document.querySelector(${draft}).blur()`);
  await append();
  const read = await pen('note', 'read', '--id', paper.id);
  assert.ok(read.note.text.endsWith('☑ 口袋留好了'));
  await waitFor('改写后主机有同一张贴和相纸', async () => {
    const day = await app.main.eval("globalThis.seg1.request('/api/notes/day')");
    return day?.notes.some(row => row.noteId === paper.id && row.body.includes('口袋留好了'))
      && day.assets.some(row => row.assetId === photo.id && row.placement.labelText === '试一试，贴在旁边');
  });
  await board.eval(`window.doubearTown.remove(${expr(paper.id)}); window.doubearTown.remove(${expr(photo.id)})`);
  await waitFor('隔离画板恢复空白', async () => !(await noteState(board)).items.length);
  console.log('PASS 智能体命令行生成可编辑图表和独立相纸，避开正在编辑的贴，追加后主机可回读');

  const shapes = ['挑选花材', '准备包装纸', '布置摊位', '接待第一位客人', '收款并记账', '收摊前清点库存']
    .map((text, i) => ({ id: 'market' + i, text }));
  const edges = shapes.slice(1).map((s, i) => ({ fromId: shapes[i].id, toId: s.id, label: '下一站' }));
  const flow = await pen('sketch', 'create', '--width', '460', '--json', JSON.stringify({ shapes, edges }));
  const { sketch } = await pen('sketch', 'read', '--id', flow.id);
  assert.equal(sketch.width, 460);
  assert.deepEqual(sketch.shapes.map(s => s.text), shapes.map(s => s.text));
  assert.deepEqual(sketch.edges.map(({ fromId, toId, label }) => ({ fromId, toId, label })), edges);
  await waitFor('六个框按顺序排在窄板内', () => board.eval(`(() => {
    const svg = document.querySelector(${expr(noteSelector(flow.id) + ' .sketch-svg')});
    if (!svg) return false;
    const area = svg.getBoundingClientRect();
    const boxes = [...svg.querySelectorAll('.shape-group')].map(g => g.getBoundingClientRect());
    return boxes.length === 6 && boxes.every((b, i) => b.width > 0 && b.left >= area.left && b.right <= area.right
      && b.top >= area.top && b.bottom <= area.bottom && (!i || b.top > boxes[i - 1].bottom));
  })()`));
  await shot(board, 'pen-flow-6.png');
  await board.eval(`window.doubearTown.remove(${expr(flow.id)})`);
  await waitFor('移除本次隔离流程图', async () => !(await noteState(board)).items.length);
  console.log('PASS 熊 CLI 在 460 像素窄板自动纵排六步，窗口中六框完整，命令可读回五条连线');
}

async function verifyTown(app, board) {
  await waitFor('登录后回到同一个小镇窗口', async () => {
    return (await noteState(board))?.editable
      && (await targets(app.port)).every(entry => !entry.url.startsWith(base));
  });
  // 抽屉里的知识库和相机使用图片按钮，不是旧版横幅。
  await waitFor('顶部保留日期和工具抽屉，没有旧版小镇图和放大镜', () => board.eval(`!document.querySelector('#townScene img:not(#shelfKb img, #shelfPhotos img)') && !document.getElementById('openMemory')
    && !!document.querySelector('#townDate .day-num') && !!document.querySelector('#drawer #shelfPhotos img')
    && !document.getElementById('townScene').hidden && document.getElementById('townScene').getBoundingClientRect().height <= 80`));
  // 11-26 起新账号不再自动建空白规划贴。空白页只显示页角的熊和涂鸦。
  await waitFor('空白的一天有页角熊和涂鸦', () => board.eval(`(() => {
    const blank = document.getElementById('blankDay');
    const bear = document.querySelector('.board-bear');
    return !blank.hidden && bear.querySelector('img').naturalWidth > 0 && getComputedStyle(bear).pointerEvents === 'none'
      && blank.querySelectorAll('.blank-doodles img').length === 3 && !!blank.querySelector('.blank-line').textContent;
  })()`));
  assert.ok(!(await noteState(board)).items.some(row => row.id.startsWith('daily-plan-')), '新账号不自动建规划贴');
  console.log('PASS 新账号没有空白规划贴，页角有熊和涂鸦');
  await verifyPen(app, board);
  await app.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))");
  const labels = await waitFor('桌宠仅一个工作入口', () => app.main.eval('globalThis.seg1.menuLabels()'));
  assert.ok(labels.every(label => !/AI summary language|AI 整理语言|大小：|Size:/.test(label)));
  assert.ok(labels.includes('打开面板') || labels.includes('Open Board'));
  assert.ok(labels.every(label => !['便利贴（正式文字版）', '便利贴体验（M1）', '日记工作区'].includes(label)));
  assert.ok(await app.pet.eval("document.body.classList.contains('town-pet') && !document.getElementById('pet').hasAttribute('title')"));
  console.log('PASS 桌宠唯一入口打开小镇，登录后回到原小镇窗口');
  await verifyLetters(board);
  const displays = await app.main.eval('globalThis.seg1.displayCount()');
  for (let display = 0; display < displays; display++) {
    for (const bottom of [false, true]) {
      const { bounds: edge, area } = await app.main.eval(`globalThis.seg1.putPetAtEdge(${display},${bottom})`);
      assert.equal(edge.width, 90);
      await selectPet(app, true);
      const paper = await waitFor('屏幕边缘举起小纸', () => app.pet.eval(`(() => {
        const cue = document.getElementById('noteCue');
        if (cue.hidden) return null;
        const r = document.getElementById('newNote').getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight };
      })()`));
      assert.deepEqual(await app.main.eval("globalThis.seg1.bounds('pet.html')"), edge);
      assert.ok(edge.x >= area.x && edge.y >= area.y);
      assert.ok(paper.left >= 0 && paper.top >= 0 && paper.right <= paper.width && paper.bottom <= paper.height, '小纸完整画在桌宠窗口内');
      await selectPet(app, false);
      await waitFor('小纸收起', () => app.pet.eval("document.getElementById('noteCue').hidden"));
      assert.deepEqual(await app.main.eval("globalThis.seg1.bounds('pet.html')"), edge);
    }
  }
  console.log(`PASS 固定 50% 在 ${displays} 块屏的左上与右下展开无字提示，收起后坐标不跳`);

  assert.equal(await board.eval("document.getElementById('board').isContentEditable"), false);
  await board.eval(`(() => {
    const board = document.getElementById('board');
    const rect = board.getBoundingClientRect();
    board.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: rect.left + 65, clientY: rect.top + 58 }));
  })()`);
  const note = await waitFor('双击背景创建正式贴', async () => (await noteState(board))?.items.find(row => row.kind === 'note'));
  await waitFor('有了第一张贴只收起空页涂鸦，白熊留在纸下', () => board.eval(`document.getElementById('blankDay').hidden
    && document.querySelector('.board-bear img').getBoundingClientRect().width > 0`));
  assert.equal(note.x, 65);
  assert.equal(note.y, 58);
  await typeNote(board, note.id, '小镇同一张正式贴');
  await waitFor('小镇正文落主机', async () =>
    (await app.main.eval("globalThis.seg1.request('/api/notes/day')"))?.notes.some(row => row.noteId === note.id && row.body.includes('小镇同一张正式贴')));
  const release = await dragBoard(app, board, note.id);
  const floating = await target(app.port, '同一贴移到桌面', entry => floatTarget(entry) && entry.url.endsWith(note.id));
  await release();
  const doubleClickPet = () => app.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  await doubleClickPet();
  await waitFor('双击收起小镇，浮贴仍在', async () => await app.main.eval("!globalThis.seg1.visible('town.html')")
    && (await noteState(floating))?.items[0]?.id === note.id);
  await doubleClickPet();
  await waitFor('再次双击打开同一小镇', () => app.main.eval("globalThis.seg1.visible('town.html')"));
  const today = (await noteState(board)).today;
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  await board.eval(`window.doubearTown.view(${expr(yesterday)})`);
  await waitFor('主窗口查看历史时桌面贴仍可写', async () =>
    (await noteState(board))?.viewDate === yesterday && (await noteState(floating))?.editable);
  await typeNote(floating, note.id, '从桌面写回同一个小镇');
  await board.eval(`window.doubearTown.view(${expr(today)})`);
  await floating.eval("document.querySelector('.recycle').click()");
  await waitFor('回收后主窗口同一 ID 与最后一笔', async () => {
    const state = await noteState(board);
    return !state.detached.includes(note.id) && state.items.some(row => row.id === note.id && row.body.includes('从桌面写回同一个小镇'));
  });
  console.log('PASS 空白双击建贴、同 ID 拖出、看历史时浮窗可写并立即回收');
  await verifyPaperBlocks(app, board);
  const photoId = await verifyTownPhoto(app, board, note.id);
  await verifyFloatingNoImage(app, board, note.id);
  await verifyTownBoard(app, board, note.id);
  await verifyDesktopNote(app, board);
  await verifyFormatSlip(app, board);
  await verifyWaterAndCopy(app, board);
  await verifyKb(app, board);
  await selectPet(app, true);
  // 小纸一露出来就抓，不额外等双击间隔结束。
  await waitFor('拉贴小纸可操作', () => app.pet.eval(`(() => {
    const paper = document.getElementById('newNote');
    if (document.getElementById('noteCue').hidden) return false;
    const rect = paper.getBoundingClientRect();
    return rect.height > 0 && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === paper;
  })()`));
  const releaseCue = await dragPet(app, app.pet, '#newNote');
  await releaseCue();
  const newFloat = await target(app.port, '从独立纸张提示拉出新贴', floatTarget);
  await waitFor('新桌面贴已可写', () => newFloat.eval("document.querySelector('.editor')?.isContentEditable"));
  const floatingId = (await noteState(newFloat)).items[0].id;
  const home = await app.main.eval("globalThis.seg1.bounds('town.html')");
  const drop = await board.eval(`(() => {
    const v = document.getElementById('viewport');
    const rect = v.getBoundingClientRect();
    return { x: Math.round(rect.left + 430), y: Math.round(rect.top + 70), scrollTop: v.scrollTop, side: parseFloat(getComputedStyle(v).paddingLeft) || 0 };
  })()`);
  await newFloat.eval(`window.doubearTown.dragStart({id:${expr(floatingId)},x:20,y:14})`);
  await app.main.eval(`globalThis.seg1.cursor = {x:${home.x + drop.x}, y:${home.y + drop.y}}`);
  await newFloat.eval('window.doubearTown.dragEnd(true)');
  await waitFor('从纸张拉出的贴已回收', async () => !(await noteState(board)).detached.length
    && (await targets(app.port)).every(entry => !floatTarget(entry)));
  const moved = (await noteState(board)).items.find(row => row.id === floatingId);
  // 画板左右各有一条留白（--town-side），画板原点要再往里扣掉它。
  assert.ok(Math.abs(moved.x - (410 - drop.side)) <= 2 && Math.abs(moved.y - (56 + drop.scrollTop)) <= 2);
  await waitFor('小纸随完成收起', () => app.pet.eval("document.getElementById('noteCue').hidden"));
  console.log('PASS 独立纸张提示拉出新贴，拖回小镇时按松手位置回收同 ID');

  // 抽出月历再放回去：摊开后按 Esc 收起。
  await board.eval('openBook({ clientX: 360, clientY: 300 })');
  await waitFor('月历摊开', () => board.eval("!document.getElementById('monthBook').hidden && document.querySelectorAll('#bookGrid .book-day').length >= 28"));
  await board.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor('月历收起', () => board.eval("document.getElementById('monthBook').hidden"));
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('exit').click()");
  // 退出后直接是登录页，不再先显示一个空的小镇。
  const login = await target(app.port, '退出后直接打开登录页', entry => entry.url === base + '/');
  await waitFor('退出登录后小镇清空会话并收起', async () => {
    const state = await noteState(board);
    return state?.needsLogin && !state.accountName && state.items.length === 0
      && !(await app.main.eval("globalThis.seg1.visible('town.html')"));
  });
  await waitFor('登录表单就绪', () => login.eval("document.body.dataset.state === 'logged_out'"));
  await login.eval(`document.getElementById('authName').value = ${expr(name)};
    document.getElementById('authPw').value = ${expr(password)};
    document.getElementById('authForm').requestSubmit();`);
  await waitFor('同账号重新登录恢复原贴', async () => {
    const state = await noteState(board);
    return state?.editable && state.items.some(row => row.id === note.id && row.body.includes('从桌面写回同一个小镇'));
  });
  await waitFor('重新登录后不留「请先登录」的提示', () => board.eval("!document.getElementById('status').textContent.includes('登录')"));
  console.log('PASS 退出登录直接到登录页，重新登录恢复同一张贴，旧提示清掉');
  await openMenu(app, '退出 NotePair');
  app.main.close();
  await waitFor('统一小镇可正常退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
  console.log('PASS 小镇窗口内的月历摊开、收起，退出完成');
  const restarted = await startElectron();
  await restarted.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  const restored = await target(restarted.port, '重开后的小镇', boardTarget);
  await waitFor('重开后滚动落点仍在，相纸还在画板上', async () => {
    const current = await noteState(restored);
    return current?.editable && !current.detached.length && current.items.some(row => row.id === photoId && row.kind === 'photo' && row.placement.labelText === PHOTO_CAPTION)
      && current.items.some(row => row.id === note.id && row.y > note.y + 80 && !row.body.includes(photoId))
      && await restored.eval(`document.querySelector(${expr(noteSelector(photoId) + ' .photo-image')})?.naturalWidth === 1`);
  });
  await openMenu(restarted, '退出 NotePair');
  restarted.main.close();
  await waitFor('重开的小镇正常退出', () => !running(restarted.child));
  assert.equal(restarted.child.exitCode, 0);
  console.log('PASS 退出重开后滚动落点恢复，相纸同 ID 留在画板上，贴里没有图');
}

async function verifyTownPhoto(app, board, noteId) {
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('viewport').scrollTop = 0");
  await dropTestImage(board, '#board', 425, 52);
  const photo = await waitFor('画板相纸已落盘', async () => (await noteState(board))?.items.find(row => row.kind === 'photo'));
  assert.equal(photo.placement.labelDate, (await noteState(board)).today);
  const selector = noteSelector(photo.id);
  const picture = selector + ' .photo-image';
  await waitFor('独立相纸原图显示', () => board.eval(`document.querySelector(${expr(picture)})?.naturalWidth === 1`));
  const ready = (await noteState(board)).items.find(row => row.id === photo.id);
  assert.ok(ready.srcRev > 0 && !('src' in ready), '读画板状态不应带回原图正文');
  await board.eval(`(() => {
    const image = document.querySelector(${expr(picture)});
    const mutations = new MutationObserver(() => { image.dataset.replaced = 'yes'; });
    mutations.observe(image, { attributes: true, attributeFilter: ['src'] });
    window.photoProbe = { image, mutations };
  })()`);
  const point = async (query, rx = 0.5, ry = 0.5) => board.eval(`(() => {
    const box = document.querySelector(${expr(query)}).getBoundingClientRect();
    return { x: Math.round(box.left + box.width * ${rx}), y: Math.round(box.top + box.height * ${ry}) };
  })()`);
  const pointer = async (type, coords) => {
    try {
      await board.send('Input.dispatchMouseEvent', {
        type, ...coords, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
      });
    } catch (error) {
      throw new Error(`相纸鼠标事件 ${type} (${coords.x}, ${coords.y}) 未完成`, { cause: error });
    }
  };
  const click = async (coords) => {
    await pointer('mousePressed', coords);
    await pointer('mouseReleased', coords);
  };
  // 翻页后画板和新相纸可能还在滚动。确认连续两帧的中心都能命中同一控件。
  const controlPoint = (query, label) => waitFor(label, () => board.eval(`(async () => {
    const control = document.querySelector(${expr(query)});
    if (!control || control.readOnly || !document.hasFocus()) return null;
    if (document.getElementById('board').getAnimations().some(a => a.playState === 'running')) return null;
    const rect = control.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
    if (!rect.width || !rect.height || !control.contains(document.elementFromPoint(x, y))) return null;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const next = control.getBoundingClientRect();
    return document.hasFocus() && Math.round(next.left + next.width / 2) === x && Math.round(next.top + next.height / 2) === y
      && control.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`));
  const caption = selector + ' .polaroid__caption';
  const rotateButton = selector + ' .photo-rotate';
  await click(await controlPoint(caption, '相纸备注能接收鼠标'));
  await waitFor('点击后焦点在相纸备注', () => board.eval(`document.activeElement === document.querySelector(${expr(caption)})`));
  const photoHeight = () => board.eval(`document.querySelector(${expr(selector + ' .photo-image')}).offsetHeight`);
  const initialHeight = await photoHeight();
  const text = PHOTO_CAPTION;
  await board.send('Input.insertText', { text });
  await waitFor('Electron 鼠标命中相纸备注并存储', async () =>
    (await noteState(board)).items.find(row => row.id === photo.id)?.placement.labelText === text);
  assert.ok(await board.eval(`document.querySelector(${expr(caption)}).clientHeight > 30`), '长备注在照片下自动换行');
  assert.equal(await photoHeight(), initialHeight, '加长备注不挤压照片');
  await board.eval(`document.querySelector(${expr(selector + ' .photo-card-face')}).dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))`);
  await waitFor('原图显示完整备注', () => board.eval(`document.querySelector('#originalPhoto[open] .original-caption')?.textContent === ${expr(text)}`));
  await board.eval("document.querySelector('#originalPhoto').close()");
  await click(await controlPoint(rotateButton, '可以点击旋转按钮'));
  await waitFor('点击旋转后角度增加', async () =>
    (await noteState(board)).items.find(row => row.id === photo.id)?.placement.rot === 15);
  const rotate = await controlPoint(rotateButton, '可以拖动旋转按钮');
  const rotateTo = { x: rotate.x + 8, y: rotate.y + 105 };
  await pointer('mousePressed', rotate);
  await pointer('mouseMoved', rotateTo);
  await pointer('mouseReleased', rotateTo);
  const rotated = await waitFor('拖动旋转后保存角度', async () => {
    const row = (await noteState(board)).items.find(item => item.id === photo.id);
    return Number.isFinite(row?.placement.rot) && row.placement.rot !== 15 && row;
  });
  assert.notEqual(rotated.placement.rot, 30, '拖动不能被当成第二次点击');
  assert.deepEqual([rotated.x, rotated.y], [photo.x, photo.y], '旋转不改变相纸位置');
  assert.equal(rotated.srcRev, ready.srcRev, '改备注和旋转不应造成原图失效');
  assert.ok(await board.eval(`(() => {
    const { image, mutations } = window.photoProbe;
    mutations.disconnect();
    delete window.photoProbe;
    return image === document.querySelector(${expr(picture)}) && !image.dataset.replaced && image.naturalWidth > 0;
  })()`), '改备注、查看原图和旋转应复用同一张相纸');

  if (process.argv.includes('--preview')) {
    const preview = join(repo, '.tmp', 'm4-town-preview.png');
    await mkdir(join(repo, '.tmp'), { recursive: true });
    await board.eval('document.fonts.ready.then(() => true)');
    const { data } = await board.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(preview, Buffer.from(data, 'base64'));
    console.log(`PREVIEW ${preview}`);
  }

  // 图片只在画板上：相纸拖到贴上也只是叠在上面，同一个 ID、还是画板相纸，贴的正文里没有它。
  const source = await point(selector + ' .photo-card-face');
  const destination = await point(noteSelector(noteId) + ' .editor', 0.45, 0.45);
  await pointer('mousePressed', source);
  await pointer('mouseMoved', destination);
  await pointer('mouseReleased', destination);
  const overNote = await waitFor('相纸拖到贴上仍是画板相纸，挪到了贴上面', async () => {
    const current = await noteState(board);
    const moved = current.items.find(row => row.id === photo.id && row.kind === 'photo');
    const note = current.items.find(row => row.id === noteId);
    return moved && moved.x !== photo.x && !note.body.includes(photo.id)
      && moved.x < note.x + note.width && moved.x + moved.width > note.x ? moved : null;
  });
  await waitFor('主机上相纸仍归画板，贴正文没有图', async () => {
    const current = await app.main.eval("globalThis.seg1.request('/api/notes/day')");
    return current?.assets.some(row => row.assetId === photo.id && row.noteId == null && row.x === overNote.x && row.labelText === text)
      && !current.notes.find(row => row.noteId === noteId).body.includes(photo.id);
  });
  assert.equal(await app.main.eval(`globalThis.seg1.assetHex(${expr(photo.id)})`), testPngHex, '主机原图与拖入文件逐字节一致');
  const before = (await noteState(board)).items.filter(row => row.kind === 'photo').length;
  await dropTestImage(board, noteSelector(noteId) + ' .editor', 30, 30);
  await waitFor('文件拖到贴上落成画板相纸，贴里不放图', async () => {
    const current = await noteState(board);
    return current.items.filter(row => row.kind === 'photo').length === before + 1
      && !JSON.parse(current.items.find(row => row.id === noteId).body).images?.length;
  });
  // 后面的步骤要用鼠标拖这张贴：把叠在上面的相纸挪到画板右下，别挡住。
  for (const row of (await noteState(board)).items.filter(item => item.kind === 'photo')) {
    await board.eval(`window.doubearTown.patch({ id: ${expr(row.id)}, x: 640, y: 900 })`);
  }
  await waitFor('相纸挪开', async () => (await noteState(board)).items.filter(row => row.kind === 'photo').every(row => row.x === 640));
  console.log('PASS 相纸日期、备注、旋转；相纸拖到贴上只叠着，文件拖到贴上落到画板，贴里不放图');
  return photo.id;
}

async function verifyFloatingNoImage(app, board, noteId) {
  const release = await dragBoard(app, board, noteId);
  const floating = await target(app.port, '拖到桌面的贴', entry => floatTarget(entry) && entry.url.endsWith(noteId));
  await release();
  await waitFor('浮贴可编辑', () => floating.eval("document.querySelector('.editor')?.isContentEditable"));
  const photos = (await noteState(board)).items.filter(row => row.kind === 'photo').length;
  await dropTestImage(floating, '.editor');
  await waitFor('桌面贴里放图：说一句不放', () => floating.eval("document.getElementById('status').textContent.includes('便利贴里不放图')"));
  const item = (await noteState(floating)).items[0];
  assert.ok(!JSON.parse(item.body).images?.length, '桌面贴正文里没有图');
  assert.equal((await noteState(board)).items.filter(row => row.kind === 'photo').length, photos, '画板上没有多出相纸');
  await floating.eval("document.querySelector('.recycle').click()");
  await waitFor('回收浮贴', async () => !(await noteState(board)).detached.length);
  console.log('PASS 桌面贴里放图不收，正文和画板都不变');
}

async function verifyTownBoard(app, board, id) {
  const selector = noteSelector(id);
  const initial = (await noteState(board)).items.find(item => item.id === id);
  // 给了落点的落在哪就在哪（11-13 起）；没有落点的才排到这一列最下面，不盖住别的贴。
  const second = await board.eval(`window.doubearTown.add({x:${initial.x}})`);
  assert.ok(second.y >= initial.y + initial.height, '没有落点的新贴排到这一列下面');
  const point = await board.eval(`(() => {
    const grip = document.querySelector(${expr(selector + ' .grip')}).getBoundingClientRect();
    const viewport = document.getElementById('viewport').getBoundingClientRect();
    const v = document.getElementById('viewport');
    return { x: Math.round(grip.left + 50), y: Math.round(grip.top + 10), bottom: Math.floor(viewport.bottom - 110), oldMax: v.scrollHeight - v.clientHeight };
  })()`);
  const area = await app.main.eval("globalThis.seg1.bounds('town.html')");
  await app.main.eval(`globalThis.seg1.cursor = {x:${area.x + point.x}, y:${area.y + point.bottom}}`);
  await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await board.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.bottom, button: 'left', buttons: 1 });
  const scrolled = await waitFor('贴纸拖到下缘时滚过原来的最底部', () => board.eval(`document.getElementById('viewport').scrollTop > ${point.oldMax + 80}`));
  assert.ok(scrolled);
  await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.bottom, button: 'left', clickCount: 1 });
  await waitFor('滚动后的落点已保存且没拖出窗口', async () => {
    const current = await noteState(board);
    return !current.detached.includes(id) && current.items.find(row => row.id === id)?.y > initial.y + point.bottom - point.y + 70;
  });
  await waitFor('松手后贴纸下沿完整可见', () => board.eval(`(() => {
    const card = document.querySelector(${expr(selector)}).getBoundingClientRect();
    const viewport = document.getElementById('viewport').getBoundingClientRect();
    return card.top >= viewport.top && card.bottom <= viewport.bottom;
  })()`));
  console.log('PASS 光标距下缘 110px 时，由贴纸下沿触发下滚，松手后整张贴可见');
}

async function pressEnter(page) {
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  }
}
/** 右键某一行，点行菜单里的一项（设为标题、要点等）。 */
async function lineAction(page, selector, index, act) {
  await page.eval(`(() => {
    const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[${index}];
    const box = p.getBoundingClientRect();
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 8 }));
    document.querySelector('#lineMenu [data-act="${act}"]').click();
  })()`);
}

/** 「⋯」菜单、要点回车、桌面贴缩放、折起和展开、长贴回车不把纸推出窗口。 */
/** 在桌面贴里按住上沿，往右挪 dx 像素再松手（真实的页面拖动，主进程按光标挪窗口）。 */
async function dragFloatGrip(app, floating, dx) {
  const at = await floating.eval(`(() => { const r = document.querySelector('.grip').getBoundingClientRect();
    return { x: Math.round(r.left + 40), y: Math.round(r.top + Math.min(r.height, 22) / 2), sx: screenX, sy: screenY }; })()`);
  await floating.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
  await app.main.eval(`globalThis.seg1.cursor = {x:${at.sx + at.x + dx}, y:${at.sy + at.y}}`);
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 8, y: at.y + 6, button: 'left', buttons: 1 });
  await waitFor('桌面贴跟着光标挪', async () => await floating.eval('screenX') === at.sx + dx);
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x + 8, y: at.y + 6, button: 'left', clickCount: 1 });
  await new Promise(resolve => setTimeout(resolve, 150));
}

async function verifyDesktopNote(app, board) {
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('viewport').scrollTop = 0");
  const note = await board.eval('window.doubearTown.add({x:40,y:40})');
  const selector = noteSelector(note.id);
  await typeNote(board, note.id, '桌面贴标题');
  await lineAction(board, selector, 0, 'head');
  await board.eval(`document.querySelector(${expr(selector)}).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  const shown = () => board.eval(`(() => {
    const node = document.querySelector(${expr(selector)});
    const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    return { more: visible(node.querySelector('.tools .more')), menu: visible(node.querySelector('.more-menu')),
      swatches: [...node.querySelectorAll('.swatch')].filter(visible).length, resize: visible(node.querySelector('.resize')) };
  })()`);
  assert.deepEqual(await shown(), { more: true, menu: false, swatches: 0, resize: true }, '选中时只有 ⋯ 和缩放角');
  await board.eval(`document.querySelector(${expr(selector + ' .tools .more')}).click()`);
  assert.deepEqual(await shown(), { more: true, menu: true, swatches: 5, resize: true }, '点 ⋯ 才展开换色等');
  await board.eval(`document.querySelectorAll(${expr(selector + ' .swatch')})[3].click()`);
  await waitFor('从 ⋯ 换了纸色', async () => (await noteState(board)).items.find(row => row.id === note.id)?.color === '#e4dff3');
  assert.equal((await shown()).menu, false, '选完颜色菜单收起');
  console.log('PASS 选中便利贴只露出 ⋯ 和缩放角，点开才能换色、撕掉');

  // 要点：回车后光标在新要点符号的后面，接着打的字写在符号后。
  await board.eval(`(() => {
    const p = document.querySelector(${expr(selector + ' p[data-line]')});
    p.closest('.editor').focus(); getSelection().collapse(p, p.childNodes.length);
  })()`);
  await pressEnter(board);
  await board.send('Input.insertText', { text: '第一条' });
  await lineAction(board, selector, 1, 'ul');
  await board.eval(`(() => {
    const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[1];
    p.closest('.editor').focus(); getSelection().collapse(p, p.childNodes.length);
  })()`);
  await pressEnter(board);
  await board.send('Input.insertText', { text: '第二条' });
  const bullet = await board.eval(`(() => {
    const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[2];
    return { mark: p.dataset.mark, first: !!p.firstChild?.classList?.contains('marker'), text: p.textContent };
  })()`);
  assert.equal(bullet.mark, 'ul');
  assert.ok(bullet.first && bullet.text.endsWith('第二条'), `新要点的字写在符号后面：${JSON.stringify(bullet)}`);
  console.log('PASS 要点行回车后，光标在新要点符号的后面');

  // 拖到桌面：右上角是折起、⋯、小熊头，右下角是缩放角。
  const release = await dragBoard(app, board, note.id);
  const floating = await target(app.port, '带标题的桌面贴', entry => floatTarget(entry) && entry.url.endsWith(note.id));
  await release();
  await waitFor('桌面贴可写', () => floating.eval("document.querySelector('.editor')?.isContentEditable"));
  const floatTools = () => floating.eval(`(() => {
    const visible = el => !!el && el.getClientRects().length > 0;
    return ['.fold', '.unfold', '.more', '.recycle', '.resize'].filter(q => visible(document.querySelector(q)));
  })()`);
  assert.deepEqual(await floatTools(), ['.fold', '.more', '.recycle', '.resize']);
  const toolMenu = noteSelector(note.id) + '.menu-open .more-menu';
  await floating.eval(`document.querySelector(${expr(noteSelector(note.id) + ' .more')}).click()`);
  const floatMenu = await floating.eval(`[...document.querySelectorAll(${expr(toolMenu + ' .menu-item')})]
    .filter(button => button.getClientRects().length).map(button => button.getAttribute('aria-label'))`);
  assert.equal(floatMenu.filter(label => label === '撕掉').length, 1, '展开的桌面便利贴应有一个撕掉入口');
  await floating.eval(`document.querySelectorAll(${expr(toolMenu + ' .swatch')})[1].click()`);
  await waitFor('桌面贴也能换色', async () => (await noteState(board)).items.find(row => row.id === note.id)?.color === '#f8dce1');

  // 长贴连按回车：只滚贴自己的内容，纸的上沿和按钮一直在窗口里。
  await floating.eval(`(() => {
    const lines = document.querySelectorAll('.editor p[data-line]');
    const last = lines[lines.length - 1]; last.closest('.editor').focus(); getSelection().collapse(last, last.childNodes.length);
  })()`);
  for (let i = 0; i < 16; i++) { await pressEnter(floating); await floating.send('Input.insertText', { text: `第${i + 3}行` }); }
  const frame = await floating.eval(`({ outer: document.getElementById('viewport').scrollTop + document.scrollingElement.scrollTop,
    gripTop: document.querySelector('.grip').getBoundingClientRect().top, inner: document.querySelector('.note-scroll').scrollTop })`);
  assert.equal(frame.outer, 0, '桌面贴外框没有被滚动');
  assert.ok(frame.gripTop >= 0 && frame.inner > 0, `上沿还在，内容区自己滚了：${JSON.stringify(frame)}`);
  console.log('PASS 长桌面贴连续回车，纸的上沿和按钮不被推出窗口');

  // 缩放角：拖动时窗口跟着变，松手写回大小。
  const startHeight = await floating.eval('innerHeight');
  const handle = await floating.eval(`(() => { const r = document.querySelector('.resize').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  await floating.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...handle, button: 'left', buttons: 1, clickCount: 1 });
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x + 60, y: handle.y + 50, button: 'left', buttons: 1 });
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x + 60, y: handle.y + 50, button: 'left', clickCount: 1 });
  const resized = await waitFor('桌面贴改了大小并写回', async () => {
    const item = (await noteState(board)).items.find(row => row.id === note.id);
    return item.width >= 350 && item.height >= 310 && item;
  });
  await waitFor('窗口跟着纸变大', async () => await floating.eval('innerHeight') === resized.height + 24);
  assert.ok(resized.height + 24 > startHeight);
  console.log('PASS 桌面贴拖缩放角，窗口和纸一起变大，松手写回大小');

  // 在桌面贴里真的按住上沿拖两次：只挪窗口，纸不变长、不跑出窗口，缩放角还在。
  // （原来松手时把小镇「加高画板」也做了一遍，每拖一次纸长出 43px，缩放角和折起的那一条都跑到窗口外。）
  const paperFits = () => floating.eval(`(() => {
    const n = document.querySelector('.note').getBoundingClientRect();
    const r = document.querySelector('.resize'); const rr = r?.getBoundingClientRect();
    return { top: Math.round(n.top), bottom: Math.round(n.bottom), h: innerHeight,
      resizeIn: !!rr && r.getClientRects().length > 0 && rr.bottom <= innerHeight && rr.right <= innerWidth };
  })()`);
  for (const dx of [30, -30]) {
    await dragFloatGrip(app, floating, dx);
    const fit = await paperFits();
    assert.ok(fit.top === 12 && fit.bottom === fit.h - 12 && fit.resizeIn, `拖动后纸还在窗口里、缩放角还在：${JSON.stringify(fit)}`);
  }
  console.log('PASS 桌面贴按住上沿拖两次，纸不变长，缩放角还在窗口里');

  // 折起来：一窄条，一排「第一行 + 口 + 小熊头」；标题还是标题；不能选字，整条都能拖。
  await floating.eval("document.querySelector('.fold').click()");
  const strip = await waitFor('折成一窄条', () => floating.eval(`(() => {
    if (!document.body.classList.contains('is-folded') || innerHeight > 70 || innerWidth > 260) return null;
    const line = document.querySelector('.fold-strip p');
    const grip = document.querySelector('.grip').getBoundingClientRect();
    const paper = document.querySelector('.note').getBoundingClientRect();
    return { head: line?.dataset.head, text: line?.textContent, editable: !!document.querySelector('.fold-strip [contenteditable="true"]'),
      gripCovers: grip.height >= paper.height - 1, scrollHidden: getComputedStyle(document.querySelector('.note-scroll')).visibility === 'hidden' };
  })()`));
  assert.equal(strip.head, '1', '折起后第一行还是标题');
  assert.ok(strip.text.includes('桌面贴标题'));
  assert.ok(!strip.editable && strip.gripCovers && strip.scrollHidden, `折起后不能编辑、整条可拖：${JSON.stringify(strip)}`);
  assert.deepEqual(await floatTools(), ['.unfold', '.recycle']);
  assert.equal((await noteState(board)).items.find(row => row.id === note.id).height, resized.height, '折起不改记录里的大小');
  // 鼠标离开纸面就半透明，回到纸上才清楚。
  const opacity = () => floating.eval("Number(getComputedStyle(document.querySelector('.note')).opacity)");
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 3, buttons: 0 });
  await waitFor('移出纸面变半透明', async () => Math.abs(await opacity() - 0.5) < 0.02);
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 50, y: 29, buttons: 0 });
  await waitFor('移回纸上变清楚', async () => await opacity() > 0.98);
  await floating.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 3, buttons: 0 });
  await waitFor('再移出又变半透明', async () => Math.abs(await opacity() - 0.5) < 0.02);
  console.log('PASS 折起的那一条平时半透明（0.5），鼠标在纸上才清楚');
  // 折着拖两次：那一条不偏，字和「口」还在条的正中。
  for (const dx of [30, -30]) {
    await dragFloatGrip(app, floating, dx);
    const fit = await floating.eval(`(() => {
      const n = document.querySelector('.note').getBoundingClientRect();
      const line = document.querySelector('.fold-strip p').getBoundingClientRect();
      const unfold = document.querySelector('.unfold').getBoundingClientRect();
      const mid = r => r.top + r.height / 2;
      return { top: Math.round(n.top), bottom: Math.round(n.bottom), h: innerHeight,
        line: Math.round(mid(line) - mid(n)), unfold: Math.round(mid(unfold) - mid(n)) };
    })()`);
    assert.ok(fit.top === 12 && fit.bottom === fit.h - 12 && Math.abs(fit.line) <= 3 && Math.abs(fit.unfold) <= 3,
      `折着拖动后那一条不偏：${JSON.stringify(fit)}`);
  }
  console.log('PASS 折着拖两次，那一条不偏，字和「口」在正中');
  await floating.eval("document.querySelector('.unfold').click()");
  await waitFor('展开回原来的大小', async () => !(await floating.eval("document.body.classList.contains('is-folded')"))
    && await floating.eval('innerHeight') === resized.height + 24);
  console.log('PASS 桌面贴折成一窄条（第一行 + 口 + 小熊头），不能编辑、整条可拖，点还原回到原大小');
  // 折着双击那一条也能展开。
  await floating.eval("document.querySelector('.fold').click()");
  await waitFor('再次折起', async () => await floating.eval("document.body.classList.contains('is-folded')") && await floating.eval('innerHeight') < 70);
  for (const clickCount of [1, 2]) {
    await floating.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 50, y: 29, button: 'left', buttons: 1, clickCount });
    await floating.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 50, y: 29, button: 'left', clickCount });
  }
  await waitFor('双击那一条展开回原来的大小', async () => !(await floating.eval("document.body.classList.contains('is-folded')"))
    && await floating.eval('innerHeight') === resized.height + 24);
  console.log('PASS 折着双击那一条也能展开');
  // 从小镇这边拉回：点占位右上角的小熊头，纸落回画板原位。
  await app.main.eval('globalThis.seg1.focusBoard()');
  assert.ok(await board.eval(`(() => { const b = document.querySelector(${expr(selector + ' .recall')}); return !!b && b.getClientRects().length > 0; })()`), '占位上有小熊头');
  await board.eval(`document.querySelector(${expr(selector + ' .recall')}).click()`);
  await waitFor('从小镇拉回桌面贴', async () => !(await noteState(board)).detached.includes(note.id)
    && (await targets(app.port)).every(entry => !floatTarget(entry))
    && await board.eval(`!document.querySelector(${expr(selector)}).classList.contains('is-landing')`));
  console.log('PASS 小镇占位上的小熊头把桌面贴拉回原位');
  await board.eval(`window.doubearTown.remove(${expr(note.id)})`);
  await waitFor('测试贴已移走', async () => !(await noteState(board)).items.some(row => row.id === note.id));
}

/** 一键复制（含收起的要点）；左上角抽屉拿出喝水一排，点空瓶喝一瓶、点喝过的看时间，一天只有一排。 */
async function verifyWaterAndCopy(app, board) {
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('viewport').scrollTop = 0");
  const note = await board.eval('window.doubearTown.add({x:60,y:40})');
  const selector = noteSelector(note.id);
  await typeNote(board, note.id, '复制这张');
  await pressEnter(board);
  await typeKeys(board, '[]第一件');
  await pressEnter(board);
  await pressEnter(board);
  await pressKey(board, 'Tab', 'Tab', 9);
  await typeKeys(board, '- 收着的要点');
  // 先收起，复制里也要有收起的那行
  await board.eval(`(() => { const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[1];
    const b = p.getBoundingClientRect(); p.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: b.right - 8, clientY: b.top + 10 })); })()`);
  await waitFor('要点收起', () => board.eval(`document.querySelectorAll(${expr(selector + ' p.tucked')}).length === 1`));
  await board.eval(`document.querySelector(${expr(selector)}).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  await board.eval(`document.querySelector(${expr(selector + ' .tools .more')}).click()`);
  await board.eval(`document.querySelector(${expr(selector + ' .more-menu [data-menu-icon="copySignAdd"]')}).click()`);
  const sign = expr(selector + ' .copy-sign');
  await waitFor('添加复制签', () => board.eval(`document.querySelector(${sign})?.getClientRects().length === 1`));
  assert.equal(await app.main.eval('globalThis.seg1.clipboard()'), '', '添加复制签不会直接复制');
  await board.eval(`document.querySelector(${sign}).click()`);
  const copied = await waitFor('复制进剪贴板', async () => {
    const text = await app.main.eval('globalThis.seg1.clipboard()');
    return text.startsWith('复制这张') ? text : null;
  });
  assert.equal(copied, '复制这张\n☐ 第一件\n　　○ 收着的要点', '复制含收起的要点，☐ 和缩进照原样');
  await board.eval(`window.doubearTown.remove(${expr(note.id)})`);
  console.log('PASS 「⋯」添加复制签，点签复制整张贴的纯文本，收起的要点也在');

  // 日期在顶栏左边；顶栏下面左边是二级抽屉，右边是常驻文具
  const layout = await board.eval(`(() => {
    const day = document.getElementById('townDay'), drawer = document.getElementById('drawer'), kit = document.getElementById('kit');
    const d = drawer.getBoundingClientRect(), k = kit.getBoundingClientRect(), bar = document.getElementById('bar').getBoundingClientRect();
    return { dayInBar: !!day.closest('#bar'), drawerBelowBar: d.top >= bar.bottom - 2, drawerLeftOfKit: d.right < k.left, sameRow: Math.abs(d.bottom - k.bottom) < 24 };
  })()`);
  assert.deepEqual(layout, { dayInBar: true, drawerBelowBar: true, drawerLeftOfKit: true, sameRow: true }, '日期在顶栏；抽屉在左下、文具在右下');
  // 二级抽屉：点拉手托出一排，从里面拿出喝水一排（键盘回车 = 放在默认位置）
  assert.equal(await board.eval("document.getElementById('toolShelf').hidden"), true, '不点就看不见');
  await board.eval("document.getElementById('drawerPull').click()");
  assert.equal(await board.eval("document.getElementById('toolShelf').hidden"), false);
  await shot(board, 'water-0-drawer.png');
  await board.eval("document.getElementById('shelfWater').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  const water = await waitFor('拿出喝水一排', async () => {
    const current = await noteState(board);
    return current.items.find(row => row.color === '#cfe8f4' && row.day === current.today);
  });
  const waterSel = noteSelector(water.id);
  await waitFor('一排 10 个虚线瓶', () => board.eval(`document.querySelectorAll(${expr(waterSel + ' .bottle')}).length === 10 && !document.querySelector(${expr(waterSel + ' .bottle.is-full')})`));
  const bottleAt = index => board.eval(`(() => { const b = document.querySelectorAll(${expr(waterSel + ' .bottle')})[${index}].getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  const click = async ({ x, y }) => {
    await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const sipAt = () => board.eval(`(() => { const b = document.querySelector(${expr(waterSel + ' .sip')}).getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  await click(await bottleAt(7));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await board.eval(`document.querySelectorAll(${expr(waterSel + ' .bottle.is-full')}).length`), 0, '点空瓶不算喝');
  await click(await sipAt());
  await waitFor('点抱着瓶子的手：按顺序灌满第一瓶', () => board.eval(`document.querySelectorAll(${expr(waterSel + ' .bottle')})[0].classList.contains('is-full')`));
  await click(await sipAt());
  await waitFor('再喝一瓶：0.4L', () => board.eval(`document.querySelector(${expr(waterSel + ' .drink-sum')}).textContent === '0.4L'`));
  const body = (await noteState(board)).items.find(row => row.id === water.id).body;
  assert.match(body, /^\d{2}:\d{2}\n\d{2}:\d{2}$/, '正文只存每瓶的时间');
  // 真的存进了主机（0.2.2 检核时按 v2 交出去被主机拒收，只留在本机）
  const saved = await waitFor('喝水记录存进主机', async () => {
    const day = await app.main.eval('globalThis.seg1.request("/api/notes/day")');
    const row = day?.notes?.find(note => note.noteId === water.id);
    return row?.body === body ? row : null;
  });
  assert.equal(saved.formatVersion, 1, '喝水一排按纯文本存');
  // 按住瓶子拖一段：挪位置，不算喝。假光标放在小镇窗口里，免得被当成拖到桌面。
  const from = await bottleAt(3);
  const home = await app.main.eval("globalThis.seg1.bounds('town.html')");
  await app.main.eval(`globalThis.seg1.cursor = {x:${home.x + from.x + 60}, y:${home.y + from.y + 30}}`);
  await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  for (const step of [10, 30, 60]) await board.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + step, y: from.y + step / 2, button: 'left', buttons: 1 });
  await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + 60, y: from.y + 30, button: 'left', clickCount: 1 });
  await waitFor('整条都能拖：挪了位置', async () => (await noteState(board)).items.find(row => row.id === water.id).x !== water.x);
  assert.equal((await noteState(board)).items.find(row => row.id === water.id).body, body, '拖动不算喝');
  await click(await bottleAt(0));
  await waitFor('点喝过的瓶子：浮出几点喝的', () => board.eval(`/^\\d{2}:\\d{2}$/.test(document.querySelector(${expr(waterSel + ' .drink-time')})?.textContent || '')`));
  await shot(board, 'water-1-row.png');
  // 一天只有一排
  await board.eval("document.getElementById('drawerPull').click()");
  await board.eval("document.getElementById('shelfWater').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await noteState(board)).items.filter(row => row.color === '#cfe8f4' && !row.deleted).length, 1, '已经有一排就不再拿新的');
  await board.eval(`window.doubearTown.remove(${expr(water.id)})`);
  console.log('PASS 日期在顶栏、抽屉在左下：拿出喝水一排，点抱着瓶子的手喝一瓶、存进主机，点喝过的看时间，整条能拖，一天只有一排');

  // 0.2.3 咖啡一排：先只有一个虚线杯，喝一杯长出下一个；总结「约 100mg」，杯旁攒起两颗咖啡豆；按 v1 存进主机
  await board.eval("document.getElementById('drawerPull').click()");
  await board.eval("document.getElementById('shelfCoffee').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  const coffee = await waitFor('拿出咖啡一排', async () => {
    const current = await noteState(board);
    return current.items.find(row => row.color === '#e6d3bf' && row.day === current.today);
  });
  const coffeeSel = noteSelector(coffee.id);
  await waitFor('先只有一个虚线杯', () => board.eval(`document.querySelectorAll(${expr(coffeeSel + ' .bottle')}).length === 1`));
  await click(await board.eval(`(() => { const b = document.querySelector(${expr(coffeeSel + ' .sip')}).getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`));
  await waitFor('喝一杯咖啡：约 100mg，长出下一个虚线杯，杯旁两颗豆子', () => board.eval(`(() => { const n = document.querySelector(${expr(coffeeSel)});
    return n.querySelector('.drink-sum').textContent === '约 100mg' && n.querySelectorAll('.bottle').length === 2 && n.querySelectorAll('.drink-pile.is-bean i').length === 2; })()`));
  const coffeeBody = (await noteState(board)).items.find(row => row.id === coffee.id).body;
  const coffeeSaved = await waitFor('咖啡记录存进主机', async () => {
    const day = await app.main.eval('globalThis.seg1.request("/api/notes/day")');
    const row = day?.notes?.find(note => note.noteId === coffee.id);
    return row?.body === coffeeBody ? row : null;
  });
  assert.equal(coffeeSaved.formatVersion, 1, '咖啡一排按纯文本存');
  // 有了饮品记录，抽屉里多出统计纸；拖出来是一张方格纸，四种放在一起比：今天叠成一堆
  await board.eval("document.getElementById('drawerPull').click()");
  await waitFor('统计纸出现在抽屉里', () => board.eval("!document.getElementById('shelfStats').hidden"));
  await board.eval("document.getElementById('shelfStats').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  await waitFor('统计纸：今天咖啡叠成一堆（一杯），底下写约 100mg', () => board.eval(`(() => {
    if (document.getElementById('drinkSheet').hidden) return false;
    const heaps = [...document.querySelectorAll('#sheetChart .sheet-heap')];
    return heaps.length === 1 && heaps[0].querySelectorAll('.heap-pile svg').length === 1 && heaps[0].textContent.includes('约 100mg 咖啡因');
  })()`));
  await board.eval("document.querySelector('#drinkSheet [data-range=month]').click()");
  await waitFor('本月：也是叠成一堆', () => board.eval("document.querySelectorAll('#sheetChart .sheet-heap').length >= 1"));
  await board.eval("document.querySelector('#drinkSheet [data-range=year]').click()");
  await waitFor('今年：咖啡一行，12 根统计条和全年总数', () => board.eval(`(() => {
    const rows = [...document.querySelectorAll('#sheetChart .year-row:not(.year-months)')];
    return rows.length >= 1 && rows.every(row => row.querySelectorAll('.year-bar').length === 12 && /全年\\s*\\d/.test(row.querySelector('b').textContent));
  })()`));
  await shot(board, 'drink-2-sheet.png');
  await board.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor('Esc 放回去', () => board.eval("document.getElementById('drinkSheet').hidden"));
  await board.eval(`window.doubearTown.remove(${expr(coffee.id)})`);
  console.log('PASS 咖啡一排：喝一杯长一杯、约 100mg 和两颗豆子、存进主机；有了记录抽屉里出现统计纸，今天、本月叠成堆，今年是统计条');
}

/**
 * 知识库一段（0.3 主线）：今天的贴里给一行打星 → 抽屉第三排拖出知识库图标，知识库窗口只开一扇 →
 * 「现在就理」（模拟模型）→ 左边有标签、右边有那一条 → 点「原文」小镇翻回那天、选中原件 → 那颗星盖上邮戳 → 小熊头收回。
 */
async function verifyKb(app, board) {
  // 隔离主机的「星标整理 · 入库」配成模拟。主机每次调用都重读设置，开着也能改；只动这份临时资料。
  // （先存一次接口时会把各个调用都写成空模型，「第一次出现照抄每日整理」就不再起作用，所以入库单独配。）
  const { saveGateway, saveCallModel } = await import('../services/doubear/src/settings.ts');
  const serviceRoot = join(root, 'service');
  await saveGateway(serviceRoot, { provider: 'mock' });
  await saveCallModel(serviceRoot, 'kb-ingest', { model: 'mock' });

  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('viewport').scrollTop = 0");
  const note = await board.eval('window.doubearTown.add({x:60,y:40})');
  const selector = noteSelector(note.id);
  await typeNote(board, note.id, '今天读了一章');
  await pressEnter(board);
  await board.send('Input.insertText', { text: '番茄钟要配休息 #读书' });
  await lineAction(board, selector, 1, 'star');
  const starred = await waitFor('打星的那一行存进主机', async () => {
    const day = await app.main.eval("globalThis.seg1.request('/api/notes/day')");
    const row = day?.notes?.find(item => item.noteId === note.id);
    if (!row || row.formatVersion !== 2) return null;
    const body = JSON.parse(row.body);
    const key = body.marks?.star?.['1'];
    return body.text === '今天读了一章\n番茄钟要配休息 #读书' && typeof key === 'string' && !body.marks.star['0'] ? { key } : null;
  });
  const marker = `${selector} .marker--star[data-key="${starred.key}"]`;
  assert.ok(await board.eval(`!!document.querySelector(${expr(marker)})`), '打了星的那一行行首有一颗星');
  assert.ok(!(await noteState(board)).kbSent.includes(starred.key), '还没寄，星上没有邮戳');
  console.log('PASS 格式纸条里给一行打星，星的编号存进主机');

  // 抽屉第三排：按住知识库图标真的拖出来，松手处开知识库窗口。
  // 抽屉动画开启时，窗口会携带 paperStart 查询参数。
  const kbTarget = ({ url }) => url.startsWith('file:') && new URL(url).pathname.endsWith('/kb.html');
  assert.equal((await targets(app.port)).filter(kbTarget).length, 0, '开始时没有知识库窗口');
  await board.eval("document.getElementById('drawerPull').click()");
  await waitFor('抽屉里有知识库图标', () => board.eval(`(() => { const kbIcon = document.getElementById('shelfKb');
    return !document.getElementById('toolShelf').hidden && !kbIcon.hidden && kbIcon.getClientRects().length > 0; })()`));
  const kbIcon = await board.eval(`(() => { const r = document.getElementById('shelfKb').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...kbIcon, button: 'left', buttons: 1, clickCount: 1 });
  for (const step of [10, 40, 80, 120, 160]) {
    await board.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: kbIcon.x + step, y: kbIcon.y + step, button: 'left', buttons: 1 });
  }
  await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: kbIcon.x + 160, y: kbIcon.y + 160, button: 'left', clickCount: 1 });
  const kb = await target(app.port, '拖出知识库图标打开知识库窗口', kbTarget);
  await waitFor('知识库窗口就绪', () => kb.eval("document.readyState === 'complete' && !!window.doubearKb"));
  // 再从同一条通道开一次：还是那一扇。
  await board.eval('window.doubearTown.openKb({ x: 100, y: 120 })');
  await sleep(500);
  assert.equal((await targets(app.port)).filter(kbTarget).length, 1, '知识库窗口只开一扇');
  console.log('PASS 从抽屉第三排拖出知识库，再开还是同一扇');

  // 「现在就理」：有一处没寄才出现；点了以后左边长出标签，右边是那一条。
  await waitFor('「现在就理 · 1」出现', () => kb.eval(`(() => { const now = document.getElementById('kbNow');
    return !now.hidden && now.textContent.trim() === '现在就理 · 1'; })()`));
  const kbCursors = await kb.eval(`['.kb-bar', '.kb-bar .brand-mark', '#kbNow', '#kbClose'].map(s => getComputedStyle(document.querySelector(s)).cursor)`);
  assert.match(kbCursors[0], /cursor-pinch-open\.png|grab/);
  assert.match(kbCursors[1], /cursor-pinch-open\.png|grab/);
  assert.deepEqual(kbCursors.slice(2), ['pointer', 'pointer'], '知识库顶栏可抓，两个按钮仍是点击手势');
  await kb.eval("document.getElementById('kbNow').click()");
  const page = await waitFor('理好了：左边有标签，右边有那一条', () => kb.eval(`(() => {
    const tags = [...document.querySelectorAll('#kbTags .kb-tagrow:not(.is-untagged) .kb-tape')].map(t => t.firstChild.textContent);
    const items = [...document.querySelectorAll('#kbPage .kb-item .kb-text')].map(t => t.textContent);
    return tags.length && items.length ? { tags, items, now: !document.getElementById('kbNow').hidden } : null;
  })()`), 20_000);
  assert.deepEqual(page.tags, ['读书'], `模拟模型按 # 写法归到「读书」：${JSON.stringify(page)}`);
  assert.equal(page.items.length, 1);
  assert.ok(page.items[0].includes('番茄钟要配休息') && !page.items[0].includes('今天读了一章'), `只寄打了星的那一行：${JSON.stringify(page)}`);
  assert.equal(page.now, false, '都寄了，「现在就理」藏起来');
  const tagCursors = await kb.eval(`['.kb-tagrow:not(.is-untagged) .kb-tape', '.kb-item .kb-text'].map(s => getComputedStyle(document.querySelector(s)).cursor)`);
  assert.match(tagCursors[0], /cursor-pinch-open\.png|grab/);
  assert.equal(tagCursors[1], 'text', '可合并的标签显示抓手，正文保持文字光标');
  console.log('PASS 「现在就理」用模拟模型寄进知识库：左边「读书」，右边那一条，按钮藏起');

  // 「原文」：小镇先翻到昨天，点了以后翻回那天、选中原件。
  const today = (await noteState(board)).today;
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  await board.eval(`window.doubearTown.view(${expr(yesterday)})`);
  // 主进程已换日时，画板可能还在显示今天。等原件从画板上退场，再从知识库找回。
  await waitFor('小镇先翻到昨天', async () => (await noteState(board))?.viewDate === yesterday
    && await board.eval(`document.body.classList.contains('is-history') && !document.querySelector(${expr(selector)})`));
  await kb.eval(`document.querySelector('#kbPage .kb-item button[aria-label="回到原文"]').click()`);
  await waitFor('小镇翻回那天、选中原件', async () => (await noteState(board))?.viewDate === today
    && await board.eval(`document.querySelector(${expr(selector)})?.classList.contains('is-selected')`));
  assert.ok(await app.main.eval("globalThis.seg1.visible('town.html')"), '小镇窗口在前面');
  console.log('PASS 点那一条的「原文」：小镇翻到那天，原件选中');

  // 寄到了：那颗星盖上邮戳。
  await waitFor('那颗星盖上邮戳', async () => (await noteState(board)).kbSent.includes(starred.key)
    && await board.eval(`getComputedStyle(document.querySelector(${expr(marker)})).backgroundImage.includes('postmark.svg')`));
  await shot(board, 'kb-1-postmark.png');
  console.log('PASS 寄到的星盖上邮戳');

  // 小熊头收回知识库窗口。
  await kb.eval("document.getElementById('kbClose').click()");
  await waitFor('知识库窗口收回', async () => (await targets(app.port)).every(entry => !kbTarget(entry)));
  kb.close();
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval(`window.doubearTown.remove(${expr(note.id)})`);
  await waitFor('测试贴已移走', async () => !(await noteState(board)).items.some(row => row.id === note.id));
  console.log('PASS 知识库窗口的小熊头收回窗口');
}

/** 一个键一个键地敲（带字的键会触发真实的 insertText 输入）。 */
async function typeKeys(page, text) {
  for (const ch of text) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
  }
}
/** 不带字的键（退格、Tab、Esc）：rawKeyDown 才会走浏览器自己的编辑动作，比如退格删字。 */
async function pressKey(page, key, code = key, vk = 0, modifiers = 0) {
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
}

// 同一张贴混排正文、表格和流程。用真实输入事件和隔离主机回读，粘贴不触碰系统剪贴板。
async function verifyPaperBlocks(app, board) {
  await app.main.eval('globalThis.seg1.focusBoard()');
  const note = await board.eval('window.doubearTown.add({x:60,y:40})');
  const selector = noteSelector(note.id);
  const values = css => board.eval(`[...document.querySelectorAll(${expr(selector + ' ' + css)})].map(f => f.value)`);
  await typeNote(board, note.id, '日记里的表格');
  await pressEnter(board);
  await typeKeys(board, '/bg');
  await pressEnter(board);
  await board.send('Input.insertText', { text: '事项' });
  await pressKey(board, 'Tab', 'Tab', 9);
  await board.send('Input.insertText', { text: '进度' });
  await pressEnter(board);
  await board.send('Input.insertText', { text: '已完成' });
  assert.deepEqual(await values('.paper-table textarea'), ['事项', '进度', '', '', '已完成', '', '', '', '']);
  await pressKey(board, 'Escape', 'Escape', 27);
  await typeKeys(board, '/flow');
  await pressEnter(board);
  await board.send('Input.insertText', { text: '审核' });
  await pressKey(board, 'Tab', 'Tab', 9);
  await board.send('Input.insertText', { text: '通过' });
  await pressEnter(board);
  await board.send('Input.insertText', { text: '修改' });
  assert.deepEqual(await values('.paper-node textarea'), ['审核', '通过', '修改']);
  await pressKey(board, 'Escape', 'Escape', 27);
  await board.eval(`(() => {
    const data = new DataTransfer();
    data.setData('text/plain', '起点|条件|终点\\n---|---|---\\n出门|下雨|带伞\\n接着写字');
    document.querySelector(${expr(selector + ' .editor')}).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  assert.deepEqual(await values('.paper-condition'), ['', '', '下雨']);
  await lineAction(board, selector, 4, 'star');
  await waitFor('主机收到图表和原文正确行号上的星', async () => {
    const day = await app.main.eval("globalThis.seg1.request('/api/notes/day')");
    const row = day?.notes?.find(item => item.noteId === note.id);
    if (row?.formatVersion !== 2) return false;
    const { text, marks } = JSON.parse(row.body);
    return text.includes('已完成') && text.includes('通过') && text.includes('下雨')
      && marks.star?.[text.split('\n').indexOf('接着写字')];
  });
  await board.eval(`window.doubearTown.remove(${expr(note.id)})`);
  console.log('PASS 贴内表格和流程图，切格、同级分支、粘贴、星标行号与隔离主机保存');
}

/** 格式纸条：行首「/」摊开、按字筛、回车套上；行首写法；勾选项的要点手动收起、记住、「⋯」里只看清单；右键同一张纸条。 */
async function verifyFormatSlip(app, board) {
  await app.main.eval('globalThis.seg1.focusBoard()');
  await board.eval("document.getElementById('viewport').scrollTop = 0");
  const note = await board.eval('window.doubearTown.add({x:60,y:40})');
  const selector = noteSelector(note.id);
  await typeNote(board, note.id, '清单');
  const lines = () => board.eval(`[...document.querySelectorAll(${expr(selector + ' p[data-line]')})].map(p => ({
    check: p.dataset.check ?? null, mark: p.dataset.mark ?? null, head: p.dataset.head ?? null, indent: Number(p.dataset.indent ?? 0),
    fold: p.dataset.fold ?? null, foldable: p.classList.contains('foldable'), tucked: p.classList.contains('tucked'), text: p.textContent }))`);
  const slip = () => board.eval(`(() => { const m = document.getElementById('lineMenu');
    return { open: !m.hidden, mode: m.dataset.mode ?? null,
      items: [...m.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.textContent + (b.classList.contains('is-active') ? '*' : '')) }; })()`);

  // 句中的「/」只是字
  await typeKeys(board, '/');
  assert.equal((await slip()).open, false, '句中的「/」不摊开纸条');
  await pressKey(board, 'Backspace', 'Backspace', 8);
  // 行首「/」摊开纸条，没有马克笔
  await pressEnter(board);
  await typeKeys(board, '/');
  const opened = await slip();
  assert.equal(opened.mode, 'slash');
  assert.deepEqual(opened.items, ['勾选*', '序号', '要点', '设为标题', '贴一条胶带', '插入表格', '插入流程图', '请熊搬进知识库'], '行首纸条：没有画重点，第一项先挑着，最后是请熊搬进知识库（打星，0.3；改名 11-25）');
  await shot(board, 'format-1-slash.png');
  await typeKeys(board, 'gx');
  assert.deepEqual((await slip()).items, ['勾选*'], '「/gx」只剩勾选');
  await pressEnter(board);
  assert.equal((await slip()).open, false);
  await typeKeys(board, '第一件');
  let rows = await lines();
  assert.deepEqual([rows[1].check, rows[1].text], ['0', '第一件'], '回车套上勾选框，「/gx」擦掉');

  // 行首写法：空方框回车变普通行 → Tab → 「- 」变要点
  await pressEnter(board);
  await pressEnter(board);
  await pressKey(board, 'Tab', 'Tab', 9);
  await typeKeys(board, '- 要点一');
  await pressEnter(board);
  await typeKeys(board, '要点二');
  await pressEnter(board);
  await pressEnter(board);
  await typeKeys(board, '[]第二件');
  rows = await lines();
  assert.deepEqual(rows.slice(0, 5).map(r => [r.check, r.mark, r.indent, r.text.replace(/^[•○■]/, '')]), [
    [null, null, 0, '清单'], ['0', null, 0, '第一件'], [null, 'ul', 1, '要点一'], [null, 'ul', 1, '要点二'], ['0', null, 0, '第二件'],
  ], '「- 」变要点、「[]」不用空格直接变勾选框');
  assert.deepEqual(rows.map(r => r.foldable), [false, true, false, false, false, false], '只有带要点的勾选行能收');
  // 「#22」没有空格，原样留着
  await pressEnter(board);
  await pressEnter(board);
  await typeKeys(board, '#22');
  assert.deepEqual((await lines()).at(-2), { check: null, mark: null, head: null, indent: 0, fold: null, foldable: false, tucked: false, text: '#22' }, '「#22」不变标题');
  await pressKey(board, 'Backspace', 'Backspace', 8); await pressKey(board, 'Backspace', 'Backspace', 8); await pressKey(board, 'Backspace', 'Backspace', 8);
  await pressKey(board, 'Backspace', 'Backspace', 8);
  console.log('PASS 行首「/」摊开格式纸条、按字筛、回车套上；行首「- 」「[]」直接变格式，「#22」不变');

  // 点行尾小折角：要点塞进去，记进 marks.fold；再点抽出来
  const corner = await board.eval(`(() => { const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[1]; const b = p.getBoundingClientRect();
    return { x: Math.round(b.right - 9), y: Math.round(b.top + 12) }; })()`);
  const click = async ({ x, y }) => {
    await board.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await board.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await board.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  await click(corner);
  await waitFor('要点塞进第一件底下', async () => (await lines()).filter(r => r.tucked).length === 2);
  await waitFor('收起记进正文', async () => {
    const row = (await noteState(board)).items.find(item => item.id === note.id);
    return JSON.parse(row.body).marks.fold?.join() === '1';
  });
  await shot(board, 'format-2-folded.png');
  await click(corner);
  await waitFor('点折角抽出来', async () => (await lines()).every(r => !r.tucked));
  await waitFor('摊开后正文不再带 fold', async () => !('fold' in JSON.parse((await noteState(board)).items.find(item => item.id === note.id).body).marks));
  console.log('PASS 勾选项行尾小折角：点一下收起要点并记住，再点抽出来');

  // 「⋯」里只看清单 / 全部摊开
  await board.eval(`document.querySelector(${expr(selector)}).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  const moreLabels = () => board.eval(`(() => { document.querySelector(${expr(selector + ' .tools .more')}).click();
    return [...document.querySelectorAll(${expr(selector + ' .more-menu .menu-item span')})].map(s => s.textContent); })()`);
  assert.ok((await moreLabels()).includes('只看清单'), '「⋯」里有只看清单');
  await board.eval(`[...document.querySelectorAll(${expr(selector + ' .more-menu .menu-item')})].find(b => b.textContent.includes('只看清单')).click()`);
  await waitFor('只看清单：要点都收起', async () => (await lines()).filter(r => r.tucked).length === 2);
  assert.ok((await moreLabels()).includes('全部摊开'), '都收着时是全部摊开');
  await board.eval(`[...document.querySelectorAll(${expr(selector + ' .more-menu .menu-item')})].find(b => b.textContent.includes('全部摊开')).click()`);
  await waitFor('全部摊开', async () => (await lines()).every(r => !r.tucked));
  console.log('PASS 「⋯」里只看清单 / 全部摊开');

  // 右键：同一张纸条，带马克笔；已有勾选框的行写「去掉勾选」
  await board.eval(`(() => { const p = document.querySelectorAll(${expr(selector + ' p[data-line]')})[1]; const b = p.getBoundingClientRect();
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 40, clientY: b.top + 8 })); })()`);
  const context = await slip();
  assert.equal(context.mode, 'context');
  // 没完成的方框行多一项「急急急」（11-25）。
  assert.deepEqual(context.items, ['请熊搬进知识库', '去掉勾选', '急急急', '序号', '要点', '设为标题', '画重点', '取消重点', '贴一条胶带', '插入表格', '插入流程图']);
  await shot(board, 'format-3-context.png');
  await pressKey(board, 'Escape', 'Escape', 27);
  await board.eval("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  await board.eval(`window.doubearTown.remove(${expr(note.id)})`);
  console.log('PASS 右键是同一张格式纸条，带画重点，已有的格式写「去掉…」');

  // 末尾那行空白：空着时右键不摊；在里面打了字（新贴的第二行常是这样写出来的）就照常能右键（用户 11-24 黑盒发现）。
  const fresh = await board.eval('window.doubearTown.add({x:60,y:60})');
  const freshSel = noteSelector(fresh.id);
  await typeNote(board, fresh.id, '第一行');
  const rightClickTail = () => board.eval(`(() => {
    const m = document.getElementById('lineMenu'); if (m) m.hidden = true;
    const p = document.querySelector(${expr(freshSel + ' p[data-line="tail"]')}); const b = p.getBoundingClientRect();
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 8 }));
    return !document.getElementById('lineMenu').hidden;
  })()`);
  assert.equal(await rightClickTail(), false, '末尾空白行空着时不摊纸条');
  await board.eval(`(() => { const p = document.querySelector(${expr(freshSel + ' p[data-line="tail"]')});
    p.closest('.editor').focus(); getSelection().collapse(p, 0); })()`);
  await board.send('Input.insertText', { text: '第二行写在末尾空白里' });
  assert.equal(await rightClickTail(), true, '末尾那行打了字，右键能摊开格式纸条');
  await pressKey(board, 'Escape', 'Escape', 27);
  await board.eval("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  // 快捷键走画重点，同一段能再按一次取消，撤销后能找回重点。
  const firstLine = `${freshSel} .editor p[data-line="0"]`;
  await board.eval(`(() => {
    const p = document.querySelector(${expr(firstLine)});
    p.closest('.editor').focus();
    getSelection().selectAllChildren(p);
  })()`);
  const highlight = () => board.eval(`document.querySelector(${expr(firstLine + ' mark.hl')})?.textContent ?? ''`);
  await pressKey(board, 'b', 'KeyB', 66, 2);
  assert.equal(await highlight(), '第一行', 'Ctrl+B 给选区画重点');
  await pressKey(board, 'b', 'KeyB', 66, 2);
  assert.equal(await highlight(), '', '再按一次 Ctrl+B 取消重点');
  await pressKey(board, 'z', 'KeyZ', 90, 2);
  assert.equal(await highlight(), '第一行', '一次 Ctrl+Z 撤销上次格式操作');
  console.log('PASS Ctrl+B 画重点和取消重点，Ctrl+Z 撤销');
  await board.eval(`window.doubearTown.remove(${expr(fresh.id)})`);
  console.log('PASS 在末尾空白行里写的字，右键照常摊开格式纸条');
}

