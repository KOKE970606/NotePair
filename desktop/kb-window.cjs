// 知识库独立窗口（与 photo-window.cjs 对称）：只从小镇抽屉打开、只开一扇、只能问 /api/notes/kb/*。
const path = require('node:path');
const { openDrawerWindow, frontDrawerWindow } = require('./fx-layer.cjs');

function createKbWindow({
  BrowserWindow,
  ipcMain,
  screen,
  store,
  clipboard,
  fx,
  pet,
  options,
  attachGuards,
  watchFront,
  dragWindow,
  getBoard,
  getBoardViewport,
  showBoard,
  kbAllowed,
}) {
  let kbWin = null;

  const fromKb = event => !!kbWin && !kbWin.isDestroyed() && event.sender === kbWin.webContents && event.senderFrame === event.sender.mainFrame;

  /** 打开知识库窗口：已经开着就拿到前面来；新开的落在知识库图标松手的地方附近，整个留在屏幕里。 */
  function open(at) {
    if (!kbAllowed()) return;
    if (kbWin && !kbWin.isDestroyed()) {
      if (!kbWin.flyingHome) return frontDrawerWindow(kbWin);
      kbWin.destroy();
    }
    const point = at ?? screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(point).workArea;
    const width = Math.min(820, area.width);
    const height = Math.min(600, area.height);
    const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - width, point.x - 80)));
    const y = Math.round(Math.max(area.y, Math.min(area.y + area.height - height, point.y - 40)));
    const base = options();
    openDrawerWindow({
      BrowserWindow, fx, kind: 'kb', point, file: path.join(__dirname, 'kb.html'),
      options: {
        ...base, width, height, x, y, minWidth: Math.min(560, area.width), minHeight: Math.min(380, area.height), title: 'NotePair',
        webPreferences: { ...base.webPreferences, preload: path.join(__dirname, 'kb-preload.cjs') },
      },
      attach(win) {
        kbWin = win;
        win.on('closed', () => { if (kbWin === win) kbWin = null; });
        attachGuards(win);
        watchFront(win);
      },
      valid: win => kbWin === win && kbAllowed() && store.snapshot().accountEditable,
    });
  }

  /** 知识库飞回哪里：小镇露着就回小镇（知识库图标的位置，没报上来就回画板上沿中间），否则回小熊。 */
  function kbHome() {
    const board = getBoard();
    const boardViewport = getBoardViewport();
    if (board && !board.isDestroyed() && board.isVisible() && !board.isMinimized?.()) {
      const b = board.getContentBounds();
      const home = boardViewport?.kbHome;
      return { board: true, to: home ? { x: b.x + home.x, y: b.y + home.y } : { x: b.x + b.width / 2, y: b.y + 80 } };
    }
    const bear = pet?.bounds?.();
    return bear ? { board: false, to: { x: bear.x + bear.width * 0.5, y: bear.y + bear.height * 0.56 } } : null;
  }

  /**
   * 小熊头收回知识库（用户 12-01：原来一下就没了，没意思）：整张拍成一张纸飞回去，和桌面贴收回同一套动画。
   * 小镇开着：飞回知识库图标或收起的小抽屉，落点弹一下。
   * 小镇收着：飞回小熊，小熊被压一下。没有动画层、窗口没露出来时直接关。
   */
  function close() {
    const win = kbWin;
    if (!win || win.isDestroyed() || win.flyingHome) return;
    const target = kbHome();
    if (!fx?.fly || !target || !win.isVisible() || win.isMinimized?.()) { win.close(); return; }
    win.flyingHome = true;
    const rect = win.getContentBounds();
    void win.webContents.capturePage().then(image => image.toDataURL(), () => '').then(image => {
      if (win.isDestroyed() || kbWin !== win) return;
      const flight = fx.fly({ rect, to: target.to, color: '#fffdf8', image });
      void flight.shown.then(() => { if (!win.isDestroyed()) win.close(); });
      void flight.arrived.then(() => {
        const board = getBoard();
        if (!target.board) pet?.react?.('gulp');
        else if (board && !board.isDestroyed()) board.webContents.send('town:kb-home');
      });
    });
  }

  function destroy() {
    if (kbWin && !kbWin.isDestroyed()) kbWin.destroy();
  }

  function closeIfOpen() {
    if (kbWin && !kbWin.isDestroyed()) kbWin.close();
  }

  // 知识库窗口只认这几条：问主机（/api/notes/kb/ 一组）、回原文、复制汇总、顶栏拖动与双击、收回。
  ipcMain.on('kb:drag', (event, x, y) => {
    if (fromKb(event) && !kbWin.flyingHome) dragWindow(kbWin, x, y);
  });
  ipcMain.on('kb:toggle-maximize', event => {
    if (!fromKb(event) || kbWin.flyingHome) return;
    if (kbWin.isMaximized()) kbWin.unmaximize();
    else kbWin.maximize();
  });
  ipcMain.handle('kb:call', async (event, req) => {
    if (!fromKb(event) || !req || typeof req.path !== 'string' || typeof req.method !== 'string') return { status: 400, data: {} };
    // CLI 的重排和单条移除预览不能通过知识库窗口发起或确认。
    if (/^\/api\/notes\/kb\/(plan|remove|apply)(?:\?|$)/.test(req.path)) return { status: 400, data: {} };
    return await store.kb?.(req.method, req.path, req.body) ?? { status: 0, data: {} };
  });
  ipcMain.on('kb:original', (event, data) => {
    if (!fromKb(event) || !data || !/^\d{4}-\d{2}-\d{2}$/.test(String(data.date))) return;
    const target = { date: String(data.date), noteId: typeof data.noteId === 'string' && /^[\w-]{1,80}$/.test(data.noteId) ? data.noteId : null };
    showBoard(true);
    const board = getBoard();
    const send = () => { if (board && !board.isDestroyed()) { board.show(); board.focus(); board.webContents.send('town:kb-original', target); } };
    if (board?.webContents.isLoading?.()) board.webContents.once('did-finish-load', send);
    else send();
  });
  ipcMain.on('kb:copy', (event, text) => { if (fromKb(event) && typeof text === 'string') clipboard?.writeText(text.slice(0, 20_000)); });
  ipcMain.on('kb:close', event => { if (fromKb(event)) close(); });

  return {
    open,
    close,
    destroy,
    closeIfOpen,
    window: () => kbWin,
  };
}

module.exports = { createKbWindow };
