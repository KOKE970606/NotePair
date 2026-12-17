// 智能体和人共用桌面会话、本机暂存和补交队列。只收下列动作，不开放任意主机请求。
const crypto = require('node:crypto');
const { COLORS, BODY_MAX, DRINK_KEYS, DRINK_COLORS, WATER_COLOR } = require('./note-kinds.cjs');
const { listen } = require('./cli/transport.cjs');

const layout = ['width', 'height', 'x', 'y'];
const commands = new Map([
  ['status', []],
  ['note list', ['date', 'query']],
  ['note read', ['date', 'id']],
  ['note create', ['text', 'color', 'near', ...layout]],
  ['note update', ['id', 'version', 'text', 'color', ...layout]],
  ['note append', ['id', 'version', 'text']],
  ['note star', ['id', 'version']],
  ['note unstar', ['id', 'version']],
  ['drink', ['items']],
  ['photo add', ['name', 'data', 'caption', 'near', ...layout]],
  ['journal day', ['date']],
  ['kb list', []],
  ['kb read', ['id']],
  ['stats', ['year']],
]);

function validate(input) {
  const fields = commands.get(input?.command);
  if (!fields) throw Error('不认识这个动作，请运行 guide');
  if (input.command === 'drink' && (!Array.isArray(input.items) || !input.items.length ||
      !input.items.every(key => DRINK_KEYS.includes(key)))) throw Error('请用 drink 加饮品名，可选 water、coffee、milk、tea');
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue;
    if (!fields.includes(key)) throw Error('这个动作不接受参数 ' + key);
    if (key === 'items') continue;
    if (layout.includes(key) ? !Number.isSafeInteger(value) : typeof value !== 'string') throw Error('参数格式有误 ' + key);
  }
  const photo = input.command === 'photo add';
  for (const [field, min, max] of [['width', 220, 760], ['height', 180, 940]]) {
    if (input[field] !== undefined && (input[field] < (photo ? 80 : min) || input[field] > (photo ? 2000 : max)))
      throw Error(field + ' 超出范围，请查看 guide');
  }
  if (input.color !== undefined && !COLORS.includes(input.color)) throw Error('请使用手账熊的五种纸色');
  if (input.near !== undefined && (input.x !== undefined || input.y !== undefined)) throw Error('就近摆放与指定坐标只能选一个');
}

// 本机稿还没发到主机时也能判断有没有改过，主机回执本身不会让编号过期。
function version(note) {
  return crypto.createHash('sha256').update(JSON.stringify([note.noteId, note.body, note.formatVersion,
    note.placement])).digest('hex').slice(0, 24);
}

// Electron 的 nativeImage 只解出 PNG 和 JPEG。动图读画布尺寸，原始帧仍交给小镇的 img 显示。
function imageInfo(bytes, nativeImage) {
  const header = bytes.toString('latin1', 0, 12);
  if (/^GIF8[79]a/.test(header) && bytes.length >= 26 && bytes.includes(0x2c, 13) && bytes.includes(0x3b, 24)) {
    return { mime: 'image/gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (/^RIFF....WEBP/s.test(header) && bytes.length >= 30 && bytes.readUInt32LE(4) + 8 === bytes.length) {
    const mime = 'image/webp';
    const type = bytes.toString('ascii', 12, 16);
    if (type === 'VP8X') return { mime, width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    if (type === 'VP8L' && bytes[20] === 0x2f) {
      const size = bytes.readUInt32LE(21);
      return { mime, width: (size & 16383) + 1, height: ((size >>> 14) & 16383) + 1 };
    }
    if (type === 'VP8 ' && bytes.readUIntLE(23, 3) === 0x2a019d) {
      return { mime, width: bytes.readUInt16LE(26) & 16383, height: bytes.readUInt16LE(28) & 16383 };
    }
  }
  const mime = header.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png' : header.startsWith('\xff\xd8\xff') ? 'image/jpeg' : null;
  if (!mime) throw Error('只支持 PNG、JPEG、GIF 和 WebP 图片');
  return { mime, ...nativeImage.createFromBuffer(bytes).getSize() };
}

function photoInput(input, nativeImage) {
  if (!input.name?.trim() || input.name.length > 158 || /[<>\\/?%]|\.\./.test(input.name)) throw Error('请简化图片文件名');
  if (!input.data || (input.caption?.length || 0) > BODY_MAX) throw Error('没有图片或批注过长');
  const bytes = Buffer.from(input.data, 'base64');
  if (bytes.length > 8 * 1024 * 1024 || bytes.toString('base64') !== input.data) throw Error('请使用 8 MB 以内的图片');
  const { mime, width, height } = imageInfo(bytes, nativeImage);
  if (!width || !height) throw Error('无法读取这张图片，试试转成 PNG');
  return { mime, dimensions: { width, height } };
}

function createPen({ notes, town, nativeImage, available, now = () => new Date() }) {
  return async input => {
    validate(input);
    const { unpack, writePaper, setPaperStar, paperSize, photoSize, bounds, position, paperLocation } = await import('./pen-paper.mjs');
    const { command, id } = input;
    const account = notes.snapshot();
    const check = () => {
      const state = notes.snapshot();
      if (!available() || !account.user || state.user?.id !== account.user.id || state.needsLogin || state.today !== account.today)
        throw Error('当前账号或日期不可用，请先打开手账熊并确认登录');
    };
    check();
    const page = await notes.penDay(input.date);
    check();
    const { date } = page;
    const room = Math.max(220, Math.min(20000, town.paperWidth()));
    if (command === 'status') return { today: date, account: account.user.name, width: room, colors: COLORS };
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
    const note = page.notes.find(n => n.noteId === id);
    function describe(n, full) {
      const { text, marks } = unpack(n);
      return { id: n.noteId, version: version(n), status: n.status || 'saved', starred: !!marks.starNote, ...n.placement,
        ...(full ? { text, marks } : { preview: text.slice(0, 90) }) };
    }
    if (command === 'note read') {
      if (!note) throw Error('这一天没有找到这张贴');
      return { date, note: describe(note, true) };
    }
    if (command === 'journal day' || command === 'note list') {
      const query = input.query?.toLowerCase();
      const match = value => !query || value.toLowerCase().includes(query);
      return { date,
        notes: page.notes.filter(n => match(unpack(n).text)).map(n => describe(n, command === 'journal day')),
        photos: page.assets.filter(a => match(a.name + '\n' + a.placement.labelText))
          .map(a => ({ id: a.assetId, name: a.name, ...a.placement, status: a.status || 'saved' })) };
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
    for (const a of page.assets) areas.set(a.assetId, bounds(a.placement, room));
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
    const create = command === 'note create';
    const append = command === 'note append';
    if (!create) {
      if (!note || !COLORS.includes(note.placement.color))
        throw Error('只能修改今天的普通便利贴');
      if (note.status === 'conflict' || note.status === 'unsaved') throw Error('请先在手账熊里处理这张贴的保存问题');
      if (!await town.canEditPaper(id)) throw Error('这张贴正在编辑或留在桌面，请先完成编辑并放回小镇');
      check();
      const current = notes.getNote(id);
      if (!current || current.status === 'conflict' || current.status === 'unsaved' ||
          version(current) !== input.version || version(note) !== input.version)
        throw Error('请先用 note read 读取最新的贴，再用返回的 version 修改');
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
    const rewriting = input.text !== undefined || create || append;
    if (!rewriting && !layout.some(k => input[k] !== undefined) && !input.color) throw Error('请给出要修改的文字或摆放');
    const body = rewriting ? writePaper(input.text, note, append ? 'append' : 'replace') : note.body;
    const old = note?.placement;
    const size = rewriting || input.width !== undefined
      ? paperSize(unpack({ body, formatVersion: rewriting ? 2 : note.formatVersion }).text, room, input.width, input.height)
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
      if (rewriting) notes.edit(id, body, 2);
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

function paperColor(notes) {
  const counts = COLORS.map(c => notes.filter(n => n.placement.color === c).length);
  const least = Math.min(...counts);
  const choices = COLORS.filter((_, i) => counts[i] === least);
  return choices[crypto.randomInt(choices.length)];
}

module.exports = { createPen, imageInfo, openPen: (root, options) => listen(root, createPen(options)) };
