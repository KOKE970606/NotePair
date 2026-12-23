// 复用涂鸦板的 SVG、字体和原图逐段绘制。PNG 只用一个压缩流，避免创建四万像素高的位图。
const path = require('node:path');
const { createDeflate, crc32 } = require('node:zlib');
const { once } = require('node:events');
const { canvasHeight, USER_ART } = require('./doodle-templates.js');
const { NOTE_ID } = require('./note-kinds.cjs');

function chunk(type, bytes) {
  const buffer = Buffer.alloc(12 + bytes.length);
  buffer.writeUInt32BE(bytes.length);
  buffer.write(type, 4, 'ascii');
  bytes.copy(buffer, 8);
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
  return buffer;
}

async function encodePng(width, height, capture, onRows) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header)];
  const zip = createDeflate({ level: 4, chunkSize: 65536 });
  zip.on('data', data => parts.push(chunk('IDAT', data)));
  try {
    for (let top = 0; top < height; top += 1024) {
      const rows = Math.min(1024, height - top);
      const { bitmap, stride } = await capture(top, rows);
      if (stride < width * 4 || bitmap.length < stride * rows) throw Error('导出尺寸不完整');
      // Windows 的 NativeImage 按 BGRA 排列。白底不需要透明通道，逐行使用 PNG 的 Sub 过滤。
      const data = Buffer.allocUnsafe((width * 3 + 1) * rows);
      let dst = 0;
      for (let row = 0; row < rows; row++) {
        data[dst++] = 1;
        let r = 0, g = 0, b = 0;
        for (let x = 0, i = row * stride; x < width; x++, i += 4) {
          data[dst++] = bitmap[i + 2] - r;
          data[dst++] = bitmap[i + 1] - g;
          data[dst++] = bitmap[i] - b;
          r = bitmap[i + 2]; g = bitmap[i + 1]; b = bitmap[i];
        }
      }
      if (!zip.write(data)) await once(zip, 'drain');
      onRows?.(top + rows, height);
    }
    const done = once(zip, 'end');
    zip.end();
    await done;
    parts.push(chunk('IEND', Buffer.alloc(0)));
    return Buffer.concat(parts);
  } finally { zip.destroy(); }
}

async function renderSketch({ BrowserWindow, store, item, owner, scale, locale, check, onRows }) {
  const sheet = JSON.parse(item.body);
  if (sheet?.kind !== 'sketch' || sheet.v !== 1 || ![1, 2].includes(scale) ||
      !Number.isInteger(item.width) || item.width < 460 || item.width > 1080) throw Error('请先核对涂鸦板和导出倍率');
  const width = item.width * scale, height = canvasHeight(sheet, item.height) * scale;
  if (!Number.isInteger(height) || height < 280 || height > 40000) throw Error('画布高度超出范围');
  check();
  const win = new BrowserWindow({
    width: 640, height: 480, show: false, frame: false, focusable: false, skipTaskbar: true,
    backgroundColor: '#ffffff', webPreferences: { sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false, offscreen: true },
  });
  const page = win.webContents;
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', event => event.preventDefault());
  const timer = setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 75000);
  try {
    await win.loadFile(path.join(__dirname, 'sketch-export.html'));
    // 函数名固定，正文和图片只作为 JSON 数据参数传入。离屏页没有 preload 或 IPC。
    const invoke = (fn, ...args) => {
      check();
      return page.executeJavaScript(fn + '(...JSON.parse(' + JSON.stringify(JSON.stringify(args)) + '))');
    };
    const seen = new Set();
    for (const shape of sheet.shapes) {
      const image = shape.kind === 'image';
      if (!image && !(shape.kind === 'sticker' && USER_ART.test(shape.art))) continue;
      const id = image ? shape.assetId : shape.art;
      if (seen.has(shape.kind + id)) continue;
      seen.add(shape.kind + id);
      check();
      if (image && !NOTE_ID.test(id)) throw Error('图片编号无效');
      const url = image ? await store.sketchImageUrl(item.id, id)
        : (await store.sticker({ action: 'read', owner, workDate: item.day, art: id }))?.url;
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(url)) throw Error('涂鸦板有图片或贴纸尚未读到，请同步后再导出');
      await invoke('putPicture', shape.kind, id, url);
    }
    const ratio = await invoke('preparePrint', { id: item.id, body: item.body, width: item.width, height: height / scale }, locale);
    const w = Math.ceil(width / ratio) + 10, h = Math.ceil(1024 / ratio);
    win.setContentSize(w, h);
    const png = await encodePng(width, height, async (y, rows) => {
      const index = 1 + y / 1024;
      // 三色通道各用四档，容忍不同屏幕色彩配置造成的少量偏差。
      const rgb = [index >> 4, (index >> 2) & 3, index & 3].map(n => n * 85);
      await invoke('drawStrip', width, 1024, scale, y, rgb);
      return new Promise((resolve, reject) => {
        const finish = result => {
          clearTimeout(deadline);
          page.removeListener('paint', onPaint);
          if (result) resolve(result);
          else reject(Error('导出分段未就绪，请重试'));
        };
        const deadline = setTimeout(() => finish(null), 5000);
        const onPaint = (_event, _dirty, frame) => {
          const factor = frame.getScaleFactors()[0];
          const size = frame.getSize(factor);
          if (size.height < rows || size.width < width + 3) return;
          const bitmap = frame.toBitmap({ scaleFactor: factor });
          if (bitmap.length !== size.width * size.height * 4) return;
          const marker = (width + 2) * 4;
          if (rgb.some((channel, i) => Math.abs(bitmap[marker + 2 - i] - channel) > 30)) return;
          finish({ bitmap, stride: size.width * 4 });
        };
        page.on('paint', onPaint);
        page.invalidate();
      });
    }, onRows);
    check();
    return { png, width, height };
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { renderSketch, encodePng };
