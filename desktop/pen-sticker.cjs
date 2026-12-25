// 图案库和贴纸实例分开管理。小镇单独存放，涂鸦板按整张纸的版本改动一处。
const crypto = require('node:crypto');
const { imageInfo, IMAGE_MAX_BYTES } = require('./image-format.cjs');
const { SKETCH_COLOR } = require('./note-kinds.cjs');
const { validSticker, USER_ART, edgeAnchorOnShape, SKETCH_SAVE_MAX, SAFE, SKETCH_MAX_H,
  canvasHeight, extendCanvas } = require('./pen-sketch.cjs');

const { stickerChoices, stickerSize } = require('./doodle-templates.js');
const { text } = require('./doodle-words.js');

const digest = parts => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
function deriveStickerId(account, date, key, sketch) {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(key)) throw Error('key 请用 1 到 80 位英文字母、数字、下划线或短横线');
  return 'pen-' + digest([account.user.id, date, sketch, key]);
}

function readSheet(note, library) {
  let sheet;
  try { sheet = JSON.parse(note.body); } catch { throw Error('无法读取这张涂鸦板'); }
  if (sheet?.kind !== 'sketch' || sheet.v !== 1 || !Array.isArray(sheet.shapes) || !Array.isArray(sheet.edges))
    throw Error('这张涂鸦板的内容不完整');
  const ids = new Set();
  for (const shape of sheet.shapes) {
    if (!shape || ids.has(shape.id)) throw Error('涂鸦板的组件编号不完整或重复');
    ids.add(shape.id);
    if (shape.kind === 'sticker' && !validSticker(shape, library)) throw Error('涂鸦板里有无法确认的贴纸，请先同步');
  }
  return sheet;
}

// 和在小镇把贴纸拖出涂鸦板一样，连线标签和另一端保留，原来的连接点改成自由端点。
function detach(sheet, sticker) {
  for (const edge of sheet.edges) {
    for (const [end, other] of [['from', 'to'], ['to', 'from']]) {
      if (edge[end + 'Id'] !== sticker.id) continue;
      const target = sheet.shapes.find(s => s.id === edge[other + 'Id']);
      const point = target ? { x: target.x + target.w / 2, y: target.y + target.h / 2 }
        : edge[other + 'Pos'] || { x: other === 'from' ? 100 : 240, y: 100 };
      edge[end + 'Id'] = null;
      edge[end + 'Pos'] = edgeAnchorOnShape(sticker, point.x, point.y);
    }
  }
  sheet.shapes.splice(sheet.shapes.indexOf(sticker), 1);
}

function place(input, sticker, note, shapes, board, position) {
  const { x, y, size } = input;
  const { w, h } = size === undefined ? sticker : stickerSize(sticker.art, size);
  const width = note ? note.placement.width : board.room;
  if (x !== undefined) {
    sticker.x = x;
    sticker.y = y;
  } else if (input.command === 'sticker add') {
    const occupied = shapes.map(s => ({ x: s.x, y: s.y, width: s.w, height: s.h }));
    if (note) occupied.push({ x: 0, y: 0, width, height: SAFE.top });
    else occupied.push(...board.areas.values());
    const point = position({ width: w, height: h }, occupied, width, {}, null, note ? null : board.viewport);
    Object.assign(sticker, point);
  }
  if (sticker.x < 0 || sticker.x + w > width || sticker.y < 0 || sticker.y > (note ? SKETCH_MAX_H - h : 20000))
    throw Error('贴纸超出画板范围，请调整坐标或尺寸');
  Object.assign(sticker, { w, h });
}

function createStickerCommands({ notes, town, version, nativeImage, interfaceLanguage = () => 'zh-CN' }) {
  let pending;
  return async (input, board) => {
    const { position } = await import('./pen-paper.mjs');
    const { account, page, check } = board;
    const { date, stickers = [], stickerLibrary = [] } = page;
    const { command, sketch } = input;
    check();
    if (command === 'sticker import') {
      const name = input.name?.trim();
      if (!name || name.length > 120 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) throw Error('请用 --name 给图案取 1 到 120 个字的名称');
      const bytes = Buffer.from(input.data || '', 'base64');
      if (!bytes.length || bytes.length > IMAGE_MAX_BYTES || bytes.toString('base64') !== input.data)
        throw Error('请指定 8 MB 以内的贴纸图片');
      const { mime, width, height } = imageInfo(bytes, nativeImage);
      if (!width || !height) throw Error('无法读取贴纸图片');
      const result = await notes.sticker({ action: 'upload', owner: account.user.name, workDate: date, name, mime, data: input.data });
      check();
      if (!result?.ok || !USER_ART.test(result.art)) throw Error(result?.error || '未确认导入结果，请用 sticker list 核对');
      return { imported: true, art: result.art, name };
    }
    if (command === 'sticker delete') {
      const art = input.art, owner = account.user.id;
      if (!USER_ART.test(art) || !stickerLibrary.some(row => row.art === art))
        throw Error('只能删除本账号的自定义图案，请用 sticker list 查看 library 里的 art');
      if (input.version === undefined) {
        pending = null;
        const plan = await notes.deleteStickerArt(art);
        check();
        const token = crypto.randomUUID();
        pending = { token, owner, date, plan, expires: Date.now() + 120000 };
        return { preview: true, version: token, account: account.user.name, art, name: plan.name, dates: plan.dates,
          boardCount: plan.boardCount, sketchCount: plan.sketchCount, total: plan.boardCount + plan.sketchCount,
          impact: '永久删除图案和今天及历史手账里的全部同图贴纸。保留连线、文字和电脑源文件。确认范围后再传 --version，由本人在桌面确认。' };
      }
      const saved = pending;
      pending = null;
      const expired = () => Error('请重新用 sticker delete --art 图案编号 预览并核对删除范围');
      if (!saved || saved.owner !== owner || saved.date !== date || saved.plan.art !== art ||
          saved.token !== input.version || Date.now() >= saved.expires) throw expired();
      const plan = saved.plan;
      const confirmed = await town.confirmStickerDelete({ owner, accountName: account.user.name, plan });
      check();
      if (!confirmed) return { canceled: true, deleted: false, art };
      if (Date.now() >= saved.expires) throw expired();
      for (const sketch of plan.sketches) {
        if (sketch.day === date && !await town.canEditPaper(sketch.id))
          throw Error('相关涂鸦板正在编辑或留在桌面，请先保存并放回小镇，再重新预览');
      }
      check();
      if (Date.now() >= saved.expires) throw expired();
      const result = await notes.deleteStickerArt(art, plan);
      check();
      return { deleted: result.deleted, art, name: plan.name, removed: plan.boardCount + plan.sketchCount };
    }
    const add = command === 'sticker add', remove = command === 'sticker remove';
    const locale = interfaceLanguage();
    const library = [...stickerChoices(account.paperExtras, account.stickerSheets === true).map(art => ({
      art, name: text(locale, 'stickers.art_' + art.replaceAll('-', '_')),
    })),
      ...stickerLibrary.filter(row => USER_ART.test(row.art)).map(({ art, name }) => ({ art, name }))];
    const note = sketch === undefined ? null : page.notes.find(n => n.noteId === sketch && n.placement.color === SKETCH_COLOR);
    if (sketch !== undefined && !note) throw Error('这一天没有找到指定的涂鸦板');
    const sheet = note && readSheet(note, library);
    const shapes = sheet ? sheet.shapes : stickers;
    const rows = sheet ? shapes.filter(s => s.kind === 'sticker') : stickers;
    const scope = { date, ...(note ? { sketch } : {}) };
    const revision = note && version(note);
    const token = row => digest([account.user.id, date, row.id, row.version]);
    const describe = (row, rev) => ({ ...row, version: rev || token(row), ...(row.w === row.h ? { size: row.w } : {}) });
    check();
    if (command === 'sticker list') {
      return { ...scope, ...(note ? { version: revision, canvasHeight: canvasHeight(sheet, note.placement.height) } : {}),
        library, stickers: rows.map(s => describe(s, revision)) };
    }
    if (date !== account.today) throw Error('只能修改今天的贴纸');
    if (input.size !== undefined && (!Number.isSafeInteger(input.size) || input.size < 36 || input.size > 300))
      throw Error('贴纸 size 请用 36 到 300 之间的整数');
    if ((input.x !== undefined || input.y !== undefined) && (!Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.y)))
      throw Error('请同时给出贴纸的整数 x、y 坐标');
    // 新面板只列本版贴纸。已按旧编号编写的脚本仍可运行，历史绝版熊不允许再添加。
    if (add && !library.some(row => row.art === input.art) && !stickerChoices(account.paperExtras, false).includes(input.art))
      throw Error('请用 sticker list 查找当前账号可用的图案 art');
    if (add && !note && input.version !== undefined) throw Error('在小镇新增贴纸不用 version');
    if (command === 'sticker update' && [input.x, input.y, input.size].every(n => n === undefined))
      throw Error('请给出新的坐标或尺寸');
    const id = add ? (input.key === undefined ? crypto.randomUUID() : deriveStickerId(account, date, input.key, sketch)) : input.id;
    const current = rows.find(s => s.id === id);
    if (!add && !current) throw Error('这里没有找到指定的贴纸，请用 sticker list 核对');
    const receipt = (row, changed, rev, status = 'saved') => ({
      ...(note ? { canvasHeight: canvasHeight(sheet, note.placement.height) } : {}),
      ...scope, id, version: rev || (row && token(row)), sticker: row && describe(row, rev), changed, status,
    });
    if (note) {
      if (!await town.canEditPaper(sketch)) throw Error('这张涂鸦板正在编辑或留在桌面，请先完成编辑并放回小镇');
      check();
      const live = notes.getNote(sketch);
      if (!live || live.deleted || ['unsaved', 'conflict'].includes(live.status) || version(live) !== revision ||
          !input.version || (input.version !== revision && !(add && current)))
        throw Error('请先用 sticker list 读取涂鸦板最新的 version，并确认保存状态');
    } else if (current && !add && token(current) !== input.version) {
      throw Error('请先用 sticker list 读取这张贴纸最新的 version');
    }
    if (add && current) {
      const { w, h } = stickerSize(input.art, input.size ?? 96);
      if (current.art !== input.art || current.w !== w || current.h !== h ||
          (input.x !== undefined && current.x !== input.x) || (input.y !== undefined && current.y !== input.y))
        throw Error('这个 key 对应的贴纸与请求不同，请用 sticker list 核对');
      return receipt(current, false, revision, note?.status);
    }
    if (add && (shapes.some(s => s.id === id) || sheet?.edges.some(e => e.fromId === id || e.toId === id)))
      throw Error('这个编号已被涂鸦板上的其他组件占用');
    // 在界面里互拖仍保留原编号。重试同一次添加时不能在原处又贴一张。
    if (add && input.key !== undefined && (stickers.some(s => s.id === id) || page.notes.some(n =>
      n !== note && n.placement.color === SKETCH_COLOR && n.body.includes(id) &&
      readSheet(n, library).shapes.some(s => s.id === id)))) throw Error('这张贴纸已经移到别处，请先核对');
    const next = add ? { kind: 'sticker', id, art: input.art, weight: 6, rim: '#ffffff',
      seed: crypto.randomInt(1, 2147483647), ...stickerSize(input.art, 96) } : { ...current };
    if (!remove) {
      place(input, next, note, shapes, board, position);
      if (current && ['x', 'y', 'w', 'h'].every(k => current[k] === next[k]))
        return receipt(current, false, revision, note?.status);
    }
    if (!validSticker(next, library, !note && !add)) throw Error('这张贴纸的图案或摆放无效');
    check();
    if (!note) {
      const result = await notes.sticker({ action: 'place', owner: account.user.name, workDate: date,
        sticker: { ...next, version: current?.version ?? 0 }, remove });
      check();
      if (!result.ok) throw Error(result.error);
      return receipt(result.sticker, true);
    }
    if (add) sheet.shapes.push(next);
    else if (remove) detach(sheet, current);
    else Object.assign(current, next);
    if (!remove) extendCanvas(sheet, note.placement.height);
    const body = JSON.stringify(sheet);
    if (body.length > SKETCH_SAVE_MAX) throw Error('这张涂鸦板的内容太多，请精简后再试');
    notes.edit(sketch, body, 1);
    const result = await notes.flush();
    check();
    const saved = notes.getNote(sketch);
    if (result.unsaved.includes(sketch) || !saved || saved.body !== body || ['unsaved', 'conflict'].includes(saved.status))
      throw Error('未能确认涂鸦板已保存，请查看画板再试');
    return receipt(remove ? null : next, true, version(saved), saved.status || 'local');
  };
}

module.exports = { createStickerCommands, deriveStickerId };
