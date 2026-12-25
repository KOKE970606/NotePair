// 饮品一排：喝水、咖啡、牛奶、奶茶、茶。旧记录里的 tea 一直是奶茶。
// 杯子都画在同一块 25×40 的格子里，一排高低一致。body 是杯身（装饮品的形状），outline 是描边（可以带把手、盖子），
// level 是满杯时饮品的高度（从杯身顶上往下裁掉多少），deco 一直画着，extra 只在喝过的杯子上出现。
const BOTTLE_PATH = 'M9.6 3.2 15.8 3 16 7.6C19.6 9 21.4 11.6 21.2 15L21 33.6C21 35.8 19.6 37 17.4 37.2L7.4 37.4C5 37.4 3.6 36 3.6 33.8L3.8 15.2C3.8 11.8 5.8 9.2 9.4 7.8Z';
const MUG_PATH = 'M3.8 17.4 19 17 18.6 34.2C18.6 36.4 17.2 37.4 15.2 37.4L7.4 37.6C5.2 37.6 4.2 36.4 4.2 34.2Z';
const CARTON_PATH = 'M4.6 16.6 8.6 9.8 8.6 6.6 16.4 6.4 16.6 9.6 20.4 16.2 20.6 37 4.4 37.2Z';
const TEA_CUP_PATH = 'M5.2 16 19.8 15.8 18 36.8C17.9 37.4 17.4 37.6 16.8 37.6L8.2 37.8C7.6 37.8 7.1 37.4 7 36.8Z';
const PLAIN_TEA_PATH = 'M2.6 14.8Q12.8 15.4 22.3 14.4L20.8 29Q20.1 34.6 16.3 35.2L16.1 37.5L8.5 37.7L8.2 35.3Q4.6 34.4 4 29Z';
const TEA_LEAVES = '<path d="M7 22.2Q13.2 22.3 12.4 28.1Q7.8 28 7 22.2ZM12.6 26.6Q12.8 20.9 18.5 19.5Q18.5 25.8 12.6 26.6Z" fill="#4e7744"/><path d="M12.2 30.2Q12.2 27 13.9 24.2" fill="none" stroke="#4e7744" stroke-width="1.15" stroke-linecap="round"/>';
const CUPS = {
  plaintea: { body: PLAIN_TEA_PATH, outline: `${PLAIN_TEA_PATH}M8.2 35.3Q12 35.7 16.3 35.2`, liquid: '#bdd990', level: 44,
    extra: '<path d="M9 11Q7 9 9 7T9 3M15 11Q13.4 9.4 15.5 7.2T15.5 3.4" fill="none" stroke="#8e887f" stroke-width="1.2" stroke-linecap="round" opacity=".8"/>' + TEA_LEAVES },
  water: { body: BOTTLE_PATH, outline: BOTTLE_PATH, liquid: '#a6d2e7', level: 40,
    extra: '<path d="M7 21.5v9" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>' },
  coffee: { body: MUG_PATH, outline: `${MUG_PATH}M18.9 21.4C23 20.8 24 25.8 22.6 28.2 21.6 30 19.9 30.4 18.7 30.2`, liquid: '#8a5a3b', level: 16,
    extra: '<path d="M8.4 14.2C7 12.4 9.6 11 8.2 8.8M13.6 14C12.2 12.2 14.8 10.8 13.4 8.6" fill="none" stroke="#8e887f" stroke-width="1.2" stroke-linecap="round" opacity=".7"/>' },
  milk: { body: CARTON_PATH, outline: `${CARTON_PATH}M4.6 16.6 20.4 16.2M8.6 9.8 16.6 9.6`, liquid: '#fffdf8', level: 0,
    extra: '<path d="M4.5 23.8 20.5 23.4 20.5 28.6 4.5 29Z" fill="#a1b9d6" opacity=".85"/><path d="M12.4 31.2C11.2 32.6 11.4 34 12.6 34 13.8 34 14 32.6 12.4 31.2Z" fill="#a1b9d6"/>' },
  tea: { body: TEA_CUP_PATH, outline: `${TEA_CUP_PATH}M3.8 16.2C3.6 11.6 21.4 11.4 21.2 15.8Z`, liquid: '#d5b594', level: 8,
    deco: '<path d="M14.2 12.4 17.4 2.4" fill="none" stroke="#e2a6a4" stroke-width="2.2" stroke-linecap="round"/>',
    extra: '<g fill="#4a3426"><circle cx="10" cy="34.2" r="1.3"/><circle cx="12.9" cy="34.6" r="1.3"/><circle cx="15.6" cy="34" r="1.3"/><circle cx="11.5" cy="31.6" r="1.3"/><circle cx="14.4" cy="31.6" r="1.3"/></g>' },
};
/** 一排里的一个杯子：空杯只有虚线，喝过的杯子从杯底涨满（CSS 按 --level 裁）。 */
const cupSvg = key => {
  const cup = CUPS[key];
  return `<svg viewBox="0 0 25 40" aria-hidden="true" style="--liquid:${cup.liquid};--level:${cup.level}%"><path class="b-water" d="${cup.body}"/>${cup.deco ? `<g class="b-deco">${cup.deco}</g>` : ''}<g class="b-extra">${cup.extra || ''}</g><path class="b-line" d="${cup.outline}"/></svg>`;
};
/** 画好的一整杯（抽屉里的工具、「喝」按钮手里抱着的那件）。 */
const cupArt = (key, stroke = 1.4) => {
  const cup = CUPS[key];
  return `<path d="${cup.body}" fill="#fbf8f1"/><path d="${cup.body}" fill="${cup.liquid}" style="clip-path:inset(${cup.level}% 0 0 0)"/>${cup.deco || ''}${cup.extra || ''}<path d="${cup.outline}" fill="none" stroke="#6f5a43" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`;
};
// 喝的按钮：一双手抱着这一种饮品（不画熊头，留白）。
const PAWS = '<g class="s-paw"><path d="M3.4 25.2C2.6 21.6 5.6 19.4 9.4 20 12.6 20.6 14.4 23 13.8 25.6 13.2 28.4 9.6 29.6 6.6 29 4.8 28.6 3.8 27.2 3.4 25.2Z"/><path d="M32.6 25.2C33.4 21.6 30.4 19.4 26.6 20 23.4 20.6 21.6 23 22.2 25.6 22.8 28.4 26.4 29.6 29.4 29 31.2 28.6 32.2 27.2 32.6 25.2Z"/></g><g class="s-bean"><circle cx="11.6" cy="22.4" r=".95"/><circle cx="12.6" cy="24.6" r=".95"/><circle cx="12.2" cy="26.9" r=".95"/><circle cx="24.4" cy="22.4" r=".95"/><circle cx="23.4" cy="24.6" r=".95"/><circle cx="23.8" cy="26.9" r=".95"/></g>';
const sipSvg = key => `<svg viewBox="0 0 36 40" aria-hidden="true"><g transform="translate(6.6 .8) scale(.92)">${cupArt(key, 1.8)}</g>${PAWS}</svg>`;
const drinkTimes = item => String(item?.body || '').split('\n').map(line => line.trim()).filter(line => /^\d{2}:\d{2}$/.test(line));
const liters = (cups, cupMl = WATER.cupMl) => `${(cups * cupMl / 1000).toFixed(1).replace(/\.0$/, '')}L`;
// 每种饮品：名字、杯子怎么数、尽头那句总结、杯旁攒起的小东西（咖啡豆一颗按 50mg，方糖一块按 4g）。
// 喝水有目标（一排 10 瓶）；其他的只记录、不鼓励多喝：先只有一个虚线杯，喝一杯长出下一个。
// 颜色：paper 是这一排纸的底色（柔和、一眼分得开），badge 是「喝」那枚圆贴纸，ink 是统计纸上画它用的颜色。
// 存储认的是记录颜色（WATER_COLOR 等），这几样只管画，以后想换随时换。
const drinkWord = (key, params) => NotePair.t('drinks.' + key, params);
const drinkName = drink => drinkWord(drink.key);
const drinkCount = (drink, count) => drinkWord(drink.unit + (count === 1 ? 'One' : 'Many'), { count });
const drinkAtLabel = (drink, index, time) => drinkWord(drink.unit + 'At', { index, time });
const drinkSipLabel = drink => drinkWord(drink.sipKey);
const DRINKS = {
  [WATER_COLOR]: { key: 'water', unit: 'bottle', sipKey: 'sipWater', width: 380, goal: WATER.goal, softFrom: WATER.softFrom, sum: n => liters(n),
    paper: '#e3f2f9', badge: '#c1e1f2', ink: '#79bade' },
  [COFFEE_COLOR]: { key: 'coffee', unit: 'cup', sipKey: 'sipCoffee', width: 240, sum: n => drinkWord('coffeeSum', { value: n * COFFEE_MG, unit: 'mg' }), pile: n => ['bean', n * COFFEE_MG / 50],
    paper: '#f4e7d9', badge: '#fff8eb', ink: '#aa7c5b' },
  [MILK_COLOR]: { key: 'milk', unit: 'cup', sipKey: 'sipMilk', width: 240, sum: n => drinkCount(DRINKS[MILK_COLOR], n),
    paper: '#edf0fa', badge: '#d5ddf2', ink: '#94aed8' },
  [TEA_COLOR]: { key: 'tea', unit: 'cup', sipKey: 'sipTea', width: 240, sum: n => drinkWord('teaSum', { value: n * TEA_SUGAR_G, unit: 'g' }), pile: n => ['cube', Math.round(n * TEA_SUGAR_G / SUGAR_CUBE_G)],
    paper: '#fae6d9', badge: '#f3ccb4', ink: '#e69f78' },
  [PLAIN_TEA_COLOR]: { key: 'plaintea', unit: 'cup', sipKey: 'sipPlainTea', width: 240, sum: n => liters(n, PLAIN_TEA_ML),
    paper: '#eaf2da', badge: '#d8e9bd', ink: '#79a15c' },
};
const drinkOf = item => DRINKS[item?.color] || DRINKS[WATER_COLOR];
/** 语言切换时就地更新饮品节点文字和读屏属性，不重放动画、不丢焦点。 */
function localizeDrinkNode(drink, node, times) {
  const name = drinkName(drink);
  const grip = node.querySelector('.grip');
  if (grip) {
    grip.setAttribute('aria-label', drinkWord('move', { name }));
    if (!floatId) grip.title = actionWord('move');
  }
  const face = node.querySelector('.drink-face');
  if (!face) return;
  face.setAttribute('aria-label', name);
  const sum = face.querySelector('.drink-sum');
  if (sum && times.length) sum.textContent = drink.sum(times.length);
  const sip = face.querySelector('.sip');
  if (sip) {
    const label = drinkSipLabel(drink);
    sip.title = label;
    sip.setAttribute('aria-label', label);
  }
  const fullButtons = face.querySelectorAll('button.bottle.is-full');
  for (let i = 0; i < fullButtons.length; i++) {
    const button = fullButtons[i];
    button.setAttribute('aria-label', drinkAtLabel(drink, i + 1, button.dataset.time || times[i] || ''));
  }
}
/** 这一排现在能不能喝：今天的、可写的、在这扇窗口里不是半隐藏的占位。 */
function canDrink(item) {
  if (!state?.editable || isHistory() || item.day !== state.today) return false;
  return !!floatId || !state.detached.includes(item.id);
}
function renderDrink(item, node) {
  const drink = drinkOf(item);
  const times = drinkTimes(item);
  const open = canDrink(item);
  const locale = NotePair.locale;
  const key = `${times.join(',')}|${open}`;
  if (node.dataset.drinkKey === key) {
    if (node.dataset.drinkLocale === locale) return;
    node.dataset.drinkLocale = locale;
    localizeDrinkNode(drink, node, times);
    if (floatId) requestAnimationFrame(() => fitDrinkFloat(node));
    return;
  }
  const first = node.dataset.drinkKey === undefined;
  const before = Number(node.dataset.cups || 0);
  node.dataset.drinkKey = key;
  node.dataset.drinkLocale = locale;
  node.dataset.cups = String(times.length);
  node.classList.toggle('is-closed', !open);
  const grown = times.length + (open ? 1 : 0);
  const total = drink.goal ? Math.max(drink.goal, grown) : Math.max(1, grown);
  const rows = [];
  for (let start = 0; start < total; start += 10) {
    const cells = [];
    for (let i = start; i < Math.min(total, start + 10); i++) {
      const full = i < times.length;
      const fresh = !first && full && i >= before;
      const cls = ['bottle', `cup-${drink.key}`, full && 'is-full', drink.softFrom && i >= drink.softFrom && 'is-soft', fresh && 'just-filled'].filter(Boolean).join(' ');
      // 喝过的杯子点一下看时间；空杯只是个虚线位置，点了什么都不发生。
      cells.push(full
        ? `<button type="button" class="${cls}" data-time="${times[i]}" aria-label="${drinkAtLabel(drink, i + 1, times[i])}">${cupSvg(drink.key)}</button>`
        : `<span class="${cls}" aria-hidden="true">${cupSvg(drink.key)}</span>`);
    }
    rows.push(`<div class="drink-row">${cells.join('')}</div>`);
  }
  // 杯旁攒起的小东西：咖啡豆、方糖。只是事实，不吓人。
  const [pileKind, pileCount] = times.length && drink.pile ? drink.pile(times.length) : ['', 0];
  // 刚喝的那一杯带来的豆子、方糖：从上面一颗颗掉下来落进那一堆。
  const had = first ? pileCount : before && drink.pile ? drink.pile(before)[1] : 0;
  const beans = Array.from({ length: pileCount }, (_, i) => (i >= had ? `<i class="is-new" style="--k:${i - had}"></i>` : '<i></i>')).join('');
  const pile = pileCount ? `<span class="drink-pile is-${pileKind}" aria-hidden="true">${beans}</span>` : '';
  const face = node.querySelector('.drink-face');
  const sipLabel = drinkSipLabel(drink);
  const sip = open ? `<button type="button" class="sip" title="${sipLabel}" aria-label="${sipLabel}">${sipSvg(drink.key)}</button>` : '';
  // 总结在最左边，杯子在中间，喝的按钮在最右边（小镇里压住右边框伸出去一截）。
  // 还没喝的时候左边整栏收掉，只剩虚线杯和抱杯子的手；不加引导字，虚线杯就是引导。
  const left = times.length ? `<span class="drink-left">${pile}<span class="drink-sum">${drink.sum(times.length)}</span></span>` : '';
  face.innerHTML = `${left}<div class="drink-rows">${rows.join('')}</div>${sip}`;
  localizeDrinkNode(drink, node, times);
  if (floatId) requestAnimationFrame(() => fitDrinkFloat(node));
}
/**
 * 桌面上的饮品一排：和小镇里完全一样（豆子、方糖往上冒，「喝」压住右边框伸出去），
 * 窗口按内容开，比纸大出冒出去的那一圈。豆子多冒出一层时窗口往上挪同样多，纸本身不动。
 */
let drinkSpill = null;
function fitDrinkFloat(node) {
  const face = node.querySelector('.drink-face');
  if (!face) return;
  const box = face.getBoundingClientRect();
  const pile = face.querySelector('.drink-pile')?.getBoundingClientRect();
  const sip = face.querySelector('.sip')?.getBoundingClientRect();
  const top = Math.ceil(Math.max(0, pile ? box.top - pile.top + 2 : 0));
  const right = Math.ceil(Math.max(0, sip ? sip.right - box.right + 6 : 0));
  node.style.setProperty('--spill-top', `${top}px`);
  // 第一次只按现在的位置开（重开程序时窗口已经在老地方），之后冒出的高度变了才挪。
  const lift = drinkSpill === null ? 0 : top - drinkSpill;
  drinkSpill = top;
  api.fold({ id: floatId, folded: true, width: Math.ceil(box.width) + right, height: Math.ceil(box.height) + top, lift });
}
let drinkPress = null;
function onDrinkClick(id, event) {
  // 键盘按下按钮时（detail 为 0）直接看按的是谁；鼠标点的要先确认没有拖开。
  const press = drinkPress; drinkPress = null;
  let target;
  if (event.detail === 0) target = event.target.closest?.('.bottle, .sip');
  else {
    // 桌面上的一排是整扇窗口跟着鼠标走，窗口里的坐标不变；所以屏幕上的坐标也要看，挪开过就不算喝（用户 11-25）。
    if (!press || press.id !== id || press.moved || Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 5
      || Math.hypot(event.screenX - press.sx, event.screenY - press.sy) >= 5) return;
    target = press.target;
  }
  if (target?.classList.contains('is-full')) { showDrinkTime(target); return; }
  if (!target?.classList.contains('sip')) return;
  const item = state?.items.find(row => row.id === id);
  if (!item || !canDrink(item)) return;
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  api.patch({ id, body: [...drinkTimes(item), time].join('\n') });
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // 抱着杯子仰一下；整条纸像被按了一下的果冻：先压扁，再弹高，晃两下停住。
    target.animate([{ transform: 'none' }, { transform: 'translateY(-3px) rotate(-14deg) scale(1.06)', offset: .4 }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3, 1.4, .6, 1)' });
    target.closest('.note')?.animate([
      { scale: '1 1' }, { scale: '1.035 .92', offset: .16 }, { scale: '.975 1.06', offset: .42 }, { scale: '1.012 .985', offset: .68 }, { scale: '1 1' },
    ], { duration: 560, easing: 'ease-out' });
  }
}
/** 点一下喝过的杯子：杯子上方淡淡浮出几点喝的，几秒后消失。 */
function showDrinkTime(bottle) {
  bottle.querySelector('.drink-time')?.remove();
  const tag = document.createElement('span');
  tag.className = 'drink-time';
  tag.textContent = bottle.dataset.time || '';
  bottle.append(tag);
  setTimeout(() => tag.remove(), 2600);
}
async function addNote(point, body = '') {
  if (!state || (town && !state.editable)) return;
  try {
    const count = state.items.filter(item => item.day === state.today).length;
    const seed = town && point ? {
      ...(point.color ? { color: point.color } : {}),
      x: Math.max(12, Math.min(point.x, viewport.scrollLeft + Math.max(12, boardWidth() - (TAPE_COLORS.includes(point.color) ? 252 : DRINK_COLORS.includes(point.color) ? 400 : 314)))),
      y: Math.max(TAPE_COLORS.includes(point.color) ? 8 : 38, point.y),
    } : point;
    if (seed && point?.width) Object.assign(seed, { width: point.width, height: point.height });
    if (town && seed?.color === SKETCH_COLOR) {
      Object.assign(seed, seed.width && seed.height
        ? DoodleTemplates.paperSize(seed.width, seed.height, boardWidth(), viewport.clientHeight)
        : DoodleTemplates.blankSize(boardWidth(), viewport.clientHeight));
      seed.x = Math.max(0, Math.min(point.x, boardWidth() - seed.width));
      seed.y = Math.max(viewport.scrollTop + 20, Math.min(point.y, viewport.scrollTop + viewport.clientHeight - seed.height - 20));
    }
    const position = seed || { x: viewport.scrollLeft + 55 + count % 4 * 36, y: viewport.scrollTop + 48 + count % 4 * 30 };
    if (town && clipBoard.active()) {
      const height = TAPE_COLORS.includes(position.color) ? 46 : position.height || 270;
      if (!await clipBoard.room(position, height, point?.grabY ?? point?.y)) return;
    }
    const item = await api.add(position);
    if (!item) return;
    // 带着字建的贴（整理卡「带到今天」）：先写进去再画出来、再聚焦，编辑器一出来就是这些字。
    if (body) api.patch({ id: item.id, body });
    render(await api.get());
    if (town) nodes.get(item.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    focusEditor(item.id);
    return item;
  } catch { tell('createFailed'); }
}
