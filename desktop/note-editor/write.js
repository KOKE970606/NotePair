// 纸页书写：勾选、标题、画重点（原马克笔）、回车 / 退格 / 删除、右键菜单、正文序列化。
// 勾选和标题写成正文前缀（☐ / ☑ / ❖），马克笔范围按行存进文档属性。
import { lineText, afterGhosts, copyableText } from './shared.js';
import { pasteLines } from './markdown.js';
import { newBlock, readBlock } from './blocks.js';
import { blockSource, mountBlock } from './block-view.js';

const CHECK_OFF = '\u2610'; // ☐
const CHECK_ON = '\u2611'; // ☑
const CHECK_DOING = '\u25d0'; // ◐ 进行中（用户 11-25）：复制出去也是这个，别处一眼看得懂「做了一半」
/** 方框的三种状态写在 data-check 上：0 未开始、2 进行中、1 完成。点一下轮一格：0 → 2 → 1 → 0。 */
const CHECK_PREFIX = { 0: CHECK_OFF, 1: CHECK_ON, 2: CHECK_DOING };
const CHECK_NEXT = { 0: '2', 2: '1', 1: '0' };
const HEAD = '\u2756'; // ❖ 标题用的小图标
const TAPE = '\u3013'; // 〓 贴内的胶带分隔行：一条有高度的带子，上面可以写字
// 胶带后面紧跟 ①–④ 表示用户自己挑的颜色；没有就是按位置自动轮换。
const TAPE_TINTS = ['\u2460', '\u2461', '\u2462', '\u2463'];
const menuOwners = new WeakMap();

export function createWrite(app, signal) {
  const { draft, menu } = app.els;
  /** 行首「/」摊开的纸条：{ p } 是敲「/」的那一行；没开是 null。 */
  let slash = null;
  let menuLine = null;
  const allowBlocks = () => !draft.closest('.is-tape');
  const editable = () => app.state.phase() === 'working';

  function adjacent(p, before = false) {
    let line = before ? p.previousElementSibling : p.nextElementSibling;
    if (!line || line.dataset.block) {
      line = buildLine('', 0);
      if (before) p.before(line);
      else p.after(line);
    }
    return line;
  }

  function goToText(line) {
    draft.focus({ preventScroll: true });
    caretAfterMarks(line);
    revealLine(line);
    app.state.schedule();
  }

  function blockMenu(e, choices) {
    if (!editable()) return;
    e.preventDefault();
    e.stopPropagation();
    if (rightClosed) { rightClosed = false; return; }
    hideMenu();
    menuOwners.set(menu, draft);
    menu.dataset.mode = 'block';
    menu.hidden = false;
    menu.querySelectorAll('[data-act]').forEach(b => { b.hidden = true; });
    for (const [label, action] of choices.filter(Boolean)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.blockAct = '';
      button.dataset.msg = 'block.' + label;
      button.textContent = NotePair.t(button.dataset.msg);
      button.onclick = () => { hideMenu(); if (editable()) action(); };
      menu.append(button);
    }
    placeMenu(e.clientX, e.clientY);
  }

  function buildBlock(block, line) {
    const p = document.createElement('p');
    p.dataset.line = String(line);
    const focus = mountBlock(p, block, {
      editable, menu: blockMenu, status: app.setStatus, revealLine,
      boundary: () => app.state.boundary(), save: () => app.state.schedule(),
      layout: () => app.photos.relayoutGaps(),
      before: () => goToText(adjacent(p, true)),
      exit: (_, remove) => {
        app.state.boundary();
        const next = adjacent(p);
        if (remove) p.remove();
        goToText(next);
        app.state.boundary();
      },
    });
    return { p, focus };
  }

  function insertBlock(p, kind) {
    if (!allowBlocks() || !editable()) return;
    app.state.boundary();
    const block = buildBlock(newBlock(kind), p.dataset.line === 'tail' ? 0 : p.dataset.line);
    if (isBlankLine(p)) p.replaceWith(block.p);
    else p.after(block.p);
    adjacent(block.p);
    app.state.boundary();
    block.focus();
  }
  /**
   * 星都带一个短编号：一行的星编号在行里的 .marker--star 上（跟着行走），整张的星编号在 noteStar。
   * 编号认的是「这一颗星」：改了字星还是那颗，寄过不再寄；取消再打上是新的一颗，会再寄一份（用户 11-20）。
   */
  let noteStar = '';
  let autoCarry = false;
  let skipReview = false;
  let copySign = '';

  /* ---------------- 星的编号 ---------------- */

  function starKey() { return Math.random().toString(36).slice(2, 10).padEnd(6, '0'); }
  /** marks.star：{ 行号: 编号 }；早先的写法是行号列表，读到就补上编号。 */
  function starMap(value) {
    const out = new Map();
    if (Array.isArray(value)) for (const i of value) out.set(i, starKey());
    else if (value && typeof value === 'object') for (const [i, key] of Object.entries(value)) out.set(Number(i), String(key));
    return out;
  }
  function starMarker(key) {
    const m = makeMarker('star');
    m.dataset.key = key;
    return m;
  }

  /* ---------------- 正文渲染 ---------------- */

  function makeMarker(kind) {
    const s = document.createElement('span');
    s.className = `marker marker--${kind}`;
    s.contentEditable = 'false';
    if (kind === 'check') {
      const stop = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      s.addEventListener('mousedown', stop);
      s.addEventListener('pointerdown', stop);
      s.addEventListener('click', (e) => {
        stop(e);
        const p = s.closest('p');
        if (!p || p.dataset.check === undefined) return;
        p.dataset.check = CHECK_NEXT[p.dataset.check] ?? '0';
        // 完成了，急急急自动去掉（用户 11-25）；再点回未开始也不回来。
        if (p.dataset.check === '1') delete p.dataset.pri;
        app.state.schedule();
      });
    }
    return s;
  }

  const INDENT = '\u3000\u3000';

  /** 把一行原文拆成：缩进层 / 勾选前缀 / 标题前缀 / 正文。 */
  function parseLine(raw) {
    let text = raw;
    let check = null;
    let head = false;
    let indent = 0;
    while (text.startsWith(INDENT)) {
      indent += 1;
      text = text.slice(INDENT.length);
    }
    const cm = /^([\u2610\u2611\u25d0])\s?/.exec(text);
    if (cm) {
      check = cm[1] === CHECK_ON ? '1' : cm[1] === CHECK_DOING ? '2' : '0';
      text = text.slice(cm[0].length);
    }
    if (text.startsWith(HEAD)) {
      head = true;
      text = text.slice(HEAD.length);
    }
    let tape = false;
    if (!head && check === null && text.startsWith(TAPE)) {
      tape = true;
      text = text.slice(TAPE.length);
      const tint = TAPE_TINTS.indexOf(text[0]);
      if (tint >= 0) text = text.slice(1);
      return { text, check, head, tape, tint: tint + 1, indent: 0, mark: null, markText: '' };
    }

    // 行首标识：1. / a. / i.（序号）或 • ○ ■（要点）。只认行首这一段。
    let mark = null;
    let markText = '';
    const om = /^((?:\d{1,3}|[a-z]{1,2}|[ivxlcdm]{1,6})\.)\s/.exec(text);
    const um = /^([\u2022\u25cb\u25a0])\s/.exec(text);
    if (om) {
      mark = 'ol';
      markText = om[1];
      text = text.slice(om[0].length);
    } else if (um) {
      mark = 'ul';
      markText = um[1];
      text = text.slice(um[0].length);
    }
    return { text, check, head, tape, indent, mark, markText };
  }

  /** 三层一轮的标识：1. a. i. ／ • ○ ■ */
  function olGlyph(level, n) {
    const tier = ((level - 1) % 3 + 3) % 3; // 0=数字 1=字母 2=罗马
    if (tier === 0) return `${n}.`;
    if (tier === 1) {
      let s = '';
      let v = n;
      while (v > 0) {
        v -= 1;
        s = String.fromCharCode(97 + (v % 26)) + s;
        v = Math.floor(v / 26);
      }
      return `${s}.`;
    }
    const rom = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];
    return `${rom[(n - 1) % rom.length]}.`;
  }

  function ulGlyph(level) {
    const tier = ((level - 1) % 3 + 3) % 3;
    return ['\u2022', '\u25cb', '\u25a0'][tier];
  }

  /** 同一层紧挨着的序号连号；被打断或换层就从 1 另数。 */
  function renumber() {
    const counters = {};
    [...draft.querySelectorAll('p[data-line]')].forEach((p) => {
      const level = Number(p.dataset.indent ?? 0) + 1;
      // 普通行、空行把整段编号打断；更深的子项不算打断（序号底下缩进的要点，不让下一号从 1 重数）
      if (p.dataset.mark !== 'ol') {
        for (const k of Object.keys(counters)) if (Number(k) >= level) delete counters[k];
        return;
      }
      counters[level] = (counters[level] ?? 0) + 1;
      for (const k of Object.keys(counters)) if (Number(k) > level) delete counters[k];
      const span = p.querySelector('.marker--ol');
      if (span) span.textContent = olGlyph(level, counters[level]);
    });
  }

  function markerTextFor(p) {
    if (p.dataset.mark === 'ul') return ulGlyph(Number(p.dataset.indent ?? 0) + 1);
    const span = p.querySelector('.marker--ol');
    return span ? span.textContent : '1.';
  }

  function makeHighlight(content) {
    const mark = document.createElement('mark');
    mark.className = 'hl';
    mark.append(content);
    return mark;
  }

  /** 字接到一行末尾：ranges 里的段落画重点（mark.hl），其余是普通字。 */
  function appendBody(p, body, ranges) {
    const list = (Array.isArray(ranges) ? ranges : [])
      .filter((r) => Array.isArray(r) && r[1] > r[0])
      .sort((a, b) => a[0] - b[0]);
    if (!list.length || !body) {
      p.append(document.createTextNode(body));
      return;
    }
    let cursor = 0;
    list.forEach(([s, e]) => {
      if (s < cursor) return;
      if (s > cursor) p.append(document.createTextNode(body.slice(cursor, s)));
      p.append(makeHighlight(body.slice(s, e)));
      cursor = e;
    });
    if (cursor < body.length) p.append(document.createTextNode(body.slice(cursor)));
  }

  /** 正文里的一行原文做成纸页上的一行：行首记号变成勾选框、标题、胶带、要点、序号。 */
  function buildLine(raw, i, { ranges, fold = false, urgent = false, star } = {}) {
    const { text: body, check, head, tape, tint, indent, mark } = parseLine(raw);
    const p = document.createElement('p');
    p.dataset.line = String(i);
    if (indent) {
      p.dataset.indent = String(indent);
      p.style.paddingLeft = `${indent * 2}em`;
    }
    if (check !== null) p.dataset.check = check;
    if (check !== null && fold) p.dataset.fold = '1';
    if (check !== null && check !== '1' && urgent) p.dataset.pri = '1';
    if (head) p.dataset.head = '1';
    if (tape) p.dataset.tape = '1';
    if (tape && tint) p.dataset.tapeTint = String(tint);
    if (mark) p.dataset.mark = mark;
    // 打了星的行：行首外面一颗星，画在左边空白里，不占字的位置。
    if (star) p.append(starMarker(star));
    if (check !== null) p.append(makeMarker('check'));
    if (head) p.append(makeMarker('head'));
    if (mark === 'ul') {
      const m = makeMarker('ul');
      m.textContent = ulGlyph((indent ?? 0) + 1);
      p.append(m);
    } else if (mark === 'ol') {
      p.append(makeMarker('ol'));
    }
    appendBody(p, body, ranges);
    return p;
  }

  function renderDraft(text, marks) {
    const lines = (text ?? '').split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    if (!lines.length) lines.push('');

    const hlByLine = (marks && marks.hl) || {};
    const folds = new Set(Array.isArray(marks?.fold) ? marks.fold : []);
    const urgent = new Set(Array.isArray(marks?.pri) ? marks.pri : []);
    const stars = starMap(marks?.star);
    noteStar = typeof marks?.starNote === 'string' ? marks.starNote : marks?.starNote === true ? starKey() : '';
    autoCarry = marks?.autoCarry === true;
    skipReview = marks?.skipReview === true;
    copySign = typeof marks?.copySign === 'string' ? marks.copySign : '';
    draft.textContent = '';

    for (let i = 0; i < lines.length; i++) {
      const match = allowBlocks() && readBlock(lines, i);
      if (match) {
        draft.append(buildBlock(match.block, i).p);
        i = match.end - 1;
        continue;
      }
      draft.append(buildLine(lines[i], i, {
        ranges: hlByLine[i],
        fold: folds.has(i),
        urgent: urgent.has(i),
        star: stars.get(i),
      }));
    }

    // 末尾留一行空白，方便在最后一行下面直接双击写
    const tail = document.createElement('p');
    tail.dataset.line = 'tail';
    tail.append(document.createElement('br'));
    draft.append(tail);

    renumber();
    refreshFolds();
  }

  /* ---------------- 序列化 ---------------- */

  function serialize(copy = false) {
    refreshFolds();
    const paras = [...draft.querySelectorAll('p[data-line]')];
    const lines = [];
    const hl = {};
    const fold = [];
    const pri = [];
    const star = {};
    paras.forEach((p, index) => {
      const i = lines.length;
      const block = blockSource(p, copy);
      if (block != null) {
        lines.push(...block.split('\n'));
        return;
      }
      let text = lineText(p);
      // 末行哨兵：完全空且没有标记就跳过（除非它是唯一一行）
      const hasCheck = p.dataset.check !== undefined;
      const hasHead = p.dataset.head === '1';
      const hasTape = p.dataset.tape === '1';
      if (!text && !hasCheck && !hasHead && !hasTape && index === paras.length - 1) return;

      // 高亮范围：按文本节点数格子
      const ranges = [];
      let cursor = 0;
      p.childNodes.forEach((n) => {
        if (n.nodeType === Node.TEXT_NODE) {
          cursor += n.textContent.length;
        } else if (n.nodeName === 'MARK') {
          const end = cursor + n.textContent.length;
          if (end > cursor) {
            const previous = ranges.at(-1);
            if (previous?.[1] === cursor) previous[1] = end;
            else ranges.push([cursor, end]);
          }
          cursor = end;
        } else if (n.nodeName === 'BR') {
          cursor += 0;
        }
      });
      if (ranges.length) hl[i] = ranges;
      if (p.dataset.fold === '1' && p.classList.contains('foldable')) fold.push(i);
      // 急急急只认没完成的方框行；方框被拿掉、勾完了，留下的记号不算。
      if (p.dataset.pri === '1' && (p.dataset.check === '0' || p.dataset.check === '2')) pri.push(i);
      const starred = p.querySelector(':scope > .marker--star');
      if (starred) star[i] = starred.dataset.key || (starred.dataset.key = starKey());

      lines.push(linePrefix(p) + text);
    });
    // 一处都没收、没打星的贴不写这几样，正文和以前一模一样。
    const marks = { v: 1, hl };
    if (fold.length) marks.fold = fold;
    if (pri.length) marks.pri = pri;
    if (Object.keys(star).length) marks.star = star;
    if (noteStar) marks.starNote = noteStar;
    if (autoCarry) marks.autoCarry = true;
    if (skipReview) marks.skipReview = true;
    if (copySign) marks.copySign = copySign;
    return { text: lines.join('\n'), marks };
  }

  /** 一行写进正文时的行首：缩进、勾选框、标题、胶带、要点或序号。 */
  function linePrefix(p) {
    let prefix = INDENT.repeat(Math.max(0, Number(p.dataset.indent ?? 0)));
    if (p.dataset.check !== undefined) prefix += (CHECK_PREFIX[p.dataset.check] ?? CHECK_OFF) + ' ';
    if (p.dataset.head === '1') prefix += HEAD;
    if (p.dataset.tape === '1') prefix = TAPE + (TAPE_TINTS[Number(p.dataset.tapeTint) - 1] ?? '');
    if (p.dataset.mark) prefix += markerTextFor(p) + ' ';
    return prefix;
  }

  /** 一行里落在 range 里的字（只数用户写的字，序号、方框这些记号不算）。 */
  function textInRange(p, range) {
    let s = '';
    const walk = (node) => node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (!range.intersectsNode(n)) return;
        const from = n === range.startContainer ? range.startOffset : 0;
        const to = n === range.endContainer ? range.endOffset : n.textContent.length;
        s += n.textContent.slice(from, to);
      } else if (n.nodeName === 'MARK') walk(n);
    });
    walk(p);
    return s.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
  }

  /**
   * 选中复制（用户 11-25）：和「⋯」里的复制同一个样子，贴到聊天、Word 里都认得——
   * 勾选框、要点、序号、缩进带上，标题和胶带的记号去掉。一行从中间选起的，只带选中的字。马克笔是纸上的颜色，纯文字里带不走。
   */
  draft.addEventListener('copy', (e) => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !e.clipboardData) return;
    const range = sel.getRangeAt(0);
    if (!draft.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== draft) return;
    const paras = [...draft.querySelectorAll('p[data-line]')].filter((p) => range.intersectsNode(p));
    if (!paras.length) return;
    const lines = paras.map((p) => {
      if (p.dataset.block) return blockSource(p, true);
      let fromStart = true;
      if (p.contains(range.startContainer)) {
        const before = document.createRange();
        before.selectNodeContents(p);
        before.setEnd(range.startContainer, range.startOffset);
        fromStart = !textInRange(p, before);
      }
      return (fromStart ? linePrefix(p) : '') + textInRange(p, range);
    });
    e.preventDefault();
    e.clipboardData.setData('text/plain', copyableText(lines.join('\n')));
  }, { signal });

  /* ---------------- 纸页按键 ---------------- */

  /** 光标所在的段落；不在段落里返回 null。 */
  function caretPara(sel) {
    const range = sel.getRangeAt(0);
    let p = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentNode;
    while (p && p !== draft && p.nodeName !== 'P') p = p.parentNode;
    return p && p !== draft && !p.dataset.block ? p : null;
  }

  function checkMarkerOf(p) {
    return p.querySelector('.marker--check');
  }

  /** 光标到这一行行首之间的字。方框和标题图标不算字。 */
  function textBeforeCaret(p, range) {
    const r = document.createRange();
    r.selectNodeContents(p);
    r.setEnd(range.startContainer, range.startOffset);
    return r.toString().replace(/\u00a0/g, ' ');
  }

  /** 光标在方框之后（含紧贴方框右侧）。 */
  function caretAfterCheck(p, range) {
    const m = checkMarkerOf(p);
    if (!m) return false;
    const at = document.createRange();
    at.setStartAfter(m);
    at.collapse(true);
    return range.compareBoundaryPoints(Range.START_TO_START, at) >= 0;
  }

  /** 光标在方框之前（含行首）。 */
  function caretBeforeCheck(p, range) {
    const m = checkMarkerOf(p);
    if (!m) return false;
    const at = document.createRange();
    at.setStartBefore(m);
    at.collapse(true);
    return range.compareBoundaryPoints(Range.START_TO_START, at) <= 0;
  }

  /** 去掉一行的方框。行里没有字时补一个换行占位，行高不变。 */
  function dropCheck(p) {
    delete p.dataset.check;
    delete p.dataset.pri;
    checkMarkerOf(p)?.remove();
    if (!lineText(p) && !p.querySelector('br, mark')) p.append(document.createElement('br'));
  }

  function placeCaret(node, offset) {
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // 回车：从光标处拆开。勾选行按笔记本习惯：下一行带一个未勾的空方框；只有空方框时回车把方框去掉。
  draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || slash) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    if (!sel.isCollapsed) sel.getRangeAt(0).deleteContents();
    const live = sel.getRangeAt(0);
    const p = caretPara(sel);
    if (!p) return;
    e.preventDefault();

    const hasCheck = p.dataset.check !== undefined;
    const mark = p.dataset.mark;

    // 只有标识、没有字：回车把标识和缩进都去掉，变成左缘普通空行
    if (mark && !lineText(p).trim()) {
      delete p.dataset.mark;
      p.querySelector('.marker--ol, .marker--ul')?.remove();
      delete p.dataset.indent;
      p.style.paddingLeft = '';
      placeCaret(p, 0);
      renumber();
      app.state.schedule();
      app.photos.relayoutGaps();
      return;
    }

    // 只有空方框、没有字：回车去掉方框，变成普通空行，不再多出一行。
    if (hasCheck && !lineText(p).trim()) {
      dropCheck(p);
      placeCaret(p, 0);
      app.state.schedule();
      app.photos.relayoutGaps();
      return;
    }

    // 有字的勾选行，光标在方框之后：新行带一个未勾的空方框（已勾、标题都不继承）。
    const carryCheck = hasCheck && caretAfterCheck(p, live);

    const after = document.createRange();
    after.selectNodeContents(p);
    after.setStart(live.startContainer, live.startOffset);
    const frag = after.extractContents();
    [...frag.querySelectorAll('.marker')].forEach((m) => p.insertBefore(m, p.firstChild));
    // 光标在马克笔里回车会把标记拆成两半；空的那一半不留，否则新行多出一截颜色、也放不进光标。
    for (const m of [...frag.querySelectorAll('mark'), ...p.querySelectorAll('mark')]) if (!m.textContent) m.remove();

    const np = document.createElement('p');
    np.dataset.line = String(Date.now());
    let newMark = null;
    if (mark) {
      // 序号/要点：新行留在同一层，标识跟着走（序号由 renumber 续）
      np.dataset.mark = mark;
      if (p.dataset.indent) {
        np.dataset.indent = p.dataset.indent;
        np.style.paddingLeft = `${Number(p.dataset.indent) * 2}em`;
      }
      const nm = makeMarker(mark);
      if (mark === 'ul') nm.textContent = ulGlyph(Number(p.dataset.indent ?? 0) + 1);
      np.append(nm);
      newMark = nm;
    }
    let newCheck = null;
    if (carryCheck) {
      np.dataset.check = '0';
      newCheck = makeMarker('check');
      np.append(newCheck);
    }
    if (!frag.textContent && !frag.querySelector('mark')) np.append(document.createElement('br'));
    else np.append(frag);
    if (!lineText(p) && !p.querySelector('br, mark')) p.append(document.createElement('br'));
    // 要点收着的那一行：新行接在塞着的要点后面，不插进它们中间。
    const folded = p.dataset.fold === '1' && p.classList.contains('foldable') ? childrenOf(p) : [];
    (folded.at(-1) ?? p).after(np);
    // 序号/要点：新行留在同一层，序号接着数
    if (mark) renumber();

    const caret = document.createRange();
    // 光标放在新行的标识之后（勾选框、序号、要点），接着打字就写在符号后面。
    if (newCheck || newMark) caret.setStartAfter(newCheck || newMark);
    else caret.setStart(np, 0);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
    app.state.schedule();
    app.photos.relayoutGaps();
    // 回车是自己接管的，浏览器不会替我们跟着光标滚；新的一行落在看不见的地方时，把它滚进来。
    revealLine(np);
  });

  function revealLine(np) {
    // 只滚这张贴自己的内容区；scrollIntoView 会连外层一起滚，桌面贴的上沿和按钮就被推出窗口、再也滚不回来。
    const scroller = np.closest('.note-scroll');
    if (scroller) {
      const line = np.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (line.bottom > box.bottom) scroller.scrollTop += line.bottom - box.bottom;
      else if (line.top < box.top) scroller.scrollTop -= box.top - line.top;
    } else np.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // Tab / Shift+Tab：只改这一行的缩进层，一层 2em（两个汉字宽），靠左内边距画。
  draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.isComposing || slash) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const p = caretPara(sel);
    if (!p) return;
    e.preventDefault();
    const cur = Number(p.dataset.indent ?? 0);
    const next = e.shiftKey ? Math.max(0, cur - 1) : cur + 1;
    if (next === cur) return;
    if (next > 0) p.dataset.indent = String(next);
    else delete p.dataset.indent;
    p.style.paddingLeft = next ? `${next * 2}em` : '';
    const um = p.querySelector('.marker--ul');
    if (um) um.textContent = ulGlyph(next + 1);
    renumber();
    app.state.schedule();
    app.photos.relayoutGaps();
  });

  // 粘贴：只取纯文本，按换行拆成纸页自己的行。网页格式、背景色、字体全部丢掉。
  // 像 Markdown 的（AI 写的那种）一贴就换成手账的格式，字一个不动（用户 11-28，对照见 markdown.js）；
  // 纸页自己的行首记号（❖ 〓 ☐ • 1. 等）也当场认出来，不用等重开。
  function isBlankLine(p) {
    return !lineText(p).trim() && p.dataset.check === undefined && p.dataset.head !== '1'
      && p.dataset.tape !== '1' && !p.dataset.mark && !p.querySelector('mark.hl, .marker--star');
  }

  draft.addEventListener('paste', (e) => {
    if (app.state.phase() !== 'working') return;
    const clip = e.clipboardData || window.clipboardData;
    const raw = clip ? clip.getData('text/plain') : '';
    if (!raw) return;
    e.preventDefault();

    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const live = sel.getRangeAt(0);
    if (!draft.contains(live.commonAncestorContainer)) return;
    const p = caretPara(sel);
    if (!p) return;
    app.state.boundary?.(); // 粘之前的样子记成一步，Ctrl+Z 能退回来
    if (!sel.isCollapsed) live.deleteContents();

    const items = allowBlocks() ? pasteLines(raw.replace(/\u00a0/g, ' ')) : [{ line: raw.replace(/[\r\n]+/g, ' '), hl: [] }];
    const makeLine = item => item.block ? buildBlock(item.block, 0).p : buildLine(item.line, 0, { ranges: item.hl });
    if (!items.length) {
      app.state.schedule();
      return;
    }

    // 光标后面的字先摘出来，粘完接在最后一行末尾
    const after = document.createRange();
    after.selectNodeContents(p);
    after.setStart(live.startContainer, live.startOffset);
    const tail = after.extractContents();
    tail.querySelectorAll('.marker').forEach((m) => m.remove());

    // 第一行没有行首记号：接在光标处。有记号（标题、要点……）：光标这行空着就整行换掉，不空就另起一行。
    let anchor = p;
    let lastP = p;
    let rest = items;
    const first = parseLine(items[0].line);
    if (!items[0].block && first.check === null && !first.head && !first.tape && !first.indent && !first.mark) {
      appendBody(p, first.text, items[0].hl);
      rest = items.slice(1);
    } else if (isBlankLine(p)) {
      const np = makeLine(items[0]);
      p.replaceWith(np);
      anchor = np;
      lastP = np;
      rest = items.slice(1);
    }
    for (const item of rest) {
      const np = makeLine(item);
      anchor.after(np);
      anchor = np;
      lastP = np;
    }

    // 光标停在粘进来的最后一个字后面，原来光标后的字接在它后面
    if (lastP.dataset.block) {
      const afterBlock = buildLine('', 0);
      lastP.after(afterBlock);
      lastP = afterBlock;
    }
    const caret = document.createRange();
    caret.selectNodeContents(lastP);
    caret.collapse(false);
    if (tail.textContent || tail.querySelector('mark')) lastP.append(tail);

    // 重排行号，右键菜单和保存都按这个走
    [...draft.querySelectorAll('p[data-line]')].forEach((el, i) => {
      el.dataset.line = String(i);
    });
    sel.removeAllRanges();
    sel.addRange(caret);

    renumber();
    refreshFolds();
    app.state.schedule();
    app.state.boundary?.(); // 粘进来的单独记一步
    app.photos.relayoutGaps();
  });

  // 退格：光标在行首（标识之后、第一个字之前）先退一层缩进；已在左缘就去掉标识。
  draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Backspace' || e.isComposing) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const p = caretPara(sel);
    if (!p) return;
    const range = sel.getRangeAt(0);
    if (textBeforeCaret(p, range).trim() !== '') return;

    const level = Number(p.dataset.indent ?? 0);
    if (level > 0) {
      e.preventDefault();
      const next = level - 1;
      if (next > 0) {
        p.dataset.indent = String(next);
        p.style.paddingLeft = `${next * 2}em`;
      } else {
        delete p.dataset.indent;
        p.style.paddingLeft = '';
      }
      const um = p.querySelector('.marker--ul');
      if (um) um.textContent = ulGlyph(next + 1);
      renumber();
      app.state.schedule();
      app.photos.relayoutGaps();
      return;
    }

    if (p.dataset.mark) {
      e.preventDefault();
      delete p.dataset.mark;
      p.querySelector('.marker--ol, .marker--ul')?.remove();
      renumber();
      app.state.schedule();
      app.photos.relayoutGaps();
    }
  });

  // 退格：光标在方框和第一个字之间，只去掉方框，字一个不动。
  draft.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (e.key !== 'Backspace' || e.isComposing) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const p = caretPara(sel);
    if (!p || p.dataset.check === undefined) return;
    const range = sel.getRangeAt(0);
    if (!caretAfterCheck(p, range) || textBeforeCaret(p, range).trim() !== '') return;
    e.preventDefault();
    dropCheck(p);
    placeCaret(p, 0);
    app.state.schedule();
    app.photos.relayoutGaps();
  });

  // 删除：光标在方框前面，只去掉方框，字一个不动。
  draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' || e.isComposing) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const p = caretPara(sel);
    if (!p || p.dataset.check === undefined) return;
    const range = sel.getRangeAt(0);
    if (!caretBeforeCheck(p, range) || textBeforeCaret(p, range).trim() !== '') return;
    e.preventDefault();
    dropCheck(p);
    placeCaret(p, 0);
    app.state.schedule();
    app.photos.relayoutGaps();
  });

  // 双击空白也能落光标：整块纸面都可点
  draft.addEventListener('dblclick', (e) => {
    if (e.target.closest('.photo')) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    if (!draft.contains(r.startContainer)) {
      const p = draft.querySelector('p[data-line]');
      if (!p) return;
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });

  /* ---------------- 格式纸条：右键、行首「/」共用一张 ---------------- */
  /** 刚才那一下右键是用来收起纸条的。 */
  let rightClosed = false;

  // 右键：这一行能套的格式都在；马克笔管选中的字。
  draft.addEventListener('contextmenu', (e) => {
    // 纸条开着时再右键一下：收起，不再摊开（用户 11-25：不选一项也能关）。按下右键时 pointerdown 已经收了，这里只拦住别再摊开。
    if (rightClosed) { rightClosed = false; e.preventDefault(); return; }
    // 万一按下没收到（比如只来了右键菜单事件）：纸条还开着，就只收起、不再摊开。
    if (!menu.hidden && menuOwners.get(menu) === draft && menu.dataset.mode !== 'slash') { e.preventDefault(); hideMenu(); return; }
    const working = app.state.phase() === 'working';
    // 过去的日子：字不能改，右键只摊出「打星」一项（月历本里补星）。
    if (!working && !app.state.starOnly?.()) return;
    // 末尾那行空白（tail）还空着时不摊纸条；在里面打了字，它就是一行正经的字，照常能右键。
    const p = e.target.closest('p[data-line]');
    if (!p || p.dataset.block || (p.dataset.line === 'tail' && !lineText(p).trim())) return;
    e.preventDefault();
    openMenuAt(p, e.clientX, e.clientY, working ? 'context' : 'star');
  });

  function setItem(act, on) {
    const btn = menu.querySelector(`[data-act="${act}"]`);
    if (!btn) return;
    const caption = btn.querySelector('.slip-label') ?? btn;
    caption.dataset.msg = 'slip.' + act + (on ? 'On' : '');
    caption.textContent = NotePair.t(caption.dataset.msg);
    btn.classList.toggle('is-on', !!on);
  }

  /** 摊开纸条。mode：'context' 右键，'slash' 行首敲了「/」。 */
  function openMenuAt(p, x, y, mode) {
    menuOwners.set(menu, draft);
    if (mode !== 'slash') slash = null;
    menu.hidden = false;
    menu.dataset.mode = mode;
    menu.querySelectorAll('.slip-miss').forEach((b) => b.classList.remove('slip-miss'));
    menu.dataset.line = p.dataset.line;
    menuLine = p;
    const hasCheck = p.dataset.check !== undefined;
    setItem('check', hasCheck);
    setItem('ol', p.dataset.mark === 'ol');
    setItem('ul', p.dataset.mark === 'ul');
    setItem('head', p.dataset.head === '1');
    setItem('tape', p.dataset.tape === '1');
    // 高亮在纸条上叫「画重点」（用户 11-26：现在是加粗 + 波浪下划线，不再像马克笔）。
    setItem('tapecolor', false);
    setItem('flow', false);
    setItem('table', false);
    setItem('hl', false);
    setItem('unhl', false);
    const starred = !!p.querySelector(':scope > .marker--star');
    setItem('star', starred);
    // 右键先露出知识库，行首「/」仍默认选中勾选。两种入口共用这张纸条。
    const star = menu.querySelector('[data-act="star"]');
    if (mode === 'slash') menu.append(star);
    else menu.prepend(star);
    menu.scrollTop = 0;
    const urgent = p.dataset.pri === '1';
    setItem('pri', urgent);
    // 急急急只给还没完成的方框行（完成的设不了；用户 11-25）。
    const canUrge = hasCheck && p.dataset.check !== '1';
    for (const btn of menu.querySelectorAll('button[data-act]')) {
      const act = btn.dataset.act;
      // 行首没有选中的字，马克笔留在右键里；胶带色只给胶带行；过去的日子只给打星。
      btn.hidden = (!allowBlocks() && (act === 'table' || act === 'flow')) || (act === 'tapecolor' && p.dataset.tape !== '1') || (mode === 'slash' && (act === 'hl' || act === 'unhl'))
        || (act === 'pri' && !canUrge) || (mode === 'star' && act !== 'star')
        || (act === 'star' && app.state.allowStar && !app.state.allowStar());
    }
    if (mode === 'slash') filterSlash('');
    else menu.querySelectorAll('.is-active').forEach((b) => b.classList.remove('is-active'));
    placeMenu(x, y);
  }

  /** 纸条放在点的位置（或光标下面）；放不下就往上、往左挪，整张都留在窗口里。 */
  function placeMenu(x, y, above = y) {
    const w = menu.offsetWidth || 150;
    const h = menu.offsetHeight || 220;
    menu.style.left = `${Math.max(4, Math.min(window.innerWidth - w - 4, x))}px`;
    const top = y + h + 4 > window.innerHeight ? above - h - 4 : y;
    menu.style.top = `${Math.max(4, Math.min(window.innerHeight - h - 4, top))}px`;
  }

  function hideMenu() {
    if (menuOwners.get(menu) !== draft) return;
    menu.hidden = true;
    menuLine = null;
    menu.querySelectorAll('[data-block-act]').forEach(b => b.remove());
    delete menu.dataset.mode;
    menuOwners.delete(menu);
    slash = null;
  }

  menu.addEventListener('mousedown', (e) => {
    if (menuOwners.get(menu) === draft) e.preventDefault();
  }, { signal }); // 别让选区丢掉

  menu.addEventListener('pointermove', (e) => {
    if (menuOwners.get(menu) !== draft || !slash) return;
    const btn = e.target.closest('button[data-act]');
    if (btn && !btn.hidden) setActive(btn);
  }, { signal });

  menu.addEventListener('click', (e) => {
    if (menuOwners.get(menu) !== draft) return;
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const p = menuLine;
    if (!p) return;
    // 过去的日子：只改星，走只记星的那条路。
    if (menu.dataset.mode === 'star') {
      if (btn.dataset.act !== 'star' || !app.state.starOnly?.()) return;
      applyAct(p, 'star');
      hideMenu();
      app.state.starsChanged?.();
      return;
    }
    if (app.state.phase() !== 'working') return;
    if (slash) applySlash(p, btn.dataset.act);
    else {
      applyAct(p, btn.dataset.act);
      hideMenu();
      app.state.schedule();
    }
  }, { signal });

  /** 给一行套上（或去掉）一种格式。右键、「/」、行首写法都走这里。 */
  function applyAct(p, act) {
    if (act === 'table' || act === 'flow') return insertBlock(p, act);
    // 打星：行首外面一颗星；再点一次取消。不动这一行别的格式。
    if (act === 'star') {
      const marks = p.querySelectorAll(':scope > .marker--star');
      if (marks.length) marks.forEach((m) => m.remove());
      else {
        // 刚打上的那一颗贴上去时弹一下；重画出来的不弹。
        const star = starMarker(starKey());
        star.classList.add('is-fresh');
        p.prepend(star);
      }
      return;
    }
    // 急急急：只给没完成的方框行，再点一次就是不急。
    if (act === 'pri') {
      if (p.dataset.check === undefined || p.dataset.check === '1') return;
      if (p.dataset.pri === '1') delete p.dataset.pri;
      else p.dataset.pri = '1';
      return;
    }
    // 勾选：菜单管“有没有方框”，方框自己管“勾不勾”。方框要排在让位块后面，不然字会钻回图下。
    if (act === 'check') {
      if (p.dataset.check === undefined) {
        delete p.dataset.tape; delete p.dataset.tapeTint;
        p.dataset.check = '0';
        p.insertBefore(makeMarker('check'), afterGhosts(p));
      } else {
        delete p.dataset.check;
        delete p.dataset.fold;
        delete p.dataset.pri;
        p.querySelector('.marker--check')?.remove();
      }
      return;
    }

    // 胶带换色：自动 → 四种颜色 → 回到自动。
    if (act === 'tapecolor') {
      if (p.dataset.tape === '1') {
        const next = (Number(p.dataset.tapeTint) || 0) + 1;
        if (next > TAPE_TINTS.length) delete p.dataset.tapeTint;
        else p.dataset.tapeTint = String(next);
      }
      return;
    }

    // 胶带：这一行变成从纸边贴出来的一条胶带，把贴分成几块；带上可以写字。
    if (act === 'tape') {
      if (p.dataset.tape === '1') { delete p.dataset.tape; delete p.dataset.tapeTint; }
      else {
        if (p.dataset.check !== undefined) dropCheck(p);
        delete p.dataset.head; delete p.dataset.mark; delete p.dataset.indent; delete p.dataset.fold;
        p.style.paddingLeft = '';
        p.querySelectorAll('.marker:not(.marker--star)').forEach((m) => m.remove());
        p.dataset.tape = '1';
        renumber();
      }
      app.photos.relayoutGaps();
      return;
    }

    // 标题：这一行字稍大，后面一块蜡笔涂色
    if (act === 'head') {
      delete p.dataset.tape;
      if (p.dataset.head === '1') {
        delete p.dataset.head;
        p.querySelector('.marker--head')?.remove();
      } else {
        p.dataset.head = '1';
        const anchor = afterGhosts(p);
        const first = anchor && anchor.classList?.contains('marker--check') ? anchor : null;
        if (first) first.after(makeMarker('head'));
        else p.insertBefore(makeMarker('head'), anchor);
      }
      return;
    }

    // 序号 / 要点：点一次设上，再点一次去掉；设成它就拿走勾选
    if (act === 'ol' || act === 'ul') {
      if (p.dataset.mark === act) {
        delete p.dataset.mark;
        p.querySelector('.marker--ol, .marker--ul')?.remove();
      } else {
        delete p.dataset.check;
        delete p.dataset.fold;
        delete p.dataset.tape; delete p.dataset.tapeTint;
        p.querySelector('.marker--check')?.remove();
        p.dataset.mark = act;
        p.querySelector('.marker--ol, .marker--ul')?.remove();
        const m = makeMarker(act);
        if (act === 'ul') m.textContent = ulGlyph(Number(p.dataset.indent ?? 0) + 1);
        p.insertBefore(m, afterGhosts(p));
      }
      renumber();
      return;
    }

    if (act === 'hl' || act === 'unhl') {
      if (!changeHighlight(act, p) && act === 'hl') app.setStatus(() => NotePair.t('block.selectText'));
    }
  }

  /**
   * 点空白处收起菜单；开着时按下右键也收，并记下这一下，接着来的右键菜单事件就不再摊开。
   * 在捕获阶段听：贴自己的按下会拦住冒泡（选中贴用），不然在贴里按右键这里收不到（用户 11-25 检核：再右键成了关了又开）。
   */
  document.addEventListener('pointerdown', (e) => {
    rightClosed = false;
    if (menu.hidden || menu.contains(e.target) || menuOwners.get(menu) !== draft) return;
    if (e.button === 2 && menu.dataset.mode !== 'slash') rightClosed = true;
    hideMenu();
  }, { signal, capture: true });
  // 右键、补星摊开的纸条：Esc 收起；窗口失去焦点（桌面贴上点到窗口外面）也收起。
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || menu.hidden || menu.dataset.mode === 'slash' || menuOwners.get(menu) !== draft) return;
    e.preventDefault();
    hideMenu();
  }, { signal });
  window.addEventListener('blur', () => { if (!menu.hidden && menu.dataset.mode !== 'slash') hideMenu(); }, { signal });

  /* ---------------- 行首「/」：摊开格式纸条 ---------------- */
  // 只认一行开头的「/」。句子中间的「/」永远只是字。
  // 接着打字是在纸条里找（「/勾」「/gx」）；对不上任何一项，纸条悄悄收起，字照常留着。

  const SLASH_WORDS = {
    check: ['勾选', 'gx', 'todo', 'check'],
    ol: ['序号', 'xh', 'ol', 'number'],
    ul: ['要点', 'yd', 'ul', 'list'],
    head: ['标题', 'bt', 'title', 'head'],
    tape: ['胶带', 'jd', 'tape'],
    table: ['表格', 'bg', 'table'],
    flow: ['流程图', 'lct', 'flow'],
    pri: ['急急急', '急', '不急', 'jjj', 'ji', 'urgent'],
    tapecolor: ['胶带色', 'jds', 'color'],
    // 「打星」是术语，一眼看不出做什么（用户 11-25）：界面上叫「请熊搬进知识库」，老叫法也认得。
    star: ['请熊搬进知识库', '搬', '知识库', 'bj', 'zsk', 'banjin', '打星', '星', 'dx', 'xing', 'star'],
  };

  function slashItems() {
    return [...menu.querySelectorAll('button[data-act]')].filter((b) => !b.hidden && !b.classList.contains('slip-miss'));
  }

  function setActive(btn) {
    menu.querySelectorAll('.is-active').forEach((b) => b.classList.remove('is-active'));
    btn?.classList.add('is-active');
  }

  /** 按「/」后面打的字筛纸条；一项都对不上就返回 false。 */
  function filterSlash(query) {
    const q = query.trim().toLowerCase();
    for (const btn of menu.querySelectorAll('button[data-act]')) {
      const words = SLASH_WORDS[btn.dataset.act] ?? [];
      const label = (btn.querySelector('.slip-label') ?? btn).textContent;
      const hit = !q || label.includes(q) || words.some((w) => w.startsWith(q));
      btn.classList.toggle('slip-miss', !hit);
    }
    const items = slashItems();
    const keep = items.find((b) => b.classList.contains('is-active'));
    setActive(keep ?? items[0]);
    return items.length > 0;
  }

  /** 光标前面、这一行里用户写的字（方框、序号这些标识不算）。 */
  function typedBeforeCaret(p, range) {
    const r = document.createRange();
    r.selectNodeContents(p);
    r.setEnd(range.startContainer, range.startOffset);
    const frag = r.cloneContents();
    frag.querySelectorAll('.marker').forEach((m) => m.remove());
    return frag.textContent.replace(/ /g, ' ');
  }

  /** 把光标前面这一截字擦掉（只在这一截就是行首写的全部时用），光标留在标识后面。 */
  function eraseTyped(p, range) {
    const r = document.createRange();
    const marks = p.querySelectorAll(':scope > .marker');
    if (marks.length) r.setStartAfter(marks[marks.length - 1]);
    else r.setStart(p, 0);
    r.setEnd(range.startContainer, range.startOffset);
    r.deleteContents();
    for (const m of p.querySelectorAll('mark')) if (!m.textContent) m.remove();
    if (!lineText(p) && !p.querySelector('br')) p.append(document.createElement('br'));
  }

  function caretAfterMarks(p) {
    const marks = p.querySelectorAll(':scope > .marker');
    const next = marks.length ? marks[marks.length - 1].nextSibling : p.firstChild;
    if (next && next.nodeType === Node.TEXT_NODE) placeCaret(next, 0);
    else placeCaret(p, marks.length);
  }

  /** 光标在不在「/…」的后面；在就返回「/」后面打的字。 */
  function slashQuery() {
    const sel = window.getSelection();
    if (!slash || !sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const p = caretPara(sel);
    if (p !== slash.p) return null;
    const typed = typedBeforeCaret(p, sel.getRangeAt(0));
    return typed.startsWith('/') ? typed.slice(1) : null;
  }

  function openSlash(p) {
    const sel = window.getSelection();
    const range = sel.getRangeAt(0);
    let box = range.getBoundingClientRect();
    if (!box.height) box = p.getBoundingClientRect();
    slash = { p };
    openMenuAt(p, box.left, box.bottom + 4, 'slash');
    placeMenu(box.left, box.bottom + 4, box.top);
  }

  function updateSlash() {
    if (!slash) return;
    const query = slashQuery();
    if (query === null || !filterSlash(query)) hideMenu();
  }

  function applySlash(p, act) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && slashQuery() !== null) {
      app.state.boundary?.();
      eraseTyped(p, sel.getRangeAt(0));
    }
    hideMenu();
    applyAct(p, act);
    if (act !== 'table' && act !== 'flow') caretAfterMarks(p);
    refreshFolds();
    app.state.boundary?.(); // 套格式单独记一步，接着打的字是下一步
    app.state.schedule();
    app.photos.relayoutGaps();
  }

  // 纸条开着时：↑↓ 挑，回车套上，Esc 收起。要排在回车拆行之前。
  draft.addEventListener('keydown', (e) => {
    if (!slash || e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = slashItems();
      const at = items.findIndex((b) => b.classList.contains('is-active'));
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(items[(at + step + items.length) % items.length]);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      const btn = slashItems().find((b) => b.classList.contains('is-active'));
      const p = slash.p;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (btn && p.isConnected) applySlash(p, btn.dataset.act);
      else hideMenu();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hideMenu();
    }
  });
  draft.addEventListener('keyup', (e) => {
    if (slash && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) updateSlash();
  });
  draft.addEventListener('focusout', () => { if (slash) hideMenu(); });

  /* ---------------- 行首写法：打完就变，什么都不冒出来 ---------------- */
  // 勾选框打完就变，不用空格：「[]」「[ ]」「【】」是空方框，「[x]」是勾好的。要点行、序号行上打也直接换成方框。
  // 另外三种要先敲一个空格才变（「- 」「* 」要点，「1. 」序号，「# 」标题）：不然「#22」「-3度」「1.5倍」会被变走。
  // 这三种只在还没有任何格式的普通行上变。变完按 Ctrl+Z 退回打的原字。
  const INSTANT = [
    [/^(\[ ?\]|【 ?】)$/, 'check'],
    [/^\[[xX]\]$/, 'checked'],
    [/^(\[-\]|【-】)$/, 'doing'], // 进行中（用户 11-25）
  ];
  const SPACED = [
    [/^[-*] $/, 'ul'],
    [/^\d{1,3}[.。] $/, 'ol'],
    [/^# $/, 'head'],
  ];

  /** 光标所在这一行，要不要按行首写法变。spaced：刚敲的是空格。 */
  function tryQuiet(p, range, spaced) {
    if (p.dataset.check !== undefined || p.dataset.head === '1' || p.dataset.tape === '1') return false;
    const typed = typedBeforeCaret(p, range);
    let rule = null;
    let end = range;
    if (spaced) {
      if (!p.dataset.mark) rule = SPACED.find(([re]) => re.test(typed));
    } else {
      rule = INSTANT.find(([re]) => re.test(typed));
      // 输入法自动配对时光标落在「【|】」中间：整行就是一对括号也算，连光标后面那半一起擦掉。
      if (!rule) {
        const whole = lineText(p);
        rule = INSTANT.find(([re]) => re.test(whole)) ?? null;
        if (rule) { end = document.createRange(); end.selectNodeContents(p); end.collapse(false); }
      }
    }
    if (!rule) return false;
    app.state.boundary?.(); // 先把打的原字记成一步，Ctrl+Z 能退回来
    eraseTyped(p, end);
    const act = rule[1] === 'checked' || rule[1] === 'doing' ? 'check' : rule[1];
    if (act === 'check' && p.dataset.mark) {
      // 要点、序号行换成方框：标识拿走，缩进留着，正好是一条子任务。
      delete p.dataset.mark;
      p.querySelector('.marker--ol, .marker--ul')?.remove();
      renumber();
    }
    applyAct(p, act);
    if (rule[1] === 'checked') p.dataset.check = '1';
    if (rule[1] === 'doing') p.dataset.check = '2';
    caretAfterMarks(p);
    app.state.boundary?.(); // 变格式单独记一步，接着打的字是下一步
    refreshFolds();
    app.photos.relayoutGaps();
    return true;
  }

  // 打字的时候看两件事：行首是不是刚敲了「/」，或者刚打完一个行首写法。要排在记脏之前。
  draft.addEventListener('input', (e) => {
    if (app.state.phase() !== 'working' || e.isComposing) return;
    if (slash) { updateSlash(); return; }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const p = caretPara(sel);
    if (!p || e.inputType !== 'insertText') return;
    const range = sel.getRangeAt(0);
    if (e.data === '/' && typedBeforeCaret(p, range) === '/') { openSlash(p); return; }
    if (e.data === ' ') tryQuiet(p, range, true);
    else if (/[\]】]$/.test(e.data ?? '')) tryQuiet(p, range, false);
  });
  // 中文输入法打出来的「【】」走的是输入法提交；等这一轮提交收尾（编辑器记完这一笔）再看要不要变方框。
  draft.addEventListener('compositionend', (e) => {
    if (e.target.closest('[data-block]')) return;
    if (slash) { updateSlash(); return; }
    if (!/[\]】]/.test(e.data ?? '')) return;
    setTimeout(() => {
      if (app.state.phase() !== 'working') return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const p = caretPara(sel);
      if (p && draft.contains(p)) tryQuiet(p, sel.getRangeAt(0), false);
    }, 0);
  });

  /* ---------------- 勾选项的要点：收起 / 摊开 ---------------- */
  // 一行勾选底下、缩进比它深的行，是它的要点。点行尾的小折角，要点塞进这一行底下；再点抽出来。
  // 只在他自己点的时候收，勾上不自动收。收没收记在 marks.fold（行号），和马克笔范围同一个属性；
  // 一处都没收的贴，正文和以前一模一样。

  function indentOf(p) { return Number(p.dataset.indent ?? 0); }

  /** 一行底下的要点：紧跟着、缩进比它深的行。 */
  function childrenOf(p) {
    const out = [];
    const level = indentOf(p);
    for (let n = p.nextElementSibling; n; n = n.nextElementSibling) {
      if (!n.matches?.('p[data-line]')) continue;
      if (indentOf(n) <= level) break;
      out.push(n);
    }
    return out;
  }

  function caretLine() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !draft.contains(sel.anchorNode)) return null;
    return caretPara(sel);
  }

  /** 按 data-fold 重算哪几行能收、哪几行正塞着。光标所在的行不会被塞进去：那样就先摊开。 */
  function refreshFolds() {
    const here = caretLine();
    let owner = null;
    for (const p of draft.querySelectorAll('p[data-line]')) {
      const level = indentOf(p);
      if (owner && level > indentOf(owner)) {
        if (p === here) { delete owner.dataset.fold; refreshFolds(); return; }
        p.classList.add('tucked');
        p.classList.remove('foldable', 'fold-hot');
        continue;
      }
      owner = null;
      p.classList.remove('tucked');
      const foldable = p.dataset.check !== undefined && childrenOf(p).length > 0;
      p.classList.toggle('foldable', foldable);
      if (!foldable) { delete p.dataset.fold; p.classList.remove('fold-hot'); }
      else if (p.dataset.fold === '1') owner = p;
    }
  }

  const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  /** 收起或摊开一行的要点。fold 不传就是翻过来。 */
  function setFold(p, fold = p.dataset.fold !== '1') {
    if (!p.classList.contains('foldable') || (p.dataset.fold === '1') === fold) return;
    const kids = childrenOf(p);
    app.state.boundary?.();
    if (fold) {
      // 光标在要塞进去的要点里：先挪到这一行末尾
      const here = caretLine();
      if (here && kids.includes(here)) {
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }
      p.dataset.fold = '1';
      if (!calm()) for (const k of kids) k.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-.4em) scaleY(.7)' }], { duration: 140, easing: 'ease-in' });
      // 记下来要等塞好之后：记的时候会按 data-fold 重算，太早就看不到收的那一下。
      const done = () => { refreshFolds(); app.photos.relayoutGaps(); app.state.schedule(); };
      if (calm()) done(); else setTimeout(done, 130);
    } else {
      delete p.dataset.fold;
      refreshFolds();
      app.photos.relayoutGaps();
      if (!calm()) for (const k of childrenOf(p)) k.animate([{ opacity: 0, transform: 'translateY(-.4em) scaleY(.7)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.3, 1.3, .6, 1)' });
      app.state.schedule();
    }
  }

  /** 整张一起：fold 为 true 全收起，false 全摊开。 */
  function setAllFolds(fold) {
    refreshFolds();
    app.state.boundary?.();
    const lines = [...draft.querySelectorAll('p.foldable')];
    if (fold) {
      const here = caretLine();
      const owner = here && lines.find((p) => childrenOf(p).includes(here));
      if (owner) { const r = document.createRange(); r.selectNodeContents(owner); r.collapse(false); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    }
    for (const p of lines) {
      if (fold) p.dataset.fold = '1';
      else delete p.dataset.fold;
    }
    refreshFolds();
    app.photos.relayoutGaps();
    app.state.schedule();
  }

  function foldInfo() {
    refreshFolds();
    const lines = [...draft.querySelectorAll('p.foldable')];
    return { foldable: lines.length, folded: lines.filter((p) => p.dataset.fold === '1').length };
  }

  /** 点到的是不是行尾的小折角：能收的那一行，最右边一小块、第一行字的高度里。 */
  function foldHit(e) {
    const p = e.target.closest?.('p.foldable');
    if (!p || !draft.contains(p)) return null;
    const box = p.getBoundingClientRect();
    const line = parseFloat(getComputedStyle(p).lineHeight) || 26;
    if (e.clientX < box.right - 26 || e.clientY > box.top + line + 2) return null;
    return p;
  }

  draft.addEventListener('pointerdown', (e) => {
    const p = foldHit(e);
    if (!p) return;
    e.preventDefault(); // 不落光标、不拖贴
    e.stopPropagation();
    setFold(p);
  });
  draft.addEventListener('pointermove', (e) => {
    const p = foldHit(e);
    for (const hot of draft.querySelectorAll('p.fold-hot')) if (hot !== p) hot.classList.remove('fold-hot');
    p?.classList.add('fold-hot');
  });
  draft.addEventListener('pointerleave', () => draft.querySelectorAll('p.fold-hot').forEach((p) => p.classList.remove('fold-hot')));

  // 收着的那一行：在行末按 Delete、或在下一行行首按退格，会把字并进看不见的要点里。先摊开给他看。
  draft.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || (e.key !== 'Backspace' && e.key !== 'Delete')) return;
    if (app.state.phase() !== 'working') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const p = caretPara(sel);
    if (!p) return;
    const range = sel.getRangeAt(0);
    let owner = null;
    if (e.key === 'Backspace' && typedBeforeCaret(p, range) === '' && p.previousElementSibling?.classList.contains('tucked')) {
      for (let n = p.previousElementSibling; n; n = n.previousElementSibling) if (!n.classList.contains('tucked')) { owner = n; break; }
    } else if (e.key === 'Delete' && p.dataset.fold === '1' && p.classList.contains('foldable')) {
      const after = document.createRange();
      after.selectNodeContents(p);
      after.setStart(range.startContainer, range.startOffset);
      if (!after.toString().trim()) owner = p;
    }
    if (!owner) return;
    e.preventDefault();
    setFold(owner, false);
  });

  /** 拆开选区两边的文字，保留它们原有的重点和换行。 */
  function changeHighlightPart({ node, range, marked }, on) {
    if (marked === on) return range;
    const before = document.createRange();
    before.selectNodeContents(node);
    before.setEnd(range.startContainer, range.startOffset);
    const after = document.createRange();
    after.selectNodeContents(node);
    after.setStart(range.endContainer, range.endOffset);
    const head = before.cloneContents();
    const middle = range.cloneContents();
    const tail = after.cloneContents();
    // 早先反复画重点可能叠了两层，取消时一起剥掉。
    for (const mark of middle.querySelectorAll('mark.hl')) mark.replaceWith(...mark.childNodes);
    const first = middle.firstChild;
    const last = middle.lastChild;
    node.replaceWith(marked && head.textContent ? makeHighlight(head) : head,
      on ? makeHighlight(middle) : middle,
      marked && tail.textContent ? makeHighlight(tail) : tail);
    range.setStartBefore(first);
    range.setEndAfter(last);
    return range;
  }

  /** 格式纸条管右键所在行，快捷键可以一起处理同一张贴里选中的几行。 */
  function changeHighlight(action, line) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    const selected = sel.getRangeAt(0);
    if (!(line ?? draft).contains(selected.commonAncestorContainer)) return false;
    const lines = line ? [line] : draft.querySelectorAll('p[data-line]:not(.tucked)');
    const parts = [];
    for (const p of lines) {
      if (!selected.intersectsNode(p)) continue;
      for (const node of p.childNodes) {
        const marked = node.nodeName === 'MARK';
        if ((!marked && node.nodeType !== Node.TEXT_NODE) || !selected.intersectsNode(node)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (node.contains(selected.startContainer)) range.setStart(selected.startContainer, selected.startOffset);
        if (node.contains(selected.endContainer)) range.setEnd(selected.endContainer, selected.endOffset);
        if (range.toString()) parts.push({ node, range, marked });
      }
    }
    if (!parts.length) return false;
    const on = action === 'hl' || (action === 'toggle' && parts.some(({ marked }) => !marked));
    if (parts.every(({ marked }) => marked === on)) return true;
    const backward = sel.anchorNode === selected.endContainer && sel.anchorOffset === selected.endOffset;
    app.state.boundary();
    const ranges = parts.map(part => changeHighlightPart(part, on));
    const start = ranges[0];
    const end = ranges.at(-1);
    if (backward) sel.setBaseAndExtent(end.endContainer, end.endOffset, start.startContainer, start.startOffset);
    else sel.setBaseAndExtent(start.startContainer, start.startOffset, end.endContainer, end.endOffset);
    app.state.boundary();
    return true;
  }

  draft.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'b'
      || e.isComposing || e.defaultPrevented || app.state.phase() !== 'working') return;
    e.preventDefault(); // 拦住浏览器自己的粗体，连按住不放时也一样。
    if (!e.repeat && !slash && changeHighlight('toggle')) hideMenu();
  }, { signal });

  // 打字：先记脏，再按图的高度重排
  draft.addEventListener('input', () => {
    app.state.schedule();
    app.photos.relayoutGaps();
  });

  /** 整张星：读、改。改完由外面决定怎么记（今天照常记一步；过去的日子只记星）。 */
  const noteStarred = () => noteStar;
  function setNoteStar(on) { noteStar = on ? (noteStar || starKey()) : ''; }
  const noteAutoCarry = () => autoCarry;
  function setNoteAutoCarry(on) { autoCarry = !!on; }
  const noteSkipReview = () => skipReview;
  function setNoteSkipReview(on) { skipReview = !!on; }
  const noteCopySign = () => copySign;
  function setNoteCopySign(name) { copySign = name; }

  return {
    renderDraft, serialize, hideMenu, foldInfo, setAllFolds, noteStarred, setNoteStar,
    noteAutoCarry, setNoteAutoCarry, noteSkipReview, setNoteSkipReview,
    noteCopySign, setNoteCopySign,
    copyText: () => copyableText(serialize(true).text),
  };
}
