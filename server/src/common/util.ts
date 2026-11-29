import { BadRequestException } from '@nestjs/common';

export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;
export const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/* deep equality that ignores key order (what jsonb = jsonb did in the old database triggers) */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => same(x, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter(k => a[k] !== undefined), kb = Object.keys(b).filter(k => b[k] !== undefined);
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }
  return false;
}

/* optional trimmed string with a max length; empty becomes null */
export function optStr(v: unknown, max: number, name: string): string | null {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw new BadRequestException(`bad_${name}`);
  const s = v.trim();
  if (s.length > max) throw new BadRequestException(`too_long_${name}`);
  return s || null;
}

/* the address the visitor used, for links shown in the dashboard */
export function origin(req: { protocol: string; get(h: string): string | undefined }): string {
  return `${req.get('x-forwarded-proto') || req.protocol}://${req.get('x-forwarded-host') || req.get('host')}`;
}
