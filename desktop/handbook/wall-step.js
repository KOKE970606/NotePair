/* 以两种语言的原始照片墙为坐标系。所有镜头都只依赖步骤进度，回拖时可还原。 */
(() => {
  const width = 1792,
    height = 1315;
  const X = (x) => (x / width) * 100 + '%';
  const Y = (y) => (y / height) * 100 + '%';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const states = new WeakMap();
  function build(host, en) {
    const frame = document.createElement('div');
    frame.className = 'ws-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.setProperty('--ws-image', 'url("media/' + (en ? 'en/' : '') + 'wall.webp")');
    const block = (parent, name, x, y, w, h) => {
      const node = document.createElement('div');
      node.className = 'ws-' + name;
      Object.assign(node.style, { left: X(x), top: Y(y), width: X(w), height: Y(h) });
      parent.append(node);
      return node;
    };
    const scene = block(frame, 'scene', 0, 0, width, height);
    const result = block(scene, 'result', 0, 0, width, height);
    // 胶带签下的两张相纸按原生照片墙的前两列排布，保留原备注、纸影与标签。
    const paper = block(result, 'paper', -180, 256, width + 180, 1008);
    const left = block(result, 'crop', 53, 234, 321, 687);
    left.style.clipPath = 'polygon(0 0, 43% 0, 43% 4%, 100% 4%, 100% 100%, 0 100%)';
    const right = block(result, 'crop', 407, 257, 316, 663);
    function crop(node, x, y, w, h) {
      node.style.backgroundSize = (width / w) * 100 + '% ' + (height / h) * 100 + '%';
      node.style.backgroundPosition = (x / (width - w)) * 100 + '% ' + (y / (height - h)) * 100 + '%';
    }
    crop(left, 53, 234, 321, 687);
    crop(right, 745, 257, 316, 663);
    right.style.clipPath = 'polygon(0 1.3%, 62% 1.3%, 62% 0, 94% 0, 94% 1.3%, 100% 1.3%, 100% 100%, 0 100%)';
    const tally = block(result, 'tally', 103, 1271, 25, 28);
    tally.textContent = '2';
    const tagX = en ? 658 : 547;
    block(result, 'ink', tagX - 49, 157, 90, 4);
    const ring = block(scene, 'ring', tagX - 113, 108, 226, 73);
    const hand = block(frame, 'hand', 0, 0, 123, 123);
    host.replaceChildren(frame);
    const state = { frame, scene, result, paper, left, right, tagX, hand, ring, en };
    states.set(host, state);
    return state;
  }
  function ease(p, a, b) {
    const t = Math.max(0, Math.min(1, (p - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }
  window.renderWallStep = (host, progress, en) => {
    let state = states.get(host);
    if (!state || state.en !== en || host.firstElementChild !== state.frame) state = build(host, en);
    const { scene, result, paper, left, right, tagX, hand, ring } = state;
    const p = reduced.matches ? 1 : progress;
    const aim = ease(p, 0.02, 0.28),
      focus = ease(p, 0.47, 0.83);
    const zoom = 1 + 1.26 * aim - (en ? 0.4 : 0.31) * focus;
    const tx = (width * 0.46 - tagX * 2.26) * aim * (1 - focus) + (width * 0.5 - 390 * zoom) * focus;
    const ty = (height * 0.5 - (en ? 575 : 559) * zoom) * focus;
    scene.style.transform = 'translate(' + X(tx) + ',' + Y(ty) + ') scale(' + zoom + ')';
    const approach = ease(p, 0.055, 0.29),
      away = ease(p, 0.37, 0.49);
    const press = ease(p, 0.29, 0.33) - ease(p, 0.36, 0.42);
    hand.style.left = X(tx + (tagX + 56) * zoom + (1 - approach) * 370 + away * 160);
    hand.style.top = Y(ty + 156 * zoom + (1 - approach) * 402 + away * 47);
    hand.style.opacity = ease(p, 0.045, 0.115) - away;
    hand.style.transform = 'scale(' + (1 - 0.17 * press) + ')';
    hand.classList.toggle('ws-closed', p >= 0.316 && p < 0.37);
    ring.style.opacity = ease(p, 0.16, 0.25) - ease(p, 0.42, 0.54);
    ring.style.transform = 'rotate(-3deg) scale(' + (1 - 0.055 * press) + ')';
    result.style.opacity = ease(p, 0.352, 0.436);
    paper.style.transform = 'translateY(' + -6 * ease(p, 0.65, 0.74) + '%)';
    const reveal = ease(p, 0.353, 0.48);
    left.style.transform = 'translateY(' + (1 - reveal) * 3 + '%) rotate(' + -1.4 * (1 - reveal) + 'deg)';
    const arrive = ease(p, 0.367, 0.49);
    right.style.transform = 'translateY(' + (1 - arrive) * 3 + '%) rotate(' + 1.4 * (1 - arrive) + 'deg)';
  };
})();
