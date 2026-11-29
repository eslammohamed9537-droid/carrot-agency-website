import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { PrismaService } from '../common/prisma.service';
import { CONFIG } from '../common/config';
import { DUMMY_HASH, checkPassword, hashPassword, makeSession, sha256 } from '../common/crypto';
import { Admin, COOKIE, CurrentMe, loadMe } from './auth.guard';
import type { Me } from './perms';

const pw = (v: unknown) => {
  if (typeof v !== 'string' || v.length < 8) throw new BadRequestException('weak_password');
  if (v.length > 200) throw new BadRequestException('too_long_password');
  return v;
};
const LOGIN_LIMIT = { default: { limit: 10, ttl: 15 * 60_000 } };

@Controller('api/auth')
export class AuthController {
  constructor(private db: PrismaService) {}

  private setCookie(res: Response, uid: string, v: number) {
    res.cookie(COOKIE, makeSession(uid, v), {
      httpOnly: true, secure: CONFIG.secureCookies, sameSite: 'strict', path: '/', maxAge: CONFIG.sessionDays * 864e5,
    });
  }

  @Post('login') @HttpCode(200) @Throttle(LOGIN_LIMIT)
  async login(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    const email = String(b?.email || '').trim().toLowerCase();
    const u = email ? await this.db.user.findUnique({ where: { email }, include: { admin: true } }) : null;
    const ok = await checkPassword(String(b?.password || ''), u?.passwordHash || DUMMY_HASH);
    if (!u || !ok) throw new UnauthorizedException('invalid_credentials');
    if (!u.admin) throw new ForbiddenException('not_admin');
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
    this.setCookie(res, u.id, u.tokenVersion);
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
    this.setCookie(res, next.id, next.tokenVersion);
    return { ok: true };
  }

  /* ----- change my own password (signs out other devices) ----- */
  @Post('password') @HttpCode(200) @Admin() @Throttle(LOGIN_LIMIT)
  async password(@CurrentMe() me: Me, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: me.id } });
    if (!(await checkPassword(String(b?.current || ''), u.passwordHash))) throw new BadRequestException('wrong_password');
    const next = await this.db.user.update({ where: { id: me.id }, data: { passwordHash: await hashPassword(pw(b?.next)), tokenVersion: { increment: 1 } } });
    this.setCookie(res, next.id, next.tokenVersion);
    return { ok: true };
  }
}
