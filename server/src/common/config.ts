import * as path from 'node:path';

/* Every setting comes from the environment (see .env.example). */
const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing environment variable ${k}`);
  return v;
};

export const CONFIG = {
  port: +env('PORT', '3000'),
  /* long random string used to sign login cookies */
  sessionSecret: env('SESSION_SECRET'),
  /* folder with index.html, admin.html, img/ ... (the site itself) */
  siteDir: path.resolve(env('SITE_DIR', path.join(__dirname, '..', '..', '..'))),
  /* uploaded files live here and are served at /media */
  mediaDir: path.resolve(env('MEDIA_DIR', path.join(__dirname, '..', '..', 'media'))),
  /* "false" only for plain http while testing locally */
  secureCookies: env('COOKIE_SECURE', 'true') !== 'false',
  sessionDays: 7,
  /* upload size cap in MB; 0 (the default) means no limit */
  maxUploadMb: Math.max(0, +env('MAX_UPLOAD_MB', '0') || 0),
};
if (CONFIG.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
