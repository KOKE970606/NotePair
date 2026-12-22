// 普通浏览器不显示窗口控制；桌面预加载桥存在时才启用。
const desktop = window.doubearDesktop;
if (desktop?.paperShell) {
  document.documentElement.classList.add('desktop-paper');
  const handle = document.createElement('div');
  handle.className = 'paper-drag';
  handle.dataset.msg = 'auth.drag:title';
  handle.setAttribute('aria-hidden', 'true');
  const controls = document.createElement('div');
  controls.className = 'paper-controls';
  controls.dataset.msg = 'auth.controls:aria-label';
  for (const [label, glyph, action] of [
    ['auth.minimize', '−', () => desktop.minimize()],
    ['auth.hide', '×', () => desktop.hide()],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.msg = label + ':title ' + label + ':aria-label';
    button.textContent = glyph;
    button.addEventListener('click', action);
    controls.append(button);
  }
  document.querySelector('.brand-band').append(handle, controls);
}
