// Runs the whole API test on this laptop: a throwaway in-memory database, the API on port 3100, then test/api.test.mjs.
//   cd server && npm run test:local
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), media = fs.mkdtempSync(path.join(os.tmpdir(), 'carrot-test-'));
const backups = fs.mkdtempSync(path.join(os.tmpdir(), 'carrot-backups-'));
fs.writeFileSync(path.join(backups, 'carrot-2026-12-08.sql.gz'), 'fake dump'); fs.writeFileSync(path.join(backups, 'offsite.txt'), 'ok 2026-12-08T03:00:00+00:00\n');
const db = await PGlite.create(), pg = new PGLiteSocketServer({ db, port: 54329, host: '127.0.0.1', maxConnections: 20 });
await pg.start();
const env = { ...process.env, DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54329/postgres?sslmode=disable&connection_limit=1&pool_timeout=30&pgbouncer=true',
  SESSION_SECRET: 'test-only-secret-test-only-secret-1234', COOKIE_SECURE: 'false', SITE_DIR: path.join(root, '..'), MEDIA_DIR: media, BACKUP_DIR: backups, PORT: '3100', STREAM_CHECK_MS: '1000', PUSH_TEST_HOST: '127.0.0.1', API: 'http://localhost:3100' };
/* async on purpose: the database lives in this process */
const run = (cmd, args) => new Promise(res => spawn(cmd, args, { cwd: root, env, stdio: 'inherit' }).on('exit', res));
let code = await run('npm', ['run', 'build']) || await run('npx', ['prisma', 'migrate', 'deploy']);
if (!code) {
  const api = spawn('node', ['dist/main.js'], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 60 && !(await fetch(env.API + '/api/health').then(r => r.ok, () => false)); i++) await new Promise(r => setTimeout(r, 500));
  code = await run('npm', ['test']);
  api.kill();
}
await pg.stop().catch(() => {}); fs.rmSync(media, { recursive: true, force: true });
process.exit(code || 0);
