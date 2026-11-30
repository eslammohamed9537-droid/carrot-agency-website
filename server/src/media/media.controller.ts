import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONFIG } from '../common/config';
import { Admin } from '../auth/auth.guard';

/* Uploads are saved in MEDIA_DIR/img or MEDIA_DIR/video and served at /media/...
   The content stores "media/img/<name>" (relative, like the built-in img/ files). */
const TYPES: Record<'img' | 'video', Record<string, string>> = {
  img: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg' },
  video: { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' },
};
const kindOf = (k: unknown) => (k === 'video' ? 'video' : k === 'img' ? 'img' : null);
const SAFE_PATH = /^(img|video)\/[a-z0-9][a-z0-9-]{0,80}\.(jpg|png|webp|gif|avif|svg|mp4|webm|mov)$/;

for (const k of ['img', 'video']) fs.mkdirSync(path.join(CONFIG.mediaDir, k), { recursive: true });

const storage = diskStorage({
  destination: (req, _file, cb) => cb(null, path.join(CONFIG.mediaDir, kindOf(req.query.kind) || 'img')),
  filename: (req, file, cb) => {
    const kind = kindOf(req.query.kind)!, ext = TYPES[kind][file.mimetype];
    const base = file.originalname.replace(/\.[^.]*$/, '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || kind;
    cb(null, `${Date.now().toString(36)}-${base}.${ext}`);
  },
});

@Controller('api/media')
export class MediaController {
  @Get() @Admin()
  list() {
    const out: { path: string; url: string; created_at: Date; size: number }[] = [];
    for (const kind of ['img', 'video']) {
      for (const name of fs.readdirSync(path.join(CONFIG.mediaDir, kind))) {
        if (name.startsWith('.')) continue;
        const st = fs.statSync(path.join(CONFIG.mediaDir, kind, name));
        out.push({ path: `${kind}/${name}`, url: `media/${kind}/${name}`, created_at: st.mtime, size: st.size });
      }
    }
    return out.sort((a, b) => +b.created_at - +a.created_at);
  }

  @Post() @Admin('media')
  @UseInterceptors(FileInterceptor('file', {
    storage,
    limits: { fileSize: 100 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
      const kind = kindOf(req.query.kind);
      cb(kind && TYPES[kind][file.mimetype] ? null : new BadRequestException('bad_file_type'), !!kind && !!TYPES[kind][file.mimetype]);
    },
  }))
  upload(@Query('kind') kind: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file || !kindOf(kind)) throw new BadRequestException('no_file');
    return { path: `${kind}/${file.filename}`, url: `media/${kind}/${file.filename}` };
  }

  /* short video links (vm.tiktok.com/..., fb.watch/..., facebook.com/share/...) -> the full link the page can embed.
     Only these hosts are followed, at every hop, so this cannot be pointed at anything else. */
  @Post('resolve') @HttpCode(200) @Admin()
  async resolve(@Body() b: any) {
    const ok = /^(vm|vt|www|m)\.tiktok\.com$|^tiktok\.com$|^fb\.watch$|^(www|m|web)\.facebook\.com$|^facebook\.com$|^dai\.ly$|^youtu\.be$/;
    let url: URL;
    try { url = new URL(String(b?.url || '')); } catch { throw new BadRequestException('bad_url'); }
    for (let hop = 0; hop < 6; hop++) {
      if (url.protocol !== 'https:' || !ok.test(url.hostname)) break;
      const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36', Accept: 'text/html' } }).catch(() => null);
      const next = r && r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
      if (!next) break;
      url = new URL(next, url);
    }
    url.searchParams.delete('_rdr'); url.searchParams.delete('rdid'); url.searchParams.delete('share_url');
    return { url: url.toString() };
  }

  @Delete() @HttpCode(204) @Admin('media')
  remove(@Query('path') p: string) {
    if (!SAFE_PATH.test(p || '')) throw new BadRequestException('bad_path');
    const full = path.join(CONFIG.mediaDir, p);
    if (!fs.existsSync(full)) throw new NotFoundException();
    fs.unlinkSync(full);
  }
}
