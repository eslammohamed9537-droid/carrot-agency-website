import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Admin } from '../auth/auth.guard';
import { CONFIG } from '../common/config';

/* The daily database copies made by the "backup" service in docker-compose.yml (./backups, mounted read-only),
   so the owner can keep one off the server with a click. Owners only. */
const NAME = /^carrot-\d{4}-\d\d-\d\d\.sql\.gz$/;

@Controller('api/backup')
@Admin('owner')
export class BackupController {
  @Get()
  async list() {
    const files = await fs.readdir(CONFIG.backupDir).catch(() => [] as string[]);
    const db = await Promise.all(files.filter(f => NAME.test(f)).map(async f => {
      const s = await fs.stat(path.join(CONFIG.backupDir, f)); return { name: f, size: s.size, at: s.mtime };
    }));
    /* the offsite service writes "ok <time>" or "fail <time>" after each run */
    const last = (await fs.readFile(path.join(CONFIG.backupDir, 'offsite.txt'), 'utf8').catch(() => '')).trim().split(/\s+/);
    return { db: db.sort((a, b) => b.name.localeCompare(a.name)), offsite: { remote: CONFIG.offsite, ok: last[0] === 'ok', failed: last[0] === 'fail', at: last[1] || null } };
  }

  @Get(':name')
  async file(@Param('name') name: string, @Res() res: Response) {
    if (!NAME.test(name)) throw new NotFoundException();
    const f = path.join(CONFIG.backupDir, name);
    await fs.access(f).catch(() => { throw new NotFoundException(); });
    res.set('Cache-Control', 'no-store').download(f, name);
  }
}
