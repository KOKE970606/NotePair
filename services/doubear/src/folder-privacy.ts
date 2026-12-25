import type { FolderContent } from './folder-content.ts';
import { SKETCH_COLOR } from './notes.ts';

// 文件夹里只放手账成品。碰到疑似凭证、路径、对话导出或程序片段，整件留在本机，
// 不能把悄悄抹过几行的版本交给另一台电脑继续改写。
const secret = /(?:password|passwd|passphrase|secret|credential|token|cookie|authorization|bearer|oauth|session[_-]?id|(?:api|access|private|auth|app|client)[_ -]?key|验证码|口令|密码|密[钥匙]|秘[钥匙]|令牌|助记词|私钥|授权码|认证码|凭[据证]|-----BEGIN|(?:^|[^a-z0-9])(?:key|otp|pwd|jwt|ssh-rsa|ssh-ed25519)\b|\b(?:sk[-_]|pk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|ya29\.|eyJ)[a-z0-9._-]+|[a-z0-9+/=_-]{32,})/i;
const location = /[a-z]:[\\/]|\\|file\s*:|%[a-z_]+%|(?:^|[\s"'=:(（，。])(?:\.\.?|~)?\/[^\s/]|\/(?:home|Users|root|private|etc|mnt|var|tmp|opt|usr|Volumes|storage|data|workspace)\/|:\/\/[^\s/]*@/imu;
const conversation = /(?:^|\n)\s*(?:[>#*❖•☐☑◐]\s*)*(?:assistant|system|user|developer|用户|助手|助理|系统|模型|人类|AI|ChatGPT|Codex)\s*[:：]|<\||<(?:instructions|environment_context|system|developer|tool_|function_|think|subagent)|["'](?:role|messages|session_meta|response_item|input_text|output_text)["']\s*:/i;
const source = /\x60{3}|~{3}|data\s*:|;base64|(?:javascript|vbscript|shell)\s*:|<\/?[a-z][^>\n]*>|(?:^|\n)\s*(?:[•☐☑◐]\s*)?(?:#!|#include|diff --git|\*\*\* Begin Patch|(?:git|npm|node|cmd|powershell|pwsh|python\d?|curl)\s+[-\w./]|(?:export\s+|async\s+)?(?:const|let|var|import|function|def|class|interface|enum|public|private|using|return)\s+\S|(?:print|require|console\.\w+|eval|exec)\s*\(|(?:INSERT INTO|DELETE FROM|SELECT .+ FROM|UPDATE .+ SET)\s)|=>|::\w+|[{};]\s*$|[a-z_$][\w.$]*\s*\([^()\n]*\)\s*[{;]/im;

export function privateText(value: string) {
  const text = value.normalize('NFKC').replace(/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');
  return secret.test(text) || location.test(text) || conversation.test(text) || source.test(text);
}

export function privateContent(content: FolderContent) {
  const pictures = content.kind === 'note' ? content.images : [content.image];
  if (pictures.some(p => [p.labelText, p.caption ?? '', p.labelDate, ...p.tags].some(privateText))) return true;
  if (content.kind === 'photo') return false;
  if (content.format === 1 && content.color !== SKETCH_COLOR) return privateText(content.body);
  const paper = JSON.parse(content.body);
  if (content.format === 2) return privateText(paper.text) || privateText(paper.marks.copySign ?? '');
  // 图形的内建标识可能是 UUID。文本、模板示例和连线标签仍要逐项核验。
  return [paper.title, ...paper.shapes.flatMap((s: any) => [s.text, s.sampleText]),
    ...paper.edges.flatMap((e: any) => [e.label, e.sampleLabel])].some(s => typeof s === 'string' && privateText(s));
}
