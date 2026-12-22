// 桌面端换图后运行 node manual/sync.cjs。不启动应用，只取用首页、图标和手感参数。
// 保留离线副本，让用户双击 HTML 就能翻阅，无需服务或文件访问权限。
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../desktop', file), 'utf8').replaceAll('\r', '');
const html = read('town.html');
const drinks = read('town-drinks.js');
const sheets = read('town-sheets.js');
function take(source, pattern) {
  const result = source.match(pattern);
  if (!result) throw Error('手册插图来源变动，请检查 ' + pattern);
  return result[1].replace(/\s+/g, ' ').trim();
}
const button = id => take(html, new RegExp('<button [^>]*id="' + id + '"[^>]*>(.*?)</button>', 's'));
const finger = take(sheets, /const fingerArt = .*?=> (.*?)\s+\+ \(sheen/s)
  .replace(/[`'] \+ [`']/g, '').replaceAll('`','')
  .replaceAll('${skin}', '#f7dcc4').replaceAll('${nail}', '#fdf0e4').replaceAll('${cuff}', '#b9cdec');
const art = {
  keys: take(sheets, /const sheetIcon = .*?(<svg .*?<\/svg>)/s)
    .replace(/[`'] \+ '/g,'').replace('${art}',finger),
  bottle: take(drinks, /const BOTTLE_PATH = '([^']+)'/),
  paws: take(drinks, /const PAWS = '([^']+)'/),
  calendar: button('kitCalendar').replace('</text>', '21</text>'),
  drawer: button('drawerPull'),
  sticker: take(read('town-stickers.js'), /const icon = .(<svg.*?<\/svg>)/s),
  tray: take(read('town.js'), /trayBasket: .(<g .*?<\/g>)/s),
  header: take(html, /(<header .*?<\/header>)/s)
    .replace(/<!--.*?-->/g, '').replace(/<button id="updateParcel".*?<\/button>/, '')
    .replace(' hidden>', '>').replace('day-num">', 'day-num">21')
    .replace('day-month">', 'day-month">12 月').replace('day-week">', 'day-week" data-day="1">星期一'),
  kit: take(html, /(<aside id="kit".*?<\/aside>)/s)
    .replace(/<button [^>]*id="kitBox".*?<\/button> <\/aside>/, '</aside>')
    .replace(' hidden ', ' ').replace('src="assets/', 'src="../desktop/assets/'),
  distance: JSON.parse(read('feel.json')).pull.popDistance,
};
art.kit = art.kit.replace(button('kitCalendar'), art.calendar)
  .replace(/(<button [^>]*id="kitSticker".*?>)<\/button>/, '$1' + art.sticker + '</button>');
fs.writeFileSync(path.join(__dirname, 'art.js'),
  '// 从桌面端同步的插图，修改来源后运行 node manual/sync.cjs。\nconst art = ' + JSON.stringify(art, null, 2) + ';\n');
