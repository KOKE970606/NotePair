import { createHash, randomBytes } from 'node:crypto';

import { hashPassword, readCookie, verifyPasswordHash } from './auth.ts';
import type { DouBearStore, UserRow } from './store.ts';

export const USER_COOKIE = 'doubear_user';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SessionUser = { id: string; name: string };

export function normalizeName(input: unknown): string {
  const name = String(input ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!name) throw new Error('名字不能为空');
  if (name.length > 24) throw new Error('名字最多 24 个字');
  if (/[\u0000-\u001f]/.test(name)) throw new Error('名字里有不能用的字符');
  return name;
}

export function validatePassword(input: unknown): string {
  const pw = String(input ?? '');
  if (pw.length < 4) throw new Error('密码至少 4 位');
  if (pw.length > 200) throw new Error('密码太长');
  return pw;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return randomBytes(32).toString('hex');
}

function issue(store: DouBearStore, user: UserRow): { user: SessionUser; token: string } {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  store.saveUserSession(user.id, hashToken(token), expiresAt);
  return { user: { id: user.id, name: user.name }, token };
}

/** 注册成功就直接登录；第一个注册的人接手换库前的日记。 */
export async function register(
  store: DouBearStore,
  name: unknown,
  password: unknown,
): Promise<{ user: SessionUser; token: string }> {
  const n = normalizeName(name);
  const pw = validatePassword(password);
  const hashed = await hashPassword(pw);
  let user: UserRow;
  try {
    user = store.createUser(n, hashed.salt, hashed.hash);
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error).message))) throw new Error('这个名字已经有人用了');
    throw e;
  }
  return issue(store, user);
}

/** 再次登录会换掉这个用户原来的会话。 */
export async function login(
  store: DouBearStore,
  name: unknown,
  password: unknown,
): Promise<{ user: SessionUser; token: string } | null> {
  const n = normalizeName(name);
  const user = store.getUserByName(n);
  if (!user) return null;
  if (!(await verifyPasswordHash(String(password ?? ''), { salt: user.salt, hash: user.hash }))) return null;
  return issue(store, user);
}

export function sessionUser(store: DouBearStore, cookieHeader: string | undefined): SessionUser | null {
  const token = readCookie(cookieHeader, USER_COOKIE);
  if (!token) return null;
  return store.userBySession(hashToken(token));
}

export function logout(store: DouBearStore, cookieHeader: string | undefined): void {
  const token = readCookie(cookieHeader, USER_COOKIE);
  if (token) store.deleteSessionByToken(hashToken(token));
}

export function userCookie(token: string): string {
  return `${USER_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

export function clearedUserCookie(): string {
  return `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
