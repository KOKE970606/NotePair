// 来源沿用原有索引，仍能和内容标签一起筛选。来源只由本机指定。
export function isPhotoSource(tag: string): boolean {
  return /^(?:Codex|Antigravity)$/i.test(tag);
}

// 只合并整词。首项是选用的写法，保留有独立检索价值的细分词，如像素图标、像素角色。
const names = [
  ['像素画', '像素艺术', '像素插画', '像素风', '像素风格', '像素风插画'],
  ['简笔画', '简笔插画'],
  ['复古风', '复古', '复古风格'],
  ['奇幻', '奇幻风', '奇幻风格'],
  ['写实风', '写实风格'],
  ['卡通', '卡通风格', '卡通风'],
  ['可爱风', '可爱风格'],
  ['3D渲染', '三维渲染'],
  ['游戏界面', '游戏UI', '游戏 UI'],
  ['界面设计', 'UI设计稿', 'UI 设计稿', 'UI设计', 'UI 设计', '界面设计稿'],
  ['角色设计', '角色设计稿', '角色设定'],
  ['人物设计', '人物设计稿'],
  ['动作设计', '动作设计稿'],
  ['表情动作', '表情动作稿', '动作表情'],
  ['多姿态', '多姿势'],
  ['俯视图', '顶视图'],
  ['竖版', '竖幅'],
  ['配色变体', '配色版本'],
  ['花卉', '花朵'],
  ['白花', '白色花朵'],
  ['黄花', '黄色花卉'],
  ['土堆', '土壤堆'],
  ['告示牌', '公告牌'],
  ['木制告示牌', '木质告示牌'],
  ['木质边框', '木制边框'],
  ['塔楼', '塔楼建筑', '建筑塔楼'],
  ['钟楼', '钟楼建筑'],
  ['木屋', '木屋建筑'],
  ['市集摊位', '市场摊位'],
  ['商店', '店铺'],
  ['行李箱', '旅行箱'],
  ['复古行李箱', '复古旅行箱'],
  ['剑盾', '剑与盾'],
  ['卡通小鸡', '卡通雏鸡'],
  ['白布遮盖', '白布覆盖', '白色覆布'],
  ['层叠山丘', '分层山丘'],
  ['冬景', '冬季景观', '冬季风景'],
  ['黄绿色调', '绿黄色调'],
  ['Pixel art', 'Pixel illustration', 'Pixel artwork', 'Pixel style', 'Pixel-art'],
  ['Game UI', 'Game interface', 'Game user interface'],
  ['UI design', 'User interface design'],
  ['3D rendering', '3D render'],
];

const aliases = new Map<string, string>();
for (const group of names) {
  for (const name of group) aliases.set(name.toLowerCase(), group[0]);
}

export function canonicalPhotoTag(tag: string): string {
  return aliases.get(tag.toLowerCase()) ?? tag;
}

type PhotoDimension = 'usage' | 'style' | 'content' | 'project' | 'source';
// 只认显式的项目签。来源名、文件名、相邻日期和图中出现的物件都不能证明项目归属。
const project = /^(?:项目|project)\s*[:：]\s*\S/iu;
// 不能按“风”字后缀判断，披风、麦克风都是物件。
const style = [
  /^(?:像素画|简笔画|3D渲染|国风|数字绘画|漫画|暗黑|赛博朋克|铅笔素描|抽象画|水彩|素描|线稿|线描)$/iu,
  /^(?:卡通|手绘|动漫|奇幻|幻想|复古|二次元|日系|日系动画|水墨|油画|水彩|写实|极简|萌系|Q版|超现实|扁平|矢量|拼贴|线描|线稿|科幻|可爱|科技|废土|糖果|绘本)(?:插画|风格?)?$/iu,
  /^(?:数字插画|抽象水彩|灰调水彩|黑白手绘|紫调水墨|紫灰水彩|浅灰金属风|.+风格)$/u,
  /^(?:pixel art|cartoon|sketch|ink wash|flat design|watercolou?r|oil painting|3d rendering|anime|line art|chibi|realism|retro|hand[ -]drawn|vector art|fantasy|.+ style)$/i,
];
const usage = [
  /(?:素材|设计稿?|概念稿|立绘|海报|贴纸|壁纸|头像|宣传图|效果图|示意图|原型|精灵图|精灵表|分镜|贴图|渲染|概念图)$/u,
  /^(?:插画|照片|游戏界面|游戏背景|游戏美术|游戏资产插画|动画帧|动作序列|动画序列)$/u,
  /\b(?:assets?|designs?|illustrations?|photos?|storyboards?|sprites?|sprite sheets?|stickers?|posters?|wallpapers?|concept art|portraits?|mockups?|game ui|game backgrounds?)$/i,
];

export function photoDimension(tag: string): PhotoDimension {
  if (isPhotoSource(tag)) return 'source';
  if (project.test(tag)) return 'project';
  const name = canonicalPhotoTag(tag);
  if (style.some(re => re.test(name))) return 'style';
  if (usage.some(re => re.test(name))) return 'usage';
  return 'content';
}

// 主题是额外的只读检索入口，一张图可以跨主题。精确查找、贴签和摘签始终用原文。
// 中文匹配有明确含义的词，英文按单词边界匹配。避免把雪花、火花等算作植物。
const themes = {
  characters: [
    /角色|人物|火柴人|立绘|骑士|弓箭手|法师|巫师|女巫|少女|少年|忍者|战士|农夫|厨师|拳击手|男孩|女孩|乐手|鼓手|大提琴手|摄影师|哥布林|卡通群像/,
    /\b(?:characters?|people|person|knights?|archers?|wizards?|warriors?|girls?|boys?|ninjas?)\b/i,
  ],
  animals: [
    /动物|萌宠|宠物|兔子|小兔|奶牛|小牛|牦牛|^牛(?:角色|吉祥物)?$|小猪|飞猪|卡通猪|猪角色|绵羊|山羊|小羊|^羊$|小鸡|公鸡|母鸡|卡通鸡|雏鸡|小鸭|鸭子|绿头鸭/,
    /蝙蝠|蜘蛛|狐狸|猫咪|小猫|小狗|小鸟|白狼|奇幻鸟类|^(?:小|黑|白)?(?:熊|猫|狗|鹿|马|鱼|鸟|兔|猪|鸭)(?:插画|角色)?$/,
    /\b(?:animals?|pets?|rabbits?|bunn(?:y|ies)|cows?|calves|pigs?|sheep|lambs?|chicks?|chickens?|ducks?|birds?|cats?|dogs?|bears?|horses?|fox(?:es)?|wolves|wolf)\b/i,
  ],
  plants: [
    /植物|植被|植株|幼苗|嫩芽|种子|树木|松树|花树|棵树|秋树|草地|草木|草莓|灌木|枝叶|叶片|树叶|秋叶|绿叶|藤蔓|葡萄|苔藓|绿植|嫩叶|^树$/,
    /花卉|花丛|花草|花朵|花束|花环|开花|玫瑰|白花|黄花|番红花|蔬菜|菜园|盆栽|麦穗|南瓜|胡萝卜|玉米|番茄|洋葱|土豆|^花$/,
    /\b(?:plants?|flowers?|roses?|trees?|shrubs?|seedlings?|vines?|blossoms?|grass|leaves|leaf|crops?|vegetables?)\b/i,
  ],
  scenes: [
    /场景|风景|景观|山景|雪景|夜景|冬景|秋景|森林|树林|丛林|山脉|山峦|群山|远山|雪山|山丘|湖泊|海边|冰海|冰洞|沙漠|荒漠|洞穴|地牢|街景|庭院|游戏背景|游戏地图|山水|室内插画|浴室|走廊/,
    /\b(?:scenes?|scenery|landscapes?|forests?|mountains?|deserts?|seascapes?|caves?|game backgrounds?)\b/i,
  ],
  buildings: [
    /建筑|木屋|房屋|塔楼|钟楼|石塔|房子|门廊|谷仓|门面|拱门|围栏|栅栏|石墙|桥梁|摊位|商店|店铺|招牌|路灯|水井|木门|屋顶|石门|石板路|平台建筑/,
    /\b(?:buildings?|houses?|cabins?|architecture|barns?|towers?|bridges?|fences?|shops?|castles?)\b/i,
  ],
  props: [
    /道具|宝箱|行李箱|木箱|皮箱|木桶|灯笼|工具|乐器|武器|剑盾|法杖|魔杖|弓箭$|匕首|设备|配件|家具|耳机|闹钟|杯子|长凳|告示牌|公告牌|木牌/,
    /书籍|笔记本|相机|三脚架|种植箱|旗帜|积木|火把|木槽|手形雕塑|体重秤|托盘|绷带$|地球仪|门把手|^披风$|^麦克风$/,
    /\b(?:objects?|props?|items?|tools?|weapons?|luggage|suitcases?|treasure chests?|lanterns?|furniture|equipment)\b/i,
  ],
  transport: [
    /火车|列车(?!长)|机车|车辆|交通工具|汽车|载具|车厢|车轮|铁轨|铁道|飞机|轮船/,
    /\b(?:trains?|locomotives?|railways?|vehicles?|cars?|trucks?|ships?|airplanes?)\b/i,
  ],
  interface: [/界面|图标|面板|按钮|控件|菜单设计|装备栏|游戏UI|UI设计/i, /\b(?:ui|icons?|buttons?|interfaces?|panels?|widgets?)\b/i],
  effects: [/特效|光效|粒子|光影|晕染|爆炸|火焰/, /\b(?:effects?|vfx|particles?|explosions?|lighting|flames?)\b/i],
  decor: [/装饰|边框|相框|画框|花边|纹样|花饰/, /\b(?:decorations?|decor|ornaments?|borders?|frames?|patterns?)\b/i],
};
const rules = Object.entries(themes);
export const PHOTO_TOPICS: readonly string[] = Object.keys(themes);

export function photoTopics(tags: readonly string[]): string[] {
  const labels = tags.filter(tag => !isPhotoSource(tag) && !project.test(tag));
  return rules.filter(([, patterns]) => patterns.some(re => labels.some(tag => re.test(tag)))).map(([id]) => id);
}
