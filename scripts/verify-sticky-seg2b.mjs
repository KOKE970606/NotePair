// 2B 联调：贴内两张图 + 末尾文字 + 画板独立相纸，拖出、回收、重开。
// 隔离服务与资料；通过应用拖拽 IPC 与模拟屏幕光标验证真实浮窗。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = resolve(import.meta.dirname, '..');
const root = await mkdtemp(join(tmpdir(), 'doubear-seg2b-'));
const profile = join(root, 'profile');
const fixture = join(root, 'entry');
const name = 'seg2b-test';
const password = 'seg2b-local-password';
const children = [];
const connections = new Set();
const require = createRequire(import.meta.url);
const { LocalNoteStore } = require('../desktop/notes-m2.cjs');

async function waitFor(label, read, timeout = 15_000) {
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
      this.ws.addEventListener('error', (error) => { clearTimeout(timer); reject(error); }, { once: true });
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
const boardTarget = ({ url }) => url.includes('sticky-prototype.html') && !url.includes('note=');
const floatTarget = ({ url }) => url.includes('sticky-prototype.html?note=');
const expr = JSON.stringify;
const noteState = (page) => page.eval('window.stickyM1?.get()');
const workApi = (page, path) => page.eval(`fetch(${expr(path)}).then(r => r.ok ? r.json() : null)`);
const noteSelector = (id) => `.note[data-id="${id}"]`;

/** 1×1 与 2×2 PNG：两张各自合规、互不相同。 */
const PNG_A = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const PNG_B = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000001749444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082', 'hex');

async function typeNote(page, id, content) {
  const selector = `${noteSelector(id)} .editor`;
  await waitFor(`贴纸编辑器就绪：${id}`, () => page.eval(`(() => {
    const editor = document.querySelector(${expr(selector)});
    if (editor?.contentEditable !== 'true') return false;
    editor.focus();
    const line = editor.querySelector('p[data-line]') || editor;
    const range = document.createRange();
    range.selectNodeContents(line);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return true;
  })()`));
  await page.send('Input.insertText', { text: content });
}

async function startElectron() {
  const [port, inspector] = await Promise.all([freePort(), freePort()]);
  const child = launch(require('../desktop/node_modules/electron'), [
    fixture, '--sticky-m1-test', `--remote-debugging-port=${port}`, `--inspect=127.0.0.1:${inspector}`,
  ], { env: { ...process.env, DOUBEAR_SERVER_URL: base, DOUBEAR_TEST_USER_DATA: profile } });
  const [pet, main] = await Promise.all([
    target(port, '桌宠', ({ url }) => url.endsWith('/pet.html')),
    target(inspector, '测试主进程', () => true),
  ]);
  await waitFor('桌宠页面就绪', () => pet.eval("document.readyState === 'complete' && !!document.getElementById('pet') && !!window.doubear"));
  return { child, port, pet, main };
}

async function openMenu({ main, pet }, label) {
  await pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))");
  await waitFor(`桌宠菜单 ${label}`, () => main.eval(`globalThis.seg1.click(${expr(label)})`));
}

async function drag({ main }, page, id) {
  const source = await main.eval("globalThis.seg1.bounds('sticky-prototype.html')");
  assert.ok(source, '拖拽来源窗口仍存在');
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + 80},y:${source.y + 120}}`);
  await page.eval(`window.stickyM1.dragStart({id:${expr(id)},x:20,y:14})`);
  await main.eval(`globalThis.seg1.cursor = {x:${source.x + source.width + 36},y:${source.y + 125}}`);
  return () => page.eval('window.stickyM1.dragEnd()');
}

/** 把图片交给页面：构造一个真实的 File 走拖入/粘贴路径。 */
async function dropImage(page, selector, base64, index, paste = false) {
  await page.eval(`(async () => {
    const binary = atob(${expr(base64)});
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], 'shot-${index}.png', { type: 'image/png' });
    const target = document.querySelector(${expr(selector)});
    const dt = new DataTransfer();
    dt.items.add(file);
    const event = ${paste}
      ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
      : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    target.dispatchEvent(event);
  })()`);
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
async function startService() {
  const child = launch(process.execPath, ['src/server.ts'], {
    cwd: join(repo, 'services', 'doubear'),
    env: { ...process.env, DOUBEAR_ROOT: join(root, 'service'), DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: '600000' },
  });
  await waitFor('隔离服务启动', async () => (await fetch(`${base}/api/auth/status`)).ok);
  return child;
}

try {
  console.log(`隔离资料 ${root}`);
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'doubear-seg2b-test', main: 'entry.cjs' }));
  await writeFile(join(fixture, 'entry.cjs'), `
    const { app, BrowserWindow, Menu, screen } = require('electron');
    let menu;
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function (...args) { menu = this; };
    const findWindow = file => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/' + file));
    globalThis.seg1 = {
      bounds: file => findWindow(file)?.getBounds(),
      visible: file => findWindow(file)?.isVisible(),
      click: label => {
        const item = menu?.items.find(item => item.label === label);
        if (!item) return false;
        menu = null; item.click({}); return true;
      },
    };
    app.whenReady().then(() => {
      const getCursor = screen.getCursorScreenPoint.bind(screen);
      screen.getCursorScreenPoint = () => globalThis.seg1.cursor ?? getCursor();
    });
    require(${expr(join(repo, 'desktop', 'main.cjs'))});
  `);

  let service = await startService();
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }),
  });
  assert.equal(response.status, 200);
  const { user } = await response.json();
  let app = await startElectron();
  await app.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  const diary = await target(app.port, '旧日记登录页', ({ url }) => url.startsWith(base));
  await waitFor('登录表单可用', () => diary.eval("document.body.dataset.state === 'logged_out'"));
  await diary.eval(`document.getElementById('authName').value = ${expr(name)};
    document.getElementById('authPw').value = ${expr(password)};
    document.getElementById('authForm').requestSubmit();`);
  await waitFor('同源登录状态确认账号 ID', async () => (await workApi(diary, '/api/auth/status'))?.user?.id === user.id);

  await openMenu(app, '便利贴（正式文字版）');
  const board = await target(app.port, '正式贴纸窗口', boardTarget);
  await waitFor('正式窗口取得编辑权限', async () => (await noteState(board))?.editable);

  // 建一张贴，写末尾文字。
  await board.eval("document.getElementById('add').click()");
  const item = await waitFor('建一张正式贴', async () => (await noteState(board))?.items.find(({ kind }) => kind === 'note'));
  const noteId = item.id;
  await typeNote(board, noteId, '两张图之后的末尾文字');
  await waitFor('末尾文字已落主机', async () => {
    const notes = (await workApi(diary, '/api/notes/day'))?.notes || [];
    return notes.some((n) => n.noteId === noteId && plainBody(n.body).includes('末尾文字'));
  });
  console.log('PASS 正式贴与末尾文字写入主机');

  // 贴内放两张图。
  await dropImage(board, `${noteSelector(noteId)} .editor`, PNG_A.toString('base64'), 1);
  await waitFor('贴内第一张图已暂存', async () => {
    const note = (await noteState(board))?.items.find(row => row.id === noteId);
    return note?.body && JSON.parse(note.body).images?.length === 1;
  });
  await dropImage(board, `${noteSelector(noteId)} .editor`, PNG_B.toString('base64'), 2, true);

  const withImages = await waitFor('贴内两张图写入 v2 正文', async () => {
    const notes = (await workApi(diary, '/api/notes/day'))?.notes || [];
    const note = notes.find((n) => n.noteId === noteId);
    if (!note) return null;
    const parsed = JSON.parse(note.body);
    if (parsed.version !== 2 || parsed.images.length !== 2) return null;
    if (!parsed.text.includes('末尾文字')) return null;
    return parsed;
  });
  assert.equal(withImages.images.length, 2, '同贴两张图都在');
  console.log('PASS 同贴两张图与末尾文字一起保存在 v2 正文');

  // 画板放一张独立相纸。
  await dropImage(board, '#board', PNG_A.toString('base64'), 3);
  const independent = await waitFor('画板出现独立相纸', async () => {
    const assets = (await workApi(diary, '/api/notes/day'))?.assets || [];
    return assets.find((a) => a.noteId === null) || null;
  });
  await waitFor('独立相纸有显示原图', () =>
    board.eval(`!!document.querySelector('.note.photo img, .photo img')`));
  console.log('PASS 画板独立相纸使用正式资源');

  // 拖出、继续写、回收。
  const release = await drag(app, board, noteId);
  const floating = await target(app.port, '桌面浮窗', (entry) => floatTarget(entry) && entry.url.endsWith(noteId));
  await release();
  await waitFor('浮窗可写', () => floating.eval(`document.querySelector(${expr(noteSelector(noteId) + ' .editor')})?.contentEditable === 'true'`));
  await waitFor('浮窗里两张图仍在', () => floating.eval(`document.querySelectorAll('.note-photos img[data-asset-id]').length === 2`));
  await typeNote(floating, noteId, '，拖出后补充');
  await waitFor('浮窗补充写回同一 ID', async () => {
    const notes = (await workApi(diary, '/api/notes/day'))?.notes || [];
    const note = notes.find((n) => n.noteId === noteId);
    return note && plainBody(note.body).includes('拖出后补充');
  });
  await floating.eval("document.querySelector('.recycle').click()");
  await waitFor('回收后框内保留同一贴', async () =>
    (await noteState(board))?.items.some((i) => i.id === noteId && i.body.includes('拖出后补充')));
  await waitFor('回收后框内仍显示两张图', () => board.eval(`document.querySelectorAll('.note-photos img[data-asset-id]').length === 2`));
  console.log('PASS 拖出、浮窗补充、回收后同 ID 与两张图保持');

  // 断开主机后再收一张相纸，连同两张贴内图一起离线重开。
  service.kill();
  await waitFor('隔离主机停止', () => !running(service));
  await board.eval(`window.stickyM1.patch({id:${expr(independent.assetId)}, x:190, y:84, width:300, height:320, rot:15, labelText:'离线相纸'})`);
  await waitFor('断网修改独立相纸立即显示', async () =>
    (await noteState(board))?.items.some(row => row.id === independent.assetId && row.placement?.labelText === '离线相纸'));
  await dropImage(board, '#board', PNG_B.toString('base64'), 4);
  const offlinePhoto = await waitFor('断网收下新相纸并从本机显示', async () =>
    (await noteState(board))?.items.find(row => row.kind === 'photo' && row.id !== independent.assetId && row.src));
  await openMenu(app, '关闭');
  app.main.close();
  await waitFor('上一实例正常退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
  app = await startElectron();
  await app.pet.eval("document.getElementById('pet').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  const reopened = await target(app.port, '重开后的正式窗口', boardTarget);
  const after = await waitFor('重开后贴与图恢复', async () => {
    const state = await noteState(reopened);
    if (!state?.editable) return null;
    const note = state.items.find((i) => i.id === noteId);
    if (!note || !note.body.includes('拖出后补充')) return null;
    return state;
  });
  const expectedIds = withImages.images.map(({ assetId }) => assetId).sort();
  await waitFor('重开后同一贴的两张原图均重画', () =>
    reopened.eval(`(() => {
      const images = [...document.querySelectorAll(${expr(noteSelector(noteId) + ' .note-photos img[data-asset-id]')})];
      return images.every(img => img.complete && img.naturalWidth > 0)
        && JSON.stringify(images.map(img => img.dataset.assetId).sort()) === ${expr(JSON.stringify(expectedIds))};
    })()`));
  const expectedPhotos = [independent.assetId, offlinePhoto.id].sort();
  await waitFor('重开后两张独立相纸仍在且贴内图不会出现在画板', () =>
    reopened.eval(`(() => {
      const photos = [...document.querySelectorAll('.note.photo')];
      return photos.every(node => node.querySelector('.photo-image')?.naturalWidth > 0)
        && JSON.stringify(photos.map(node => node.dataset.id).sort()) === ${expr(JSON.stringify(expectedPhotos))};
    })()`));
  const restoredPhoto = (await noteState(reopened)).items.find(row => row.id === independent.assetId);
  assert.deepEqual(
    [restoredPhoto.x, restoredPhoto.y, restoredPhoto.width, restoredPhoto.height, restoredPhoto.placement.rot, restoredPhoto.placement.labelText],
    [190, 84, 300, 320, 15, '离线相纸'],
  );
  assert.deepEqual(after.detached, [], '重开不恢复桌面浮窗');
  console.log('PASS 离线退出重开：同 ID、末尾文字、两张贴内原图与独立相纸都在');

  service = await startService();
  await openMenu(app, '日记工作区');
  const afterDiary = await target(app.port, '恢复联网后的日记窗口', ({ url }) => url.startsWith(base));
  await waitFor('恢复联网后原会话取得同账号', async () => (await workApi(afterDiary, '/api/auth/status'))?.user?.id === user.id);
  await waitFor('离线新相纸自动补传且仅出现一次', async () => {
    const day = await workApi(afterDiary, '/api/notes/day');
    return day?.assets?.filter(asset => asset.assetId === offlinePhoto.id && asset.noteId === null).length === 1
      && day.assets.some(asset => asset.assetId === independent.assetId && asset.placement.x === 190 && asset.placement.rot === 15 && asset.placement.labelText === '离线相纸');
  });
  await openMenu(app, '便利贴（正式文字版）');
  console.log('PASS 离线收下的独立相纸联网后按原 ID 自动补传');

  const photoSelector = noteSelector(independent.assetId);
  await reopened.eval(`(() => {
    const photo = document.querySelector(${expr(photoSelector)});
    [...photo.querySelectorAll('button')].find(button => button.textContent === '原图').click();
  })()`);
  await waitFor('相纸打开已解码的原图', () => reopened.eval("document.getElementById('originalPhoto').open && document.querySelector('#originalPhoto img').naturalWidth > 0"));
  await reopened.eval("document.getElementById('originalPhoto').close()");
  await reopened.eval(`document.querySelector(${expr(photoSelector + ' .delete')}).click()`);
  // 删除改为撕掉：先留一堆纸屑可撤销，记录此时仍在；点纸屑能拼回，再撕一次并等撤销时间过去才真正删除。
  await waitFor('撕掉后出现可撤销的纸屑', () => reopened.eval("!!document.querySelector('.tear-pile:not(.is-leaving)')"));
  assert.ok((await noteState(reopened)).items.some(row => row.id === independent.assetId));
  await reopened.eval("document.querySelector('.tear-pile').click()");
  await waitFor('点纸屑拼回相纸', () => reopened.eval(`!document.querySelector('.tear-pile') && !document.querySelector(${expr(photoSelector)}).classList.contains('is-torn')`));
  await reopened.eval(`document.querySelector(${expr(photoSelector + ' .delete')}).click()`);
  await waitFor('删除独立相纸后画板隐藏', async () => (await noteState(reopened))?.items.every(row => row.id !== independent.assetId));
  await reopened.eval("document.getElementById('restorePhoto').click()");
  await waitFor('撤销删除保留同一相纸 ID 和摆放', async () =>
    (await noteState(reopened))?.items.some(row => row.id === independent.assetId && row.placement.labelText === '离线相纸'));
  console.log('PASS 原图查看、软删除与同 ID 撤销');

  await reopened.eval(`(() => {
    const photo = document.querySelector(${expr(photoSelector)});
    for (const handle of ['resize-x', 'resize-y']) {
      photo.querySelector('.' + handle).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    }
    [...photo.querySelectorAll('button')].find(button => button.textContent === '相纸').click();
    const dialog = document.getElementById('photoSettings');
    for (const [key, value] of [['frame', 'terracotta-tape'], ['tapeLayout', 'top-right'], ['tapeCount', '2'], ['rot', '41']]) {
      const field = dialog.querySelector('[name="' + key + '"]');
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    dialog.close();
  })()`);
  await waitFor('相纸控件保存同 ID 的尺寸、胶带和角度', async () => {
    const day = await workApi(afterDiary, '/api/notes/day');
    const p = day?.assets?.find(asset => asset.assetId === independent.assetId)?.placement;
    return p?.width === 308 && p.height === 328 && p.rot === 41 && p.frame === 'terracotta-tape'
      && p.tapeLayout === 'top-right' && p.tapeCount === 2 && p.labelText === '离线相纸';
  });
  console.log('PASS 相纸单轴缩放、角度和双胶带沿用同一资源保存');

  // 写盘失败保护（R2）在这一段同样成立。
  const dir = new LocalNoteStore(profile, base).userDir(user.id);
  await rename(dir, `${dir}-available`);
  try {
    await writeFile(dir, '阻止测试资料目录写入');
    await typeNote(reopened, noteId, '写盘失败时保留这一稿');
    await waitFor('界面报告本机暂存失败', async () => (await noteState(reopened))?.error.includes('本机暂存失败'));
    // 本机写失败：编辑现场必须保留，且界面明确标为未暂存；不能伪装成已保存。
    const stateNow = await noteState(reopened);
    const noteNow = stateNow.items.find((i) => i.id === noteId);
    assert.ok(noteNow, '这张贴仍在窗口里');
    assert.ok(noteNow.body.includes('写盘失败时保留这一稿'), '本机编辑现场必须保留');
    assert.equal(noteNow.status, 'unsaved', '界面要明确显示本机暂存失败');
    // 收起与退出必须被阻止，不能销毁唯一现场。
    await reopened.eval("document.getElementById('hide').click()");
    await openMenu(app, '关闭');
    await sleep(500);
    assert.ok(running(app.child), '写盘失败时不能退出');
    assert.ok(await app.main.eval("globalThis.seg1.visible('sticky-prototype.html')"), '写盘失败时不能收起窗口');
    console.log('PASS R2 写盘失败：编辑现场保留、状态为未暂存且不能收起');
  } finally {
    await unlink(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rename(`${dir}-available`, dir);
  }
  await openMenu(app, '关闭');
  app.main.close();
  await waitFor('恢复本机落盘后测试实例正常退出', () => !running(app.child));
  assert.equal(app.child.exitCode, 0);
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

function plainBody(body) {
  try {
    const parsed = JSON.parse(body);
    return parsed && parsed.version === 2 ? parsed.text : body;
  } catch {
    return body;
  }
}
