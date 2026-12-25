import type { FolderContent } from './folder-content.ts';
import { SKETCH_COLOR } from './notes.ts';

// 文件夹里只放手账成品。碰到疑似凭证、路径、对话导出或程序片段，整件留在本机，
// 不能把悄悄抹过几行的版本交给另一台电脑继续改写。
const secret = /(?:password|passwd|passphrase|secret|credential|token(?![ \t]+plan\b(?![ \t]*[:=]))|cookie|authorization|bearer|oauth|session[_-]?id|(?:api|access|private|auth|app|client)[_ -]?key|验证码|口令|密码|密[钥匙]|秘[钥匙]|令牌|助记词|私钥|授权码|认证码|凭据|(?<!报销|付款|支付|发票|消费|记账|交易|购票|购买|转账)凭证|-----BEGIN|(?:^|[^a-z0-9])(?:key|otp|pwd|jwt|ssh-rsa|ssh-ed25519)\b|\b(?:sk[-_]|pk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|ya29\.|eyJ)[a-z0-9._-]+)/i;
const opaque = /[a-z0-9+/=_-]{32,}/i;
const location = /(?<![a-z0-9_])[a-z]:[\\/]|\\|\bfile\s*:|%[a-z_]+%|(?:^|[\s"'=:(（，。])(?:\.\.?|~)?\/[^\s/]|\/(?:home|Users|root|private|etc|mnt|var|tmp|opt|usr|Volumes|storage|data|workspace)\/|:\/\/[^\s/]*@/imu;
const conversation = /(?:^|\n)\s*(?:[>#*❖•☐☑◐]\s*)*(?:assistant|system|user|developer|用户|助手|助理|系统|模型|人类|AI|ChatGPT|Codex)\s*[:：]|<\||<(?:instructions|environment_context|system|developer|tool_|function_|think|subagent)|["'](?:role|messages|session_meta|response_item|input_text|output_text)["']\s*:/i;
const source = /\x60{3}|~{3}|\bdata\s*:|;base64|(?:javascript|vbscript|shell)\s*:|<\/?[a-z][^>\n]*>|(?:^|\n)\s*(?:[•☐☑◐]\s*)?(?:#!|#include|diff --git|\*\*\* Begin Patch|(?:git|npm|node|cmd|powershell|pwsh|python\d?|curl)\s+[-\w./]|(?:export\s+|async\s+)?(?:const|let|var|import|function|def|class|interface|enum|public|private|using|return)\s+\S|(?:print|require|console\.\w+|eval|exec)\s*\(|(?:INSERT INTO|DELETE FROM|SELECT .+ FROM|UPDATE .+ SET)\s)|=>|::\w+|[{}]\s*$|[a-z_$][\w.$]*\s*\([^()\n]*\)\s*[{;]/im;

// 只把固定分类送回 CLI。普通网址没有本机盘符，行尾的分号也不能独自证明整行是源码。
function detect(value: string) {
  const text = value.normalize('NFKC').replace(/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');
  if (secret.test(text)) return 'credential';
  // 公共网址的路径可能很长，也可能有 /home/。密钥特征仍查全文，含登录信息或长密文的链接仍留在本机。
  let problem: 'credential' | 'path' | undefined;
  const local = text.replace(/\bhttps?:\/\/[^\s<>"'，。；！？、）)]+/gi, raw => {
    let link: URL;
    try { link = new URL(raw); } catch { return raw; }
    if (link.username || link.password) problem = 'credential';
    else if (/[\\]|(?:^|\/)[a-z]:\//i.test(raw)) problem = 'path';
    else if (opaque.test(link.search + link.hash) || link.pathname.split('/').some(part => opaque.test(part))) problem = 'credential';
    return ' ';
  });
  if (problem) return problem;
  if (location.test(local)) return 'path';
  if (opaque.test(local)) return 'credential';
  if (conversation.test(text)) return 'conversation';
  if (source.test(text)) return 'code';
}

export type PrivacyReason = NonNullable<ReturnType<typeof detect>>;

export function privateContent(content: FolderContent) {
  const pictures = content.kind === 'note' ? content.images : [content.image];
  for (const p of pictures) {
    for (const text of [p.labelText, p.caption ?? '', p.labelDate, ...p.tags]) {
      const reason = detect(text);
      if (reason) return reason;
    }
  }
  if (content.kind === 'photo') return;
  if (content.format === 1 && content.color !== SKETCH_COLOR) return detect(content.body);
  const paper = JSON.parse(content.body);
  if (content.format === 2) return detect(paper.text) || detect(paper.marks.copySign ?? '');
  // 图形的内建标识可能是 UUID。文本、模板示例和连线标签仍要逐项核验。
  for (const text of [paper.title, ...paper.shapes.flatMap((s: any) => [s.text, s.sampleText]),
    ...paper.edges.flatMap((e: any) => [e.label, e.sampleLabel])]) {
    if (typeof text !== 'string') continue;
    const reason = detect(text);
    if (reason) return reason;
  }
}
