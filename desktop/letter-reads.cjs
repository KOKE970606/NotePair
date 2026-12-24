// 来信：哪些读过只记在本机（userData 里的 letters-read.json），主机不记。换一台电脑，封蜡会再亮一次。
// 主机来信用「编号@寄出时间」，收回后再寄算新一封。随包来信用「release:版本号」。草稿从来不记。
const fs = require('node:fs');
const { writeTextSync } = require('./atomic-file.cjs');
const { releaseLetters } = require('./release-letters.cjs');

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
    if (!/^\d+\.\d+\.\d+$/.test(number) || !key || key.startsWith('release:')) continue;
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
      writeTextSync(file, JSON.stringify({ read: keys }));
    } catch { /* 记不下来也没关系：下次封蜡还亮着 */ }
  }
  return {
    list: load,
    /** 打开过的信算读过。只收当前信箱里已寄出的 key。 */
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

// 主机暂时离线时保留这个账号上次收到的信。随包来信独立可读，不写回主机。
function createLetterInbox(store, reads, version) {
  const release = releaseLetters(version);
  let lastScope = '';
  let letters = release.letters;
  function scope() {
    const state = store.snapshot();
    return state.needsLogin ? '' : state.templateScope;
  }
  return {
    async list() {
      const owner = scope();
      if (!owner) return null;
      const raw = await store.letters?.();
      if (scope() !== owner) return null;
      if (Array.isArray(raw) || owner !== lastScope) {
        letters = [...release.letters, ...cleanLetters(raw)];
        lastScope = owner;
      }
      const read = reads?.list() ?? [];
      return { ...release, letters, read, unread: hasUnread(letters, read) };
    },
    mark(key) {
      if (!lastScope || lastScope !== scope()) return null;
      const read = reads?.mark(key, letters) ?? [];
      return { read, unread: hasUnread(letters, read) };
    },
  };
}

module.exports = { createLetterReads, cleanLetters, hasUnread, createLetterInbox };
