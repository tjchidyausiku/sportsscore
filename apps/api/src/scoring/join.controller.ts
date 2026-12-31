import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { CODE_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { JoinLimitGuard } from '../public/rate-limit.guard';
import { MatchCodeDto } from './dto';
import {
  JoinService,
  type JoinedMatch,
  type JoinResult,
  type MatchCode,
  type MatchCodeStatus,
} from './join.service';

/** The codes of a match, for those who may let others record it. */
@Controller('orgs/:orgId/scoring/fixtures/:fixtureId/codes')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...CODE_ROLES)
export class CodesController {
  constructor(private readonly joins: JoinService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<MatchCodeStatus[]> {
    return this.joins.codes(ctx, fixtureId);
  }

  @Post()
  create(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() { teamId }: MatchCodeDto,
  ): Promise<MatchCode> {
    return this.joins.create(ctx, fixtureId, teamId);
  }

  @Delete(':teamId')
  @HttpCode(204)
  cancel(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Param('teamId') teamId: string,
  ): Promise<void> {
    return this.joins.cancel(ctx, fixtureId, teamId);
  }
}

/** For everybody with an account: the code says which organisation it is about. */
@Controller('scoring')
@UseGuards(JwtGuard)
export class JoinController {
  constructor(private readonly joins: JoinService) {}

  /** The body is read by the service: one of any other form is just a wrong code. */
  @Post('join')
  @HttpCode(200)
  @UseGuards(JoinLimitGuard)
  join(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<JoinResult> {
    return this.joins.join(user.id, body);
  }

  @Get('joined')
  joined(@CurrentUser() user: AuthUser): Promise<JoinedMatch[]> {
    return this.joins.joined(user.id);
  }
}
