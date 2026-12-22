// 无预加载、无文件权限的离屏纸张。只接收主进程核对过的本板素材，不打开面板或改变当前滚动位置。
const viewport = document.body, floatId = null, state = { detached: [] };
const STAR_KEY = /^[a-z0-9]{4,16}$/;
const isHistory = () => true;
const picturesForPrint = new Map(), designsForPrint = new Map();
const api = { sticker: async ({ art }) => ({ ok: designsForPrint.has(art), url: designsForPrint.get(art) }) };
const putPicture = (type, id, url) => {
  (type === 'image' ? picturesForPrint : designsForPrint).set(id, url);
};
const paper = document.getElementById('paper');
async function preparePrint(item, locale) {
  NotePair.set(locale);
  const sheet = JSON.parse(item.body);
  const sample = sheet.shapes.map(s => s.text || '').join('') + sheet.edges.map(e => e.label || '').join('') + 'Aa中文';
  await Promise.all(['Excalifont', 'Xiaolai', 'Yozai', 'LXGW WenKai Lite', 'LXGW Marker Gothic']
    .map(font => document.fonts.load('18px "' + font + '"', sample)));
  const svg = mountSketchEditor(paper, item, true, picturesForPrint);
  svg.querySelectorAll('.doodle-add').forEach(el => el.remove());
  paper.replaceChildren(svg);
  // 贴纸的图片地址异步生成。缺图就终止，避免把缺图占位符写成成品。
  await new Promise(resolve => requestAnimationFrame(resolve));
  const images = [...svg.querySelectorAll('image')];
  if (images.length !== sheet.shapes.filter(s => s.kind === 'image' || s.kind === 'sticker').length)
    throw Error('图片未就绪');
  await Promise.all(images.map(async el => {
    const href = el.getAttribute('href');
    if (!href) throw Error('贴纸未就绪');
    const img = new Image();
    img.src = href;
    await img.decode();
  }));
  await document.fonts.ready;
  return devicePixelRatio;
}
// 右侧裁切区的小色块随纸张位置一起提交，主进程据此辨认异步到达的帧。
const marker = document.body.appendChild(document.createElement('div'));
function drawStrip(width, height, scale, y, rgb) {
  const svg = paper.firstElementChild;
  svg.style.width = width / devicePixelRatio + 'px';
  svg.style.height = height / devicePixelRatio + 'px';
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('viewBox', [0, y / scale, width / scale, height / scale].join(' '));
  Object.assign(marker.style, { position: 'absolute', left: width / devicePixelRatio + 'px',
    top: '0', width: '8px', height: '8px', background: 'rgb(' + rgb.join(',') + ')' });
}
