import type { NextFunction, Request, Response } from 'express';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONFIG } from '../common/config';

/* Light copies of the site's pictures: /t/<width>/img/... and /t/<width>/media/img/...
   The owner uploads pictures as they are (several MB each); visitors get a WebP no wider than they need.
   Originals are never touched. Copies are made on the first request and kept in MEDIA_DIR/.thumbs.
   Anything that cannot be converted (animations, unknown files, sharp missing) is sent as the original. */
export const WIDTHS = [800, 1200, 1600, 2000];
const PIC = /^\/(\d+)\/((?:media\/)?img\/[A-Za-z0-9][\w.-]*\.(?:jpe?g|png|webp))$/i;
const dir = path.join(CONFIG.mediaDir, '.thumbs');

let sharp: any = null;
try { sharp = require('sharp'); sharp.concurrency(1); sharp.cache(false); fs.mkdirSync(dir, { recursive: true }); }
catch (e) { sharp = null; console.warn('light pictures are off:', (e as Error).message); }

const making = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();

async function make(src: string, width: number, out: string): Promise<string> {
  const info = await sharp(src).metadata();
  /* moving pictures stay as they are (an animated PNG reads as one page, but carries an acTL chunk) */
  if ((info.pages || 1) > 1) return src;
  if (info.format === 'png') {
    const f = await fs.promises.open(src), head = Buffer.alloc(4096);
    try { await f.read(head, 0, 4096, 0); } finally { await f.close(); }
    if (head.includes('acTL')) return src;
  }
  const tmp = `${out}.${process.pid}.tmp`;
  const done = await sharp(src).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 85, effort: 4 }).toFile(tmp);
  /* already lighter than our copy: keep a copy of the original bytes, so this is decided once */
  if (done.size >= fs.statSync(src).size) await fs.promises.copyFile(src, tmp);
  await fs.promises.rename(tmp, out);
  return out;
}
/* the copies have no extension; say what they are from their first bytes */
const typeOf = (b: Buffer) => (b.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : b[0] === 0x89 ? 'image/png' : 'image/jpeg');

export async function pics(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const m = PIC.exec(req.path), width = m ? +m[1] : 0;
  if (!m || !WIDTHS.includes(width)) return next();
  const media = m[2].startsWith('media/');
  const src = media ? path.join(CONFIG.mediaDir, m[2].slice('media/'.length)) : path.join(CONFIG.siteDir, m[2]);
  let st: fs.Stats;
  try { st = await fs.promises.stat(src); if (!st.isFile()) return next(); } catch { return next(); }
  res.set('Cache-Control', media ? 'public, max-age=31536000, immutable' : 'public, max-age=604800');
  const original = () => res.sendFile(src);
  if (!sharp) return original();
  const key = crypto.createHash('sha1').update([m[2], st.size, Math.round(st.mtimeMs), width, 'v2'].join('|')).digest('hex'), out = path.join(dir, key);
  try {
    let file = out;
    if (!fs.existsSync(out)) {
      /* one picture at a time, and one job per picture however many visitors ask */
      if (!making.has(key)) {
        const job = queue.then(() => make(src, width, out));
        queue = job.catch(() => {}); making.set(key, job);
        job.finally(() => making.delete(key)).catch(() => {});
      }
      file = await making.get(key)!;
    }
    if (file === src) return original();
    const body = await fs.promises.readFile(file);
    res.type(typeOf(body)).send(body);
  } catch (e) { console.warn('light picture failed', m[2], (e as Error).message); original(); }
}
