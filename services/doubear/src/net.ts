/**
 * 管理页只许本机和局域网打开：按连接的对端地址判断，不看请求头（请求头谁都能写）。
 *
 * 以后主机放到反向代理（HTTPS 入口）后面时，所有请求的对端都会变成 127.0.0.1，
 * 这一条就挡不住外网了：那时要在代理那一层把 /admin 和 /api/admin/ 挡掉，或改成只走 VPN / SSH 隧道。
 */

/** 去掉 IPv6 写法里包着的 IPv4（::ffff:192.168.1.5）和网卡后缀（fe80::1%12）。 */
function plain(address: string): string {
  let a = String(address ?? '').trim().toLowerCase();
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  if (a.startsWith('::ffff:') && a.includes('.')) a = a.slice('::ffff:'.length);
  return a;
}

function ipv4(a: string): number[] | null {
  const parts = a.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

/** 本机：127.0.0.0/8、::1。 */
export function isLoopback(address: string): boolean {
  const a = plain(address);
  if (a === '::1') return true;
  const v4 = ipv4(a);
  return !!v4 && v4[0] === 127;
}

/** 本机或局域网：再加上 10/8、172.16/12、192.168/16、169.254/16、fc00::/7、fe80::/10。 */
export function isLocalNetwork(address: string): boolean {
  if (isLoopback(address)) return true;
  const a = plain(address);
  const v4 = ipv4(a);
  if (v4) {
    const [x, y] = v4;
    return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  if (!a.includes(':')) return false;
  const head = parseInt(a.split(':')[0] || '0', 16);
  if (!Number.isFinite(head)) return false;
  return (head & 0xfe00) === 0xfc00 || (head & 0xffc0) === 0xfe80;
}

/** 管理页放行谁：lan（默认）= 本机和局域网；local = 只有本机。 */
export type AdminAccess = 'lan' | 'local';

export function adminAccess(value: string | undefined): AdminAccess {
  return value === 'local' ? 'local' : 'lan';
}

export function adminAllowed(address: string | undefined, access: AdminAccess): boolean {
  if (!address) return false;
  return access === 'local' ? isLoopback(address) : isLocalNetwork(address);
}
