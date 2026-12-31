import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES, SCORING_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import {
  ConfirmDto,
  FlagDecisionDto,
  RefereeSignDto,
  ScoringFixturesQuery,
  ScoringStateQuery,
  SignDto,
} from './dto';
import { FlagsService, type MatchFlag } from './flags.service';
import { MatchAccessGuard } from './match-access.guard';
import {
  PackService,
  type ScoringFixture,
  type ScoringPack,
  type ScoringState,
} from './pack.service';
import { SigningService } from './signing.service';
import { SyncService, type SyncResult } from './sync.service';
import { WaitingService, type WaitingMatches } from './waiting.service';

@Controller('orgs/:orgId/scoring/fixtures')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...SCORING_ROLES)
export class ScoringController {
  constructor(
    private readonly packs: PackService,
    private readonly flags: FlagsService,
    private readonly signing: SigningService,
  ) {}

  @Get()
  fixtures(@Ctx() ctx: ClubCtx, @Query() query: ScoringFixturesQuery): Promise<ScoringFixture[]> {
    return this.packs.fixtures(ctx, query);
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

  /** An admin confirms the result in place of the teams. */
  @Post(':fixtureId/confirm')
  @HttpCode(200)
  @Roles(...ADMIN_ROLES)
  confirm(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: ConfirmDto,
  ): Promise<ScoringState> {
    return this.signing.confirm(ctx, fixtureId, dto);
  }
}

/**
 * What a phone needs to record one match and sign it. The only routes for those who joined it
 * with a code. Taking a side or the clock over is part of `sync`.
 */
@Controller('orgs/:orgId/scoring/fixtures')
@UseGuards(JwtGuard, MatchAccessGuard)
export class MatchController {
  constructor(
    private readonly packs: PackService,
    private readonly syncs: SyncService,
    private readonly signing: SigningService,
  ) {}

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

  /** A team signs what it saw. Only somebody linked to it may: the service checks that. */
  @Post(':fixtureId/sign')
  @HttpCode(200)
  sign(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: SignDto,
  ): Promise<ScoringState> {
    return this.signing.sign(ctx, fixtureId, dto);
  }

  /** The referee's name, typed on a phone that records the match, before the teams sign. */
  @Post(':fixtureId/referee-sign')
  @HttpCode(200)
  refereeSign(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: RefereeSignDto,
  ): Promise<ScoringState> {
    return this.signing.refereeSign(ctx, fixtureId, dto);
  }
}

@Controller('orgs/:orgId/scoring/waiting')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...ADMIN_ROLES)
export class WaitingController {
  constructor(private readonly waiting: WaitingService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx): Promise<WaitingMatches> {
    return this.waiting.list(ctx);
  }
}
