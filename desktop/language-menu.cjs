// 所有写入都由本机菜单发起，网页只能读取界面语言。
const { create, locales } = require('../assets/looseleaf/language.js');
function languageMenu({ system, initial, save, notify, dialog }) {
  let choice = locales.includes(initial) ? initial : 'system';
  const ui = create(choice, system);
  require('./photo-words.js').registerPhotoWords(ui);
  ui.add('menu', {
    workspaceOffline: ["NotePair · 暂时连不上","NotePair · Offline"],
    workspaceHeading: ["暂时连不上 NotePair","Can’t reach NotePair"],
    workspaceHint: ["请检查网络和主机是否已启动。","Check your connection and make sure the host is running."],
    workspaceClose: ["收起信纸","Close sign-in window"],
    workspaceInvalid: ["主机地址无效，请检查配置。","The host address is invalid. Check your settings."],
    workspaceRetry: ["重新连接","Reconnect"],
    checkFace: ["（检核）换个表情（依次轮）","(Test) Next expression"],
    checkArrival: ["（检核）再来一遍出场","(Test) Replay entrance"],
    checkMode: ["检核版 · 手账用副本，收纳盒操作真实桌面","Test mode · Journal copy, boxes affect the real desktop"],
    soloCheckMode: ["单机版检核 · 空白手账，收起面板即退出","Standalone test · Empty journal. Hide Board to quit."],
    app: ['NotePair', 'NotePair'],
    trayTitle: ['NotePair · 有熊', 'NotePair · YouBear'],
    open: ['打开面板', 'Open Board'],
    hide: ['收起面板', 'Hide Board'],
    settings: ['我的 AI 和备份', 'AI and backups'],
    localUpdates: ['自动安装本机打包的新版', 'Automatically install new local builds'],
    officialUpdates: ['自动安装官方新版', 'Automatically install official updates'],
    updateSettingError: ['没能保存自动更新设置。', 'Couldn’t save the automatic update setting.'],
    host: ['更换主机', 'Change host'],
    box: ['新建桌面收纳盒', 'New desktop box'],
    restore: ['恢复桌面图标', 'Restore desktop icons'],
    quit: ['退出 NotePair', 'Quit NotePair'],
    language: ['界面语言 / Language', 'Language / 界面语言'],
    system: ['跟随系统', 'Use system language'],
    saveError: ['未能保存界面语言。', 'Could not save the interface language.'],
    startError: ['没能打开手账。检查一下安装是否完整，数据文件夹能否写入。', 'Couldn’t open your journal. Check that NotePair is installed correctly and you can write to the data folder.'],
    soloStopped: ['本机服务已停止。退出后重新打开 NotePair，本机稿会保留。', 'The local service stopped. Quit and reopen NotePair. Your local drafts will be kept.'],
  });
  const text = (id, vars) => ui.t('menu.' + id, vars);
  const error = id => dialog.showErrorBox(text('app'), text(id));
  const labels = { 'zh-CN': '简体中文', en: 'English' };
  function select(next) {
    if (choice === next) return;
    try { save(next); } catch { error('saveError'); return; }
    choice = next;
    ui.set(next);
    notify(ui.locale);
  }
  function entries() {
    return [
      { label: text('language'), submenu: ['system', ...locales].map(mode => ({
        label: labels[mode] || text('system'), type: 'radio', checked: choice === mode, click: () => select(mode),
      })) },
    ];
  }
  return { text, t: ui.t, error, entries, get locale() { return ui.locale; }, validate: ui.validate };
}
module.exports = { languageMenu };
