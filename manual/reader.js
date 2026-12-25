'use strict';

const book = document.getElementById('book');
const statusLine = document.getElementById('status');
const get = selector => book.querySelector(selector);
const img = (path, cls = '') => `<img class="${cls}" src="../${path}" draggable="false" alt="">`;
const doodle = (name, cls) => img('assets/looseleaf/doodle/' + name + '.png', cls);
const pet = img('desktop/assets/pet.png');
const sample = '下班路上，买一束小雏菊。';
const greeting = '先读这份白皮书。以后我说「熊 CLI」，就用我正在运行的手账熊。只处理我指定的内容。';
const request = '帮我在今天的手账上贴张便利贴，写上「下午三点，跨年海报对稿」。';
const guidePath = 'resources/app/cli/guide.md';
const titles = ['封面', '目录', '认识小熊', '抽一张纸', '写下第一句', '打开手账', '今天的手账', '接入自己的 AI', '和 Codex 打个招呼', '让它记一笔', '初次见面'];
let page = 0;
let note = '';
let offset = null;
let clickTimer;
let replyTimer;
let touchStart;
let drag;
let replying = false;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const flip = (n, title, cls = '') => `<button class="${cls}" data-page="${n}">${title}</button>`;
const next = label => flip(page + 1, label, 'tape');
const cover = () => `
  <section class="cover">
    <div class="cover-copy">
      <div class="signature">DouBear</div>
      <h1>手账熊</h1>
      <div class="subtitle"><span>使用手册</span></div>
      <p>随手写一笔，<br>也可以让你的 AI 来写。</p>
    </div>
    <button class="picture" data-page="2" aria-label="从初次见面开始">
      <span class="sky">${doodle('sun-1','sun')}${doodle('bear-sitting','sitting')}${doodle('tulip','flower')}</span>
      <span class="caption">你随手记，我慢慢理。</span>
    </button>
    <footer>${flip(1,'场景目录','link')}<i></i><button data-index class="link">图标索引</button>
      ${flip(1,'翻开','turn')}</footer>
  </section>`;

const mug = `<svg viewBox="0 0 36 40" class="mug"><g transform="translate(6.6 .8) scale(.92)">
  <path fill="#fffdfa" d="${art.bottle}"/><path fill="#a4dbf2" style="clip-path:inset(40% 0 0)" d="${art.bottle}"/>
  <path stroke="#6f5a43" fill="none" stroke-width="1.65" d="${art.bottle}"/></g>${art.paws}</svg>`;
const icons = {
  pet, paper: '<span class="pad"></span>', home: doodle('bear-sitting'), ai: doodle('bear-pencil'),
  photo: img('desktop/photo-camera.svg'), water: mug, sketch: img('desktop/assets/sketch-icon.png'),
  box: `<svg viewBox="0 0 24 24">${art.tray}</svg>`, kb: img('desktop/kb-lens.svg'),
  keys: art.keys, calendar: art.calendar, sticker: art.sticker,
};
const scenes = [
  ['见面', '初次见面', 2],
  ['早上', '把昨天没做完的，带到今天', 'paper'],
  ['上午', '给海报找两张参考图', 'photo'],
  ['午后', '两杯水，还有一杯拿铁', 'water'],
  ['会后', '把刚才的讨论画下来', 'sketch'],
  ['等回信', '开个工，怎么得翻两个盒子？', 'box'],
  ['改稿', '再试一版，有没有别的想法？', 'kb'],
  ['傍晚', '今天到底敲了多少下？', 'keys'],
  ['睡前', '明天接着来', 'calendar'],
];
const tools = [
  ['pet', '桌面小熊', 2], ['paper', '抽便利贴', 3], ['home', '打开手账', 5], ['ai', '接入 AI', 7],
  ['photo', '照片墙', '从小抽屉拖出那叠相纸。按日、月、年翻照片，也能按标签找。'],
  ['water', '喝水', '点一下抱着水瓶的小爪子，记一瓶水。点喝过的那瓶，能看当时的时间。'],
  ['sketch', '涂鸦板', '从右上角拖出涂鸦板，把便利贴、照片和手绘放在一起。'],
  ['sticker', '贴纸', '从文具栏拖出笑脸，点开它，换一张喜欢的贴纸。'],
  ['box', '收纳盒', '从小抽屉把收纳盒拖到桌面。把常一起用的工具拖进同一个盒子。'],
  ['kb', '知识库', '给想留下的内容打星。从小抽屉拖出带星星的书，就能翻回当时的原文。'],
  ['keys', '输入计数', '熊脚下是今天的键盘和鼠标总次数。从小抽屉拖出键鼠统计纸，能看这个月。'],
  ['calendar', '月历', '从右上角抽出月历，选一天，翻回当时的手账。'],
];
const describe = (id, fromScene = false) => {
  const [, label, tip] = tools.find(item => item[0] === id);
  const aside = get('.tip');
  aside.innerHTML = typeof tip === 'number'
    ? `${flip(tip, '试一试 · ' + label, 'link')}`
    : `<b>${label}</b>　${tip}`;
  get('.index .chosen')?.classList.remove('chosen');
  get('[data-tool="' + id + '"]').classList.add('chosen');
  if (fromScene && matchMedia('(max-width: 740px)').matches) aside.scrollIntoView({block:'nearest'});
};
function contents() {
  return `<section class="contents">
    <div class="scenes">
      <h1><span>指挥 AI</span> 跟着一天走</h1>
      <ol>${scenes.map(([when, label, dest], i) => `<li>
        <button ${i ? 'data-preview="' + dest + '"' : 'data-page="2"'}><small>${when}</small>
        <span>${label}</span>${i ? '' : '<em>开始</em>'}</button></li>`).join('')}</ol>
    </div>
    <div class="index" id="icons">
      <h1><span>自己动手</span> 按图标找</h1>
      <div class="grid">${tools.map(([id,label,tip]) => `<button data-tool="${id}" ${typeof tip === 'number' ? 'data-page="'+tip+'"' : ''}>
        <span class="icon">${icons[id]}</span>${label}</button>`).join('')}</div>
      <div class="tip" aria-live="polite">${doodle('daisy')}<span>这次先翻「初次见面」。<br>第一排可以动手试，其他图标先看小提示。</span></div>
    </div>
  </section>`;
}

// 桌面端原有的手账样式在独立文档里绘制。只装入静态图案，不接应用脚本或数据。
function town() {
  const water = `<div class="note is-drink is-water" style="top:131px;left:70px;--drink:#bce2f6;--drink-paper:#e1f2fb">
    <div class="drink-face"><div class="drink-row">${('<span class="bottle"><svg viewBox="0 0 25 40"><path class="b-line" d="'+art.bottle+'"/></svg></span>').repeat(10)}</div>
    <button class="sip">${mug}</button></div></div>`;
  const shell = get('iframe');
  shell.srcdoc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    ${['desktop/town.css','assets/looseleaf/theme.css','desktop/town-stickers.css','desktop/town-sketch.css'].map(f=>'<link rel="stylesheet" href="../'+f+'">').join('')}
    <style>:root{--cur-pinch-open:default}
    body.town,.note:not(.photo),#kitPad i {--ll-note-fiber:url("${new URL('../assets/looseleaf/note-fiber.svg',location.href)}");--ll-paper-grain:url("${new URL('../assets/looseleaf/paper-grain.svg',location.href)}")}
    body.town{--kit-tape:#b4d5eb;background-image:var(--ll-paper-grain)}
    .stamp{font:26px var(--ll-reading-font);opacity:.42}
    .stamp:empty:after{content:"◌"} #dayWeather:empty:after{content:"☼"}
    .props{position:absolute;bottom:4%;right:4%;display:flex;align-items:flex-end;gap:21px}
    .props img{width:34px}.props img:last-child{width:78px}
    </style></head>
    <body class="town" data-looseleaf="board" inert>${art.header}
    <section id="townScene"><div id="drawer" class="drawer"><button id="drawerPull">${art.drawer}</button></div></section>
    ${art.kit}${water}<div class="props">${doodle('tulip')}${doodle('sun-1')}${doodle('bear-sitting')}</div></body></html>`;
}
const board = () => `<div class="town">
  <iframe title="12 月 21 日的示例手账" tabindex="-1" sandbox="allow-same-origin"></iframe>
  <div class="sticky mine"></div>
  <div class="sticky theirs" hidden><b>跨年海报对稿</b><span>下午三点</span></div></div>`;
const pocket = () => `<button class="pocket" aria-label="向外拖出便利贴，或点一下看示范"><span></span></button>`;
const desktop = () => `<div class="desktop">
  <div class="bear"><button class="body" aria-label="桌面小熊">${pet}<span class="count">126</span></button>${page===3?pocket():''}</div>
  ${page===4?`<div class="sticky floating"><div class="bar"><span>□　⋯</span>
    <button data-page="5" title="收回手账" aria-label="收回手账">${doodle('stamp-bear')}</button></div>
    <textarea placeholder="想到什么，写在这里…" maxlength="48" aria-label="试写一张便利贴"></textarea></div>`:''}
</div>`;
const steps = [
  ['pet','点一下小熊','口袋里，藏着一叠便利贴。','按住小熊拖一拖，还能给它挪个窝。','看看口袋'],
  ['paper','抽一张出来','按住口袋里的小黄纸，往外拉。','拉远一点，松手。','看抽纸示范'],
  ['paper','想到什么就写吧','在黄纸上试写一句。写完，点纸角的 <i>'+doodle('stamp-bear')+'</i> 收回手账。','只在手册里试写。也可以用这句。','收回手账'],
  ['home','双击小熊','刚才那张纸去哪儿了？<br>打开手账看看。','收起来的便利贴，都留在写下它的那一天。','打开手账'],
  ['calendar','在今天这一页',note ? '刚才的字还在。' : '收回的便利贴，会留在这一天。','还有件事想记下来？<br>这次，试试让平常聊天的 AI 来写。','让 AI 记一笔'],
];
function directions() {
  const [id,title,body,aside,action] = steps[page-2];
  return `<aside class="instructions"><div class="icon">${icons[id]}</div><h2>${title}</h2><p>${body}</p>
    <p class="aside">${aside}</p>
    ${page===4?`<button class="sample" data-sample>${sample}</button>`:''}
    <div class="action">${page === 3 ? '<button class="tape" data-demo>看抽纸示范</button>' : next(action)}</div></aside>`;
}

function connect() {
  return `<aside class="instructions setup">
    <h2>第一次，怎么开口？</h2>
    <p>打开手账熊，把安装目录里的这份白皮书交给 Codex。</p>
    <code>${guidePath}</code>
    <blockquote>${greeting}</blockquote>
    <button class="link copy" data-copy>复制这句话</button>
    <details><summary>要另买 API 吗？</summary>
      <p>用自己的 AI 操作熊，无需在熊里另配模型。熊自己的每日整理和知识库另有模型设置，可选本地模型或云服务，费用看服务商。</p>
    </details>
    <div class="action">${next('看对话示范')}</div>
  </aside>`;
}
const exchanges = [
  [`<span class="file">guide.md</span>${greeting}`, '读好了。熊也在，想记点什么？'],
  [request, '贴好了，就在那张黄纸旁边。'],
];
const bubble = (row, answer) => `<div class="bubble">${row[0]}</div>${answer?'<div class="reply">'+row[1]+'</div>':''}`;
function chat() {
  return `<aside class="chat">
    <div class="chat-title"><strong>Codex</strong> 初次见面 <small>对话示例</small></div>
    <div class="thread" aria-live="polite">${exchanges.slice(0,page-8).map(row=>bubble(row,true)).join('')}</div>
    ${page<10?`<button class="compose" data-send aria-label="模拟发送这句话"><span>${exchanges[page-8][0]}</span><b>发送</b></button>`
      :`<div class="end">${flip(2,'再试一次','link')}${flip(1,'回目录','tape')}</div>`}
  </aside>`;
}
function lesson() {
  return `<section class="lesson">
    <div class="stage">${page<6?desktop():board()}</div>
    ${page<7?directions():page===7?connect():chat()}
    ${page===7?'<small class="privacy">只交给你信任、能在本机读文件和运行命令的 AI。读到的内容会进入它的对话。</small>':''}
  </section>`;
}
function controls() {
  return `<header>${flip(page===1?0:1, doodle('stamp-bear')+(page===1?'封面':'目录'),'back')}
    <span>${page===1?'目录':'初次见面'}</span>${page>1?'<button class="reset" data-reset>重新开始</button>':''}</header>
    <footer>${flip(page-1,'上一页','link')}<span class="page-no">${page===1?'':'0'+(page-1)+'　/　09'}</span>
    ${page>=8&&page<10?'<button data-send class="turn">发送并继续</button>':flip(page===10?1:page+1,page===1?'初次见面':page===10?'目录':'下一页','turn')}</footer>`;
}
function fit() {
  const frame = get('iframe');
  if (!frame) return;
  const {clientWidth:width,clientHeight:height} = frame.parentElement;
  const scale = Math.min(width/810, height/520);
  if (!scale) return;
  frame.style.cssText = `width:${width/scale}px;height:${height/scale}px;transform:scale(${scale})`;
}
const resize = new ResizeObserver(fit);
function show(dest, direction) {
  const before = page;
  const oldBear = get('.bear')?.getBoundingClientRect();
  clearTimeout(clickTimer);
  clearTimeout(replyTimer);
  drag = null;
  replying = false;
  resize.disconnect();
  page = dest;
  const animate = direction ?? (before !== page && (page <= 2 || before < 2 || page === 7 || page === 8));
  lastTap=0;
  const cls = animate ? (before>page?'backward':'forward') : '';
  const html = page===0 ? cover() : page===1 ? contents() : lesson();
  book.innerHTML = `<article tabindex="-1" class="sheet p${page} ${cls}">${page===0?'':controls()}${html}</article>`;
  statusLine.textContent = titles[page];
  if (page>=6) {
    town();
    fit();
    resize.observe(get('.town'));
    get('.mine').textContent = note || sample;
    get('.theirs').hidden = page!==10;
  }
  if (page>=2 && page<=5) {
    if (offset && page!==4) position(get('.bear'), ...offset);
    if (page===4) get('textarea').value = note;
    if (oldBear && !reduced.matches && (page===4 || before===4)) {
      const bear = get('.bear');
      const end = bear.getBoundingClientRect();
      const dx = oldBear.x-end.x+(oldBear.width-end.width)/2;
      const dy = oldBear.y-end.y+(oldBear.height-end.height)/2;
      bear.animate([{transform:`translate(${dx}px,${dy}px) scale(${oldBear.width/end.width})`},{transform:'none'}],
        {duration:340,easing:'cubic-bezier(.2,.9,.23,1.08)'});
    }
  }
  if (page>=8) bottom();
  if (document.activeElement===document.body) get('article').focus({preventScroll:true});
  window.scrollTo(0,0);
}
function bottom() {
  const thread = get('.thread');
  thread.scrollTop = thread.scrollHeight;
}
function send() {
  if (replying || page<8 || page>9) return;
  replying = true;
  const row = exchanges[page-8];
  get('.compose').disabled = true;
  get('.compose').textContent = '…';
  get('.thread').insertAdjacentHTML('beforeend', bubble(row,false));
  bottom();
  replyTimer = setTimeout(() => {
    get('article').classList.replace('p'+page,'p'+(page+1));
    page++;
    if (page===10) get('.theirs').hidden = false;
    const pane = get('.chat');
    pane.outerHTML = chat();
    get('header').remove();
    get('footer').remove();
    get('article').insertAdjacentHTML('afterbegin', controls());
    bottom();
    statusLine.textContent = row[1];
    replying = false;
  }, reduced.matches ? 0 : 480);
}
function position(node, x, y) {
  const stage = get('.desktop');
  const edge = (size, len) => Math.min(.5, len/size/2);
  const clamp = (n, min) => Math.max(min, Math.min(1-min,n));
  node.style.left = clamp(x, edge(stage.clientWidth,node.offsetWidth))*100+'%';
  node.style.top = clamp(y, edge(stage.clientHeight,node.offsetHeight))*100+'%';
}
function pull(x,y) {
  const start = get('.pocket span').getBoundingClientRect();
  const bounds = get('.desktop').getBoundingClientRect();
  show(4,false);
  const paper = get('.floating');
  if (x!=null) position(paper,(x-bounds.x)/bounds.width,(y-bounds.y)/bounds.height);
  const end = paper.getBoundingClientRect();
  if (!reduced.matches) {
    const dx = start.x+start.width/2-end.x-end.width/2;
    const dy = start.y+start.height/2-end.y-end.height/2;
    paper.animate([{transform:`translate(${dx}px,${dy}px) scale(.15) rotate(-6deg)`},{transform:'none'}],
      {duration:360,easing:'cubic-bezier(.2,.86,.34,1.18)'});
  }
  if (x!=null) get('textarea').focus({preventScroll:true});
}
function save() {
  if (!note.trim()) note = sample;
  const paper = get('.floating');
  const bear = get('.bear');
  if (reduced.matches) {offset=null;return show(5);}
  if (paper.dataset.saving) return;
  paper.dataset.saving = 'true';
  const dx = bear.offsetLeft-paper.offsetLeft, dy = bear.offsetTop-paper.offsetTop;
  paper.animate([{transform:'none'},{transform:`translate(${dx}px,${dy}px) scale(.08) rotate(5deg)`,opacity:0}],
    {duration:300,fill:'forwards',easing:'ease-in'}).onfinish = () => {
    if (paper.isConnected) {offset = null;show(5);}
  };
}
function advance() {
  if (page===3) return pull();
  if (page===4) return save();
  if (page===8 || page===9) return send();
  show(page===10?1:page+1);
}

book.addEventListener('input', e => {
  if (e.target.matches('textarea')) note = e.target.value;
});
book.addEventListener('click', async e => {
  const button = e.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.page!==undefined) return Number(data.page)===page+1?advance():show(Number(data.page));
  if ('index' in data) {
    show(1);
    get('.grid button').focus();
    return;
  }
  if ('reset' in data) {note='';offset=null;show(2);return;}
  if ('tool' in data || 'preview' in data) return describe(data.tool || data.preview, !!data.preview);
  if ('sample' in data) {get('textarea').value=note=sample;get('textarea').focus();return;}
  if ('demo' in data) return pull();
  if ('send' in data) return send();
  if ('copy' in data) {
    try {
      await navigator.clipboard.writeText(greeting);
      button.textContent='已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(get('blockquote'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      button.textContent='已选中，按 Ctrl+C 复制';
    }
  }
  if (!e.detail && button.matches('.pocket,.body')) {
    if (page===3) pull(); else if (page===2 || page===5) advance();
  }
});

book.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button!==0) return;
  const target = e.target.closest('.body,.pocket');
  if (!target || page===4) {
    if (!e.target.closest('button,textarea,details,.desktop,.chat,blockquote')) touchStart=[e.clientX,e.clientY];
    return;
  }
  e.preventDefault();
  target.setPointerCapture(e.pointerId);
  const bear = get('.bear');
  const rect = get('.desktop').getBoundingClientRect();
  drag = {id:e.pointerId,x:e.clientX,y:e.clientY,bx:bear.offsetLeft,by:bear.offsetTop,rect,paper:target.matches('.pocket'),moved:false};
  clearTimeout(clickTimer);
});
book.addEventListener('pointermove', e => {
  if (drag?.id!==e.pointerId) return;
  const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
  const len=Math.hypot(dx,dy);
  if (len<5 && !drag.moved) return;
  drag.moved = true;
  const bear = get('.bear');
  if (drag.paper) {
    const tension = Math.min(len/art.distance,1);
    const paper = get('.pocket span');
    paper.style.transform = `translate(${dx*.76}px,${dy*.76}px) scale(${1+tension*1.35}) rotate(${dx<0?-5:5}deg)`;
    if (!reduced.matches) get('.body').style.transform = `rotate(${Math.sign(dx)*tension*7}deg) scaleY(${1+tension*.07})`;
  } else {
    position(bear,(drag.bx+dx)/drag.rect.width,(drag.by+dy)/drag.rect.height);
    offset=[bear.offsetLeft/drag.rect.width,bear.offsetTop/drag.rect.height];
  }
});
let lastTap=0;
book.addEventListener('pointerup', e => {
  if (touchStart) {
    const [x,y]=touchStart;
    touchStart=null;
    if (Math.abs(e.clientX-x)>80 && Math.abs(e.clientY-y)<46) {
      if (e.clientX<x) advance(); else if (page) show(page-1);
    }
  }
  if (drag?.id!==e.pointerId) return;
  const gesture=drag;
  drag=null;
  const distance=Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y);
  if (gesture.paper) {
    if (distance>=Math.min(art.distance,gesture.rect.width*.16)) return pull(e.clientX,e.clientY);
    if (!gesture.moved && distance<5) return pull();
    get('.pocket span').style.transform='';
    get('.body').style.transform='';
    return;
  }
  if (gesture.moved) return;
  const now=performance.now();
  if (lastTap && now-lastTap<360) {
    lastTap=0;
    show(6);
  } else {
    lastTap=now;
    if (page===2) clickTimer=setTimeout(()=>show(3),365);
    if (page===5 && !reduced.matches) get('.body').animate([{scale:1},{scale:.94},{scale:1}],220);
  }
});
book.addEventListener('pointercancel', () => {
  if (drag) show(page,false);
  touchStart=null;
});
document.addEventListener('keydown', e => {
  if (e.target.matches('textarea') || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
  if (e.key==='ArrowRight') advance();
  else if (e.key==='ArrowLeft' && page) show(page-1);
  else if (e.key==='Escape' && page) show(page===1?0:1);
  else return;
  e.preventDefault();
});
show(0,false);
