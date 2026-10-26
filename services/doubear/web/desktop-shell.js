// 普通浏览器不显示窗口控制；桌面预加载桥存在时才启用。
const desktop = window.doubearDesktop;
if (desktop?.paperShell) {
  document.documentElement.classList.add('desktop-paper');
  const handle = document.createElement('div');
  handle.className = 'paper-drag';
  handle.title = '拖动信纸';
  handle.setAttribute('aria-hidden', 'true');
  const controls = document.createElement('div');
  controls.className = 'paper-controls';
  controls.setAttribute('aria-label', '信纸窗口');
  for (const [label, glyph, action] of [
    ['最小化', '−', () => desktop.minimize()],
    ['收起信纸', '×', () => desktop.hide()],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.textContent = glyph;
    button.addEventListener('click', action);
    controls.append(button);
  }
  document.getElementById('stage').append(handle, controls);
}
