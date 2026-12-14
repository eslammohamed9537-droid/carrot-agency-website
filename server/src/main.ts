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

  /* same security headers as the _headers file used for static hosts */
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'X-Frame-Options': 'SAMEORIGIN',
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
      res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }).sendFile(site(f));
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
