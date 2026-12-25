// 切换语言时按原顺序重取同一组步骤，演示进度由播放器保留。
window.stepsCopy = function () {
  const msg = (key) => NotePair.t('guide.' + key);
  return [
    {
      title: msg('notes'),
      steps: [
        [msg('clickBear'), msg('clickBearHint')],
        [msg('write'), msg('writeHint')],
        [msg('clickHead'), msg('clickHeadHint')],
        [msg('takeNote'), msg('takeNoteHint')],
        [msg('split'), msg('splitHint')],
        [msg('lineMenu'), msg('lineMenuHint')],
      ],
      tips: [msg('firstPage'), msg('moreHint'), msg('todoHint'), msg('starLine'), msg('carryHint'), msg('stopCarry'), msg('morePaper')],
    },
    {
      title: msg('photosWall'),
      steps: [
        [msg('paste'), msg('pasteHint')],
        [msg('photoMenu'), msg('photoMenuHint')],
        [msg('openDrawer'), msg('findCamera')],
        [msg('camera'), msg('cameraHint')],
        [msg('filterTags'), msg('filterTagsHint')],
      ],
      tips: [
        msg('browse'),
        msg('tagHint'),
        msg('wallHint'),
        msg('caption'),
        msg('originalHint'),
        msg('download'),
        msg('tagAI'),
        msg('deletePhoto'),
      ],
    },
    {
      title: msg('drinkStats'),
      steps: [
        [msg('paw'), msg('pawHint')],
        [msg('openDrawer'), msg('statsHint')],
        [msg('pullDrinks'), msg('pullDrinksHint')],
      ],
      tips: [msg('coffeeHint'), msg('drinkTime'), msg('drinkTotal')],
    },
    {
      title: msg('desktop'),
      steps: [
        [msg('grab'), msg('grabHint')],
        [msg('again'), msg('againHint')],
        [msg('foldOne'), msg('foldOneHint')],
      ],
      tips: [msg('priority'), msg('expandHint'), msg('returnHint')],
    },
    {
      title: msg('sketchTitle'),
      steps: [
        [msg('pullSketch'), msg('pullSketchHint')],
        [msg('templates'), msg('templatesHint')],
        [msg('mindMap'), msg('mindMapHint')],
        [msg('apply'), msg('applyHint')],
      ],
      tips: [msg('dropSketch'), msg('sketchHint'), msg('stickerTabs'), msg('editSketch'), msg('exportHint'), msg('model')],
    },
    {
      title: msg('sources'),
      steps: [
        [msg('openDrawer'), msg('kbHint')],
        [msg('pullKb'), msg('pullKbHint')],
        [msg('page'), msg('pageHint')],
      ],
      tips: [msg('saveHint'), msg('dropKb'), msg('removeHint')],
    },
    {
      title: msg('stats'),
      steps: [
        [msg('openBoard'), msg('openBoardHint')],
        [msg('openDrawer'), msg('drawerStats')],
        [msg('pullStats'), msg('pullStatsHint')],
        [msg('selectMonth'), msg('selectMonthHint')],
      ],
      tips: [msg('diamond'), msg('gold'), msg('countHint')],
    },
    {
      title: msg('calendarDigest'),
      steps: [
        [msg('pullCalendar'), msg('pullCalendarHint')],
        [msg('selectDate'), msg('selectDateHint')],
        [msg('digestBox'), msg('digestBoxHint')],
      ],
      tips: [msg('dayHint'), msg('digestHint'), msg('folderSync'), msg('oldDigest')],
    },
  ];
};
