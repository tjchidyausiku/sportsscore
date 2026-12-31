import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { OrgAccessGuard } from './org-access.guard';
import { InvitationsController, OrgsController } from './orgs.controller';
import { OrgsService } from './orgs.service';

@Module({
  imports: [AuthModule, MailModule],
  controllers: [OrgsController, MembersController, InvitationsController],
  providers: [OrgsService, MembersService, InvitationsService, OrgAccessGuard],
  exports: [OrgAccessGuard],
})
export class OrgsModule {}
