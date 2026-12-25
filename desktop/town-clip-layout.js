// 所有坐标都相对当天画板。归属由分界和纸的位置确定，不在每张纸上另存分区编号。
const ClipLayout = (() => {
  const band = 84, pitch = band + 144, margin = 14, limit = 20000;
  // -1 是第一枚针前的自由区；落在夹口里没有可投放区域。
  function zone(clips, y) {
    const i = clips.findLastIndex(c => c.y <= y);
    return i >= 0 && y < clips[i].y + band ? null : i;
  }
  function shift(rows, delta) {
    return delta ? rows.map(p => ({ id: p.id, y: p.y + delta, ...(p.sticker ? { sticker: true } : {}) })) : [];
  }
  function tail(clips, papers, i) {
    return [...clips.slice(i), ...papers.filter(p => p.y >= clips[i].y)];
  }
  function cut(clips, papers, y) {
    const i = clips.filter(c => c.y < y).length;
    const prev = clips[i - 1], next = clips[i];
    const group = papers.filter(p => (!prev || p.y >= prev.y) && (!next || p.y < next.y));
    const lower = [], upper = [];
    for (const p of group) ((p.top + p.bottom) / 2 < y + band / 2 ? upper : lower).push(p);
    y = Math.ceil(Math.max(y, prev ? prev.y + pitch : 0, ...upper.map(p => p.bottom + margin)));
    const delta = Math.ceil(Math.max(0, ...lower.map(p => y + band + margin - p.top)));
    const moves = shift(lower, delta);
    if (next) moves.push(...shift(tail(clips, papers, i), Math.max(delta, y + pitch - next.y)));
    return y > limit || moves.some(p => p.y > limit) ? null : { y, moves };
  }
  function slide(clips, papers, id, delta) {
    const i = clips.findIndex(c => c.id === id);
    if (i < 0) return { delta: 0, moves: [] };
    const moved = tail(clips, papers, i), y = clips[i].y;
    const above = papers.filter(p => p.y < y);
    // 只限制向上可收掉的空白，不能因为测量误差在按下时自己向下跳。
    const min = Math.min(0, Math.ceil(Math.max(i ? clips[i - 1].y + pitch : 0, ...above.map(p => p.bottom + margin))) - y);
    const max = Math.max(0, limit - Math.max(...moved.map(p => p.y)));
    delta = Math.max(min, Math.min(max, Math.round(delta)));
    return { delta, moves: shift(moved, delta) };
  }
  // 在窄窗折行、相纸备注增高、外部带入时也保留原来的区。只扩展，不擅自收掉空白。
  function fit(clips, papers) {
    const moves = [];
    let delta = 0, floor = 0;
    const ordered = [...papers].sort((a, b) => a.y - b.y);
    let index = 0;
    for (let i = 0; i <= clips.length; ++i) {
      const next = clips[i];
      let end = i ? floor + pitch - band : 0;
      while (index < ordered.length && (!next || ordered[index].y < next.y)) {
        const p = ordered[index++];
        const dy = Math.ceil(Math.max(delta + (p.wrap || 0), floor ? floor + margin - p.top : 0));
        moves.push(...shift([p], dy));
        end = Math.max(end, p.bottom + dy + margin);
      }
      if (next) {
        delta = Math.max(delta, Math.ceil(end - next.y));
        moves.push(...shift([next], delta));
        floor = next.y + delta + band;
      }
    }
    return moves;
  }
  function drop(clips, papers, paper, grabY) {
    const i = zone(clips, grabY);
    if (i === null) return null;
    const y = Math.ceil(Math.max(paper.y, i < 0 ? 0 : clips[i].y + band + margin + paper.y - paper.top));
    const moves = [], next = clips[i + 1];
    if (next) {
      const delta = Math.ceil(paper.bottom + y - paper.y + margin - next.y);
      if (delta > 0) moves.push(...shift(tail(clips, papers.filter(p => p !== paper), i + 1), delta));
    }
    return y > limit || moves.some(p => p.y > limit) ? null : { y, moves };
  }
  return { band, pitch, limit, zone, cut, slide, fit, drop };
})();
if (typeof module !== 'undefined') module.exports = ClipLayout;
