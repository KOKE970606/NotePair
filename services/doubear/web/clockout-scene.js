// 在当前小镇坐标内表演；服务确认归档成功之后才把卡片送进仓库。
const POSES = {
  pencil: {file:'bear-pencil.png', box:[401,355,887,916]},
  carry: {file:'bear-carry-card.png', box:[417,325,870,938]},
};
const ROUTE = [
  {left:'56.5%',top:'91%',offset:0},
  {left:'52%',top:'76%',offset:.23},
  {left:'43%',top:'67%',offset:.46},
  {left:'33%',top:'60%',offset:.70},
  {left:'23%',top:'53%',offset:1},
];

export function createClockoutScene(app) {
  const scene = app.els.scene;
  const actor = scene.querySelector('.scene__actor');
  const sprite = scene.querySelector('.scene__sprite');
  const picture = scene.querySelector('.scene__bear');
  const caption = scene.querySelector('.scene__text');
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  let animation = null;
  let started = 0;
  function pose(name) {
    const {file,box:[left,top,right,bottom]} = POSES[name];
    const width=right-left, height=bottom-top;
    sprite.style.aspectRatio = `${width}/${height}`;
    picture.style.width = `${1254/width*100}%`;
    picture.style.height = `${1254/height*100}%`;
    picture.style.left = `${-left/width*100}%`;
    picture.style.top = `${-top/height*100}%`;
    picture.src = `/assets/art/town-v1/${file}`;
  }
  function stage(value, text) {
    document.body.dataset.clockout = value;
    caption.textContent = text;
  }
  function begin() {
    started=Date.now();
    animation?.cancel();
    actor.style.left='56.5%'; actor.style.top='91%'; actor.style.opacity='1';
    pose('pencil');
    stage('sorting','把今天的记录理一理…');
    document.body.classList.add('is-clockout-waiting');
    scene.hidden=false;
  }
  async function deliver() {
    // 快请求也留出辨认整理动作的时间；慢请求只整理，不提前入库。
    await sleep(Math.max(0,900-(Date.now()-started)));
    pose('carry');
    try { await picture.decode(); } catch { /* 保留已缓存图片 */ }
    stage('carrying','把今天收好，送进仓库');
    const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    animation=actor.animate(ROUTE, {duration:reduceMotion?240:2800,easing:'linear',fill:'forwards'});
    try { await animation.finished; } catch { return; }
    actor.style.left='23%'; actor.style.top='53%';
    animation.cancel();
    stage('arriving','今天收好了');
    animation=actor.animate([
      {opacity:1,transform:'translate(-50%, -100%) scale(1)'},
      {opacity:0,transform:'translate(-50%, -100%) scale(.55)'},
    ],{duration:reduceMotion?120:550,easing:'ease-in',fill:'forwards'});
    try { await animation.finished; } catch { return; }
  }
  function end() {
    animation?.cancel(); animation=null;
    scene.hidden=true;
    document.body.classList.remove('is-clockout-waiting');
    delete document.body.dataset.clockout;
  }
  return {begin,deliver,end};
}
