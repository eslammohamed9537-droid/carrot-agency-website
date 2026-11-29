import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, MessageEvent, NotFoundException, Param, ParseIntPipe, Patch, Post, Sse } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Observable, Subject, interval, map, merge } from 'rxjs';
import type { Booking } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { isObj, optStr } from '../common/util';
import { Admin, CurrentMe } from '../auth/auth.guard';
import type { Me } from '../auth/perms';

const STATUSES = ['new', 'contacted', 'confirmed', 'done', 'cancelled'];
const PHONE_RE = /^[0-9+() -]{7,20}$/;

/* the dashboard uses the same field names as before (snake_case) */
const out = (b: Booking) => ({
  id: b.id, created_at: b.createdAt, name: b.name, phone: b.phone, service: b.service, location: b.location,
  preferred_date: b.preferredDate, preferred_time: b.preferredTime, message: b.message, lang: b.lang,
  extra: b.extra, status: b.status, notes: b.notes, handled_by_email: b.handledByEmail,
});

/* answers to the owner's extra questions: up to 20, short text only */
function cleanExtra(v: unknown) {
  if (!isObj(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v).slice(0, 20)) {
    const key = String(k).trim().slice(0, 100), s = typeof val === 'string' || typeof val === 'number' ? String(val).trim().slice(0, 1000) : '';
    if (key && s) out[key] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

@Controller('api/bookings')
export class BookingsController {
  /* new, changed and deleted bookings, pushed to open dashboards */
  private events = new Subject<{ type: 'insert' | 'update' | 'delete'; row?: ReturnType<typeof out>; id?: number }>();

  constructor(private db: PrismaService) {}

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
        extra: cleanExtra(b.extra),
      },
    });
    this.events.next({ type: 'insert', row: out(row) });
    return { ok: true };
  }

  @Get() @Admin('bookings_view')
  async list() {
    return (await this.db.booking.findMany({ orderBy: { createdAt: 'desc' }, take: 500 })).map(out);
  }

  /* Server-Sent Events: the dashboard keeps this open and gets each change as it happens */
  @Sse('stream') @Admin('bookings_view')
  stream(): Observable<MessageEvent> {
    return merge(
      this.events.pipe(map(e => ({ data: e }) as MessageEvent)),
      interval(25_000).pipe(map(() => ({ type: 'ping', data: '' }) as MessageEvent)),
    );
  }

  @Patch(':id') @Admin('bookings_manage')
  async update(@CurrentMe() me: Me, @Param('id', ParseIntPipe) id: number, @Body() b: any) {
    const data: any = { handledByEmail: me.email };
    if (b?.status !== undefined) {
      if (!STATUSES.includes(b.status)) throw new BadRequestException('bad_status');
      data.status = b.status;
    }
    if (b?.notes !== undefined) data.notes = optStr(b.notes, 2000, 'notes');
    const row = await this.db.booking.update({ where: { id }, data }).catch(() => null);
    if (!row) throw new NotFoundException();
    this.events.next({ type: 'update', row: out(row) });
    return out(row);
  }

  @Delete(':id') @HttpCode(204) @Admin('bookings_delete')
  async remove(@Param('id', ParseIntPipe) id: number) {
    const r = await this.db.booking.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException();
    this.events.next({ type: 'delete', id });
  }
}
