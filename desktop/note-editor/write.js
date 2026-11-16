// 纸页书写：勾选、标题、马克笔、回车 / 退格 / 删除、右键菜单、正文序列化。
// 勾选和标题写成正文前缀（☐ / ☑ / ❖），马克笔范围按行存进文档属性。
import { lineText, afterGhosts } from './shared.js';

const CHECK_OFF = '\u2610'; // ☐
const CHECK_ON = '\u2611'; // ☑
const HEAD = '\u2756'; // ❖ 标题用的小图标
const TAPE = '\u3013'; // 〓 贴内的胶带分隔行：一条有高度的带子，上面可以写字
// 胶带后面紧跟 ①–④ 表示用户自己挑的颜色；没有就是按位置自动轮换。
const TAPE_TINTS = ['\u2460', '\u2461', '\u2462', '\u2463'];
const menuOwners = new WeakMap();

export function createWrite(app, signal) {
  const { draft, menu } = app.els;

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
        p.dataset.check = p.dataset.check === '1' ? '0' : '1';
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
    const cm = /^([\u2610\u2611])\s?/.exec(text);
    if (cm) {
      check = cm[1] === CHECK_ON;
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
      // 普通行、空行把整段编号打断；更深的子项不算打断
      if (p.dataset.mark !== 'ol') {
        for (const k of Object.keys(counters)) delete counters[k];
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

  function renderDraft(text, marks) {
    const lines = (text ?? '').split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    if (!lines.length) lines.push('');

    const hlByLine = (marks && marks.hl) || {};
    draft.textContent = '';

    lines.forEach((raw, i) => {
      const { text: body, check, head, tape, tint, indent, mark } = parseLine(raw);
      const p = document.createElement('p');
      p.dataset.line = String(i);
      if (indent) {
        p.dataset.indent = String(indent);
        p.style.paddingLeft = `${indent * 2}em`;
      }
      if (check !== null) p.dataset.check = check ? '1' : '0';
      if (head) p.dataset.head = '1';
      if (tape) p.dataset.tape = '1';
      if (tape && tint) p.dataset.tapeTint = String(tint);
      if (mark) p.dataset.mark = mark;
      if (check !== null) p.append(makeMarker('check'));
      if (head) p.append(makeMarker('head'));
      if (mark === 'ul') {
        const m = makeMarker('ul');
        m.textContent = ulGlyph((indent ?? 0) + 1);
        p.append(m);
      } else if (mark === 'ol') {
        p.append(makeMarker('ol'));
      }

      const ranges = Array.isArray(hlByLine[i]) ? hlByLine[i] : [];
      if (ranges.length && body) {
        let cursor = 0;
        ranges
          .filter((r) => Array.isArray(r) && r[1] > r[0])
          .sort((a, b) => a[0] - b[0])
          .forEach(([s, e]) => {
            if (s > cursor) p.append(document.createTextNode(body.slice(cursor, s)));
            const mark = document.createElement('mark');
            mark.className = 'hl';
            mark.textContent = body.slice(s, e);
            p.append(mark);
            cursor = e;
          });
        if (cursor < body.length) p.append(document.createTextNode(body.slice(cursor)));
      } else {
        p.append(document.createTextNode(body));
      }
      draft.append(p);
    });

    // 末尾留一行空白，方便在最后一行下面直接双击写
    const tail = document.createElement('p');
    tail.dataset.line = 'tail';
    tail.append(document.createElement('br'));
    draft.append(tail);

    renumber();
  }

  /* ---------------- 序列化 ---------------- */

  function serialize() {
    const paras = [...draft.querySelectorAll('p[data-line]')];
    const lines = [];
    const hl = {};
    paras.forEach((p, i) => {
      let text = lineText(p);
      // 末行哨兵：完全空且没有标记就跳过（除非它是唯一一行）
      const hasCheck = p.dataset.check !== undefined;
      const hasHead = p.dataset.head === '1';
      const hasTape = p.dataset.tape === '1';
      if (!text && !hasCheck && !hasHead && !hasTape && i === paras.length - 1) return;

      // 高亮范围：按文本节点数格子
      const ranges = [];
      let cursor = 0;
      p.childNodes.forEach((n) => {
        if (n.nodeType === Node.TEXT_NODE) {
          cursor += n.textContent.length;
        } else if (n.nodeName === 'MARK') {
          const len = n.textContent.length;
          if (len) ranges.push([cursor, cursor + len]);
          cursor += len;
        } else if (n.nodeName === 'BR') {
          cursor += 0;
        }
      });
      if (ranges.length) hl[i] = ranges;

      const indent = Number(p.dataset.indent ?? 0);
      let prefix = INDENT.repeat(Math.max(0, indent));
      if (hasCheck) prefix += (p.dataset.check === '1' ? CHECK_ON : CHECK_OFF) + ' ';
      if (hasHead) prefix += HEAD;
      if (hasTape) prefix = TAPE + (TAPE_TINTS[Number(p.dataset.tapeTint) - 1] ?? '');
      if (p.dataset.mark) prefix += markerTextFor(p) + ' ';
      lines.push(prefix + text);
    });
    return { text: lines.join('\n'), marks: { v: 1, hl } };
  }

  /* ---------------- 纸页按键 ---------------- */

  /** 光标所在的段落；不在段落里返回 null。 */
  function caretPara(sel) {
    const range = sel.getRangeAt(0);
    let p = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentNode;
    while (p && p !== draft && p.nodeName !== 'P') p = p.parentNode;
    return p && p !== draft ? p : null;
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
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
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
    p.after(np);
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
    // 只滚这张贴自己的内容区；scrollIntoView 会连外层一起滚，桌面贴的上沿和按钮就被推出窗口、再也滚不回来。
    const scroller = np.closest('.note-scroll');
    if (scroller) {
      const line = np.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (line.bottom > box.bottom) scroller.scrollTop += line.bottom - box.bottom;
      else if (line.top < box.top) scroller.scrollTop -= box.top - line.top;
    } else np.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  // Tab / Shift+Tab：只改这一行的缩进层，一层 2em（两个汉字宽），靠左内边距画。
  draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.isComposing) return;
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
    if (!sel.isCollapsed) live.deleteContents();

    const text = raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    const parts = text.split('\n');

    // 光标后面的字先摘出来，粘完接在最后一行
    const after = document.createRange();
    after.selectNodeContents(p);
    after.setStart(live.startContainer, live.startOffset);
    const tail = after.extractContents();

    // 第一段接在光标处（从光标处拆开）
    const first = document.createTextNode(parts[0] ?? '');
    live.insertNode(first);

    // 其余各段各自成一行，都是纸页自己的 p[data-line]
    let anchor = p;
    let lastP = p;
    for (let i = 1; i < parts.length; i++) {
      const np = document.createElement('p');
      np.dataset.line = '0';
      np.append(document.createTextNode(parts[i]));
      anchor.after(np);
      anchor = np;
      lastP = np;
    }

    if (tail.textContent || tail.querySelector('mark')) {
      const tailP = document.createElement('p');
      tailP.dataset.line = '0';
      tailP.append(tail);
      anchor.after(tailP);
      lastP = tailP;
    }

    // 重排行号，右键菜单和保存都按这个走
    [...draft.querySelectorAll('p[data-line]')].forEach((el, i) => {
      el.dataset.line = String(i);
    });

    const caret = document.createRange();
    const lastNode = lastP.lastChild;
    if (lastNode) caret.setStart(lastNode, lastNode.textContent ? lastNode.textContent.length : 0);
    else caret.setStart(lastP, 0);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);

    app.state.schedule();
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

  /* ---------------- 右键菜单 ---------------- */

  // 右键：只有四项
  draft.addEventListener('contextmenu', (e) => {
    if (app.state.phase() !== 'working') return;
    const p = e.target.closest('p[data-line]');
    if (!p) return;
    e.preventDefault();
    openMenuAt(p, e.clientX, e.clientY);
  });

  function openMenuAt(p, x, y) {
    menuOwners.set(menu, draft);
    menu.hidden = false;
    menu.dataset.line = p.dataset.line;
    menu.style.left = `${Math.min(window.innerWidth - 150, x)}px`;
    menu.style.top = `${Math.max(4, Math.min(window.innerHeight - 220, y))}px`;
    menu.querySelector('[data-act="check"]').textContent = p.dataset.check === '1' ? '取消勾选' : '勾选';
    menu.querySelector('[data-act="head"]').textContent = p.dataset.head === '1' ? '取消标题' : '设为标题';
    const tapeItem = menu.querySelector('[data-act="tape"]');
    if (tapeItem) tapeItem.textContent = p.dataset.tape === '1' ? '取消胶带' : '贴一条胶带';
    const tintItem = menu.querySelector('[data-act="tapecolor"]');
    if (tintItem) tintItem.hidden = p.dataset.tape !== '1';
    menu.querySelector('[data-act="hl"]').textContent = '马克笔';
  }

  function hideMenu() {
    if (menuOwners.get(menu) !== draft) return;
    menu.hidden = true;
    menuOwners.delete(menu);
  }

  menu.addEventListener('mousedown', (e) => {
    if (menuOwners.get(menu) === draft) e.preventDefault();
  }, { signal }); // 别让选区丢掉

  menu.addEventListener('click', (e) => {
    if (menuOwners.get(menu) !== draft || app.state.phase() !== 'working') return;
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const p = draft.querySelector(`p[data-line="${menu.dataset.line}"]`);
    if (!p) return;
    const act = btn.dataset.act;

    // 勾选：菜单管“有没有方框”，方框自己管“勾不勾”。方框要排在让位块后面，不然字会钻回图下。
    if (act === 'check') {
      if (p.dataset.check === undefined) {
        p.dataset.check = '0';
        p.insertBefore(makeMarker('check'), afterGhosts(p));
      } else {
        delete p.dataset.check;
        p.querySelector('.marker--check')?.remove();
      }
      hideMenu();
      app.state.schedule();
      return;
    }

    // 胶带换色：自动 → 四种颜色 → 回到自动。
    if (act === 'tapecolor') {
      if (p.dataset.tape === '1') {
        const next = (Number(p.dataset.tapeTint) || 0) + 1;
        if (next > TAPE_TINTS.length) delete p.dataset.tapeTint;
        else p.dataset.tapeTint = String(next);
        app.state.schedule();
      }
      hideMenu();
      return;
    }

    // 胶带：这一行变成横贯整张贴的一条胶带，把贴分成几块；带上可以写字。
    if (act === 'tape') {
      if (p.dataset.tape === '1') { delete p.dataset.tape; delete p.dataset.tapeTint; }
      else {
        if (p.dataset.check !== undefined) dropCheck(p);
        delete p.dataset.head; delete p.dataset.mark; delete p.dataset.indent;
        p.style.paddingLeft = '';
        p.querySelectorAll('.marker').forEach((m) => m.remove());
        p.dataset.tape = '1';
        renumber();
      }
      hideMenu();
      app.state.schedule();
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
      hideMenu();
      app.state.schedule();
      return;
    }

    // 序号 / 要点：点一次设上，再点一次去掉；设成它就拿走勾选
    if (act === 'ol' || act === 'ul') {
      if (p.dataset.mark === act) {
        delete p.dataset.mark;
        p.querySelector('.marker--ol, .marker--ul')?.remove();
      } else {
        delete p.dataset.check;
        p.querySelector('.marker--check')?.remove();
        p.dataset.mark = act;
        p.querySelector('.marker--ol, .marker--ul')?.remove();
        const m = makeMarker(act);
        if (act === 'ul') m.textContent = ulGlyph(Number(p.dataset.indent ?? 0) + 1);
        p.insertBefore(m, afterGhosts(p));
      }
      renumber();
      hideMenu();
      app.state.schedule();
      return;
    }

    // 马克笔：只加；取消马克笔：只减
    if (act === 'hl') {
      applyHighlight(p);
      hideMenu();
      app.state.schedule();
      return;
    }
    if (act === 'unhl') {
      clearHighlight(p);
      hideMenu();
      app.state.schedule();
    }
  }, { signal });

  /** 点空白处收起菜单。 */
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) hideMenu();
  }, { signal });

  /** 马克笔：只给选中的字加暖色；已经标过的不重复包。 */
  function applyHighlight(p) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed || !p.contains(range.commonAncestorContainer)) {
      app.setStatus('先选一段字', true);
      return;
    }
    if ([...p.querySelectorAll('mark.hl')].some((m) => m.contains(range.startContainer) && m.contains(range.endContainer))) {
      return; // 已标过，不叠加
    }
    const frag = range.extractContents();
    const mark = document.createElement('mark');
    mark.className = 'hl';
    mark.append(frag);
    range.insertNode(mark);
    p.normalize();
  }

  /** 取消马克笔：只去掉选区里的颜色；没选中就什么都不做。 */
  function clearHighlight(p) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed || !p.contains(range.commonAncestorContainer)) return;
    const frag = range.extractContents();
    frag.querySelectorAll('mark.hl').forEach((m) => {
      const parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    });
    range.insertNode(frag);
    p.normalize();
  }

  // 打字：先记脏，再按图的高度重排
  draft.addEventListener('input', () => {
    app.state.schedule();
    app.photos.relayoutGaps();
  });

  return { renderDraft, serialize, hideMenu };
}
