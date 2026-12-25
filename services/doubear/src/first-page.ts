import { randomUUID } from 'node:crypto';
import type { NoteStore } from './notes.ts';
import type { Sticker } from './stickers.ts';

// 只接受画板的可用尺寸和语言。内容固定由主机生成，不把示例相纸、提示词写进用户手账。
export type FirstPage = { width: number; height: number; planeX: number; language: 'zh-CN' | 'en' };
const starters = { en: '〓②Today’s plans\n☐ \n\n〓③A little thought\n', 'zh-CN': '〓②今天想做的事\n☐ \n\n〓③随手记\n' };

/** 排版和改签名不算写了手账。第一笔写进去后按普通便利贴整理。 */
export function blankFirstNote(row: { note_id: string; format_version: number; body: string }) {
  if (!row.note_id.startsWith('first-note-') || row.format_version !== 2) return false;
  try { return Object.values(starters).includes(JSON.parse(row.body).text); }
  catch { return false; }
}

export function validPage(value: FirstPage) {
  return Number.isSafeInteger(value.width) && value.width >= 460 && value.width <= 20000
    && Number.isSafeInteger(value.height) && value.height >= 200 && value.height <= 20000
    && Number.isSafeInteger(value.planeX) && value.planeX >= 0 && value.planeX <= value.width
    && (value.language === 'zh-CN' || value.language === 'en');
}

export function firstPagePending(store: NoteStore, owner: string) {
  return store.db.prepare('SELECT first_page_pending AS pending FROM users WHERE id = ?').get(owner)?.pending === 1;
}

export function openFirstPage(store: NoteStore, owner: string, date: string, view: FirstPage) {
  return store.tx(() => {
    const claimed = store.db.prepare('UPDATE users SET first_page_pending = 0 WHERE id = ? AND first_page_pending = 1').run(owner);
    if (!claimed.changes) return false;
    // 新账号若已从 CLI、旧设备或其他窗口开始记录，就留给用户自己排版。撕掉的纸也算用过。
    for (const table of ['notes', 'note_assets', 'board_stickers', 'note_day_meta']) {
      if (store.db.prepare('SELECT 1 FROM ' + table + ' WHERE user_id = ? LIMIT 1').get(owner)) return false;
    }

    const { width, height, planeX } = view;
    const en = view.language === 'en';
    const wide = width >= 850, narrow = width < 988, short = height < 610;
    const dayY = wide ? (short ? 202 : 282) : 209;
    const dayX = wide && !narrow ? 23 : 5;
    const dayW = wide ? Math.min(338, width - 561) : Math.min(365, width - 42);
    const w = wide ? Math.min(544, width - dayW - 99) : Math.max(460, Math.min(width - 32, 534));
    const x = wide ? width - w - (narrow ? 16 : 39) : (width - w) / 2;
    const y = wide ? (short ? 114 : 181) : dayY + 300;
    const left = w >= 520 ? 32 : 23, bear = w >= 521 ? 205 : 173;
    const art = (art: string, x: number, y: number, w: number, h: number): Sticker => ({
      kind: 'sticker', art, id: randomUUID(), x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h),
      seed: 65, weight: 0, rim: '#ffffff',
    });
    const text = (text: string, y: number, w: number, size: number, ink: string, band?: string) => ({
      id: randomUUID(), kind: 'text', text, sampleText: text, x: left, y, w, h: Math.ceil(size * 1.38) + 3,
      fill: '', seed: 312, stroke: ink, textColor: ink, fontSize: size,
      ...(band ? { highlight: true, highlightColor: band } : {}),
    });
    const sheet = {
      kind: 'sketch', v: 1, title: en ? 'First page' : '第一笔',
      shapes: [
        text(en ? 'Write with your AI' : '让你的 AI 写下第一笔', 41, w - left - 16, 30, '#39322b', '#ffce46'),
        text(en ? 'Click the paper plane' : '点右上角的纸飞机', 126, w - 200, 21, '#35566b', '#a7d8e9'),
        text(en ? 'Send the blue note to your AI.' : '把蓝纸上的话发给 AI。', 173, w - 198, en ? 15 : 21, '#514135'),
        art('you-flight', w - bear - 12, 46, bear, bear * 1248 / 1280), art('ink', left + 4, 224, 74, 30),
      ], edges: [], strokes: [],
    };
    const note = {
      version: 2, marks: { v: 1, hl: {} }, images: [],
      text: starters[view.language],
    };
    function paper(noteId: string, body: string, formatVersion: number, color: string, x: number, y: number, width: number, height: number, z: number) {
      const result = store.create(owner, { opId: randomUUID(), noteId, workDate: date, body, formatVersion,
        placement: { x, y, width, height, color, z } });
      if ('error' in result || !result.created) throw Error('未能摆好首日纸张');
    }
    paper('water-' + date, '', 1, '#cfe8f4', wide && !narrow ? 15 : 5, wide ? dayY - 88 : 116, 380, 180, 1);
    paper('first-note-' + randomUUID(), JSON.stringify(note), 2, '#fff0ad', dayX, dayY, dayW, short ? 235 : 259, 2);
    paper(randomUUID(), JSON.stringify(sheet), 1, '#ffffff', x, y, w, 280, 3);

    // 弯箭头的尖端对齐这台电脑真实的纸飞机按钮；一旦摆好，不再跟着窗口改动用户排版。
    const arrowW = wide ? (short ? 77 : 100) : 86;
    const arrowX = Math.max(0, Math.min(width - arrowW, planeX - arrowW * 23 / 112));
    const logoW = Math.min(wide ? (narrow ? 254 : 282) : 212, Math.max(135, arrowX - 59));
    const logoX = Math.max(5, Math.min(Math.round(width * .475 - logoW / 2), arrowX - logoW - 54));
    const logoY = wide ? (short ? 12 : 36) : 15;
    for (const sticker of [
      art('notepair', logoX, logoY, logoW, logoW * 264 / 868),
      art('spark', logoX + logoW - 5, logoY - 6, 43, 38),
      art('arrow-rise', arrowX, 9, arrowW, arrowW * 128 / 112),
    ]) {
      const result = store.changeSticker(owner, date, { opId: randomUUID(), workDate: date, id: sticker.id, baseVersion: 0, sticker });
      if ('error' in result) throw Error('未能摆好首日贴纸');
    }
    return true;
  });
}
