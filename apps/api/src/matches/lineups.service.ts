import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import type { SportRegistry } from '@ss/sport-engine';
import { markIfAgeGroup } from '../club/age-group';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture, PLAYER_NOT_FOUND } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { requireTeamAccess, teamAccessOf } from '../orgs/team-access';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { sportDefinitionOfDivision, TEAM_NOT_IN_FIXTURE } from './common';
import type { SetLineupDto } from './dto';
import { MatchStateService } from './match-state.service';
import { ResultRenewalService } from './result-renewal.service';
import { assertNotSettled, recordChanged } from './verification';

export interface LineupView {
  fixtureId: string;
  teamId: string;
  entries: {
    playerId: string;
    starter: boolean;
    shirtNumber: number | null;
    position: string | null;
    /** Never the date of birth: players may be children. */
    player: { id: string; firstName: string; lastName: string; displayName: string | null };
  }[];
}

const DUPLICATE = 'results.duplicatePlayer';

@Injectable()
export class LineupsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly states: MatchStateService,
    private readonly live: LivePublisher,
    private readonly renewal: ResultRenewalService,
  ) {}

  async get(ctx: ClubCtx, fixtureId: string, teamId: string): Promise<LineupView> {
    if (!isId(fixtureId)) throw notFound(FIXTURE_NOT_FOUND);
    const fixture = await ctx.db.fixture.findUnique({
      where: { id: fixtureId },
      select: { homeTeamId: true, awayTeamId: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    this.requireSide(fixture, teamId);
    return this.read(ctx.db, fixtureId, teamId);
  }

  private requireSide(f: { homeTeamId: string; awayTeamId: string }, teamId: string): void {
    if (teamId !== f.homeTeamId && teamId !== f.awayTeamId) throw invalid(TEAM_NOT_IN_FIXTURE);
  }

  private async read(db: TenantTx, fixtureId: string, teamId: string): Promise<LineupView> {
    const rows = await db.lineupEntry.findMany({
      where: { fixtureId, teamId },
      include: {
        player: { select: { id: true, firstName: true, lastName: true, displayName: true } },
      },
      orderBy: [{ starter: 'desc' }, { shirtNumber: 'asc' }, { playerId: 'asc' }],
    });
    return {
      fixtureId,
      teamId,
      entries: rows.map((r) => ({
        playerId: r.playerId,
        starter: r.starter,
        shirtNumber: r.shirtNumber,
        position: r.position,
        player: r.player,
      })),
    };
  }

  /** Replaces one team's lineup. 403 for a team the caller may not act for. */
  async replace(
    ctx: ClubCtx,
    fixtureId: string,
    teamId: string,
    dto: SetLineupDto,
  ): Promise<LineupView> {
    const lineup = await ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      await requireTeamAccess(tx, ctx, teamId);
      await assertNotSettled(tx, fixtureId, await teamAccessOf(tx, ctx.userId, ctx.roles));
      return this.replaceLineupIn(tx, ctx, fixtureId, teamId, dto.entries);
    });
    if (!(await this.renewal.renew(ctx, fixtureId))) this.live.changed(ctx.orgId, fixtureId);
    return lineup;
  }

  /**
   * `replace` inside the caller's transaction, which must have locked the fixture and then
   * checked that the caller may act for the team. A scoring phone may also cover for it.
   */
  async replaceLineupIn(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    teamId: string,
    entries: SetLineupDto['entries'],
  ): Promise<LineupView> {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { divisionId: true, homeTeamId: true, awayTeamId: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    this.requireSide(fixture, teamId);
    const sport = await sportDefinitionOfDivision(tx, this.registry, fixture.divisionId);

    const playerIds = entries.map((e) => e.playerId);
    if (new Set(playerIds).size !== playerIds.length) throw invalid(DUPLICATE);
    const positions = new Set(sport.positions.map((p) => p.key));
    for (const e of entries) {
      if (e.position != null && !positions.has(e.position)) {
        throw invalid('players.invalidPosition');
      }
    }
    if (!playerIds.every(isId)) throw notFound(PLAYER_NOT_FOUND);
    const found = await tx.player.count({ where: { id: { in: playerIds } } });
    if (found !== playerIds.length) throw notFound(PLAYER_NOT_FOUND);

    const otherTeamId = teamId === fixture.homeTeamId ? fixture.awayTeamId : fixture.homeTeamId;
    const taken = await tx.lineupEntry.count({
      where: { fixtureId, teamId: otherTeamId, playerId: { in: playerIds } },
    });
    if (taken > 0) throw invalid(DUPLICATE);

    await markIfAgeGroup(tx, teamId, playerIds);
    try {
      await tx.lineupEntry.deleteMany({ where: { fixtureId, teamId } });
      if (entries.length > 0) {
        await tx.lineupEntry.createMany({
          data: entries.map((e): Prisma.LineupEntryCreateManyInput => ({
            organisationId: ctx.orgId,
            fixtureId,
            teamId,
            playerId: e.playerId,
            starter: e.starter,
            shirtNumber: e.shirtNumber ?? null,
            position: e.position ?? null,
          })),
        });
      }
    } catch (err) {
      // A player deleted since they were counted.
      if (prismaCode(err) === 'P2003') throw notFound(PLAYER_NOT_FOUND);
      throw err;
    }
    await recordChanged(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
    await audit(tx, ctx, 'lineup.replace', 'Fixture', fixtureId, {
      teamId,
      count: entries.length,
    });
    return this.read(tx, fixtureId, teamId);
  }
}
