// 归档日历本（效果试做）：固定入口、真实月历、右侧月签、只读卡片阅读。
// 本轮不生成短记、不编辑、不迁移；真实模式只读当前用户的历史。
// `?calendar=demo` 或本子内的「演示数据」进入隔离夹具，不读写真实日记。

const ASSET = '/assets/art/calendar-v1';
const DIGIT_HEIGHT = 64;
const WEEK_CN = ['一', '二', '三', '四', '五', '六', '日'];
const MONTH_CN = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const MONTH_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const FALLBACK_COLORS = [
  '#D34343', '#3378B6', '#438B50', '#805AA5', '#17877A', '#C45B20',
  '#C4486F', '#94710A', '#287FA5', '#39854D', '#5B65AC', '#B24F62',
];
const CALENDAR_NOTE_MAX = 8;
const NOTE_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const noteGraphemes = (value) =>
  Array.from(NOTE_SEGMENTER.segment(value), (part) => part.segment);
const TODAY_RING_SVG = `
  <svg viewBox="0 0 26 26" aria-hidden="true" focusable="false">
    <path class="calendar-today-ring__line" d="M21.4 6.8 C18.8 2.4 11.2 1.6 6.5 4.8 C2.9 7.2 2 13.1 4.1 17.5 C6.5 22.3 13.1 23.6 18.2 21.3 C22.2 19.5 23.5 13.8 22 9.6"/>
    <path class="calendar-today-ring__line is-faint" d="M5.1 16.6 C7.3 20.8 12.1 22.1 16.5 21.2"/>
  </svg>`;

// 只用于视觉验收的隔离夹具。这里没有真实日记、没有真实用户；不要写入数据库。
const DEMO = {
  '2026-08-03': { note: '河边散步遇到猫' },
  '2026-08-12': { note: '读完一章' },
  '2026-08-18': { note: '见了老朋友' },
  '2026-08-20': { status: 'pending' },
  '2026-08-28': { note: '整理相纸和票根' },
  '2026-10-02': { note: '定下方向' },
  '2026-10-07': { note: '读完一章', rich: true },
  '2026-10-13': { note: '聊清需求' },
  '2026-10-21': { note: '整理笔记' },
  '2026-10-23': { note: '见了老朋友' },
  '2026-10-26': { note: '日历本设计' },
  '2026-12-03': { note: '冬日散步' },
  '2026-12-24': { note: '平安夜' },
  '2027-01-01': { note: '新年第一页' },
  '2027-02-05': { note: '立春' },
  '2027-02-14': { note: '见了朋友' },
  '2028-02-29': { note: '闰日记录' },
};

const pad2 = (n) => String(n).padStart(2, '0');
const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

function localKey(date = new Date()) {
  return keyOf(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function dateFromKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

function dateLabel(key) {
  const d = dateFromKey(key);
  const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日 ${week}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function firstWeekdayMonday(year, month) {
  // getDay(): 周日 0 … 周六 6；换成本地日历的周一开头。
  return (new Date(year, month - 1, 1).getDay() + 6) % 7;
}

function rowCount(year, month) {
  return Math.ceil((firstWeekdayMonday(year, month) + daysInMonth(year, month)) / 7);
}

function currentView() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

export function createCalendar(app, options = {}) {
  const windowMode = options.windowMode === true;
  const els = {
    overlay: document.getElementById('calendar'),
    entry: document.getElementById('calendarEntry'),
    book: document.getElementById('calendarBook'),
    spread: document.getElementById('calendarSpread'),
    card: document.getElementById('calendarCard'),
    year: document.getElementById('calendarYear'),
    prevYear: document.getElementById('calendarPrevYear'),
    nextYear: document.getElementById('calendarNextYear'),
    digits: document.getElementById('calendarDigits'),
    monthName: document.getElementById('calendarMonthName'),
    monthEn: document.getElementById('calendarMonthEn'),
    count: document.getElementById('calendarCount'),
    demoBadge: document.getElementById('calendarDemoBadge'),
    weekdays: document.getElementById('calendarWeekdays'),
    scroll: document.getElementById('calendarScroll'),
    grid: document.getElementById('calendarGrid'),
    error: document.getElementById('calendarError'),
    tabs: document.getElementById('calendarTabs'),
    source: document.getElementById('calendarSource'),
    demoToggle: document.getElementById('calendarDemoToggle'),
    history: document.getElementById('history'),
  };

  if (!els.overlay || !els.entry || !els.book) return { open() {}, close() {}, isOpen: () => false };

  let opened = false;
  let view = currentView();
  let demo = new URLSearchParams(location.search).get('calendar') === 'demo';
  let entries = new Map();
  let loading = false;
  let monthSeq = 0;
  let cardSeq = 0;
  let inCard = false;
  let metrics = null;
  let theme = null;
  let errorTimer = 0;
  let tabButtons = [];

  const themeColor = (month) => theme?.months?.[String(month)]?.color || FALLBACK_COLORS[month - 1];

  function buildWeekdays() {
    els.weekdays.replaceChildren();
    for (let i = 0; i < 7; i += 1) {
      const cell = document.createElement('span');
      cell.className = 'calendar-weekday';
      if (i === 6) cell.classList.add('is-sunday');
      cell.textContent = WEEK_CN[i];
      els.weekdays.append(cell);
    }
  }

  function buildTabs() {
    els.tabs.replaceChildren();
    tabButtons = [];
    for (let month = 1; month <= 12; month += 1) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'calendar-tab';
      tab.dataset.month = String(month);
      tab.textContent = `${month}月`;
      tab.addEventListener('click', (event) => {
        event.stopPropagation();
        if (view.month === month) return;
        view = { ...view, month };
        entries = new Map();
        render();
        void loadMonth();
      });
      els.tabs.append(tab);
      tabButtons.push(tab);
    }
  }

  function renderTabs() {
    const selectedColor = themeColor(view.month);
    for (const tab of tabButtons) {
      const month = Number(tab.dataset.month);
      const color = themeColor(month);
      tab.style.setProperty('--tab-color', color);
      const selected = month === view.month;
      tab.classList.toggle('is-selected', selected);
      if (selected) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
      tab.setAttribute('aria-label', `${month}月${selected ? '，当前选中' : ''}`);
    }
    els.book.style.setProperty('--selected-tab-color', selectedColor);
  }

  function renderDigits() {
    els.digits.replaceChildren();
    const color = themeColor(view.month);
    els.book.style.setProperty('--month-color', color);
    for (const ch of String(view.month)) {
      const digit = metrics?.digits?.[ch];
      const span = document.createElement('span');
      span.className = 'calendar-digit';
      span.setAttribute('aria-hidden', 'true');
      if (digit?.visible_bounds && digit.file) {
        const scale = DIGIT_HEIGHT / digit.visible_bounds.height;
        span.style.width = `${(digit.visible_bounds.width * scale).toFixed(2)}px`;
        span.style.height = `${DIGIT_HEIGHT}px`;
        span.style.setProperty('--digit-mask', `url("${ASSET}/${digit.file}")`);
        span.style.setProperty(
          '--digit-size',
          `${(digit.canvas.width * scale).toFixed(2)}px ${(digit.canvas.height * scale).toFixed(2)}px`,
        );
        span.style.setProperty(
          '--digit-pos',
          `${(-digit.visible_bounds.x * scale).toFixed(2)}px ${(-digit.visible_bounds.y * scale).toFixed(2)}px`,
        );
        span.style.setProperty('--digit-color', color);
      } else {
        span.classList.add('is-text');
        span.textContent = ch;
        span.style.color = color;
      }
      els.digits.append(span);
    }
  }

  function renderHeader() {
    els.year.textContent = String(view.year);
    els.monthName.textContent = MONTH_CN[view.month - 1];
    els.monthEn.textContent = MONTH_EN[view.month - 1];
    renderDigits();
    renderTabs();
    els.book.setAttribute('aria-label', `${view.year}年${view.month}月归档日历`);
    els.demoBadge.hidden = !demo;
    els.book.classList.toggle('is-demo', demo);
    els.demoToggle.textContent = demo ? '看真实历史' : '演示数据';
    els.source.textContent = demo ? '演示' : '只读';
    renderCount();
  }

  function renderCount() {
    if (options.selectDate) {
      els.count.textContent = loading ? '读取中…' : entries.size ? `${entries.size} 天有记录` : '本月暂无记录';
      return;
    }
    const archived = [...entries.values()].filter((item) => item.status === 'archived').length;
    const pending = [...entries.values()].filter((item) => item.status === 'pending').length;
    if (loading) {
      els.count.textContent = '正在翻这个月…';
      return;
    }
    if (!archived && !pending) {
      els.count.textContent = '本月还没有归档';
      return;
    }
    const parts = [];
    if (archived) parts.push(`${archived} 天归档`);
    if (pending) parts.push(`${pending} 天待整理`);
    els.count.textContent = parts.join(' · ');
  }

  function showError(message) {
    window.clearTimeout(errorTimer);
    els.error.hidden = false;
    els.error.textContent = message;
    errorTimer = window.setTimeout(() => {
      els.error.hidden = true;
      els.error.textContent = '';
    }, 5200);
  }

  function renderGrid() {
    const year = view.year;
    const month = view.month;
    const offset = firstWeekdayMonday(year, month);
    const total = daysInMonth(year, month);
    const rows = rowCount(year, month);
    const today = options.today || localKey();
    const fragment = document.createDocumentFragment();

    for (let index = 0; index < rows * 7; index += 1) {
      const day = index - offset + 1;
      const inMonth = day >= 1 && day <= total;
      if (!inMonth) {
        const blank = document.createElement('div');
        blank.className = 'calendar-day is-blank';
        blank.setAttribute('aria-hidden', 'true');
        fragment.append(blank);
        continue;
      }

      const date = keyOf(year, month, day);
      const item = entries.get(date);
      const archived = item?.status === 'archived';
      const pending = item?.status === 'pending';
      const selectable = options.selectDate && date <= today;
      const cell = document.createElement(archived || selectable ? 'button' : 'div');
      cell.className = 'calendar-day';
      cell.dataset.date = date;
      if (archived) {
        cell.type = 'button';
        cell.classList.add('is-archived');
      }
      if (pending) cell.classList.add('is-pending');
      if (date === today) cell.classList.add('is-today');
      if (date > today) cell.classList.add('is-future');
      if (options.selectedDate === date) cell.setAttribute('aria-current', 'date');
      if (selectable) {
        cell.type = 'button';
        cell.addEventListener('click', () => options.selectDate(date));
      }

      const isToday = date === today;
      const top = document.createElement('span');
      top.className = 'calendar-top';
      const num = document.createElement('span');
      num.className = 'calendar-num';
      if (isToday) {
        const ring = document.createElement('span');
        ring.className = 'calendar-today-ring';
        ring.setAttribute('aria-hidden', 'true');
        ring.innerHTML = TODAY_RING_SVG;
        num.append(ring);
      }
      const numText = document.createElement('span');
      numText.className = 'calendar-num__text';
      numText.textContent = String(day);
      num.append(numText);
      top.append(num);
      if (isToday) {
        const todayLabel = document.createElement('span');
        todayLabel.className = 'calendar-today-label';
        todayLabel.textContent = '今日';
        top.append(todayLabel);
      }
      cell.append(top);

      const noteSource = String(item?.note ?? '').trim();
      const noteParts = noteGraphemes(noteSource);
      const hasNote = archived && noteParts.length > 0;
      const hasIcon = archived && (Boolean(item?.icon) || hasNote);
      const noteText = archived
        ? (hasNote ? noteParts.slice(0, CALENDAR_NOTE_MAX).join('') : '已归档')
        : pending
          ? '待整理'
          : '';
      if (archived && !hasNote) cell.classList.add('is-neutral');
      if (noteText) {
        const mark = document.createElement('span');
        mark.className = 'calendar-mark';
        if (hasIcon) {
          const icon = document.createElement('span');
          icon.className = 'calendar-icon';
          icon.setAttribute('aria-hidden', 'true');
          mark.append(icon);
        }
        const note = document.createElement('span');
        note.className = 'calendar-note';
        note.textContent = noteText;
        note.title = hasNote ? noteSource : noteText;
        mark.append(note);
        cell.append(mark);
      }

      if (archived) {
        cell.setAttribute(
          'aria-label',
          `${month}月${day}日${isToday ? '，今天' : ''}，已归档${hasNote ? `，${noteText}` : ''}`,
        );
        cell.title = `打开 ${month}月${day}日 的${selectable ? '日记' : '归档卡'}`;
        if (!selectable) cell.addEventListener('click', () => void openCard(date));
      } else {
        cell.setAttribute(
          'aria-label',
          `${month}月${day}日${isToday ? '，今天' : ''}${pending ? '，待整理' : '，没有归档'}`,
        );
      }
      fragment.append(cell);
    }

    els.grid.replaceChildren(fragment);
    els.grid.dataset.rows = String(rows);
    els.grid.style.setProperty('--row-count', String(rows));
    renderCount();
  }

  function render() {
    renderHeader();
    renderGrid();
  }

  function demoEntries(year, month) {
    const prefix = `${year}-${pad2(month)}-`;
    const map = new Map();
    for (const [date, spec] of Object.entries(DEMO)) {
      if (!date.startsWith(prefix)) continue;
      map.set(date, {
        date,
        status: spec.status === 'pending' ? 'pending' : 'archived',
        version: spec.status === 'pending' ? 0 : 1,
        note: spec.note ?? null,
        icon: spec.status === 'pending' ? null : 'journal',
        demo: true,
      });
    }
    return map;
  }

  async function loadAssets() {
    if (metrics && theme) return;
    try {
      const [metricsRes, themeRes] = await Promise.all([
        fetch(`${ASSET}/digit-metrics.json`, { cache: 'no-cache' }),
        fetch(`${ASSET}/month-theme.json`, { cache: 'no-cache' }),
      ]);
      if (metricsRes.ok) metrics = await metricsRes.json();
      if (themeRes.ok) theme = await themeRes.json();
    } catch {
      // 素材读不到时退回真实文字月份，不把界面留空。
    }
  }

  async function loadMonth() {
    const seq = ++monthSeq;
    const year = view.year;
    const month = view.month;
    loading = true;
    renderCount();
    els.error.hidden = true;
    try {
      if (demo) {
        entries = demoEntries(year, month);
      } else {
        const { ok, data } = await app.api(options.selectDate ? '/api/notes/history' : `/api/history/month?year=${year}&month=${month}`);
        if (seq !== monthSeq) return;
        if (!ok) throw new Error(data.error ?? '这个月读不出来');
        const map = new Map();
        const items = options.selectDate
          ? asArray(data.dates).filter(item => typeof item?.date === 'string' && item.date.startsWith(`${year}-${pad2(month)}-`))
            .map(item => ({ date: item.date, status: 'archived' }))
          : asArray(data.items);
        for (const item of items) {
          if (!item || typeof item.date !== 'string') continue;
          map.set(item.date, item);
        }
        entries = map;
      }
      if (seq !== monthSeq) return;
      loading = false;
      render();
    } catch (error) {
      if (seq !== monthSeq) return;
      entries = new Map();
      loading = false;
      render();
      showError(`这个月读不出来：${error.message}`);
    }
  }

  function demoCard(date, item) {
    const note = item?.note || '演示归档';
    const rich = date === '2026-10-07';
    return {
      date,
      label: dateLabel(date),
      version: 1,
      title: '今日归档',
      demo: true,
      shortNote: note,
      calendarNote: note,
      calendarNoteManual: note,
      calendarNoteAi: null,
      calendarIcon: 'journal',
      calendarIconManual: 'journal',
      summary: `演示数据：${note}。这段文字只用于检查卡片阅读和返回，不来自真实日记，也不会写进任何人的库。`,
      carry: '演示待续：明天再翻一页。',
      structure: rich
        ? {
            overview: '（隔离演示）这一天只用来验证现有整理卡在日历弹层里的阅读与返回。',
            sections: [
              { title: '今天做了什么', text: '翻了几页书，把窗边的光记下来。' },
              { title: '留下的想法', text: '先让日历本像一本真的本子，再谈短记。' },
            ],
            points: [
              { text: '日历入口要固定，不跟着纸页滚走。', tags: ['交互'] },
              { text: '没有短记的旧卡用中性占位，不冒充 AI。', tags: ['数据'] },
            ],
            memories: ['窗边的光', '翻书的声音'],
            flow: '',
            todos: ['明天继续把六行月份看一遍'],
            tags: ['演示', '日历'],
            images: [],
          }
        : null,
    };
  }

  function tagChips(tags) {
    const clean = asArray(tags).map((tag) => String(tag ?? '').trim()).filter(Boolean);
    if (!clean.length) return '';
    return `<span class="calendar-card__chips">${clean
      .map((tag) => `<span class="calendar-card__chip">${escapeHtml(tag)}</span>`)
      .join('')}</span>`;
  }

  /** 只认当前结构里的七个字段；不完整或旧卡返回 null，由外层回退。 */
  function structureView(data) {
    const raw = data?.structure;
    if (!raw || typeof raw !== 'object') return null;
    const overview = String(raw.overview ?? '').trim();
    const sections = asArray(raw.sections)
      .map((section) => ({
        title: String(section?.title ?? '').trim(),
        text: String(section?.text ?? '').trim(),
      }))
      .filter((section) => section.title || section.text);
    const points = asArray(raw.points)
      .map((point) => ({
        text: String(point?.text ?? '').trim(),
        tags: asArray(point?.tags).map((tag) => String(tag ?? '').trim()).filter(Boolean),
      }))
      .filter((point) => point.text);
    const memories = asArray(raw.memories).map((item) => String(item ?? '').trim()).filter(Boolean);
    const flow = String(raw.flow ?? '').trim();
    const todos = asArray(raw.todos).map((item) => String(item ?? '').trim()).filter(Boolean);
    const tags = asArray(raw.tags).map((item) => String(item ?? '').trim()).filter(Boolean);
    if (!overview && !sections.length && !points.length && !memories.length && !flow && !todos.length && !tags.length) {
      return null;
    }
    return { overview, sections, points, memories, flow, todos, tags };
  }

  function sectionModules(sections) {
    return sections
      .map((section, index) => {
        if (!section.title && !section.text) return '';
        const heading = section.title ? `<h4>${escapeHtml(section.title)}</h4>` : '';
        return `<section class="calendar-card__module calendar-card__module--${'abcd'[index % 4]}">${heading}${
          section.text ? `<p>${escapeHtml(section.text)}</p>` : ''
        }</section>`;
      })
      .join('');
  }

  function summaryPageHtml(data) {
    const view = structureView(data);
    if (!view) {
      // 旧卡只有 summary/carry，或者结构无效：自然回退，不假装有章节。
      const summary = String(data?.summary ?? '').trim();
      const carry = String(data?.carry ?? '').trim();
      const fallback = [
        summary ? `<p class="calendar-card__lead">${escapeHtml(summary)}</p>` : '',
        carry
          ? `<section class="calendar-card__module calendar-card__module--a"><h4>未完成事项</h4><p>${escapeHtml(carry)}</p></section>`
          : '',
      ]
        .join('')
        .trim();
      return `<h3 class="calendar-card__title">当日整理</h3>${
        fallback || '<p class="calendar-card__empty">这张卡没有留下可阅读的总结。</p>'
      }`;
    }

    // 没有独立主题字段：优先用第一个章节标题，缺失时用中性“当日整理”。
    const theme = view.sections[0]?.title || '当日整理';
    const firstSection = view.sections[0];
    const parts = [
      `<h3 class="calendar-card__title">${escapeHtml(theme)}</h3>`,
      view.overview ? `<p class="calendar-card__lead">${escapeHtml(view.overview)}</p>` : '',
      firstSection?.text ? `<p class="calendar-card__section-intro">${escapeHtml(firstSection.text)}</p>` : '',
      sectionModules(view.sections.slice(1)),
    ];

    if (view.points.length) {
      parts.push(`<section class="calendar-card__module calendar-card__module--b">
        <h4>明确结论</h4>
        <ul class="calendar-card__points">${view.points
          .map((point) => `<li><span>${escapeHtml(point.text)}</span>${tagChips(point.tags)}</li>`)
          .join('')}</ul>
      </section>`);
    }
    if (view.memories.length) {
      parts.push(`<section class="calendar-card__module calendar-card__module--c">
        <h4>值得记住的事</h4>
        <ul>${view.memories.map((memory) => `<li>${escapeHtml(memory)}</li>`).join('')}</ul>
      </section>`);
    }
    if (view.flow) {
      parts.push(`<section class="calendar-card__module calendar-card__module--d">
        <h4>真实流程</h4>
        <p class="calendar-card__flow">${escapeHtml(view.flow)}</p>
      </section>`);
    }
    if (view.todos.length) {
      parts.push(`<section class="calendar-card__module calendar-card__module--a">
        <h4>未完成事项</h4>
        <ul class="calendar-card__todos">${view.todos.map((todo) => `<li>${escapeHtml(todo)}</li>`).join('')}</ul>
      </section>`);
    }
    if (view.tags.length) {
      parts.push(`<section class="calendar-card__module calendar-card__module--tags">
        <h4>关键词</h4>${tagChips(view.tags)}
      </section>`);
    }
    return parts.join('');
  }

  function originalPageHtml() {
    return `
      <p class="calendar-card__original-status" data-original-status aria-live="polite">切换到原文时再读取。</p>
      <pre class="calendar-card__original-text" data-original-text hidden></pre>
      <button class="calendar-card__retry" type="button" data-original-retry hidden>重新加载原文</button>
      <p class="calendar-card__original-note">只读 · 这是这一天当前保存的原稿，不是归档时的快照。</p>`;
  }

  function showCard(data) {
    inCard = true;
    cardSeq += 1;
    const version = Number(data.version) > 0 ? ` · 第 ${Number(data.version)} 版` : '';
    const demoNotice = data.demo
      ? '<span class="calendar-card__demo">演示卡 · 隔离数据，不是真实日记</span>'
      : '';
    const note = String(data.calendarNote ?? data.shortNote ?? '').trim();
    const noteSummary = noteGraphemes(note).slice(0, CALENDAR_NOTE_MAX).join('');
    const icon = data.calendarIcon || (note ? 'journal' : null);
    const calendarSummary =
      icon || note
        ? `<p class="calendar-card__calendar">${icon ? '<span class="calendar-card__calendar-icon" aria-hidden="true"></span>' : ''}<span>${escapeHtml(noteSummary || '已归档')}</span></p>`
        : '<p class="calendar-card__calendar is-empty">日历短记未设置</p>';
    const flash = data.flash ? `<span class="calendar-card__flash">${escapeHtml(data.flash)}</span>` : '';
    els.card.innerHTML = `
      <header class="calendar-card__head">
        <div class="calendar-card__heading">
          ${demoNotice}
          <h2>${escapeHtml(data.label || dateLabel(data.date))}</h2>
          <p class="calendar-card__meta">${escapeHtml(data.title || '今日归档')}${version} · 卡片内容只读</p>
          ${calendarSummary}
          ${flash}
        </div>
        <div class="calendar-card__actions">
          <button class="calendar-card__edit" type="button" data-calendar-edit>编辑图标与短记</button>
          <button class="calendar-card__back" type="button" data-calendar-back>← 返回月历</button>
        </div>
      </header>
      <form class="calendar-edit" data-calendar-edit-form hidden>
        <div class="calendar-edit__row">
          <span class="calendar-edit__label">图标</span>
          <button class="calendar-edit__icon is-selected" type="button" data-icon="journal" aria-pressed="true">
            <span class="calendar-edit__icon-art" aria-hidden="true"></span>
            <span>日记本</span>
          </button>
        </div>
        <label class="calendar-edit__note">
          <span class="calendar-edit__note-label">短记 <span data-calendar-note-count>0/${CALENDAR_NOTE_MAX}</span></span>
          <input type="text" data-calendar-note-input autocomplete="off" spellcheck="false" placeholder="给这一天写一句短记" />
        </label>
        <p class="calendar-edit__error" data-calendar-edit-error hidden></p>
        <div class="calendar-edit__actions">
          <button type="submit" class="calendar-edit__save" data-calendar-save>保存</button>
          <button type="button" class="calendar-edit__cancel" data-calendar-cancel>取消</button>
        </div>
      </form>
      <div class="calendar-card__reader">
        <nav class="calendar-card__tabs" role="tablist" aria-label="整理卡页面" aria-orientation="vertical">
          <button class="calendar-card__tab is-selected" id="calendarSummaryTab" type="button" role="tab" aria-label="AI 总结" aria-selected="true" aria-controls="calendarSummaryPage" tabindex="0" data-card-page="summary">
            <span>AI</span><span>总结</span>
          </button>
          <button class="calendar-card__tab" id="calendarOriginalTab" type="button" role="tab" aria-label="原文" aria-selected="false" aria-controls="calendarOriginalPage" tabindex="-1" data-card-page="original">
            <span>原文</span>
          </button>
        </nav>
        <div class="calendar-card__pages">
          <section class="calendar-card__page" id="calendarSummaryPage" role="tabpanel" aria-labelledby="calendarSummaryTab" tabindex="0" data-card-page="summary">
            <div class="calendar-card__body">${summaryPageHtml(data)}</div>
          </section>
          <section class="calendar-card__page" id="calendarOriginalPage" role="tabpanel" aria-labelledby="calendarOriginalTab" tabindex="0" data-card-page="original" hidden>
            <div class="calendar-card__body calendar-card__original">${originalPageHtml()}</div>
          </section>
        </div>
      </div>
      <footer class="calendar-card__foot">
        <span>${data.demo ? '演示数据不会写入真实日记' : 'AI 总结只读 · 原文按这一天当前保存的内容显示'}</span>
        <button class="calendar-card__back calendar-card__back--foot" type="button" data-calendar-back>← 返回月历</button>
      </footer>`;

    els.card.querySelectorAll('[data-calendar-back]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        backToMonth();
      });
    });

    /* ---------------- 右侧页签：AI 总结 / 原文 ---------------- */
    const pageSummary = els.card.querySelector('#calendarSummaryPage');
    const pageOriginal = els.card.querySelector('#calendarOriginalPage');
    const tabSummary = els.card.querySelector('#calendarSummaryTab');
    const tabOriginal = els.card.querySelector('#calendarOriginalTab');
    const tabNav = els.card.querySelector('.calendar-card__tabs');
    const originalStatus = els.card.querySelector('[data-original-status]');
    const originalText = els.card.querySelector('[data-original-text]');
    const originalRetry = els.card.querySelector('[data-original-retry]');
    const scrollTops = { summary: 0, original: 0 };
    const originalState = { loaded: false, loading: false };
    const cardRequest = cardSeq;
    let activeTab = 'summary';

    function setOriginalState(kind, message) {
      originalStatus.hidden = false;
      originalStatus.dataset.state = kind;
      originalStatus.textContent = message;
      originalText.hidden = kind !== 'ready';
      originalRetry.hidden = kind !== 'error';
    }

    async function loadOriginal() {
      if (data.demo) {
        setOriginalState('demo', '演示卡不读取真实原文。');
        return;
      }
      if (originalState.loaded || originalState.loading) return;
      originalState.loading = true;
      setOriginalState('loading', '正在翻到这一天的原文…');
      try {
        const response = await app.api(`/api/history/text?date=${encodeURIComponent(data.date)}`);
        if (cardRequest !== cardSeq) return;
        if (!response.ok) throw new Error(response.data.error ?? '原文读不出来');
        const text = String(response.data.text ?? '');
        if (!text.trim()) {
          originalState.loaded = true;
          setOriginalState('empty', '这一天还没有保存原稿。');
          return;
        }
        originalState.loaded = true;
        originalText.textContent = text;
        setOriginalState('ready', '当前保存的原稿 · 只读');
      } catch (error) {
        if (cardRequest !== cardSeq) return;
        const message = error.message === 'Failed to fetch' ? '连不上服务' : error.message;
        setOriginalState('error', `原文读不出来：${message}`);
      } finally {
        if (cardRequest === cardSeq) originalState.loading = false;
      }
    }

    function selectTab(name, { focus = false } = {}) {
      const next = name === 'original' ? 'original' : 'summary';
      const currentPage = activeTab === 'original' ? pageOriginal : pageSummary;
      scrollTops[activeTab] = currentPage.scrollTop;
      activeTab = next;
      const showOriginal = next === 'original';
      pageSummary.hidden = showOriginal;
      pageOriginal.hidden = !showOriginal;
      for (const [tab, selected] of [
        [tabSummary, !showOriginal],
        [tabOriginal, showOriginal],
      ]) {
        tab.classList.toggle('is-selected', selected);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      const nextPage = showOriginal ? pageOriginal : pageSummary;
      nextPage.scrollTop = scrollTops[next] ?? 0;
      if (showOriginal) void loadOriginal();
      if (focus) (showOriginal ? tabOriginal : tabSummary).focus({ preventScroll: true });
    }

    tabSummary.addEventListener('click', () => selectTab('summary'));
    tabOriginal.addEventListener('click', () => selectTab('original'));
    tabNav.addEventListener('keydown', (event) => {
      let next = '';
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = 'original';
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = 'summary';
      else if (event.key === 'Home') next = 'summary';
      else if (event.key === 'End') next = 'original';
      if (!next) return;
      event.preventDefault();
      selectTab(next, { focus: true });
    });
    originalRetry.addEventListener('click', () => {
      if (originalState.loading) return;
      originalState.loaded = false;
      originalText.textContent = '';
      void loadOriginal();
    });
    selectTab('summary');

    const form = els.card.querySelector('[data-calendar-edit-form]');
    const editButton = els.card.querySelector('[data-calendar-edit]');
    const input = els.card.querySelector('[data-calendar-note-input]');
    const count = els.card.querySelector('[data-calendar-note-count]');
    const errorBox = els.card.querySelector('[data-calendar-edit-error]');
    const saveButton = els.card.querySelector('[data-calendar-save]');
    const cancelButton = els.card.querySelector('[data-calendar-cancel]');
    let editing = false;
    let composing = false;
    let saving = false;

    const setEditError = (message) => {
      errorBox.hidden = !message;
      errorBox.textContent = message || '';
    };

    const validate = ({ showMessage = true } = {}) => {
      const raw = input.value;
      const trimmed = raw.trim();
      const length = noteGraphemes(trimmed).length;
      count.textContent = `${length}/${CALENDAR_NOTE_MAX}`;
      let message = '';
      if (/[\r\n]/.test(raw)) message = '短记不能换行';
      else if (length > CALENDAR_NOTE_MAX) message = `短记最多 ${CALENDAR_NOTE_MAX} 个字`;
      if (showMessage) setEditError(message);
      saveButton.disabled = saving || Boolean(message);
      count.classList.toggle('is-over', length > CALENDAR_NOTE_MAX);
      return { trimmed, length, message };
    };

    editButton.addEventListener('click', () => {
      if (editing) return;
      editing = true;
      input.value = note;
      form.hidden = false;
      editButton.hidden = true;
      setEditError('');
      validate();
      requestAnimationFrame(() => input.focus({ preventScroll: true }));
    });

    cancelButton.addEventListener('click', () => {
      editing = false;
      composing = false;
      form.hidden = true;
      editButton.hidden = false;
      input.value = note;
      setEditError('');
      saveButton.disabled = false;
      editButton.focus({ preventScroll: true });
    });

    input.addEventListener('compositionstart', () => {
      composing = true;
    });
    input.addEventListener('compositionend', () => {
      composing = false;
      validate();
    });
    input.addEventListener('input', () => {
      if (composing) {
        const length = noteGraphemes(input.value.trim()).length;
        count.textContent = `${length}/${CALENDAR_NOTE_MAX}`;
        count.classList.toggle('is-over', length > CALENDAR_NOTE_MAX);
        saveButton.disabled = length > CALENDAR_NOTE_MAX;
        return;
      }
      validate();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (saving || composing) return;
      const { trimmed, message } = validate();
      if (message) {
        input.focus({ preventScroll: true });
        return;
      }
      saving = true;
      saveButton.disabled = true;
      saveButton.textContent = '保存中…';
      setEditError('');
      try {
        if (data.demo) {
          const nextNote = trimmed || null;
          const nextIcon = 'journal';
          const item = entries.get(data.date);
          if (item) {
            item.note = nextNote;
            item.icon = nextIcon;
          }
          renderGrid();
          showCard({
            ...data,
            calendarNote: nextNote,
            calendarNoteManual: nextNote,
            calendarIcon: nextIcon,
            calendarIconManual: nextIcon,
            shortNote: nextNote,
            flash: '已保存（演示，只在本窗口，不写库）',
          });
          return;
        }
        const response = await app.api('/api/history/calendar-meta', {
          date: data.date,
          note: trimmed,
          icon: 'journal',
        });
        if (!response.ok) throw new Error(response.data.error ?? '保存失败');
        const next = response.data;
        const item = entries.get(data.date);
        if (item) {
          item.note = next.calendarNote;
          item.icon = next.calendarIcon;
        }
        renderGrid();
        showCard({
          ...data,
          calendarNote: next.calendarNote,
          calendarNoteManual: next.calendarNoteManual,
          calendarNoteAi: next.calendarNoteAi,
          calendarIcon: next.calendarIcon,
          calendarIconManual: next.calendarIconManual,
          shortNote: next.calendarNote,
          flash: '已保存',
        });
      } catch (error) {
        setEditError(error.message || '保存失败，内容还在，请重试');
        saveButton.disabled = false;
        saveButton.textContent = '保存';
        input.focus({ preventScroll: true });
      } finally {
        saving = false;
        if (els.card.contains(saveButton)) {
          saveButton.textContent = '保存';
          if (!errorBox.hidden) saveButton.disabled = false;
        }
      }
    });

    els.spread.hidden = true;
    els.card.hidden = false;
    els.book.classList.add('is-card');
    requestAnimationFrame(() => {
      els.card.querySelector('[data-calendar-back]')?.focus({ preventScroll: true });
      els.card.querySelector('#calendarSummaryPage')?.scrollTo?.({ top: 0 });
    });
  }

  function backToMonth() {
    inCard = false;
    cardSeq += 1;
    els.book.classList.remove('is-card');
    els.card.hidden = true;
    els.spread.hidden = false;
    const selected = els.grid.querySelector(`.calendar-day.is-archived[data-date="${currentSelectedDate || ''}"]`);
    if (selected) selected.focus({ preventScroll: true });
    else els.book.focus({ preventScroll: true });
  }

  let currentSelectedDate = '';

  async function openCard(date) {
    if (!opened) return;
    if (demo) {
      const item = entries.get(date);
      if (!item || item.status !== 'archived') return;
      currentSelectedDate = date;
      showCard(demoCard(date, item));
      return;
    }
    const seq = ++cardSeq;
    try {
      const { ok, data } = await app.api(`/api/history/card?date=${encodeURIComponent(date)}`);
      if (!opened || seq !== cardSeq) return;
      if (!ok) throw new Error(data.error ?? '没有这一天的卡片');
      currentSelectedDate = date;
      showCard(data);
    } catch (error) {
      showError(`卡片打不开：${error.message}`);
    }
  }

  function resetCard() {
    inCard = false;
    cardSeq += 1;
    currentSelectedDate = '';
    els.book.classList.remove('is-card');
    els.card.hidden = true;
    els.spread.hidden = false;
    els.card.innerHTML = '';
  }

  function setViewFromUrl() {
    const params = new URLSearchParams(location.search);
    const year = Number(params.get('year'));
    const month = Number(params.get('month'));
    if (Number.isInteger(year) && year >= 1900 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12) {
      view = { year, month };
    } else {
      view = currentView();
    }
    demo = params.get('calendar') === 'demo';
  }

  async function open() {
    // 桌面工作区走独立透明浮层窗口；普通浏览器/预览仍保留页内弹层。
    if (!windowMode && window.doubearDesktop?.openCalendar) {
      window.doubearDesktop.openCalendar();
      return;
    }
    if (opened) return;
    opened = true;
    resetCard();
    setViewFromUrl();
    entries = new Map();
    loading = true;
    els.overlay.hidden = false;
    els.entry.setAttribute('aria-expanded', 'true');
    if (els.history) els.history.hidden = true;
    app.photos?.hidePhotoUi?.();
    app.write?.hideMenu?.();
    renderHeader();
    els.book.focus({ preventScroll: true });
    requestAnimationFrame(() => els.book.focus({ preventScroll: true }));
    await loadAssets();
    render();
    await loadMonth();
    els.book.focus({ preventScroll: true });
  }

  function close() {
    if (!opened) return;
    opened = false;
    monthSeq += 1;
    resetCard();
    if (errorTimer) {
      window.clearTimeout(errorTimer);
      errorTimer = 0;
    }
    els.error.hidden = true;
    if (windowMode) {
      options.onClose?.();
      return;
    }
    els.overlay.hidden = true;
    els.entry.setAttribute('aria-expanded', 'false');
    els.entry.focus({ preventScroll: true });
  }

  function toggleDemo() {
    demo = !demo;
    entries = new Map();
    render();
    void loadMonth();
  }

  function stepYear(delta) {
    const year = view.year + delta;
    if (year < 1900 || year > 2100) return;
    view = { ...view, year };
    entries = new Map();
    render();
    void loadMonth();
  }

  buildWeekdays();
  buildTabs();

  els.entry.addEventListener('click', (event) => {
    event.stopPropagation();
    void open();
  });
  els.prevYear.addEventListener('click', (event) => {
    event.stopPropagation();
    stepYear(-1);
  });
  els.nextYear.addEventListener('click', (event) => {
    event.stopPropagation();
    stepYear(1);
  });
  els.demoToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleDemo();
  });
  els.overlay.addEventListener('click', (event) => {
    if (!els.book.contains(event.target)) close();
  });

  return { open, close, isOpen: () => opened, inCard: () => inCard };
}
