/* DouBear 开门插件（M6）
 * 只做一件事：在思源顶栏放一个按钮，点开 http://127.0.0.1:6820/。
 * 不在思源里做纸页、不做编辑、不做登录、不做管理台。
 *
 * 写成普通脚本：SiYuan 会把插件 JS 注入页面，这段代码执行时自己找顶栏插按钮；
 * 若运行环境提供了插件基类（window.siyuan.plugins），也会把 onload/onunload 挂上。
 */
(function () {
  const URL = 'http://127.0.0.1:6820/';
  const ID = 'doubear-open';

  function openPage() {
    window.open(URL, 'doubear-town', 'noopener');
  }

  function mount() {
    if (document.getElementById(ID)) return true;
    const bar = document.querySelector('#barWorkspace') || document.querySelector('.toolbar__item');
    if (!bar) return false;

    const btn = document.createElement('div');
    btn.id = ID;
    btn.className = 'toolbar__item b3-tooltips b3-tooltips__se';
    btn.setAttribute('aria-label', '豆豆小镇');
    btn.innerHTML =
      '<svg class="b3-menu__icon" aria-hidden="true"><use xlink:href="#iconCamera"></use></svg>';
    btn.style.cursor = 'pointer';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPage();
    });
    bar.insertAdjacentElement('afterend', btn);
    return true;
  }

  // 顶栏可能比插件脚本晚就绪，最多等 30 秒
  let tries = 0;
  const timer = setInterval(() => {
    if (mount() || ++tries > 60) clearInterval(timer);
  }, 500);
  mount();

  class DouBearPlugin {
    constructor(options) {
      this.name = 'doubear';
      this.options = options || {};
    }
    async onload() {
      mount();
    }
    onunload() {
      document.getElementById(ID)?.remove();
    }
  }

  // 尽力兼容：有模块导出就导出，没有也不影响按钮
  try {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = DouBearPlugin;
      module.exports.default = DouBearPlugin;
    }
  } catch (e) {
    /* 忽略 */
  }
  window.DouBearPlugin = DouBearPlugin;
})();
