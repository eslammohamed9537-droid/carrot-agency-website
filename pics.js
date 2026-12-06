/* Light pictures for visitors. The server (server/src/media/pics.ts) makes a smaller WebP of any
   picture at t/<width>/<path>; this swaps the paths in a copy of the content before the page is drawn.
   Not used in the dashboard preview (clicks there match the real path) or without the server. */
window.PICS = (function () {
  const RE = /^(?:media\/)?img\/[A-Za-z0-9][\w.-]*\.(?:jpe?g|png|webp)$/i;
  /* shown tiny, or needed as they are */
  const SKIP = { logo: 1, favicon: 1, ogImage: 1, iconImg: 1, headCode: 1, bodyCode: 1, customCss: 1 };
  const light = (p, w) => (typeof p === 'string' && RE.test(p) ? 't/' + w + '/' + p : p);
  /* widthOf(key path like "sections.hero.shots.0.img") -> 800 | 1200 | 1600 | 2000 */
  function all(o, widthOf, at) {
    if (typeof o === 'string') return RE.test(o) ? light(o, widthOf(at || '')) : o;
    if (Array.isArray(o)) return o.map((x, i) => all(x, widthOf, (at ? at + '.' : '') + i));
    if (o && typeof o === 'object') { const r = {}; for (const k in o) r[k] = SKIP[k] ? o[k] : all(o[k], widthOf, (at ? at + '.' : '') + k); return r; }
    return o;
  }
  /* the same picture in another width (the photo viewer asks for a bigger one) */
  const bigger = (p, w) => String(p || '').replace(/^t\/\d+\//, 't/' + w + '/');
  return { light, all, bigger };
})();
