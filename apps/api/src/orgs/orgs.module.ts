import { Module } from '@nestjs/common';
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
export class OrgsModule {}
