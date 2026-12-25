// 智能体和人共用桌面会话、本机暂存和补交队列。只收下列动作，不开放任意主机请求。
const crypto = require('node:crypto');
const { COLORS, TAPE_COLORS, BODY_MAX, DRINK_KEYS, DRINK_COLORS, WATER_COLOR, SKETCH_COLOR } = require('./note-kinds.cjs');
const {
  SKETCH_FILLS, SKETCH_INKS, SKETCH_TEXT_COLORS, SKETCH_MIN_W, SKETCH_MAX_W, SKETCH_MIN_H, SKETCH_MAX_H,
  SKETCH_MAX_VISIBLE_H, canvasHeight, extendCanvas, fittedSketchHeight,
  SAFE, SKETCH_SAVE_MAX, nearestColor, parseSketch, summarizeSketch, sketchSearchText, buildSketch, applySketchPatch,
} = require('./pen-sketch.cjs');
const { listen } = require('./cli/transport.cjs');
const { IMAGE_MAX_BYTES, imageInfo } = require('./image-format.cjs');
const { createPhotoCommands } = require('./pen-photo.cjs');
const { createStickerCommands } = require('./pen-sticker.cjs');
const { arrangeBoard } = require('./pen-board.cjs');

const layout = ['width', 'height', 'x', 'y'];
const intFields = [...layout, 'rot', 'tapeCount', 'sections', 'line', 'size', 'scale', 'days', 'weeks'];
const boolFields = ['autoCarry', 'skipReview'];
const commands = new Map([
  ['status', []],
  ['review status', []],
  ['sync status', []],
  ['sync enable', ['folder', 'confirm']],
  ['sync now', []],
  ['sync disable', ['confirm']],
  ['work status', []],
  ['work start', ['confirm', 'lark']],
  ['work clear-reports', ['confirm', 'days', 'weeks']],
  ['quit', []],
  ['tray list', []],
  ['tray plan', ['version', 'data']],
  ['tray apply', ['id']],
  ['note list', ['date', 'query']],
  ['note read', ['date', 'id']],
  ['note task', ['id', 'version', 'line', 'state', 'urgent']],
  ['note float', ['id', 'version', 'side']],
  ['note create', ['text', 'color', 'near', ...layout, ...boolFields]],
  ['note update', ['id', 'version', 'text', 'color', ...layout, ...boolFields]],
  ['note append', ['id', 'version', 'text']],
  ['note star', ['id', 'version']],
  ['note unstar', ['id', 'version']],
  ['sketch list', ['date', 'query']],
  ['sketch read', ['date', 'id']],
  ['sketch export', ['id', 'version', 'scale']],
  ['sketch star', ['id', 'version']],
  ['sketch unstar', ['id', 'version']],
  ['sketch create', ['title', 'data', 'layout', 'template', 'sections', 'near', ...layout, ...boolFields]],
  ['sketch update', ['id', 'version', 'title', 'data', 'layout', 'fitHeight', ...layout, ...boolFields]],
  ['sketch patch', ['id', 'version', 'data', ...boolFields]],
  ['sketch image add', ['id', 'version', 'name', 'data', ...layout]],
  ['sketch image remove', ['id', 'version', 'shape']],
  ['tape create', ['text', 'color', 'near', 'x', 'y']],
  ['tape update', ['id', 'version', 'text', 'color', 'x', 'y']],
  ['photo add', ['name', 'data', 'caption', 'near', ...layout]],
  ['photo update', ['id', 'caption', 'frame', 'tapeLayout', 'tapeCount', 'rot', ...layout]],
  ['photo open', []],
  ['photo archive', ['antigravity']],
  ['photo list', ['date', 'cursor', 'tag', 'from', 'to']],
  ['photo preview', ['id', 'date', 'version']],
  ['photo duplicates', ['date', 'from', 'to', 'tag', 'similar', 'cursor']],
  ['photo tags', ['data']],
  ['photo organize', ['data']],
  ['photo clean', ['data']],
  ['photo plan', ['date', 'id', 'version']],
  ['photo apply', ['id']],
  ['sticker list', ['date', 'sketch']],
  ['sticker import', ['name', 'data']],
  ['sticker delete', ['art', 'version']],
  ['sticker add', ['art', 'x', 'y', 'size', 'key', 'sketch', 'version']],
  ['sticker update', ['id', 'version', 'sketch', 'x', 'y', 'size']],
  ['sticker remove', ['id', 'version', 'sketch']],
  ['board arrange', ['data']],
  ['day read', ['date']],
  ['day set', ['date', 'weather', 'mood']],
  ['drink', ['items']],
  ['journal day', ['date']],
  ['kb list', []],
  ['kb read', ['id']],
  ['kb plan', ['version', 'data']],
  ['kb remove', ['id', 'version', 'data']],
  ['kb apply', ['id']],
  ['stats', ['year']],
]);

const TAPE_ALIASES = {
  '蜜橘': '#f2a98f', '橘': '#f2a98f', '橙': '#f2a98f', orange: '#f2a98f',
  '薄荷绿': '#9cc5a1', '薄荷': '#9cc5a1', '绿': '#9cc5a1', green: '#9cc5a1',
  '明黄': '#f3cf6b', '黄': '#f3cf6b', yellow: '#f3cf6b',
  '晴蓝': '#9db9dc', '蓝': '#9db9dc', blue: '#9db9dc',
  '葡萄紫': '#d7a6c9', '紫': '#d7a6c9', purple: '#d7a6c9',
  '小熊': '#f3e6cf', bear: '#f3e6cf',
  '爪印': '#f7d5dc', paw: '#f7d5dc',
  '数字七': '#d3e4f1', '7': '#d3e4f1', seven: '#d3e4f1',
};

const WEATHER_ALIASES = {
  '': '', '无': '', none: '', clear: '',
  '晴': 'sun', '晴天': 'sun', sun: 'sun', sunny: 'sun',
  '多云': 'cloud', '阴': 'cloud', cloud: 'cloud', cloudy: 'cloud',
  '雨': 'rain', '下雨': 'rain', rain: 'rain', rainy: 'rain',
  '雪': 'snow', '下雪': 'snow', snow: 'snow', snowy: 'snow',
  '风': 'wind', '大风': 'wind', wind: 'wind', windy: 'wind',
};

const MOOD_ALIASES = {
  '': '', '无': '', none: '', clear: '',
  '很开心': 'great', '开心': 'great', '超棒': 'great', great: 'great', happy: 'great',
  '不错': 'good', '好': 'good', good: 'good',
  '一般': 'okay', '还行': 'okay', '平静': 'okay', okay: 'okay', ok: 'okay',
  '有点低落': 'low', '低落': 'low', '难过': 'low', low: 'low', sad: 'low',
  '很糟': 'bad', '糟': 'bad', '崩溃': 'bad', bad: 'bad',
};

const PHOTO_FRAMES = ['sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape', 'daisy'];
const FRAME_ALIASES = {
  '': '', '无': '', '无边框': '', none: '',
  '绿胶带': 'sage-tape', sage: 'sage-tape', 'sage-tape': 'sage-tape',
  '橙胶带': 'terracotta-tape', terracotta: 'terracotta-tape', 'terracotta-tape': 'terracotta-tape',
  '黄胶带': 'yellow-tape', yellow: 'yellow-tape', 'yellow-tape': 'yellow-tape',
  '蓝胶带': 'blue-tape', blue: 'blue-tape', 'blue-tape': 'blue-tape',
  '粉胶带': 'pink-tape', pink: 'pink-tape', 'pink-tape': 'pink-tape',
  '雏菊': 'daisy', daisy: 'daisy',
};

function validate(input) {
  const fields = commands.get(input?.command);
  if (!fields) throw Error('不认识这个动作，请运行 guide');
  if (input.command === 'photo archive' && input.antigravity !== undefined && !['on', 'off'].includes(input.antigravity))
    throw Error('--antigravity 只能是 on 或 off');
  if (input.command === 'drink' && (!Array.isArray(input.items) || !input.items.length ||
      !input.items.every(key => DRINK_KEYS.includes(key)))) throw Error('请用 drink 加饮品名，可选 ' + DRINK_KEYS.join('、'));
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue;
    if (!fields.includes(key)) throw Error('这个动作不接受参数 ' + key);
    if (key === 'items') continue;
    if (boolFields.includes(key) || ['urgent', 'similar', 'fitHeight', 'confirm', 'lark'].includes(key)) {
      if (typeof value !== 'boolean') throw Error('参数格式有误 ' + key);
      continue;
    }
    if (intFields.includes(key) ? !Number.isSafeInteger(value) : typeof value !== 'string') throw Error('参数格式有误 ' + key);
  }
  const photo = input.command === 'photo add' || input.command === 'photo update';
  const sketch = input.command.startsWith('sketch ');
  if (!sketch && !photo) {
    for (const [field, min, max] of [['width', 220, 760], ['height', 180, 940]]) {
      if (input[field] !== undefined && (input[field] < min || input[field] > max))
        throw Error(field + ' 超出范围，请查看 guide');
    }
  } else if (photo) {
    for (const field of ['width', 'height']) {
      if (input[field] !== undefined && (input[field] < 80 || input[field] > 2000))
        throw Error(field + ' 超出范围，请查看 guide');
    }
  } else if (sketch) {
    if (input.fitHeight && input.height !== undefined) throw Error('--fit-height 与 --height 只能选一个');
    if (input.sections !== undefined && input.template === undefined) throw Error('--sections 需要和 --template 一起用');
    if (input.template !== undefined && [input.width, input.height, input.layout].some(v => v !== undefined))
      throw Error('小熊模板册自带尺寸和排版，请去掉 --width、--height 和 --layout');
    for (const field of ['width', 'height']) {
      if (input[field] !== undefined && input[field] <= 0) throw Error(field + ' 应为正整数');
    }
  }
  if (input.layout !== undefined && !['auto', 'none'].includes(input.layout)) throw Error('layout 仅支持 auto 或 none');
  if ((input.command === 'note create' || input.command === 'note update') &&
      input.color !== undefined && !COLORS.includes(input.color)) throw Error('请使用 NotePair 的五种纸色');
  if (input.near !== undefined && (input.x !== undefined || input.y !== undefined)) throw Error('就近摆放与指定坐标只能选一个');
}

// 本机稿还没发到主机时也能判断有没有改过，主机回执本身不会让编号过期。
function version(note) {
  return crypto.createHash('sha256').update(JSON.stringify([note.noteId, note.body, note.formatVersion,
    note.placement])).digest('hex').slice(0, 24);
}

function photoInput(input, nativeImage) {
  if (!input.name?.trim() || input.name.length > 158 || /[<>\\/?%]|\.\./.test(input.name)) throw Error('请简化图片文件名');
  if (!input.data || (input.caption?.length || 0) > BODY_MAX) throw Error('没有图片或批注过长');
  const bytes = Buffer.from(input.data, 'base64');
  if (bytes.length > IMAGE_MAX_BYTES || bytes.toString('base64') !== input.data) throw Error('请使用 8 MB 以内的图片');
  const { mime, width, height } = imageInfo(bytes, nativeImage);
  if (!width || !height) throw Error('无法读取这张图片，试试转成 PNG');
  return { mime, dimensions: { width, height } };
}

// 只改目标组件和直接相连的线。保留原稿中的模板字段、笔迹、星标及其他图片。
function prepareSketchImage(input, note, nativeImage, position) {
  const sheet = JSON.parse(note.body);
  if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.shapes) || !Array.isArray(sheet.edges) ||
      !Array.isArray(sheet.strokes) || new Set(sheet.shapes.map(s => s.id)).size !== sheet.shapes.length)
    throw Error('涂鸦板内容不完整或组件编号重复，请先检查原板');
  let shape, upload, removedEdges = [];
  if (input.command === 'sketch image remove') {
    shape = sheet.shapes.find(s => s.id === input.shape);
    if (!input.shape || shape?.kind !== 'image') throw Error('请用 sketch read 核对图片组件的 id，再传 --shape');
    sheet.shapes.splice(sheet.shapes.indexOf(shape), 1);
    sheet.edges = sheet.edges.filter(edge => {
      if (edge.fromId !== shape.id && edge.toId !== shape.id) return true;
      removedEdges.push(edge.id);
      return false;
    });
  } else {
    const { mime, dimensions } = photoInput(input, nativeImage);
    const { width, height } = note.placement;
    const custom = input.width !== undefined || input.height !== undefined;
    const scale = custom ? Math.min((input.width ?? Infinity) / dimensions.width, (input.height ?? Infinity) / dimensions.height)
      : Math.min(1, Math.min(width - 40, 240) / dimensions.width, Math.min(height - 130, 200) / dimensions.height);
    const w = Math.max(1, Math.round(dimensions.width * scale)), h = Math.max(1, Math.round(dimensions.height * scale));
    const occupied = sheet.shapes.map(s => ({ x: s.x, y: s.y, width: s.w, height: s.h }));
    occupied.push({ x: 0, y: 0, width, height: SAFE.top - 22 });
    if (w > width || h > SKETCH_MAX_H) throw Error('图片超出涂鸦板范围，请缩小尺寸');
    const { x, y } = position({ width: w, height: h }, occupied, width, input);
    const assetId = crypto.randomUUID();
    shape = { id: crypto.randomUUID(), kind: 'image', assetId, x, y, w, h, seed: crypto.randomInt(1, 2147483647) };
    sheet.shapes.push(shape);
    extendCanvas(sheet, height);
    upload = { assetId, noteId: note.noteId, name: input.name, mime, data: input.data };
  }
  const body = JSON.stringify(sheet);
  if (body.length > SKETCH_SAVE_MAX && body.length > note.body.length) throw Error('涂鸦板内容太多，请精简后再试');
  return { body, shape, upload, removedEdges };
}

function parseJsonObject(raw, fallbackEmpty = false) {
  if (raw === undefined) {
    if (fallbackEmpty) return {};
    throw Error('请提供 JSON 格式的涂鸦板内容');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw Error('请提供合法的 JSON 格式涂鸦板内容');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Error('涂鸦板 JSON 顶层必须是对象');
  }
  return parsed;
}

const KB_PREVIEW_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// remove 和 plan 都只预览。条目编号单独传，不能从替换汇总里带进其他操作。
async function organizeKnowledge(notes, input, expectedOwnerId, check) {
  const { command, id, version, data } = input;
  const remove = command === 'kb remove', apply = command === 'kb apply';
  const body = { expectedOwnerId };
  if (apply) {
    if (!KB_PREVIEW_ID.test(id || '')) throw Error('请提供 kb plan 或 kb remove 返回的预览编号');
    body.id = id;
  } else {
    if (!/^[a-f0-9]{64}$/.test(version || '')) throw Error('请先用 kb list 读取知识库版本，旧主机需要更新');
    if (remove) {
      if (!/^[\w-]{1,80}$/.test(id || '')) throw Error('请提供 kb read 返回的知识条目编号');
      body.itemId = id;
    }
    if (remove && data === undefined) body.plan = { summaries: [] };
    else {
      if (!data || Buffer.byteLength(data) > 800000) throw Error('请提供 800000 字节以内的知识库方案');
      try { body.plan = JSON.parse(data); }
      catch { throw Error('请提供合法的知识库方案 JSON'); }
      const field = remove ? 'summaries' : 'topics';
      if (!Array.isArray(body.plan?.[field]) || Object.keys(body.plan).length !== 1)
        throw Error(command + ' 的方案只接受 ' + field + ' 数组');
    }
    body.version = version;
  }
  const path = apply ? 'apply' : remove ? 'remove' : 'plan';
  const result = await notes.kb('POST', '/api/notes/kb/' + path, body);
  check();
  const { status, data: knowledge } = result;
  if (apply && (!status || status >= 500 || (status === 200 && knowledge?.applied !== true)))
    throw Error('写入回执不明，请用 kb list 和 kb read 核对，不要重发');
  if (status === 404 && (!knowledge?.error || knowledge.error === 'not found'))
    throw Error('请更新主机和桌面端后再整理知识库');
  if (status !== 200) throw Error(knowledge?.error || '知识库整理没有完成');
  if (remove) {
    if (knowledge?.kind !== 'remove' || knowledge.item?.id !== id || knowledge.version !== version ||
        !Array.isArray(knowledge.affected) || !knowledge.affected.length ||
        !Array.isArray(knowledge.needsSummaries) || knowledge.applied)
      throw Error('无法核对知识条目移除预览，请重新读取');
    if (knowledge.needsSummaries.length) {
      if (knowledge.id !== null || knowledge.expiresAt !== null) throw Error('移除预览状态异常，请重新读取');
      return { knowledge, warnings: ['尚未移除。请按 needsSummaries 补齐移除后各页的完整汇总，重新运行 kb remove 预览。'] };
    }
    if (!Number.isSafeInteger(knowledge.expiresAt)) throw Error('移除预览缺少有效期，请重新预览');
  }
  if (!apply && !KB_PREVIEW_ID.test(knowledge?.id || '')) throw Error('没有收到有效的知识库预览编号');
  return { knowledge };
}

function createPen({ notes, town, desktopTray, nativeImage, available, requestQuit, photoArchive, workJournal, reviewStatus, folderSync, interfaceLanguage = () => 'zh-CN', now = () => new Date() }) {
  const photos = createPhotoCommands({ notes, town, nativeImage });
  const stickers = createStickerCommands({ notes, town, version, nativeImage, interfaceLanguage });
  return async (input, connected = () => true, afterReply) => {
    validate(input);
    const sync = input.command.startsWith('sync ');
    if (sync || input.command === 'review status') {
      if (sync && !folderSync) throw Error(require('./cli/doubear.cjs').SYNC_ERRORS[404]);
      if (!sync && !reviewStatus) throw Error('每日整理进度仅限已安装的定制单机版');
      // snapshot 会在跨日时加载当天手账。只核对已验证的账号，查询本身不触发换日或自动带入。
      const owner = notes.getVerifiedUserId();
      const check = () => {
        if (!connected() || !available() || !owner || notes.getVerifiedUserId() !== owner)
          throw Error('当前账号或连接不可用，请先核对单机版');
      };
      check();
      if (sync) {
        const { syncRequest, syncReceipt, SYNC_ERRORS } = require('./cli/doubear.cjs');
        const body = syncRequest(input);
        // 编辑队列本来会稍等片刻再送稿。主动同步时给它一秒，超时也不催交、不打断输入。
        if (body?.action === 'now') {
          for (let i = 0; i < 10 && !notes.readyForUpgrade(); i++) {
            await new Promise(done => setTimeout(done, 100));
            check();
          }
        }
        const pending = !notes.readyForUpgrade();
        let status, progress;
        try {
          const response = await folderSync({
            signal: AbortSignal.timeout(10000),
            ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
              : { method: 'GET' }),
          });
          status = response.status;
          if (status === 200) progress = await response.json();
        } catch { throw Error(SYNC_ERRORS.unknown); }
        check();
        if (status !== 200) throw Error(Object.hasOwn(SYNC_ERRORS, status) ? SYNC_ERRORS[status] : SYNC_ERRORS.unknown);
        return syncReceipt(progress, input.command, pending || !notes.readyForUpgrade());
      }
      let result;
      try {
        const response = await reviewStatus();
        if (response.status === 200) result = await response.json();
      } catch { throw Error('无法确认每日整理进度，请核对单机版和连接'); }
      check();
      const review = result?.review;
      if (!Array.isArray(review?.users) || review.users.length !== 1 || !Array.isArray(review.users[0]?.days))
        throw Error('无法确认每日整理进度，请核对单机版和连接');
      return require('./cli/doubear.cjs').reviewReceipt({
        today: result.today, configured: review.configured, counts: review.counts, days: review.users[0].days,
      }, 'retryAt');
    }
    const { unpack, writePaper, setPaperStar, setPaperFlags, paperTasks, setPaperTask, paperSize, photoSize, bounds, position, paperLocation } = await import('./pen-paper.mjs');
    const { command, id } = input;
    const account = notes.snapshot();
    const check = () => {
      if (!connected()) throw Error('调用方已断开，停止后续操作');
      const state = notes.snapshot();
      if (!available() || !account.user || state.user?.id !== account.user.id || state.needsLogin || state.today !== account.today)
        throw Error('当前账号或日期不可用，请先打开 NotePair 并确认登录');
    };
    check();
    if (command.startsWith('work ')) {
      if (!workJournal) throw Error('对话记手账仅限已安装的单机版');
      if (command !== 'work status' && input.confirm !== true) throw Error('请先确认操作范围');
      const clear = command === 'work clear-reports';
      if (clear && ![input.days, input.weeks].every(n => Number.isSafeInteger(n) && n >= 0))
        throw Error('请先运行 work status 核对旧报告数量');
      const body = clear ? { clearReports: { days: input.days, weeks: input.weeks } }
        : command === 'work start' ? { enabled: true, lark: input.lark === true } : undefined;
      const { workReceipt, WORK_COUNTS_CHANGED } = require('./cli/doubear.cjs');
      let response, progress;
      try {
        response = await workJournal({
          signal: AbortSignal.timeout(10000),
          ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : { method: 'GET' }),
        });
        if (response.status === 200) progress = await response.json();
      } catch { throw Error('未收到回执，请先运行 work status 核对'); }
      check();
      if (clear && response.status === 409) throw Error(WORK_COUNTS_CHANGED);
      if (response.status !== 200) throw Error('无法确认对话记手账状态，请先运行 work status 核对');
      return workReceipt(progress, input);
    }
    if (command === 'photo archive' && !photoArchive) throw Error('照片归档仅限正式单机版');
    const photoWall = command.startsWith('photo ') && !['photo add', 'photo update'].includes(command);
    const page = await notes.penDay(photoWall ? undefined : input.date);
    check();
    if (command === 'photo archive') {
      let result;
      try {
        const response = await photoArchive({
          signal: AbortSignal.timeout(10000),
          ...(input.antigravity === undefined ? { method: 'GET' } : {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ antigravityPhotos: input.antigravity === 'on' }),
          }),
        });
        if (response.status !== 200) throw Error('照片归档请求未完成');
        result = await response.json();
      } catch { throw Error('未能确认照片归档状态，请核对单机版连接'); }
      check();
      return require('./cli/doubear.cjs').archiveReceipt(result, input.antigravity);
    }
    if (command === 'quit') {
      if (!requestQuit || !afterReply) throw Error('当前桌面端不支持通过命令退出');
      if (!await requestQuit(afterReply)) throw Error('未能确认保存，已取消本次退出。请检查当前编辑和本机存储');
      return { quitting: true, pid: process.pid };
    }
    if (photoWall) return photos(input, { account, page, check });
    if (command.startsWith('tray ')) {
      if (!desktopTray?.organize) throw Error('这个版本没有启用桌面收纳盒');
      return desktopTray.organize(input, account.user.id, check);
    }
    const { date } = page;
    const room = Math.max(220, Math.min(20000, town.paperWidth()));
    if (command === 'status') {
      return {
        today: date,
        account: account.user.name,
        width: room,
        colors: COLORS,
        tapeColors: TAPE_COLORS,
        sketchColors: { fills: SKETCH_FILLS, inks: SKETCH_INKS, text: SKETCH_TEXT_COLORS,
          ribbons: require('./doodle-templates.js').palette.ribbons },
      };
    }
    if (command === 'kb plan' || command === 'kb remove' || command === 'kb apply')
      return organizeKnowledge(notes, input, account.user.id, check);
    if (command === 'kb list' || command === 'kb read') {
      if (command === 'kb read' && !/^[\w-]{1,80}$/.test(id || '')) throw Error('请提供标签编号');
      const result = await notes.kb('GET', '/api/notes/kb/' + (command === 'kb list' ? 'overview' : 'tag?id=' + id));
      check();
      if (result.status !== 200) throw Error(result.data?.error || '没有读到知识库');
      return { knowledge: result.data };
    }
    if (command === 'stats') {
      const year = input.year ?? date.slice(0, 4);
      if (!/^\d{4}$/.test(year)) throw Error('请给出四位年份');
      const [drinks, keys] = await Promise.all([notes.drinkYear(year), notes.keyYear(year)]);
      check();
      if (!drinks || !keys) throw Error('没有读到统计纸');
      return { year, drinks, keys };
    }
    if (command === 'day read') {
      const meta = await notes.dayMeta?.(date);
      check();
      return { date, weather: meta?.weather || '', mood: meta?.mood || '' };
    }
    if (command === 'day set') {
      if (input.weather === undefined && input.mood === undefined) throw Error('请指定 weather 或 mood');
      const prev = (await notes.dayMeta?.(date)) || {};
      check();
      let weather = prev.weather || '';
      let mood = prev.mood || '';
      if (input.weather !== undefined) {
        const key = String(input.weather).trim().toLowerCase();
        const mapped = WEATHER_ALIASES[String(input.weather).trim()] ?? WEATHER_ALIASES[key];
        if (mapped === undefined) throw Error('weather 可选：晴(sun)、多云(cloud)、雨(rain)、雪(snow)、风(wind) 或 "" 清除');
        weather = mapped;
      }
      if (input.mood !== undefined) {
        const key = String(input.mood).trim().toLowerCase();
        const mapped = MOOD_ALIASES[String(input.mood).trim()] ?? MOOD_ALIASES[key];
        if (mapped === undefined) throw Error('mood 可选：很开心(great)、不错(good)、一般(okay)、有点低落(low)、很糟(bad) 或 "" 清除');
        mood = mapped;
      }
      const saved = await notes.dayMeta?.(date, { weather, mood, accountName: account.user.name });
      check();
      if (!saved) throw Error('图章没有写进本机，请核对登录状态');
      return { date, weather: saved.weather || '', mood: saved.mood || '', status: saved.pending ? 'local' : 'saved' };
    }

    const note = page.notes.find(n => n.noteId === id);
    const sent = new Set(page.kbSent || account.kbSent || []);
    function starState(s) {
      return { starred: !!s.starNote, kbState: !s.starNote ? 'none' :
        sent.has(s.starNote) ? 'sent' : 'pending' };
    }
    function describe(n, full) {
      if (n.placement.color === SKETCH_COLOR) {
        const s = parseSketch(n.body);
        return {
          id: n.noteId, kind: 'sketch', version: version(n), status: n.status || 'saved', ...starState(s),
          autoCarry: !!s.autoCarry, skipReview: !!s.skipReview,
          title: s.title, ...n.placement, canvasHeight: canvasHeight(s, n.placement.height),
          ...(full ? { text: summarizeSketch(n.body), sketch: s, marks: { v: 1, hl: {} } } : { preview: summarizeSketch(n.body) }),
        };
      }
      const { text, marks } = unpack(n);
      const kind = TAPE_COLORS.includes(n.placement.color) ? 'tape' : undefined;
      return {
        id: n.noteId, ...(kind ? { kind } : {}), version: version(n), status: n.status || 'saved',
        starred: !!marks.starNote, autoCarry: !!marks.autoCarry, skipReview: !!marks.skipReview,
        ...n.placement, ...(full ? { text, marks } : { preview: text.slice(0, 90) }),
      };
    }

    if (command === 'note read') {
      if (!note) throw Error('这一天没有找到这张贴');
      const detail = describe(note, true);
      if (COLORS.includes(note.placement.color)) detail.tasks = paperTasks(detail);
      if (date === account.today && town.floatBounds) detail.desktop = town.floatBounds(id);
      return { date, note: detail };
    }
    if (command === 'sketch export') {
      const scale = input.scale ?? 2;
      if (![1, 2].includes(scale)) throw Error('导出倍率 --scale 只能是 1 或 2');
      if (!note || note.placement.color !== SKETCH_COLOR || !input.version || version(note) !== input.version)
        throw Error('请用 sketch read 核对今天的涂鸦板与版本');
      if (!await town.canEditPaper(id)) throw Error('请先完成编辑并把涂鸦板放回面板');
      const verify = () => {
        check();
        const live = notes.getNote(id);
        if (!live || live.deleted || version(live) !== input.version || ['unsaved', 'conflict'].includes(live.status))
          throw Error('涂鸦板已变化或未保存，请用 sketch read 重新核对');
      };
      verify();
      const item = { id, day: date, body: note.body, width: note.placement.width, height: note.placement.height };
      const result = await town.exportSketch({ item, owner: account.user.name, scale, check: verify, locale: interfaceLanguage() });
      verify();
      return result;
    }
    if (command === 'sketch read') {
      if (!note || note.placement.color !== SKETCH_COLOR) throw Error('这一天没有找到这张涂鸦板');
      const s = parseSketch(note.body);
      return {
        date,
        sketch: {
          id: note.noteId, version: version(note), status: note.status || 'saved',
          autoCarry: !!s.autoCarry, skipReview: !!s.skipReview,
          ...note.placement, ...s, ...starState(s), canvasHeight: canvasHeight(s, note.placement.height),
        },
      };
    }
    if (command === 'sketch list') {
      const query = input.query?.toLowerCase();
      const sketches = page.notes
        .filter(n => n.placement.color === SKETCH_COLOR && (!query || sketchSearchText(n.body).toLowerCase().includes(query)))
        .map(n => {
          const s = parseSketch(n.body);
          return {
            id: n.noteId, version: version(n), status: n.status || 'saved', title: s.title,
            autoCarry: !!s.autoCarry, skipReview: !!s.skipReview,
            ...n.placement, ...starState(s), canvasHeight: canvasHeight(s, n.placement.height),
            counts: { shapes: s.shapes.length, edges: s.edges.length, strokes: s.strokes.length },
          };
        });
      return { date, sketches };
    }
    if (command === 'journal day' || command === 'note list') {
      const query = input.query?.toLowerCase();
      const match = value => !query || value.toLowerCase().includes(query);
      return {
        date,
        notes: page.notes
          .filter(n => match(n.placement.color === SKETCH_COLOR ? sketchSearchText(n.body) : unpack(n).text))
          .map(n => describe(n, command === 'journal day')),
        photos: page.assets.filter(a => match(a.name + '\n' + a.placement.labelText))
          .map(a => ({ id: a.assetId, name: a.name, ...a.placement, status: a.status || 'saved' })),
      };
    }

    const viewport = account.viewDate === date ? town.paperViewport() : null;
    const areas = new Map();
    function occupied(p) {
      const { width, height } = town.footprint(p);
      // 水条有十个瓶位，右端的按钮也要留出来。
      return bounds({ ...p, width: p.color === WATER_COLOR ? Math.max(440, width) : width, height }, room);
    }
    for (const n of page.notes) {
      areas.set(n.noteId, occupied(n.placement));
    }
    // 回形针不属于可读写的便签，自动找空位时仍要避开整行分隔带。
    for (const y of page.clipBands || []) areas.set('clip:' + y, { x: 0, y, width: room, height: 84 });
    for (const a of page.assets) areas.set(a.assetId, bounds(a.placement, room));
    const board = { account, page, check, room, areas, viewport };
    if (command.startsWith('sticker ')) return stickers(input, board);
    if (command === 'board arrange') return arrangeBoard(input, board, { notes, town, version, stickers, position });
    for (const s of page.stickers || []) areas.set('sticker:' + s.id, { x: s.x, y: s.y, width: s.w, height: s.h });
    if (command === 'drink') {
      const time = now().toLocaleTimeString('en-GB', { timeZone: account.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const space = [...areas.values()];
      let neighbor = areas.get(page.notes.find(n => DRINK_COLORS.includes(n.placement.color))?.noteId);
      const place = color => {
        const size = { color, width: color === WATER_COLOR ? 380 : 240, height: 180 };
        const box = occupied({ ...size, x: 0, y: 0 });
        const point = position(box, space, room, {}, neighbor, viewport);
        neighbor = { ...box, ...point };
        space.push(neighbor);
        return { ...size, ...point };
      };
      return recordDrinks(notes, page, input.items, time, place, check);
    }

    const near = areas.get(input.near);
    if (input.near !== undefined && !near) throw Error('今天的画板找不到指定的相邻纸张');

    if (command === 'photo add') {
      const { mime, dimensions } = photoInput(input, nativeImage);
      const size = photoSize(dimensions, room, input.width, input.height);
      if (size.width > room) throw Error('这张相纸比当前画板宽，请调小宽度');
      const placement = { ...size, labelDate: date, labelText: input.caption || '',
        frame: ['sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape'][crypto.randomInt(5)] };
      const point = position(bounds({ ...placement, x: 0, y: 0 }, room), [...areas.values()], room, input, near, viewport);
      const assetId = crypto.randomUUID();
      const result = await notes.uploadImage({ assetId, noteId: null, workDate: date, mime,
        name: input.name, data: input.data, placement: { ...placement, ...point } });
      if (!result.ok) throw Error(result.error);
      check();
      return { date, id: assetId, ...size, ...point, status: 'local', location: paperLocation({ ...point, ...size }, room, viewport) };
    }

    if (command === 'photo update') {
      const asset = page.assets.find(a => a.assetId === id && a.noteId === null);
      if (!asset) throw Error('今天没有找到这张独立相纸');
      if (asset.status === 'conflict' || asset.status === 'unsaved') throw Error('请先在 NotePair 里处理这张相纸的保存问题');
      const warnings = [];
      const patch = {};
      if (input.caption !== undefined) patch.labelText = input.caption;
      if (input.frame !== undefined) {
        const trimmed = input.frame.trim();
        const mapped = FRAME_ALIASES[trimmed] ?? FRAME_ALIASES[trimmed.toLowerCase()];
        if (mapped === undefined) {
          patch.frame = asset.placement.frame || '';
          warnings.push(`相纸边框 ${trimmed} 不支持（可选 ${PHOTO_FRAMES.join(' / ')} / none），已保留原边框`);
        } else {
          patch.frame = mapped;
        }
      }
      if (input.tapeLayout !== undefined) {
        if (['top', 'top-left', 'top-right', 'sides'].includes(input.tapeLayout)) {
          patch.tapeLayout = input.tapeLayout;
        } else {
          patch.tapeLayout = 'top';
          warnings.push(`胶带位置 ${input.tapeLayout} 不支持，已改为 top`);
        }
      }
      if (input.tapeCount !== undefined) {
        if (input.tapeCount === 1 || input.tapeCount === 2) {
          patch.tapeCount = input.tapeCount;
        } else {
          patch.tapeCount = input.tapeCount >= 2 ? 2 : 1;
          warnings.push(`胶带条数 ${input.tapeCount} 已调整为 ${patch.tapeCount}`);
        }
      }
      if (input.rot !== undefined) {
        const rot = Math.max(-180, Math.min(180, input.rot));
        if (rot !== input.rot) warnings.push(`旋转角度 ${input.rot} 已调整为 ${rot}`);
        patch.rot = rot;
      }
      const nextWidth = input.width !== undefined ? Math.min(Math.max(80, input.width), Math.max(80, room)) : asset.placement.width;
      if (input.width !== undefined) {
        if (nextWidth !== input.width) warnings.push(`相纸宽度 ${input.width} 超出画板宽度 ${room}，已调整为 ${nextWidth}`);
        patch.width = nextWidth;
      }
      if (input.height !== undefined) patch.height = input.height;
      if (input.x !== undefined || input.y !== undefined) {
        const maxX = Math.max(0, room - nextWidth);
        const rawX = input.x !== undefined ? input.x : asset.placement.x;
        const rawY = input.y !== undefined ? input.y : asset.placement.y;
        const cx = Math.max(0, Math.min(maxX, rawX));
        const cy = Math.max(0, Math.min(20000, rawY));
        if (cx !== rawX || cy !== rawY) warnings.push(`相纸坐标 (${rawX}, ${rawY}) 超出画板，已调整为 (${cx}, ${cy})`);
        patch.x = cx;
        patch.y = cy;
      }
      if (!Object.keys(patch).length) throw Error('请给出要修改的相纸内容或摆放');
      const res = await notes.saveAssetPatch(id, patch, 'today');
      check();
      if (!res?.ok) throw Error(res?.error || '相纸修改未能保存');
      const updated = (await notes.penDay(date)).assets.find(a => a.assetId === id) || asset;
      return {
        date,
        photo: { id: updated.assetId, name: updated.name, ...updated.placement, status: updated.status || 'saved' },
        ...(warnings.length ? { warnings } : {}),
      };
    }

    const ensureEditableRecord = (kindLabel) => {
      if (note.status === 'conflict' || note.status === 'unsaved') throw Error(`请先在 NotePair 里处理这张${kindLabel}的保存问题`);
    };

    if (command.startsWith('sketch ')) {
      const create = command === 'sketch create';
      const patchMode = command === 'sketch patch';
      const checkSketch = async () => {
        if (!note || note.placement.color !== SKETCH_COLOR) throw Error('只能修改今天的涂鸦板');
        ensureEditableRecord('涂鸦板');
        if (!await town.canEditPaper(id)) throw Error('这张涂鸦板正在编辑或留在桌面，请先完成编辑并放回小镇');
        check();
        const current = notes.getNote(id);
        if (!current || current.status === 'conflict' || current.status === 'unsaved' ||
            version(current) !== input.version || version(note) !== input.version)
          throw Error('请先用 sketch read 读取最新的涂鸦板，再用返回的 version 修改');
      };
      if (!create) await checkSketch();
      if (command === 'sketch image add' || command === 'sketch image remove') {
        const { body, shape, upload, removedEdges } = prepareSketchImage(input, note, nativeImage, position);
        if (upload) {
          const staged = await notes.uploadImage({ ...upload, workDate: date });
          if (!staged.ok || staged.assetId !== upload.assetId) throw Error(staged.error || '图片暂存未确认');
          // 暂存期间用户可能已经改板或切换账号，不用旧稿覆盖新内容。
          await checkSketch();
        }
        notes.edit(id, body, 1);
        const result = await notes.flush();
        check();
        const saved = notes.getNote(id);
        if (result.unsaved.includes(id) || saved?.body !== body || ['unsaved', 'conflict'].includes(saved.status))
          throw Error('未能确认图片修改，请用 sketch read 核对原板');
        return { id, date, version: version(saved), status: saved.status || 'local',
          canvasHeight: canvasHeight(body, saved.placement.height),
          ...(upload ? { shape } : { removed: shape.id, removedEdges }) };
      }
      if (command === 'sketch star' || command === 'sketch unstar') {
        // 整板星只改原稿顶层一个键。新星由本机生成，不能通过自由排版代填别人的寄送编号。
        const sheet = JSON.parse(note.body);
        if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.shapes))
          throw Error('涂鸦板内容异常，未修改星标');
        const on = command === 'sketch star';
        const changed = !!sheet.starNote !== on;
        let body = note.body;
        if (changed) {
          if (on) sheet.starNote = crypto.randomBytes(8).toString('hex');
          else delete sheet.starNote;
          body = JSON.stringify(sheet);
          if (body.length > SKETCH_SAVE_MAX && body.length > note.body.length)
            throw Error('涂鸦板内容太多，未修改星标');
          notes.edit(id, body, 1);
          const result = await notes.flush();
          if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
        }
        check();
        const saved = notes.getNote(id);
        if (saved?.body !== body || ['unsaved', 'conflict'].includes(saved.status))
          throw Error('未能确认星标，请用 sketch read 核对原板');
        return { date, id, version: version(saved), status: saved.status, ...starState(sheet), changed };
      }
      if (patchMode) {
        const hasFlag = input.autoCarry !== undefined || input.skipReview !== undefined;
        if (input.data === undefined && !hasFlag) throw Error('请提供 JSON 格式的增量修改内容或标记参数');
        const patchSpec = parseJsonObject(input.data, hasFlag);
        const { body, sheet, warnings } = applySketchPatch(note.body, patchSpec, note.placement, {
          autoCarry: input.autoCarry,
          skipReview: input.skipReview,
        });
        if (body !== note.body) {
          notes.edit(id, body, 1);
          const result = await notes.flush();
          if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
        }
        check();
        const saved = notes.getNote(id);
        if (!saved || saved.status === 'unsaved' || saved.status === 'conflict') throw Error('未能确认保存，请查看画板再试');
        return {
          date,
          id,
          version: version(saved),
          status: saved.status || 'local',
          title: sheet.title,
          ...starState(sheet),
          autoCarry: !!sheet.autoCarry,
          skipReview: !!sheet.skipReview,
          ...saved.placement, canvasHeight: canvasHeight(sheet, saved.placement.height),
          counts: { shapes: sheet.shapes.length, edges: sheet.edges.length, strokes: sheet.strokes.length },
          location: paperLocation(saved.placement, room, viewport),
          ...(warnings.length ? { warnings } : {}),
        };
      }

      const old = note?.placement;
      let built;
      const hasSketchFlag = input.autoCarry !== undefined || input.skipReview !== undefined;
      if (!create && input.data === undefined && input.layout === undefined) {
        if (!input.fitHeight && input.title === undefined && !hasSketchFlag && !layout.some(k => input[k] !== undefined)) {
          throw Error('请给出要修改的涂鸦板标题、内容、标记或摆放');
        }
        const prevSheet = parseSketch(note.body);
        const warnings = [];
        if (input.title !== undefined) prevSheet.title = input.title.trim().slice(0, 24) || '涂鸦板';
        if (typeof input.autoCarry === 'boolean') {
          if (input.autoCarry) prevSheet.autoCarry = true;
          else delete prevSheet.autoCarry;
        }
        if (typeof input.skipReview === 'boolean') {
          if (input.skipReview) prevSheet.skipReview = true;
          else delete prevSheet.skipReview;
        }
        const maxW = Math.min(SKETCH_MAX_W, Math.max(SKETCH_MIN_W, room));
        const w = input.width !== undefined ? Math.max(SKETCH_MIN_W, Math.min(maxW, input.width)) : old.width;
        const requested = input.height !== undefined ? Math.max(SKETCH_MIN_H, input.height) : undefined;
        const h = requested <= SKETCH_MAX_VISIBLE_H ? requested : old.height;
        if (input.width !== undefined && w !== input.width) warnings.push(`涂鸦板宽度 ${input.width} 超出范围，已调整为 ${w}`);
        if (requested !== input.height) warnings.push(`涂鸦板高度 ${input.height} 超出范围，已调整为 ${requested}`);
        if (requested !== undefined) extendCanvas(prevSheet, h, requested, old.height);
        // 单独改变外框时连原稿的序列化形式也保留，避免产生正文修订。
        const body = input.title === undefined && !hasSketchFlag && requested === undefined
          ? note.body : JSON.stringify(prevSheet);
        if (body.length > SKETCH_SAVE_MAX && body.length > note.body.length) throw Error('涂鸦板内容太多，请精简后再试');
        built = { body, sheet: prevSheet, width: w, height: h, warnings };
      } else {
        const rawSpec = parseJsonObject(input.data, true);
        built = buildSketch(rawSpec, {
          title: input.title,
          template: input.template,
          locale: input.template === undefined ? undefined : interfaceLanguage(),
          sections: input.sections,
          visibleHeight: viewport?.height,
          day: date,
          layout: input.layout,
          width: input.width ?? (!create ? old.width : undefined),
          height: input.height,
          previousHeight: old?.height,
          room,
          previous: create ? undefined : note.body,
          autoCarry: input.autoCarry,
          skipReview: input.skipReview,
        });
      }
      const warnings = [...built.warnings];
      const maxSketchW = Math.min(SKETCH_MAX_W, Math.max(SKETCH_MIN_W, room));
      if (input.fitHeight && input.width === undefined && old.width > room)
        throw Error('涂鸦板比当前画板宽，请先调宽画板再适配高度');
      const size = {
        width: Math.max(SKETCH_MIN_W, Math.min(maxSketchW, built.width)),
        height: input.fitHeight ? fittedSketchHeight(built.body)
          : Math.max(SKETCH_MIN_H, Math.min(SKETCH_MAX_H, built.height)),
      };
      if (room < SKETCH_MIN_W) throw Error(`当前画板太窄（${room}px），涂鸦板至少需要 ${SKETCH_MIN_W}px`);
      if (note) areas.delete(id);
      const others = [...areas.values()];
      const explicit = input.x !== undefined || input.y !== undefined;
      let point;
      if (!create && !explicit) {
        point = { x: old.x, y: old.y };
        const grows = size.width > old.width || size.height > old.height;
        if (grows && (old.x + size.width > room || others.some(p => old.x < p.x + p.width && old.y < p.y + p.height &&
            old.x + size.width > p.x && old.y + size.height > p.y))) point = position(size, others, room, {}, null, viewport);
      } else {
        const posOpt = { ...input };
        if (posOpt.x !== undefined && posOpt.x > room - size.width) {
          warnings.push(`涂鸦板 x=${posOpt.x} 超出画板，已调整为 ${Math.max(0, room - size.width)}`);
          posOpt.x = Math.max(0, room - size.width);
        }
        point = position(size, others, room, posOpt, near, viewport);
      }
      const placement = { ...size, ...point, color: SKETCH_COLOR };
      let saved;
      if (create) {
        saved = await notes.add({ ...placement, body: built.body, formatVersion: 1, toToday: true });
      } else {
        if (built.body !== note.body) notes.edit(id, built.body, 1);
        if (Object.entries(placement).some(([k, v]) => old[k] !== v)) notes.place(id, placement);
        const result = await notes.flush();
        if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
        saved = notes.getNote(id);
      }
      check();
      if (!saved || saved.status === 'unsaved' || saved.status === 'conflict' ||
          (input.fitHeight && (saved.placement.height !== size.height || saved.body !== built.body)))
        throw Error('未能确认保存，请查看画板再试');
      return {
        date,
        id: saved.noteId,
        version: version(saved),
        status: saved.status || 'local',
        title: built.sheet.title,
        ...starState(built.sheet),
        autoCarry: !!built.sheet.autoCarry,
        skipReview: !!built.sheet.skipReview,
        ...saved.placement, canvasHeight: canvasHeight(built.sheet, saved.placement.height),
        counts: { shapes: built.sheet.shapes.length, edges: built.sheet.edges.length, strokes: built.sheet.strokes.length },
        location: paperLocation(saved.placement, room, viewport),
        ...(warnings.length ? { warnings } : {}),
      };
    }

    if (command === 'tape create' || command === 'tape update') {
      const create = command === 'tape create';
      if (!create) {
        if (!note || !TAPE_COLORS.includes(note.placement.color)) throw Error('只能修改今天的画板胶带');
        ensureEditableRecord('胶带');
        if (!await town.canEditPaper(id)) throw Error('这条胶带正在编辑，请先完成编辑');
        check();
        const current = notes.getNote(id);
        if (!current || current.status === 'conflict' || current.status === 'unsaved' ||
            version(current) !== input.version || version(note) !== input.version)
          throw Error('请先用 note read 读取最新胶带，再用返回的 version 修改');
      }
      if (!create && input.text === undefined && input.color === undefined && input.x === undefined && input.y === undefined) {
        throw Error('请给出要修改的胶带文字、颜色或坐标');
      }
      const warnings = [];
      const body = input.text !== undefined ? writePaper(input.text, note, 'replace') : note.body;
      const defaultColor = create ? tapeColor(page.notes) : note.placement.color;
      const color = input.color !== undefined
        ? nearestColor(input.color, TAPE_COLORS, defaultColor, TAPE_ALIASES, warnings, '胶带颜色')
        : defaultColor;
      const storedSize = { width: 240, height: 180 };
      if (note) areas.delete(id);
      const others = [...areas.values()];
      const box = occupied({ ...storedSize, color, x: 0, y: 0 });
      const explicit = input.x !== undefined || input.y !== undefined;
      let point;
      if (!create && !explicit) {
        point = { x: note.placement.x, y: note.placement.y };
      } else {
        const posOpt = {
          x: input.x !== undefined ? input.x : note?.placement.x,
          y: input.y !== undefined ? input.y : note?.placement.y,
        };
        if (input.x === undefined && input.y === undefined) delete posOpt.x, delete posOpt.y;
        if (posOpt.x !== undefined && posOpt.x > room - box.width) {
          warnings.push(`胶带 x=${posOpt.x} 超出画板，已调整为 ${Math.max(0, room - box.width)}`);
          posOpt.x = Math.max(0, room - box.width);
        }
        point = position(box, others, room, posOpt, near, viewport);
      }
      const placement = { ...storedSize, ...point, color };
      let saved;
      if (create) {
        saved = await notes.add({ ...placement, body, formatVersion: 2, toToday: true });
      } else {
        if (body !== note.body) notes.edit(id, body, 2);
        if (Object.entries(placement).some(([k, v]) => note.placement[k] !== v)) notes.place(id, placement);
        const result = await notes.flush();
        if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
        saved = notes.getNote(id);
      }
      check();
      if (!saved || saved.status === 'unsaved' || saved.status === 'conflict') throw Error('未能确认保存，请查看画板再试');
      return {
        date,
        ...describe(saved, false),
        location: paperLocation(occupied(saved.placement), room, viewport),
        ...(warnings.length ? { warnings } : {}),
      };
    }

    if (command === 'note float') {
      if (!note || ![...COLORS, SKETCH_COLOR].includes(note.placement.color)) throw Error('只能把今天的普通贴或涂鸦板放到桌面');
      const side = input.side ?? 'left';
      if (!['left', 'right'].includes(side)) throw Error('桌面位置可选 left 或 right');
      const desktop = await town.floatPaper(id, side, () => {
        check();
        const current = notes.getNote(id);
        if (!current || version(current) !== input.version || version(note) !== input.version ||
            ['conflict', 'unsaved'].includes(current.status)) throw Error('请先用 note read 读取最新的贴');
      });
      check();
      return { date, id, desktop };
    }
    const create = command === 'note create';
    const append = command === 'note append';
    if (!create) {
      if (!note || !COLORS.includes(note.placement.color))
        throw Error('只能修改今天的普通便利贴');
      ensureEditableRecord('贴');
      if (!await town.canEditPaper(id)) throw Error('这张贴正在编辑或留在桌面，请先完成编辑并放回小镇');
      check();
      const current = notes.getNote(id);
      if (!current || current.status === 'conflict' || current.status === 'unsaved' ||
          version(current) !== input.version || version(note) !== input.version)
        throw Error('请先用 note read 读取最新的贴，再用返回的 version 修改');
    }
    if (command === 'note task') {
      const { body, task } = setPaperTask(note, input);
      const changed = body !== note.body;
      if (changed) {
        notes.edit(id, body, 2);
        const result = await notes.flush();
        if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
      }
      check();
      const saved = notes.getNote(id);
      if (saved?.body !== body || ['unsaved', 'conflict'].includes(saved.status))
        throw Error('未能确认待办状态，请用 note read 核对原贴');
      return { date, id, version: version(saved), status: saved.status, task, changed };
    }
    if (command === 'note star' || command === 'note unstar') {
      const starred = command === 'note star';
      const body = setPaperStar(note, starred);
      const changed = body !== note.body;
      if (changed) {
        notes.edit(id, body, 2);
        const result = await notes.flush();
        check();
        if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
      }
      const saved = notes.getNote(id);
      if (!saved || saved.body !== body || saved.status === 'unsaved' || saved.status === 'conflict')
        throw Error('未能确认星标，请用 note read 核对原贴');
      return { date, id, version: version(saved), status: saved.status, starred, changed };
    }
    const hasFlags = input.autoCarry !== undefined || input.skipReview !== undefined;
    const rewriting = input.text !== undefined || create || append;
    if (!rewriting && !hasFlags && !layout.some(k => input[k] !== undefined) && !input.color) throw Error('请给出要修改的文字、标记或摆放');
    let body = rewriting ? writePaper(input.text, note, append ? 'append' : 'replace') : note.body;
    const bodyFormat = rewriting ? 2 : note.formatVersion;
    if (hasFlags) {
      body = setPaperFlags({ body, formatVersion: bodyFormat }, { autoCarry: input.autoCarry, skipReview: input.skipReview });
    }
    const nextFormat = hasFlags ? 2 : bodyFormat;
    const old = note?.placement;
    const size = rewriting || input.width !== undefined
      ? paperSize(unpack({ body, formatVersion: nextFormat }).text, room, input.width, input.height)
      : { width: old.width, height: input.height ?? old.height };
    if (note) areas.delete(id);
    const others = [...areas.values()];
    const explicit = input.x !== undefined || input.y !== undefined;
    let point;
    if (!create && !explicit) {
      point = { x: old.x, y: old.y };
      const grows = size.width > old.width || size.height > old.height;
      if (grows && (old.x + size.width > room || others.some(p => old.x < p.x + p.width && old.y < p.y + p.height &&
          old.x + size.width > p.x && old.y + size.height > p.y))) point = position(size, others, room, {}, null, viewport);
    } else point = position(size, others, room, input, near, viewport);
    // 优先用今天较少出现的纸色，让相邻的几张贴容易分辨。
    const placement = { ...size, ...point, color: input.color ?? old?.color ?? paperColor(page.notes) };
    let saved;
    if (create) {
      saved = await notes.add({ ...placement, body, formatVersion: 2, toToday: true });
    } else {
      if (rewriting || body !== note.body) notes.edit(id, body, nextFormat);
      if (Object.entries(placement).some(([k, v]) => old[k] !== v)) notes.place(id, placement);
      const result = await notes.flush();
      if (result.unsaved.includes(id)) throw Error('本机暂存失败，请查看画板');
      saved = notes.getNote(id);
    }
    check();
    if (!saved || saved.status === 'unsaved' || saved.status === 'conflict') throw Error('未能确认保存，请查看画板再试');
    return { date, ...describe(saved, false), location: paperLocation(saved.placement, room, viewport) };
  };
}

// 和手点一样，每杯追加一行时间。同次调用先核对全部饮品、预留空位，再一起交给本机队列。
async function recordDrinks(notes, page, items, time, place, check) {
  const counts = new Map();
  for (const key of items) counts.set(key, (counts.get(key) || 0) + 1);
  const drinks = {};
  const plans = [];
  for (const [key, added] of counts) {
    const color = DRINK_COLORS[DRINK_KEYS.indexOf(key)];
    const rows = page.notes.filter(n => n.placement.color === color);
    const row = rows[0];
    if (rows.length > 1 || row?.status === 'conflict' || row?.status === 'unsaved')
      throw Error('今天的饮品栏重复或有保存问题，本次未记入');
    const before = row?.body || '';
    const times = before.split('\n').map(line => line.trim()).filter(Boolean);
    if (times.some(t => !/^\d{2}:\d{2}$/.test(t))) throw Error('原饮品记录格式异常，本次未记入');
    const prefix = before && !before.endsWith('\n') ? before + '\n' : before;
    if (prefix.length + added * 6 - 1 > BODY_MAX) throw Error('饮品栏已满，本次未记入');
    const body = prefix + Array(added).fill(time).join('\n');
    drinks[key] = { added, total: times.length + added };
    plans.push({ id: row?.noteId, body, placement: row ? null : place(color) });
  }
  // 读到今天的内容后，到所有追加发出前不让出执行权，避免用旧时间行覆盖手动记录。
  const ids = await Promise.all(plans.map(async ({ id, body, placement }) => {
    if (!id) return (await notes.add({ ...placement, body, formatVersion: 1, toToday: true }))?.noteId;
    notes.edit(id, body, 1);
    return id;
  }));
  const { unsaved } = await notes.flush();
  check();
  const saved = ids.map(id => notes.getNote(id));
  if (saved.some((n, i) => !n || unsaved.includes(n.noteId) || n.status === 'conflict' || n.status === 'unsaved' ||
      n.workDate !== page.date || !n.body.startsWith(plans[i].body)))
    throw Error('未能确认全部饮品已保存，请用 CLI 核对今天的记录，别重复提交');
  return { date: page.date, time, drinks, status: saved.every(n => n.status === 'saved') ? 'saved' : 'local' };
}

function leastUsed(notes, palette) {
  const counts = palette.map(c => notes.filter(n => n.placement.color === c).length);
  const least = Math.min(...counts);
  const choices = palette.filter((_, i) => counts[i] === least);
  return choices[crypto.randomInt(choices.length)];
}

const paperColor = notes => leastUsed(notes, COLORS);
const tapeColor = notes => leastUsed(notes, TAPE_COLORS);

module.exports = { createPen, imageInfo, openPen: (root, options) => listen(root, createPen(options)) };
