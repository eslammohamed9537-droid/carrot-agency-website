import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, MessageEvent, NotFoundException, Param, ParseIntPipe, Patch, Post, Req, Sse } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Observable, Subject, concatMap, filter, interval, map, merge, takeUntil } from 'rxjs';
import { randomUUID } from 'node:crypto';
import { Prisma, type Booking } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { isObj, optStr } from '../common/util';
import { Admin, COOKIE, CurrentMe, loadMe } from '../auth/auth.guard';
import { can, type Me } from '../auth/perms';
import { PushService } from '../push/push';
import { CrmService } from '../crm/crm';

const STATUSES = ['new', 'contacted', 'no_answer', 'waiting', 'confirmed', 'done', 'cancelled'];
const PHONE_RE = /^[0-9+() -]{7,20}$/;

/* the dashboard uses the same field names as before (snake_case) */
const out = (b: Booking) => ({
  id: b.id, created_at: b.createdAt, name: b.name, phone: b.phone, service: b.service, location: b.location,
  preferred_date: b.preferredDate, preferred_time: b.preferredTime, message: b.message, lang: b.lang,
  extra: b.extra, status: b.status, handled_by_email: b.handledByEmail,
  follow_up_at: b.followUpAt, assignee_email: b.assigneeEmail, source: b.source, log: b.log,
  came_from: b.cameFrom, lost_reason: b.lostReason, price: b.price, deposit: b.deposit,
});

/* answers to the owner's extra questions: up to 40, short text only */
function cleanExtra(v: unknown) {
  if (!isObj(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v).slice(0, 40)) {
    const key = String(k).trim().slice(0, 100), s = typeof val === 'string' || typeof val === 'number' ? String(val).trim().slice(0, 1000) : '';
    if (key && s) out[key] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

/* where the visitor came from, sent by the page: known keys only, short text */
const FROM_KEYS = ['channel', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref', 'page', 'click'];
function cleanFrom(v: unknown) {
  if (!isObj(v)) return undefined;
  const out: Record<string, string> = {};
  for (const k of FROM_KEYS) { const s = typeof v[k] === 'string' ? (v[k] as string).trim().slice(0, 200) : ''; if (s) out[k] = s; }
  return Object.keys(out).length ? out : undefined;
}

/* one line of a booking's history */
interface Entry { id: string; at: string; by: string; t: 'note' | 'status' | 'follow' | 'assign' | 'edit' | 'created' | 'lost' | 'from' | 'price' | 'deposit'; text?: string; from?: string | null; to?: string | null }
const entry = (me: Me, t: Entry['t'], more: Partial<Entry> = {}): Entry => ({ id: randomUUID().slice(0, 8), at: new Date().toISOString(), by: me.email, t, ...more });
const KEEP_LOG = 500;
/* how often an open live stream checks the person may still see bookings (shorter only in the tests) */
const STREAM_CHECK = +(process.env.STREAM_CHECK_MS || 25_000);

/* what the team may correct in a request; [field in the API, column, longest] */
const DETAILS = [['name', 'name', 80], ['phone', 'phone', 20], ['service', 'service', 200], ['location', 'location', 200],
  ['preferred_date', 'preferredDate', 20], ['preferred_time', 'preferredTime', 40], ['message', 'message', 1000]] as const;

function details(b: any, all: boolean) {
  const data: Record<string, string | null> = {};
  for (const [k, col, max] of DETAILS) if (all || b?.[k] !== undefined) data[col] = optStr(b?.[k], max, k);
  if ('phone' in data) data.phone = (data.phone || '').replace(/[^\d+() -]/g, '');
  if (('name' in data && (data.name || '').length < 2) || ('phone' in data && !PHONE_RE.test(data.phone || ''))) throw new BadRequestException('name_or_phone');
  return data;
}
/* a sum of money in pounds: a whole number, or null to clear it */
function money(v: unknown, name: string): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[,\s]/g, '')) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new BadRequestException('bad_' + name);
  return Math.round(n);
}
function when(v: unknown): Date | null {
  if (v == null || v === '') return null;
  const d = typeof v === 'string' ? new Date(v) : new Date(NaN);
  if (isNaN(+d) || d.getFullYear() < 2020 || d.getFullYear() > 2100) throw new BadRequestException('bad_follow_up');
  return d;
}

@Controller('api/bookings')
export class BookingsController {
  /* new, changed and deleted bookings, pushed to open dashboards */
  private events = new Subject<{ type: 'insert' | 'update' | 'delete'; row?: ReturnType<typeof out>; id?: number }>();

  constructor(private db: PrismaService, private push: PushService, private crm: CrmService) {}

  /* the form on the site; anyone can send, with limits */
  @Post() @HttpCode(201) @Throttle({ default: { limit: 6, ttl: 10 * 60_000 } })
  async create(@Body() b: any) {
    if (b?.website) return { ok: true }; /* honeypot field filled: a bot. Pretend it worked */
    const name = optStr(b?.name, 80, 'name') || '', phone = (optStr(b?.phone, 20, 'phone') || '').replace(/[^\d+() -]/g, '');
    if (name.length < 2 || !PHONE_RE.test(phone)) throw new BadRequestException('name_or_phone');
    const now = Date.now();
    const [samePhone, recent] = await Promise.all([
      this.db.booking.count({ where: { phone, createdAt: { gt: new Date(now - 36e5) } } }),
      this.db.booking.count({ where: { createdAt: { gt: new Date(now - 6e5) } } }),
    ]);
    if (samePhone >= 3 || recent >= 40) throw new HttpException('too_many_requests', 429);
    const row = await this.db.booking.create({
      data: {
        name, phone,
        service: optStr(b.service, 200, 'service'), location: optStr(b.location, 200, 'location'),
        preferredDate: optStr(b.preferred_date, 20, 'date'), preferredTime: optStr(b.preferred_time, 40, 'time'),
        message: optStr(b.message, 1000, 'message'), lang: b.lang === 'en' ? 'en' : 'ar',
        extra: cleanExtra(b.extra), cameFrom: cleanFrom(b.came_from),
      },
    });
    this.events.next({ type: 'insert', row: out(row) });
    /* a notification on the team's phones; the visitor never waits for it */
    const agency = /^عضوية إيجنسي/.test(row.service || '');
    this.push.toTeam({ title: (agency ? '🔔 طلب إيجنسي جديد: ' : '🔔 طلب حجز جديد: ') + row.name, body: [row.service, row.location, [row.preferredDate, row.preferredTime].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || row.phone, tag: 'booking-' + row.id, url: '/admin.html#booking-' + row.id }).catch(() => {});
    this.crm.queue(row); /* and on to the sales CRM, if the owner linked one */
    return { ok: true };
  }

  @Get() @Admin('bookings_view')
  async list() {
    return (await this.db.booking.findMany({ orderBy: { createdAt: 'desc' }, take: 3000 })).map(out);
  }

  /* who can be made responsible for a request: everyone who manages bookings */
  @Get('people') @Admin('bookings_view')
  async people() {
    const all = await this.db.admin.findMany({ include: { user: { select: { email: true } } }, orderBy: { createdAt: 'asc' } });
    return all.filter(a => can({ id: a.userId, email: a.user.email, role: a.role as Me['role'], perms: a.perms as any }, 'bookings_manage')).map(a => a.user.email);
  }

  /* a client who called or wrote on WhatsApp, added by the team */
  @Post('manual') @HttpCode(201) @Admin('bookings_manage')
  async manual(@CurrentMe() me: Me, @Body() b: any) {
    const log = [entry(me, 'created')], note = optStr(b?.note, 2000, 'note');
    if (note) log.push(entry(me, 'note', { text: note }));
    const row = await this.db.booking.create({ data: { ...details(b, true), source: 'manual', cameFrom: cleanFrom(b?.came_from), lostReason: optStr(b?.lost_reason, 200, 'lost_reason'), price: money(b?.price, 'price'), deposit: money(b?.deposit, 'deposit'), assigneeEmail: me.email, handledByEmail: me.email, followUpAt: when(b?.follow_up_at), log } as any });
    this.events.next({ type: 'insert', row: out(row) });
    this.crm.queue(row);
    return out(row);
  }

  /* Server-Sent Events: the dashboard keeps this open and gets each change as it happens */
  /* access is checked again every 25 s, so someone removed (or no longer allowed) stops getting requests */
  @Sse('stream') @Admin('bookings_view')
  stream(@Req() req: any): Observable<MessageEvent> {
    const cookie = req.cookies?.[COOKIE];
    const allowed = async () => { const me = await loadMe(this.db, cookie).catch(() => null); return !!me && me !== 'not_admin' && can(me, 'bookings_view'); };
    return merge(
      this.events.pipe(map(e => ({ data: e }) as MessageEvent)),
      interval(STREAM_CHECK).pipe(map(() => ({ type: 'ping', data: '' }) as MessageEvent)),
    ).pipe(takeUntil(interval(STREAM_CHECK).pipe(concatMap(allowed), filter(ok => !ok))));
  }

  /* change one booking with its row locked, so two people writing at once both keep their lines */
  private async change(id: number, fn: (row: Booking, log: Entry[]) => Promise<any> | any) {
    const row = await this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT id FROM bookings WHERE id = ${id} FOR UPDATE`;
      const old = await tx.booking.findUnique({ where: { id } });
      if (!old) throw new NotFoundException();
      const log = [...((Array.isArray(old.log) ? old.log : []) as unknown as Entry[])];
      const data = await fn(old, log);
      return tx.booking.update({ where: { id }, data: { ...data, log: log.slice(-KEEP_LOG) as unknown as Prisma.InputJsonValue } });
    });
    this.events.next({ type: 'update', row: out(row) });
    return out(row);
  }

  /* status, follow-up date, responsible person, corrected details, and/or a new note; every change is written in the history */
  @Patch(':id') @Admin('bookings_manage')
  async update(@CurrentMe() me: Me, @Param('id', ParseIntPipe) id: number, @Body() b: any) {
    if (b?.status !== undefined && !STATUSES.includes(b.status)) throw new BadRequestException('bad_status');
    const note = optStr(b?.note, 2000, 'note'), edit = details(b, false), follow = b?.follow_up_at === undefined ? undefined : when(b.follow_up_at);
    const assignee = b?.assignee_email === undefined ? undefined : optStr(b.assignee_email, 260, 'assignee');
    const lost = b?.lost_reason === undefined ? undefined : optStr(b.lost_reason, 200, 'lost_reason');
    /* the team can say where a client came from (a call, a friend...) when the page could not tell */
    const channel = b?.channel === undefined ? undefined : optStr(b.channel, 60, 'channel');
    const price = b?.price === undefined ? undefined : money(b.price, 'price'), deposit = b?.deposit === undefined ? undefined : money(b.deposit, 'deposit');
    if (assignee && !(await this.people()).includes(assignee)) throw new BadRequestException('bad_assignee');
    return this.change(id, (old, log) => {
      const data: any = { handledByEmail: me.email };
      const edited = DETAILS.filter(([, col]) => col in edit && (edit[col] ?? null) !== (old[col] ?? null));
      if (edited.length) { Object.assign(data, edit); log.push(entry(me, 'edit', { text: edited.map(e => e[0]).join(',') })); }
      if (b?.status !== undefined && b.status !== old.status) {
        data.status = b.status; log.push(entry(me, 'status', { from: old.status, to: b.status }));
        /* nothing left to follow up */
        if (['done', 'cancelled'].includes(b.status) && follow === undefined) data.followUpAt = null;
      }
      if (follow !== undefined && (follow ? +follow : 0) !== (old.followUpAt ? +old.followUpAt : 0)) {
        data.followUpAt = follow; log.push(entry(me, 'follow', { to: follow ? follow.toISOString() : null }));
      }
      if (assignee !== undefined && assignee !== old.assigneeEmail) { data.assigneeEmail = assignee; log.push(entry(me, 'assign', { to: assignee })); }
      if (lost !== undefined && lost !== old.lostReason) { data.lostReason = lost; log.push(entry(me, 'lost', { to: lost })); }
      if (channel !== undefined) {
        const from = isObj(old.cameFrom) ? { ...(old.cameFrom as Record<string, string>) } : {};
        if ((from.channel || null) !== channel) {
          if (channel) from.channel = channel; else delete from.channel;
          data.cameFrom = Object.keys(from).length ? from : Prisma.DbNull; log.push(entry(me, 'from', { from: (old.cameFrom as any)?.channel || null, to: channel }));
        }
      }
      if (price !== undefined && price !== old.price) { data.price = price; log.push(entry(me, 'price', { from: old.price == null ? null : String(old.price), to: price == null ? null : String(price) })); }
      if (deposit !== undefined && deposit !== old.deposit) { data.deposit = deposit; log.push(entry(me, 'deposit', { from: old.deposit == null ? null : String(old.deposit), to: deposit == null ? null : String(deposit) })); }
      if (note) log.push(entry(me, 'note', { text: note }));
      return data;
    });
  }

  /* a note can be removed by whoever wrote it, or an owner */
  @Delete(':id/notes/:note') @Admin('bookings_manage')
  async removeNote(@CurrentMe() me: Me, @Param('id', ParseIntPipe) id: number, @Param('note') note: string) {
    return this.change(id, (_old, log) => {
      const i = log.findIndex(e => e.id === note && e.t === 'note');
      if (i < 0) throw new NotFoundException();
      if (me.role !== 'owner' && log[i].by !== me.email) throw new ForbiddenException('not_your_note');
      log.splice(i, 1);
      return {};
    });
  }

  @Delete(':id') @HttpCode(204) @Admin('bookings_delete')
  async remove(@Param('id', ParseIntPipe) id: number) {
    const r = await this.db.booking.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException();
    this.events.next({ type: 'delete', id });
  }
}
