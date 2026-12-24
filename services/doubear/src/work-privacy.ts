import { createHash } from 'node:crypto';
import { win32 } from 'node:path';

// 只在本机区分同名项目、关联会话及终答中明确引用的生成图。散列不交给模型。
export function localFingerprint(value: string) {
  return createHash('sha256').update(process.platform === 'win32' ? value.toLowerCase() : value).digest('hex');
}

// 身份信息、凭据和它们所在的整行都不留。先检查完整行，再做摘录，避免截出一截密钥。
const PRIVATE = /credential|password|passwd|secret|token|cookie|authorization|bearer|oauth|passphrase|session[_-]?id|api[_-]?auth|验证码|口令|密码|密[钥匙]|秘[钥匙]|令牌|助记词|私钥|授权码|认证码|身份证|手机号|银行卡|邮箱|凭[据证]|(?:api|access|private|auth|app|openai|client)[-_ ]?key|(?:^|[^a-z])(?:(?:key|otp|pin|pwd|ssh|jwt)(?![a-z])|sk[-_]|pk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA[A-Z0-9]{16})/i;
const IDENTIFIER = /@|(?:\d[ ()-]*){9}|[a-f\d]{16}|[a-z\d]{24}|[a-z\d+/=_-]{36}|(?:\d{1,3}\.){3}\d{1,3}/i;
const SOURCE = /[\\/]|(?:www|localhost)\b|[\w-]+\.[a-z]{2,}\b|data\s*:|base64|%[a-z_]+%/i;
const INJECTED = /^(?:#+\s*)?(?:AGENTS\.md\b|(?:user|system|developer) instructions|You are (?:Codex|ChatGPT|an AI)|<\|)|<\/?(?:INSTRUCTIONS|environment_context|permissions|skills_instructions|app-context|system|developer|subagent_notification|task_notification|turn_aborted|collaboration|tool_result|function_calls?|additional_metadata|memory_summary)\b/im;
const NOISE = /^(?:[\[{<>"$]|PS\s+\S+>|Traceback \(most recent|at \S+\s*\(|(?:debug|warn|error|exception|info|stderr|stdout|tool output|tool result|command|exit code|chunk id|wall time|process exited|output|stack|attachments?|image attachment)\s*[:\[]|(?:19|20)\d\d[-/]\d\d[-/]\d\d[T ]\d\d:|日志:|附件:)/i;
// 识别实际命令及代码形态，保留 “Git 工具”、“Set up …” 等普通项目名和手账短句。
const COMMAND = /^(?:git\s+(?:-|(?:push|pull|status|commit|fetch|log|add|rm|diff|config|clone|branch|remote|switch|rebase|checkout|merge|show|rev-parse)\b)|(?:npm|npx|pnpm|yarn)\s+\S|(?:node|python\d?|curl|pwsh|powershell|bash|cmd)\s+-|(?:const|let|var|import|export|class|def|function)\s+\w+\s*[(=:]|(?:print|require|console\.\w+)\s*\(|(?:INSERT INTO|DELETE FROM|SELECT .+ FROM)\s)/i;

// 选择题工具会夹带问题、内部编号与可选项，只保留不涉及敏感内容的用户回答。
function answers(raw: string): string {
  try {
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) return '';
    return items.filter(item => typeof item?.answer === 'string' && typeof item.question === 'string'
      && !PRIVATE.test(item.question.normalize('NFKC')) && !PRIVATE.test(item.answer.normalize('NFKC')))
      .map(item => item.answer).join('\n');
  } catch { return ''; }
}

export function cleanWorkText(value: unknown, max: number): string {
  return excerpt(value, max, false);
}

/** 只用于模型返回的单个字段，合并后的文字再按原始输入规则检查。 */
export function cleanWorkProse(value: string, max: number): string {
  if (typeof value !== 'string' || value.length > 3000 || /[<>]|^(?: {4}|\t)/m.test(value)) return '';
  return cleanWorkText(excerpt(value, max, true), max);
}

function excerpt(value: unknown, max: number, prose: boolean): string {
  if (typeof value !== 'string' || !Number.isSafeInteger(max) || max < 1 || value.length > 256 * 1024) return '';
  let text = value.replace(/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').trim();
  if (prose && (/^[{\[]\s*["{]/.test(text) || INJECTED.test(text.normalize('NFKC')))) return '';
  const question = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(text);
  if (question) text = answers(question[1]);
  else if (text.startsWith('[') && text.endsWith(']') && text.includes('"questionItemId"')) text = answers(text);
  if (/^#\s*(?:Files mentioned by the user|Context from my IDE)\b/i.test(text)) {
    text = /^##\s*My request(?: for Codex)?:\s*([\s\S]*)$/im.exec(text)?.[1] ?? '';
  }
  if (!text || INJECTED.test(text) || /^[{\[]\s*["{]/.test(text)) return '';
  text = text.replace(/<(think|thinking|analysis|reasoning|oai-mem-citation|hidden)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/<image\b[^>]*>[\s\S]*?(?:<\/image>|$)/gi, '')
    .replace(/-----BEGIN [A-Z ]*KEY-----[\s\S]*?(?:-----END [A-Z ]*KEY-----|$)/g, '')
    .replace(/^(?:\*\*\* Begin Patch|diff --git\b)[\s\S]*/im, '')
    .replace(/(~{3}|\x60{3})[\s\S]*?(?:\1|$)/g, '');
  if (/<\/?[a-z][\w.-]*(?:\s[^>\n]*)?>/i.test(text)) return '';
  const selected: string[] = [];
  let size = 0, nextPrivate = false;
  for (const raw of text.split(/[\r\n\u2028\u2029]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const check = line.normalize('NFKC');
    const omit = nextPrivate;
    nextPrivate = PRIVATE.test(check) && /[:=]$/.test(check);
    if (omit || line.length > 8192 || PRIVATE.test(check) || /^(?: {4}|\t)/.test(raw)) continue;
    if (prose && IDENTIFIER.test(check)) continue;
    let plain = line.replace(/!\[[^\]]*]\([^)]*\)/g, ' ').replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
      .replace(/\x60[^\x60]*(?:\x60|$)/g, ' ').replace(/^[-*#•]+\s+/, '').replace(/\*\*|__/g, '')
      .replace(/\s+/g, ' ').trim();
    // 引号里的文字本身也要通过检查，防止指令或日志借引号绕开行首过滤。
    if (prose) plain = plain.replace(/；$/, '。').replace(/^["＂]([^"＂]+)["＂](?=$|\s*\p{L})/u,
      (whole, title: string) => cleanWorkText(title, 8192) === title ? '“' + title + '”' : whole);
    const safe = plain.normalize('NFKC');
    if (!/\p{L}/u.test(plain) || PRIVATE.test(safe) || IDENTIFIER.test(safe) || NOISE.test(safe) || COMMAND.test(safe)
        || /[<>{}\[\]=]|(?:^|\s)--\w|(?:=>|::|;\s*$)/.test(safe)) continue;
    // 凭据、身份信息、日志和代码一律先整行拦截。仅手账正文可舍弃带路径或文件名的句子。
    if (SOURCE.test(safe)) {
      if (!prose) continue;
      plain = plain.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u)
        .filter(sentence => cleanWorkText(sentence, 8192)).join('').trim();
      if (!plain) continue;
    }
    selected.push(plain);
    size += plain.length + 1;
    if (size > max) break;
  }
  return selected.join(' ').slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();
}

/** 只允许目录最末一级进入摘要。盘符、用户资料根和隐藏目录无可展示的项目名。 */
export function cleanProject(value: string): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]|:\/\/|^[\\/]{2}|(?:^|[\\/])(?:users|home)[\\/][^\\/]+[\\/]*$/iu.test(value)) return '';
  const name = win32.basename(value).trim();
  if (!name || name.startsWith('.') || /^(?:users|home|desktop|appdata|downloads|documents|root|tmp|temp)$/i.test(name)
      || !/^[\p{L}\p{N} ._+()（）-]+$/u.test(name)) return '';
  return cleanWorkText(name, 60);
}
