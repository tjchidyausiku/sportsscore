import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { SetMemberTeamsDto } from './dto';
import { MembersService, type MemberView } from './members.service';
import { OrgAccessGuard } from './org-access.guard';
import { INVITER_ROLES } from './role-grants';
import { Roles } from './roles.decorator';

/** All of it for INVITER_ROLES only: the list shows email addresses. */
@Controller('orgs/:orgId/members')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...INVITER_ROLES)
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx): Promise<MemberView[]> {
    return this.members.list(ctx);
  }

  @Put(':userId/teams')
  setTeams(
    @Ctx() ctx: ClubCtx,
    @Param('userId') userId: string,
    @Body() dto: SetMemberTeamsDto,
  ): Promise<MemberView> {
    return this.members.setTeams(ctx, userId, dto.teamIds);
  }

  @Delete(':userId/roles/:role')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeRole(
    @Ctx() ctx: ClubCtx,
    @Param('userId') userId: string,
    @Param('role') role: string,
  ): Promise<void> {
    return this.members.removeRole(ctx, userId, role);
  }
}
