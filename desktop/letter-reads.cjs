// 来信：哪些读过只记在本机（userData 里的 letters-read.json），主机不记。换一台电脑，封蜡会再亮一次。
// 一封信的 key 是「编号@寄出时间」：收回后再寄出算新到的一封；草稿（检核主机才有）从来不记。
const fs = require('node:fs');
const path = require('node:path');

const MAX_KEYS = 500;
const TEXT_MAX = { number: 12, major: 8, series: 16, title: 24, opening: 80, change: 40, key: 80, date: 10 };

const text = (value, max) => (typeof value === 'string' ? [...value].slice(0, max).join('') : '');

/** 主机给的来信只留信上要写的字段，长度封顶；坏的条目丢掉，页面不用再防。 */
function cleanLetters(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const number = text(row.number, TEXT_MAX.number);
    const key = text(row.key, TEXT_MAX.key);
    if (!/^\d+\.\d+\.\d+$/.test(number) || !key) continue;
    out.push({
      key,
      number,
      major: text(row.major, TEXT_MAX.major) || number.split('.').slice(0, 2).join('.'),
      series: text(row.series, TEXT_MAX.series),
      title: text(row.title, TEXT_MAX.title),
      opening: text(row.opening, TEXT_MAX.opening),
      changes: (Array.isArray(row.changes) ? row.changes : []).slice(0, 6).map(item => text(item, TEXT_MAX.change)).filter(Boolean),
      date: /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : '',
      ...(row.draft === true ? { draft: true } : {}),
    });
    if (out.length >= 200) break;
  }
  return out;
}

/** 有没有没读过的已寄出来信：决定小信封上有没有封蜡。 */
function hasUnread(letters, read) {
  const seen = read instanceof Set ? read : new Set(read);
  return letters.some(letter => !letter.draft && !seen.has(letter.key));
}

function createLetterReads(file) {
  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(raw?.read) ? raw.read.filter(key => typeof key === 'string' && key.length <= TEXT_MAX.key) : [];
    } catch { return []; }
  }
  function save(keys) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ read: keys }));
      fs.renameSync(tmp, file);
    } catch { /* 记不下来也没关系：下次封蜡还亮着 */ }
  }
  return {
    list: load,
    /** 打开过的信算读过。只收主机这次给过的、已寄出的 key。 */
    mark(key, letters) {
      const known = letters.find(letter => letter.key === key && !letter.draft);
      const keys = load();
      if (!known || keys.includes(key)) return keys;
      const next = [...keys, key].slice(-MAX_KEYS);
      save(next);
      return next;
    },
  };
}

module.exports = { createLetterReads, cleanLetters, hasUnread };
