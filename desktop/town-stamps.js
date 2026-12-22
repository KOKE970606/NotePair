// 天气与心情：日期旁两枚可选的小图章。
/* ---- 天气与心情：日期旁两枚可选的小图章，点一下选；不选也没关系 ---- */
const face = mouth => `<circle cx="14" cy="14" r="10.500000" fill="#f9f2ce" stroke="#4a423b" stroke-width="1.400000"/><circle cx="10.200000" cy="11.800000" r="1.150000" fill="#4a423b"/><circle cx="17.800000" cy="11.800000" r="1.150000" fill="#4a423b"/><path d="${mouth}" fill="none" stroke="#4a423b" stroke-width="1.500000" stroke-linecap="round" stroke-linejoin="round"/>`;
const cloud = 'M8.200000 20.500000C4.600000 20.600000 3.300000 16.200000 6.600000 14.800000 6.200000 11.200000 10.600000 9.400000 12.800000 12 14.800000 9.200000 19.800000 10.400000 19.600000 14.200000 23.600000 14.400000 23.800000 20.200000 19.800000 20.400000Z';
const STAMPS = {
  weather: {
    sun: ['晴', '<circle cx="14" cy="14" r="5.200000" fill="#f6d760" stroke="#4a423b" stroke-width="1.300000"/><path d="M14 3.200000v3M14 21.800000v3M3.200000 14h3M21.800000 14h3M6.400000 6.400000l2.100000 2.100000M19.500000 19.500000l2.100000 2.100000M6.400000 21.600000l2.100000-2.100000M19.500000 8.500000l2.100000-2.100000" stroke="#d5734d" stroke-width="1.600000" stroke-linecap="round"/>'],
    cloud: ['多云', `<path d="${cloud}" fill="#f8f5ee" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/>`],
    rain: ['雨', `<path d="${cloud}" transform="translate(0 -4)" fill="#deecf2" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/><path d="M9 20.500000l-1.200000 3.600000M14 20.500000l-1.200000 3.600000M19 20.500000l-1.200000 3.600000" stroke="#5ca7dd" stroke-width="1.700000" stroke-linecap="round"/>`],
    snow: ['雪', `<path d="${cloud}" transform="translate(0 -4)" fill="#f8f5ee" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/><path d="M8.600000 22h.100000M14 23.600000h.100000M19.400000 22h.100000M11.300000 25.200000h.100000M16.700000 25.200000h.100000" stroke="#5ca7dd" stroke-width="2.600000" stroke-linecap="round"/>`],
    wind: ['风', '<path d="M4 10.500000C10 9.200000 15 11.600000 19 9.800000 22.500000 8.200000 20.600000 4.400000 17.800000 6.200000M4.500000 15.500000C12 14.200000 18 16.800000 23.500000 14.600000M5 20.500000C9.500000 19.600000 13 21.600000 16.200000 20.200000 19 19 21.200000 22.200000 18.600000 23.600000" fill="none" stroke="#4baea2" stroke-width="1.700000" stroke-linecap="round"/>'],
  },
  mood: {
    great: ['很开心', face('M8.600000 15.600000C10.200000 20.600000 17.800000 20.600000 19.400000 15.600000Z')],
    good: ['不错', face('M9.200000 16.400000C11.200000 19.200000 16.800000 19.200000 18.800000 16.400000')],
    okay: ['一般', face('M9.800000 17.600000C12 17 16 18.200000 18.200000 17.400000')],
    low: ['有点低落', face('M9.400000 19C11.400000 16.400000 16.600000 16.400000 18.600000 19')],
    bad: ['很糟', face('M9.200000 19.600000C10.800000 15.200000 17.200000 15.200000 18.800000 19.600000M7.600000 9.200000 11.400000 10.400000M20.400000 9.200000 16.600000 10.400000')],
  },
};
const stampSvg = inner => `<svg viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;
const stampEmpty = { weather: '<path d="M14 5.500000v2.600000M14 19.900000v2.600000M5.500000 14h2.600000M19.900000 14h2.600000" stroke-width="1.400000" stroke-linecap="round"/><circle cx="14" cy="14" r="4.200000" fill="none" stroke-width="1.400000"/>', mood: '<circle cx="14" cy="14" r="9.500000" fill="none" stroke-width="1.400000" stroke-dasharray="2.600000 3"/><path d="M10 16.500000C11.600000 18.400000 16.400000 18.400000 18 16.500000" fill="none" stroke-width="1.400000" stroke-linecap="round"/>' };
let dayMeta = { date: '', weather: '', mood: '' };
const stampPicker = document.getElementById('stampPicker');
function drawStamps() {
  for (const [kind, id] of [['weather', 'dayWeather'], ['mood', 'dayMood']]) {
    const button = document.getElementById(id);
    if (!button) continue;
    const value = dayMeta[kind];
    const chosen = STAMPS[kind][value];
    button.innerHTML = stampSvg(chosen ? chosen[1] : stampEmpty[kind]);
    button.classList.toggle('is-empty', !chosen);
    // 过去的日子也能补、能改（用户 11-25）：图章是自己的印，不是记录正文，每日整理也不用它。
    const canPick = isHistory() ? !!state?.accountEditable : !!state?.editable;
    // 没选过时留一个淡淡的轮廓（今天、过去的日子都一样），点了就能补。
    button.hidden = !state?.accountName || !!state?.needsLogin || (!chosen && !canPick);
    button.disabled = !canPick;
    button.setAttribute('aria-label', NotePair.t('stamp.' + kind, { value: NotePair.t('stamp.' + (chosen ? value : 'none')) }));
  }
}
async function loadDayMeta(date) {
  if (!api.dayMeta) return;
  const accountName = state?.needsLogin ? '' : state?.accountName || '';
  if (dayMeta.date !== date || dayMeta.accountName !== accountName) {
    dayMeta = { date, accountName, weather: '', mood: '' };
    stampPicker.hidden = true;
  }
  drawStamps();
  if (!accountName || dayMeta.loaded || dayMeta.loading) return;
  const current = dayMeta;
  current.loading = true;
  const result = await api.dayMeta(date).catch(() => null);
  current.loading = false;
  // 等结果的时候换了日期或用户已经自己点了，就不用这次的结果。
  if (dayMeta !== current || !result) return;
  dayMeta = { date, accountName, weather: result.weather || '', mood: result.mood || '', loaded: true };
  drawStamps();
}
function openStampPicker(kind, anchor) {
  if (!stampPicker.hidden && stampPicker.dataset.kind === kind) { stampPicker.hidden = true; return; }
  stampPicker.dataset.kind = kind;
  stampPicker.innerHTML = '';
  for (const [value, [, inner]] of Object.entries(STAMPS[kind])) {
    const option = document.createElement('button');
    option.dataset.msg = 'stamp.' + value + ':aria-label';
    option.type = 'button'; option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-label', NotePair.t('stamp.' + value)); option.setAttribute('aria-checked', String(dayMeta[kind] === value));
    option.innerHTML = stampSvg(inner);
    option.onclick = async () => {
      stampPicker.hidden = true;
      const date = dayMeta.date;
      const before = dayMeta;
      // 再点一次已选的那枚就是取消。
      const chosen = dayMeta = { ...before, [kind]: before[kind] === value ? '' : value, loaded: true, loading: false };
      drawStamps();
      const saved = await api.dayMeta(date, { accountName: chosen.accountName, weather: chosen.weather, mood: chosen.mood }).catch(() => null);
      // 等本机写入时又改了、换日或换号，旧回执不能回滚新的选择。
      if (!saved && dayMeta === chosen) {
        dayMeta = before;
        void loadDayMeta(date);
        announce(() => NotePair.t('stamp.fail'));
      }
    };
    stampPicker.append(option);
  }
  const rect = anchor.getBoundingClientRect();
  stampPicker.hidden = false;
  stampPicker.style.left = `${Math.max(8, Math.min(rect.left - 8, innerWidth - stampPicker.offsetWidth - 8))}px`;
  stampPicker.style.top = `${rect.bottom + 6}px`;
}
document.getElementById('dayWeather')?.addEventListener('click', event => openStampPicker('weather', event.currentTarget));
document.getElementById('dayMood')?.addEventListener('click', event => openStampPicker('mood', event.currentTarget));
document.addEventListener('pointerdown', event => {
  if (!stampPicker.hidden && !event.target.closest('#stampPicker, .stamp')) stampPicker.hidden = true;
});

