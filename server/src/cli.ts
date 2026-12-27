/* Commands for the server console (there is no email, so links are printed here):
     node dist/cli.js invite-owner you@example.com https://your-domain.com
     node dist/cli.js reset-link   you@example.com https://your-domain.com
     node dist/cli.js 2fa-off      you@example.com      (lost the phone and the spare codes)
   With docker compose:  docker compose exec api node dist/cli.js invite-owner ... */
import { PrismaClient } from '@prisma/client';
import * as crypto from 'node:crypto';

/* same as common/crypto.ts, repeated so the console does not need SESSION_SECRET */
const newToken = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

async function main() {
  const [cmd, emailArg, baseArg] = process.argv.slice(2);
  const email = String(emailArg || '').trim().toLowerCase();
  const base = String(baseArg || process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  if (!['invite-owner', 'reset-link', '2fa-off'].includes(cmd) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || (cmd !== '2fa-off' && !/^https?:\/\//.test(base))) {
    console.log('Usage:\n  node dist/cli.js invite-owner <email> <https://site-address>\n  node dist/cli.js reset-link <email> <https://site-address>\n  node dist/cli.js 2fa-off <email>');
    process.exit(1);
  }
  const db = new PrismaClient(), token = newToken();
  try {
    if (cmd === '2fa-off') {
      const r = await db.user.updateMany({ where: { email }, data: { totpOn: false, totpSecret: null, totpCodes: [], tokenVersion: { increment: 1 } } });
      console.log(r.count ? `Two-step login is off for ${email}.` : `No account with the email ${email}.`);
    } else if (cmd === 'invite-owner') {
      const data = { role: 'owner', perms: {}, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 7 * 864e5), invitedBy: 'console' };
      await db.invite.upsert({ where: { email }, create: { email, ...data }, update: data });
      console.log(`\nOwner invite for ${email} (valid 7 days). Open this link to set the password:\n\n  ${base}/admin.html?invite=${token}\n`);
    } else {
      const u = await db.user.update({ where: { email }, data: { resetHash: sha256(token), resetExpires: new Date(Date.now() + 864e5) } }).catch(() => null);
      if (!u) { console.log(`No account with the email ${email}.`); process.exit(1); }
      console.log(`\nPassword link for ${email} (valid 24 hours):\n\n  ${base}/admin.html?reset=${token}\n`);
    }
  } finally { await db.$disconnect(); }
}
main();
