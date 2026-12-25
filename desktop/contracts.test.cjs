// 跨端契约测试（仅用于本地/CI 校验，不进入 desktop/package.json build.files）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DESKTOP = __dirname;
const SERVER = path.resolve(DESKTOP, '..', 'services', 'doubear', 'src');
const readDesktop = name => fs.readFileSync(path.join(DESKTOP, name), 'utf8');
const readServer = name => fs.readFileSync(path.join(SERVER, name), 'utf8');
const evalLiteral = (src, pattern, label) => {
  const m = src.match(pattern);
  assert.ok(m, `未找到契约定义：${label}`);
  return new Function(`return (${m[1]});`)();
};

test('契约：note-kinds.cjs 与服务端 notes.ts 的尺寸上限与涂鸦板范围一致', () => {
  const kinds = require('./note-kinds.cjs');
  const notesLocal = readDesktop('notes-local.cjs');
  const notesTs = readServer('notes.ts');
  const dLimits = evalLiteral(notesLocal, /const LIMITS = (\{[^;]+\});/, 'desktop LIMITS');
  const sLimits = evalLiteral(notesTs, /const LIMITS = (\{[\s\S]*?\}) as const;/, 'server LIMITS');
  assert.deepEqual(dLimits, sLimits);

  const dSketch = evalLiteral(notesLocal, /const SKETCH_LIMITS = (\{[^;]+\});/, 'desktop SKETCH_LIMITS');
  const sSketch = evalLiteral(notesTs, /const SKETCH_LIMITS = (\{[\s\S]*?\}) as const;/, 'server SKETCH_LIMITS');
  assert.deepEqual(dSketch, sSketch);

  const { IMAGE_MAX_BYTES } = require('./image-format.cjs');
  assert.equal(IMAGE_MAX_BYTES, 8 * 1024 * 1024);
  assert.ok(notesTs.includes('8 * 1024 * 1024') || notesTs.includes('8_388_608') || readServer('stickers.ts').includes('8 * 1024 * 1024'));
  assert.equal(kinds.BODY_MAX, 200_000);
  assert.ok(notesTs.includes('200_000') || notesTs.includes('BODY_MAX'));
});

test('契约：相纸 FRAMES、TAPE_LAYOUTS 与桌面端一致', () => {
  const notesTs = readServer('notes.ts');
  const sFrames = evalLiteral(notesTs, /const FRAMES = new Set\((\[[^\]]+\])\);/, 'server FRAMES');
  const sLayouts = evalLiteral(notesTs, /const TAPE_LAYOUTS = new Set\((\[[^\]]+\])\);/, 'server TAPE_LAYOUTS');
  assert.deepEqual(sFrames, ['', 'sage-tape', 'daisy', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape']);
  assert.deepEqual(sLayouts, ['top', 'top-left', 'top-right', 'sides']);
  const photoCard = readDesktop('photo-card.js');
  for (const color of ['terracotta', 'yellow', 'blue', 'pink', 'sage']) assert.ok(photoCard.includes(color), `photo-card 应支持 ${color}`);
  assert.ok(photoCard.includes('daisy'));
  assert.ok(photoCard.includes('sides'));
  assert.ok(photoCard.includes('top-right'));
});

test('契约：天气心情 DAY_WEATHER / DAY_MOOD 在 town-stamps.js 与 notes.ts 一致', () => {
  const stampsJs = readDesktop('town-stamps.js');
  const notesTs = readServer('notes.ts');
  const sWeather = evalLiteral(notesTs, /export const DAY_WEATHER = (\[[^\]]+\]);/, 'DAY_WEATHER');
  const sMood = evalLiteral(notesTs, /export const DAY_MOOD = (\[[^\]]+\]);/, 'DAY_MOOD');
  const wBlock = stampsJs.match(/weather:\s*\{([\s\S]*?)\n  \},/)[1];
  const mBlock = stampsJs.match(/mood:\s*\{([\s\S]*?)\n  \},/)[1];
  const dWeather = ['', ...[...wBlock.matchAll(/^\s*([a-z]+):/gm)].map(m => m[1])];
  const dMood = ['', ...[...mBlock.matchAll(/^\s*([a-z]+):/gm)].map(m => m[1])];
  assert.deepEqual(dWeather, sWeather);
  assert.deepEqual(dMood, sMood);
});

test('契约：来信 LETTER_LIMITS 在 letter-reads.cjs 与 letters.ts 一致', () => {
  const letterReads = readDesktop('letter-reads.cjs');
  const lettersTs = readServer('letters.ts');
  const dMax = evalLiteral(letterReads, /const TEXT_MAX = (\{[^;]+\});/, 'TEXT_MAX');
  const sLimits = evalLiteral(lettersTs, /export const LETTER_LIMITS = (\{[^;]+\}) as const;/, 'LETTER_LIMITS');
  for (const k of ['series', 'title', 'opening', 'change']) assert.equal(dMax[k], sLimits[k], `LETTER_LIMITS.${k}`);
  assert.equal(sLimits.changes, 6);
});

test('契约：知识库 UNTAGGED / MIN_SUMMARY 在 kb.js 与 kb.ts 一致', () => {
  const kbJs = readDesktop('kb.js');
  const kbTs = readServer('kb.ts');
  assert.equal(kbJs.match(/const UNTAGGED = '([^']+)';/)[1], kbTs.match(/export const UNTAGGED = '([^']+)';/)[1]);
  assert.equal(Number(kbJs.match(/const MIN_SUMMARY = (\d+);/)[1]), Number(kbTs.match(/export const MIN_SUMMARY = (\d+);/)[1]));
});

test('契约：四页贴纸与原有 42 枚图案在桌面和主机上使用相同编号', async () => {
  const stickerTs = readServer('stickers.ts');
  const original = evalLiteral(stickerTs, /const BUILTIN = new Set\((\[[\s\S]*?\])\);/, 'server BUILTIN');
  const counts = evalLiteral(stickerTs, /const SHEET_COUNTS = (\{[^;]+\});/, 'server SHEET_COUNTS');
  const { validSticker } = await import('../services/doubear/src/stickers.ts');
  const { stickerChoices, stickerArt } = require('./doodle-templates.js');
  const sheets = Object.entries(counts).flatMap(([page, count]) =>
    Array.from({ length: count }, (_, i) => 'np-' + page + '-' + String(i + 1).padStart(2, '0')));
  assert.equal(original.length, 42);
  assert.equal(sheets.length, 119);
  assert.deepEqual([...stickerArt].sort(), [...original, ...sheets].sort());
  assert.deepEqual([...stickerChoices(true, true)].sort(), [...sheets].sort());
  assert.deepEqual(stickerChoices(true, false), original.slice(0, 39));
  assert.equal(stickerChoices(false).length, 15);
  for (const art of stickerArt) {
    assert.ok(validSticker({ kind: 'sticker', id: 's', art, x: 0, y: 0, w: 60, h: 60, weight: 6, rim: '#ffffff', seed: 1 }), art);
  }
});

test('契约：marks/noteFlags 字段与流程图占位字 flowPlaceholders 两端一致', () => {
  const notesTs = readServer('notes.ts');
  const notesLocal = readDesktop('notes-local.cjs');
  const reviewTs = readServer('note-review.ts');
  const tplJs = readDesktop('doodle-templates.js');
  for (const flag of ['autoCarry', 'skipReview']) {
    assert.ok(notesTs.includes(flag), `notes.ts 应含 ${flag}`);
    assert.ok(notesLocal.includes(flag), `notes-local.cjs 应含 ${flag}`);
  }
  const sPlaceholders = evalLiteral(reviewTs, /const flowPlaceholders = (\[[^\]]+\]);/, 'server flowPlaceholders');
  const dPlaceholders = evalLiteral(tplJs, /flow: \['流程图', (\[[^\]]+\])\],/, 'desktop flow placeholders');
  assert.deepEqual(dPlaceholders, sPlaceholders);
});

test('契约：image-format.cjs 魔数校验、GIF/WebP 尺寸解析与非法输入拒收', () => {
  const { IMAGE_MAX_BYTES, detectImageMime, validBase64Image, imageInfo } = require('./image-format.cjs');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x40, 0x00, 0x20, 0x00, 0, 0, 0]), Buffer.from([0x2c]), Buffer.alloc(11), Buffer.from([0x3b])]);
  const vp8x = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8X'), Buffer.alloc(8), Buffer.from([0x77, 0x00, 0x00, 0x3b, 0x00, 0x00])]);
  vp8x.writeUInt32LE(vp8x.length - 8, 4);

  assert.equal(detectImageMime(png), 'image/png');
  assert.equal(detectImageMime(jpg), 'image/jpeg');
  assert.equal(detectImageMime(gif), 'image/gif');
  assert.equal(detectImageMime(vp8x), 'image/webp');
  assert.equal(validBase64Image('image/png', png.toString('base64')), true);
  assert.equal(validBase64Image('image/jpeg', png.toString('base64')), false, 'MIME 与文件头不符应拒收');
  assert.equal(validBase64Image('image/png', 'not-valid-base64!!!'), false);
  assert.equal(validBase64Image('image/png', png.toString('base64'), 4), false, '超限应拒收');
  assert.deepEqual(imageInfo(gif), { mime: 'image/gif', width: 64, height: 32 });
  assert.deepEqual(imageInfo(vp8x), { mime: 'image/webp', width: 120, height: 60 });
  assert.throws(() => imageInfo(Buffer.from('not-an-image')), /只支持 PNG、JPEG、GIF 和 WebP/);
  assert.equal(IMAGE_MAX_BYTES, 8 * 1024 * 1024);
});

test('契约：desktop/package.json build.files 含新运行模块且严禁混入测试文件', () => {
  const pkg = JSON.parse(readDesktop('package.json'));
  const files = pkg.build.files;
  for (const required of ['image-format.cjs', 'kb-window.cjs', 'town-review.js',
    'pen-board.cjs', 'pen-photo.cjs', 'pen-sticker.cjs']) {
    assert.ok(files.includes(required), `build.files 缺少 ${required}`);
  }
  const leaked = files.filter(name => /\.test\./i.test(name) || /contracts\.test/i.test(name) || /__fixtures__|fixture/i.test(name));
  assert.deepEqual(leaked, [], `build.files 不得包含测试文件：${leaked.join(', ')}`);
});

test('九套中英模板的默认和一至四区在主机均是空稿，改字后保留原文与明确关系', async () => {
  const { sketchDraft } = await import('../services/doubear/src/note-review.ts');
  const { catalog, makeCard } = require('./doodle-cards.js');
  const day = '2026-01-01';
  for (const { kind } of catalog) {
    for (const locale of ['zh-CN', 'en']) for (const n of [undefined, 1, 2, 3, 4]) {
      assert.equal(sketchDraft(makeCard({ kind, locale, day, n }).body), '', [kind, locale, n].join('/'));
    }
  }
  const draft = (kind, edits) => sketchDraft(makeCard({ kind, day, locale: 'en', edits }).body);
  assert.equal(draft('week', { main: '我的安排' }), '');
  assert.equal(draft('week', { job0a: '去看牙' }), '涂鸦板\n• 去看牙');
  assert.equal(draft('week', { job0a: '确认摊位' }), '涂鸦板\n• 确认摊位', '不能按另一语种的示例过滤用户文字');
  assert.equal(draft('week', { job0a: 'Book spot' }), '');
  assert.equal(draft('flow', { toporch: '带伞' }), '', '不能用未改的示例端点推断用户关系');
  const endpoints = { rain: '下雪吗？', porch: '在家看书' };
  assert.equal(draft('flow', endpoints), '涂鸦板\n• 下雪吗？\n• 在家看书\n下雪吗？ → 在家看书');
  assert.equal(draft('flow', { ...endpoints, toporch: '雪天' }), '涂鸦板\n• 下雪吗？\n• 在家看书\n下雪吗？ → 在家看书（雪天）');
});
