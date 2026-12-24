// 随桌面包保存的来信。只给有故事的版本添信，其余版本沿用本系列主题。
const { compareVersions } = require('./official-feed.cjs');
const themes = {
  '0.7': { zh: '寄到你手边', en: 'Delivered to You' },
};
const archive = [
  {
    number: '0.7.2',
    date: '2026-12-24',
    title: '有熊的小包裹',
    opening: '下次有了新版，我会把小包裹放在脚边。你先忙，有空再拆。',
    changes: [
      '下载时，包裹底下的铅笔线会慢慢变长。',
      '包裹亮起来，点一下就能更新。放着也行，等你离开一会儿，我再装好。',
      '想知道现在用的是哪一版，看看来信右上角。',
    ],
    en: {
      title: 'YouBear’s parcel',
      opening: 'Next time there’s an update, I’ll leave a little parcel at my feet. Open it when you’re ready.',
      changes: [
        'Watch the pencil line under the parcel grow as the update downloads.',
        'Click the parcel when it lights up, or I’ll install the update when you step away.',
        'You’ll find your current version at the top right of Letters.',
      ],
    },
  },
];

// 自用、单机和自部署客户端的安装包都把实际桌面版本写在应用的 package.json 里。
function releaseLetters(version = require('./package.json').version) {
  const seriesOf = number => number.split('.').slice(0, 2).join('.');
  const letters = archive.filter(row => compareVersions(row.number, version) <= 0).map(row => {
    const major = seriesOf(row.number);
    const theme = themes[major];
    return {
      ...row, key: 'release:' + row.number, major, series: theme.zh,
      en: { ...row.en, series: theme.en },
    };
  });
  return { version, theme: themes[seriesOf(version)] ?? { zh: '', en: '' }, letters };
}

module.exports = { releaseLetters };
