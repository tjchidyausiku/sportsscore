import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES, SCORING_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { FlagDecisionDto, ScoringFixturesQuery, ScoringStateQuery } from './dto';
import { FlagsService, type MatchFlag } from './flags.service';
import {
  PackService,
  type ScoringFixture,
  type ScoringPack,
  type ScoringState,
} from './pack.service';
import { SyncService, type SyncResult } from './sync.service';

@Controller('orgs/:orgId/scoring/fixtures')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...SCORING_ROLES)
export class ScoringController {
  constructor(
    private readonly packs: PackService,
    private readonly syncs: SyncService,
    private readonly flags: FlagsService,
  ) {}

  @Get()
  fixtures(@Ctx() ctx: ClubCtx, @Query() query: ScoringFixturesQuery): Promise<ScoringFixture[]> {
    return this.packs.fixtures(ctx, query);
  }

  @Get(':fixtureId')
  pack(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<ScoringPack> {
    return this.packs.pack(ctx, fixtureId);
  }

  /** For a phone that follows the match: null while it has not changed. */
  @Get(':fixtureId/state')
  async state(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Query() { revision }: ScoringStateQuery,
  ): Promise<{ state: ScoringState | null }> {
    return { state: await this.packs.stateSince(ctx, fixtureId, revision) };
  }

  /**
   * The body is checked by the service, not by a DTO class: its operations are a
   * union. What the caller may do is settled operation by operation: see `seats.ts`.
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

  @Post(':fixtureId/flags/:flagId/decision')
  @HttpCode(200)
  @Roles(...ADMIN_ROLES)
  decideFlag(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Param('flagId') flagId: string,
    @Body() dto: FlagDecisionDto,
  ): Promise<MatchFlag> {
    return this.flags.decide(ctx, fixtureId, flagId, dto);
  }
}
