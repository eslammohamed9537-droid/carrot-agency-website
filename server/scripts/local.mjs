// Run the whole site on this laptop through the NestJS backend, with no Docker and no Postgres install.
//   cd server
//   npm install          (first time only)
//   npm run local -- you@example.com     (the email is only needed the first time, to make the owner)
// Then open http://localhost:3000 (site) and http://localhost:3000/admin.html (dashboard).
// The database is PGlite (real Postgres compiled to WebAssembly) saved in server/.local/db,
// so content, team and bookings stay between runs. Uploads go to server/.local/media.
// Stop with Ctrl+C. For the real server use docker compose (docs/backend-setup.md).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const local = path.join(root, '.local');
const PORT = process.env.PORT || '3000', DB_PORT = 54320;
fs.mkdirSync(path.join(local, 'media'), { recursive: true });

/* a signing secret made once and kept, so logins survive restarts */
const secretFile = path.join(local, 'secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });

const db = await PGlite.create(path.join(local, 'db'));
/* several connections: the API runs some queries side by side (the default allows only one) */
const pg = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1', maxConnections: 20 });
await pg.start();

const env = {
  ...process.env,
  /* one connection: PGlite runs one query at a time anyway, and Prisma queues the rest itself */
  DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable&connection_limit=1&pool_timeout=30&pgbouncer=true`,
  SESSION_SECRET: fs.readFileSync(secretFile, 'utf8').trim(),
  COOKIE_SECURE: 'false',
  SITE_DIR: path.join(root, '..'),
  MEDIA_DIR: path.join(local, 'media'),
  PORT,
};
/* async on purpose: the database lives in this same process and must keep answering meanwhile */
const run = (cmd, args) => new Promise((res, rej) => spawn(cmd, args, { cwd: root, env, stdio: 'inherit' })
  .on('exit', code => (code ? rej(new Error(`${cmd} ${args.join(' ')} failed (${code})`)) : res())));

let api;
const stop = async () => { if (api) api.kill(); await pg.stop().catch(() => {}); await db.close().catch(() => {}); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);

try {
  /* build after any change to the backend code, then bring the tables up to date */
  const newest = d => fs.readdirSync(d, { withFileTypes: true }).reduce((t, e) => Math.max(t, e.isDirectory() ? newest(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs), 0);
  const built = fs.existsSync(path.join(root, 'dist', 'main.js')) ? fs.statSync(path.join(root, 'dist', 'main.js')).mtimeMs : 0;
  if (newest(path.join(root, 'src')) > built) await run('npm', ['run', 'build']);
  await run('npx', ['prisma', 'migrate', 'deploy']);

  /* first run: an owner invite link to set the password */
  const owners = (await db.query("select count(*)::int as n from admins where role = 'owner'")).rows[0].n;
  if (!owners) {
    const email = process.argv[2];
    if (email) await run('node', ['dist/cli.js', 'invite-owner', email, `http://localhost:${PORT}`]);
    else console.log('\n⚠  No owner yet. Stop with Ctrl+C and run:  npm run local -- your@email.com\n');
  }
} catch (e) { console.error(e.message); await stop(); }

api = spawn('node', ['dist/main.js'], { cwd: root, env, stdio: 'inherit' });
api.on('exit', code => { if (code) console.error('API stopped with code', code); stop(); });
setTimeout(() => console.log(`\n  الموقع:     http://localhost:${PORT}\n  الداشبورد:  http://localhost:${PORT}/admin.html\n  (Ctrl+C للإيقاف)\n`), 2500);
