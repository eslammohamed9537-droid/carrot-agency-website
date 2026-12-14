import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../common/prisma.service';
import { CONFIG } from '../common/config';
import type { Me } from '../auth/perms';
import { deniedArea, validContent } from './content-perms';

const KEEP_VERSIONS = 100;

@Injectable()
export class ContentService {
  /* the published content, kept in memory so every page view does not hit the database */
  private cache: { content: any; updatedAt: Date; updatedByEmail: string | null } | null | undefined;

  constructor(private db: PrismaService) {}

  async current() {
    if (this.cache === undefined) {
      const row = await this.db.siteContent.findUnique({ where: { id: 1 } });
      this.cache = row ? { content: row.content, updatedAt: row.updatedAt, updatedByEmail: row.updatedByEmail } : null;
    }
    return this.cache;
  }

  /* what the page gets: the published content, or content.js from the site folder before the first publish */
  async forPage(): Promise<any | null> {
    const c = await this.current();
    if (c) return c.content;
    try {
      const txt = fs.readFileSync(path.join(CONFIG.siteDir, 'content.js'), 'utf8');
      const json = txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1);
      return JSON.parse(json);
    } catch { return null; }
  }

  async save(me: Me, content: unknown) {
    const bad = validContent(content);
    if (bad) throw new BadRequestException(bad);
    if (JSON.stringify(content).length > 50_000_000) throw new BadRequestException('content_too_big');
    const result = await this.db.$transaction(async tx => {
      /* lock the row so two saves at the same moment are checked one after the other */
      await tx.$executeRaw`SELECT id FROM site_content WHERE id = 1 FOR UPDATE`;
      const old = await tx.siteContent.findUnique({ where: { id: 1 } });
      const denied = deniedArea(me, old?.content, content);
      if (denied === 'first_publish') throw new ForbiddenException('no_perm:first_publish');
      if (denied === 'script_link') throw new BadRequestException('script_link');
      if (denied) throw new ForbiddenException('no_perm:' + denied);
      if (old) {
        await tx.contentVersion.create({ data: { content: old.content as any, savedAt: old.updatedAt, savedByEmail: old.updatedByEmail } });
        const keep = await tx.contentVersion.findMany({ select: { id: true }, orderBy: { id: 'desc' }, skip: KEEP_VERSIONS - 1, take: 1 });
        if (keep.length) await tx.contentVersion.deleteMany({ where: { id: { lt: keep[0].id } } });
      }
      return tx.siteContent.upsert({
        where: { id: 1 },
        create: { id: 1, content: content as any, updatedByEmail: me.email },
        update: { content: content as any, updatedAt: new Date(), updatedByEmail: me.email },
      });
    });
    this.cache = { content: result.content, updatedAt: result.updatedAt, updatedByEmail: result.updatedByEmail };
    return result;
  }
}
