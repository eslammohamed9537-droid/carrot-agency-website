import * as crypto from 'node:crypto';
import { CONFIG } from './config';

/* passwords: scrypt with a random salt, stored as "scrypt$salt$hash" */
const scrypt = (pw: string, salt: Buffer, len: number) =>
  new Promise<Buffer>((res, rej) => crypto.scrypt(pw, salt, len, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scrypt(pw, salt, 64)).toString('base64')}`;
}
export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, s, h] = stored.split('$');
  if (kind !== 'scrypt' || !s || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = await scrypt(pw, Buffer.from(s, 'base64'), want.length);
  return crypto.timingSafeEqual(want, got);
}
/* checked against when the email is unknown, so both cases take the same time */
export const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

/* one-time links (invites, password resets): the link holds the token, the database only its sha256 */
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/* login cookie: base64url(json) + "." + hmac. "v" must match users.token_version */
export interface Session { uid: string; v: number; exp: number }
const sign = (data: string) => crypto.createHmac('sha256', CONFIG.sessionSecret).update(data).digest('base64url');

export function makeSession(uid: string, v: number): string {
  const body = Buffer.from(JSON.stringify({ uid, v, exp: Date.now() + CONFIG.sessionDays * 864e5 })).toString('base64url');
  return body + '.' + sign(body);
}
export function readSession(token: string | undefined): Session | null {
  if (!token || token.length > 1000) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body)), got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    return typeof s.uid === 'string' && typeof s.v === 'number' && s.exp > Date.now() ? s : null;
  } catch { return null; }
}
