// 所有写入都由本机菜单发起，网页只能读取界面语言。
const { create, locales } = require('../assets/looseleaf/language.js');
function languageMenu({ system, initial, save, notify, dialog }) {
  let choice = locales.includes(initial) ? initial : 'system';
  const ui = create(choice, system);
  require('./photo-words.js').registerPhotoWords(ui);
  ui.add('menu', {
    app: ['NotePair', 'NotePair'],
    trayTitle: ['NotePair · 有熊', 'NotePair · YouBear'],
    open: ['打开面板', 'Open Board'],
    hide: ['收起面板', 'Hide Board'],
    settings: ['我的 AI 和备份', 'AI and backups'],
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
