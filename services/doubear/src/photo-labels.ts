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
