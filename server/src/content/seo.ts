/* The <head> tags between <!--seo and <!--/seo--> in index.html.
   Same output as seoBlock() in admin.html, but built by the server on every
   request, so link previews and Google always see the latest title and image.
   When the content has no domain yet, the address of the request is used. */
const esc = (s: unknown) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const ar = (o: any) => (o && (o.ar || o.en)) || '';

export function seoBlock(C: any, origin: string): string {
  const S = C.site || {}, th = C.theme || {};
  const dom = (String(S.domain || '').trim() || origin).replace(/\/+$/, '');
  const abs = (p: string) => (!p ? '' : /^https?:/.test(p) ? p : dom + '/' + p.replace(/^\.?\//, ''));
  const ld: any = {
    '@context': 'https://schema.org', '@type': 'LocalBusiness', name: S.brand, description: (S.description && S.description.en) || ar(S.description),
    image: abs(S.ogImage || 'img/og-image.jpg'), logo: abs('img/icon-192.png'), telephone: S.whatsapp ? '+' + S.whatsapp : undefined,
    address: { '@type': 'PostalAddress', streetAddress: (S.address && S.address.en) || ar(S.address), addressCountry: 'EG' },
    sameAs: [S.facebook, S.instagram].filter(Boolean), url: dom + '/',
  };
  const og = S.ogImage || 'img/og-image.jpg';
  return [
    `<meta name="description" content="${esc(ar(S.description))}">`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${esc(S.favicon || 'img/favicon-32.png')}">`,
    `<link rel="icon" type="image/png" sizes="192x192" href="${esc(S.favicon || 'img/icon-192.png')}">`,
    `<link rel="apple-touch-icon" href="${esc(S.favicon || 'img/apple-touch-icon.png')}">`,
    `<meta name="theme-color" content="${esc(th.night || '#0b0f0d')}">`,
    `<title>${esc(ar(S.title))}</title>`,
    `<link rel="canonical" href="${esc(dom)}/">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${esc(S.brand)}">`,
    '<meta property="og:locale" content="ar_EG">',
    `<meta property="og:title" content="${esc(ar(S.title))}">`,
    `<meta property="og:description" content="${esc(ar(S.description))}">`,
    `<meta property="og:url" content="${esc(dom)}/">`,
    `<meta property="og:image" content="${esc(abs(og))}">`,
    og === 'img/og-image.jpg' ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">' : '',
    `<meta property="og:image:alt" content="${esc(ar(S.title))}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    '<script type="application/ld+json">\n' + JSON.stringify(ld).replace(/</g, '\\u003c') + '\n</' + 'script>',
  ].filter(Boolean).join('\n');
}

export function withSeo(html: string, C: any, origin: string): string {
  const a = html.indexOf('<!--seo'), b = html.indexOf('<!--/seo-->');
  if (a < 0 || b < a) return html;
  const start = html.indexOf('-->', a) + 3;
  return html.slice(0, start) + '\n' + seoBlock(C, origin) + '\n' + html.slice(b);
}
