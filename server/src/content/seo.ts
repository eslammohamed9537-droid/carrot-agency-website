/* The <head> tags between <!--seo and <!--/seo--> in index.html.
   Same output as seoBlock() in admin.html, but built by the server on every
   request, so link previews and Google always see the latest title and image.
   When the content has no domain yet, the address of the request is used. */
const esc = (s: unknown) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const ar = (o: any) => (o && (o.ar || o.en)) || '';

/* another page of the site (agencies.html): its own address, title, description and picture */
export interface SeoPage { path: string; title: any; description: any; image?: string }

export function seoBlock(C: any, origin: string, page?: SeoPage): string {
  const S = page ? { ...C.site, title: page.title, description: page.description, ogImage: page.image || C.site?.ogImage } : C.site || {}, th = C.theme || {};
  const dom = (String(S.domain || '').trim() || origin).replace(/\/+$/, '');
  const abs = (p: string) => (!p ? '' : /^https?:/.test(p) ? p : dom + '/' + p.replace(/^\.?\//, ''));
  const ld: any = {
    '@context': 'https://schema.org', '@type': 'LocalBusiness', name: S.brand, description: (S.description && S.description.en) || ar(S.description),
    image: abs(S.ogImage || 'img/og-image.jpg'), logo: abs('img/icon-192.png'), telephone: S.whatsapp ? '+' + S.whatsapp : undefined,
    address: { '@type': 'PostalAddress', streetAddress: (S.address && S.address.en) || ar(S.address), addressCountry: 'EG' },
    sameAs: [S.facebook, S.instagram].filter(Boolean), url: dom + '/',
  };
  const og = S.ogImage || 'img/og-image.jpg', here = dom + '/' + (page ? page.path : '');
  return [
    `<meta name="description" content="${esc(ar(S.description))}">`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${esc(S.favicon || 'img/favicon-32.png')}">`,
    `<link rel="icon" type="image/png" sizes="192x192" href="${esc(S.favicon || 'img/icon-192.png')}">`,
    `<link rel="apple-touch-icon" href="${esc(S.favicon || 'img/apple-touch-icon.png')}">`,
    `<meta name="theme-color" content="${esc(th.night || '#0b0f0d')}">`,
    `<title>${esc(ar(S.title))}</title>`,
    `<link rel="canonical" href="${esc(here)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${esc(S.brand)}">`,
    '<meta property="og:locale" content="ar_EG">',
    `<meta property="og:title" content="${esc(ar(S.title))}">`,
    `<meta property="og:description" content="${esc(ar(S.description))}">`,
    `<meta property="og:url" content="${esc(here)}">`,
    `<meta property="og:image" content="${esc(abs(og))}">`,
    og === 'img/og-image.jpg' || og === 'img/agencies-og.jpg' ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">' : '',
    `<meta property="og:image:alt" content="${esc(ar(S.title))}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    '<script type="application/ld+json">\n' + JSON.stringify(ld).replace(/</g, '\\u003c') + '\n</' + 'script>',
  ].filter(Boolean).join('\n');
}

export function withSeo(html: string, C: any, origin: string, page?: SeoPage): string {
  const a = html.indexOf('<!--seo'), b = html.indexOf('<!--/seo-->');
  if (a < 0 || b < a) return html;
  const start = html.indexOf('-->', a) + 3;
  let out = html.slice(0, start) + '\n' + seoBlock(C, origin, page) + (page ? '' : heroPreload(C)) + '\n' + html.slice(b);
  if (!page) out = themeFonts(out, C);
  return out;
}

/* Speed: the first hero picture starts downloading with the page instead of after the script has drawn it
   (same light copies and widths the page asks for: 2000 wide above 900 px, else 1600). */
const LIGHT = /^(?:media\/)?img\/[A-Za-z0-9][\w.-]*\.(?:jpe?g|png|webp)$/i;
function heroPreload(C: any): string {
  const hero = C?.sections?.hero;
  if (!hero || hero.visible === false || !(C.order || []).includes('hero')) return '';
  const first = (hero.shots || []).find((s: any) => s && !s.hidden);
  const img = first && typeof first.img === 'string' ? first.img : '';
  if (!img || (first.video && !/youtu/.test(first.video))) return '';
  if (!LIGHT.test(img)) return `\n<link rel="preload" as="image" href="${esc(img)}" fetchpriority="high">`;
  return `\n<link rel="preload" as="image" href="t/1600/${esc(img)}" media="(max-width: 900px)" fetchpriority="high">` +
    `\n<link rel="preload" as="image" href="t/2000/${esc(img)}" media="(min-width: 901px)" fetchpriority="high">`;
}

/* Speed: only the theme's two fonts are downloaded (the page's built-in links are for the default fonts).
   Each link is written exactly as the page's loadFont() would, so nothing is fetched twice. */
function themeFonts(html: string, C: any): string {
  const a = html.indexOf('<!--fonts'), b = html.indexOf('<!--/fonts-->');
  if (a < 0 || b < a) return html;
  const weights: Record<string, string> = {};
  const list = /const FONTS=\{([^}]*)\}/.exec(html);
  if (list) for (const m of list[1].matchAll(/'([^']+)':'([^']+)'/g)) weights[m[1]] = m[2];
  const t = C?.theme || {}, clean = (v: unknown) => String(v || '').trim().replace(/[^A-Za-z0-9 ]/g, '');
  const fonts = [...new Set([clean(t.headingFontCustom) || t.headingFont || 'Readex Pro', clean(t.bodyFontCustom) || t.bodyFont || 'IBM Plex Sans Arabic'])]
    .filter(f => typeof f === 'string' && (weights[f] || /^[A-Za-z0-9 ]{2,40}$/.test(f)));
  const links = fonts.map(f => `<link rel="stylesheet" data-font="${esc(f)}" href="https://fonts.googleapis.com/css2?family=${esc(f.replace(/ /g, '+'))}:wght@${esc(weights[f] || '400;500;700')}&display=swap">`).join('');
  return html.slice(0, html.indexOf('-->', a) + 3) + links + html.slice(b);
}
