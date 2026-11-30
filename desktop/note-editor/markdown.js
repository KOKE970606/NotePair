// 粘贴进来的字，换成纸页自己的行（用户 11-28）：AI 写的 Markdown 一贴就是手账的样子，字一个不动。
// 只做纯计算，不碰页面。每行给出纸页正文里的一行原文（行首记号照 write.js 的 parseLine）和画重点范围。
//
// 对照：
//   # 标题            → ❖ 一级标题（和打字时「# 」一样）
//   ## 小节           → 〓 胶带
//   ### 及更深        → 普通行，整行画重点
//   - / * / + 要点    → 要点，缩进几层就几层（• ○ ■ 由纸页按层画）
//   1. / 1) 序号      → 序号（号码由纸页重排）
//   - [ ] / - [x]     → ☐ / ☑
//   **加粗**          → 画重点
//   > 引用            → 普通行
//   表格              → 每行一条要点，第一格是要点，其余各格是下面的子要点「表头：内容」
//   --- 分隔线、空行  → 不要（胶带和要点自己会留空）
//   要点下面缩进的接续行 → 接在那条要点后面
//   ``` 代码块        → 原样逐行放进来，块里的不换
// 看不出是 Markdown 的纯文字：一行还是一行，空行留着，只认纸页自己的记号（❖ 〓 ☐ • 1. 等，交给 parseLine）。

const INDENT = '　　';
const HEAD = '❖'; // ❖
const TAPE = '〓'; // 〓
const CHECK_OFF = '☐'; // ☐
const CHECK_ON = '☑'; // ☑
const UL = ['•', '○', '■']; // • ○ ■

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LIST = /^([ \t]*)([-*+]|\d{1,3}[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\][ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_ROW = /^[ \t]*\|.*\|[ \t]*$/;
const TABLE_SEP = /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/;
const BOLD = /\*\*(?=\S)(.+?)\*\*/g;

/** 这段字像不像 Markdown：有标题、加粗、要点、序号、表格、引用、分隔线、代码块之一就算。 */
export function looksLikeMarkdown(text) {
  return String(text ?? '').split('\n').some((l) =>
    HEADING.test(l) || LIST.test(l) || RULE.test(l) || TABLE_SEP.test(l) || FENCE.test(l) || QUOTE.test(l) || /\*\*\S.*?\*\*/.test(l));
}

/** 行内：**加粗** 拿掉星号，记成画重点范围。 */
export function inline(s) {
  let text = '';
  const hl = [];
  let last = 0;
  BOLD.lastIndex = 0;
  for (let m = BOLD.exec(s); m; m = BOLD.exec(s)) {
    text += s.slice(last, m.index);
    const start = text.length;
    text += m[1];
    hl.push([start, text.length]);
    last = BOLD.lastIndex;
  }
  text += s.slice(last);
  return { text, hl };
}

function widthOf(lead) {
  let w = 0;
  for (const c of lead) w += c === '\t' ? 4 : 1;
  return w;
}

function cellsOf(row) {
  const cells = row.trim().split('|').map((c) => c.trim());
  if (cells[0] === '') cells.shift();
  if (cells.length && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

/**
 * Markdown 换成纸页的行。返回 [{ line, hl }]：line 是正文里的一行（含行首记号），
 * hl 是这一行字（去掉行首记号后）里画重点的范围 [[起, 止]]。
 */
export function fromMarkdown(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let stack = []; // 要点各层的缩进宽度
  let inFence = false;
  let lastWasItem = false;

  const push = (prefix, body, hl = []) => out.push({ prefix, body, hl });
  const plain = (s) => { const r = inline(s.trim()); push('', r.text, r.hl); };
  const levelOf = (w) => {
    while (stack.length && w < stack[stack.length - 1]) stack.pop();
    if (!stack.length || w > stack[stack.length - 1]) stack.push(w);
    return stack.length - 1;
  };

  for (let i = 0; i < src.length; i++) {
    const raw = src[i].replace(/\s+$/, '');

    if (FENCE.test(raw)) { inFence = !inFence; stack = []; lastWasItem = false; continue; }
    if (inFence) { push('', raw); continue; }
    if (!raw.trim()) { lastWasItem = false; continue; }
    if (RULE.test(raw)) { stack = []; lastWasItem = false; continue; }

    // 表格：连着的几行一起处理
    if (TABLE_ROW.test(raw)) {
      const rows = [];
      while (i < src.length && TABLE_ROW.test(src[i])) rows.push(src[i++]);
      i -= 1;
      let header = [];
      if (rows.length > 1 && TABLE_SEP.test(rows[1])) { header = cellsOf(rows[0]).map((c) => inline(c).text); rows.splice(0, 2); }
      for (const row of rows) {
        if (TABLE_SEP.test(row)) continue;
        const cells = cellsOf(row);
        const first = cells.findIndex((c) => c);
        if (first < 0) continue;
        const lead = inline(cells[first]);
        push(`${UL[0]} `, lead.text, lead.hl);
        cells.forEach((cell, j) => {
          if (j === first || !cell) return;
          const label = header[j] ? `${header[j]}：` : '';
          const r = inline(cell);
          push(`${INDENT}${UL[1]} `, label + r.text, r.hl.map(([s, e]) => [s + label.length, e + label.length]));
        });
      }
      stack = [];
      lastWasItem = false;
      continue;
    }

    const h = HEADING.exec(raw);
    if (h) {
      const r = inline(h[2]);
      if (h[1].length === 1) push(HEAD, r.text, r.hl);
      else if (h[1].length === 2) push(TAPE, r.text);
      else if (r.text) push('', r.text, [[0, r.text.length]]);
      stack = [];
      lastWasItem = false;
      continue;
    }

    const li = LIST.exec(raw);
    if (li) {
      const level = levelOf(widthOf(li[1]));
      const pad = INDENT.repeat(level);
      const task = TASK.exec(li[3]);
      const r = inline(task ? task[2] : li[3]);
      if (task) push(`${pad}${task[1] === ' ' ? CHECK_OFF : CHECK_ON} `, r.text, r.hl);
      else if (/^\d/.test(li[2])) push(`${pad}${li[2].slice(0, -1)}. `, r.text, r.hl);
      else push(`${pad}${UL[level % 3]} `, r.text, r.hl);
      lastWasItem = true;
      continue;
    }

    // 要点底下缩进的接续行：接在那条后面
    if (lastWasItem && /^[ \t]/.test(raw) && out.length) {
      const prev = out[out.length - 1];
      const r = inline(raw.trim());
      const shift = prev.body.length + 1;
      prev.body += ` ${r.text}`;
      prev.hl.push(...r.hl.map(([s, e]) => [s + shift, e + shift]));
      continue;
    }

    const q = QUOTE.exec(raw);
    stack = [];
    lastWasItem = false;
    plain(q ? q[1].replace(/^(?:>[ \t]?)+/, '') : raw);
  }

  return out.map(({ prefix, body, hl }) => ({ line: prefix + body, hl }));
}

/** 粘贴的入口：像 Markdown 就换，不像就一行还是一行（空行留着）。 */
export function pasteLines(text) {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n');
  if (looksLikeMarkdown(clean)) return fromMarkdown(clean);
  return clean.split('\n').map((line) => ({ line, hl: [] }));
}
