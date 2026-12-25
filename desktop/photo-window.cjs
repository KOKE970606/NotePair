'use strict';
const path = require('node:path');
const { openDrawerWindow, frontDrawerWindow } = require('./fx-layer.cjs');
const { defaultPhotoText } = require('./photo-words.js');
const { validCaption, matchesCaption } = require('./photo-caption.cjs');

// 照片墙只共享登录账号，不跟随小镇收回或切换日期。窗口一次只拿到一页的原图权限。
function createPhotoWall({ BrowserWindow, ipcMain, screen, store, fx, dialog, options, attachGuards, watchFront, dragWindow, saveOriginal, getHome, photoText = defaultPhotoText }) {
  const word = (key, params) => photoText('photoNative.' + key, params);
  const deleteButtons = () => [word('cancel'), word('delete')];
  const clean = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 160);
  let current = null, returning = null, confirming = false;
  const refused = { status: 403, data: {} };
  const alive = session => session && session === current && !session.win.isDestroyed() && store.photoOwner() === session.owner;
  function caller(event) {
    if (alive(current) && !current.win.flyingHome && event.sender === current.win.webContents && event.senderFrame === event.sender.mainFrame) return current;
    return null;
  }
  // 退出、换号、权限失效必须立即销毁，不拍照，也不把迟到的落点反馈带给下一扇窗。
  function close() {
    returning = null;
    const session = current;
    current = null;
    if (session && !session.win.isDestroyed()) session.win.destroy();
  }
  // 只在页面确认没有待存备注后飞回。实窗留到动画层画出第一帧，收尾超时由 fx.fly 统一处理。
  async function flyHome(session) {
    const { win, owner } = session;
    win.flyingHome = true;
    returning = session;
    let timer;
    try {
      if (!store.snapshot().accountEditable || !fx?.fly || !win.isVisible() || win.isMinimized?.()) return;
      const target = getHome();
      if (!target) return;
      const rect = win.getContentBounds();
      const capture = await Promise.race([
        win.webContents.capturePage(),
        new Promise(resolve => { timer = setTimeout(resolve, 850); }),
      ]);
      clearTimeout(timer);
      if (!capture || !alive(session) || !store.snapshot().accountEditable || !win.isVisible() || win.isMinimized?.()) return;
      const image = capture.toDataURL();
      if (!image.startsWith('data:image/')) return;
      const flight = fx.fly({ rect, to: target.to, color: '#fffdf8', image, drawerReturn: true });
      await Promise.all([flight.shown.then(() => {
        if (current === session) win.destroy();
      }), flight.arrived]);
      if (returning === session && store.photoOwner() === owner && store.snapshot().accountEditable) target.arrived();
    } catch {
      // 截图或动画层不可用时照常关窗。此处不记录相片或窗口内容。
    } finally {
      clearTimeout(timer);
      if (returning === session) returning = null;
      if (current === session) close();
    }
  }
  function sync(state) {
    if (returning && (!state.accountEditable || store.photoOwner() !== returning.owner)) close();
    if (!current) return;
    if (!alive(current) || !state.accountEditable) { close(); return; }
    if (current.win.flyingHome) return;
    // 不随每一次挪贴重读整墙。日期变化、相纸增减、批注和上传落盘才通知。
    const key = JSON.stringify([state.viewDate, state.today, state.sketchPhotoKey,
      state.items.filter(i => i.kind === 'photo').map(i => [i.id, i.rowVersion, i.dirty])]);
    if (current.key !== key) {
      current.key = key;
      current.win.webContents.send('photos:changed');
    }
  }
  function open(at) {
    if (returning || (current && !alive(current))) close();
    const owner = store.photoOwner?.();
    if (!owner || !store.snapshot().accountEditable) return;
    if (current) return frontDrawerWindow(current.win);
    const point = at ?? screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(point).workArea;
    const width = Math.min(1300, area.width), height = Math.min(880, area.height);
    const base = options();
    openDrawerWindow({
      BrowserWindow, fx, kind: 'photos', point, file: path.join(__dirname, 'photo-wall.html'),
      options: {
        ...base, width, height, title: photoText('photoWall.windowTitle'),
        x: Math.round(Math.max(area.x, Math.min(area.x + area.width - width, point.x - 80))),
        y: Math.round(Math.max(area.y, Math.min(area.y + area.height - height, point.y - 44))),
        minWidth: Math.min(640, area.width), minHeight: Math.min(440, area.height),
        webPreferences: { ...base.webPreferences, preload: path.join(__dirname, 'photo-preload.cjs') },
      },
      attach(win) {
        const session = current = { win, owner, page: new Map(), request: 0, deleting: false };
        win.on('close', event => { if (win.flyingHome) event.preventDefault(); });
        win.on('closed', () => { if (current === session) current = null; });
        attachGuards(win);
        watchFront(win);
      },
      valid: win => current?.win === win && alive(current) && store.snapshot().accountEditable,
    });
  }

  ipcMain.on('photos:close', event => {
    if (current && !alive(current)) { close(); return; }
    const session = caller(event);
    if (session && !session.deleting && !session.captioning) void flyHome(session);
  });
  ipcMain.on('photos:drag', (event, x, y) => { if (caller(event)) dragWindow(current.win, x, y); });
  ipcMain.on('photos:toggle-maximize', event => {
    const win = caller(event)?.win;
    if (win) win.isMaximized() ? win.unmaximize() : win.maximize();
  });
  ipcMain.handle('photos:list', async (event, options) => {
    const session = caller(event);
    if (!session || session.deleting || session.captioning) return refused;
    const request = ++session.request;
    const { cursor, tag, date, topics } = options || {};
    const today = store.snapshot().today;
    if (date != null && (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || date > today)) return refused;
    if (topics !== undefined && (!Array.isArray(topics) || topics.some(id => typeof id !== 'string'))) return refused;
    const result = await store.photoWall('list', { scope: 'wall', cursor, tag, limit: 60,
      ...(date && { date }), ...(topics?.length && { topics }) });
    if (!alive(session) || request !== session.request) return refused;
    if (result.status === 200) {
      if (result.data.ownerId !== session.owner || !Array.isArray(result.data.items)) return refused;
      if (topics?.length && (result.data.scope !== 'wall' || !Array.isArray(result.data.facets?.topics))) return refused;
      if (date && (result.data.scope !== 'wall' || result.data.date !== date ||
          result.data.items.some(item => item.workDate !== date))) return refused;
      session.date = date;
      session.page = new Map(result.data.items.map(item => [item.assetId, { name: item.name, day: item.workDate,
        noteId: item.noteId, captionVersion: item.captionVersion, labelText: item.labelText,
        rowVersion: item.rowVersion, protected: !!item.noteId || item.copies > 1 || item.protected === true }]));
      return { ...result, data: { ...result.data, today } };
    }
    return result;
  });
  ipcMain.handle('photos:caption', async (event, assetId, baseRow, captionVersion, labelText) => {
    const session = caller(event);
    const item = session?.page.get(assetId);
    if (!item || session.deleting || session.captioning || confirming || !store.snapshot().accountEditable) return refused;
    if (!Number.isSafeInteger(item.captionVersion) || item.captionVersion < 0) return { status: 501, data: {} };
    if (!validCaption(labelText)) return { status: 400, data: {} };
    if (item.rowVersion !== baseRow || item.captionVersion !== captionVersion) return { status: 409, data: {} };
    const input = { scope: 'wall', assetId, workDate: item.day, noteId: item.noteId, baseRow, captionVersion, labelText };
    session.captioning = true;
    ++session.request;
    try {
      const { status, data } = await store.photoWall('caption', input);
      if (!alive(session) || session.page.get(assetId) !== item) return refused;
      if (status !== 200) return { status, data: {} };
      if (!matchesCaption(data, session.owner, input, labelText !== item.labelText)) return { status: 502, data: {} };
      Object.assign(item, { rowVersion: data.rowVersion, captionVersion: data.captionVersion, labelText });
      return { status, data };
    } catch {
      return { status: 0, data: {} };
    } finally { session.captioning = false; }
  });
  ipcMain.handle('photos:image', async (event, id, full) => {
    const session = caller(event);
    if (!session?.page.has(id)) return '';
    const src = await store.photoImage(id, full === true);
    return alive(session) && session.page.has(id) ? src : '';
  });
  // 页面只传编号。文件名来自当前页，原图由主进程读取，落点由系统另存为决定。
  ipcMain.handle('photos:save-image', async (event, id) => {
    const session = caller(event);
    const item = session?.page.get(id);
    if (!item || session.deleting || session.saving || confirming) return { ok: false };
    session.saving = true;
    try {
      return await saveOriginal(session.win, item, () => store.photoImage(id, true),
        () => alive(session) && session.page.get(id) === item);
    } finally { session.saving = false; }
  });
  ipcMain.handle('photos:tag', async (event, assetId, tag, action) => {
    const session = caller(event);
    if (!session?.page.has(assetId) || session.deleting || session.captioning ||
        typeof tag !== 'string' || !['add', 'remove'].includes(action)) return refused;
    const result = await store.photoWall('tag', { assetId, tag, action, scope: 'wall', ...(session.date && { date: session.date }) });
    return alive(session) ? result : refused;
  });
  ipcMain.handle('photos:purge', async (event, ids) => {
    const session = caller(event);
    if (!session || !dialog || session.deleting || session.captioning || session.saving || confirming || !Array.isArray(ids) || !ids.length || ids.length > 60 ||
        new Set(ids).size !== ids.length || !ids.every(id => session.page.has(id))) return refused;
    if (ids.some(id => session.page.get(id).protected)) return refused;
    const selection = ids.map(assetId => ({ assetId, baseRow: session.page.get(assetId).rowVersion, scope: 'wall' }));
    session.deleting = true;
    ++session.request;
    try {
      const answer = await dialog.showMessageBox(session.win, {
        type: 'warning', title: word('title'), buttons: deleteButtons(), defaultId: 0, cancelId: 0,
        message: word(ids.length === 1 ? 'selectedOne' : 'selectedMany', { count: ids.length }),
        detail: word('detail'),
      });
      if (!alive(session)) return refused;
      if (answer.response !== 1) return { status: 200, data: { canceled: true } };
      const removed = [];
      let status = 200;
      for (const row of selection) {
        if (!alive(session)) return refused;
        const result = await store.photoWall('purge', row).catch(() => ({ status: 0 }));
        if (result.status === 200 && result.data?.purged) {
          removed.push(row.assetId);
          session.page.delete(row.assetId);
        } else {
          status = result.status || 503;
          if (status !== 409) break;
        }
      }
      return { status, data: { removed } };
    } finally { session.deleting = false; }
  });
  // CLI 预览不代替本人的原生确认。不开墙也能确认，不向页面开放新的删除入口。
  async function confirmPurge({ owner, accountName, photo }, reread) {
    const session = current;
    const active = () => store.photoOwner() === owner && (!session || alive(session));
    if (!dialog || !active() || confirming || session?.deleting || session?.captioning || session?.saving) {
      throw Error(word('unavailable'));
    }
    confirming = true;
    try {
      const signal = AbortSignal.timeout(20_000);
      const options = {
        type: 'warning', title: word('singleTitle'), buttons: deleteButtons(), defaultId: 0, cancelId: 0,
        message: word('singleMessage'),
        detail: [clean(accountName) + ' · ' + photo.date, clean(photo.name), word('photoId', { id: photo.id }), '', word('impact')].join('\n'),
        signal,
      };
      const answer = await (session ? dialog.showMessageBox(session.win, options) : dialog.showMessageBox(options));
      if (signal.aborted || answer.response !== 1 || !active()) return { canceled: true };
      const inspection = await reread();
      if (!active() || !inspection) throw Error(word('verifyFailed'));
      const result = await store.photoWall('purge', {
        assetId: photo.id, workDate: photo.date, baseRow: photo.rowVersion, inspection,
      });
      if (result.status === 200 && alive(current)) {
        current.page.delete(photo.id);
        current.win.webContents.send('photos:changed');
      }
      return result;
    } finally { confirming = false; }
  }
  function refresh() {
    if (alive(current)) current.win.webContents.send('photos:changed');
  }

  // 确认框列出实际删除项。主机逐张核对保留件，失败后不再提交后续照片。
  async function confirmCleanup({ owner, accountName, rows }, recheck, check) {
    const session = current;
    const active = () => store.photoOwner() === owner && (!session || alive(session));
    if (!dialog || !active() || confirming || session?.deleting || session?.captioning || session?.saving) throw Error(word('unavailable'));
    confirming = true;
    const removed = [];
    try {
      check();
      const signal = AbortSignal.timeout(20_000);
      const options = {
        type: 'warning', title: word('title'), buttons: deleteButtons(), defaultId: 0, cancelId: 0,
        message: word('batchMessage', { count: rows.length }),
        detail: [clean(accountName), word('batchImpact'), '',
          ...rows.map(({ photo, keep }) => word('batchRow', { date: photo.date, name: clean(photo.name).slice(0, 42),
            id: photo.id, keep: keep.id }))].join('\n'),
        signal,
      };
      const answer = await (session ? dialog.showMessageBox(session.win, options) : dialog.showMessageBox(options));
      if (signal.aborted || answer.response !== 1 || !active()) return { canceled: true, removed };
      await recheck();
      for (const { photo, inspection, keep } of rows) {
        let attempted = false;
        try {
          check();
          if (!active()) throw Error(word('verifyFailed'));
          attempted = true;
          const { status, data } = await store.photoWall('purge', {
            assetId: photo.id, workDate: photo.date, baseRow: photo.rowVersion, inspection, keep,
          });
          if (status !== 200 || data?.ok !== true || data.purged !== true || data.assetId !== photo.id ||
              data.workDate !== photo.date || data.rowVersion !== photo.rowVersion + 1)
            throw Error(data?.error || word('verifyFailed'));
          removed.push(photo.id);
          if (alive(current)) current.page.delete(photo.id);
        } catch (error) {
          return { ok: false, error: error.message, removed, unverified: attempted ? photo.id : null,
            notAttempted: rows.slice(removed.length + Number(attempted)).map(row => row.photo.id) };
        }
      }
      return { removed, purged: true };
    } finally {
      confirming = false;
      if (removed.length) refresh();
    }
  }
  // 与照片共用原生确认框的互斥和超时保护。只有主进程里的 CLI 能请求，页面不能代答。
  async function confirmStickerDelete({ owner, accountName, plan }) {
    const session = current;
    const active = () => store.photoOwner() === owner && (!session || alive(session));
    if (!dialog || !active() || confirming || session?.deleting || session?.saving) throw Error(word('unavailable'));
    confirming = true;
    try {
      const signal = AbortSignal.timeout(20_000);
      const dates = plan.dates.slice(0, 6).join(', ') + (plan.dates.length > 6 ? ' …' : '');
      const count = plan.boardCount + plan.sketchCount;
      const name = clean(plan.name);
      const options = {
        type: 'warning', title: word('stickerTitle'), buttons: deleteButtons(), defaultId: 0, cancelId: 0, signal,
        message: count ? word('stickerMessage', { name, count }) : word('stickerUnused', { name }),
        detail: [clean(accountName) + ' · ' + plan.art,
          count ? word('stickerImpact', { board: plan.boardCount, sketch: plan.sketchCount }) : word('stickerUnusedImpact'),
          dates && word('stickerDates', { count: plan.dates.length, dates })].filter(Boolean).join('\n'),
      };
      const answer = await (session ? dialog.showMessageBox(session.win, options) : dialog.showMessageBox(options));
      return !signal.aborted && answer.response === 1 && active();
    } finally { confirming = false; }
  }
  return { open, close, sync, confirmPurge, confirmCleanup, confirmStickerDelete, refresh, window: () => current?.win };
}

module.exports = { createPhotoWall };
