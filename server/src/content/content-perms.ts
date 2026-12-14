import { Me, can, canSection } from '../auth/perms';
import { isObj, same } from '../common/util';

/* Compares the saved content with what a member wants to save, area by area.
   Returns the first area they may not change ("design", "site", "structure",
   "section:<id>"), or null when everything changed is allowed.
   Same rules as the check_content_perms trigger of the Supabase version. */
export function deniedArea(me: Me, old: any, next: any): string | null {
  if (newScriptLink(old, next)) return 'script_link';
  if (me.role === 'owner') return null;
  if (!old) return 'first_publish';
  if (!same(old.theme, next.theme) && !can(me, 'design')) return 'design';
  /* extra code runs on every visitor's page, so only owners may change it */
  for (const k of ['headCode', 'bodyCode']) if (!same(old.site?.[k] ?? '', next.site?.[k] ?? '')) return 'owner_code';
  /* the "html" section puts its code into the page as it is, so it is owner code too */
  const osx = isObj(old.sections) ? old.sections : {}, nsx = isObj(next.sections) ? next.sections : {};
  for (const id of Object.keys(nsx)) {
    const n = nsx[id], o = osx[id];
    if (isHtml(n, id) && codeOf(n) !== (o && isHtml(o, id) ? codeOf(o) : '')) return 'owner_code';
  }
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

const isHtml = (s: any, id: string) => isObj(s) && (s.type || id) === 'html';
/* the code in both languages; an empty field counts as no code */
const codeOf = (s: any) => { const c = s?.code; return typeof c === 'string' ? c.trim() : isObj(c) ? [c.ar, c.en].map(x => String(x ?? '').trim()).join('\u0000').replace(/^\u0000$/, '') : ''; };

/* a link that would run code when clicked (javascript:, vbscript:, data:text/html), anywhere except the
   places meant for code. Refused for everyone when it is new, so an old save never gets stuck on it. */
const SCRIPT_LINK = /^(?:javascript|vbscript):|^data:text\/html/i;
function scriptLinks(c: any): Set<string> {
  const found = new Set<string>();
  const walk = (v: any, key: string, sec: any) => {
    if (typeof v === 'string') { if (SCRIPT_LINK.test(v.replace(/[\s\x00-\x1f]+/g, ''))) found.add(v); return; }
    if (Array.isArray(v)) { v.forEach(x => walk(x, key, sec)); return; }
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (['headCode', 'bodyCode', 'customCss'].includes(k) || (k === 'code' && sec)) continue;
      walk(x, k, false);
    }
  };
  if (isObj(c)) for (const [k, v] of Object.entries(c)) {
    if (k === 'sections' && isObj(v)) for (const [id, s] of Object.entries(v)) walk(s, id, isHtml(s, id));
    else walk(v, k, false);
  }
  return found;
}
function newScriptLink(old: any, next: any): boolean {
  const before = scriptLinks(old);
  return [...scriptLinks(next)].some(s => !before.has(s));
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
