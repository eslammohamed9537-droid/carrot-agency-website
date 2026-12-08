import { Me, can, canSection } from '../auth/perms';
import { isObj, same } from '../common/util';

/* Compares the saved content with what a member wants to save, area by area.
   Returns the first area they may not change ("design", "site", "structure",
   "section:<id>"), or null when everything changed is allowed.
   Same rules as the check_content_perms trigger of the Supabase version. */
export function deniedArea(me: Me, old: any, next: any): string | null {
  if (me.role === 'owner') return null;
  if (!old) return 'first_publish';
  if (!same(old.theme, next.theme) && !can(me, 'design')) return 'design';
  /* extra code runs on every visitor's page, so only owners may change it */
  for (const k of ['headCode', 'bodyCode']) if (!same(old.site?.[k] ?? '', next.site?.[k] ?? '')) return 'owner_code';
  /* the agencies page (site.agencies) has its own permission, apart from the rest of the site data */
  const noAg = (s: any) => { if (!isObj(s)) return s; const { agencies, ...r } = s; return r; };
  if (!same(old.site?.agencies ?? null, next.site?.agencies ?? null) && !can(me, 'agencies')) return 'agencies';
  if ((!same(noAg(old.site), noAg(next.site)) || !same(old.ui ?? {}, next.ui ?? {})) && !can(me, 'site')) return 'site';

  const rest = (c: any) => { const { theme, site, ui, order, sections, ...r } = c; return r; };
  const os = isObj(old.sections) ? old.sections : {}, ns = isObj(next.sections) ? next.sections : {};
  const structural = !same(old.order, next.order) || !same(rest(old), rest(next)) ||
    !same(Object.keys(os).sort(), Object.keys(ns).sort()) ||
    Object.keys(ns).some(id => os[id] && (os[id].visible !== false) !== (ns[id].visible !== false));
  if (structural && !can(me, 'structure')) return 'structure';

  for (const id of Object.keys(ns)) {
    if (!os[id]) continue; /* a new section was already covered by "structure" */
    const { visible: a, ...o } = os[id], { visible: b, ...n } = ns[id];
    if (!same(o, n) && !canSection(me, id)) return 'section:' + id;
  }
  return null;
}

/* the shape the page needs; anything else is refused before it can break the site */
export function validContent(c: unknown): string | null {
  if (!isObj(c)) return 'content must be an object';
  if (!isObj(c.site)) return 'content.site missing';
  if (!isObj(c.sections)) return 'content.sections missing';
  if (!Array.isArray(c.order) || !c.order.every((x: unknown) => typeof x === 'string')) return 'content.order must be a list of ids';
  if (c.theme != null && !isObj(c.theme)) return 'content.theme must be an object';
  if (c.ui != null && !isObj(c.ui)) return 'content.ui must be an object';
  return null;
}
