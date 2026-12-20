// 拖动时用指针给出的原位置重算。辅助线只属于这一次预览，不写入涂鸦板。
(() => {
  'use strict';

  const reach = 180; // 只在附近找参照，避免相距很远的两排互相牵动。

  function snap(moving, others, threshold = 5) {
    const guides = [];
    if (!Number.isFinite(threshold) || threshold <= 0) return { x: moving.x, y: moving.y, guides };
    const peers = others.filter(s => s.id !== moving.id && s.tplRole !== 'add' &&
      (s.kind === 'dashed') === (moving.kind === 'dashed') && s.w > 0 && s.h > 0);

    // 两个方向共用一套算法。a、b 是沿移动轴的两端，lo、hi 是另一轴上的范围。
    function axis(horizontal) {
      const project = ({ x, y, w, h }) => horizontal
        ? { a: x, b: x + w, lo: y, hi: y + h }
        : { a: y, b: y + h, lo: x, hi: x + w };
      const m = project(moving);
      const lane = [];
      let align, spacing;

      function match(delta, at, ref, distance) {
        const d = Math.abs(delta);
        if (d > threshold || (align && d > align.d)) return;
        // 多件排在同一条线上时只画一条，穿过中点也不会左右闪换。
        if (align?.at === at && align.delta === delta) {
          align.lo = Math.min(align.lo, ref.lo);
          align.hi = Math.max(align.hi, ref.hi);
          align.distance = Math.min(align.distance, distance);
          return;
        }
        if (align && d === align.d && (distance > align.distance ||
            (distance === align.distance && at >= align.at))) return;
        align = { delta, d, at, lo: ref.lo, hi: ref.hi, distance };
      }
      for (const shape of peers) {
        const s = project(shape);
        const overlap = Math.min(s.hi, m.hi) - Math.max(s.lo, m.lo);
        if (overlap < -reach) continue;
        const distance = Math.max(0, -overlap);
        match(s.a - m.a, s.a, s, distance);
        match(s.b - m.b, s.b, s, distance);
        match((s.a + s.b - m.a - m.b) / 2, (s.a + s.b) / 2, s, distance);
        if (overlap >= Math.min(s.hi - s.lo, m.hi - m.lo) / 3) lane.push(s);
      }

      // 沿同一行或列找紧邻的两件，再向外找一件。不枚举任意两两组合。
      function neighbors(start, end) {
        let left, right;
        for (const s of lane) {
          if (s.b <= start && (!left || s.b > left.b || (s.b === left.b && s.a < left.a))) left = s;
          if (s.a >= end && (!right || s.a < right.a || (s.a === right.a && s.b > right.b))) right = s;
        }
        return [left, right];
      }
      const [left, right] = neighbors(m.a, m.b);
      const [prev, next] = neighbors(left?.a ?? -Infinity, right?.b ?? Infinity);
      function equal(first, middle, last) {
        if (!first || !middle || !last) return;
        const g1 = middle.a - first.b, g2 = last.a - middle.b;
        const gap = middle === m ? (g1 + g2) / 2 : first === m ? g2 : g1;
        const delta = middle === m ? (g2 - g1) / 2 : g1 - g2;
        const d = Math.abs(delta);
        if (gap <= 0 || gap > reach || d > threshold || (spacing && d >= spacing.d)) return;
        if ((left && m.a + delta < left.b) || (right && m.b + delta > right.a)) return;
        if (Math.max(first.lo, middle.lo, last.lo) >= Math.min(first.hi, middle.hi, last.hi)) return;
        spacing = { delta, d, first, middle, last };
      }
      equal(left, m, right);
      equal(prev, left, m);
      equal(m, right, next);
      const delta = spacing && (!align || spacing.d <= align.d) ? spacing.delta : align?.delta ?? 0;

      // 两轴都定下来再画线，等距线落在三件东西共同覆盖的那一段上。
      function draw(shift) {
        m.a += delta; m.b += delta;
        m.lo += shift; m.hi += shift;
        function line(a, lo, b, hi, gap = false) {
          const guide = horizontal ? { x1: a, y1: lo, x2: b, y2: hi } : { x1: lo, y1: a, x2: hi, y2: b };
          if (gap) guide.gap = true;
          guides.push(guide);
        }
        if (align?.delta === delta) {
          const { at, lo, hi } = align;
          line(at, Math.min(m.lo, lo), at, Math.max(m.hi, hi));
        }
        if (spacing?.delta === delta) {
          const { first, middle, last } = spacing;
          const center = (Math.max(first.lo, middle.lo, last.lo) + Math.min(first.hi, middle.hi, last.hi)) / 2;
          line(first.b, center, middle.a, center, true);
          line(middle.b, center, last.a, center, true);
        }
      }
      return { delta, draw };
    }

    const x = axis(true), y = axis(false);
    x.draw(y.delta);
    y.draw(x.delta);
    return { x: moving.x + x.delta, y: moving.y + y.delta, guides };
  }

  if (typeof window !== 'undefined') window.DoodleSnap = { snap };
  if (typeof module === 'object' && module.exports) module.exports = { snap };
})();
