// 双端共用一张小纸条。面板内靠着包裹，有熊身边则由穿透鼠标的动画层绘制。
(() => {
  let paper, title, lines, meter, percent, anchor, area;
  function create() {
    function part(parent, tag) {
      const el = document.createElement(tag);
      parent.appendChild(el);
      return el;
    }
    paper = part(document.body, 'aside');
    paper.className = 'parcel-tip';
    // 读屏文字直接跟随原按钮，不在独立的动画层重复朗读。
    paper.setAttribute('aria-hidden', 'true');
    title = part(paper, 'strong');
    meter = part(paper, 'div');
    part(meter, 'i');
    percent = part(meter, 'b');
    lines = part(paper, 'span');
    // 手写字体载入后英文行数可能变化，仍要贴着熊留在屏内。
    new ResizeObserver(position).observe(paper);
  }
  NotePair.parcelPaper = (data, rect, workArea) => {
    if (!data) {
      if (paper) paper.hidden = true;
      return;
    }
    if (!paper) create();
    anchor = rect;
    area = workArea;
    paper.hidden = false;
    title.textContent = data.title;
    lines.textContent = data.lines.join('\n');
    meter.hidden = !Number.isFinite(data.progress);
    if (!meter.hidden) {
      const progress = Math.min(1, Math.max(0, data.progress));
      meter.style.setProperty('--p', progress);
      percent.textContent = Math.floor((progress + Number.EPSILON) * 100) + '%';
    }
    position();
  };
  function position() {
    if (paper.hidden) return;
    // 动画层可能覆盖几块屏。纸条留在熊所在屏的工作区，给任务栏留空。
    const box = area || { x: 0, y: 0, width: innerWidth, height: innerHeight };
    const left = box.x + 10, right = box.x + box.width - 10;
    const top = box.y + 10, bottom = box.y + box.height - 10;
    paper.style.maxWidth = (right - left) + 'px';
    const w = paper.offsetWidth, h = paper.offsetHeight;
    let x = anchor.x + (anchor.width - w) / 2, y = anchor.y + anchor.height + 9;
    if (area) {
      const beside = anchor.x - w - 6 >= left ? anchor.x - w - 6 : anchor.x + anchor.width + 6;
      if (beside + w <= right) {
        x = beside;
        y = anchor.y + (anchor.height - h) / 2;
      } else if (y + h > bottom) y = anchor.y - h - 9;
    }
    paper.style.left = Math.round(Math.max(left, Math.min(right - w, x))) + 'px';
    paper.style.top = Math.round(Math.max(top, Math.min(bottom - h, y))) + 'px';
  }
})();
