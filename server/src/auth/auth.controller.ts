import { BadRequestException, Body, Controller, ForbiddenException, ConflictException, Get, HttpCode, HttpException, NotFoundException, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { PrismaService } from '../common/prisma.service';
import { CONFIG } from '../common/config';
import QRCode from 'qrcode';
import { DUMMY_HASH, checkPassword, hashPassword, makeSession, oldHash, sha256 } from '../common/crypto';
import { PushService } from '../push/push';
import { DEVICE, knownDevice, locked, missed, newDevice, newSecret, newSpares, passed, seal, spareHashes, useCode } from './two-step';
import { Admin, COOKIE, CurrentMe, loadMe } from './auth.guard';
import type { Me } from './perms';

const pw = (v: unknown) => {
  if (typeof v !== 'string' || v.length < 10) throw new BadRequestException('weak_password');
  if (v.length > 200) throw new BadRequestException('too_long_password');
  return v;
};
const LOGIN_LIMIT = { default: { limit: 10, ttl: 15 * 60_000 } };

@Controller('api/auth')
export class AuthController {
  constructor(private db: PrismaService, private push: PushService) {}

  private setCookie(res: Response, uid: string, v: number) {
    res.cookie(COOKIE, makeSession(uid, v), {
      httpOnly: true, secure: CONFIG.secureCookies, sameSite: 'strict', path: '/', maxAge: CONFIG.sessionDays * 864e5,
    });
  }

  private remember(res: Response, uid: string) {
    res.cookie(DEVICE, newDevice(uid), { httpOnly: true, secure: CONFIG.secureCookies, sameSite: 'strict', path: '/api/auth', maxAge: 365 * 864e5 });
  }

  @Post('login') @HttpCode(200) @Throttle(LOGIN_LIMIT)
  async login(@Req() req: Request, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const email = String(b?.email || '').trim().toLowerCase().slice(0, 260);
    const u = email ? await this.db.user.findUnique({ where: { email }, include: { admin: true } }) : null;
    const known = !!u && knownDevice(req.cookies?.[DEVICE], u.id), key = (known ? 'known:' : 'new:') + email;
    if (locked(key)) throw new HttpException('account_locked', 429);
    const given = String(b?.password || '').slice(0, 200), ok = await checkPassword(given, u?.passwordHash || DUMMY_HASH);
    if (!u || !ok) { missed(key); throw new UnauthorizedException('invalid_credentials'); }
    if (!u.admin) throw new ForbiddenException('not_admin');
    if (u.totpOn) {
      if (!b?.code) throw new UnauthorizedException('need_code');
      if (!(await useCode(this.db, u, b.code))) { missed(key); throw new UnauthorizedException('bad_code'); }
    }
    passed(key);
    if (oldHash(u.passwordHash)) await this.db.user.updateMany({ where: { id: u.id, passwordHash: u.passwordHash }, data: { passwordHash: await hashPassword(given) } });
    if (!known) {
      this.remember(res, u.id);
      this.push.toUser(u.id, { title: '🔐 دخول جديد على حسابك', body: 'حد دخل الداشبورد بحسابك من جهاز أو متصفح جديد. لو مش إنت، غيّر الباسورد فورًا.', tag: 'login', url: '/admin.html' }).catch(() => {});
    }
    this.setCookie(res, u.id, u.tokenVersion);
    return { id: u.id, email: u.email, role: u.admin.role, perms: u.admin.perms };
  }

  @Post('logout') @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) { res.clearCookie(COOKIE, { path: '/' }); }

  /* who am I; 401 when signed out, 403 not_admin when the account lost access */
  @Get('me')
  async me(@Req() req: Request) {
    const me = await loadMe(this.db, req.cookies?.[COOKIE]);
    if (!me) throw new UnauthorizedException('not_signed_in');
    if (me === 'not_admin') throw new ForbiddenException('not_admin');
    return me;
  }

  /* ----- joining from an invite link: admin.html?invite=<token> ----- */
  private async invite(token: string) {
    const inv = token ? await this.db.invite.findUnique({ where: { tokenHash: sha256(token) } }) : null;
    if (!inv || inv.expiresAt < new Date()) throw new NotFoundException('invite_invalid');
    return inv;
  }
  @Get('invite/:token') @Throttle(LOGIN_LIMIT)
  async inviteInfo(@Param('token') token: string) {
    const inv = await this.invite(token);
    const exists = !!(await this.db.user.findUnique({ where: { email: inv.email } }));
    return { email: inv.email, role: inv.role, exists };
  }
  @Post('join') @HttpCode(200) @Throttle(LOGIN_LIMIT)
  async join(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    const inv = await this.invite(String(b?.token || ''));
    const hash = await hashPassword(pw(b?.password));
    /* the link proves the owner invited this email, so it also sets the password of an existing account */
    const u = await this.db.$transaction(async tx => {
      const user = await tx.user.upsert({
        where: { email: inv.email },
        create: { email: inv.email, passwordHash: hash },
        update: { passwordHash: hash, tokenVersion: { increment: 1 } },
      });
      await tx.admin.upsert({
        where: { userId: user.id },
        create: { userId: user.id, role: inv.role, perms: inv.perms as any },
        update: { role: inv.role, perms: inv.perms as any },
      });
      await tx.invite.delete({ where: { email: inv.email } });
      return user;
    });
    /* a link never skips the second step */
    if (u.totpOn) return { ok: true, login: true };
    this.setCookie(res, u.id, u.tokenVersion); this.remember(res, u.id);
    return { ok: true };
  }

  /* ----- new password from a reset link: admin.html?reset=<token> ----- */
  private async resetUser(token: string) {
    const u = token ? await this.db.user.findUnique({ where: { resetHash: sha256(token) } }) : null;
    if (!u || !u.resetExpires || u.resetExpires < new Date()) throw new NotFoundException('reset_invalid');
    return u;
  }
  @Get('reset/:token') @Throttle(LOGIN_LIMIT)
  async resetInfo(@Param('token') token: string) { return { email: (await this.resetUser(token)).email }; }

  @Post('reset') @HttpCode(200) @Throttle(LOGIN_LIMIT)
  async reset(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    const u = await this.resetUser(String(b?.token || ''));
    const next = await this.db.user.update({
      where: { id: u.id },
      data: { passwordHash: await hashPassword(pw(b?.password)), resetHash: null, resetExpires: null, tokenVersion: { increment: 1 } },
    });
    if (next.totpOn) return { ok: true, login: true };
    this.setCookie(res, next.id, next.tokenVersion); this.remember(res, next.id);
    return { ok: true };
  }

  /* ----- change my own password (signs out other devices) ----- */
  @Post('password') @HttpCode(200) @Admin() @Throttle(LOGIN_LIMIT)
  async password(@CurrentMe() me: Me, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    await this.mine(me, b?.current);
    const next = await this.db.user.update({ where: { id: me.id }, data: { passwordHash: await hashPassword(pw(b?.next)), tokenVersion: { increment: 1 } } });
    this.setCookie(res, next.id, next.tokenVersion);
    return { ok: true };
  }

  /* my account, after checking my password again (a stolen open session is not enough for these) */
  private async mine(me: Me, password: unknown) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: me.id } }), key = 'own:' + me.id;
    if (locked(key)) throw new HttpException('account_locked', 429);
    if (!(await checkPassword(String(password || '').slice(0, 200), u.passwordHash))) { missed(key); throw new BadRequestException('wrong_password'); }
    return u;
  }

  /* ----- two-step login: a new secret (off until a first code proves the app has it), on, off ----- */
  @Post('2fa/setup') @HttpCode(200) @Admin() @Throttle(LOGIN_LIMIT)
  async twoStepSetup(@CurrentMe() me: Me, @Body() b: any) {
    const u = await this.mine(me, b?.password);
    if (u.totpOn) throw new ConflictException('2fa_on');
    const secret = newSecret(), uri = `otpauth://totp/${encodeURIComponent('Carrot Production:' + u.email)}?secret=${secret}&issuer=${encodeURIComponent('Carrot Production')}`;
    await this.db.user.update({ where: { id: u.id }, data: { totpSecret: seal(secret), totpLast: 0 } });
    return { secret, uri, qr: await QRCode.toDataURL(uri, { margin: 2, width: 240 }) };
  }
  @Post('2fa/on') @HttpCode(200) @Admin() @Throttle(LOGIN_LIMIT)
  async twoStepOn(@CurrentMe() me: Me, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: me.id } });
    if (u.totpOn) throw new ConflictException('2fa_on');
    if (!(await useCode(this.db, u, b?.code))) throw new BadRequestException('bad_code');
    const codes = newSpares();
    /* other devices signed in with the password alone are signed out */
    const next = await this.db.user.update({ where: { id: u.id }, data: { totpOn: true, totpCodes: spareHashes(codes), tokenVersion: { increment: 1 } } });
    this.setCookie(res, next.id, next.tokenVersion);
    return { codes };
  }
  @Post('2fa/off') @HttpCode(200) @Admin() @Throttle(LOGIN_LIMIT)
  async twoStepOff(@CurrentMe() me: Me, @Body() b: any) {
    const u = await this.mine(me, b?.password);
    if (u.totpOn && !(await useCode(this.db, u, b?.code))) { missed('own:' + me.id); throw new BadRequestException('bad_code'); }
    await this.db.user.update({ where: { id: u.id }, data: { totpOn: false, totpSecret: null, totpCodes: [] } });
    this.push.toUser(u.id, { title: '🔓 التحقق بخطوتين اتقفل', body: 'لو مش إنت اللي قفلته، غيّر الباسورد فورًا.', tag: 'login', url: '/admin.html' }).catch(() => {});
    return { ok: true };
  }
}
