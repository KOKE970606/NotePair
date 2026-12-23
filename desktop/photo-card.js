// 相纸的内容与装饰各自独立；九宫格底纸由 CSS 延展，照片始终完整等比显示。
const CARD_FALLBACK = {
  dateLabel: 'Photo date',
  captionLabel: 'Photo caption',
  captionPlaceholder: 'Caption',
};
const cardWord = key => (typeof globalThis.NotePair?.t === 'function' ? globalThis.NotePair.t('photo.' + key) : CARD_FALLBACK[key]);

// 面板和照片墙共用原图框的提示。翻页或重开后，旧操作不再碰新图的按钮和纸条。
export async function savePhotoCopy(button, slip, save, current) {
  if (button.disabled || !current()) return;
  function show(key) {
    slip.dataset.msg = 'photo.' + key;
    slip.textContent = cardWord(key);
    slip.hidden = false;
  }
  button.disabled = true;
  show('developSaving');
  let result;
  try { result = await save(); } catch { result = null; }
  if (!current()) return;
  button.disabled = false;
  if (result?.canceled) slip.hidden = true;
  else show(result?.ok ? 'developSaved' : 'developFailed');
}

export function cardBox(img, available, naturalAspect = 4 / 3) {
  const base = Math.min(280, Math.max(190, available * 0.48));
  // 初次放入：照片最大 248×390，按原图比例收进纸卡；原文件不压缩。
  let photoW = img.frame ? base - 32 : base;
  let photoH = photoW / naturalAspect;
  if (photoH > 390) { photoH = 390; photoW = photoH * naturalAspect; }
  let w = (Number(img.width) || (img.frame ? Math.max(190, photoW + 32) : photoW)) * (Number(img.size) || 100) / 100;
  let h = (Number(img.height) || (img.frame ? Math.max(200, photoH + 90) : photoH)) * (Number(img.size) || 100) / 100;
  const deg = Number(img.rot) || 0;
  const rad = deg * Math.PI / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const outset = img.frame ? 18 : 0;
  const fit = Math.min(1, 1600 / h, Math.max(1, available - outset * 2) / (w * c + h * s));
  w *= fit; h *= fit;
  return { w, h, deg, aabbW: w * c + h * s + outset * 2, aabbH: w * s + h * c + outset * 2 };
}

export function makeCardContent(rot, img, assetUrl, onLabel, onCommit) {
  if (img.frame) {
    const paper = document.createElement('span');
    paper.className = 'polaroid__paper';
    paper.setAttribute('aria-hidden', 'true');
    rot.append(paper);
  }
  const pic = document.createElement('img');
  pic.className = 'photo__img';
  pic.src = assetUrl(img.asset);
  pic.alt = '';
  pic.draggable = false;
  rot.append(pic);
  if (!img.frame) return pic;

  const footer = document.createElement('span');
  footer.className = 'polaroid__footer';
  for (const [key, name, label] of [['labelDate', 'date', cardWord('dateLabel')], ['labelText', 'caption', cardWord('captionLabel')]]) {
    const isCaption = name === 'caption';
    const input = document.createElement(isCaption ? 'textarea' : 'input');
    input.className = `polaroid__${name}`;
    input.setAttribute('aria-label', label);
    input.value = img[key] ?? '';
    if (isCaption) {
      input.placeholder = cardWord('captionPlaceholder');
      input.rows = 1;
      // 备注与正文共用技术上限，不再按短标题截字。
      input.maxLength = 200_000;
    }
    input.spellcheck = false;
    input.autocomplete = 'off';
    if (!isCaption) input.maxLength = 10;
    let composing = false;
    const changed = () => {
      if (composing || input.readOnly) return;
      if (isCaption) {
        const next = input.value.replace(/</g, '＜').replace(/>/g, '＞');
        if (next !== input.value) {
          const caret = input.selectionStart;
          input.value = next;
          input.setSelectionRange(caret, caret);
        }
      }
      onLabel({ [key]: input.value });
    };
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; changed(); });
    input.addEventListener('input', changed);
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('blur', onCommit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && (!isCaption || e.ctrlKey || e.metaKey)) {
        e.preventDefault(); input.blur();
      }
    });
    footer.append(input);
  }
  rot.append(footer);
  decoratePhoto(rot, img);
  return pic;
}

export function decoratePhoto(rot, img) {
  if (!img.frame || img.frame === 'daisy') return;
  // 旧记录里的 daisy 不再画雏菊贴花，保留干净相纸边框。
  // 「颜色-tape」就是那种颜色的胶带；认不出的按绿的画。
  const color = /^(terracotta|yellow|blue|pink)-tape$/.exec(img.frame || '')?.[1] ?? 'sage';
  const layout = img.tapeLayout || (color === 'terracotta' ? 'top-right' : 'top');
  tape(color, `polaroid__tape polaroid__tape--${layout}`);
  if (img.tapeCount === 2) tape(color, `polaroid__tape polaroid__tape--second${layout === 'sides' ? '-right' : ''}`);
  // 固定相纸的胶带与贴内、画板上的胶带是同一套画法，不再用位图。
  function tape(color, className) {
    const el = document.createElement('span');
    el.className = `${className} polaroid__tape--${color}`;
    el.setAttribute('aria-hidden', 'true');
    rot.append(el);
  }
}
