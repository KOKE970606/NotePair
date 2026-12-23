// 只登记界面文字。默认名仅在创建或主动清空时取用，已存的盒名不参与翻译。
(() => {
  const groups = {
    drawerPull: {
      title: ['NotePair · 动画层', 'NotePair · Animation layer'],
      tension: ['拉出来…', 'Pull out…'],
      box: ['松手展开「{name}」', 'Release to place “{name}”'],
      kb: ['松手打开知识库', 'Release to open the knowledge base'],
      photos: ['松手打开照片墙', 'Release to open Photo Wall'],
    },
    tray: {
      stage: ['NotePair · 桌面舞台', 'NotePair · Desktop stage'],
      window: ['NotePair · 桌面收纳盒', 'NotePair · Desktop boxes'],
      crest: ['双击修改名称、颜色与主题图标', 'Double-click to change the box name, color or icon'],
      edit: ['美化主题名、柔和玻璃色与主题大图标', 'Change the box name, color or icon'],
      tear: ['解除盒子', 'Remove box'],
      confirm: ['再点一下啵开 ✕', 'Click again to pop ✕'],
      confirmLabel: ['解除盒子，保留桌面项目', 'Remove the box and keep the desktop items'],
      resize: ['按图标整数格拉伸', 'Drag to resize by whole rows and columns'],
      grid: ['{cols} × {rows}', '{cols} × {rows}'],
      minOne: ['至少需 {count} 格', 'At least {count} slot'],
      minMany: ['至少需 {count} 格', 'At least {count} slots'],
      empty: ['把桌面图标拖进来', 'Drag desktop icons here'],
      name: ['给小盒起个名…', 'Name this box…'],
      blank: ['收纳盒', 'Box'],
      put: ['没能放进盒子，再试一次。', 'Couldn’t put the item in the box. Try again.'],
      remove: ['没能移出盒子，再试一次。', 'Couldn’t take the item out of the box. Try again.'],
      drop: ['拖入未完成，核对桌面后再试。', 'Couldn’t finish the drop. Check the desktop before trying again.'],
      dragUnavailable: ['没能确认落点，图标留在原处。请稍后再试。', 'Couldn’t confirm where you dropped the item. It stayed in place. Try again.'],
      dragTooQuick: ['文件还没交给目标窗口。请拖到窗口内稍停再松手。', 'The file didn’t reach the app. Pause over the window before releasing.'],
      dragRefused: ['目标窗口没有确认接收，请先检查输入框。', 'Check the input box. The app didn’t confirm the drop.'],
      dissolve: ['没能解除盒子，再试一次。', 'Couldn’t remove the box. Try again.'],
      pasteEmpty: ['先复制文件、文件夹或快捷方式。', 'Copy a file, folder or shortcut first.'],
      pasteBusy: ['上一次粘贴还没完成。', 'The last paste is still in progress.'],
      pasteMissing: ['再点一下要粘贴的收纳盒。', 'Click the box you want to paste into again.'],
      pasteClipboard: ['没能读到剪贴板，再试一次。', 'Couldn’t read the clipboard. Try again.'],
      pasteUnfiled: ['副本已在桌面上，没能放进盒子。', 'Copies are on the desktop but couldn’t be added to the box.'],
      pasteCopy: ['没有复制完成，检查桌面和磁盘空间。', 'Couldn’t finish copying. Check the desktop and free disk space.'],
      pasteOne: ['{count} 项未能完整收进盒子，检查一下桌面。', '{count} item couldn’t be added in full. Check the desktop.'],
      pasteMany: ['{count} 项未能完整收进盒子，检查一下桌面。', '{count} items couldn’t be added in full. Check the desktop.'],
      paste: ['粘贴未完成，检查一下桌面。', 'Couldn’t finish pasting. Check the desktop.'],
      selection: ['只可复制桌面文件、文件夹和快捷方式，先取消选择系统图标。', 'Deselect system icons to copy desktop files, folders or shortcuts.'],
      copy: ['没能复制，剪贴板可能仍有旧内容，再复制一次。', 'The clipboard may still have the old contents. Copy again.'],
      deleteOne: ['单独选中要删除的项目。', 'Select just one item to delete.'],
      notDeleted: ['项目未删除。', 'The item wasn’t deleted.'],
      checkDelete: ['没能确认是否已删除，检查一下桌面。', 'Couldn’t confirm deletion. Check the desktop.'],
      unknown: ['没能确认操作结果，检查一下桌面。', 'Couldn’t confirm the result. Check the desktop.'],
      rename: ['没能改名，请重新选中项目再试。', 'Couldn’t rename the item. Select it again and retry.'],
      renameExists: ['这个名字已经有了，换一个再试。', 'That name is already taken. Try another.'],
      renameInvalid: ['这个名字不能用，换一个再试。', 'That name can’t be used. Try another.'],
      checkRename: ['名字可能已经改了，检查一下桌面和盒子。', 'The name may have changed. Check the desktop and the box.'],
    },
    trayColor: {
      butter: ['奶油黄', 'Butter yellow'], mint: ['薄荷绿', 'Mint green'],
      sky: ['晴空蓝', 'Sky blue'], apricot: ['暖杏橘', 'Warm apricot'],
      lilac: ['丁香紫', 'Lilac'], obsidian: ['极客曜黑', 'Obsidian black'],
      midnight: ['深海靛蓝', 'Deep indigo'], rose: ['活泼粉红', 'Bright pink'],
      crimson: ['复古绯红', 'Vintage crimson'], frost: ['极简冰白', 'Frost white'],
    },
    trayIcon: {
      game: ['游戏', 'Games'], work: ['办公', 'Work'], draw: ['画图', 'Drawing'],
      web: ['网页', 'Web'], code: ['代码', 'Code'], music: ['音乐', 'Music'],
      galaxy: ['日常', 'Everyday'], ai: ['灵感', 'Ideas'], blackhole: ['杂物', 'Miscellany'],
      finance: ['财经', 'Finance'], education: ['教育', 'Education'], fitness: ['运动', 'Fitness'],
    },
    trayDefault: {
      game: ['游戏盒子', 'Game Box'], work: ['办公盒子', 'Work Box'], draw: ['画图盒子', 'Art Box'],
      web: ['网页盒子', 'Web Box'], code: ['代码盒子', 'Code Box'], music: ['音乐盒子', 'Music Box'],
      galaxy: ['日常盒子', 'Daily Box'], ai: ['灵感盒子', 'Idea Box'], blackhole: ['杂物盒子', 'Misc Box'],
      finance: ['财经盒子', 'Money Box'], education: ['教育盒子', 'Study Box'], fitness: ['运动盒子', 'Fit Box'],
    },
    trayNotice: {
      recycled: ['桌面项目已删除，盒子没能记下这次变化，先检查磁盘空间。', 'Item deleted, but the box change wasn’t saved. Check free disk space.'],
      storage: ['盒子没能记下这次变化，检查磁盘空间后再试。', 'Couldn’t save the box change. Check free disk space and try again.'],
      restore: ['桌面图标暂时没能恢复，可稍后在托盘再试。', 'Couldn’t restore desktop icons. Try again from the system tray.'],
      shortcut: ['快捷方式已在桌面创建，盒子关系没能记下，先检查磁盘空间。', 'Desktop shortcuts created, but the box change wasn’t saved. Check free disk space.'],
    },
  };

  function register(ui) {
    for (const [group, rows] of Object.entries(groups)) ui.add(group, rows);
  }
  // 沿用原有 notice 字符串，只有主进程的这几条整句能转回编号，绝不回显未知错误。
  function noticeId(message) {
    for (const [key, row] of Object.entries(groups.trayNotice)) {
      if (row.includes(message)) return 'trayNotice.' + key;
    }
    return 'tray.unknown';
  }
  if (typeof module === 'undefined') {
    register(NotePair);
    window.trayNoticeId = noticeId;
  } else {
    module.exports = { groups, register, noticeId };
  }
})();
