// F27 涂鸦板多实例渲染与交互引擎（无打包器、经典脚本，复用 rough.js 与 perfect-freehand）。
/* global rough, PerfectFreehand, api, select, announce, isHistory, state, floatId, SKETCH_COLOR, STAR_KEY, kbVisible */

const sketchEditors = new Map();
// 图片沿用组件快照的随机令牌，面板取回快照前即可按鼠标位置选定目标。
const sketchImageClipType = 'application/x-doubear-doodle-image';
function isSketchImagePaste(event) {
  return event.clipboardData?.getData(sketchImageClipType) || '';
}
const sketchZoomSteps = [5, 10, 15, 20, 25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];
const sketchLocaleRefreshers = new Set();
const sketchWord = (key, params) => NotePair.t('sketchTools.' + key, params);
const sketchDefaultTitle = title => !title || title === '涂鸦板' || title === '草图纸';
const sketchDisplayTitle = title => sketchDefaultTitle(title) ? NotePair.t('doodle.untitled') : title;
const SKETCH_ERRORS = {
  '纸张或账号已变化，请重新放图': 'errImageChanged',
  '当前窗口无法保存图片': 'errWindowSave',
  '图片放在今天的手账上': 'errTodayOnly',
  '请使用 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片': 'errImageInvalid',
  '只支持 PNG、JPEG、WebP 或 GIF': 'unsupportedFormat',
  '图片超过 8 MB': 'tooLarge',
  '请先登录同一账号后保存图片': 'errSignIn',
  '本机暂存失败，图片没有收下；原文件仍在原处': 'errStageFailed',
  '还有未保存的内容，请先保存再移动图片': 'waitSaveBeforeMove',
  '纸张或图片还没同步好，请稍后再试': 'waitSaveBeforeMove',
  '请在今天的涂鸦板上插入图片': 'errTodayOnly',
  '图片数据读不出来': 'readImageFailed',
  '图片数据是空的': 'readImageFailed',
};
const sketchError = (message, fallbackKey) => sketchWord(Object.hasOwn(SKETCH_ERRORS, message) ? SKETCH_ERRORS[message] : fallbackKey);
function sketchTemplateDockLabel() {
  return NotePair.t('doodle.dockLabel');
}
function syncSketchTemplateButton(btn) {
  if (!btn) return;
  btn.setAttribute('aria-label', NotePair.t('action.templates'));
  const label = btn.querySelector('.sketch-templates-label');
  if (label) label.textContent = sketchTemplateDockLabel();
}
NotePair.onChange(() => {
  for (const update of sketchLocaleRefreshers) update();
});

function parseSketchBody(raw) {
  const empty = { kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] };
  if (typeof raw !== 'string' || !raw.trim()) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      kind: 'sketch',
      v: 1,
      title: typeof parsed.title === 'string' && parsed.title.trim() && parsed.title.trim() !== '草图纸' ? parsed.title.trim().slice(0, 24) : '涂鸦板',
      shapes: Array.isArray(parsed.shapes) ? parsed.shapes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
      strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
      ...(Number.isSafeInteger(parsed.canvasHeight) && parsed.canvasHeight > 0
        ? { canvasHeight: Math.min(parsed.canvasHeight, DoodleTemplates.canvasMaxHeight) } : {}),
      ...(typeof parsed.starNote === 'string' && STAR_KEY.test(parsed.starNote) ? { starNote: parsed.starNote } : {}),
      ...(parsed.autoCarry === true ? { autoCarry: true } : {}),
      ...(parsed.skipReview === true ? { skipReview: true } : {}),
    };
  } catch {
    return empty;
  }
}

function mountSketchEditor(node, item, preview = false, previewPictures = []) {
  if (!node || !item || sketchEditors.has(item.id)) return;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SKETCH_SAVE_MAX = 190_000;
  const MAX_UNDO = 60;
  const SNAP_DISTANCE = 14;
  const safe = String(item.id).replace(/[^A-Za-z0-9_-]/g, '');
  const texId = `crayonTex-${safe}`;
  const miniTexId = `crayonTexMini-${safe}`;
  const thumbTexId = `crayonTexThumb-${safe}`;

  const PEN_PRESETS = {
    'pen-fine':   { size: 4.6,  thinning: 0.45, smoothing: 0.55, streamline: 0.52, layer: 'front' },
    'pen-marker': { size: 10.5, thinning: 0.16, smoothing: 0.50, streamline: 0.55, layer: 'front' },
    'pen-crayon': { size: 22,   thinning: 0.06, smoothing: 0.36, streamline: 0.42, layer: 'back' },
  };
  const SIZE_TIERS = {
    text:   { sm: 15, md: 21, lg: 30 },
    shape:  { sm: 13, md: 18, lg: 26 },
    dashed: { sm: 12, md: 16, lg: 22 },
    edge:   { sm: 12, md: 16, lg: 22 },
  };
  const DEFAULT_SHAPE_FILL = { rect: '#fff0ad', ellipse: '#dcecf4', dashed: '', text: '' };
  const spawnLabel = kind => sketchWord(kind === 'rect' ? 'shapeRect' : kind === 'ellipse' ? 'shapeEllipse' : kind === 'dashed' ? 'shapeDashed' : 'shapeDecision');
  const textPlaceholder = s => s.tplRole === 'add' ? sketchWord('placeholderAdd') : s.kind === 'text' ? sketchWord('placeholderText') : s.kind === 'dashed' ? sketchWord('placeholderDashed') : sketchWord('placeholderShape');
  const addItemAria = groupLabel => groupLabel ? sketchWord('addItemToGroup', { group: groupLabel }) : sketchWord('addItemLabel');

  const root = document.createElement('div');
  root.className = 'sketch-root';
  root.innerHTML = `
    <div class="sketch-stage">
      <svg class="sketch-svg" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="${texId}" x="-12%" y="-12%" width="124%" height="124%">
            <feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="3" seed="5" result="noise"/>
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.8" xChannelSelector="R" yChannelSelector="G"/>
          </filter>
        </defs>
        <g class="sketch-viewport">
          <g class="sketch-layer-dashed"></g>
          <g class="sketch-layer-shapes"></g>
          <g class="sketch-layer-media"></g>
          <g class="sketch-layer-back"></g>
          <g class="sketch-layer-edges"></g>
          <g class="sketch-layer-front"></g>
          <g class="sketch-layer-ui"></g>
        </g>
      </svg>
      <div class="sketch-measure" aria-hidden="true"></div>
    </div>

    <div class="sketch-title-corner">
      <img src="assets/sketch-icon.png" alt="" draggable="false">
      <button type="button" class="sketch-title-btn"></button>
      <input type="text" class="sketch-title-input" hidden maxlength="24">
    </div>

    <div class="sketch-text-card" popover="manual" hidden>
      <svg class="hand-frame" aria-hidden="true"></svg>
      <textarea class="sketch-card-textarea" spellcheck="false"></textarea>
      <small class="column-tip" hidden></small>
      <svg class="card-hsep" aria-hidden="true" viewBox="0 0 220 6" preserveAspectRatio="none"><path d="M2 3.1 Q 56 1.7, 112 3.4 T 218 2.8" fill="none" stroke="#8e7b63" stroke-width="1.15" stroke-linecap="round" opacity="0.34" vector-effect="non-scaling-stroke"/></svg>
      <div class="card-style-bar">
        <button type="button" class="size-btn" data-size="sm">A</button>
        <button type="button" class="size-btn" data-size="md">A</button>
        <button type="button" class="size-btn" data-size="lg">A</button>
        <span class="card-sep"></span>
        ${DoodleTemplates.palette.text.map(color => `<button type="button" class="card-color-dot" data-color="${color}"></button>`).join('')}
      </div>
      <div class="ribbon-bar" role="group">
        <svg viewBox="0 0 32 22" aria-hidden="true"><path d="m5 14 22-2m-21 5 21-3" stroke="#f3cc66" stroke-width="4" stroke-linecap="round"/><path d="m11 16 6-11 4 11m-8-4h7" fill="none" stroke="#564630" stroke-width="1.6" stroke-linecap="round"/></svg>
        <span class="card-sep"></span>
        ${['', ...DoodleTemplates.palette.ribbons].map(color => `<button type="button" class="ribbon-dot${color ? '' : ' is-none'}" data-ribbon="${color}"></button>`).join('')}
      </div>
    </div>

    <div class="sketch-ctx-pop" hidden role="toolbar">
      <svg class="hand-frame" aria-hidden="true"></svg>
      <div class="shape-switch" role="group"></div>
      ${DoodleTemplates.palette.fill.map(color => `<button type="button" class="fill-dot${color ? '' : ' is-none'}" data-fill="${color}"></button>`).join('')}
      <span class="ctx-sep" data-role="fill-sep"></span>
      <button type="button" class="ctx-del">
        <svg viewBox="0 0 24 24"><path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/></svg>
      </button>
    </div>

    <input type="file" class="sketch-image-files" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>
    <div class="sketch-rclick-slip" hidden>
      <svg class="hand-frame" aria-hidden="true"></svg>
      <button type="button" class="menu-item">
        <svg viewBox="0 0 24 24"><path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/></svg>
        <span class="rclick-tear-label"></span>
      </button>
      <button type="button" class="menu-item insert-image" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.8 5.2 20 4.6 20.4 19.6 4.2 19.6Z"/><path d="M5.6 17.2 10.2 11.6 13.4 15 15.6 12.6 18.6 17"/><circle cx="15.6" cy="8.6" r="1.4"/></svg>
        <span class="insert-label"></span>
      </button>
    </div>

    <div class="sketch-dock" role="toolbar">
      <svg class="hand-frame" aria-hidden="true"></svg>
      <button type="button" class="tool-item" data-tool="rect" data-spawn="rect">
        <svg class="tool-icon" viewBox="0 0 28 28"><path d="M4.5 9.2c0-1.9 1.4-3.2 3.3-3.3l12.4-.2c1.9 0 3.3 1.4 3.3 3.3v9.6c0 1.9-1.4 3.3-3.3 3.3H7.8c-1.9 0-3.3-1.4-3.3-3.3Z" fill="#fff0ad" stroke="#6f5a43" stroke-width="1.5" stroke-linejoin="round"/></svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true"><path d="M4.8 6.4 Q 16 4.8, 27.2 6.3" fill="none" stroke="#6f5a43" stroke-width="1.6" stroke-linecap="round" opacity="0.65"/></svg>
      </button>
      <button type="button" class="tool-item" data-tool="ellipse" data-spawn="ellipse">
        <svg class="tool-icon" viewBox="0 0 28 28"><ellipse cx="14" cy="14" rx="10" ry="7.4" fill="#dcecf4" stroke="#6f5a43" stroke-width="1.5"/></svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true"><path d="M4.8 6.1 Q 16 7.4, 27.2 5.9" fill="none" stroke="#6f5a43" stroke-width="1.6" stroke-linecap="round" opacity="0.65"/></svg>
      </button>
      <button type="button" class="tool-item" data-tool="dashed" data-spawn="dashed">
        <svg class="tool-icon" viewBox="0 0 28 28" fill="none" stroke="#6f5a43" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4.7 9.6c-.1-2.1.8-3.1 2.9-3.3"/>
          <path d="M10.4 6.1c1.7.1 3.3-.2 4.8.1"/>
          <path d="M18.1 6.2c2.8-.1 4.8.4 5.2 2.2"/>
          <path d="M23.4 11.4c.2 1.6-.1 3.1.1 4.6"/>
          <path d="M23.3 18.8c-.2 2.1-1.2 3-3.5 3"/>
          <path d="M16.9 21.7c-1.6.2-3.2-.1-4.8.1"/>
          <path d="M9.2 21.8c-2.6.1-4.2-.6-4.5-2.6"/>
          <path d="M4.5 16.4c.2-1.4-.1-2.7.1-4"/>
        </svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true" fill="none" stroke="#6f5a43" stroke-width="1.6" stroke-linecap="round" opacity="0.65">
          <path d="M4.8 6.4 Q 8.0 5.4, 11.2 6.3"/>
          <path d="M14.6 5.9 Q 17.0 6.7, 19.6 5.8"/>
          <path d="M23.0 6.2 Q 25.4 5.5, 27.2 6.3"/>
        </svg>
      </button>

      <span class="desk-sep"></span>

      <button type="button" class="tool-item" data-tool="sticker"></button>
      <button type="button" class="tool-item" data-tool="pen-fine">
        <svg class="tool-icon" viewBox="0 0 28 28">
          <g transform="rotate(24 14 14)">
            <path d="M11.6 3.6c0-1 .9-1.6 2.4-1.6s2.4.6 2.4 1.6v14.2l-2.4 6.6-2.4-6.6Z" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.45" stroke-linejoin="round"/>
            <path d="M11.6 7.5h4.8" stroke="#6f5a43" stroke-width="1.3"/>
            <path class="pen-dye" d="M12.3 17.8h3.4L14 23.6Z" fill="#3d3228"/>
          </g>
        </svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true">
          <path d="M2.5 7.2 Q 9.5 3.2, 16.0 6.8 T 29.5 5.2" fill="none" style="stroke: var(--pen-accent, #3d3228)" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
      </button>

      <button type="button" class="tool-item" data-tool="pen-marker">
        <svg class="tool-icon" viewBox="0 0 28 28">
          <g transform="rotate(22 14 14)">
            <rect x="10.2" y="2.8" width="7.6" height="13.8" rx="2.1" fill="#f6e7cf" stroke="#6f5a43" stroke-width="1.45"/>
            <path class="pen-dye" d="M10.2 12.2h7.6v3.2h-7.6Z" fill="#3d3228" opacity=".88"/>
            <path d="M11.4 16.6h5.2l-.6 3.4h-4Z" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.35" stroke-linejoin="round"/>
            <path class="pen-dye" d="M12.1 20h3.8l-3.4 4.2-.6-.9Z" fill="#3d3228" stroke="#6f5a43" stroke-width="1.2" stroke-linejoin="round"/>
          </g>
        </svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true">
          <path d="M3.2 6.4 Q 16.0 4.4, 28.8 6.6" fill="none" style="stroke: var(--pen-accent, #3d3228)" stroke-width="4.2" stroke-linecap="round"/>
        </svg>
      </button>

      <button type="button" class="tool-item" data-tool="pen-crayon">
        <svg class="tool-icon" viewBox="0 0 28 28">
          <g transform="rotate(20 14 14)">
            <path class="pen-dye" d="M9.6 6.2c0-1.6 1.5-2.6 4.4-2.6s4.4 1 4.4 2.6v12.8l-1.9 4.8h-5l-1.9-4.8Z" fill="#e9b935" stroke="#6f5a43" stroke-width="1.45" stroke-linejoin="round"/>
            <rect x="9.6" y="8.2" width="8.8" height="8" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.3"/>
            <path d="M11.4 10.7h5.2M11.4 13.7h5.2" stroke="#6f5a43" stroke-width="1.25" stroke-linecap="round"/>
          </g>
        </svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true">
          <defs>
            <filter id="${miniTexId}" filterUnits="userSpaceOnUse" x="-4" y="-6" width="40" height="24">
              <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="3" seed="7" result="noise"/>
              <feDisplacementMap in="SourceGraphic" in2="noise" scale="3.0" xChannelSelector="R" yChannelSelector="G"/>
            </filter>
          </defs>
          <path d="M4.2 6.4 Q 16.0 4.3, 27.8 6.5" fill="none" style="stroke: var(--pen-accent, #e9b935)" stroke-width="7.2" stroke-linecap="round" filter="url(#${miniTexId})"/>
          <g fill="#fffdf9" opacity="0.72">
            <ellipse cx="8.6" cy="5.2" rx="1.1" ry="0.55" transform="rotate(-12 8.6 5.2)"/>
            <circle cx="13.4" cy="7.4" r="0.65"/>
            <ellipse cx="17.8" cy="4.9" rx="1.25" ry="0.5" transform="rotate(8 17.8 4.9)"/>
            <circle cx="21.9" cy="7.1" r="0.7"/>
            <ellipse cx="25.2" cy="5.4" rx="0.95" ry="0.45" transform="rotate(-10 25.2 5.4)"/>
          </g>
        </svg>
      </button>

      <button type="button" class="tool-item" data-tool="eraser">
        <svg class="tool-icon" viewBox="0 0 28 28">
          <g transform="rotate(-22 14 14)">
            <rect x="5.4" y="8.8" width="17.2" height="10.4" rx="2.6" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.45"/>
            <path d="M5.4 11.4c0-1.4 1.2-2.6 2.6-2.6h4.8v10.4H8c-1.4 0-2.6-1.2-2.6-2.6Z" fill="#f3cf6b" stroke="#6f5a43" stroke-width="1.35"/>
            <path d="M14.6 11.8h5.2" stroke="#c2412d" stroke-width="1.4" stroke-linecap="round"/>
          </g>
        </svg>
        <svg class="tool-stroke" viewBox="0 0 32 12" aria-hidden="true" fill="none" stroke="#c2412d" stroke-width="2" stroke-linecap="round" opacity="0.86">
          <path d="M2.6 6.4 Q 5.6 5.2, 8.4 6.2"/>
          <path d="M11.6 6.0 Q 14.2 7.0, 16.2 5.8"/>
          <path d="M19.4 6.1 Q 22.4 5.0, 25.0 6.4"/>
          <path d="M27.8 6.0 L 29.4 5.6"/>
        </svg>
      </button>

      <span class="desk-sep"></span>

      <div class="ink-dots" role="group">
        ${DoodleTemplates.palette.ink.map((color, i) => `<button type="button" class="ink-dot${i ? '' : ' is-active'}" data-color="${color}"></button>`).join('')}
      </div>
      <span class="desk-sep" aria-hidden="true"></span>
      <button type="button" class="sketch-templates" aria-label="${NotePair.t('action.templates')}"><img src="../assets/looseleaf/you-bear-recall.svg" alt="" draggable="false"><span class="sketch-templates-label">${sketchTemplateDockLabel()}</span></button>
    </div>
  `;
  node.append(root);
  const zoomBar = document.createElement('div');
  zoomBar.className = 'sketch-zoom-bar';
  zoomBar.innerHTML = '<button type="button" class="zoom-out">−</button><button type="button" class="sketch-zoom">100%</button><button type="button" class="zoom-in">+</button>';
  if (!preview) node.append(zoomBar);

  const stage = root.querySelector('.sketch-stage');
  const svg = root.querySelector('.sketch-svg');
  const layerDashed = root.querySelector('.sketch-layer-dashed');
  const layerBack = root.querySelector('.sketch-layer-back');
  const layerShapes = root.querySelector('.sketch-layer-shapes');
  const layerMedia = root.querySelector('.sketch-layer-media');
  const layerEdges = root.querySelector('.sketch-layer-edges');
  const layerFront = root.querySelector('.sketch-layer-front');
  const layerUi = root.querySelector('.sketch-layer-ui');
  const textMeasure = root.querySelector('.sketch-measure');

  const titleBtn = root.querySelector('.sketch-title-btn');
  const zoomBtn = zoomBar.querySelector('.sketch-zoom');
  const smaller = zoomBar.querySelector('.zoom-out'), larger = zoomBar.querySelector('.zoom-in');
  let zoom = 1, pan = null;
  const titleInput = root.querySelector('.sketch-title-input');
  const ctxPop = root.querySelector('.sketch-ctx-pop');
  const rclickSlip = root.querySelector('.sketch-rclick-slip');
  const textEditorCard = root.querySelector('.sketch-text-card');
  const cardTextarea = root.querySelector('.sketch-card-textarea');
  const dockEl = root.querySelector('.sketch-dock');
  const rc = typeof rough !== 'undefined' ? rough.svg(svg) : null;
  const ribbonBar = textEditorCard.querySelector('.ribbon-bar');
  const shapeSwitch = ctxPop.querySelector('.shape-switch');
  for (const kind of ['rect', 'ellipse', 'decision', 'dashed']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.frame = kind;
    if (kind === 'decision') {
      button.innerHTML = '<svg class="tool-icon" viewBox="0 0 28 28"><path d="M3 14Q9 9 14 5L25 14 14 23Q8 18 3 14Z" fill="#e4dff3" stroke="#6f5a43" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    } else button.append(dockEl.querySelector('[data-spawn="' + kind + '"] .tool-icon').cloneNode(true));
    shapeSwitch.append(button);
  }

  let sheet = parseSketchBody(item.body);
  let lastSnapshot = item;
  let localizedSnapshot = null;
  let lastSavedBody = item.body || JSON.stringify(sheet);
  // revision 是主机版本。同一版本可能依次广播本机的几次修改，IPC 每次都生成新对象。
  let seenRevision = item.revision;
  const superseded = [];
  let echoIndex = 0;
  let dirty = false;
  let saveTimer = 0;

  let currentTool = 'select';
  let lastPenTool = 'pen-fine';
  let currentColor = '#3d3228';
  let selection = null;
  let editTarget = null;
  let editDraft = null;
  let editAnchor = null;
  let rclickTarget = null;
  let interaction = null;
  let departingSticker = null;
  let holding = false;
  let composing = false;
  let leaveAfterEdit = false;
  let titleCancelled = false;
  let shapeDrag = null;
  const undoStack = [];
  const redoStack = [];
  let uidSeq = 1;

  const isEditable = () => !isHistory() && (floatId ? !!state?.accountEditable : !!state?.editable);
  const uid = (p) => `${p}_${Date.now().toString(36)}_${(uidSeq++).toString(36)}`;
  const randSeed = () => Math.floor(Math.random() * 2147483640) + 1;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const defaultFontSize = (kind) => (SIZE_TIERS[kind] || SIZE_TIERS.shape).md;
  const setPinching = (on) => document.body.classList.toggle('is-pinching', !!on);

  function svgEl(tag, attrs, textContent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    if (textContent !== undefined) el.textContent = textContent;
    return el;
  }

  function svgCursor(inner, hx, hy, fallback) {
    const raw = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${inner}</svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}") ${hx} ${hy}, ${fallback}`;
  }

  function buildToolCursor(tool, color) {
    const c = color || '#3d3228';
    if (tool === 'pen-fine') {
      return svgCursor(`
        <g transform="rotate(34 15 17)">
          <path d="M12.6 4.2c0-1 .9-1.6 2.4-1.6s2.4.6 2.4 1.6v14.8l-2.4 7.2-2.4-7.2Z" fill="#fbf8f1" stroke="#504436" stroke-width="1.55" stroke-linejoin="round"/>
          <path d="M12.6 8.2h4.8" stroke="#504436" stroke-width="1.35"/>
          <path d="M13.3 19h3.4L15 25.4Z" fill="${c}"/>
        </g>`, 4, 28, 'crosshair');
    }
    if (tool === 'pen-marker') {
      return svgCursor(`
        <g transform="rotate(34 15 17)">
          <rect x="11" y="3.2" width="8" height="14.2" rx="2.2" fill="#f6e7cf" stroke="#504436" stroke-width="1.55"/>
          <path d="M11 12.8h8v3.3h-8Z" fill="${c}" opacity=".9"/>
          <path d="M12.3 17.4h5.4l-.6 3.5h-4.2Z" fill="#fbf8f1" stroke="#504436" stroke-width="1.4" stroke-linejoin="round"/>
          <path d="M13 20.9h4l-3.6 4.4-.7-1Z" fill="${c}" stroke="#504436" stroke-width="1.25" stroke-linejoin="round"/>
        </g>`, 4, 28, 'crosshair');
    }
    if (tool === 'pen-crayon') {
      return svgCursor(`
        <g transform="rotate(32 15 17)">
          <path d="M10.4 6.5c0-1.6 1.6-2.6 4.6-2.6s4.6 1 4.6 2.6v13l-2 5h-5.2l-2-5Z" fill="${c}" stroke="#504436" stroke-width="1.55" stroke-linejoin="round"/>
          <rect x="10.4" y="8.8" width="9.2" height="8" fill="#fbf8f1" stroke="#504436" stroke-width="1.35"/>
          <path d="M12.2 11.4h5.6M12.2 14.3h5.6" stroke="#504436" stroke-width="1.3" stroke-linecap="round"/>
        </g>`, 5, 27, 'crosshair');
    }
    if (tool === 'eraser') {
      return svgCursor(`
        <g transform="rotate(-18 15 17)">
          <rect x="5.5" y="10" width="18.2" height="11" rx="2.8" fill="#fbf8f1" stroke="#504436" stroke-width="1.55"/>
          <path d="M5.5 12.6c0-1.4 1.2-2.6 2.6-2.6h5.2v11H8.1c-1.4 0-2.6-1.2-2.6-2.6Z" fill="#f3cf6b" stroke="#504436" stroke-width="1.4"/>
          <path d="M15.4 13h5.4" stroke="#c2412d" stroke-width="1.45" stroke-linecap="round"/>
        </g>`, 6, 25, 'cell');
    }
    if (['rect', 'ellipse', 'dashed'].includes(tool)) {
      return svgCursor(`
        <path d="M16 6.2c-.3 5.8.3 13.6 0 19.6M6.4 16.2c6.2-.4 13.2.4 19.2-.2" fill="none" stroke="#504436" stroke-width="1.8" stroke-linecap="round"/>
      `, 16, 16, 'crosshair');
    }
    return '';
  }

  function compactPoints(pts) {
    return pts.map(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round((p ?? 0.5) * 100) / 100]);
  }

  function serializeSheet() {
    return JSON.stringify({
      kind: 'sketch',
      v: 1,
      title: sheet.title || '涂鸦板',
      shapes: sheet.shapes,
      edges: sheet.edges,
      strokes: sheet.strokes.map(st => ({ ...st, points: compactPoints(st.points) })),
      ...(sheet.canvasHeight ? { canvasHeight: sheet.canvasHeight } : {}),
      ...(sheet.starNote ? { starNote: sheet.starNote } : {}),
      ...(sheet.autoCarry === true ? { autoCarry: true } : {}),
      ...(sheet.skipReview === true ? { skipReview: true } : {}),
    });
  }

  function pushHistory(snapshot = clone(sheet)) {
    undoStack.push(snapshot);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
  }

  // 复用组词保护，等最后一笔发出再让跨日或远端同步接手。
  function syncHold() {
    const active = !!(dirty || pendingImages.has(item.id) || interaction || !textEditorCard.hidden || !titleInput.hidden);
    if (active === holding) return;
    holding = active;
    api.composition({ id: item.id, active });
  }

  function flushSave(preparedBody) {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (interaction || composing) return false;
    if (!dirty || !isEditable()) return true;
    const json = preparedBody ?? serializeSheet();
    if (json.length > SKETCH_SAVE_MAX) {
      announce?.(sketchWord('tooManyStrokes'));
      return false;
    }
    dirty = false;
    if (json !== lastSavedBody) {
      // 只保留这轮尚未收齐回执的旧正文。正常情况下一次本机广播即清空。
      superseded.push(lastSavedBody);
      if (superseded.length > MAX_UNDO) {
        superseded.shift();
        echoIndex = Math.max(0, echoIndex - 1);
      }
      lastSavedBody = json;
      api.patch({ id: item.id, body: json });
    }
    syncHold();
    return true;
  }

  function saveSheet(restore = false) {
    // 仅在内容向下延伸时续纸，改标题、缩窗口或撤销不应改变纸长。回滚和内容共用一次撤销。
    const previous = !restore && undoStack.at(-1);
    if (previous) {
      const visible = frameSize().height;
      const bottom = DoodleTemplates.canvasBottom(sheet);
      if (bottom > Math.max(visible, sheet.canvasHeight || 0) - 76 && bottom > DoodleTemplates.canvasBottom(previous)) {
        if (bottom > DoodleTemplates.canvasMaxHeight) {
          sheet = undoStack.pop();
          announce?.(sketchWord('boardFull'));
          return false;
        }
        sheet.canvasHeight = Math.min(DoodleTemplates.canvasMaxHeight, bottom + Math.max(160, Math.round(visible / 2)));
      }
    }
    const json = serializeSheet();
    if (json.length > SKETCH_SAVE_MAX) {
      if (undoStack.length) sheet = undoStack.pop();
      announce?.(sketchWord('tooManyStrokes'));
      return false;
    }
    dirty = true;
    syncHold();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { flushSave(); }, 420);
    return true;
  }

  function syncTitleDom() {
    const title = sketchDisplayTitle(sheet.title);
    if (titleBtn.textContent !== title) titleBtn.textContent = title;
    const foldTitle = node.querySelector('.sketch-fold-title');
    if (foldTitle && foldTitle.textContent !== title) foldTitle.textContent = title;
  }

  function clientToWorld(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    return { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom };
  }
  function worldToStage(x, y) {
    const rect = svg.getBoundingClientRect(), box = stage.getBoundingClientRect();
    return { x: x * zoom + rect.left - box.left, y: y * zoom + rect.top - box.top };
  }

  // 滚动条和操作控件使用窗口像素，稿件始终使用原纸坐标。
  function visiblePaper() {
    const bounds = stage.getBoundingClientRect();
    const origin = clientToWorld(bounds.left, bounds.top);
    const left = Math.max(0, origin.x), top = Math.max(0, origin.y);
    const right = Math.min(svg.clientWidth, origin.x + stage.clientWidth / zoom);
    const bottom = Math.min(svg.clientHeight, origin.y + stage.clientHeight / zoom);
    return { left, top, right, bottom };
  }

  // 只有拖角改变外框。原纸坐标独立于查看倍率，排版、续纸、撤销和导出沿用原尺寸。
  function frameSize() {
    const w = floatId && node.parentElement ? node.parentElement.clientWidth - 24 : parseFloat(node.style.width) || item.width;
    const h = floatId && node.parentElement ? node.parentElement.clientHeight - 24 : parseFloat(node.style.height) || item.height;
    return { width: Math.max(1, w - 2), height: Math.max(1, h - 2) };
  }
  // 滚轮以鼠标为锚，按钮和键盘以露出的那段纸的中心为锚。纸边交给原生滚动范围钳制。
  function zoomAnchor(pointer) {
    const rect = stage.getBoundingClientRect();
    if (pointer) return { x: pointer.clientX - rect.left, y: pointer.clientY - rect.top };
    const view = node.closest?.('#viewport')?.getBoundingClientRect();
    const middle = (start, size, low, high) => {
      const a = Math.max(0, low - start), b = Math.min(size, high - start);
      return a < b ? (a + b) / 2 : size / 2;
    };
    return {
      x: middle(rect.left, stage.clientWidth, view?.left, view?.right),
      y: middle(rect.top, stage.clientHeight, view?.top, view?.bottom),
    };
  }
  function canNavigate() {
    return !interaction && !pan && !composing && !shapeDrag && !root.inert
      && !node.classList.contains('is-detached') && !document.body.classList.contains('is-folded');
  }
  function zoomBy(direction, pointer) {
    if (!canNavigate()) return;
    const percent = Math.round(zoom * 100);
    const step = direction > 0 ? sketchZoomSteps.find(n => n > percent) :
      direction < 0 ? sketchZoomSteps.findLast(n => n < percent) : 100;
    if (!step || step === percent) return;
    const anchor = zoomAnchor(pointer);
    const left = (stage.scrollLeft + anchor.x) * step / percent - anchor.x;
    const top = (stage.scrollTop + anchor.y) * step / percent - anchor.y;
    zoom = step / 100;
    zoomBtn.textContent = step + '%';
    smaller.disabled = step === sketchZoomSteps[0];
    larger.disabled = step === sketchZoomSteps.at(-1);
    labelButton(zoomBtn, sketchWord('zoomHint', { percent: step }));
    sizeTemplate();
    stage.scrollLeft = Math.max(0, left);
    stage.scrollTop = Math.max(0, top);
    rclickSlip.hidden = true;
    if (selection) renderSelectionOverlay();
    positionTextCard();
    window.PaperScroll?.update(stage);
  }

  // 原图只从受限的本地接口读取。临时地址随纸张释放，撤销和自动保存都只保存编号。
  const pictures = new Map(previewPictures);
  let disposed = false;
  let pictureRetryAt = 0;
  let refreshAfterPointer = false;
  const imageType = /^data:(image\/(?:png|jpeg|gif|webp));base64,/;
  const pictureScope = () => ({ owner: state.accountName, workDate: item.day });
  const canPutImages = () => !disposed && !preview && isEditable() && node.isConnected &&
    item.day === state.today && !pendingImages.has(item.id) && !interaction && !composing &&
    !document.querySelector('dialog[open]') && (floatId ? !folded : !state.detached.includes(item.id));

  function cachePicture(assetId, url) {
    const header = imageType.exec(url);
    if (!header || disposed) return;
    const raw = atob(url.slice(header[0].length));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    pictures.set(assetId, URL.createObjectURL(new Blob([bytes], { type: header[1] })));
  }

  function paintPicture(group, s) {
    const { assetId, x, y, w: width, h: height } = s;
    const href = pictures.get(assetId);
    if (href) {
      group.appendChild(svgEl('image', { x, y, width, height, href, preserveAspectRatio: 'xMidYMid meet' }));
      return;
    }
    group.appendChild(svgEl('rect', { x, y, width, height, fill: '#f4f0e8' }));
    if (href === false) {
      group.appendChild(svgEl('text', { class: 'sketch-img-unavailable', x: x + width / 2, y: y + height / 2, 'text-anchor': 'middle',
        fill: '#826e5d', 'font-size': 13 }, sketchWord('imageUnavailable')));
    }
    if (!floatId && state.detached.includes(item.id)) { pictureRetryAt = 1; return; }
    if (preview || pictures.has(assetId) || !/^[a-zA-Z0-9_-]{8,80}$/.test(assetId)) return;
    pictures.set(assetId, null);
    api.readImage(assetId, item.id).then(url => cachePicture(assetId, url)).catch(() => {}).finally(() => {
      if (disposed) return;
      if (!pictures.get(assetId)) {
        pictures.set(assetId, false);
        pictureRetryAt ||= Date.now() + 5000;
      }
      if (interaction) { refreshAfterPointer = true; return; }
      render();
      const strip = node.querySelector('.sketch-fold-card');
      if (strip) renderThumb(strip);
    });
  }

  function mediaPosition(w, h, point, offset, inset, header, footer) {
    const { left, top, right, bottom } = visiblePaper();
    const x = point?.x ?? (left + right) / 2;
    const y = point?.y ?? (top + bottom) / 2;
    // 放大后视口可能比图片小，仍让图片中心留在眼前。
    const maxX = Math.max(right - w - inset, (left + right - w) / 2);
    const maxY = Math.max(bottom - h - footer / zoom, (top + bottom - h) / 2);
    return {
      x: Math.round(Math.max(inset, Math.min(maxX, x - w / 2 + offset))),
      y: Math.round(Math.max(header, Math.min(maxY, y - h / 2 + offset))),
    };
  }

  // 粘贴时就把鼠标和露出的纸面换算到原稿，读图或上传期间滚动、缩放都不再改落点。
  function imagePasteTarget(clientX, clientY) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const point = clientToWorld(clientX, clientY);
    const box = stage.getBoundingClientRect();
    const view = node.closest?.('#viewport')?.getBoundingClientRect() || box;
    // 标题和文具固定在外框上，按窗口像素让开。只露出窄条时按整板收边，避免把图存成一条线。
    const clip = (start, end, low, high) => {
      const a = Math.max(start, low), b = Math.min(end, high);
      return b - a >= 64 ? [a, b] : [start, end];
    };
    const [left, right] = clip(box.left + 12, box.right - 12, view.left + 8, view.right - 8);
    const [top, bottom] = clip(box.top + 48, Math.min(box.bottom - 70, svg.getBoundingClientRect().bottom),
      view.top + 8, view.bottom - 8);
    if (right <= left || bottom <= top) return;
    const a = clientToWorld(left, top), b = clientToWorld(right, bottom);
    return {
      frame: frameSize(),
      place(width, height, offset = 0) {
        const scale = Math.min(1, (b.x - a.x) / width, (b.y - a.y) / height);
        const w = width * scale, h = height * scale;
        const x = Math.max(a.x, Math.min(b.x - w, point.x - w / 2 + offset));
        const y = Math.max(a.y, Math.min(b.y - h, point.y - h / 2 + offset));
        return { x, y, w, h };
      },
    };
  }

  function imageShape(assetId, img, point, offset = 0, paste) {
    const frame = paste?.frame ?? frameSize();
    const scale = Math.min(1, Math.min(240, frame.width - 40) / img.naturalWidth,
      Math.min(200, frame.height - 130) / img.naturalHeight);
    const image = { id: uid('img'), kind: 'image', assetId, seed: randSeed() };
    if (paste) return { ...image, ...paste.place(img.naturalWidth * scale, img.naturalHeight * scale, offset) };
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    return { ...image, w, h, ...mediaPosition(w, h, point, offset, 12, 48, 70) };
  }

  function stickerAt(model, point) {
    const { version, ...sticker } = model;
    return { ...sticker, ...mediaPosition(sticker.w, sticker.h, point, 0, 8, 32, 68) };
  }
  const stickerGroup = id => layerMedia.querySelector('[data-shape-id="' + CSS.escape(id) + '"]');
  function editSticker(id, withMenu = false) {
    const get = () => !disposed && sheet.shapes.find(s => s.id === id && s.kind === 'sticker');
    const el = stickerGroup(id);
    if (!el || !get()) return;
    townStickers.open(el, get, patch => {
      if (!isEditable() || !get() || interaction || root.inert) return;
      if (!patch) { deleteItem('shape', id); return; }
      pushHistory();
      const changed = patch.art && patch.art !== get().art;
      Object.assign(get(), patch);
      const saved = saveSheet();
      render();
      if (saved && changed) townStickers.settle(stickerGroup(id), 'swap');
    }, item.id, withMenu);
  }
  function addSticker(model, point) {
    if (!canPutImages() || !instance.flush()) return;
    select(item.id);
    pushHistory();
    sheet.shapes.push(stickerAt(model, point));
    setTool('select');
    selection = { type: 'shape', id: model.id };
    const saved = saveSheet();
    render();
    if (saved) townStickers.settle(stickerGroup(model.id), 'drop');
    if (!point) editSticker(model.id);
  }

  // 改归属与改正文一次落下。只由主进程的最新快照换纸，不能用旧撤销栈把图变成两份。
  function transferImage(source, point, offerToken) {
    const sticker = source.kind === 'sticker';
    if (!canPutImages() || !instance.flush()) { announce(sticker ? NotePair.t('stickers.waitSave') : sketchWord('waitSaveBeforeMove')); return; }
    const { assetId, token } = source;
    const original = lastSavedBody;
    const request = { id: item.id, ...pictureScope(), assetId, original };
    const next = JSON.parse(original);
    const toBoard = !point;
    if (toBoard) {
      const ids = sticker ? new Set([source.id]) : new Set(next.shapes.filter(s => s.kind === 'image' && s.assetId === assetId).map(s => s.id));
      next.shapes = next.shapes.filter(s => !ids.has(s.id));
      for (const edge of next.edges) {
        if (!ids.has(edge.fromId) && !ids.has(edge.toId)) continue;
        const { p0, p2 } = resolveEdgeGeometry(edge);
        if (ids.has(edge.fromId)) { edge.fromId = null; edge.fromPos = p0; }
        if (ids.has(edge.toId)) { edge.toId = null; edge.toPos = p2; }
      }
      if (!sticker) request.look = freshPhotoLook();
    }
    root.inert = true;
    select(item.id);
    const handoff = sticker ? Promise.withResolvers() : null;
    stageImages(item.id, async () => {
      syncHold();
      if (sticker) {
        if (!toBoard) next.shapes.push(stickerAt(source, point));
      } else if (toBoard) {
        if (!floatId) freshPhotos.set(assetId, { reveal: true });
      } else {
        const url = source.url || await api.readImage(assetId);
        if (!imageType.test(url)) { announce(sketchWord('cannotReadImage')); return; }
        const img = new Image();
        img.src = url;
        await img.decode();
        if (disposed || original !== lastSavedBody || request.owner !== state.accountName || !isEditable()) return;
        request.token = token;
        next.shapes.push(imageShape(assetId, img, point));
      }
      request.body = JSON.stringify(next);
      if (request.body.length > SKETCH_SAVE_MAX) { announce(sketchWord('boardFull')); return; }
      const result = sticker ? await api.sticker({ ...pictureScope(), action: 'move', noteId: item.id, toBoard,
        sticker: toBoard ? { ...source, version: 0 } : source, token: offerToken, original, body: request.body }).catch(() => null)
        : toBoard ? await api.sketchImageOut(request) : await api.sketchImageIn(request);
      if (disposed) return;
      if (!result?.ok) {
        announce(sticker ? townStickers.stickerError(result?.error, 'moveFailed')
          : sketchError(result?.error, toBoard ? 'moveToBoardHint' : 'moveToSketchFailed'));
        return;
      }
      if (toBoard && !floatId && selected === item.id) select(sticker ? null : assetId);
      if (toBoard && !sticker) {
        const href = pictures.get(assetId);
        if (href) URL.revokeObjectURL(href);
        pictures.delete(assetId);
      }
      if (lastSavedBody === original) {
        const latest = await api.get();
        const paper = latest?.items.find(it => it.id === item.id);
        if (!disposed && latest?.accountName === request.owner && paper && lastSavedBody === original) sync(paper);
      }
      if (!disposed && !toBoard && lastSavedBody === request.body) {
        selection = { type: 'shape', id: next.shapes.at(-1).id };
        renderSelectionOverlay();
        if (sticker) townStickers.settle(stickerGroup(source.id), 'drop');
      }
    }, () => {
      if (toBoard && !sticker) freshPhotos.delete(assetId);
      root.inert = false;
      if (!disposed) syncHold();
      handoff?.resolve();
    });
    return handoff?.promise;
  }

  // Ctrl+C / Ctrl+V 走浏览器原生复制粘贴事件，让文字输入和外部图片沿用原来的通道。
  const clipType = 'application/x-doubear-doodle';
  let lastToken = '', copies = 0;
  function copyPart(event) {
    if (!selection || !canPutImages() || !event.clipboardData || !instance.flush()) return;
    const edge = selection.type === 'edge';
    const part = (edge ? sheet.edges : sheet.shapes).find(s => s.id === selection.id);
    if (!part || part.tplRole === 'add') return;
    const token = crypto.randomUUID();
    const line = edge && resolveEdgeGeometry(part);
    event.clipboardData.setData(clipType, token);
    if (part.kind === 'image') event.clipboardData.setData(sketchImageClipType, token);
    const text = edge ? part.label : part.text;
    if (text) event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    api.doodleCopy({ token, id: item.id, partId: part.id, type: selection.type,
      start: line?.p0, end: line?.p2, ...pictureScope() });
  }

  function focusImagePaste() {
    rclickSlip.hidden = true;
    node.focus({ preventScroll: true });
    if (!node.classList.contains('doodle-active')) activateBoard();
    select(item.id);
  }

  function pastePart(event, clientX, clientY) {
    const imageToken = isSketchImagePaste(event);
    const token = imageToken || event.clipboardData?.getData(clipType);
    if (!token || !canPutImages() || !instance.flush()) return false;
    const paste = imagePasteTarget(clientX, clientY);
    event.preventDefault();
    townStickers.close();
    if (paste) focusImagePaste();
    const scope = pictureScope();
    const account = state.templateScope;
    const current = () => !disposed && node.isConnected && isEditable() && account === state.templateScope && scope.owner === state.accountName &&
      state.today === scope.workDate && !interaction && !composing && textEditorCard.hidden && titleInput.hidden;
    if (lastToken !== token) { lastToken = token; copies = 0; }
    const offset = 22 * (++copies);
    stageImages(item.id, async () => {
      syncHold();
      const copy = await api.doodlePaste({ token, id: item.id, ...scope });
      if (!current()) return;
      if (!copy?.part || (imageToken && copy.part.kind !== 'image')) { announce(sketchWord('copyReselect')); return; }
      const { edge, part, same, url } = copy;
      part.id = part.kind === 'sticker' ? DoodleTemplates.copyStickerId(part) : crypto.randomUUID();
      if (part.kind === 'image') {
        const header = imageType.exec(url);
        if (!header) { announce(sketchWord('imageUnavailable')); return; }
        const result = await api.uploadImage({ noteId: item.id, ...scope, name: '涂鸦板.' + header[1].slice(6),
          mime: header[1], data: url.slice(header[0].length) });
        if (!current()) return;
        if (!result?.ok) { announce(sketchError(result?.error, 'copyImageFailed')); return; }
        part.assetId = result.assetId;
        cachePicture(part.assetId, url);
      }
      const lane = same && part.tplRole === 'entry' && sheet.shapes.some(s => s.tplRole === 'add' && s.tplGroup === part.tplGroup);
      // 在可视范围内错开副本。箭头保留曲线和标签，两个端点都松开。
      const shift = (start, length, min, max) => {
        const span = Math.max(1, max - min - length);
        const base = same ? start : min + span / 2 - 22;
        return min + ((base - min + offset) % span + span) % span - start;
      };
      const { left, top, right, bottom } = visiblePaper();
      const x = (start, w) => Math.round(shift(start, w, left + 10, right - 10));
      const y = (start, h) => Math.round(shift(start, h, top + 44 / zoom, bottom - 65 / zoom));
      pushHistory();
      if (edge) {
        const a = part.fromPos, b = part.toPos;
        const dx = x(Math.min(a.x, b.x), Math.abs(a.x - b.x)), dy = y(Math.min(a.y, b.y), Math.abs(a.y - b.y));
        for (const point of [a, b]) { point.x += dx; point.y += dy; }
        sheet.edges.push(part);
      } else {
        if (!lane) {
          delete part.tplGroup;
          delete part.tplRole;
          if (part.kind === 'image' && paste) Object.assign(part, paste.place(part.w, part.h));
          else {
            part.x = Math.round(part.x + x(part.x, part.w));
            part.y = Math.round(part.y + y(part.y, part.h));
          }
        }
        sheet.shapes.push(part);
        if (lane) sheet = DoodleTemplates.reflow(sheet, frameSize().width);
      }
      setTool('select');
      selection = { type: edge ? 'edge' : 'shape', id: part.id };
      const saved = saveSheet();
      render();
      if (saved && part.kind === 'sticker') townStickers.settle(stickerGroup(part.id), 'drop');
      if (lane) {
        const row = sheet.shapes.find(s => s.id === part.id);
        if (row) stage.scrollTop = Math.max(0, (row.y + row.h) * zoom - stage.clientHeight + 98, Math.min(stage.scrollTop, row.y * zoom - 48));
      }
    }, syncHold);
    return true;
  }

  const imageFiles = root.querySelector('.sketch-image-files');
  function chooseImages(point) {
    if (!canPutImages()) { announce(sketchWord('waitSaveBeforeAdd')); return; }
    const scope = pictureScope();
    imageFiles.value = '';
    imageFiles.onchange = () => {
      const files = [...imageFiles.files];
      imageFiles.value = '';
      if (!files.length || disposed) return;
      if (scope.owner !== state?.accountName || scope.workDate !== state?.today) {
        announce(sketchWord('errImageChanged'));
        return;
      }
      putImages(files, point);
    };
    imageFiles.click();
  }

  function pasteImages(files, clientX, clientY) {
    putImages(files, null, imagePasteTarget(clientX, clientY));
  }

  function putImages(files, point, paste) {
    if (!canPutImages() || !instance.flush()) { announce(sketchWord('waitSaveBeforeAdd')); return; }
    const scope = pictureScope();
    const current = () => !disposed && isEditable() && scope.owner === state.accountName &&
      scope.workDate === state.today && !interaction && !composing && node.isConnected;
    if (paste) focusImagePaste();
    else select(item.id);
    stageImages(item.id, async () => {
      syncHold();
      const added = [];
      for (const file of files) {
        if (!current()) return;
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
          announce(sketchWord('unsupportedFormat')); continue;
        }
        if (file?.size > 8 * 1024 * 1024) { announce(sketchWord('tooLarge')); continue; }
        let url;
        try { url = 'data:' + file.type + ';base64,' + await readFileBase64(file); }
        catch { announce(sketchWord('cannotReadImage')); continue; }
        const header = imageType.exec(url);
        if (!header) { announce(sketchWord('cannotReadImage')); continue; }
        const img = new Image();
        img.src = url;
        try { await img.decode(); } catch { announce(sketchWord('readImageFailed')); continue; }
        if (!current()) return;
        const result = await api.uploadImage({ noteId: item.id, ...scope, name: file?.name || '涂鸦板.' + header[1].slice(6),
          mime: header[1], data: url.slice(header[0].length) }).catch(() => null);
        if (!result?.ok) { announce(sketchError(result?.error, 'uploadFailed')); continue; }
        if (!current()) return;
        cachePicture(result.assetId, url);
        added.push(imageShape(result.assetId, img, point, added.length * 18, paste));
      }
      if (!added.length || !current()) return;
      pushHistory();
      sheet.shapes.push(...added);
      setTool('select');
      if (saveSheet()) {
        selection = { type: 'shape', id: added.at(-1).id };
        flushSave();
      }
      render();
    }, () => { if (!disposed) syncHold(); });
  }

  function outsidePaper(p) {
    const { x, y } = worldToStage(p.x, p.y);
    return x < 0 || y < 0 || x >= stage.clientWidth || y >= stage.clientHeight;
  }

  function pictureGhost(act, s, e) {
    if (!act.ghost) {
      if (s.kind === 'sticker') {
        act.offset = { x: (act.startX - act.origX) * zoom, y: (act.startY - act.origY) * zoom };
        act.ghost = townStickers.ghost(s, { width: s.w * zoom, height: s.h * zoom }, act.offset);
      } else {
        const href = pictures.get(s.assetId);
        if (!href) return;
        act.ghost = document.createElement('img');
        act.ghost.className = 'sketch-image-ghost';
        act.ghost.src = href;
        document.body.appendChild(act.ghost);
      }
      s.x = act.origX; s.y = act.origY;
      render();
    }
    act.ghost.style.left = e.clientX + 'px';
    act.ghost.style.top = e.clientY + 'px';
  }

  // 画板接手前只留指尖这一枚。回执失败时按最新正文恢复，绝不把旧快照写回。
  async function sendSticker(act, s, e) {
    departingSticker = act;
    const removeGhost = () => act.ghost.remove();
    const finish = townStickers.expectDrop(s.id, removeGhost);
    try {
      const placed = floatId ? s : townStickers.atClient(s,
        e.clientX + s.w * zoom / 2 - act.offset.x, e.clientY + s.h * zoom / 2 - act.offset.y);
      await transferImage(placed);
    } finally {
      finish?.();
      removeGhost();
      departingSticker = null;
      if (!disposed && sheet.shapes.some(shape => shape.id === s.id)) render();
    }
  }

  node.addEventListener('dragover', e => {
    e.preventDefault(); e.stopPropagation();
    node.classList.toggle('is-catching-image', canPutImages());
  });
  node.addEventListener('dragleave', e => {
    if (!node.contains(e.relatedTarget)) node.classList.remove('is-catching-image');
  });
  node.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation();
    node.classList.remove('is-catching-image');
    if (e.dataTransfer.files.length && isEditable()) putImages([...e.dataTransfer.files], clientToWorld(e.clientX, e.clientY));
  });

  function getSvgPathFromStroke(stroke) {
    if (!stroke.length) return '';
    const d = stroke.reduce(
      (acc, [x0, y0], i, arr) => {
        const [x1, y1] = arr[(i + 1) % arr.length];
        acc.push(x0.toFixed(1), y0.toFixed(1), ((x0 + x1) / 2).toFixed(1), ((y0 + y1) / 2).toFixed(1));
        return acc;
      },
      ['M', stroke[0][0].toFixed(1), stroke[0][1].toFixed(1), 'Q']
    );
    d.push('Z');
    return d.join(' ');
  }

  function makeRoundedRectPath(x, y, w, h, r) {
    const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    return `M ${x + rad} ${y} H ${x + w - rad} Q ${x + w} ${y} ${x + w} ${y + rad} V ${y + h - rad} Q ${x + w} ${y + h} ${x + w - rad} ${y + h} H ${x + rad} Q ${x} ${y + h} ${x} ${y + h - rad} V ${y + rad} Q ${x} ${y} ${x + rad} ${y} Z`;
  }

  function mulberry32(seed) {
    let a = (seed >>> 0) || 1;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleRoundedRectPoints(x, y, w, h, r, step) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    const pts = [];
    const pushLine = (x1, y1, x2, y2) => {
      const len = Math.hypot(x2 - x1, y2 - y1);
      const n = Math.max(1, Math.round(len / step));
      for (let i = 0; i < n; i++) {
        const t = i / n;
        pts.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
      }
    };
    const pushArc = (cx, cy, a0, a1) => {
      if (rad < 1) return;
      const len = rad * Math.abs(a1 - a0);
      const n = Math.max(2, Math.round(len / step));
      for (let i = 0; i < n; i++) {
        const a = a0 + (a1 - a0) * (i / n);
        pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
      }
    };
    pushLine(x + rad, y, x + w - rad, y);
    pushArc(x + w - rad, y + rad, -Math.PI / 2, 0);
    pushLine(x + w, y + rad, x + w, y + h - rad);
    pushArc(x + w - rad, y + h - rad, 0, Math.PI / 2);
    pushLine(x + w - rad, y + h, x + rad, y + h);
    pushArc(x + rad, y + h - rad, Math.PI / 2, Math.PI);
    pushLine(x, y + h - rad, x, y + rad);
    pushArc(x + rad, y + rad, Math.PI, Math.PI * 1.5);
    return pts;
  }

  function appendHandDashedRect(parent, x, y, w, h, r, opts) {
    const rand = mulberry32(opts.seed || 1);
    const step = 2;
    const pts = sampleRoundedRectPoints(x, y, w, h, r, step);
    if (pts.length < 4) return;
    const dashMin = opts.dashMin || 9;
    const dashMax = opts.dashMax || 18;
    const gapMin = opts.gapMin || 6;
    const gapMax = opts.gapMax || 11;
    const baseW = opts.strokeWidth || 1.7;
    const color = opts.stroke || '#6f5a43';

    let i = 0;
    while (i < pts.length) {
      const dashPts = Math.max(3, Math.round((dashMin + rand() * (dashMax - dashMin)) / step));
      const gapPts = Math.max(2, Math.round((gapMin + rand() * (gapMax - gapMin)) / step));
      const endIdx = Math.min(pts.length - 1, i + dashPts);
      if (endIdx - i >= 2) {
        const p0 = pts[i];
        const p1 = pts[endIdx];
        const pm = pts[Math.floor((i + endIdx) / 2)];
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        const sx = p0[0] + (rand() - 0.5) * 1.2;
        const sy = p0[1] + (rand() - 0.5) * 1.2;
        const ex = p1[0] + (rand() - 0.5) * 1.2;
        const ey = p1[1] + (rand() - 0.5) * 1.2;
        const bend = (rand() - 0.5) * 2.6;
        const mx = pm[0] + nx * bend;
        const my = pm[1] + ny * bend;
        const sw = (baseW * (0.86 + rand() * 0.26)).toFixed(2);
        parent.appendChild(svgEl('path', {
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
          fill: 'none',
          stroke: color,
          'stroke-width': sw,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }));
      }
      i = endIdx + gapPts;
    }
  }

  function paintHandFrame(el, seed) {
    const frame = el.querySelector('.hand-frame');
    if (!frame) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return;
    frame.setAttribute('viewBox', `-3 -3 ${w + 6} ${h + 6}`);
    frame.innerHTML = '';
    appendHandDashedRect(frame, 0.5, 0.5, w - 1, h - 1, 9, {
      seed,
      stroke: '#6f5a43',
      strokeWidth: 1.45,
      dashMin: 10,
      dashMax: 20,
      gapMin: 4,
      gapMax: 7,
    });
  }

  function paintSolidHandFrame(el, seed, radius) {
    if (!el || typeof rough === 'undefined') return;
    const frame = el.querySelector('.hand-frame');
    if (!frame) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return;
    frame.setAttribute('viewBox', `-3 -3 ${w + 6} ${h + 6}`);
    frame.innerHTML = '';
    const r = Math.max(4, Math.min(radius || 20, (h - 1) / 2, (w - 1) / 2));
    const x = 0.5, y = 0.5, rw = w - 1, rh = h - 1;
    const d = [
      `M ${x + r} ${y}`,
      `L ${x + rw - r} ${y}`,
      `A ${r} ${r} 0 0 1 ${x + rw} ${y + r}`,
      `L ${x + rw} ${y + rh - r}`,
      `A ${r} ${r} 0 0 1 ${x + rw - r} ${y + rh}`,
      `L ${x + r} ${y + rh}`,
      `A ${r} ${r} 0 0 1 ${x} ${y + rh - r}`,
      `L ${x} ${y + r}`,
      `A ${r} ${r} 0 0 1 ${x + r} ${y} Z`,
    ].join(' ');
    const g = rough.svg(frame).path(d, {
      disableMultiStroke: true,
      roughness: 1.2,
      bowing: 0.95,
      stroke: '#6f5a43',
      strokeWidth: 1.55,
      fill: 'none',
      seed: seed || 9419,
    });
    g.querySelectorAll('path').forEach(p => {
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
    });
    frame.appendChild(g);
  }

  function decorateHandSwatches() {
    if (typeof rough === 'undefined') return;
    const lightFills = new Set(['#ffffff', ...DoodleTemplates.palette.fill]);
    const swatches = root.querySelectorAll('.ink-dot, .card-color-dot, .fill-dot, .ribbon-dot');
    swatches.forEach((btn, idx) => {
      btn.innerHTML = '';
      const s = svgEl('svg', { class: 'swatch-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      const rcDot = rough.svg(s);
      const seed = 7100 + idx * 97;
      const isNone = btn.classList.contains('is-none');
      const color = btn.dataset.color || btn.dataset.ribbon || btn.dataset.fill || '#ffffff';

      if (isNone) {
        const blob = rcDot.circle(12, 12, 12.6, {
          fill: '#ffffff', fillStyle: 'solid',
          stroke: 'rgb(111 90 67 / .48)', strokeWidth: 0.95,
          roughness: 1.05, disableMultiStroke: true, seed,
        });
        const slash = rcDot.line(7.8, 16.2, 16.2, 7.8, {
          stroke: '#c2412d', strokeWidth: 1.55, roughness: 0.9, disableMultiStroke: true, seed: seed + 7,
        });
        slash.querySelectorAll('path').forEach(p => p.setAttribute('stroke-linecap', 'round'));
        s.appendChild(blob);
        s.appendChild(slash);
      } else {
        const isLight = lightFills.has(color.toLowerCase());
        const blob = rcDot.circle(12, 12, 12.8, {
          fill: color, fillStyle: 'solid',
          stroke: isLight ? 'rgb(111 90 67 / .42)' : 'rgb(80 68 54 / .22)',
          strokeWidth: 0.9, roughness: 1.05, disableMultiStroke: true, seed,
        });
        s.appendChild(blob);
      }

      const ringWrap = svgEl('g', { class: 'swatch-ring' });
      const ring = rcDot.circle(12, 12, 19.6, {
        fill: 'none', stroke: '#504436', strokeWidth: 1.55,
        roughness: 1.45, bowing: 1.1, disableMultiStroke: true, seed: seed + 19,
      });
      ring.querySelectorAll('path').forEach(p => {
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
      });
      ringWrap.appendChild(ring);
      s.appendChild(ringWrap);
      btn.appendChild(s);
    });
  }

  function decorateHandSeps() {
    const seps = root.querySelectorAll('.desk-sep, .card-sep, .ctx-sep');
    seps.forEach((sep, idx) => {
      sep.innerHTML = '';
      const isDock = sep.classList.contains('desk-sep');
      const h = isDock ? 18 : 16;
      const midY = h / 2;
      const cx = (idx % 2 === 0) ? 2.1 : 3.9;
      const dx = (idx % 2 === 0) ? 3.2 : 2.8;
      const s = svgEl('svg', { viewBox: `0 0 6 ${h}`, width: 6, height: h, 'aria-hidden': 'true' });
      s.style.display = 'block';
      s.style.overflow = 'visible';
      s.appendChild(svgEl('path', {
        d: `M ${dx} 1.2 Q ${cx} ${midY}, ${6 - dx} ${h - 1.2}`,
        fill: 'none', stroke: '#8e7b63', 'stroke-width': 1.25, 'stroke-linecap': 'round', opacity: 0.46,
      }));
      sep.appendChild(s);
    });
  }

  function edgeAnchorOnShape(shape, targetX, targetY) {
    const cx = shape.x + shape.w / 2;
    const cy = shape.y + shape.h / 2;
    const dx = targetX - cx, dy = targetY - cy;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: cx, y: cy };
    if (shape.kind === 'ellipse') {
      const rx = Math.max(10, shape.w / 2 + 4);
      const ry = Math.max(10, shape.h / 2 + 4);
      const scale = 1 / Math.hypot(dx / rx, dy / ry);
      return { x: cx + dx * scale, y: cy + dy * scale };
    }
    const hw = Math.max(10, shape.w / 2 + 4);
    const hh = Math.max(10, shape.h / 2 + 4);
    const tx = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Infinity;
    const t = shape.accent === 'decision' ? 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh) : Math.min(tx, ty);
    return { x: cx + dx * t, y: cy + dy * t };
  }

  function defaultCurveOffset(p0, p2, seed) {
    const dx = p2.x - p0.x, dy = p2.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 24) return { bx: 0, by: 0 };
    const mag = Math.min(34, Math.max(14, len * 0.16));
    const sign = ((seed || 1) % 2 === 0) ? 1 : -1;
    return { bx: Math.round((-dy / len) * mag * sign), by: Math.round((dx / len) * mag * sign) };
  }

  function edgeEndpoints(fromShape, toShape, start, end) {
    const fromPos = fromShape ? { x: fromShape.x + fromShape.w / 2, y: fromShape.y + fromShape.h / 2 } : start;
    const toPos = toShape ? { x: toShape.x + toShape.w / 2, y: toShape.y + toShape.h / 2 } : end;
    const p0 = fromShape ? edgeAnchorOnShape(fromShape, toPos.x, toPos.y) : fromPos;
    const p2 = toShape ? edgeAnchorOnShape(toShape, fromPos.x, fromPos.y) : toPos;
    return { fromPos, toPos, p0, p2 };
  }

  function resolveEdgeGeometry(edge) {
    const fromShape = edge.fromId ? sheet.shapes.find(s => s.id === edge.fromId) : null;
    const toShape = edge.toId ? sheet.shapes.find(s => s.id === edge.toId) : null;
    const { p0, p2 } = edgeEndpoints(fromShape, toShape, edge.fromPos || { x: 100, y: 100 }, edge.toPos || { x: 240, y: 100 });
    const cx = (p0.x + p2.x) / 2 + (edge.bendX || 0);
    const cy = (p0.y + p2.y) / 2 + (edge.bendY || 0);
    const midX = 0.25 * p0.x + 0.5 * cx + 0.25 * p2.x;
    const midY = 0.25 * p0.y + 0.5 * cy + 0.25 * p2.y;
    const dx = p2.x - p0.x, dy = p2.y - p0.y, len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len;
    const dot = nx * (edge.bendX || 0) + ny * (edge.bendY || 0);
    if (dot < 0) { nx = -nx; ny = -ny; }
    const handleOffset = edge.label ? 24 : 0;
    return { p0, p2, cx, cy, midX, midY, handleX: midX + nx * handleOffset, handleY: midY + ny * handleOffset };
  }

  function shapeContains(s, wx, wy) {
    if (s.accent === 'decision') {
      return Math.abs(wx - s.x - s.w / 2) / (s.w / 2 + 4) + Math.abs(wy - s.y - s.h / 2) / (s.h / 2 + 4) <= 1;
    }
    if (s.kind === 'ellipse') {
      const rx = Math.max(10, s.w / 2 + 4);
      const ry = Math.max(10, s.h / 2 + 4);
      const nx = (wx - (s.x + s.w / 2)) / rx;
      const ny = (wy - (s.y + s.h / 2)) / ry;
      return nx * nx + ny * ny <= 1;
    }
    if (s.kind === 'dashed') {
      const inOuter = wx >= s.x - 10 && wx <= s.x + s.w + 10 && wy >= s.y - 10 && wy <= s.y + s.h + 10;
      if (!inOuter) return false;
      return (wy <= s.y + 36) || (wx <= s.x + 12) || (wx >= s.x + s.w - 12) || (wy >= s.y + s.h - 12);
    }
    return wx >= s.x - 4 && wx <= s.x + s.w + 4 && wy >= s.y - 4 && wy <= s.y + s.h + 4;
  }

  // 图和贴纸共用一层，点选、右键和牵线均从这一层最上面开始。
  const isMedia = s => s.kind === 'image' || s.kind === 'sticker';
  function mediaAt(wx, wy, skip) {
    return sheet.shapes.findLast(s => s !== skip && isMedia(s) && shapeContains(s, wx, wy));
  }

  // 只在牵线时放宽命中范围。框内按叠放顺序取最上层，框外取边缘最近的一个。
  function connectionTarget(from, wx, wy) {
    const media = mediaAt(wx, wy, from);
    if (media) return media;
    let closest = null, best = SNAP_DISTANCE + 1e-6;
    for (let i = sheet.shapes.length - 1; i >= 0; i--) {
      const s = sheet.shapes[i];
      if (s === from || s.kind === 'dashed') continue;
      const rx = s.w / 2, ry = s.h / 2;
      const dx = Math.abs(wx - s.x - rx), dy = Math.abs(wy - s.y - ry);
      if (dx > rx + best || dy > ry + best) continue;
      let distance;
      if (s.accent === 'decision') {
        if (dx / rx + dy / ry <= 1) return s;
        distance = distToSegment(dx, dy, 0, ry, rx, 0);
      } else if (s.kind === 'ellipse') {
        // 沿椭圆法线估算到轮廓的距离，四角空白处不吸附。
        const r = Math.hypot(dx / rx, dy / ry);
        if (r <= 1) return s;
        distance = (r - 1) * r / Math.hypot(dx / (rx * rx), dy / (ry * ry));
      } else {
        const corner = s.kind === 'text' ? 6 : 12;
        distance = Math.hypot(Math.max(0, dx - rx + corner), Math.max(0, dy - ry + corner)) - corner;
        if (distance <= 0) return s;
      }
      if (distance < best) {
        closest = s;
        best = distance;
      }
    }
    return closest;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function strokeHits(stroke, wx, wy, radius) {
    const pts = stroke.points || [];
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - wx, pts[i][1] - wy) <= radius) return true;
      if (i > 0 && distToSegment(wx, wy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= radius) return true;
    }
    return false;
  }

  function edgeHits(edge, wx, wy, radius) {
    const { p0, p2, cx, cy, midX, midY } = resolveEdgeGeometry(edge);
    if (edge.label && Math.abs(wx - midX) <= Math.max(24, edge.label.length * 9) && Math.abs(wy - midY) <= 15) return true;
    let prevX = p0.x, prevY = p0.y;
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, mt = 1 - t;
      const x = mt * mt * p0.x + 2 * mt * t * cx + t * t * p2.x;
      const y = mt * mt * p0.y + 2 * mt * t * cy + t * t * p2.y;
      if (distToSegment(wx, wy, prevX, prevY, x, y) <= radius) return true;
      prevX = x; prevY = y;
    }
    return false;
  }

  function hitTestWorld(wx, wy) {
    for (let i = sheet.edges.length - 1; i >= 0; i--) {
      if (edgeHits(sheet.edges[i], wx, wy, 15)) return { type: 'edge', id: sheet.edges[i].id };
    }
    const media = mediaAt(wx, wy);
    if (media) return { type: 'shape', id: media.id };
    for (let i = sheet.shapes.length - 1; i >= 0; i--) {
      const s = sheet.shapes[i];
      if (s.kind !== 'dashed' && !isMedia(s) && shapeContains(s, wx, wy)) return { type: 'shape', id: s.id };
    }
    for (let i = sheet.shapes.length - 1; i >= 0; i--) {
      const s = sheet.shapes[i];
      if (s.kind === 'dashed' && shapeContains(s, wx, wy)) return { type: 'shape', id: s.id };
    }
    return null;
  }

  function measureNoteSize(text, fontSize) {
    const fs = fontSize || 21;
    const lines = String(text || '').split('\n');
    let maxW = fs * 2.6;
    textMeasure.style.fontSize = `${fs}px`;
    textMeasure.style.lineHeight = '1.38';
    for (const line of lines) {
      textMeasure.textContent = line || ' ';
      maxW = Math.max(maxW, textMeasure.offsetWidth);
    }
    const lineH = Math.round(fs * 1.38);
    return {
      w: Math.max(Math.round(fs * 3.8), Math.ceil(maxW + 14)),
      h: Math.max(Math.round(fs * 1.6), Math.ceil(lines.length * lineH + 10)),
    };
  }

  function diamondPath({ x, y, w, h }, pad = 0) {
    return `M${x + w / 2} ${y - pad} L${x + w + pad} ${y + h / 2} L${x + w / 2} ${y + h + pad} L${x - pad} ${y + h / 2} Z`;
  }

  let inkMeasure;
  function renderShapeText(group, shape) {
    if (!shape.text) return;
    const fs = shape.fontSize || defaultFontSize(shape.kind);
    const columns = DoodleTemplates.columns(shape);
    const lines = shape.tplRole ? DoodleTemplates.lines(shape) : shape.text.replaceAll('\t', '  ').split('\n');
    const isNote = shape.kind === 'text';
    const lineH = Math.round(fs * (isNote ? 1.38 : 1.34));
    const tx = isNote ? shape.x + 4 : shape.tplRole === 'entry' ? shape.x + 32 : shape.x + shape.w / 2;
    const startY = isNote
      ? shape.y + Math.round(fs * 0.98)
      : shape.kind === 'dashed'
        ? shape.y + Math.round(fs * 1.6)
        : shape.y + shape.h / 2 - ((lines.length - 1) * lineH) / 2 + Math.round(fs * 0.34);

    const heading = shape.accent === 'heading' || shape.accent === 'section';
    const marker = DoodleTemplates.highlighted(shape);
    const textEl = svgEl('text', {
      x: tx, y: startY,
      style: `font-size:${fs}px;fill:${shape.textColor || (isNote && shape.stroke) || '#3d3228'}`,
      class: 'shape-text' + (heading ? ' sketch-heading' : '') + (shape.textColor === '#ffffff' ? ' white-ink' : '') + (isNote ? ' is-note' : ''),
    });
    if (marker || columns) {
      inkMeasure ??= document.createElement('canvas').getContext('2d');
      inkMeasure.font = fs + (heading ? 'px "LXGW Marker Gothic", Yozai, sans-serif' : 'px Excalifont, Xiaolai, Yozai, "LXGW WenKai Lite", sans-serif');
    }
    const brush = marker && svgEl('g', { filter: 'url(#' + texId + ')', 'pointer-events': 'none' });
    const rand = mulberry32(shape.seed || 1);
    function write(line, x, baseline, anchor, room = Infinity) {
      const natural = marker || columns ? inkMeasure.measureText(line).width : 0;
      const width = Math.min(room, natural);
      const span = svgEl('tspan', { x, y: baseline, style: 'text-anchor:' + anchor }, line || ' ');
      if (natural > room) {
        span.setAttribute('textLength', width);
        span.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      }
      textEl.append(span);
      if (!marker || !line.trim()) return;
      const start = x - (anchor === 'start' ? 0 : anchor === 'end' ? width : width / 2);
      const left = start - fs * .14, right = start + width + fs * .18;
      const base = baseline - fs * .08;
      for (let i = 0; i < 10; i++) {
        const y = base + (i - 5) * fs * .037;
        const mid = (left + right) / 2;
        const d = 'M' + (left + rand() * 10) + ' ' + (y + 2) + ' Q' + mid + ' ' + (y - rand() * 4) +
          ' ' + (right - rand() * 10) + ' ' + (y - 2);
        brush.append(svgEl('path', { d, fill: 'none', stroke: DoodleTemplates.palette.ribbons.includes(shape.highlightColor) ? shape.highlightColor : DoodleTemplates.palette.ribbons[0], 'stroke-linecap': 'round',
          'stroke-width': fs * .08, opacity: .24 + rand() * .29 }));
      }
    }
    if (columns) {
      // 两边共用一条基线。金额、时间等短值优先按原宽排，长文只收窄自己的栏。
      const pad = Math.min(15, shape.w * .1, fs * .75);
      const available = Math.max(1, shape.w - pad * 2 - Math.min(14, shape.w * .1, fs * .7));
      const right = Math.min(inkMeasure.measureText(columns[1]).width, available * .55);
      const left = Math.min(inkMeasure.measureText(columns[0]).width, available - right);
      write(columns[0], shape.x + pad, startY, 'start', available - right);
      write(columns[1], shape.x + shape.w - pad, startY, 'end', available - left);
    } else {
      const anchor = isNote || shape.tplRole === 'entry' ? 'start' : 'middle';
      lines.forEach((line, i) => write(line, tx, startY + i * lineH, anchor));
    }
    if (brush) group.append(brush);
    // 题眼的两笔线跟着字和框一起动，不生成可误选的散落笔迹。
    if (shape.accent === 'topic') {
      const y = Math.min(startY + (lines.length - 1) * lineH + 5, shape.y + shape.h - 12);
      const half = Math.min(shape.w * .34, Math.max(...lines.map(line => [...line].length)) * fs * .49);
      for (let i = 0; i < 2; i++) {
        const pen = rc.line(tx - half + 3 * i, y + i * 3, tx + half - 6 * i, y + i * 3 - 2,
          { seed: (shape.seed || 1) + i, stroke: '#9982d9', strokeWidth: 1.45, roughness: .8, disableMultiStroke: true });
        group.appendChild(pen);
      }
    }
    group.appendChild(textEl);
  }

  function appendArrow(g, geom, seed, color, interactive, scale = 1) {
    const { p0, p2, cx, cy } = geom;
    const d = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    if (interactive) {
      g.appendChild(svgEl('path', { d, class: 'edge-hit' }));
      g.appendChild(svgEl('path', { d, class: 'edge-hover-glow' }));
    }
    g.appendChild(rc.path(d, { seed, roughness: 1.15 * scale, stroke: color, strokeWidth: 1.85 * scale }));
    const angle = Math.atan2(p2.y - cy, p2.x - cx);
    const wing = a => [p2.x - 11.5 * scale * Math.cos(a), p2.y - 11.5 * scale * Math.sin(a)];
    g.appendChild(rc.linearPath([wing(angle - Math.PI / 6.2), [p2.x, p2.y], wing(angle + Math.PI / 6.2)], {
      seed: seed + 3, roughness: 0.9 * scale, stroke: color, strokeWidth: 1.9 * scale,
    }));
  }

  function sizeTemplate() {
    if (preview || !stage.offsetWidth || interaction) return;
    let right = 0;
    const include = x => { if (Number.isFinite(x)) right = Math.max(right, x); };
    for (const s of sheet.shapes) include(s.x + s.w);
    for (const st of sheet.strokes) for (const p of st.points) include(p[0]);
    const frame = frameSize();
    const height = DoodleTemplates.canvasHeight(sheet, frame.height);
    const templated = sheet.shapes.some(s => s.tplRole) || right > frame.width || height > frame.height;
    stage.classList.toggle('has-template', templated || zoom !== 1);
    svg.style.zoom = zoom === 1 ? '' : String(zoom);
    // 缩小后可见的空白仍可落笔，扩展视区本身不写入纸长。
    svg.style.width = zoom === 1 ? '' : Math.max(frame.width, stage.clientWidth / zoom) + 'px';
    svg.style.height = zoom === 1 ? '' : Math.min(DoodleTemplates.canvasMaxHeight, Math.max(frame.height, stage.clientHeight / zoom)) + 'px';
    stage.classList.toggle('at-canvas-limit', height === DoodleTemplates.canvasMaxHeight || (zoom < 1 && height > frame.height && height * zoom + 76 > stage.clientHeight));
    svg.style.minHeight = templated ? height + 'px' : '';
    if (templated) right += 6;
    svg.style.minWidth = right > stage.clientWidth / zoom ? right + 'px' : '';
    window.PaperScroll?.update(stage);
  }

  function renderStrokes() {
    layerBack.innerHTML = '';
    layerFront.innerHTML = '';
    if (typeof PerfectFreehand === 'undefined') return;
    for (const st of sheet.strokes) {
      const preset = PEN_PRESETS[st.preset] || PEN_PRESETS['pen-fine'];
      const outline = PerfectFreehand.getStroke(st.points, {
        size: preset.size, thinning: preset.thinning, smoothing: preset.smoothing,
        streamline: preset.streamline, simulatePressure: true, last: true,
      });
      const d = getSvgPathFromStroke(outline);
      if (!d) continue;
      const attrs = { d, fill: st.color || '#3d3228', class: 'stroke-path', 'data-stroke-id': st.id };
      if (st.preset === 'pen-crayon') attrs.filter = `url(#${texId})`;
      (preset.layer === 'back' ? layerBack : layerFront).appendChild(svgEl('path', attrs));
    }
  }

  function render(opts = {}) {
    const keepStrokes = opts.keepStrokes === true;
    const dragging = opts.dragging === true;
    sizeTemplate();
    layerDashed.innerHTML = '';
    layerEdges.innerHTML = '';
    layerShapes.innerHTML = '';
    layerMedia.innerHTML = '';
    layerUi.innerHTML = '';
    if (!keepStrokes) renderStrokes();

    if (rc) {
      const labels = new Map(sheet.shapes.filter(s => s.tplRole === 'label').map(s => [s.tplGroup, s.text]));
      const sequence = new Map();
      for (const s of sheet.shapes) {
        const g = svgEl('g', { class: 'shape-group', 'data-shape-id': s.id });
        if (opts.updated === s) g.classList.add('sketch-ink-update');
        // 细小的框减轻线重，留足内部写字的空间。
        const fine = Math.min(1, Math.max(.46, s.h / (s.kind === 'dashed' ? 80 : 40)));
        if (s.tplRole === 'add') {
          const editing = !textEditorCard.hidden && editTarget?.id === s.id;
          g.classList.add('doodle-add');
          g.setAttribute('data-group', s.tplGroup);
          g.append(svgEl('rect', { x: s.x, y: s.y, width: s.w, height: s.h, rx: 9,
            fill: s.fill || '#f2e6ca', 'fill-opacity': .25, stroke: '#aa9171', 'stroke-width': 1.15, 'stroke-dasharray': '5 4' }));
          if (!editing) g.append(svgEl('text', { class: 'doodle-add-text', x: s.x + s.w / 2, y: s.y + s.h / 2 + 5,
            'text-anchor': 'middle', 'font-size': 14, fill: '#836d57' }, sketchWord('addItem')));
          if (!preview && isEditable()) {
            const groupLabel = labels.get(s.tplGroup) || '';
            g.setAttribute('data-group-label', groupLabel);
            g.setAttribute('role', 'button');
            g.setAttribute('tabindex', '0');
            g.setAttribute('aria-label', addItemAria(groupLabel));
            g.addEventListener('keydown', e => {
              if (!['Enter', ' '].includes(e.key)) return;
              e.preventDefault(); e.stopPropagation(); activateBoard(); select(item.id);
              openTextCard('shape', s.id);
            });
          }
          layerShapes.appendChild(g);
        } else if (s.kind === 'sticker') {
          if (departingSticker?.shapeId === s.id || (interaction?.ghost && interaction.shapeId === s.id)) continue;
          townStickers.draw(g, s);
          layerMedia.appendChild(g);
        } else if (s.kind === 'image') {
          paintPicture(g, s);
          layerMedia.appendChild(g);
        } else if (s.kind === 'rect') {
          const path = s.accent === 'decision' ? diamondPath(s) : makeRoundedRectPath(s.x, s.y, s.w, s.h, 12 * fine);
          const shapeNode = rc.path(path, {
            seed: s.seed || 1, roughness: 1.25 * fine, bowing: 1.05,
            stroke: s.stroke || '#3d3228', strokeWidth: 1.85 * fine,
            fill: s.fill || 'none', fillStyle: 'solid',
          });
          g.appendChild(svgEl('path', { d: path, fill: 'transparent' }));
          g.appendChild(shapeNode);
          if (s.tplRole === 'entry') {
            const n = (sequence.get(s.tplGroup) || 0) + 1;
            sequence.set(s.tplGroup, n);
            g.append(svgEl('text', { x: s.x + 16, y: s.y + s.h / 2 + 4, 'font-size': 12,
              fill: '#795b40', 'text-anchor': 'middle' }, String(n).padStart(2, '0')));
          }
          renderShapeText(g, s);
          layerShapes.appendChild(g);
        } else if (s.kind === 'ellipse') {
          const topic = s.accent === 'topic';
          const shapeNode = rc.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w, s.h, {
            seed: s.seed || 1, roughness: 1.25 * fine, bowing: 1.0,
            stroke: topic ? '#cfbff4' : s.stroke || '#3d3228', strokeWidth: topic ? 4.5 : 1.85 * fine,
            fill: s.fill || 'none', fillStyle: 'solid',
          });
          g.appendChild(svgEl('ellipse', { cx: s.x + s.w / 2, cy: s.y + s.h / 2, rx: s.w / 2, ry: s.h / 2, fill: 'transparent' }));
          g.appendChild(shapeNode);
          renderShapeText(g, s);
          layerShapes.appendChild(g);
        } else if (s.kind === 'dashed') {
          const visual = svgEl('g', { style: 'pointer-events:none' });
          appendHandDashedRect(visual, s.x, s.y, s.w, s.h, 14 * fine, {
            seed: s.seed || 1, stroke: s.stroke || '#6f5a43', strokeWidth: 1.75 * fine,
            dashMin: 10 * fine, dashMax: 19 * fine, gapMin: 7 * fine, gapMax: 12 * fine,
          });
          g.appendChild(visual);
          g.appendChild(svgEl('rect', {
            x: s.x, y: s.y, width: s.w, height: s.h, rx: 14,
            fill: 'none', stroke: 'transparent', 'stroke-width': 20, style: 'pointer-events:stroke',
          }));
          g.appendChild(svgEl('rect', {
            x: s.x, y: s.y, width: s.w, height: 36, rx: 8,
            fill: 'transparent', style: 'pointer-events:all',
          }));
          renderShapeText(g, s);
          layerDashed.appendChild(g);
        } else if (s.kind === 'text') {
          g.appendChild(svgEl('rect', { x: s.x, y: s.y, width: s.w, height: s.h, rx: 6, fill: 'transparent', stroke: 'none' }));
          renderShapeText(g, s);
          layerShapes.appendChild(g);
        }
      }

      for (const edge of sheet.edges) {
        const geom = resolveEdgeGeometry(edge);
        const g = svgEl('g', { class: 'edge-group', 'data-edge-id': edge.id });
        if (opts.updated === edge) g.classList.add('sketch-ink-update');
        const fine = Math.min(1, Math.max(.46, Math.hypot(geom.p2.x - geom.p0.x, geom.p2.y - geom.p0.y) / 32));
        appendArrow(g, geom, edge.seed || 77, edge.color || '#3d3228', true, fine);

        if (edge.label) {
          const lfs = edge.labelSize || 15;
          const tw = Math.max(36 * fine, edge.label.length * (lfs * 0.95) + 14 * fine);
          const th = Math.round(lfs * 1.45);
          g.appendChild(svgEl('rect', {
            x: geom.midX - tw / 2, y: geom.midY - th / 2, width: tw, height: th,
            class: 'edge-label-bg' + (edge.labelColor === '#ffffff' ? ' white-ink' : ''),
          }));
          g.appendChild(svgEl('text', {
            x: geom.midX, y: geom.midY,
            style: `font-size:${lfs}px;fill:${edge.labelColor || '#4a423b'}`,
            class: 'edge-label-text',
          }, edge.label));
        }
        layerEdges.appendChild(g);
      }
    }

    renderSelectionOverlay(dragging);
  }

  function renderSelectionOverlay(dragging = false) {
    layerUi.innerHTML = '';
    ctxPop.hidden = true;
    if (!selection || !textEditorCard.hidden || !isEditable() || !rc) return;

    if (selection.type === 'shape') {
      const s = sheet.shapes.find(item => item.id === selection.id);
      if (!s) { selection = null; return; }
      if (s.kind === 'sticker' && (departingSticker?.shapeId === s.id ||
          (interaction?.shapeId === s.id && interaction.moved))) return;
      const baseSeed = (s.seed || 100) + 500;
      const box = svgEl('g', { style: 'pointer-events:none' });
      appendHandDashedRect(box, s.x - 5, s.y - 5, s.w + 10, s.h + 10, 8, {
        seed: baseSeed, stroke: '#7a6855', strokeWidth: 1.4,
        dashMin: 7, dashMax: 13, gapMin: 5, gapMax: 9,
      });
      layerUi.appendChild(box);

      const corners = [
        ['nw', s.x - 5, s.y - 5], ['ne', s.x + s.w + 5, s.y - 5],
        ['sw', s.x - 5, s.y + s.h + 5], ['se', s.x + s.w + 5, s.y + s.h + 5],
      ];
      corners.forEach(([dir, hx, hy], i) => {
        const dot = rc.rectangle(hx - 4.5, hy - 4.5, 9, 9, {
          seed: baseSeed + 10 + i, roughness: 1.2,
          stroke: '#5b8fc4', strokeWidth: 1.5, fill: '#fffdf7', fillStyle: 'solid',
        });
        dot.setAttribute('pointer-events', 'none');
        layerUi.appendChild(dot);
        layerUi.appendChild(svgEl('rect', { x: hx - 8, y: hy - 8, width: 16, height: 16, class: 'ui-hit-handle', 'data-resize': dir }));
      });

      // 无框文字沿用排版后的文字范围，连线点只画在选中层。
      const ports = [
        ['n', s.x + s.w / 2, s.y - 15], ['s', s.x + s.w / 2, s.y + s.h + 15],
        ['w', s.x - 15, s.y + s.h / 2], ['e', s.x + s.w + 15, s.y + s.h / 2],
      ];
      ports.forEach(([side, px, py], i) => {
        const ring = rc.circle(px, py, 11, {
          seed: baseSeed + 30 + i, roughness: 1.25,
          stroke: '#c2412d', strokeWidth: 1.5, fill: '#fff8e2', fillStyle: 'solid',
        });
        ring.setAttribute('pointer-events', 'none');
        layerUi.appendChild(ring);
        layerUi.appendChild(svgEl('circle', { cx: px, cy: py, r: 9, class: 'ui-hit-port', 'data-port': side }));
      });
      if (s.kind === 'sticker' || dragging) return;
      const showFills = s.kind === 'rect' || s.kind === 'ellipse';
      positionCtxPop(s.x + s.w / 2, s.y - 28, s.fill || '', showFills, s.y + s.h + 28, s);
    } else if (selection.type === 'edge') {
      const edge = sheet.edges.find(item => item.id === selection.id);
      if (!edge) { selection = null; return; }
      const geom = resolveEdgeGeometry(edge);
      const baseSeed = (edge.seed || 77) + 900;

      const guide = rc.line(geom.midX, geom.midY, geom.handleX, geom.handleY, {
        seed: baseSeed, roughness: 1.1, disableMultiStroke: true, stroke: '#5b8fc4', strokeWidth: 1.15,
      });
      guide.setAttribute('pointer-events', 'none');
      layerUi.appendChild(guide);

      const handle = rc.circle(geom.handleX, geom.handleY, 13, {
        seed: baseSeed + 5, roughness: 1.2, stroke: '#5b8fc4', strokeWidth: 1.6, fill: '#fff8e2', fillStyle: 'solid',
      });
      handle.setAttribute('pointer-events', 'none');
      layerUi.appendChild(handle);
      layerUi.appendChild(svgEl('circle', { cx: geom.handleX, cy: geom.handleY, r: 10, class: 'ui-hit-bend', 'data-bend': edge.id }));

      if (dragging) return;
      positionCtxPop(geom.midX, Math.min(geom.midY, geom.handleY) - 18, '', false, Math.max(geom.midY, geom.handleY) + 18);
    }
  }

  function positionCtxPop(wx, wy, currentFill, showFills, below, shape) {
    const at = worldToStage(wx, wy);
    below = at.y + (below - wy) * zoom;
    if (below < 0 || at.y > stage.clientHeight) return;
    syncRemoveLabel(shape?.kind === 'image');
    shapeSwitch.hidden = !shape || shape.tplRole || !['rect', 'ellipse', 'dashed'].includes(shape.kind);
    if (!shapeSwitch.hidden) {
      const current = shape.accent === 'decision' ? 'decision' : shape.kind;
      for (const button of shapeSwitch.children) button.setAttribute('aria-pressed', String(current === button.dataset.frame));
    }
    ctxPop.querySelectorAll('.fill-dot, [data-role="fill-sep"]').forEach(el => { el.hidden = !showFills; });
    if (showFills) {
      ctxPop.querySelectorAll('.fill-dot').forEach(btn => {
        btn.classList.toggle('is-active', (btn.dataset.fill || '') === currentFill);
      });
    }
    ctxPop.hidden = false;
    const popW = ctxPop.offsetWidth || 160;
    const left = Math.max(10, Math.min((stage.clientWidth || 640) - popW - 10, at.x - popW / 2));
    // 窄板文具条按可用宽度缩放。给实际显示的文具条和标题各留出空隙。
    const dock = dockEl.getBoundingClientRect();
    const ceiling = 40;
    const floor = (dock.height ? dock.top - stage.getBoundingClientRect().top : stage.clientHeight) - ctxPop.offsetHeight - 8;
    const above = at.y - ctxPop.offsetHeight;
    const preferAbove = above >= ceiling || (below > floor && ceiling - above <= below - floor);
    const top = Math.max(ceiling, Math.min(floor, preferAbove ? above : below));
    ctxPop.style.left = `${left}px`;
    ctxPop.style.top = `${top}px`;
    paintHandFrame(ctxPop, 9101);
  }

  function sizeTierMapFor(kind) {
    return kind === 'text' ? SIZE_TIERS.text : kind === 'dashed' ? SIZE_TIERS.dashed : kind === 'edge' ? SIZE_TIERS.edge : SIZE_TIERS.shape;
  }

  function syncTextCardPreview() {
    if (!editDraft) return;
    // 字号、墨色和底刷仅作用于成稿，编辑时保留统一的深色纯文本。
    ribbonBar.hidden = editDraft.kind === 'edge';
    for (const btn of ribbonBar.querySelectorAll('[data-ribbon]')) {
      const current = editDraft.highlight ? editDraft.highlightColor : '';
      btn.classList.toggle('is-active', btn.dataset.ribbon === current);
      btn.setAttribute('aria-pressed', String(btn.dataset.ribbon === current));
    }
    textEditorCard.querySelector('.column-tip').hidden = !DoodleTemplates.canSplit(editDraft);
    const map = sizeTierMapFor(editDraft.kind);
    let activeTier = 'md', bestDiff = Infinity;
    for (const [k, v] of Object.entries(map)) {
      const d = Math.abs(editDraft.fontSize - v);
      if (d < bestDiff) { bestDiff = d; activeTier = k; }
    }
    textEditorCard.querySelectorAll('.size-btn').forEach(b => b.classList.toggle('is-active', b.dataset.size === activeTier));
    textEditorCard.querySelectorAll('.card-color-dot').forEach(b => b.classList.toggle('is-active', b.dataset.color === editDraft.color));
  }

  function positionTextCard() {
    if (!editAnchor) return;
    // 编辑纸在窗口顶层，仍是本板的子节点。优先贴在原文下方或上方，放不下再居中。
    const { anchorX, anchorY, anchorTop } = editAnchor;
    const paper = svg.getBoundingClientRect();
    const x = paper.left + anchorX * zoom;
    const below = paper.top + anchorY * zoom;
    const above = paper.top + anchorTop * zoom;
    const cw = textEditorCard.offsetWidth, ch = textEditorCard.offsetHeight;
    const topEdge = viewport.getBoundingClientRect().top + 12;
    const bottomEdge = innerHeight - 12;
    let top = (innerHeight - ch) / 2, left = (innerWidth - cw) / 2;
    const fitsBelow = below >= topEdge && below + ch <= bottomEdge;
    const fitsAbove = above <= bottomEdge && above - ch - 10 >= topEdge;
    if (fitsBelow || fitsAbove) {
      top = fitsBelow ? below : above - ch - 10;
      left = Math.min(innerWidth - cw - 12, Math.max(12, stage.getBoundingClientRect().left, x - cw / 2));
    }
    textEditorCard.style.left = `${Math.round(left)}px`;
    textEditorCard.style.top = `${Math.round(top)}px`;
    if (cw !== editAnchor.width || ch !== editAnchor.height) {
      editAnchor.width = cw;
      editAnchor.height = ch;
      paintHandFrame(textEditorCard, 9203);
    }
  }

  function fitTextCard() {
    if (!editAnchor) return;
    const text = cardTextarea.value;
    textEditorCard.classList.toggle('is-long', text.length > 22 || text.includes('\n'));
    // 窗口还有余宽时，先减少自动折行，再允许输入区纵向滚动。
    textEditorCard.classList.remove('is-wide');
    if (cardTextarea.scrollHeight > cardTextarea.clientHeight + 1) textEditorCard.classList.add('is-wide');
    positionTextCard();
  }

  cardTextarea.addEventListener('input', fitTextCard);

  function openTextCard(type, id, draftShape = null) {
    if (!isEditable()) return;
    let anchorX = 200, anchorY = 200, anchorTop = 200;
    if (type === 'shape') {
      const s = draftShape || sheet.shapes.find(item => item.id === id);
      if (!s || s.kind === 'image' || s.kind === 'sticker') return;
      editTarget = { type: 'shape', id, draftShape };
      editDraft = {
        kind: s.kind, accent: s.accent, tplRole: s.tplRole,
        highlight: DoodleTemplates.highlighted(s),
        highlightColor: s.highlightColor || DoodleTemplates.palette.ribbons[0],
        fontSize: s.fontSize || defaultFontSize(s.kind),
        color: s.textColor || (s.kind === 'text' && s.stroke) || '#3d3228',
        origText: s.text || '',
      };
      cardTextarea.value = s.text || '';
      cardTextarea.placeholder = textPlaceholder(s);
      anchorX = s.x + s.w / 2;
      anchorY = s.kind === 'dashed' ? s.y + 42 : s.y + s.h + 10;
      anchorTop = s.y;
    } else if (type === 'edge') {
      const edge = sheet.edges.find(item => item.id === id);
      if (!edge) return;
      const geom = resolveEdgeGeometry(edge);
      editTarget = { type: 'edge', id };
      editDraft = {
        kind: 'edge',
        fontSize: edge.labelSize || defaultFontSize('edge'),
        color: edge.labelColor || '#4a423b',
        origText: edge.label || '',
      };
      cardTextarea.value = edge.label || '';
      cardTextarea.placeholder = sketchWord('placeholderEdge');
      anchorX = geom.midX;
      anchorY = geom.midY + 20;
      anchorTop = geom.midY - 12;
    } else {
      return;
    }

    editAnchor = { anchorX, anchorY, anchorTop };
    ctxPop.hidden = true;
    textEditorCard.hidden = false;
    syncHold();
    syncTextCardPreview();
    render();
    textEditorCard.showPopover();
    fitTextCard();
    viewport.addEventListener('scroll', positionTextCard);
    window.addEventListener('resize', fitTextCard);
    window.PaperScroll?.update(stage);
    cardTextarea.focus({ preventScroll: true });
    const caret = cardTextarea.scrollHeight > cardTextarea.clientHeight ? 0 : cardTextarea.value.length;
    cardTextarea.setSelectionRange(caret, caret);
    cardTextarea.scrollTop = 0;
  }

  function commitTextCard() {
    if (textEditorCard.hidden || !editTarget || !editDraft) return;
    const raw = cardTextarea.value.replace(/\r/g, '');
    const val = raw === editDraft.origText ? raw
      : DoodleTemplates.columns(editDraft, raw) ? raw.replace(/ +$/, '') : raw.trimEnd();
    let updated;
    if (editTarget.type === 'shape') {
      const s = editTarget.draftShape || sheet.shapes.find(item => item.id === editTarget.id);
      if (s) {
        if (s.tplRole === 'add' && !val.trim()) return closeTextCard();
        if (s.kind === 'text' && !val.trim()) {
          if (!editTarget.draftShape) deleteItem('shape', s.id);
          selection = null;
        } else {
          const colorChanged = editDraft.highlight && (s.highlightColor || DoodleTemplates.palette.ribbons[0]) !== editDraft.highlightColor;
          const brushChanged = colorChanged || DoodleTemplates.highlighted(s) !== editDraft.highlight;
          const changed = brushChanged || (s.text || '') !== val || (s.fontSize || defaultFontSize(s.kind)) !== editDraft.fontSize
            || (s.textColor || (s.kind === 'text' && s.stroke) || '#3d3228') !== editDraft.color;
          if (!changed) return closeTextCard();
          pushHistory();
          if (editTarget.draftShape) {
            sheet.shapes.push(s);
            selection = { type: 'shape', id: s.id };
          }
          if (s.id === 'main' && s.sampleText && val.trim() && sheet.title === s.text.trim().slice(0, 24)) {
            sheet.title = val.trim().slice(0, 24);
            syncTitleDom();
          }
          s.text = val;
          s.fontSize = editDraft.fontSize;
          s.textColor = editDraft.color;
          if (brushChanged) s.highlight = editDraft.highlight;
          if (colorChanged) s.highlightColor = editDraft.highlightColor;
          if (s.kind === 'text') {
            s.stroke = editDraft.color;
            const sz = measureNoteSize(val, s.fontSize);
            s.w = sz.w; s.h = sz.h;
          }
          if (s.tplRole) {
            if (s.tplRole === 'add') s.tplRole = 'entry';
            if (s.tplRole === 'heading' && val.trim()) { sheet.title = val.trim().slice(0, 24); syncTitleDom(); }
            sheet = DoodleTemplates.reflow(sheet, frameSize().width);
          }
          if (saveSheet() && val !== editDraft.origText) updated = sheet.shapes.find(shape => shape.id === s.id);
        }
      }
    } else if (editTarget.type === 'edge') {
      const edge = sheet.edges.find(item => item.id === editTarget.id);
      if (edge) {
        const clean = val.replace(/\n/g, ' ');
        const changed = (edge.label || '') !== clean || (edge.labelSize || defaultFontSize('edge')) !== editDraft.fontSize
          || (edge.labelColor || '#4a423b') !== editDraft.color;
        if (changed) {
          pushHistory();
          edge.label = clean;
          edge.labelSize = editDraft.fontSize;
          edge.labelColor = editDraft.color;
          if (saveSheet() && clean !== editDraft.origText) updated = edge;
        }
      }
    }
    closeTextCard(updated);
  }

  function closeTextCard(updated) {
    if (textEditorCard.hidden) return;
    editTarget = null;
    editDraft = null;
    editAnchor = null;
    viewport.removeEventListener('scroll', positionTextCard);
    window.removeEventListener('resize', fitTextCard);
    textEditorCard.hidePopover();
    // 浏览器可能到下一帧才释放隐藏输入框的焦点，不能让它接走紧接着的撤销。
    if (document.activeElement === cardTextarea) cardTextarea.blur();
    textEditorCard.hidden = true;
    syncHold();
    render({ updated });
    window.PaperScroll?.update(stage);
  }

  function setTool(tool) {
    currentTool = tool;
    if (tool !== 'select' && selection) {
      selection = null;
      renderSelectionOverlay();
    }
    if (tool.startsWith('pen-')) lastPenTool = tool;
    dockEl.querySelectorAll('.tool-item').forEach(btn => {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle('is-active', active);
      if (active) btn.style.setProperty('--pen-accent', tool === 'eraser' ? '#c2412d' : currentColor);
    });
    stage.classList.remove('mode-shape', 'mode-draw', 'mode-eraser');
    if (['rect', 'ellipse', 'dashed'].includes(tool)) stage.classList.add('mode-shape');
    else if (tool.startsWith('pen-')) stage.classList.add('mode-draw');
    else if (tool === 'eraser') stage.classList.add('mode-eraser');
    const cur = buildToolCursor(tool, currentColor);
    if (cur) stage.style.setProperty('--cur-tool', cur);
    else stage.style.removeProperty('--cur-tool');
    window.PaperScroll?.update(stage);
  }

  function toggleTool(tool) { setTool(currentTool === tool ? 'select' : tool); }

  function syncPenDyes() {
    dockEl.querySelectorAll('.pen-dye').forEach(el => { el.setAttribute('fill', currentColor); });
    dockEl.querySelectorAll('.tool-item[data-tool^="pen-"]').forEach(btn => {
      btn.style.setProperty('--pen-accent', currentColor);
    });
    if (currentTool.startsWith('pen-')) {
      stage.style.setProperty('--cur-tool', buildToolCursor(currentTool, currentColor));
    }
  }

  function spawnDefaultShape(kind, wx, wy) {
    const isNote = kind === 'text';
    const fs = defaultFontSize(kind);
    const dims = kind === 'dashed' ? { w: 240, h: 168 } : isNote ? { w: 110, h: 36 } : { w: 148, h: 78 };
    const s = {
      id: uid('s'),
      kind,
      x: isNote ? Math.round(wx - 4) : Math.round(wx - dims.w / 2),
      y: isNote ? Math.round(wy - 16) : Math.round(wy - dims.h / 2),
      w: dims.w,
      h: dims.h,
      fill: DEFAULT_SHAPE_FILL[kind] || '',
      stroke: isNote ? currentColor : DoodleTemplates.frameInk(kind, DEFAULT_SHAPE_FILL[kind]),
      textColor: isNote ? currentColor : '#3d3228',
      fontSize: fs,
      text: '',
      seed: randSeed(),
    };
    // 取消空白双击时，不留下可被点中的空文字或多余的撤销记录。
    if (isNote) {
      openTextCard('shape', s.id, s);
      return;
    }
    pushHistory();
    sheet.shapes.push(s);
    selection = { type: 'shape', id: s.id };
    saveSheet();
    setTool('select');
    render();
    openTextCard('shape', s.id);
  }

  function deleteItem(type, id) {
    pushHistory();
    if (type === 'shape') {
      const target = sheet.shapes.find(s => s.id === id);
      if (target?.kind === 'sticker') {
        const before = undoStack.at(-1);
        townStickers.tear(target, stickerGroup(id), stage, () => {
          if (disposed || !isEditable() || interaction || root.inert || !undoStack.includes(before) ||
              sheet.shapes.some(s => s.id === id)) return;
          if (undoStack.at(-1) === before) { undo(); return; }
          // 撕下后若又写了别的内容，只拼回这一张及两端仍在的连线。
          pushHistory();
          sheet.shapes.splice(before.shapes.findIndex(s => s.id === id), 0, clone(target));
          for (const edge of before.edges) {
            if (edge.fromId !== id && edge.toId !== id) continue;
            if (sheet.edges.some(e => e.id === edge.id)) continue;
            if ([edge.fromId, edge.toId].every(end => !end || sheet.shapes.some(s => s.id === end))) sheet.edges.push(clone(edge));
          }
          saveSheet();
          render();
        });
      }
      const entry = target?.tplRole === 'entry';
      if (id === 'main' && target?.sampleText === sheet.title) { sheet.title = '涂鸦板'; syncTitleDom(); }
      sheet.shapes = sheet.shapes.filter(s => s.id !== id);
      if (entry) sheet = DoodleTemplates.reflow(sheet, frameSize().width);
      sheet.edges = sheet.edges.filter(e => e.fromId !== id && e.toId !== id);
    } else if (type === 'edge') {
      sheet.edges = sheet.edges.filter(e => e.id !== id);
    }
    if (selection && selection.id === id) selection = null;
    saveSheet();
    render();
  }

  function eraseAt(wx, wy) {
    const sIdx = sheet.strokes.findIndex(st => {
      const hitRadius = Math.max(12, (PEN_PRESETS[st.preset]?.size || 8) * 0.65);
      return strokeHits(st, wx, wy, hitRadius);
    });
    if (sIdx !== -1) {
      interaction.snapshot ??= clone(sheet);
      sheet.strokes.splice(sIdx, 1);
      render();
      return;
    }
    const eIdx = sheet.edges.findIndex(ed => edgeHits(ed, wx, wy, 16));
    if (eIdx !== -1) {
      interaction.snapshot ??= clone(sheet);
      const removed = sheet.edges.splice(eIdx, 1)[0];
      if (selection?.type === 'edge' && selection.id === removed.id) selection = null;
      render();
    }
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(clone(sheet));
    sheet = undoStack.pop();
    for (const s of sheet.shapes) if (s.kind === 'sticker') townStickers.clearScrap(s.id);
    selection = null;
    saveSheet(true);
    syncTitleDom();
    render();
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(clone(sheet));
    sheet = redoStack.pop();
    selection = null;
    saveSheet(true);
    syncTitleDom();
    render();
  }

  // 用同一套画法预览框架，预览纸不注册编辑器、窗口监听或保存任务。
  if (preview) {
    render();
    svg.setAttribute('viewBox', `0 0 ${item.width} ${item.height}`);
    svg.querySelectorAll('.edge-hit,.edge-hover-glow,.sketch-layer-ui').forEach(el => el.remove());
    return svg;
  }

  // 选中当前涂鸦板：不让 board pointerdown 把选中清掉（grip 与 resize 自身会拦截）
  root.addEventListener('pointerdown', (e) => {
    if (!node.classList.contains('is-detached')) select?.(item.id);
    if (!e.target.closest('.grip, .resize, .tools, .recall')) e.stopPropagation();
  });

  // 标题单击改名
  titleBtn.addEventListener('click', (e) => {
    if (!isEditable()) return;
    e.stopPropagation();
    commitTextCard();
    titleCancelled = false;
    titleBtn.hidden = true;
    titleInput.value = sketchDefaultTitle(sheet.title) ? '' : sheet.title;
    titleInput.hidden = false;
    syncHold();
    window.PaperScroll?.update(stage);
    titleInput.focus();
    titleInput.select();
  });

  function commitTitle() {
    if (titleInput.hidden) return;
    const cancelled = titleCancelled;
    titleCancelled = false;
    if (!cancelled) {
      const raw = titleInput.value.trim();
      const next = raw || '涂鸦板';
      const unchanged = (sketchDefaultTitle(sheet.title) && !raw) || next === sheet.title;
      if (!unchanged) {
        pushHistory();
        sheet.title = next;
        saveSheet();
      }
    }
    titleInput.hidden = true;
    syncHold();
    titleBtn.hidden = false;
    syncTitleDom();
    window.PaperScroll?.update(stage);
  }

  for (const input of [titleInput, cardTextarea]) {
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
      composing = false;
      if (leaveAfterEdit) queueMicrotask(deactivateBoard);
      else if (editAnchor?.commitAfterComposition) queueMicrotask(commitTextCard);
      if (refreshAfterPointer) { refreshAfterPointer = false; render(); }
      if (dirty && !saveTimer) flushSave();
    });
  }
  titleInput.addEventListener('blur', commitTitle);
  titleInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); titleCancelled = true; titleInput.blur(); }
  });

  textEditorCard.querySelector('.card-style-bar').addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) e.preventDefault();
  });
  textEditorCard.querySelectorAll('.size-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!editDraft) return;
      const map = sizeTierMapFor(editDraft.kind);
      editDraft.fontSize = map[btn.dataset.size] || defaultFontSize(editDraft.kind);
      syncTextCardPreview();
    });
  });
  textEditorCard.querySelectorAll('.card-color-dot').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!editDraft) return;
      editDraft.color = btn.dataset.color;
      syncTextCardPreview();
    });
  });
  ribbonBar.addEventListener('mousedown', e => e.preventDefault());
  ribbonBar.addEventListener('click', e => {
    const button = e.target.closest('[data-ribbon]');
    if (!button || !editDraft || editDraft.kind === 'edge') return;
    editDraft.highlight = !!button.dataset.ribbon;
    if (editDraft.highlight) editDraft.highlightColor = button.dataset.ribbon;
    syncTextCardPreview();
  });
  cardTextarea.addEventListener('keydown', (e) => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Tab' && editDraft) {
      DoodleTemplates.splitAtCaret(e, cardTextarea, editDraft);
      fitTextCard();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTextCard();
    } else if ((e.key === 'Enter' && (e.ctrlKey || e.metaKey)) || (e.key === 'Enter' && !e.shiftKey && (editDraft?.kind === 'edge' || sheet.shapes.some(s => s.id === editTarget?.id && ['add', 'entry'].includes(s.tplRole))))) {
      e.preventDefault();
      e.stopPropagation();
      commitTextCard();
    }
  });

  const templateBtn = dockEl.querySelector('.sketch-templates');
  templateBtn.onclick = () => sketchAssist.open(item.id);

  // 首次挂载和切语言共用这一处。只改文字叶节点与属性，保留手绘图标、输入框和焦点。
  function labelButton(btn, label) {
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  function syncRemoveLabel(image) {
    const btn = ctxPop.querySelector('.ctx-del');
    btn.title = sketchWord(image ? 'removeImageHint' : 'tearShortcut');
    btn.setAttribute('aria-label', image ? sketchWord('removeImage') : NotePair.t('action.tear'));
  }
  function syncSlipLabel() {
    const image = rclickTarget?.type === 'shape' && sheet.shapes.some(s => s.id === rclickTarget.id && s.kind === 'image');
    rclickSlip.querySelector('.rclick-tear-label').textContent = image ? sketchWord('removeImage') : NotePair.t('action.tear');
    rclickSlip.querySelector('.insert-label').textContent = sketchWord('insertImage');
  }
  function refreshControls() {
    titleBtn.title = sketchWord('renameTitle');
    labelButton(smaller, sketchWord('zoomOut'));
    labelButton(larger, sketchWord('zoomIn'));
    zoomBtn.textContent = Math.round(zoom * 100) + '%';
    labelButton(zoomBtn, sketchWord('zoomHint', { percent: Math.round(zoom * 100) }));
    titleInput.setAttribute('aria-label', sketchWord('renameTitleLabel'));
    titleInput.placeholder = NotePair.t('doodle.untitled');
    syncTitleDom();
    textEditorCard.querySelector('.column-tip').textContent = sketchWord('columnTip');
    const sizeMap = { sm: 'sizeSm', md: 'sizeMd', lg: 'sizeLg' };
    textEditorCard.querySelectorAll('.size-btn').forEach(btn => labelButton(btn, sketchWord(sizeMap[btn.dataset.size])));
    textEditorCard.querySelectorAll('.card-color-dot').forEach((btn, i) => labelButton(btn, sketchWord('textColor' + i)));
    ribbonBar.setAttribute('aria-label', sketchWord('ribbonGroup'));
    ribbonBar.querySelectorAll('.ribbon-dot').forEach((btn, i) => labelButton(btn, sketchWord('ribbon' + i)));
    ctxPop.setAttribute('aria-label', sketchWord('ctxToolbar'));
    shapeSwitch.setAttribute('aria-label', sketchWord('shapeSwitch'));
    shapeSwitch.querySelectorAll('button').forEach(btn => labelButton(btn, spawnLabel(btn.dataset.frame)));
    ctxPop.querySelectorAll('.fill-dot').forEach((btn, i) => labelButton(btn, sketchWord('fill' + i)));
    syncRemoveLabel(selection?.type === 'shape' && sheet.shapes.some(s => s.id === selection.id && s.kind === 'image'));
    syncSlipLabel();
    dockEl.setAttribute('aria-label', sketchWord('dockLabel'));
    const toolMap = {
      rect: 'toolRect', ellipse: 'toolEllipse', dashed: 'toolDashed', sticker: 'toolSticker',
      'pen-fine': 'toolPenFine', 'pen-marker': 'toolPenMarker', 'pen-crayon': 'toolPenCrayon', eraser: 'toolEraser',
    };
    dockEl.querySelectorAll('.tool-item').forEach(btn => labelButton(btn, sketchWord(toolMap[btn.dataset.tool])));
    dockEl.querySelector('.ink-dots').setAttribute('aria-label', sketchWord('inkGroup'));
    dockEl.querySelectorAll('.ink-dot').forEach((btn, i) => labelButton(btn, sketchWord('ink' + i)));
    syncSketchTemplateButton(templateBtn);
  }
  function refreshLocale() {
    // town-boot 重新绘制同一份状态时，不重试读图或重建选区。
    localizedSnapshot = lastSnapshot;
    refreshControls();
    if (!textEditorCard.hidden && editDraft) {
      cardTextarea.placeholder = editDraft.kind === 'edge' ? sketchWord('placeholderEdge') : textPlaceholder(editDraft);
      fitTextCard();
    }
    if (shapeDrag?.ghost) shapeDrag.ghost.textContent = spawnLabel(shapeDrag.kind);
    // 折起缩略卡有独立的 SVG 副本，也只刷新文字。
    node.querySelectorAll('.doodle-add').forEach(g => {
      const t = g.querySelector('.doodle-add-text');
      if (t) t.textContent = sketchWord('addItem');
      if (g.hasAttribute('role')) g.setAttribute('aria-label', addItemAria(g.getAttribute('data-group-label') || ''));
    });
    node.querySelectorAll('.sketch-img-unavailable').forEach(t => {
      t.textContent = sketchWord('imageUnavailable');
    });
    if (!rclickSlip.hidden) positionSlip(parseFloat(rclickSlip.style.left), parseFloat(rclickSlip.style.top));
    if (dockEl.offsetWidth > 0) paintDock();
  }
  dockEl.querySelectorAll('.tool-item').forEach(btn => {
    const tool = btn.dataset.tool;
    const spawnKind = btn.dataset.spawn;
    if (tool === 'sticker') return;
    if (!spawnKind) {
      btn.addEventListener('click', () => { if (isEditable()) toggleTool(tool); });
      return;
    }
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !isEditable()) return;
      e.preventDefault();
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const startX = e.clientX, startY = e.clientY;
      let ghost = null, popped = false, lastX = startX;
      const popDist = 38;
      const onMove = (me) => {
        const dx = me.clientX - startX, dy = me.clientY - startY, dist = Math.hypot(dx, dy);
        if (!ghost && dist > 8) {
          setPinching(true);
          ghost = document.createElement('div');
          ghost.className = 'sketch-drag-ghost';
          ghost.textContent = spawnLabel(spawnKind);
          shapeDrag.ghost = ghost;
          document.body.appendChild(ghost);
        }
        if (!ghost) return;
        if (!popped && dist < popDist && !calm) {
          const t = dist / popDist, dir = Math.atan2(dy, dx);
          ghost.style.left = `${startX + dx * 0.45}px`;
          ghost.style.top = `${startY + dy * 0.45}px`;
          ghost.style.transform = `translate(-50%, -50%) rotate(${dir}rad) scale(${1 + 0.35 * t}, ${1 - 0.14 * t}) rotate(${-dir}rad)`;
          btn.style.transform = `rotate(${6 * t * (dx / (dist || 1))}deg) scale(${1 + 0.06 * t})`;
          return;
        }
        if (!popped) {
          popped = true;
          btn.style.transform = '';
        }
        const tilt = Math.max(-7, Math.min(7, (me.clientX - lastX) * 0.85));
        lastX = me.clientX;
        ghost.style.left = `${me.clientX}px`;
        ghost.style.top = `${me.clientY}px`;
        ghost.style.transform = `translate(-50%, -50%) rotate(${tilt}deg)`;
      };
      const onUp = (ue) => {
        setPinching(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        btn.style.transform = '';
        shapeDrag = null;
        ghost?.remove();
        if (ue.type === 'pointercancel' || !root.isConnected || !isEditable()) return;
        if (ghost) {
          const rect = stage.getBoundingClientRect();
          if (ue.clientX >= rect.left && ue.clientX <= rect.right && ue.clientY >= rect.top && ue.clientY <= rect.bottom) {
            const w = clientToWorld(ue.clientX, ue.clientY);
            spawnDefaultShape(spawnKind, w.x, w.y);
          }
        } else {
          toggleTool(tool);
        }
      };
      shapeDrag?.cancel();
      shapeDrag = { kind: spawnKind, cancel: () => onUp({ type: 'pointercancel' }) };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  });

  dockEl.querySelectorAll('.ink-dot').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isEditable()) return;
      currentColor = btn.dataset.color;
      dockEl.querySelectorAll('.ink-dot').forEach(d => d.classList.toggle('is-active', d === btn));
      syncPenDyes();
      if (selection?.type === 'shape') {
        const s = sheet.shapes.find(it => it.id === selection.id);
        if (s?.kind === 'image' || s?.kind === 'sticker') return;
        if (s) {
          pushHistory();
          if (s.kind === 'text') s.textColor = currentColor;
          s.stroke = currentColor;
          saveSheet();
          render();
          return;
        }
      }
      if (selection?.type === 'edge') {
        const edge = sheet.edges.find(it => it.id === selection.id);
        if (edge) {
          pushHistory();
          edge.color = currentColor;
          saveSheet();
          render();
          return;
        }
      }
      if (!currentTool.startsWith('pen-')) setTool(lastPenTool || 'pen-fine');
    });
  });

  // 自动描边随纸色轻微变浅。用户从文具条挑过的墨色始终保留。
  function restyleFrame(s, kind, fill) {
    if (s.stroke === DoodleTemplates.frameInk(s.kind, s.fill)) s.stroke = DoodleTemplates.frameInk(kind, fill);
    s.kind = kind;
    s.fill = fill;
  }
  shapeSwitch.addEventListener('click', e => {
    const btn = e.target.closest('[data-frame]');
    if (!btn || btn.getAttribute('aria-pressed') === 'true') return;
    if (!isEditable() || selection?.type !== 'shape') return;
    const s = sheet.shapes.find(it => it.id === selection.id);
    if (!s || s.tplRole || !['rect', 'ellipse', 'dashed'].includes(s.kind)) return;
    pushHistory();
    const next = btn.dataset.frame;
    restyleFrame(s, next === 'decision' ? 'rect' : next, s.fill);
    if (next === 'decision') s.accent = 'decision';
    else if (['decision', 'topic'].includes(s.accent)) delete s.accent;
    btn.blur();
    saveSheet();
    render();
  });

  ctxPop.querySelectorAll('.fill-dot').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isEditable() || !selection || selection.type !== 'shape') return;
      const s = sheet.shapes.find(it => it.id === selection.id);
      if (!s || (s.kind !== 'rect' && s.kind !== 'ellipse')) return;
      pushHistory();
      restyleFrame(s, s.kind, btn.dataset.fill || '');
      saveSheet();
      render();
    });
  });

  ctxPop.querySelector('.ctx-del').addEventListener('click', () => {
    if (isEditable() && selection) deleteItem(selection.type, selection.id);
  });

  rclickSlip.querySelector('.menu-item').addEventListener('click', () => {
    rclickSlip.hidden = true;
    if (isEditable() && rclickTarget) deleteItem(rclickTarget.type, rclickTarget.id);
    rclickTarget = null;
  });
  const insertItem = rclickSlip.querySelector('.insert-image');
  let insertPoint;
  insertItem.addEventListener('click', () => {
    rclickSlip.hidden = true;
    if (isEditable()) chooseImages(insertPoint);
  });

  function positionSlip(x, y) {
    // 英文撕口较宽，按小纸条实际尺寸收进纸边。
    rclickSlip.style.width = 'max-content';
    rclickSlip.style.left = Math.max(8, Math.min(root.clientWidth - rclickSlip.offsetWidth - 8, x)) + 'px';
    rclickSlip.style.top = Math.max(8, Math.min(root.clientHeight - rclickSlip.offsetHeight - 8, y)) + 'px';
    paintHandFrame(rclickSlip, 9307);
  }

  svg.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (interaction?.kind === 'connect') { endPointer(null); return; }
    if (!isEditable()) return;
    const w = clientToWorld(e.clientX, e.clientY);
    const hit = hitTestWorld(w.x, w.y);
    if (hit?.type === 'shape' && sheet.shapes.some(s => s.id === hit.id && s.kind === 'sticker')) {
      rclickSlip.hidden = true;
      selection = { ...hit };
      renderSelectionOverlay();
      editSticker(hit.id, true);
      return;
    }
    if (hit && sheet.shapes.some(s => s.id === hit.id && s.tplRole === 'add')) { rclickSlip.hidden = true; return; }
    rclickTarget = hit;
    insertPoint = w;
    insertItem.hidden = !!hit;
    rclickSlip.querySelector('.menu-item').hidden = !hit;
    syncSlipLabel();
    selection = hit ? { ...hit } : null;
    renderSelectionOverlay();
    ctxPop.hidden = true;
    const rect = root.getBoundingClientRect();
    rclickSlip.hidden = false;
    positionSlip(e.clientX - rect.left, e.clientY - rect.top);
  });

  function startPointer(e, action) {
    interaction = { ...action, pointerId: e.pointerId };
    svg.setPointerCapture(e.pointerId);
    syncHold();
  }

  // 预览和松手按各自的指针位置重算，最后一下移动未送达也不会接错框。
  function connectionAt(act, w) {
    if (Math.hypot(w.x - act.startX, w.y - act.startY) <= 5) return null;
    if (outsidePaper(w)) return null;
    if (shapeContains(act.from, w.x, w.y)) return null;
    const target = connectionTarget(act.from, w.x, w.y);
    const end = { x: Math.round(w.x), y: Math.round(w.y) };
    const { fromPos, toPos, p0, p2 } = edgeEndpoints(act.from, target, null, end);
    if (!target && Math.hypot(p2.x - p0.x, p2.y - p0.y) <= 5) return null;
    const curve = defaultCurveOffset(p0, p2, act.seed);
    const edge = {
      fromId: act.from.id, toId: target ? target.id : null, fromPos, toPos,
      bendX: curve.bx, bendY: curve.by, seed: act.seed,
    };
    return { target, edge };
  }

  function previewConnection(act, point) {
    const plan = connectionAt(act, point);
    if (plan?.target && act.target === plan.target) return;
    act.target = plan?.target;
    act.preview.replaceChildren();
    if (!plan) return;
    const { target, edge } = plan;
    if (target) {
      const { x, y, w, h, kind } = target;
      const opts = { seed: target.seed || 1, roughness: 1.15, stroke: 'var(--sketch-red)', strokeWidth: 2 };
      const ring = kind === 'ellipse'
        ? rc.ellipse(x + w / 2, y + h / 2, w + 12, h + 12, opts)
        : target.accent === 'decision' ? rc.path(diamondPath(target, 8), opts)
        : rc.path(makeRoundedRectPath(x - 6, y - 6, w + 12, h + 12, kind === 'text' ? 12 : 18), opts);
      ring.setAttribute('data-snap-target', target.id);
      act.preview.appendChild(ring);
    }
    appendArrow(act.preview, resolveEdgeGeometry(edge), edge.seed, 'var(--sketch-red)', false);
  }

  svg.addEventListener('pointerdown', (e) => {
    if (interaction || pendingImages.has(item.id)) return;
    rclickSlip.hidden = true;
    commitTextCard();
    commitTitle();
    if (!isEditable() || e.button !== 0) return;

    const w = clientToWorld(e.clientX, e.clientY);

    if (currentTool.startsWith('pen-') && typeof PerfectFreehand !== 'undefined') {
      const preset = PEN_PRESETS[currentTool];
      const attrs = { fill: currentColor };
      if (currentTool === 'pen-crayon') attrs.filter = `url(#${texId})`;
      const preview = svgEl('path', attrs);
      (preset.layer === 'back' ? layerBack : layerFront).appendChild(preview);
      startPointer(e, { kind: 'draw', preset: currentTool, color: currentColor, points: [[w.x, w.y, e.pressure || 0.5]], preview });
      return;
    }

    if (currentTool === 'eraser') {
      startPointer(e, { kind: 'erase' });
      eraseAt(w.x, w.y);
      return;
    }

    if (['rect', 'ellipse', 'dashed'].includes(currentTool)) {
      const preview = svgEl('rect', {
        x: w.x, y: w.y, width: 1, height: 1, rx: 10,
        fill: DEFAULT_SHAPE_FILL[currentTool] || 'none', 'fill-opacity': .65,
        stroke: '#3d3228', 'stroke-width': 1.5, 'stroke-dasharray': '5 4',
      });
      layerUi.appendChild(preview);
      startPointer(e, { kind: 'create-shape', shapeKind: currentTool, startX: w.x, startY: w.y, preview });
      return;
    }

    const resizeDir = e.target.getAttribute?.('data-resize');
    if (resizeDir && selection?.type === 'shape') {
      const s = sheet.shapes.find(it => it.id === selection.id);
      if (s) {
        setPinching(true);
        startPointer(e, {
          kind: 'resize', shapeId: s.id, dir: resizeDir,
          startX: w.x, startY: w.y,
          orig: { x: s.x, y: s.y, w: s.w, h: s.h, fontSize: s.fontSize || defaultFontSize(s.kind) },
        });
        return;
      }
    }

    const portSide = e.target.getAttribute?.('data-port');
    if (portSide && selection?.type === 'shape') {
      const s = sheet.shapes.find(it => it.id === selection.id);
      if (s) {
        setPinching(true);
        const preview = svgEl('g', { class: 'connection-preview' });
        ctxPop.hidden = true;
        layerUi.replaceChildren(preview);
        startPointer(e, { kind: 'connect', from: s, startX: w.x, startY: w.y, seed: randSeed(), preview });
        return;
      }
    }

    const bendId = e.target.getAttribute?.('data-bend');
    if (bendId) {
      const edge = sheet.edges.find(it => it.id === bendId);
      if (edge) {
        setPinching(true);
        startPointer(e, { kind: 'bend', edgeId: bendId, startX: w.x, startY: w.y, origBX: edge.bendX || 0, origBY: edge.bendY || 0 });
        return;
      }
    }

    const hit = hitTestWorld(w.x, w.y);
    if (hit?.type === 'edge') {
      selection = hit;
      renderSelectionOverlay();
      return;
    }

    if (hit?.type === 'shape') {
      const s = sheet.shapes.find(it => it.id === hit.id);
      if (s?.tplRole === 'add') {
        if (openingPointer === e) return;
        e.preventDefault();
        selection = null;
        openTextCard('shape', s.id);
        return;
      }
      selection = hit;
      renderSelectionOverlay();
      if (s) {
        startPointer(e, { kind: 'move-shape', shapeId: s.id, sticker: s.kind === 'sticker',
          startX: w.x, startY: w.y, origX: s.x, origY: s.y, moved: false });
      }
      return;
    }

    selection = null;
    renderSelectionOverlay();
  });

  // 真正移动或缩放才把这一枚提到同层最上面。取消、撤销时一起恢复原顺序。
  function beginShapeChange(act, s) {
    act.snapshot ??= clone(sheet);
    if (!isMedia(s) || sheet.shapes.findLast(isMedia) === s) return;
    sheet.shapes.splice(sheet.shapes.indexOf(s), 1);
    sheet.shapes.push(s);
  }

  // 只在交互层显示对齐线，撤销、收藏和预览里都不留痕。
  function dragShape(s, x, y, free) {
    beginShapeChange(interaction, s);
    const clampX = v => Math.max(28 - s.w, Math.min(svg.clientWidth - 28, v));
    const clampY = v => Math.max(60 - s.h, Math.min(svg.clientHeight - 60, DoodleTemplates.canvasMaxHeight - s.h, v));
    const raw = { ...s, x: clampX(Math.round(x)), y: clampY(Math.round(y)) };
    const reach = s.kind === 'sticker' ? 5 / Math.max(1, zoom) : 5;
    const snap = DoodleSnap.snap(raw, sheet.shapes, free ? 0 : reach);
    s.x = clampX(snap.x);
    s.y = clampY(snap.y);
    // 没有连线的贴纸直接挪原图，避免逐帧重建整板、反复读图。带线时仍同步重算端点。
    const group = s.kind === 'sticker' && stickerGroup(s.id);
    if (group && !sheet.edges.some(edge => edge.fromId === s.id || edge.toId === s.id)) {
      if (layerMedia.lastElementChild !== group) layerMedia.appendChild(group);
      for (const child of group.children) {
        child.setAttribute('x', s.x);
        child.setAttribute('y', s.y);
      }
      renderSelectionOverlay(true);
    } else render({ keepStrokes: true, dragging: true });
    if (s.x === snap.x && s.y === snap.y) drawGuides(snap.guides);
  }

  function resizeShape(s, act, free) {
    beginShapeChange(act, s);
    const { guides, ...size } = DoodleSnap.resize(s, act.orig, act.dir, act.dx, act.dy, sheet.shapes, free ? 0 : 5, measureNoteSize);
    Object.assign(s, size);
    render({ keepStrokes: true, dragging: true });
    drawGuides(guides);
  }

  function drawGuides(guides) {
    if (!guides.length) return;
    const lines = svgEl('g', { class: 'alignment-guides', 'pointer-events': 'none', stroke: '#658095', 'stroke-width': 1.2 });
    for (const { x1, y1, x2, y2, gap } of guides) {
      lines.append(svgEl('line', { x1, y1, x2, y2, 'stroke-dasharray': gap ? 'none' : '4 3' }));
      if (gap) {
        const dx = x1 === x2 ? 3 : 0, dy = y1 === y2 ? 3 : 0;
        for (const [x, y] of [[x1, y1], [x2, y2]]) {
          lines.append(svgEl('line', { x1: x - dx, y1: y - dy, x2: x + dx, y2: y + dy }));
        }
      }
    }
    layerUi.append(lines);
  }

  let moveRaf = 0;
  let pendingMove = null;
  let pendingDrawPreview = false;
  function applyPendingMove() {
    if (pendingDrawPreview && interaction?.kind === 'draw' && typeof PerfectFreehand !== 'undefined') {
      pendingDrawPreview = false;
      const outline = PerfectFreehand.getStroke(interaction.points, PEN_PRESETS[interaction.preset]);
      interaction.preview.setAttribute('d', getSvgPathFromStroke(outline));
    }
    const job = pendingMove;
    pendingMove = null;
    if (!job || !interaction || interaction.pointerId !== job.pointerId) return;
    if (interaction.kind === 'move-shape') {
      const s = sheet.shapes.find(it => it.id === interaction.shapeId);
      if (!s || !interaction.moved) return;
      interaction.ghost?.remove();
      interaction.ghost = null;
      interaction.rawX = job.rawX;
      interaction.rawY = job.rawY;
      dragShape(s, job.rawX, job.rawY, job.altKey);
    } else if (interaction.kind === 'resize') {
      const s = sheet.shapes.find(it => it.id === interaction.shapeId);
      if (!s) return;
      interaction.dx = job.dx;
      interaction.dy = job.dy;
      resizeShape(s, interaction, job.altKey);
    } else if (interaction.kind === 'bend') {
      const edge = sheet.edges.find(it => it.id === interaction.edgeId);
      if (!edge) return;
      interaction.snapshot ??= clone(sheet);
      edge.bendX = Math.round(interaction.origBX + job.dx * 2);
      edge.bendY = Math.round(interaction.origBY + job.dy * 2);
      render({ keepStrokes: true, dragging: true });
    }
  }
  function scheduleMoveFrame() {
    if (moveRaf) return;
    moveRaf = requestAnimationFrame(() => {
      moveRaf = 0;
      applyPendingMove();
    });
  }
  function flushPendingMove() {
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    applyPendingMove();
  }

  function toggleSnap(e) {
    if (e.key !== 'Alt' || e.repeat || !interaction || interaction.ghost) return;
    flushPendingMove();
    const s = sheet.shapes.find(it => it.id === interaction.shapeId);
    if (!s) return;
    if (interaction.kind === 'resize' && interaction.dx != null) resizeShape(s, interaction, e.altKey);
    else if (interaction.kind === 'move-shape' && interaction.moved)
      dragShape(s, interaction.rawX, interaction.rawY, e.altKey);
  }
  window.addEventListener('keydown', toggleSnap);
  window.addEventListener('keyup', toggleSnap);

  // 拖到可见区上下沿时让内页跟手滚动。移出纸面立即停下，保留图片、贴纸拖回画板的动作。
  // 预留的空白仅在本次手势内生效，松手后按实际内容续纸，取消不会改正文。
  let scrollRaf = 0;
  function scrollWithPointer(now) {
    scrollRaf = 0;
    const act = interaction;
    const e = act?.lastMove;
    if (!e || disposed || !isEditable()) return;
    const bounds = stage.getBoundingClientRect();
    const y = e.clientY - bounds.top;
    if (e.clientX < bounds.left || e.clientX >= bounds.left + stage.clientWidth || y < 0 || y >= stage.clientHeight) return;
    const delta = Math.max(0, y - stage.clientHeight + 76) - Math.max(0, 50 - y);
    if (!delta) { act.scrollTime = 0; return; }
    const elapsed = act.scrollTime ? Math.min(now - act.scrollTime, 32) : 16;
    act.scrollTime = now;
    const before = stage.scrollTop;
    if (delta > 0 && before + stage.clientHeight + 32 >= svg.clientHeight * zoom && svg.clientHeight < DoodleTemplates.canvasMaxHeight) {
      stage.classList.add('has-template');
      svg.style.minHeight = Math.min(DoodleTemplates.canvasMaxHeight, svg.clientHeight + Math.max(160, stage.clientHeight / 2)) + 'px';
    }
    stage.scrollTop += Math.sign(delta) * Math.max(1, Math.round(elapsed * Math.min(1, Math.abs(delta) / 56)));
    if (stage.scrollTop === before) return;
    movePointer(e);
    scrollRaf = requestAnimationFrame(scrollWithPointer);
  }
  svg.addEventListener('pointermove', (e) => {
    if (interaction?.pointerId !== e.pointerId) return;
    movePointer(e);
    if (interaction.kind === 'draw' || interaction.kind === 'erase' || (interaction.kind === 'move-shape' && !interaction.moved)) return;
    interaction.lastMove = e;
    if (!scrollRaf) scrollRaf = requestAnimationFrame(scrollWithPointer);
  });

  function movePointer(e) {
    const w = clientToWorld(e.clientX, e.clientY);

    if (interaction.kind === 'draw' && typeof PerfectFreehand !== 'undefined') {
      const last = interaction.points[interaction.points.length - 1];
      if (Math.hypot(w.x - last[0], w.y - last[1]) >= 2.5) {
        // 采样始终同步保留，仅对 preview 路径绘制合帧。
        interaction.points.push([w.x, w.y, e.pressure || 0.5]);
        pendingDrawPreview = true;
        scheduleMoveFrame();
      }
    } else if (interaction.kind === 'erase') {
      eraseAt(w.x, w.y);
    } else if (interaction.kind === 'create-shape') {
      interaction.preview.setAttribute('x', Math.min(interaction.startX, w.x));
      interaction.preview.setAttribute('y', Math.min(interaction.startY, w.y));
      interaction.preview.setAttribute('width', Math.abs(w.x - interaction.startX));
      interaction.preview.setAttribute('height', Math.abs(w.y - interaction.startY));
    } else if (interaction.kind === 'move-shape') {
      const dx = w.x - interaction.startX, dy = w.y - interaction.startY;
      if (!interaction.moved && Math.hypot(dx, dy) * zoom > 3) {
        interaction.moved = true;
        setPinching(true);
      }
      const s = sheet.shapes.find(it => it.id === interaction.shapeId);
      if (s && interaction.moved) {
        if ((s.kind === 'image' || s.kind === 'sticker') && outsidePaper(w)) {
          flushPendingMove();
          layerUi.querySelector('.alignment-guides')?.remove();
          pictureGhost(interaction, s, e);
          return;
        }
        pendingMove = { pointerId: e.pointerId, rawX: interaction.origX + dx, rawY: interaction.origY + dy, altKey: e.altKey };
        scheduleMoveFrame();
      }
    } else if (interaction.kind === 'resize') {
      pendingMove = { pointerId: e.pointerId, dx: w.x - interaction.startX, dy: w.y - interaction.startY, altKey: e.altKey };
      scheduleMoveFrame();
    } else if (interaction.kind === 'connect') {
      previewConnection(interaction, w);
    } else if (interaction.kind === 'bend') {
      pendingMove = { pointerId: e.pointerId, dx: w.x - interaction.startX, dy: w.y - interaction.startY, altKey: e.altKey };
      scheduleMoveFrame();
    }
  }

  function finishPointer(e) {
    if (interaction?.pointerId !== e.pointerId) return;
    endPointer(e.type === 'pointerup' ? e : null);
  }

  function endPointer(release) {
    const act = interaction;
    const stickerDrag = act.sticker && act.moved;
    // 松手时可能刚过纸边，最后一次移动事件还没有送到。
    if (release && stickerDrag) movePointer(release);
    flushPendingMove();
    if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
    setPinching(false);
    if (!release || !stickerDrag) act.ghost?.remove();
    layerUi.querySelector('.alignment-guides')?.remove();
    interaction = null;
    if (leaveAfterEdit) queueMicrotask(deactivateBoard);
    try { svg.releasePointerCapture(act.pointerId); } catch { /* ignore */ }
    if (!release) {
      if (act.snapshot) sheet = act.snapshot;
      render();
    } else {
      commitPointer(act, release);
    }
    if (refreshAfterPointer) { refreshAfterPointer = false; render(); }
    if (dirty && !saveTimer) flushSave();
    syncHold();
  }

  function commitPointer(act, e) {
    const w = clientToWorld(e.clientX, e.clientY);
    const base = act.snapshot || sheet;

    if (act.sticker && !act.moved) {
      editSticker(act.shapeId);
      return;
    }
    if (act.kind === 'move-shape' && act.moved && (act.sticker ? act.ghost : outsidePaper(w))) {
      const image = base.shapes.find(s => s.id === act.shapeId && (s.kind === 'image' || s.kind === 'sticker'));
      if (image) {
        sheet = base;
        if (image.kind === 'sticker') {
          void sendSticker(act, image, e);
          return;
        }
        render();
        transferImage(image);
        return;
      }
    }
    if (act.kind === 'draw') {
      act.preview.remove();
      if (act.points.length >= 1) {
        pushHistory();
        sheet.strokes.push({ id: uid('st'), preset: act.preset, color: act.color, points: compactPoints(act.points) });
        saveSheet();
      }
      render();
    } else if (act.kind === 'create-shape') {
      act.preview.remove();
      const width = Math.abs(w.x - act.startX), height = Math.abs(w.y - act.startY);
      if (width < 18 && height < 18) {
        spawnDefaultShape(act.shapeKind, act.startX, act.startY);
      } else {
        pushHistory();
        const s = {
          id: uid('s'), kind: act.shapeKind,
          x: Math.round(Math.min(act.startX, w.x)), y: Math.round(Math.min(act.startY, w.y)),
          w: Math.max(68, Math.round(width)), h: Math.max(46, Math.round(height)),
          fill: DEFAULT_SHAPE_FILL[act.shapeKind] || '',
          stroke: DoodleTemplates.frameInk(act.shapeKind, DEFAULT_SHAPE_FILL[act.shapeKind]),
          textColor: '#3d3228', fontSize: defaultFontSize(act.shapeKind), text: '', seed: randSeed(),
        };
        sheet.shapes.push(s);
        selection = { type: 'shape', id: s.id };
        saveSheet();
        setTool('select');
        render();
        openTextCard('shape', s.id);
      }
    } else if (act.snapshot && (act.kind !== 'move-shape' || act.moved)) {
      // 擦除、挪动和变形都等松手后再记一次，并完整恢复浮条与笔迹层。
      pushHistory(act.snapshot);
      const saved = saveSheet();
      render();
      if (saved && act.sticker) townStickers.settle(stickerGroup(act.shapeId), 'drop');
    } else if (act.kind === 'connect') {
      const plan = connectionAt(act, w);
      if (plan) {
        pushHistory();
        const id = uid('e');
        sheet.edges.push({ id, ...plan.edge, color: '#3d3228', labelColor: '#4a423b', labelSize: 15, label: '' });
        selection = { type: 'edge', id };
        saveSheet();
      }
      render();
    }
  }
  svg.addEventListener('pointerup', finishPointer);
  svg.addEventListener('pointercancel', finishPointer);
  svg.addEventListener('lostpointercapture', finishPointer);

  function syncZoomAccess() {
    const on = node.classList.contains('doodle-active') && !preview
      && !node.classList.contains('is-detached') && !document.body.classList.contains('is-folded');
    zoomBar.inert = !on;
    for (const button of [smaller, zoomBtn, larger]) {
      if (!button) continue;
      button.tabIndex = on ? 0 : -1;
    }
    window.PaperScroll?.update(stage);
  }
  function deactivateBoard() {
    if (!node.classList.contains('doodle-active')) return;
    endPan();
    if (composing || interaction) { leaveAfterEdit = true; return; }
    leaveAfterEdit = false;
    commitTextCard();
    commitTitle();
    flushSave();
    selection = null;
    rclickSlip.hidden = true;
    setTool('select');
    renderSelectionOverlay();
    node.classList.remove('doodle-active');
    syncZoomAccess();
    if (selected === item.id) select(null);
  }
  let openingPointer = null;
  function activateBoard(event) {
    if (event && !node.classList.contains('doodle-active')) openingPointer = event;
    if (node.classList.contains('is-detached')) return;
    leaveAfterEdit = false;
    node.classList.add('doodle-active');
    syncZoomAccess();
  }
  const onFocusOut = (e) => {
    const next = e.relatedTarget;
    if (!next || node.contains(next)) return;
    if (next.closest?.('#stickerPicker, #sketchAssist')) return;
    deactivateBoard();
  };
  node.addEventListener('pointerdown', activateBoard, true);
  node.tabIndex = 0;
  node.addEventListener('focus', () => { activateBoard(); select(item.id); });
  node.addEventListener('focusout', onFocusOut);
  for (const [button, direction] of [[smaller, -1], [zoomBtn, 0], [larger, 1]]) {
    button.addEventListener('click', () => {
      node.focus({ preventScroll: true });
      zoomBy(direction);
    });
  }
  // 普通滚轮仍由原生容器滚动。纸边滑块是画布的兄弟节点，两处共用同一个缩放入口。
  node.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.deltaY && (stage.contains(e.target) || e.target.closest('.paper-scroll-thumb')))
      zoomBy(-e.deltaY, e);
  }, { passive: false });
  function endPan() {
    if (pan && stage.hasPointerCapture(pan.id)) stage.releasePointerCapture(pan.id);
    pan = null;
    stage.classList.remove('pan-ready', 'panning');
    window.PaperScroll?.update(stage);
  }
  function releaseSpace(e) { if (e.code === 'Space') endPan(); }
  window.addEventListener('keyup', releaseSpace);
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || (!e.ctrlKey && !stage.classList.contains('pan-ready'))) return;
    // 在 SVG 接笔之前截住，避免移动图元或落笔。编辑文字时保留原来的焦点和选区。
    e.preventDefault();
    e.stopPropagation();
    if (!canNavigate()) return;
    if (textEditorCard.hidden && titleInput.hidden) node.focus({ preventScroll: true });
    pan = { id: e.pointerId, x: e.clientX + stage.scrollLeft, y: e.clientY + stage.scrollTop };
    stage.classList.add('panning');
    stage.setPointerCapture(e.pointerId);
    window.PaperScroll?.update(stage);
  }, true);
  stage.addEventListener('pointermove', e => {
    if (!pan || e.pointerId !== pan.id) return;
    stage.scrollLeft = pan.x - e.clientX;
    stage.scrollTop = pan.y - e.clientY;
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stage.addEventListener(event, e => { if (pan && e.pointerId === pan.id) endPan(); });
  }
  stage.addEventListener('scroll', () => {
    node.classList.toggle('doodle-scrolled', stage.scrollTop > 0);
    rclickSlip.hidden = true;
    positionTextCard();
    if (!interaction && selection) renderSelectionOverlay();
  });
  const onWindowBlur = () => {
    endPan();
    if (interaction) endPointer(null);
    if (document.querySelector('#sketchAssist[open]') || townStickers.choosingFile()) return;
    townStickers.close();
    deactivateBoard();
    if (typeof closeMenus === 'function') closeMenus();
  };
  window.addEventListener('blur', onWindowBlur);

  svg.addEventListener('dblclick', (e) => {
    if (e.ctrlKey || !isEditable() || currentTool !== 'select') return;
    const w = clientToWorld(e.clientX, e.clientY);
    const hit = hitTestWorld(w.x, w.y);
    if (hit) {
      selection = hit;
      openTextCard(hit.type, hit.id);
      return;
    }
    spawnDefaultShape('text', w.x, w.y);
  });

  const onDocPointerDown = (e) => {
    if (e.target.closest('#stickerPicker, #sketchAssist')) return;
    if (!node.contains(e.target)) { deactivateBoard(); return; }
    if (!rclickSlip.hidden && !rclickSlip.contains(e.target)) rclickSlip.hidden = true;
    if (e.ctrlKey && e.button === 0 && stage.contains(e.target)) return;
    if (composing && editAnchor && !textEditorCard.contains(e.target)) {
      // 在同一块板上点空白时，先让输入法把最后一个词送进原输入框。
      editAnchor.commitAfterComposition = true;
      e.stopPropagation();
      return;
    }
    if (!textEditorCard.hidden && !textEditorCard.contains(e.target) && !svg.contains(e.target)) {
      commitTextCard();
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);

  function handleKey(e) {
    if (root.inert) return true;
    if (interaction && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      endPointer(null);
      return true;
    }
    if (interaction || e.isComposing || e.keyCode === 229) return false;
    const active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) return false;

    const k = e.key.toLowerCase();
    if (node.classList.contains('doodle-active') && !e.altKey) {
      if ((e.ctrlKey || e.metaKey) && ['0', '=', '+', '-'].includes(k)) {
        e.preventDefault(); e.stopPropagation();
        zoomBy(k === '0' ? 0 : k === '-' ? -1 : 1);
        return true;
      }
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && active?.tagName !== 'BUTTON') {
        e.preventDefault(); e.stopPropagation();
        stage.classList.add('pan-ready');
        window.PaperScroll?.update(stage);
        return true;
      }
    }
    if (!isEditable() || pan) return false;
    if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) {
      if (!undoStack.length) return false;
      e.preventDefault(); e.stopPropagation();
      undo();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) {
      if (!redoStack.length) return false;
      e.preventDefault(); e.stopPropagation();
      redo();
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
      e.preventDefault(); e.stopPropagation();
      deleteItem(selection.type, selection.id);
      return true;
    }
    if (e.key === 'Enter' && selection) {
      e.preventDefault(); e.stopPropagation();
      openTextCard(selection.type, selection.id);
      return true;
    }
    if (e.key === 'Escape') {
      if (currentTool !== 'select') { setTool('select'); e.stopPropagation(); return true; }
      if (selection) { selection = null; renderSelectionOverlay(); e.stopPropagation(); return true; }
      if (!rclickSlip.hidden) { rclickSlip.hidden = true; e.stopPropagation(); return true; }
    }
    return false;
  }

  function paintDock() {
    paintSolidHandFrame(dockEl, 9419, 20);
    const avail = (root.clientWidth || 640) - 56;
    const nat = dockEl.offsetWidth || 425;
    const sc = avail > 0 && nat > avail ? avail / nat : 1;
    dockEl.style.transform = sc < 1 ? `translateX(-50%) scale(${sc.toFixed(3)})` : 'translateX(-50%)';
  }

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      sizeTemplate();
      paintDock();
      positionTextCard();
      if (selection && !interaction && textEditorCard.hidden) renderSelectionOverlay();
    });
    resizeObserver.observe(root);
    if (floatId && typeof document.getElementById === 'function') {
      const board = document.getElementById('board');
      if (board) resizeObserver.observe(board);
    }
  }

  function renderThumb(strip) {
    const bar = document.createElement('div');
    bar.className = 'sketch-fold-bar';
    const ico = document.createElement('img');
    ico.src = 'assets/sketch-icon.png';
    ico.alt = '';
    ico.draggable = false;
    const ttl = document.createElement('span');
    ttl.className = 'sketch-fold-title';
    ttl.textContent = sketchDisplayTitle(sheet.title);
    bar.append(ico, ttl);

    const preview = document.createElement('div');
    preview.className = 'sketch-fold-preview';
    const frame = frameSize();
    const w = frame.width + 2;
    const h = Math.max(frame.height + 2, DoodleTemplates.canvasHeight(sheet, frame.height));
    const thumbSvg = svgEl('svg', {
      class: 'sketch-thumb-svg',
      viewBox: `0 0 ${w} ${h}`,
      preserveAspectRatio: 'xMidYMid meet',
    });
    const defs = svgEl('defs');
    defs.innerHTML = `<filter id="${thumbTexId}" x="-12%" y="-12%" width="124%" height="124%"><feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="3" seed="5" result="noise"/><feDisplacementMap in="SourceGraphic" in2="noise" scale="2.8" xChannelSelector="R" yChannelSelector="G"/></filter>`;
    thumbSvg.appendChild(defs);
    const thumbContent = svgEl('g');
    for (const srcLayer of [layerDashed, layerShapes, layerMedia, layerBack, layerEdges, layerFront]) {
      const cloned = srcLayer.cloneNode(true);
      cloned.removeAttribute('class');
      if (srcLayer === layerBack) {
        cloned.setAttribute('opacity', '0.72');
        cloned.style.mixBlendMode = 'multiply';
      }
      cloned.querySelectorAll('.edge-hit, .edge-hover-glow').forEach(el => el.remove());
      cloned.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
      cloned.querySelectorAll(`[filter="url(#${texId})"]`).forEach(el => el.setAttribute('filter', `url(#${thumbTexId})`));
      thumbContent.appendChild(cloned);
    }
    thumbSvg.appendChild(thumbContent);
    preview.appendChild(thumbSvg);
    strip.classList.add('sketch-fold-card');
    strip.replaceChildren(bar, preview);
  }

  function staleBody({ body, revision }) {
    if (revision < seenRevision) return true;
    const newer = revision > seenRevision;
    if (revision != null) seenRevision = revision;
    if (!newer && superseded.length) {
      // A → B → C → 撤销回 B。第一次收到 B 及其重复广播时，仍要挡住随后的 C。
      const index = superseded.indexOf(body, echoIndex);
      if (index >= 0) {
        echoIndex = index;
        return true;
      }
      if (body !== lastSavedBody && superseded.includes(body)) return true;
    }
    // 最终稿已到，或确有新版本、外部换稿。以后允许用户再改回相同的正文。
    superseded.length = 0;
    echoIndex = 0;
    return false;
  }

  function sync(nextItem) {
    if (!nextItem) return;
    lastSnapshot = nextItem;
    const repaint = nextItem === localizedSnapshot;
    localizedSnapshot = null;
    if (repaint) return;
    const stale = staleBody(nextItem);
    if (interaction) return;
    // 抽出的纸回到画板、断网后重新同步时，再试一次未取到的原图。
    const retry = pictureRetryAt && Date.now() >= pictureRetryAt && (floatId || !state.detached.includes(item.id));
    if (retry) {
      pictureRetryAt = 0;
      for (const [id, href] of pictures) if (href === false) pictures.delete(id);
    }
    if (!isEditable()) {
      commitTextCard();
      commitTitle();
      if (currentTool !== 'select') setTool('select');
      selection = null;
      ctxPop.hidden = true;
      rclickSlip.hidden = true;
    }
    if (!stale && !dirty && textEditorCard.hidden && titleInput.hidden && nextItem.body !== lastSavedBody) {
      // 另一端改过整张纸，旧快照不能再覆盖新内容。
      undoStack.length = redoStack.length = 0;
      selection = null;
      rclickSlip.hidden = true;
      sheet = parseSketchBody(nextItem.body);
      lastSavedBody = nextItem.body || serializeSheet();
      syncTitleDom();
      render();
    } else {
      syncTitleDom();
      if (retry) render();
      else renderSelectionOverlay();
    }
    syncZoomAccess();
    requestAnimationFrame(() => paintDock());
  }

  const instance = {
    id: item.id,
    copyPart, pastePart, canPutImages, putImages, pasteImages, acceptPhoto: transferImage, acceptSticker: transferImage, addSticker, clientToWorld,
    assistBody: () => lastSavedBody,
    get starNote() { return sheet.starNote || ''; },
    setStarNote(on) {
      if (!kbVisible() || !state?.accountEditable || interaction || composing || pendingImages.has(item.id) ||
          !!sheet.starNote === !!on) return false;
      const history = isHistory();
      if (!history) {
        if (!isEditable()) return false;
        commitTextCard();
        commitTitle();
      }
      // 只改一颗星时沿用原稿，保留旧版字段与笔迹精度。正在改字的板先合入当前编辑。
      let original;
      try { original = JSON.parse(dirty ? serializeSheet() : lastSavedBody); } catch { return false; }
      if (original?.kind !== 'sketch' || original.v !== 1) return false;
      if (on) original.starNote = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      else delete original.starNote;
      const body = JSON.stringify(original);
      if (body.length > SKETCH_SAVE_MAX) return false;
      if (history) {
        api.stars({ id: item.id, body });
        return true;
      }
      pushHistory();
      if (on) sheet.starNote = original.starNote;
      else delete sheet.starNote;
      dirty = true;
      return flushSave(body);
    },
    get autoCarry() { return !!sheet.autoCarry; },
    setAutoCarry(on) {
      if (!isEditable() || interaction || composing || !!sheet.autoCarry === !!on) return false;
      pushHistory();
      if (on) sheet.autoCarry = true;
      else delete sheet.autoCarry;
      return saveSheet() && flushSave();
    },
    get skipReview() { return !!sheet.skipReview; },
    setSkipReview(on) {
      if (!isEditable() || interaction || composing || !!sheet.skipReview === !!on) return false;
      pushHistory();
      if (on) sheet.skipReview = true;
      else delete sheet.skipReview;
      return saveSheet() && flushSave();
    },
    takeFrame(original, body) {
      if (!isEditable() || lastSavedBody !== original || dirty || interaction || composing ||
          sheet.shapes.length || sheet.edges.length || sheet.strokes.length) return false;
      const keepCarry = sheet.autoCarry === true;
      const keepSkip = sheet.skipReview === true;
      const keepStar = sheet.starNote;
      const keepHeight = sheet.canvasHeight;
      pushHistory();
      sheet = parseSketchBody(body);
      if (keepHeight) sheet.canvasHeight = Math.max(keepHeight, sheet.canvasHeight || 0);
      if (keepStar) sheet.starNote = keepStar;
      else delete sheet.starNote;
      if (keepCarry) sheet.autoCarry = true;
      if (keepSkip) sheet.skipReview = true;
      activateBoard();
      setTool('select');
      syncTitleDom();
      render();
      return saveSheet() && flushSave();
    },
    flush() {
      if (interaction || composing || pendingImages.has(item.id)) return false;
      commitTextCard();
      commitTitle();
      return flushSave();
    },
    isBusy() {
      return !!interaction || pendingImages.has(item.id) || !textEditorCard.hidden || !titleInput.hidden;
    },
    hasActiveOverlay() {
      return !textEditorCard.hidden || !titleInput.hidden || !rclickSlip.hidden || !!selection || currentTool !== 'select';
    },
    handleKey, deactivateBoard,
    selectPaper() {
      selection = null;
      rclickSlip.hidden = true;
      setTool('select');
      renderSelectionOverlay();
    },
    get zoom() { return zoom; },
    onResize() {
      requestAnimationFrame(() => paintDock());
    },
    renderThumb,
    sync,
    dispose() {
      disposed = true;
      viewport.removeEventListener('scroll', positionTextCard);
      window.removeEventListener('resize', fitTextCard);
      window.PaperScroll?.destroy(stage);
      if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      pendingMove = null;
      pendingDrawPreview = false;
      window.removeEventListener('keydown', toggleSnap);
      window.removeEventListener('keyup', toggleSnap);
      window.removeEventListener('keyup', releaseSpace);
      node.removeEventListener('pointerdown', activateBoard, true);
      node.removeEventListener('focusout', onFocusOut);
      interaction?.ghost?.remove();
      departingSticker?.ghost.remove();
      for (const href of pictures.values()) if (href) URL.revokeObjectURL(href);
      pictures.clear();
      if (holding) api.composition({ id: item.id, active: false });
      clearTimeout(saveTimer);
      saveTimer = 0;
      resizeObserver?.disconnect();
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      sketchLocaleRefreshers.delete(refreshLocale);
      shapeDrag?.cancel();
      setPinching(false);
    },
  };

  townStickers.bind(dockEl.querySelector('[data-tool="sticker"]'), instance);
  decorateHandSwatches();
  decorateHandSeps();
  syncPenDyes();
  refreshControls();
  render();
  sketchLocaleRefreshers.add(refreshLocale);
  requestAnimationFrame(() => paintDock());

  if (!preview) {
    window.PaperScroll?.mount(stage, {
      fade: 14, minThumb: 28, insetTop: 34, insetBottom: 56,
      enabled: () => node.classList.contains('doodle-active')
        && !node.classList.contains('is-detached') && !document.body.classList.contains('is-folded'),
      canDrag: () => !interaction && !pan && !stage.classList.contains('pan-ready')
        && textEditorCard.hidden && titleInput.hidden
        && !stage.classList.contains('mode-draw') && !stage.classList.contains('mode-eraser')
        && !stage.classList.contains('mode-shape'),
    });
  }
  syncZoomAccess();
  sketchEditors.set(item.id, instance);
}

function syncSketchEntry(item, node) {
  if (!item || !node) return;
  if (!sketchEditors.has(item.id)) mountSketchEditor(node, item);
  else sketchEditors.get(item.id).sync(item);
}

function fillSketchFoldCard(noteEl, item) {
  if (!noteEl) return;
  let strip = noteEl.querySelector('.fold-strip');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'fold-strip';
    strip.setAttribute('aria-hidden', 'true');
    noteEl.append(strip);
  }
  const editor = sketchEditors.get(item?.id);
  if (editor?.renderThumb) editor.renderThumb(strip);
}
