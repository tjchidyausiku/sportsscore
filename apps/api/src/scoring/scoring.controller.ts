import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { LINEUP_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { ScoringFixturesQuery } from './dto';
import { PackService, type ScoringFixture, type ScoringPack } from './pack.service';
import { SyncService, type SyncResult } from './sync.service';

@Controller('orgs/:orgId/scoring/fixtures')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...LINEUP_ROLES)
export class ScoringController {
  constructor(
    private readonly packs: PackService,
    private readonly syncs: SyncService,
  ) {}

  @Get()
  fixtures(@Ctx() ctx: ClubCtx, @Query() query: ScoringFixturesQuery): Promise<ScoringFixture[]> {
    return this.packs.fixtures(ctx, query);
  }

  @Get(':fixtureId')
  pack(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<ScoringPack> {
    return this.packs.pack(ctx, fixtureId);
  }

  /**
   * The body is checked by the service, not by a DTO class: its operations are a
   * union. Every kind but `lineup` also needs one of RESULT_ROLES, operation by operation.
   */
  @Post(':fixtureId/sync')
  @HttpCode(200)
  sync(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() body: unknown,
  ): Promise<SyncResult> {
    return this.syncs.sync(ctx, fixtureId, body);
  }
}
