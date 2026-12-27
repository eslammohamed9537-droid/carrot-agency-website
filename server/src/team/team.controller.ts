import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { EMAIL_RE } from '../common/util';
import { newToken, sha256 } from '../common/crypto';
import { Admin, CurrentMe } from '../auth/auth.guard';
import { Me, cleanPerms, cleanRole } from '../auth/perms';

const INVITE_DAYS = 7, RESET_HOURS = 24;

/* Only owners manage the team. Links are returned once; the database keeps only their hash. */
@Controller('api/team')
@Admin('owner')
export class TeamController {
  constructor(private db: PrismaService) {}

  @Get()
  async list() {
    const [admins, invites] = await Promise.all([
      this.db.admin.findMany({ include: { user: { select: { email: true, totpOn: true } } }, orderBy: { createdAt: 'asc' } }),
      this.db.invite.findMany({ orderBy: { createdAt: 'asc' } }),
    ]);
    return {
      admins: admins.map(a => ({ user_id: a.userId, email: a.user.email, role: a.role, perms: a.perms, totp: a.user.totpOn, created_at: a.createdAt })),
      invites: invites.map(i => ({ email: i.email, role: i.role, perms: i.perms, invited_by: i.invitedBy, created_at: i.createdAt, expires_at: i.expiresAt })),
    };
  }

  @Post('invites')
  async invite(@CurrentMe() me: Me, @Body() b: any) {
    const email = String(b?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new BadRequestException('bad_email');
    const user = await this.db.user.findUnique({ where: { email }, include: { admin: true } });
    if (user?.admin) throw new ConflictException('already_member');
    const role = cleanRole(b?.role), token = newToken();
    const data = { role, perms: (role === 'owner' ? {} : cleanPerms(b?.perms)) as any, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 864e5), invitedBy: me.email };
    await this.db.invite.upsert({ where: { email }, create: { email, ...data }, update: data });
    return { email, token };
  }

  /* a fresh link for a pending invite (the old link stops working) */
  @Post('invites/:email/link')
  async relink(@Param('email') email: string) {
    const token = newToken();
    const r = await this.db.invite.updateMany({ where: { email: email.toLowerCase() }, data: { tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 864e5) } });
    if (!r.count) throw new NotFoundException();
    return { email, token };
  }

  @Patch('invites/:email')
  async editInvite(@Param('email') email: string, @Body() b: any) {
    const role = cleanRole(b?.role);
    const r = await this.db.invite.updateMany({ where: { email: email.toLowerCase() }, data: { role, perms: (role === 'owner' ? {} : cleanPerms(b?.perms)) as any } });
    if (!r.count) throw new NotFoundException();
    return { ok: true };
  }

  @Delete('invites/:email') @HttpCode(204)
  async cancel(@Param('email') email: string) { await this.db.invite.deleteMany({ where: { email: email.toLowerCase() } }); }

  @Patch('admins/:id')
  async edit(@Param('id', ParseUUIDPipe) id: string, @Body() b: any) {
    const role = cleanRole(b?.role);
    await this.db.$transaction(async tx => {
      const a = await tx.admin.findUnique({ where: { userId: id } });
      if (!a) throw new NotFoundException();
      await tx.admin.update({ where: { userId: id }, data: { role, perms: (role === 'owner' ? {} : cleanPerms(b?.perms)) as any } });
      if (await tx.admin.count({ where: { role: 'owner' } }) < 1) throw new ConflictException('last_owner');
    });
    return { ok: true };
  }

  @Delete('admins/:id') @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.db.$transaction(async tx => {
      const r = await tx.admin.deleteMany({ where: { userId: id } });
      if (!r.count) throw new NotFoundException();
      if (await tx.admin.count({ where: { role: 'owner' } }) < 1) throw new ConflictException('last_owner');
      /* ends any session they still have open */
      await tx.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
    });
  }

  /* a member lost their phone: turn their two-step login off (they turn it on again themselves). Not for yourself: that needs your password */
  @Post('admins/:id/2fa-off') @HttpCode(200)
  async twoStepOff(@CurrentMe() me: Me, @Param('id', ParseUUIDPipe) id: string) {
    if (id === me.id) throw new BadRequestException('use_own_2fa');
    const r = await this.db.user.updateMany({ where: { id, admin: { isNot: null } }, data: { totpOn: false, totpSecret: null, totpCodes: [], tokenVersion: { increment: 1 } } });
    if (!r.count) throw new NotFoundException();
    return { ok: true };
  }

  /* a one-time link to set a new password, for a member who forgot theirs */
  @Post('admins/:id/reset')
  async resetLink(@Param('id', ParseUUIDPipe) id: string) {
    const token = newToken();
    const u = await this.db.user.update({ where: { id }, data: { resetHash: sha256(token), resetExpires: new Date(Date.now() + RESET_HOURS * 36e5) } }).catch(() => null);
    if (!u) throw new NotFoundException();
    return { email: u.email, token };
  }
}
