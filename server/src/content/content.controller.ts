import { Body, Controller, Get, NotFoundException, Param, ParseIntPipe, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../common/prisma.service';
import { CONFIG } from '../common/config';
import { origin } from '../common/util';
import { Admin, CurrentMe } from '../auth/auth.guard';
import type { Me } from '../auth/perms';
import { ContentService } from './content.service';
import { withSeo } from './seo';

/* ---------- dashboard ---------- */
@Controller('api')
export class ContentController {
  constructor(private content: ContentService, private db: PrismaService) {}

  @Get('content') @Admin()
  async get() {
    const c = await this.content.current();
    return c ? { content: c.content, updated_at: c.updatedAt, updated_by_email: c.updatedByEmail } : { content: null };
  }

  @Put('content') @Admin()
  async put(@CurrentMe() me: Me, @Body() b: any) {
    const r = await this.content.save(me, b?.content);
    return { updated_at: r.updatedAt };
  }

  @Get('versions') @Admin('versions')
  async versions() {
    const rows = await this.db.contentVersion.findMany({ select: { id: true, savedAt: true, savedByEmail: true }, orderBy: { id: 'desc' }, take: 100 });
    return rows.map(v => ({ id: v.id, saved_at: v.savedAt, saved_by_email: v.savedByEmail }));
  }

  @Get('versions/:id') @Admin('versions')
  async version(@Param('id', ParseIntPipe) id: number) {
    const v = await this.db.contentVersion.findUnique({ where: { id } });
    if (!v) throw new NotFoundException();
    return { content: v.content };
  }
}

/* ---------- the public page ---------- */
@Controller()
export class PageController {
  constructor(private content: ContentService) {}

  /* index.html with the SEO tags built from the latest content */
  @Get(['/', 'index.html'])
  async page(@Req() req: Request, @Res() res: Response) {
    const html = fs.readFileSync(path.join(CONFIG.siteDir, 'index.html'), 'utf8');
    const c = await this.content.forPage();
    res.set('Cache-Control', 'no-cache').type('html').send(c ? withSeo(html, c, origin(req)) : html);
  }

  /* the studio membership page for marketing agencies (C.site.agencies over the first version in agencies.js) */
  @Get(['agencies', 'agencies.html'])
  async agencies(@Req() req: Request, @Res() res: Response) {
    const c = await this.content.forPage(), site = (p: string) => fs.readFileSync(path.join(CONFIG.siteDir, p), 'utf8');
    if (req.path.endsWith('/')) return res.redirect(301, '/agencies'); /* the page's links are relative */
    const js = site('agencies.js'), A = { ...JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1)), ...c?.site?.agencies };
    res.set('Cache-Control', 'no-cache');
    if (A.show === false && req.query.preview === undefined) return res.redirect(302, '/');
    const html = site('agencies.html');
    res.type('html').send(c ? withSeo(html, c, origin(req), { path: 'agencies', title: A.pageTitle, description: A.description, image: A.ogImage }) : html);
  }

  /* the pages Google should know, and where that list is */
  private base = (c: any, req: Request) => (String(c?.site?.domain || '').trim() || origin(req)).replace(/\/+$/, '');

  @Get('sitemap.xml')
  async sitemap(@Req() req: Request, @Res() res: Response) {
    const c = await this.content.forPage(), at = (await this.content.current())?.updatedAt, base = this.base(c, req);
    const pages = [base + '/', ...(c?.site?.agencies?.show === false ? [] : [base + '/agencies'])];
    const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
      + pages.map(p => `<url><loc>${x(p)}</loc>${at ? `<lastmod>${at.toISOString().slice(0, 10)}</lastmod>` : ''}</url>\n`).join('') + '</urlset>\n');
  }

  @Get('robots.txt')
  async robots(@Req() req: Request, @Res() res: Response) {
    const c = await this.content.forPage();
    res.type('text/plain').send(fs.readFileSync(path.join(CONFIG.siteDir, 'robots.txt'), 'utf8').trimEnd() + `\n\nSitemap: ${this.base(c, req)}/sitemap.xml\n`);
  }

  /* the page loads content.js with a <script> tag; here it comes from the database */
  @Get('content.js')
  async contentJs(@Res() res: Response) {
    const c = await this.content.forPage();
    res.set('Cache-Control', 'no-cache').type('application/javascript')
      .send('window.CONTENT = ' + JSON.stringify(c).replace(/</g, '\\u003c') + ';\n');
  }

  /* online mode switches on by itself when the site is served by this server */
  @Get('config.js')
  config(@Res() res: Response) {
    res.set('Cache-Control', 'no-cache').type('application/javascript').send('window.CARROT_BACKEND = { api: "/api" };\n');
  }
}
