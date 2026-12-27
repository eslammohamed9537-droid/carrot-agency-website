import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, OnModuleDestroy, OnModuleInit, Post } from '@nestjs/common';
import webpush from 'web-push';
import { PrismaService } from '../common/prisma.service';
import { isObj } from '../common/util';
import { Admin, CurrentMe } from '../auth/auth.guard';
import { can, type Me, type Perms } from '../auth/perms';

/* Notifications on the team's phones and computers, even with the dashboard closed (Web Push).
   The keys are made once and kept in app_settings, so nothing has to be set up by hand.
   Sent for every new request from the site, and when a follow-up time comes. */
interface Note { title: string; body: string; tag?: string; url?: string }

@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  publicKey = '';
  private ready = false;
  private timer?: NodeJS.Timeout;
  private checked = new Date();

  constructor(private db: PrismaService) {}

  async onModuleInit() {
    try {
      let row = await this.db.appSetting.findUnique({ where: { key: 'vapid' } });
      if (!row) {
        const k = webpush.generateVAPIDKeys();
        row = await this.db.appSetting.upsert({ where: { key: 'vapid' }, update: {}, create: { key: 'vapid', value: JSON.stringify(k) } });
      }
      const k = JSON.parse(row.value);
      webpush.setVapidDetails('mailto:noreply@carrot-production.com', k.publicKey, k.privateKey);
      this.publicKey = k.publicKey; this.ready = true;
    } catch (e) { console.error('push keys:', e); }
    /* follow-ups whose time came since the last look */
    this.timer = setInterval(() => this.followUps().catch(() => {}), 60_000);
  }
  onModuleDestroy() { clearInterval(this.timer); }

  /* to everyone who may see bookings (optionally only some people) */
  async toTeam(n: Note, only?: string[]) {
    if (!this.ready) return 0;
    const subs = await this.db.pushSub.findMany({ include: { user: { include: { admin: true } } } });
    let sent = 0;
    await Promise.all(subs.map(async s => {
      const a = s.user.admin; if (!a) return;
      const me: Me = { id: s.userId, email: s.user.email, role: a.role as Me['role'], perms: (a.perms || {}) as Perms };
      if (!can(me, 'bookings_view') || (only && !only.includes(me.email))) return;
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(n), { TTL: 24 * 3600, urgency: 'high' }); sent++; }
      catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await this.db.pushSub.deleteMany({ where: { id: s.id } }); }
    }));
    return sent;
  }

  /* to one person's own devices, whatever they may see (security alerts) */
  async toUser(userId: string, n: Note) {
    if (!this.ready) return;
    const subs = await this.db.pushSub.findMany({ where: { userId } });
    await Promise.all(subs.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(n), { TTL: 24 * 3600, urgency: 'high' }).catch(() => {})));
  }

  async followUps() {
    const now = new Date(), from = this.checked; this.checked = now;
    const due = await this.db.booking.findMany({ where: { followUpAt: { gt: from, lte: now }, status: { notIn: ['done', 'cancelled'] } }, take: 50 });
    for (const b of due) await this.toTeam({ title: '⏰ ميعاد متابعة: ' + b.name, body: [b.service, b.phone].filter(Boolean).join(' · '), tag: 'follow-' + b.id, url: '/admin.html#booking-' + b.id }, b.assigneeEmail ? [b.assigneeEmail] : undefined);
  }
}

/* browsers' own push services only (Chrome/Android, Apple, Firefox, Windows), so the server never posts anywhere else */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const pushHost = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && (PUSH_HOSTS.test(x.hostname) || x.hostname === process.env.PUSH_TEST_HOST); /* the tests use a dead local address */ } catch { return false; } };
const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

@Controller('api/push')
export class PushController {
  constructor(private push: PushService, private db: PrismaService) {}

  @Get('key') @Admin('bookings_view')
  key() { return { key: this.push.publicKey }; }

  /* this browser wants notifications; the same browser signing in as someone else takes it over */
  @Post('subscribe') @HttpCode(200) @Admin('bookings_view')
  async subscribe(@CurrentMe() me: Me, @Body() b: any) {
    const endpoint = str(b?.endpoint, 1000), p256dh = isObj(b?.keys) ? str(b.keys.p256dh, 200) : null, auth = isObj(b?.keys) ? str(b.keys.auth, 100) : null;
    if (!endpoint || !p256dh || !auth || !pushHost(endpoint)) throw new BadRequestException('bad_subscription');
    await this.db.pushSub.upsert({ where: { endpoint }, update: { userId: me.id, p256dh, auth }, create: { userId: me.id, endpoint, p256dh, auth } });
    return { ok: true };
  }

  @Post('unsubscribe') @HttpCode(200) @Admin()
  async unsubscribe(@CurrentMe() me: Me, @Body() b: any) {
    const endpoint = str(b?.endpoint, 1000);
    if (endpoint) await this.db.pushSub.deleteMany({ where: { endpoint, userId: me.id } });
    return { ok: true };
  }

  /* a test notification to my own devices */
  @Post('test') @HttpCode(200) @Admin('bookings_view')
  async test(@CurrentMe() me: Me) {
    return { sent: await this.push.toTeam({ title: '🔔 الإشعارات شغالة', body: 'هيوصلك إشعار هنا مع كل طلب حجز جديد وكل ميعاد متابعة.', tag: 'test', url: '/admin.html#bookings' }, [me.email]) };
  }
}
