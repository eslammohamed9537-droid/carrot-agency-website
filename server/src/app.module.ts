import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule, PrismaService } from './common/prisma.service';
import { AuthGuard } from './auth/auth.guard';
import { AuthController } from './auth/auth.controller';
import { ContentController, PageController } from './content/content.controller';
import { ContentService } from './content/content.service';
import { TeamController } from './team/team.controller';
import { BookingsController } from './bookings/bookings.controller';
import { MediaController } from './media/media.controller';
import { PushController, PushService } from './push/push';
import { BackupController } from './snapshots/backup.controller';
import { CrmController, CrmService } from './crm/crm';

@Controller('api/health')
class HealthController {
  constructor(private db: PrismaService) {}
  @Get() async ok() { await this.db.$queryRaw`SELECT 1`; return { ok: true }; }
}

@Module({
  imports: [
    PrismaModule,
    /* 300 requests a minute per visitor by default; login, invites and the booking form have tighter limits */
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
  ],
  controllers: [HealthController, AuthController, ContentController, PageController, TeamController, BookingsController, MediaController, PushController, BackupController, CrmController],
  providers: [
    ContentService, PushService, CrmService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
