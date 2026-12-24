// 只生成控制台文字。由启动器传入语言、端口和网卡快照，这里不读取系统或网络。
import { isIPv4 } from 'node:net';

const log = '%LOCALAPPDATA%\\DouBearHost\\logs\\host.log';

export function language(locale) {
  return typeof locale === 'string' && /^zh(?:[-_.]|$)/i.test(locale.trim()) ? 'zh' : 'en';
}

export function starting(lang, lan) {
  return lang === 'zh'
    ? 'NotePair 主机正在启动（' + (lan ? '局域网' : '仅本机') + '）\n请稍候，启动后会显示连接地址。'
    : 'Starting the NotePair host (' + (lan ? 'LAN' : 'this PC only') + ')\nPlease wait for the connection addresses.';
}

function validPort(port) {
  return (typeof port === 'number' || typeof port === 'string') && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535;
}

// 私网地址也可能属于隧道。剔除常见虚拟接口；连接名只用于帮助核对，不能证明网络可信。
const virtual = /vpn|virtual|vmware|vmnet|vbox|hyper[ -]?v|wsl|docker|loopback|tunnel|\b(?:tap|tun|utun|wg|br|virbr)\d*\b|wintun|wireguard|tailscale|zerotier|teredo|isatap|6to4|bluetooth|wi[ -]?fi direct|pseudo|clash|hamachi|parallels|vnic|veth|虚拟|虛擬|隧道|回环|环回|迴路|蓝牙|藍牙/i;
const standard = /^(?:wi-?fi|wlan|wireless network connection|ethernet|local area connection|以太网|乙太網路|无线局域网|无线网络连接|本地连接)(?: ?\d+)?$/i;
const virtualMac = /^(?:00:00:00:00:00:00$|00:15:5d:|00:50:56:|00:0c:29:|00:05:69:|00:1c:14:|08:00:27:|52:54:00:)/i;

function ipv4Number(address) {
  return address.split('.').reduce((value, n) => value * 256 + Number(n), 0);
}

function privateAddress(row) {
  if (!row || row.internal || (row.family !== 'IPv4' && row.family !== 4)) return false;
  const { address, mac, netmask, cidr } = row;
  if (!isIPv4(address) || (typeof mac === 'string' && virtualMac.test(mac.replaceAll('-', ':')))) return false;
  const [a, b] = address.split('.').map(Number);
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return false;
  // 排除点对点、单机路由、网段地址和广播地址。使用实际掩码，不能一律按 /24 判断。
  let mask;
  if (netmask != null) {
    if (!isIPv4(netmask)) return false;
    mask = 0xffffffff - ipv4Number(netmask);
    if ((mask & (mask + 1)) !== 0) return false;
  } else if (cidr != null) {
    const [ip, prefix, extra] = String(cidr).split('/');
    if (ip !== address || extra !== undefined || !/^\d{1,2}$/.test(prefix) || Number(prefix) > 30) return false;
    mask = 2 ** (32 - Number(prefix)) - 1;
  }
  if (mask === undefined) return !/\.(?:0|255)$/.test(address);
  if (mask < 3 || mask === 0xffffffff) return false;
  const host = ipv4Number(address) & mask;
  return host !== 0 && host !== mask;
}

function connections(interfaces) {
  const known = new Map(), check = new Map();
  for (const [label, rows] of Object.entries(interfaces ?? {})) {
    // 使用白名单避免控制字符、换行、终端转义及伪造网址混入控制台。
    const name = label.normalize('NFKC');
    if (!Array.isArray(rows) || !/^[\p{L}\p{N} _()+.-]{1,32}$/u.test(name) ||
        !/\p{L}/u.test(name) || /\d+\.\d+\.\d+\.\d+/.test(name) || virtual.test(name)) continue;
    for (const row of rows) {
      if (!privateAddress(row)) continue;
      if (standard.test(name)) known.set(row.address, name);
      else check.set(row.address, name);
    }
  }
  for (const address of known.keys()) check.delete(address);
  return { known, check };
}

function lanLines(zh, port, interfaces) {
  const { known, check } = connections(interfaces);
  const lines = zh
    ? ['其他电脑上的客户端', '只在同一可信局域网使用。连接未加密，注册已开放。']
    : ['Client on another PC', 'Use the same trusted LAN. HTTP is unencrypted and registration is open.'];
  if (known.size || check.size) {
    lines.push(zh ? '只复制下方地址，不用本机地址、公网地址或 /admin。'
      : "Copy a URL below. Skip this PC's local address, public IPs and /admin.");
  }
  if (known.size) {
    lines.push(zh ? '选择这台主机接入该网络时使用的连接，填写下方地址。'
      : 'Choose the connection this host uses for that network. Enter its URL.');
  } else if (!check.size) {
    lines.push(...(zh
      ? ['未找到可确认的局域网地址。请检查本机的 Wi-Fi 或网线。', '在本机命令提示符运行 ipconfig，查看该连接的 IPv4 地址。', '连上局域网后，按 Ctrl+C 停止，再双击 Start-LAN.bat。']
      : ['No LAN address found. Check Wi-Fi or Ethernet on this PC.', 'Run ipconfig in Command Prompt and check the adapter IPv4 address.', 'Once connected, press Ctrl+C to stop, then run Start-LAN.bat again.']));
  }
  const add = (name, address) => lines.push(name, 'http://' + address + ':' + port);
  known.forEach(add);
  if (check.size) lines.push(zh ? '以下地址需先核对网卡' : 'Check this adapter first');
  if (check.size || known.size > 1) {
    lines.push(zh ? '在本机命令提示符运行 ipconfig，核对连接名称和 IPv4 地址。'
      : 'Run ipconfig on this PC. Match the adapter name and IPv4 address.');
  }
  check.forEach(add);
  return lines;
}

export function ready(lang, lan, port, interfaces) {
  if (!validPort(port)) throw new RangeError('无效的主机端口');
  const zh = lang === 'zh';
  const local = 'http://127.0.0.1:' + port;
  const title = zh ? 'NotePair 主机已就绪（' + (lan ? '局域网' : '仅本机') + '）'
    : 'NotePair host is ready (' + (lan ? 'LAN' : 'this PC only') + ')';
  const other = lan ? lanLines(zh, port, interfaces) : zh
    ? ['其他电脑暂时不能连接。', '要共享到可信局域网，请按 Ctrl+C 停止，再双击 Start-LAN.bat。']
    : ['Other PCs cannot connect yet.', 'To share on a trusted LAN, press Ctrl+C to stop, then run Start-LAN.bat.'];
  return [
    title,
    zh ? '请保持此窗口开启。按 Ctrl+C 停止主机。' : 'Keep this window open. Press Ctrl+C to stop the host.',
    '',
    zh ? '本机管理页（仅在这台电脑的浏览器中打开）' : 'Admin page (open in a browser on this PC only)',
    local + '/admin',
    '',
    zh ? '本机客户端（填写主机地址）' : 'Client on this PC (enter this host address)',
    local,
    '',
    ...other,
  ].join('\n');
}

function errorCode(code) {
  if (Number.isSafeInteger(code)) return String(code);
  return typeof code === 'string' && /^(?:[A-Z][A-Z0-9_]{0,31}|-?\d{1,10})$/.test(code) ? code : 'UNKNOWN';
}

function report(lang, title, help) {
  return [title, ...help, '', lang === 'zh' ? '主机日志' : 'Host log', log].join('\n');
}

export function failure(lang, code, port) {
  const zh = lang === 'zh';
  const id = errorCode(code);
  const title = zh ? 'NotePair 主机启动失败（' + id + '）' : 'NotePair host failed to start (' + id + ')';
  const number = validPort(port) ? ' ' + port : '';
  let help;
  switch (id) {
    case 'EADDRINUSE':
      help = zh ? ['端口' + number + ' 已被占用。请查看是否已有主机窗口。', '如需重启，请在原窗口按 Ctrl+C 停止主机，再试一次。']
        : ['Port' + number + ' is in use. Check for an open host window.', 'To restart, press Ctrl+C in the original window and try again.'];
      break;
    case 'EACCES':
    case 'EPERM':
      help = zh ? ['权限不足。请检查当前账户对主机和数据文件夹的读写权限。', '若仍无法启动，请联系管理员检查端口' + number + ' 的使用权限。']
        : ['Access denied. Check read and write access to the host and data folders.', 'If needed, ask your administrator to check access to port' + number + '.'];
      break;
    case 'ENOENT':
      help = zh ? ['找不到所需文件。请将整个主机 ZIP 解压到新文件夹后重试。']
        : ['A file is missing. Extract the entire host ZIP to a new folder and retry.'];
      break;
    case 'ENOSPC':
      help = zh ? ['磁盘空间不足。请保留手账和备份，腾出磁盘空间后重试。']
        : ['The disk is full. Keep your journals and backups. Free space and retry.'];
      break;
    default:
      help = zh ? ['请查看日志，保留错误码和日志中的相关信息以便排查。']
        : ['Check the log and keep the error code for troubleshooting.'];
  }
  return report(lang, title, help);
}

export function runtimeFailure(lang, code) {
  const zh = lang === 'zh';
  const id = errorCode(code);
  return report(lang, zh ? 'NotePair 主机意外停止（' + id + '）' : 'NotePair host stopped unexpectedly (' + id + ')',
    [zh ? '请先查看日志，再双击原来的启动文件重试。' : 'Check the log, then run the same startup file to restart the host.']);
}

export function stopped(lang) {
  return lang === 'zh' ? 'NotePair 主机已停止。\n现在可以关闭此窗口。'
    : 'NotePair host stopped.\nYou can close this window now.';
}

export function logUnavailable(lang) {
  return lang === 'zh' ? '无法写入主机日志，请检查文件夹权限和磁盘空间。'
    : 'Cannot write the host log (check folder permissions and disk space).';
}

export function diagnosticWarning(lang) {
  return lang === 'zh' ? '主机报告异常，请查看 ' + log + '。' : 'For this host error, see ' + log + '.';
}
