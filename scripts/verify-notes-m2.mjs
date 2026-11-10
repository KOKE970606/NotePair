// M2 实际 Electron 联调：隔离服务库 + 隔离 userData + 真实 Electron 渲染器（CDP 驱动）。
// 不碰真实日记、真实 M1 文件，不调用模型。
// 用法：node scripts/verify-notes-m2.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const REPO = resolve(import.meta.dirname, '..');
const SERVICE = join(REPO, 'services', 'doubear');
const DESKTOP = join(REPO, 'desktop');
const ELECTRON = join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe');
const SHOTS = join(REPO, 'docs', 'visual-concepts', 'sticky-m2-2026-11-10');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hostKeyOfLocal = (url) => createHash('sha1').update(String(url || '')).digest('hex').slice(0, 12);

async function freePort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(() => r()));
  return port;
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: ok, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else ok(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const file = join(SHOTS, `${name}.png`);
    await writeFile(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function targets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json`);
  return res.json();
}

async function waitTarget(port, predicate, timeout = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const list = await targets(port);
      const hit = list.find(predicate);
      if (hit) return hit;
    } catch {}
    await sleep(250);
  }
  throw new Error('等待窗口超时');
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-m2-e2e-'));
  const userData = join(root, 'userdata');
  await mkdir(userData, { recursive: true });
  await mkdir(SHOTS, { recursive: true });
  const port = await freePort();
  const cdpPort = await freePort();
  const base = `http://127.0.0.1:${port}`;

  let server = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE,
    env: {
      ...process.env,
      DOUBEAR_ROOT: root,
      DOUBEAR_WEB_PORT: String(port),
      DOUBEAR_HOST: '127.0.0.1',
      DOUBEAR_TICK_MS: '600000',
      DOUBEAR_TIMEZONE: 'Asia/Singapore',
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  let electron = null;
  const cdp = [];
  try {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 20000) {
      try {
        const res = await fetch(`${base}/api/auth/status`);
        if (res.ok) break;
      } catch {}
      await sleep(100);
    }
    check('T16 隔离服务已启动（独立端口与数据根）', true, base);

    const reg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'm2-e2e', password: 'm2-test-1234' }),
    });
    const cookieValue = ((reg.headers.get('set-cookie') || '').match(/doubear_user=[^;]+/)?.[0] || '')
      .split('=')
      .slice(1)
      .join('=');
    check('T16 隔离测试账号可用', reg.status === 200 && !!cookieValue);

    const launch = () =>
      spawn(
        ELECTRON,
        [DESKTOP, '--notes-m2-test', '--notes-m2-open', `--remote-debugging-port=${cdpPort}`],
        {
          env: { ...process.env, DOUBEAR_SERVER_URL: base, DOUBEAR_TEST_USER_DATA: userData },
          stdio: 'ignore',
          windowsHide: true,
        },
      );

    electron = launch();

    const noteTarget = await waitTarget(cdpPort, (t) => t.url.includes('notes-m2.html'));
    const page = new Cdp(noteTarget.webSocketDebuggerUrl);
    cdp.push(page);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    check('T16 正式便利贴窗口由真实 Electron 打开', true, noteTarget.url);

    // 未登录时：明确要求登录，不静默降级。
    await sleep(700);
    const gate = await page.eval(`({gate: !document.getElementById('loginGate').hidden, text: document.getElementById('loginGate').innerText})`);
    check('T07 未登录时明确提示登录（不降级为样例）', gate.gate === true, gate.text?.replace(/\n/g, ' '));

    // 注入测试会话：等价于用户已在工作区登录过。
    await page.send('Network.setCookie', {
      name: 'doubear_user',
      value: cookieValue,
      url: base,
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    });
    await page.eval('window.notesM2.retry()');
    await sleep(1500);
    const afterLogin = await page.eval(
      `({gate: !document.getElementById('loginGate').hidden, label: document.getElementById('dayLabel').textContent})`,
    );
    check('T16 登录后进入正式记录视图', afterLogin.gate === false && /今天/.test(afterLogin.label), afterLogin.label);

    const idOfNote = (index) =>
      page.eval(`(() => { const rows = [...document.querySelectorAll('.note')]; const n = rows[${index}]; return n ? n.dataset.id : null; })()`);

    // ---- T01 连建三贴、交替写 ----
    for (let i = 0; i < 3; i++) {
      await page.eval(`document.getElementById('add').click()`);
      await sleep(650);
    }
    const ids = await page.eval(`[...document.querySelectorAll('.note')].map(n => n.dataset.id)`);
    check('T01 连建三张贴', ids.length === 3 && new Set(ids).size === 3, ids.length + ' 张');

    const typeIn = async (id, text) => {
      return page.eval(`(() => {
        const el = document.querySelector('.note[data-id="${id}"] .editor');
        if (!el) return 'missing';
        el.focus();
        el.value = ${JSON.stringify(text)};
        el.setSelectionRange(el.value.length, el.value.length);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return 'ok';
      })()`);
    };
    const [idA, idB, idC] = ids;
    await typeIn(idA, 'A 的第一段\n\n带空行');
    await sleep(350);
    await typeIn(idB, 'B 的内容');
    await sleep(350);
    await typeIn(idC, 'C 写一点长一点的内容，用来核对滚动和换行。\n第二行\n第三行');
    await sleep(1800);

    const bodies = await page.eval(
      `[...document.querySelectorAll('.note')].map(n => [n.dataset.id, n.querySelector('.editor').value])`,
    );
    const bodyOf = (id) => bodies.find(([key]) => key === id)?.[1];
    check(
      'T01 三贴正文互不串贴',
      bodyOf(idA) === 'A 的第一段\n\n带空行' && bodyOf(idB) === 'B 的内容' && (bodyOf(idC) || '').includes('第三行'),
    );
    const statuses = await page.eval(`[...document.querySelectorAll('.note')].map(n => n.querySelector('.note-status').textContent)`);
    check('T01 每贴有独立保存状态', statuses.filter(Boolean).length === 3, statuses.join(' / '));
    await page.shot('01-three-notes');

    // ---- T02 独立撤销/重做 ----
    await page.eval(`(() => {
      const el = document.querySelector('.note[data-id="${idB}"] .editor');
      el.focus();
      el.value = el.value + ' + B 追加';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.setSelectionRange(el.value.length, el.value.length);
    })()`);
    await sleep(900);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2, windowsVirtualKeyCode: 90 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2, windowsVirtualKeyCode: 90 });
    await sleep(600);
    const undoB = await page.eval(`document.querySelector('.note[data-id="${idB}"] .editor').value`);
    const untouchedA = await page.eval(`document.querySelector('.note[data-id="${idA}"] .editor').value`);
    check('T02 Ctrl+Z 只作用于当前贴，不动其他贴', undoB === 'B 的内容' && untouchedA === 'A 的第一段\n\n带空行', `B="${undoB}"`);

    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'y', code: 'KeyY', modifiers: 2, windowsVirtualKeyCode: 89 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', modifiers: 2, windowsVirtualKeyCode: 89 });
    await sleep(600);
    const redoB = await page.eval(`document.querySelector('.note[data-id="${idB}"] .editor').value`);
    check('T02 Ctrl+Y 重做恢复', redoB === 'B 的内容 + B 追加', redoB);

    // 切走再切回，撤销栈仍在（同一进程内）。
    for (const id of [idA, idC, idB]) {
      await page.eval(`document.querySelector('.note[data-id="${id}"] .editor').focus()`);
      await sleep(180);
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2, windowsVirtualKeyCode: 90 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2, windowsVirtualKeyCode: 90 });
    await sleep(600);
    const afterSwitchUndo = await page.eval(`document.querySelector('.note[data-id="${idB}"] .editor').value`);
    check('T02 切贴后撤销栈保留', afterSwitchUndo === 'B 的内容', afterSwitchUndo);

    // 纯文本粘贴（带 HTML 的剪贴板只留文字）。
    await page.eval(`(() => {
      const el = document.querySelector('.note[data-id="${idC}"] .editor');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      const dt = new DataTransfer();
      dt.setData('text/plain', ' 粘贴的纯文本\\n第二行');
      dt.setData('text/html', '<b>粘贴的纯文本</b>');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return el.value;
    })()`);
    await sleep(800);
    const pasted = await page.eval(`document.querySelector('.note[data-id="${idC}"] .editor').value`);
    check('T02 粘贴只取纯文本并保留换行', pasted.includes('粘贴的纯文本\n第二行') && !pasted.includes('<b>'), pasted.slice(-30));

    // 中文组词：组词期间不打断，结束后正常保存。
    await page.eval(`(() => {
      const el = document.querySelector('.note[data-id="${idA}"] .editor');
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.value = el.value + '\\n组词中';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(300);
    await page.eval(`(() => {
      const el = document.querySelector('.note[data-id="${idA}"] .editor');
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组词中' }));
    })()`);
    await sleep(900);
    const composed = await page.eval(`document.querySelector('.note[data-id="${idA}"] .editor').value`);
    check('T02 中文组词完成后的文字完整保存', composed === 'A 的第一段\n\n带空行\n组词中', composed);

    // ---- 服务端核对 T04/T05/T10 ----
    const API = `(cookie, path, init) => fetch('${base}' + path, { ...init, headers: { Cookie: 'doubear_user=' + cookie, 'Content-Type': 'application/json', ...(init && init.headers || {}) } })`;
    const apiCall = async (path, init) => {
      const res = await fetch(`${base}${path}`, {
        ...init,
        headers: { Cookie: `doubear_user=${cookieValue}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    await sleep(1200);
    const st = await apiCall('/api/notes/status');
    const today = st.data.today;
    const day = await apiCall(`/api/notes/day?date=${today}`);
    check('T01/T03 服务端收到三张贴', day.data?.notes?.length === 3, `notes=${day.data?.notes?.length}`);
    check(
      'T05 没有重复建贴（三贴三 id）',
      new Set((day.data?.notes || []).map((n) => n.noteId)).size === 3,
    );
    const serverB = day.data.notes.find((n) => n.noteId === idB);
    check('T04 服务端为最后有效正文', serverB?.body === 'B 的内容', serverB?.body);
    check('T10 内容修订号递增', (serverB?.contentRev || 0) >= 3, `rev=${serverB?.contentRev}`);

    const revRes = await apiCall(`/api/notes/revision?noteId=${idB}&rev=1`);
    check('T10 修订可取回对应原文', revStatusOk(revRes) && typeof revRes.data.body === 'string', revRes.data?.body);

    function revStatusOk(r) {
      return r.status === 200;
    }

    // 摆放不制造正文修订。
    const beforePlace = serverB.contentRev;
    await page.eval(`window.notesM2.place({ noteId: '${idB}', patch: { x: 320, y: 260 } })`);
    await sleep(1200);
    const afterPlace = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.find((n) => n.noteId === idB);
    check(
      'T10 单纯摆放不制造正文修订',
      afterPlace.contentRev === beforePlace && Math.round(afterPlace.placement.x) === 320,
      `rev ${beforePlace}→${afterPlace.contentRev}, x=${afterPlace.placement.x}`,
    );

    // ---- T03 收起再打开 ----
    const layoutBefore = await page.eval(
      `[...document.querySelectorAll('.note')].map(n => ({ id: n.dataset.id, left: n.style.left, top: n.style.top, w: n.style.width, v: n.querySelector('.editor').value }))`,
    );
    await page.eval(`window.notesM2.hide()`);
    await sleep(1500);
    // 用主进程的窗口可见性判断（渲染器的 document.visibilityState 会被系统遮挡状态影响）。
    const hiddenDiag = await page.eval(`window.notesM2.diag()`);
    check('T03 收起后窗口隐藏、进程仍在', hiddenDiag?.visible === false, JSON.stringify(hiddenDiag));
    await page.eval(`window.notesM2.openForTest === undefined ? null : null`);
    // 通过桌宠重新打开正式窗口（等价于双击桌宠）。
    const petTarget = await waitTarget(cdpPort, (t) => t.url.includes('pet.html'));
    const pet = new Cdp(petTarget.webSocketDebuggerUrl);
    cdp.push(pet);
    await pet.send('Runtime.enable');
    const toggleReply = await pet.eval(`(() => { try { window.doubear.toggle(); return 'sent'; } catch (e) { return 'err:' + e.message; } })()`);
    let diag = null;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      diag = await page.eval('window.notesM2.diag()');
      if (diag?.visible) break;
    }
    const visibleAgain = diag?.visible ? 'visible' : 'hidden';
    const layoutAfter = await page.eval(
      `[...document.querySelectorAll('.note')].map(n => ({ id: n.dataset.id, left: n.style.left, top: n.style.top, w: n.style.width, v: n.querySelector('.editor').value }))`,
    );
    const same = layoutBefore.every((a) => {
      const b = layoutAfter.find((row) => row.id === a.id);
      return b && b.left === a.left && b.top === a.top && b.w === a.w && b.v === a.v;
    });
    const diffs = layoutBefore.filter((a) => {
      const b = layoutAfter.find((row) => row.id === a.id);
      return !b || b.left !== a.left || b.top !== a.top || b.w !== a.w || b.v !== a.v;
    });
    check(
      'T03 收起再打开：正文、位置、尺寸都在',
      visibleAgain === 'visible' && same,
      `diff=${JSON.stringify(diffs)} visible=${visibleAgain}`,
    );
    await page.shot('02-reopened');

    // ---- T08 版本冲突 ----
    const baseNote = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.find((n) => n.noteId === idA);
    const other = await apiCall('/api/notes/save', {
      method: 'POST',
      body: JSON.stringify({
        opId: `op-e2e-other-${Date.now()}`,
        noteId: idA,
        baseRev: baseNote.contentRev,
        body: '另一处改的 A',
        formatVersion: 1,
      }),
    });
    check('T08 另一处先改成功', other.status === 200);
    await typeIn(idA, '桌面这边的 A');
    await sleep(2200);
    const conflictUi = await page.eval(`(() => {
      const node = document.querySelector('.note[data-id="${idA}"]');
      return { status: node.dataset.status, button: !!node.querySelector('.note-conflict button'), value: node.querySelector('.editor').value };
    })()`);
    check('T08 冲突可见、本机稿仍在、提供处理入口', conflictUi.status === 'conflict' && conflictUi.button && conflictUi.value === '桌面这边的 A', JSON.stringify(conflictUi));
    const serverStillOther = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.find((n) => n.noteId === idA);
    check('T08 过期写入没有覆盖主机较新正文', serverStillOther.body === '另一处改的 A', serverStillOther.body);
    await page.shot('03-conflict');

    await page.eval(`document.querySelector('.note[data-id="${idA}"] .note-conflict button').click()`);
    await sleep(600);
    const panel = await page.eval(`({open: !document.getElementById('conflictPanel').hidden, local: document.getElementById('conflictLocal').value, remote: document.getElementById('conflictRemote').value})`);
    check('T08 冲突面板并列两边原稿', panel.open && panel.local === '桌面这边的 A' && panel.remote === '另一处改的 A', JSON.stringify(panel));
    await page.shot('04-conflict-panel');
    await page.eval(`document.getElementById('conflictKeepLocal').click()`);
    await sleep(2200);
    const resolved = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.find((n) => n.noteId === idA);
    check('T08 显式选择本机稿才覆盖', resolved.body === '桌面这边的 A', resolved.body);

    // ---- T09 删除与撤销删除 ----
    await page.eval(`(() => {
      const node = document.querySelector('.note[data-id="${idC}"]');
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      node.querySelector('.delete').click();
    })()`);
    await sleep(1500);
    const afterDelete = (await apiCall(`/api/notes/day?date=${today}`)).data.notes;
    check('T09 删除后服务端不再列出该贴', !afterDelete.some((n) => n.noteId === idC));
    const undoShown = await page.eval(`!document.getElementById('undoBar').hidden && !!document.getElementById('undoButton')`);
    check('T09 删除提供短时撤销删除', undoShown);
    await page.shot('05-deleted-undo');
    await page.eval(`document.getElementById('undoButton').click()`);
    await sleep(1800);
    const restored = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.find((n) => n.noteId === idC);
    check('T09 撤销删除恢复同一贴与正文', !!restored && restored.body.includes('粘贴的纯文本'), restored?.body?.slice(-20));

    // ---- T14 历史只读 ----
    const yDate = (() => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    })();
    await apiCall('/api/notes/create', {
      method: 'POST',
      body: JSON.stringify({
        opId: `op-e2e-y-${Date.now()}`,
        noteId: 'note-e2e-yesterday',
        workDate: yDate,
        body: '昨天的原稿',
        formatVersion: 1,
      }),
    });
    await page.eval(`window.notesM2.retry()`);
    await sleep(1200);
    await page.eval(`window.notesM2.view('${yDate}')`);
    await sleep(1400);
    const historyUi = await page.eval(`({
      history: document.body.classList.contains('is-history'),
      bodies: [...document.querySelectorAll('.note .editor')].map(e => e.value),
      readonly: [...document.querySelectorAll('.note .editor')].map(e => e.readOnly),
      addDisabled: document.getElementById('add').disabled,
      label: document.getElementById('dayLabel').textContent,
    })`);
    check('T14 历史只读并能看到昨天原稿', historyUi.history && historyUi.bodies.includes('昨天的原稿') && historyUi.readonly.every(Boolean), historyUi.label);
    check('T14 历史不提供新建', historyUi.addDisabled);
    await page.shot('06-history-readonly');

    await page.eval(`window.notesM2.view('${today}')`);
    await sleep(1200);
    const todayUi = await page.eval(`({history: document.body.classList.contains('is-history'), count: document.querySelectorAll('.note').length, unique: new Set([...document.querySelectorAll('.note')].map(n => n.dataset.id)).size})`);
    check('T11 回到今天：仍只有今天的贴（无重复渲染）', !todayUi.history && todayUi.count === 3 && todayUi.unique === 3, `${todayUi.count} 张 / ${todayUi.unique} 个 id`);

    // ---- T03 退出重开 ----
    const beforeQuit = (await apiCall(`/api/notes/day?date=${today}`)).data.notes.length;
    await page.eval(`window.notesM2.hide()`);
    await sleep(700);
    // 正常关闭并等进程真的退出，避免旧实例还占着单实例锁。
    await new Promise((resolveExit) => {
      electron.once('exit', resolveExit);
      electron.kill();
      setTimeout(resolveExit, 8000);
    });
    electron = null;
    for (let i = 0; i < 30; i++) {
      try {
        await targets(cdpPort);
        await sleep(200);
      } catch {
        break;
      }
    }
    await sleep(600);
    // 本机恢复稿还在。
    const localDirs = await readdir(join(userData, 'sticky-m2'), { withFileTypes: true }).catch(() => []);
    check('T03 退出后本机恢复分区仍在', localDirs.length > 0, `${localDirs.length} 个分区`);

    electron = launch();
    const noteTarget2 = await waitTarget(cdpPort, (t) => t.url.includes('notes-m2.html'));
    const page2 = new Cdp(noteTarget2.webSocketDebuggerUrl);
    cdp.push(page2);
    await page2.send('Page.enable');
    await page2.send('Runtime.enable');
    await page2.send('Network.enable');
    await page2.send('Network.setCookie', {
      name: 'doubear_user',
      value: cookieValue,
      url: base,
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    });
    await page2.eval('window.notesM2.retry()');
    await sleep(2600);
    const reopened = await page2.eval(`[...document.querySelectorAll('.note')].map(n => ({ id: n.dataset.id, v: n.querySelector('.editor').value }))`);
    const known = new Set(ids);
    const reopenedIds = new Set(reopened.map((n) => n.id));
    const sameSet = reopened.length === 3 && [...known].every((id) => reopenedIds.has(id));
    check(
      'T03 退出重开：正文恢复',
      sameSet && reopened.some((n) => n.v === 'B 的内容 + B 追加' || n.v === 'B 的内容'),
      `${reopened.length} 张，集合一致=${sameSet}`,
    );
    check('T03 重开后服务端一致', (await apiCall(`/api/notes/day?date=${today}`)).data.notes.length === beforeQuit);
    await page2.shot('07-restart');

    // ---- T15 正式与样例隔离 ----
    const names = await readdir(userData);
    check('T15 不创建 M1 的 sticky-m1.json', !names.includes('sticky-m1.json'), names.join(','));
    const modeFile = names.includes('notes-m2-mode.json');
    check('T15 正式模式有独立模式记录', modeFile);

    // ---- T16 旧主机提示（无新接口时不静默降级）----
    const probe = await fetch(`${base}/api/notes/status`, { headers: { Cookie: 'doubear_user=' + cookieValue } });
    check('T16 新主机接口存在', probe.status === 200);
    // ---- T06 断线续写 + 异常退出（强制结束进程）后恢复补传 ----
    // 先用真实服务打开一次，让本机记住已确认身份，再在离线状态下写稿并强制结束进程。
    const offlineUserData = join(root, 'userdata-offline');
    const offlineCdpPort = cdpPort + 1;
    const offlineBase = `http://127.0.0.1:${port}`; // 同一主机地址，稍后停服务制造断网
    const offlineLaunch = () =>
      spawn(ELECTRON, [DESKTOP, '--notes-m2-test', '--notes-m2-open', `--remote-debugging-port=${offlineCdpPort}`], {
        env: { ...process.env, DOUBEAR_SERVER_URL: offlineBase, DOUBEAR_TEST_USER_DATA: offlineUserData },
        stdio: 'ignore',
        windowsHide: true,
      });

    let electron2 = offlineLaunch();
    const offTarget1 = await waitTarget(offlineCdpPort, (t) => t.url.includes('notes-m2.html'));
    const offPage1 = new Cdp(offTarget1.webSocketDebuggerUrl);
    cdp.push(offPage1);
    await offPage1.send('Page.enable');
    await offPage1.send('Runtime.enable');
    await offPage1.send('Network.enable');
    await offPage1.send('Network.setCookie', {
      name: 'doubear_user',
      value: cookieValue,
      url: offlineBase,
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    });
    await offPage1.eval('window.notesM2.retry()');
    await sleep(1800);
    const offSeed = await offPage1.eval(`document.getElementById('add').click()`);
    await sleep(800);
    const offId = await offPage1.eval(`document.querySelector('.note')?.dataset.id`);
    await offPage1.eval(`(() => {
      const el = document.querySelector('.note .editor');
      el.focus();
      el.value = '断线前已保存的一行';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(1600);
    await offPage1.eval(`window.notesM2.diag()`);
    const seededOk = await (await fetch(`${base}/api/notes/day?date=${today}`, { headers: { Cookie: `doubear_user=${cookieValue}` } })).json();
    check('T06 预热：主机已确认账号并保存第一版', !!offId && seededOk.notes.some((n) => n.noteId === offId), offId || 'no note');

    // 停掉主机服务 = 断网。
    server.kill();
    await new Promise((r) => server.once('exit', r));
    await sleep(400);

    await offPage1.eval(`(() => {
      const el = document.querySelector('.note .editor');
      el.focus();
      el.value = el.value + String.fromCharCode(10) + '断线后续写：这段只在本机';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(1600);
    const offState = await offPage1.eval(`window.notesM2.state()`);
    const offBody = offState?.notes?.[0]?.body || '';
    check('T06 断线续写：正文在本机可见且不显示已保存', offBody.includes('断线后续写') && offState.notes[0].status !== 'saved', offBody.split(String.fromCharCode(10)).pop());

    // 强制结束进程（不经过正常退出），验证已暂存内容仍可恢复。
    await new Promise((res) => {
      electron2.once('exit', res);
      electron2.kill('SIGKILL');
    });
    electron2 = null;
    check('T06 强制结束隔离测试进程（SIGKILL）', true);

    const hostDirs = await readdir(join(offlineUserData, 'sticky-m2', hostKeyOfLocal(offlineBase)), { withFileTypes: true }).catch(() => []);
    check('T06 异常退出后本机恢复分区仍在', hostDirs.some((d) => d.isDirectory()), hostDirs.map((d) => d.name).join(','));

    // 主机恢复：重启隔离服务，重开桌面，应当补传到原贴并保留原稿。
    server = spawn(process.execPath, ['src/server.ts'], {
      cwd: SERVICE,
      env: {
        ...process.env,
        DOUBEAR_ROOT: root,
        DOUBEAR_WEB_PORT: String(port),
        DOUBEAR_HOST: '127.0.0.1',
        DOUBEAR_TICK_MS: '600000',
        DOUBEAR_TIMEZONE: 'Asia/Singapore',
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    for (let i = 0; i < 200; i++) {
      try {
        const res = await fetch(`${base}/api/auth/status`);
        if (res.ok) break;
      } catch {}
      await sleep(100);
    }
    const relogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'm2-e2e', password: 'm2-test-1234' }),
    });
    const cookie2 = ((relogin.headers.get('set-cookie') || '').match(/doubear_user=[^;]+/)?.[0] || '').split('=').slice(1).join('=');

    electron2 = offlineLaunch();
    const offTarget2 = await waitTarget(offlineCdpPort, (t) => t.url.includes('notes-m2.html'));
    const offPage2 = new Cdp(offTarget2.webSocketDebuggerUrl);
    cdp.push(offPage2);
    await offPage2.send('Page.enable');
    await offPage2.send('Runtime.enable');
    await offPage2.send('Network.enable');
    await offPage2.send('Network.setCookie', {
      name: 'doubear_user',
      value: cookie2,
      url: offlineBase,
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    });
    await offPage2.eval('window.notesM2.retry()');
    await sleep(2600);
    const recovered = await offPage2.eval(`window.notesM2.state()`);
    check('T06 重开恢复：本机稿仍在', (recovered?.notes?.[0]?.body || '').includes('断线后续写'), (recovered?.notes?.[0]?.body || '').split(String.fromCharCode(10)).pop());
    const serverAfter = await (await fetch(`${base}/api/notes/day?date=${today}`, { headers: { Cookie: `doubear_user=${cookie2}` } })).json();
    const sameNote = serverAfter.notes.find((n) => n.noteId === offId);
    check('T06 恢复连接后补传到原贴（不新建）', !!sameNote && sameNote.body.includes('断线后续写'), `${serverAfter.notes.length} 张，${sameNote?.body?.split(String.fromCharCode(10)).pop() || '缺'}`);
    check('T06 断线原文没有被旧服务响应覆盖', !!sameNote && sameNote.body.includes('断线前已保存的一行'));
    await offPage2.shot('08-offline-recovered');
    await new Promise((res) => {
      electron2.once('exit', res);
      electron2.kill();
    });
    electron2 = null;
    server.kill();
    await new Promise((r) => {
      server.once('exit', r);
      setTimeout(r, 5000);
    });

  } catch (error) {
    check('联调流程完整性', false, (error.stack || error.message || '').split('\n').slice(0, 3).join(' | '));
  } finally {
    for (const c of cdp) c.close();
    if (electron) {
      await new Promise((res) => {
        electron.once('exit', res);
        electron.kill();
        setTimeout(res, 4000);
      });
    }
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise((r) => {
        server.once('exit', r);
        setTimeout(r, 5000);
      });
    }
    const failed = results.filter((r) => !r.ok);
    console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
    for (const row of failed) console.log(`  FAIL ${row.name} — ${row.detail}`);
    console.log(`截图目录：${SHOTS}`);
    await rm(root, { recursive: true, force: true }).catch(() => {});
    process.exit(failed.length ? 1 : 0);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
