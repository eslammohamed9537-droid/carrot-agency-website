import { isObj } from '../common/util';

/* who is signed in, loaded fresh from the database on every request */
export interface Me { id: string; email: string; role: 'owner' | 'member'; perms: Perms; totp?: boolean }
export interface Perms {
  design?: boolean; site?: boolean; agencies?: boolean; structure?: boolean; media?: boolean; versions?: boolean;
  sections?: string[]; bookings?: 'none' | 'view' | 'manage'; bookings_delete?: boolean;
}
export type Need = 'design' | 'site' | 'agencies' | 'structure' | 'media' | 'versions' | 'bookings_view' | 'bookings_manage' | 'bookings_delete' | 'owner';

/* owners pass every check; members only what their perms say */
export function can(me: Me, need: Need, section?: string): boolean {
  if (me.role === 'owner') return true;
  const P = me.perms || {};
  switch (need) {
    case 'owner': return false;
    case 'bookings_view': return P.bookings === 'view' || P.bookings === 'manage';
    case 'bookings_manage': return P.bookings === 'manage';
    case 'bookings_delete': return P.bookings === 'manage' && P.bookings_delete === true;
    default: return P[need] === true;
  }
}
export function canSection(me: Me, id: string): boolean {
  if (me.role === 'owner') return true;
  const s = me.perms?.sections || [];
  return s.includes('*') || s.includes(id);
}

/* keep only known keys with the right types, so nothing odd is stored */
export function cleanPerms(v: unknown): Perms {
  const p = isObj(v) ? v : {}, out: Perms = {};
  for (const k of ['design', 'site', 'agencies', 'structure', 'media', 'versions'] as const) if (p[k] === true) out[k] = true;
  if (Array.isArray(p.sections)) out.sections = [...new Set(p.sections.filter((x: unknown) => typeof x === 'string' && x.length <= 60))].slice(0, 100) as string[];
  else out.sections = [];
  out.bookings = ['view', 'manage'].includes(p.bookings) ? p.bookings : 'none';
  if (out.bookings === 'manage' && p.bookings_delete === true) out.bookings_delete = true;
  return out;
}
export const cleanRole = (v: unknown): 'owner' | 'member' => (v === 'owner' ? 'owner' : 'member');
