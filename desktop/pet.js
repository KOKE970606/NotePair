// 桌宠：拖动改位置（存进 userData）；双击显示 / 隐藏工作区。不在这里登录，也不写日记。
const pet = document.getElementById('pet');
let down = null;
let moved = false;

pet.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY };
  moved = false;
  window.doubear?.dragStart();
  try {
    pet.setPointerCapture(e.pointerId);
  } catch {
    /* 捕获不到也能拖 */
  }
});

pet.addEventListener('pointermove', (e) => {
  if (!down) return;
  if (Math.hypot(e.screenX - down.x, e.screenY - down.y) > 4) moved = true;
});

window.addEventListener('pointerup', () => {
  if (!down) return;
  down = null;
  window.doubear?.dragEnd();
});

pet.addEventListener('dblclick', (e) => {
  e.preventDefault();
  if (moved) {
    moved = false;
    return;
  }
  window.doubear?.toggle();
});

pet.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.doubear?.toggle();
});
