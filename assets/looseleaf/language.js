// 只按稳定编号取界面文字，整句替换命名参数。永不遍历或翻译用户正文。
(() => {
  const locales = ['zh-CN', 'en'];
  const resolve = (choice, system) => locales.includes(choice) ? choice : /^zh(?:[-_]|$)/i.test(system) ? 'zh-CN' : 'en';
  const slots = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  function create(choice, system) {
    let locale = resolve(choice, system);
    const messages = new Map(), listeners = new Set();
    function add(group, rows) {
      for (const [name, translations] of Object.entries(rows)) {
        const id = group + '.' + name;
        if (messages.has(id)) throw Error('重复文案 ' + id);
        messages.set(id, translations);
      }
    }
    function t(id, params = {}) {
      const row = messages.get(id);
      if (!row) throw Error('缺少文案 ' + id);
      const text = row[locales.indexOf(locale)] || row[0];
      return text.replace(/\{(\w+)\}/g, (_, key) => {
        if (!Object.hasOwn(params, key)) throw Error('文案缺少参数 ' + id + '.' + key);
        return String(params[key]);
      });
    }
    function validate() {
      for (const [id, row] of messages) {
        if (row.length !== locales.length || !locales.every((_, i) => typeof row[i] === 'string' && row[i].trim() &&
            slots(row[i]).join() === slots(row[0]).join())) throw Error('译文或参数不完整 ' + id);
      }
    }
    function set(choice) {
      const next = resolve(choice, system);
      if (next === locale) return;
      locale = next;
      for (const update of listeners) update();
    }
    return { get locale() { return locale; }, add, t, set, validate, onChange: fn => listeners.add(fn) };
  }
  if (typeof module !== 'undefined') { module.exports = { create, resolve, locales }; return; }
  const bridge = window.notePairLocale;
  const lang = window.NotePair = create(bridge?.initial, navigator.language);
  const render = () => {
    document.documentElement.lang = lang.locale;
    for (const node of document.querySelectorAll('[data-msg]')) {
      for (const value of node.dataset.msg.split(' ')) {
        const [id, attr] = value.split(':');
        if (attr) node.setAttribute(attr, lang.t(id));
        else node.textContent = lang.t(id);
      }
    }
  };
  lang.onChange(render);
  document.addEventListener('DOMContentLoaded', render, { once: true });
  bridge?.onChange(lang.set);
})();
