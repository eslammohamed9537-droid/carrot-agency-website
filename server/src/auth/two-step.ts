import * as crypto from 'node:crypto';
import { CONFIG } from '../common/config';
import { sha256 } from '../common/crypto';
import type { PrismaService } from '../common/prisma.service';

/* Two-step login: the 6-digit code of an authenticator app (TOTP, RFC 6238: SHA-1, 30 s, 6 digits).
   The secret is stored encrypted with a key made from SESSION_SECRET, so a database copy alone is not enough. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = (b: Buffer) => { let bits = '', out = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const unb32 = (s: string) => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from((bits.match(/.{8}/g) || []).map(x => parseInt(x, 2))); };
const KEY = crypto.createHmac('sha256', CONFIG.sessionSecret).update('two-step').digest();

export const newSecret = () => b32(crypto.randomBytes(20));
export function seal(s: string): string {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv), body = Buffer.concat([c.update(s, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function open(s: string): string {
  const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12), { authTagLength: 16 }); d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
function codeAt(secret: string, step: number): string {
  const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unb32(secret)).update(n).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
/* codes are typed with Arabic digits or spaces too */
const tidy = (v: unknown) => String(v ?? '').slice(0, 40).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[\s-]/g, '').toUpperCase();
const eq = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const newSpares = () => Array.from({ length: 8 }, () => { const s = b32(crypto.randomBytes(10)).slice(0, 12); return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8); });
export const spareHashes = (codes: string[]) => codes.map(c => sha256(tidy(c)));

/* true when the code is right; each code works once (the row is changed only if nobody used it first) */
export async function useCode(db: PrismaService, u: { id: string; totpSecret: string | null; totpCodes: unknown }, given: unknown): Promise<boolean> {
  const code = tidy(given); if (!u.totpSecret || !code) return false;
  if (/^\d{6}$/.test(code)) {
    let secret: string; try { secret = open(u.totpSecret); } catch { return false; }
    const now = Math.floor(Date.now() / 30_000), step = [now, now - 1, now + 1].find(s => eq(codeAt(secret, s), code));
    if (step === undefined) return false;
    return (await db.user.updateMany({ where: { id: u.id, totpLast: { lt: step } }, data: { totpLast: step } })).count === 1;
  }
  const list = Array.isArray(u.totpCodes) ? (u.totpCodes as string[]) : [], h = sha256(code);
  if (!list.includes(h)) return false;
  return (await db.user.updateMany({ where: { id: u.id, totpCodes: { equals: list } }, data: { totpCodes: list.filter(x => x !== h) } })).count === 1;
}

/* Wrong passwords and codes are counted per account as well as per address, so many computers together cannot keep guessing.
   A browser that signed in to this account before has its own count: strangers cannot lock the real person out. */
const LIMIT = 10, WINDOW = 15 * 60_000, tries = new Map<string, { n: number; at: number }>();
setInterval(() => { for (const [k, t] of tries) if (Date.now() - t.at > WINDOW) tries.delete(k); }, 60_000).unref();
export const locked = (k: string) => { const t = tries.get(k); return !!t && t.n >= LIMIT && Date.now() - t.at < WINDOW; };
export const missed = (k: string) => { const t = tries.get(k); if (t && Date.now() - t.at < WINDOW) t.n++; else if (tries.size < 50_000) tries.set(k, { n: 1, at: Date.now() }); };
export const passed = (k: string) => { tries.delete(k); };

/* a cookie that says "this browser signed in to this account before"; it opens nothing by itself */
export const DEVICE = 'carrot_device';
const mark = (uid: string, id: string) => crypto.createHmac('sha256', KEY).update('device.' + uid + '.' + id).digest('base64url');
export const newDevice = (uid: string) => { const id = crypto.randomBytes(12).toString('base64url'); return id + '.' + mark(uid, id); };
export const knownDevice = (cookie: unknown, uid: string) => { const [id, mac] = String(cookie || '').slice(0, 200).split('.'); return !!id && !!mac && eq(mac, mark(uid, id)); };
