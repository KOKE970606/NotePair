// 正式便利贴正文：v2 结构只保存可读文本、行级标记和受鉴权资源引用。
// v1 旧纯文本原样读取；不做 HTML 执行，也不把 base64 塞进正文。
export function parseBody(body, formatVersion) {
  if (formatVersion === 1 || typeof body !== 'string' || !body.trimStart().startsWith('{')) {
    return { version: 1, text: body || '', marks: { v: 1, hl: {} }, images: [] };
  }
  try {
    const raw = JSON.parse(body);
    if (raw?.version !== 2 || typeof raw.text !== 'string') throw new Error('not v2');
    return {
      version: 2,
      text: raw.text,
      marks: raw.marks && typeof raw.marks === 'object' ? raw.marks : { v: 1, hl: {} },
      images: Array.isArray(raw.images)
        ? raw.images.filter((im) => im && typeof im.assetId === 'string').map((im) => ({ ...im }))
        : [],
    };
  } catch {
    // 恰好以花括号开头的 v1 原稿按旧纯文本显示，不丢内容。
    return { version: 1, text: body, marks: { v: 1, hl: {} }, images: [] };
  }
}

export function serializeBody(text, marks, images) {
  return JSON.stringify({
    version: 2,
    text: String(text ?? ''),
    marks: marks && typeof marks === 'object' ? marks : { v: 1, hl: {} },
    images: Array.isArray(images) ? images : [],
  });
}
