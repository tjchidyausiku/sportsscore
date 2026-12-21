import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { prisma } from '@ss/db';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { InvitationsService } from './invitations.service';
import { OrgAccessGuard } from './org-access.guard';
import { InvitationsController, OrgsController } from './orgs.controller';
import { OrgsService } from './orgs.service';

@Module({
  imports: [AuthModule, MailModule],
  controllers: [OrgsController, InvitationsController],
  providers: [OrgsService, InvitationsService, OrgAccessGuard],
  exports: [OrgAccessGuard],
})
export class OrgsModule implements OnApplicationShutdown {
  /** tenantPrisma() runs on the shared @ss/db client; release its pool on shutdown. */
  async onApplicationShutdown(): Promise<void> {
    await prisma.$disconnect();
  }
}
