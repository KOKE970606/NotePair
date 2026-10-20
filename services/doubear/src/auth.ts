import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const N = 16_384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export const ADMIN_COOKIE = 'doubear_admin';

/** 数据根里只存盐和哈希。 */
export function passwordPath(root: string): string {
  return join(root, 'config', 'password.json');
}

export type PasswordHash = { salt: string; hash: string; N?: number; r?: number; p?: number; keylen?: number };

/** 管理密码和用户密码共用这一套 scrypt：只落盐和哈希。 */
export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = randomBytes(16).toString('hex');
  const hash = (await scrypt(String(password ?? ''), salt, KEYLEN, { N, r: R, p: P })).toString('hex');
  return { salt, hash, N, r: R, p: P, keylen: KEYLEN };
}

export async function verifyPasswordHash(password: string, rec: PasswordHash): Promise<boolean> {
  if (!rec?.salt || !rec?.hash) return false;
  const got = await scrypt(String(password ?? ''), rec.salt, Number(rec.keylen) || KEYLEN, {
    N: Number(rec.N) || N,
    r: Number(rec.r) || R,
    p: Number(rec.p) || P,
  });
  const want = Buffer.from(String(rec.hash), 'hex');
  if (want.length !== got.length) return false;
  return timingSafeEqual(want, got);
}

export function isPasswordSet(root: string): boolean {
  return existsSync(passwordPath(root));
}

export async function setPassword(root: string, password: string): Promise<void> {
  const pw = String(password ?? '');
  if (pw.length < 4) throw new Error('密码至少 4 位');
  if (pw.length > 200) throw new Error('密码太长');
  const rec = await hashPassword(pw);
  const file = passwordPath(root);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(
    tmp,
    `${JSON.stringify({ v: 1, algo: 'scrypt', N: rec.N, r: rec.r, p: rec.p, keylen: rec.keylen, salt: rec.salt, hash: rec.hash }, null, 2)}\n`,
    'utf8',
  );
  await rename(tmp, file);
}

export async function verifyPassword(root: string, password: string): Promise<boolean> {
  if (!isPasswordSet(root)) return false;
  let rec: any;
  try {
    rec = JSON.parse(readFileSync(passwordPath(root), 'utf8'));
  } catch {
    return false;
  }
  return verifyPasswordHash(password, rec);
}

export type Sessions = {
  create(): string;
  check(token: string): boolean;
  drop(token: string): void;
};

/** 登录状态只在内存里；服务重启要重新登录。 */
export function createSessions(ttlMs = 12 * 60 * 60 * 1000): Sessions {
  const map = new Map<string, number>();
  return {
    create() {
      const token = randomBytes(24).toString('hex');
      map.set(token, Date.now() + ttlMs);
      return token;
    },
    check(token) {
      const exp = map.get(token);
      if (!exp) return false;
      if (exp < Date.now()) {
        map.delete(token);
        return false;
      }
      return true;
    },
    drop(token) {
      map.delete(token);
    },
  };
}

export function readCookie(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

export function sessionCookie(token: string, maxAgeSec = 12 * 60 * 60): string {
  return `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

export function clearedCookie(): string {
  return `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
