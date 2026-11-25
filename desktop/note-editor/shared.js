// 三块共用的小函数：只做纯计算，不碰页面元素。
// 书写要判断“这一行有没有字”，摆图要用同一个判断决定让不让高度。

/** 一行里用户写的字。勾选方框、标题图标、换行都不算。 */
export function lineText(p) {
  let s = '';
  const walk = (node) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) s += n.textContent;
      else if (n.nodeName === 'MARK') walk(n);
    });
  };
  walk(p);
  return s.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
}

/** 有字、勾选或标题的行，图不能占。回车留的空行不算有文字。 */
export function lineHasWriting(p) {
  if (!p || p.dataset.line === 'tail') return false;
  if (p.dataset.check !== undefined || p.dataset.head === '1') return true;
  if (p.querySelector('mark.hl')) return true;
  return lineText(p).trim().length > 0;
}

/** 标记要插在让位块前面，不然字会钻回图下。 */
export function afterGhosts(p) {
  return p.firstChild;
}

/**
 * 复制出去的样子（「⋯」里的复制、选中复制共用）：正文去掉只在纸上有意义的记号——
 * 标题前的 ❖、胶带行的 〓 和颜色序号；勾选框（☐ 未开始、◐ 进行中、☑ 完成）、要点、序号、缩进留着，别处都认得。
 * 急急急是纸上的颜色，纯文字里不带。
 */
export function copyableText(raw) {
  return String(raw || '').split('\n')
    .map((line) => line.replace(/^((?:　　)*(?:[☐☑◐] )?)❖/, '$1').replace(/^〓[①-④]?/, ''))
    .join('\n').replace(/\s+$/, '');
}
