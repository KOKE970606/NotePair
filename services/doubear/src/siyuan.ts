import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** 段落 DOM：文本原样进 contenteditable，特殊字符先转义。 */
export function paragraphDom(text: string, id?: string): string {
  const esc = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
  const idAttr = id ? ` data-node-id="${id}"` : '';
  const open = `<div${idAttr} data-type="NodeParagraph" class="p"><div contenteditable="true">`;
  const close = '</div><div class="protyle-attr" contenteditable="false">\u200b</div></div>';
  return open + esc + close;
}

export class SiyuanError extends Error {
  code: number;
  endpoint: string;
  constructor(endpoint: string, code: number, msg: string) {
    super(`siyuan ${endpoint} failed (${code}): ${msg}`);
    this.name = 'SiyuanError';
    this.code = code;
    this.endpoint = endpoint;
  }
}

export type BlockRef = { id: string; type: string; subType?: string; content?: string; markdown?: string };

/** 只包 M1 用到的思源接口；写入一律走这里，不碰 .sy 文件。 */
export class SiyuanClient {
  base: string;
  token: string;
  constructor(base: string, token = '') {
    this.base = base.replace(/\/+$/, '');
    this.token = token;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', Connection: 'close' };
    if (this.token) h.Authorization = `Token ${this.token}`;
    return h;
  }

  async api<T = any>(endpoint: string, body: unknown = {}): Promise<T> {
    const res = await fetch(this.base + endpoint, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new SiyuanError(endpoint, res.status, `http ${res.status}`);
    const json = (await res.json()) as { code: number; msg: string; data: T };
    if (json.code !== 0) throw new SiyuanError(endpoint, json.code, json.msg);
    return json.data;
  }

  version(): Promise<string> {
    return this.api<string>('/api/system/version');
  }

  async listNotebooks(): Promise<Array<{ id: string; name: string }>> {
    const d = await this.api<{ notebooks: Array<{ id: string; name: string }> }>('/api/notebook/lsNotebooks');
    return d.notebooks ?? [];
  }

  async ensureNotebook(name: string): Promise<string> {
    const list = await this.listNotebooks();
    const hit = list.find((n) => n.name === name);
    if (hit) return hit.id;
    const d = await this.api<{ notebook: { id: string } }>('/api/notebook/createNotebook', { name });
    return d.notebook.id;
  }

  idsByHPath(notebook: string, path: string): Promise<string[]> {
    return this.api<string[]>('/api/filetree/getIDsByHPath', { notebook, path });
  }

  createDoc(notebook: string, path: string, markdown: string): Promise<string> {
    return this.api<string>('/api/filetree/createDocWithMd', { notebook, path, markdown });
  }

  children(id: string): Promise<BlockRef[]> {
    return this.api<BlockRef[]>('/api/block/getChildBlocks', { id });
  }

  kramdown(id: string): Promise<string> {
    return this.api<{ id: string; kramdown: string }>('/api/block/getBlockKramdown', { id }).then((d) => d.kramdown);
  }

  /** 按纯文本段落写入：不经过 markdown 解析，"- " 和 "#" 不会被变成列表或标题。 */
  appendParagraph(parentID: string, text: string): Promise<string> {
    return this.api<any[]>('/api/block/appendBlock', {
      dataType: 'dom',
      data: paragraphDom(text),
      parentID,
    }).then((ops) => ops[0].doOperations[0].id as string);
  }

  updateParagraph(id: string, text: string): Promise<void> {
    return this.api('/api/block/updateBlock', {
      dataType: 'dom',
      data: paragraphDom(text, id),
      id,
    }).then(() => undefined);
  }

  append(parentID: string, markdown: string): Promise<string> {
    return this.api<any[]>('/api/block/appendBlock', { dataType: 'markdown', data: markdown, parentID }).then(
      (ops) => ops[0].doOperations[0].id as string,
    );
  }

  insertAfter(previousID: string, markdown: string): Promise<string> {
    return this.api<any[]>('/api/block/insertBlock', { dataType: 'markdown', data: markdown, previousID }).then(
      (ops) => ops[0].doOperations[0].id as string,
    );
  }

  deleteBlock(id: string): Promise<void> {
    return this.api('/api/block/deleteBlock', { id }).then(() => undefined);
  }

  update(id: string, markdown: string): Promise<void> {
    return this.api('/api/block/updateBlock', { dataType: 'markdown', data: markdown, id }).then(() => undefined);
  }

  getAttrs(id: string): Promise<Record<string, string>> {
    return this.api<Record<string, string>>('/api/attr/getBlockAttrs', { id });
  }

  setAttrs(id: string, attrs: Record<string, string>): Promise<void> {
    return this.api('/api/attr/setBlockAttrs', { id, attrs }).then(() => undefined);
  }

  sql(stmt: string): Promise<Array<Record<string, string>>> {
    return this.api<Array<Record<string, string>>>('/api/query/sql', { stmt });
  }

  /** 附件上传：返回仓库内的 assets/ 相对路径。 */
  async uploadAsset(filePath: string): Promise<string> {
    const bytes = readFileSync(filePath);
    const form = new FormData();
    form.append('assetsDirPath', '/assets/');
    form.append('file[]', new Blob([new Uint8Array(bytes)]), basename(filePath));
    const headers: Record<string, string> = { Connection: 'close' };
    if (this.token) headers.Authorization = `Token ${this.token}`;
    const res = await fetch(this.base + '/api/asset/upload', { method: 'POST', headers, body: form });
    const json = (await res.json()) as {
      code: number;
      msg: string;
      data: { succMap?: Record<string, string>; succFiles?: Array<{ path: string }> };
    };
    if (json.code !== 0) throw new SiyuanError('/api/asset/upload', json.code, json.msg);
    const first = json.data.succMap ? Object.values(json.data.succMap)[0] : json.data.succFiles?.[0]?.path;
    if (!first) throw new SiyuanError('/api/asset/upload', -1, 'no asset path returned');
    return first;
  }
}
