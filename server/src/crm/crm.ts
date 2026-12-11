import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, NotFoundException, OnModuleDestroy, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import type { Booking } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { Admin } from '../auth/auth.guard';

/* Every new request from the site goes on to the owner's sales CRM ("نظام المبيعات"), which has a
   link that takes clients in (/api/leads/<brand>~<key>, made in its settings). The link holds the
   CRM's key, so it lives here on the server (app_settings "crm") and is never sent to the page.
   The request is saved in bookings first, so a CRM that is down loses nobody: the server tries
   again a few times, and the owner can send any request again from the team screen. */
interface Sent { id: number; name: string; at: string; ok: boolean; existing?: boolean; error?: string; tries: number }
interface Settings { url: string; on: boolean; manual: boolean; sent: Sent[] }
const KEY = 'crm', KEEP = 30;
const RETRY = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
const CHANNEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok', google: 'Google', youtube: 'YouTube', whatsapp: 'WhatsApp', snapchat: 'Snapchat', x: 'X', linkedin: 'LinkedIn', email: 'Email', call: 'مكالمة', friend: 'ترشيح', 'walk-in': 'جه الاستوديو' };

/* what the CRM's link understands: name, phone, email, service, notes, source, campaign */
export function leadOf(b: Booking) {
  const from = (b.cameFrom || {}) as Record<string, string>, extra = (b.extra || {}) as Record<string, string>;
  const agency = /^عضوية إيجنسي/.test(b.service || '');
  const ad = /cpc|ppc|paid|\bads?\b|sponsor/i.test(from.utm_medium || '') || from.click === 'gclid' || from.click === 'ttclid'; /* isAd() in admin-cloud.js */
  const where = from.channel && from.channel !== 'direct' ? (CHANNEL[from.channel] || from.channel) : '';
  const email = Object.entries(extra).find(([k, v]) => /mail|إيميل|ايميل|البريد/i.test(k) && /@/.test(v))?.[1];
  /* agency requests are marked on their own: service "عضوية إيجنسي" (the tier goes to the notes) and source "صفحة الإيجنسيز" */
  const tier = agency ? (b.service || '').replace(/^عضوية إيجنسي\s*·?\s*/, '').trim() : '';
  const lines = [
    b.source === 'manual' ? 'اتضاف بإيد الفريق في داشبورد الموقع' : agency ? '🏢 طلب عضوية إيجنسي (من صفحة الإيجنسيز)' : 'من فورم الحجز في الموقع',
    tier && 'الباقة: ' + tier,
    b.location && 'اللوكيشن: ' + b.location,
    (b.preferredDate || b.preferredTime) && 'معاد التصوير: ' + [b.preferredDate, b.preferredTime].filter(Boolean).join(' '),
    b.message && 'الرسالة: ' + b.message,
    ...Object.entries(extra).map(([k, v]) => k + ': ' + v),
    b.price != null && 'السعر المتفق عليه: ' + b.price + ' ج',
    b.deposit != null && 'العربون: ' + b.deposit + ' ج',
    'رقم الطلب في الموقع: #' + b.id,
  ].filter(Boolean) as string[];
  let notes = lines.join('\n');
  if (notes.length > 1000) notes = notes.slice(0, 990) + '…';
  return {
    name: b.name, phone: b.phone, email: email || undefined, service: agency ? 'عضوية إيجنسي' : b.service || undefined, notes,
    source: (agency ? 'صفحة الإيجنسيز' : 'الموقع') + (where ? ' · ' + where : '') + (ad ? ' Ads' : ''),
    campaign: from.utm_campaign || undefined,
  };
}

@Injectable()
export class CrmService implements OnModuleDestroy {
  private timers = new Set<NodeJS.Timeout>();
  constructor(private db: PrismaService) {}
  onModuleDestroy() { for (const t of this.timers) clearTimeout(t); }

  async settings(): Promise<Settings> {
    const row = await this.db.appSetting.findUnique({ where: { key: KEY } });
    let s: Partial<Settings> = {}; try { s = row ? JSON.parse(row.value) : {}; } catch { /* start clean */ }
    return { url: s.url || '', on: !!s.on, manual: s.manual !== false, sent: Array.isArray(s.sent) ? s.sent : [] };
  }
  async save(s: Settings) {
    const value = JSON.stringify({ ...s, sent: s.sent.slice(0, KEEP) });
    await this.db.appSetting.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
  }

  /* called after a request is saved; never throws and the visitor never waits for it */
  queue(b: Booking) {
    this.settings().then(s => { if (s.on && s.url && (b.source !== 'manual' || s.manual)) return this.send(b.id, 0); }).catch(() => {});
  }

  /* one try; fails that may pass (CRM down, busy) are tried again later */
  async send(id: number, tries: number, retry = true): Promise<Sent> {
    const [s, b] = await Promise.all([this.settings(), this.db.booking.findUnique({ where: { id } })]);
    if (!b) throw new NotFoundException();
    let ok = false, existing = false, error = '', again = false;
    if (!s.url) error = 'مفيش لينك للـ CRM';
    else {
      try {
        const r = await fetch(s.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(leadOf(b)), signal: AbortSignal.timeout(15_000), redirect: 'error' });
        const data: any = await r.json().catch(() => null);
        if (r.ok && data?.ok) { ok = true; existing = !!data.existing; }
        else { error = (data?.error ? String(data.error).slice(0, 120) : '') || 'HTTP ' + r.status; again = r.status === 429 || r.status >= 500; }
      } catch (e: any) { error = e?.name === 'TimeoutError' ? 'الـ CRM مردش' : 'مفيش اتصال بالـ CRM'; again = true; }
    }
    const rec: Sent = { id: b.id, name: b.name, at: new Date().toISOString(), ok, ...(existing ? { existing } : {}), ...(error ? { error } : {}), tries: tries + 1 };
    const now = await this.settings(); /* read again: another send may have finished meanwhile */
    await this.save({ ...now, sent: [rec, ...now.sent.filter(x => x.id !== b.id)] });
    if (!ok && again && retry && tries < RETRY.length) {
      const t = setTimeout(async () => {
        this.timers.delete(t);
        /* skip if it got through meanwhile (sent again by hand) */
        if ((await this.settings().catch(() => null))?.sent.find(x => x.id === id)?.ok) return;
        this.send(id, tries + 1).catch(() => {});
      }, RETRY[tries]);
      this.timers.add(t);
    }
    return rec;
  }

  /* checks the link without adding anyone: the CRM answers GET with ok when the link and key are right */
  async test(url: string) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
      const data: any = await r.json().catch(() => null);
      if (r.ok && data?.ok) return { ok: true };
      return { ok: false, error: r.status === 404 ? 'اللينك غلط أو الاستقبال مقفول في الـ CRM' : 'HTTP ' + r.status };
    } catch (e: any) { return { ok: false, error: e?.name === 'TimeoutError' ? 'الـ CRM مردش' : 'مفيش اتصال بالـ CRM' }; }
  }
}

function cleanUrl(v: unknown) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || v.length > 500) throw new BadRequestException('bad_crm_url');
  let u: URL; try { u = new URL(v.trim()); } catch { throw new BadRequestException('bad_crm_url'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new BadRequestException('bad_crm_url');
  return u.toString();
}

@Controller('api/crm')
@Admin('owner')
export class CrmController {
  constructor(private crm: CrmService) {}

  @Get() async get() { return this.crm.settings(); }

  @Put()
  async put(@Body() b: any) {
    const s = await this.crm.settings();
    if (b?.url !== undefined) s.url = cleanUrl(b.url);
    if (b?.on !== undefined) s.on = b.on === true;
    if (b?.manual !== undefined) s.manual = b.manual !== false;
    if (s.on && !s.url) throw new BadRequestException('bad_crm_url');
    await this.crm.save(s);
    return s;
  }

  @Post('test') @HttpCode(200)
  async test(@Body() b: any) {
    const url = b?.url !== undefined ? cleanUrl(b.url) : (await this.crm.settings()).url;
    if (!url) throw new BadRequestException('bad_crm_url');
    return this.crm.test(url);
  }

  /* send one request again (after the CRM was down, or a request from before the link) */
  @Post('send/:id') @HttpCode(200)
  async send(@Param('id', ParseIntPipe) id: number) { return this.crm.send(id, 0, false); }
}
