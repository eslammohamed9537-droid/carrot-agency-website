import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express from 'express';
import * as path from 'node:path';
import { AppModule } from './app.module';
import { CONFIG } from './common/config';
import { pics } from './media/pics';
import { realIp } from './common/real-ip';
import { readSession } from './common/crypto';
import { COOKIE } from './auth/auth.guard';

/* the dashboard runs only its own scripts and the two picture converters, and talks only to this server
   ('unsafe-eval' is for the iPhone picture converter, which builds its code as it runs) */
const ADMIN_CSP = ["default-src 'self'", "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/heic2any@0.0.4/ https://cdn.jsdelivr.net/npm/utif@3.1.0/",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' data: https://fonts.gstatic.com", "img-src 'self' data: blob: https:", "media-src 'self' blob: https:",
  "connect-src 'self' blob:", "worker-src 'self' blob:", "frame-src 'self' https:", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", 'upgrade-insecure-requests'].join('; ');

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.set('trust proxy', 1); /* behind Caddy: the visitor's real IP is used for rate limits */
  app.use(realIp); /* and behind Cloudflare too (see common/real-ip.ts) */
  app.use(cookieParser());
  /* Request bodies are read into memory, so a big one is only accepted from someone signed in
     (the cookie's signature is checked here; the full check is the guard's): saving the site content
     and the pieces of big uploads (raw bytes, see media.controller.ts). Everything else, the public
     booking form included, may send at most 1 MB. */
  const signed = (req: express.Request) => !!readSession(req.cookies?.[COOKIE]);
  const bigJson = express.json({ limit: '64mb' }), smallJson = express.json({ limit: '1mb' });
  const pieces = express.raw({ type: () => true, limit: '60mb' });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path === '/api/media/part') return signed(req) ? pieces(req, res, next) : res.status(401).json({ message: 'not_signed_in' });
    return (req.path === '/api/content' && req.method === 'PUT' && signed(req) ? bigJson : smallJson)(req, res, next);
  });
  app.disable('x-powered-by');
  /* Changes are accepted only from this site's own pages. The login cookie is SameSite=Strict already, but the
     other systems on our subdomains (crm., tasks.) count as the same site, so a hole in one must not reach here. */
  app.use('/api', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const from = req.get('sec-fetch-site'), o = req.get('origin');
    let ok = !from || from === 'same-origin' || from === 'none';
    if (ok && o) try { ok = new URL(o).host === req.get('host'); } catch { ok = false; }
    return ok ? next() : res.status(403).json({ message: 'cross_site' });
  });

  /* same security headers as the _headers file used for static hosts */
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'X-Frame-Options': 'SAMEORIGIN',
      /* the site is only ever reached over HTTPS (Caddy); browsers remember that for a year */
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      /* no other site may frame the pages, no plugins, no <base> tricks, forms only to this site.
         Scripts and pictures are not restricted here: the page uses inline code, Google fonts,
         YouTube/Drive players, Analytics and the Pixel, and the owner's own head code. */
      'Content-Security-Policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests",
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      'X-Permitted-Cross-Domain-Policies': 'none',
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });

  /* the site's own files. Only these are public: not server/, backup/, docs/ or notes */
  const site = (p: string) => path.join(CONFIG.siteDir, p);
  const files = { maxAge: '7d' };
  app.use('/t', pics); /* light copies of the pictures below */
  app.use('/img', express.static(site('img'), files));
  app.use('/video', express.static(site('video'), files));
  /* uploads; an SVG opened on its own may not run scripts on this site */
  app.use('/media', express.static(CONFIG.mediaDir, { maxAge: '365d', immutable: true,
    setHeaders: (res, p) => { if (p.endsWith('.svg')) res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"); } }));
  for (const f of ['admin.html', 'admin-cloud.js']) {
    app.use('/' + f, (req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': ADMIN_CSP }).sendFile(site(f));
    });
  }
  /* the dashboard's notification worker and its home-screen app file */
  app.use('/sw.js', (_req: express.Request, res: express.Response) => res.set({ 'Cache-Control': 'no-cache', 'Content-Type': 'text/javascript; charset=utf-8' }).sendFile(site('sw.js')));
  app.use('/admin.webmanifest', (_req: express.Request, res: express.Response) => res.set({ 'Cache-Control': 'no-cache', 'Content-Type': 'application/manifest+json' }).sendFile(site('admin.webmanifest')));
  for (const f of ['ui.js', 'video.js', 'agencies.js', 'pics.js']) app.use('/' + f, (_req: express.Request, res: express.Response) => res.set('Cache-Control', 'no-cache').sendFile(site(f)));

  app.enableShutdownHooks();
  await app.listen(CONFIG.port, '0.0.0.0');
  /* big uploads on slow connections can take long: no time limit on a request (Node's default is 5 minutes) */
  const http = app.getHttpServer(); http.requestTimeout = 0; http.timeout = 0;
  console.log(`Carrot API on :${CONFIG.port} · site ${CONFIG.siteDir} · media ${CONFIG.mediaDir}`);
}
main();
