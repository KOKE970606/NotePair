// 独立的只读示例，只在点纸飞机时加载。所有插图和文字都来自随包素材。
import { createNoteEditor } from './note-editor.js';

export function createExample({ t, en, el, less, logo, plane, play }) {
  const launch = document.getElementById('paperPlane');
  const photo = (id) => '../assets/looseleaf/first-page/' + id + '.webp';
  const make = (cls, src) => {
    const path = pic.some(([key]) => key === src) ? photo(src) : '../assets/looseleaf/stickers/' + src + '.png';
    return '<img class="' + cls + '" alt="" draggable="false" src="' + path + '">';
  };
  const caption = t('有熊的手账', 'YouBear’s journal');
  const pic = [
    ['plane', t('有熊寄来的第一架纸飞机。', 'A paper plane from YouBear.')],
    ['lighthouse', t('沿着小路，去看灯塔。', 'Follow the path to the lighthouse.')],
    ['wall-' + (en ? 'en' : 'zh-CN'), t('点「海边」，三张相纸就聚在一起。', 'Choose Seaside to see all three photos.')],
    ['sunset', t('赶上了最后一抹橘色。', 'We caught the very last glow.')],
    ['author', t('联系作者', 'Contact the creator')],
  ];
  const shot = (i, extra = '') =>
    '<button type="button" class="s-zoom ' +
    extra +
    '" data-enlarge="' +
    i +
    '" aria-label="' +
    t('放大查看', 'Enlarge') +
    ' ' +
    pic[i][1] +
    '">' +
    make('', pic[i][0]) +
    '</button>';
  const card = (i, c, day, decoration = '') =>
    '<figure class="s-print ' +
    c +
    '">' +
    shot(i) +
    '<figcaption><small>' +
    day +
    '</small>' +
    pic[i][1] +
    '</figcaption>' +
    decoration +
    '</figure>';
  // 有熊的纸与自己新建的纸走同一编辑器、同一复制签。标签只取纸面正文。
  const day = t('海边 · 第一天', 'Seaside · Day 1');
  const notes = {
    connect: [
      t('复制给我的 AI', 'Copy for my AI'),
      t(
        '❖请帮我连上 NotePair\n在本机找运行中的 DouBearSolo.exe 或 DouBearClient.exe。\n多开先问我。按照安装目录里的 resources/app/cli/guide.md 用熊 CLI 执行 status。只有返回 ok: true 才算连上。\n失败请说原因，先别读写手账。\n连上后，问我「今天想记点什么？」',
        '❖Help me connect to NotePair\nFind the running DouBearSolo.exe or DouBearClient.exe. If both are open, ask which to use. Follow resources/app/cli/guide.en.md in the app folder to run CLI status.\nOnly ok: true means connected. Explain any failure. Don’t read or write yet. Once connected, ask what I’d like to write.',
      ),
    ],
    list: [
      t('复制清单', 'Copy list'),
      t(
        '〓②海边的一天\n☐ 散步去看灯塔\n☐ 寄一张明信片\n☐ 赶在日落前到海边',
        '〓②A day by the sea\n☐ Walk to the lighthouse\n☐ Send a postcard\n☐ Watch the sunset',
      ),
    ],
    carry: [
      t('复制待办', 'Copy task'),
      t('〓①下次来海边\n☐ 给未来的自己寄张明信片', '〓①Next time by the sea\n☐ Send my future self a postcard'),
    ],
    recall: [
      t('复制笔记', 'Copy note'),
      t(
        '〓④想记住的事\n日落前半小时，灯塔背面最好看。',
        '〓④Worth remembering\nThe best view is behind the lighthouse half an hour before sunset.',
      ),
    ],
    daily: [
      t('复制配置问题', 'Copy setup request'),
      t(
        '〓④请教我设置每日 AI 整理\n先问我用哪一版。单机版教我填接口地址和模型名。自部署版告诉我需要请主机管理员配置什么。密钥我自己填。',
        '〓④Help me set up daily AI reviews\nAsk which edition I use. For standalone, explain the endpoint and model. For self-hosted, tell me what to ask my admin. I’ll enter my own key.',
      ),
    ],
  };
  const stationery = (name, css, paper, decoration = '') =>
    '<section class="note s-sticky ' +
    css +
    '" data-sample-note="' +
    name +
    '" style="--paper:var(--board-paper-' +
    paper +
    ')"><div class="note-scroll"><div class="draft editor" spellcheck="false" aria-readonly="true"></div></div>' +
    decoration +
    '</section>';
  const xBtn =
    '<button type="button" class="s-x" aria-label="' +
    t('收起', 'Close') +
    '" title="' +
    t('收起', 'Close') +
    '"><svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" fill="none"><path d="M5 5 19 19M19 5 5 19"/></svg></button>';
  const header =
    '<header class="brand-band s-bar"><span class="brand-mark"><span class="brand-label"><span>Notep<b>AI</b>r</span><span class="brand-name">' +
    t('有熊', 'YouBear') +
    '</span></span></span><h1 id="sample-name">' +
    caption +
    '</h1><button type="button" id="watchAgain"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5v5h5M5.3 9.8a8 8 0 1 1-.1 5"/></svg>' +
    t('重看开场', 'Replay intro') +
    '</button><div class="s-meta">' +
    t('只读 · 可复制', 'Read only · Copy what you like') +
    '</div>' +
    xBtn +
    '</header>';
  const journal = el(
    'dialog',
    'bear-book',
    header +
      '<div class="sample-scroll" tabindex="0" aria-label="' +
      caption +
      '"><article class="sample-paper">' +
      '<div class="s-brand">' +
      logo +
      make('', 'breeze') +
      '</div>' +
      make('s-a1', 'arrow-arrival') +
      '<section class="s-white s-meet"><h2><em>' +
      t('第一天，见到你真好！', 'Hello, day one!') +
      '</em></h2>' +
      '<h4>' +
      t('让你的 AI 写下第一笔', 'Write with your AI') +
      '</h4><p>' +
      t(
        '点蓝纸的绿签，粘贴给 Codex。<br>自己做同款，点便利贴「⋯」→ 添加复制签。',
        'Tap the green tab. Paste into Codex.<br>Make your own via ⋯ → Add copy tab.',
      ) +
      '</p>' +
      make('s-you', 'you-flight') +
      make('s-flash', 'spark') +
      '</section>' +
      make('s-trace', 'flight') +
      card(0, 's-plane', day) +
      make('s-water', 'ink') +
      make('s-a2', 'arrow-swoop') +
      stationery('connect', 's-connect', 5, make('s-post', 'post')) +
      make('s-a3', 'arrow-lift') +
      stationery('list', 's-todo', 1) +
      make('s-a4', 'arrow-drop') +
      card(1, 's-lamp', day) +
      make('s-a5', 'arrow-loop') +
      '<section class="s-white s-wall"><h2><em>' +
      t('纸飞机飞进照片墙了！', 'It’s on the photo wall!') +
      '</em></h2>' +
      make('s-wall-wave', 'ink') +
      shot(2) +
      '<p>' +
      t('点开日期下的抽屉，拖出那叠相纸。', 'Drag the stack of photos out of the drawer below the date.') +
      '</p><p>' +
      t('右键相纸贴标签，点「海边」找回这三张。', 'Right-click a photo to tag it. Pick Seaside to see all three.') +
      '</p></section>' +
      make('s-a6', 'arrow-curl') +
      stationery('carry', 's-carry', 3, make('s-star', 'star')) +
      '<div class="sample-tip carry-tip">' +
      t('纸角「⋯」→ 自动带到明天', 'Use ⋯ to carry the note over.') +
      '</div>' +
      card(3, 's-sun', day) +
      make('s-glow', 'sunrise') +
      stationery('recall', 's-recall', 2) +
      '<div class="sample-tip recall-tip">' +
      t('配好模型，右键一行 → 请熊搬进知识库', 'After AI setup, right-click a line to save it to the knowledge base.') +
      '</div>' +
      make('s-a7', 'arrow-fold') +
      '<section class="s-white s-recap"><h2><em>' +
      t('第二天，翻回昨天。', 'Yesterday, revisited') +
      '</em></h2>' +
      make('s-moon', 'moon') +
      '<p>' +
      t('配好模型，AI 会把昨天整理成一张卡。', 'Set up a model for daily recaps of your journal.') +
      '</p>' +
      '<div class="s-pair"><div>' +
      make('', 'day-page') +
      '<b>' +
      t('拖出月历', 'Pull the calendar') +
      '</b>' +
      t('选昨天', 'Pick yesterday') +
      '</div>' +
      make('s-shortarrow', 'arrow-pathway') +
      '<div>' +
      make('', 'day-box') +
      '<b>' +
      t('拖出整理盒', 'Pull out the box') +
      '</b>' +
      t('看整理卡', 'Read the recap') +
      '</div></div>' +
      '<img class="s-write" src="../assets/looseleaf/board-bear-writing.png" alt=""></section>' +
      make('s-a8', 'arrow-loop') +
      stationery('daily', 's-model', 4) +
      '<figure class="s-print s-contact">' +
      shot(4) +
      '<figcaption><small>' +
      pic[4][1] +
      '</small>https://github.com/BearDouDou/NotePair/issues</figcaption>' +
      make('s-twinkle', 'spark') +
      '</figure>' +
      '<button type="button" class="s-back">' +
      plane +
      '<em>' +
      t('回到我的手账', 'Back to my journal') +
      '</em></button></article></div>',
  );
  journal.id = 'you-sample';
  journal.lang = en ? 'en' : 'zh-CN';
  journal.setAttribute('aria-labelledby', 'sample-name');
  document.body.append(journal);
  const editors = [];
  function mountNotes() {
    for (const node of journal.querySelectorAll('[data-sample-note]')) {
      const key = node.dataset.sampleNote;
      const [label, text] = notes[key];
      const draft = node.querySelector('.draft');
      const initialBody = JSON.stringify({ version: 2, text, marks: { v: 1, hl: {} }, images: [] });
      const instance = createNoteEditor({
        draft,
        menu: el('div'),
        initialBody,
        initialVersion: 2,
        editable: () => false,
        save: () => {},
        relayoutGaps: () => {},
        canStar: () => false,
        allowStar: () => false,
        onStatus: () => {},
      });
      editors.push(instance);
      window.firstCopySigns.example(
        { node, id: 'sample-' + key, instance, editor: draft, scroll: draft.parentElement },
        label,
      );
      node.querySelector('.copy-sign').dataset.copyPaper = key;
    }
  }
  mountNotes();
  const zoom = el(
    'dialog',
    'storybook-view',
    xBtn +
      '<button type="button" class="s-prev">‹</button><figure><img alt=""><figcaption></figcaption></figure><button type="button" class="s-next">›</button>',
  );
  zoom.setAttribute('aria-label', t('查看相纸', 'Photo viewer'));
  zoom.querySelector('.s-prev').setAttribute('aria-label', t('上一张', 'Previous'));
  zoom.querySelector('.s-next').setAttribute('aria-label', t('下一张', 'Next'));
  document.body.append(zoom);
  const scroll = journal.querySelector('.sample-scroll');
  const bookpage = journal.querySelector('.sample-paper');
  const holdKey = (e) => {
    if (!journal.open) return;
    if (zoom.open) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        showImage(current + (e.key === 'ArrowLeft' ? -1 : 1));
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (zoom.open) zoom.close();
      else shut();
    } else if ((e.metaKey || e.ctrlKey) && ['v', 'x', 'z', 'y'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  let closing = false,
    current = 0;
  const fit = () => {
    bookpage.style.zoom = Math.min(scroll.clientWidth / 1020, 1);
  };
  function showImage(i) {
    current = (i + pic.length) % pic.length;
    const [src, description] = pic[current];
    const image = zoom.querySelector('img');
    image.src = photo(src);
    image.alt = description;
    zoom.querySelector('figcaption').textContent = description;
    if (!zoom.open) zoom.showModal();
  }
  const dir = () => {
    const a = launch.querySelector('svg').getBoundingClientRect(),
      b = journal.getBoundingClientRect();
    return (
      'translate(' +
      (a.right - 17 - b.left - b.width / 2) +
      'px,' +
      (a.top + 15 - b.top - b.height / 2) +
      'px) scale(.12) rotate(5deg)'
    );
  };
  function show() {
    if (journal.open) return;
    journal.showModal();
    fit();
    scroll.focus({ preventScroll: true });
    if (!less.matches)
      journal.animate(
        [
          { opacity: 0, transform: dir() },
          { opacity: 0.96, offset: 0.58 },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 345, easing: 'cubic-bezier(.14,.69,.24,1)' },
      );
  }
  function shut() {
    if (closing || !journal.open) return;
    closing = true;
    const finish = () => {
      journal.close();
      closing = false;
      launch.focus({ preventScroll: true });
    };
    if (less.matches) return finish();
    journal.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: dir() },
      ],
      { duration: 228, easing: 'cubic-bezier(.48,0,.7,.33)' },
    ).onfinish = finish;
  }

  journal.querySelector('#watchAgain').onclick = () => {
    if (closing) return;
    journal.close();
    play();
  };
  journal.addEventListener('cancel', (e) => {
    e.preventDefault();
    shut();
  });
  journal.onclick = (e) => {
    const picButton = e.target.closest('[data-enlarge]');
    if (picButton) showImage(Number(picButton.dataset.enlarge));
    else if (e.target.closest('.s-x,.s-back') || e.target === journal) shut();
  };
  zoom.onclick = (e) => {
    if (e.target.closest('.s-prev')) showImage(current - 1);
    else if (e.target.closest('.s-next')) showImage(current + 1);
    else if (e.target === zoom || e.target.closest('.s-x,figure')) zoom.close();
  };
  window.addEventListener('keydown', holdKey, true);
  const resize = () => {
    if (journal.open) fit();
  };
  window.addEventListener('resize', resize);
  function dispose() {
    window.removeEventListener('keydown', holdKey, true);
    window.removeEventListener('resize', resize);
    for (const editor of editors) editor.dispose();
    for (const node of [zoom, journal]) {
      for (const anim of node.getAnimations({ subtree: true })) anim.cancel();
      node.close();
      node.remove();
    }
  }
  return { show, dispose };
}
