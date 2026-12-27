import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../common/prisma.service';
import { readSession } from '../common/crypto';
import { Me, Need, Perms, can } from './perms';

export const COOKIE = 'carrot_session';
const NEED_KEY = 'carrot_need';

/* @Admin() = any team member; @Admin('media') = needs that permission */
export const Admin = (need?: Need) => SetMetadata(NEED_KEY, need || 'any');
export const CurrentMe = createParamDecorator((_: unknown, ctx: ExecutionContext): Me => ctx.switchToHttp().getRequest().me);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private db: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const need = this.reflector.getAllAndOverride<Need | 'any' | undefined>(NEED_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!need) return true; /* public route */
    const req = ctx.switchToHttp().getRequest();
    const me = await loadMe(this.db, req.cookies?.[COOKIE]);
    if (!me) throw new UnauthorizedException('not_signed_in');
    if (me === 'not_admin') throw new ForbiddenException('not_admin');
    if (need !== 'any' && !can(me, need)) throw new ForbiddenException('no_perm:' + need);
    req.me = me;
    return true;
  }
}

/* the session is checked against the database every time, so removing someone
   or changing a password ends their old sessions at once */
export async function loadMe(db: PrismaService, cookie: string | undefined): Promise<Me | 'not_admin' | null> {
  const s = readSession(cookie);
  if (!s) return null;
  const u = await db.user.findUnique({ where: { id: s.uid }, include: { admin: true } });
  if (!u || u.tokenVersion !== s.v) return null;
  if (!u.admin) return 'not_admin';
  return { id: u.id, email: u.email, role: u.admin.role as Me['role'], perms: (u.admin.perms || {}) as Perms, totp: u.totpOn };
}
