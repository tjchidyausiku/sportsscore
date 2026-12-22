import { Inject, Injectable } from '@nestjs/common';
import type { StandingsTables, SportRegistry, TableConfig } from '@ss/sport-engine';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { DIVISION_NOT_FOUND, invalid, sportOfSeason } from '../competitions/common';
import { requireSport, SPORT_REGISTRY } from '../sports/sport-registry.provider';
import type { AdjustmentDto } from './dto';
import { bumpDivisions, enqueueBumped } from './results-version';
import { StandingsQueueService } from './standings-queue.service';

export interface StandingsView {
  tables: StandingsTables | null;
  computedAt: string | null;
  /** The division's resultsVersion now; the table is stale until its snapshot reaches it. */
  version: number;
  stale: boolean;
}

export interface AdjustmentView {
  id: string;
  divisionId: string;
  teamId: string;
  column: string;
  delta: number;
  reason: string;
  createdAt: Date;
}

const toView = (a: {
  id: string;
  divisionId: string;
  teamId: string;
  column: string;
  delta: number;
  reason: string;
  createdAt: Date;
}): AdjustmentView => ({
  id: a.id,
  divisionId: a.divisionId,
  teamId: a.teamId,
  column: a.column,
  delta: a.delta,
  reason: a.reason,
  createdAt: a.createdAt,
});

@Injectable()
export class StandingsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly queue: StandingsQueueService,
  ) {}

  /** The latest snapshot. While it is missing or behind, the current version is queued again. */
  async get(ctx: ClubCtx, divisionId: string): Promise<StandingsView> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    const division = await ctx.db.division.findUnique({
      where: { id: divisionId },
      select: { resultsVersion: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const snapshot = await ctx.db.standingsSnapshot.findUnique({ where: { divisionId } });
    const stale = snapshot === null || snapshot.sourceVersion < division.resultsVersion;
    if (stale) {
      // The job id is division + version, so repeated reads queue one job.
      await this.queue.enqueue({
        organisationId: ctx.orgId,
        divisionId,
        version: division.resultsVersion,
      });
    }
    return {
      tables: snapshot === null ? null : (snapshot.tables as unknown as StandingsTables),
      computedAt: snapshot === null ? null : snapshot.computedAt.toISOString(),
      version: division.resultsVersion,
      stale,
    };
  }

  async listAdjustments(ctx: ClubCtx, divisionId: string): Promise<AdjustmentView[]> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    const division = await ctx.db.division.findUnique({
      where: { id: divisionId },
      select: { id: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const rows = await ctx.db.standingAdjustment.findMany({
      where: { divisionId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toView);
  }

  /** The table config in force: the season's own, else the sport's default. */
  private async effectiveConfig(tx: TenantTx, divisionId: string): Promise<TableConfig> {
    const division = await tx.division.findUnique({
      where: { id: divisionId },
      select: { seasonId: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const season = await tx.season.findUnique({
      where: { id: division.seasonId },
      select: { tableConfig: true },
    });
    if (season?.tableConfig) return season.tableConfig as unknown as TableConfig;
    return requireSport(this.registry, await sportOfSeason(tx, division.seasonId)).table;
  }

  /** A manual points (or other `sum` column) correction; it recomputes the table. */
  async adjust(ctx: ClubCtx, divisionId: string, dto: AdjustmentDto): Promise<AdjustmentView> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    try {
      const { row, bumped } = await ctx.db.$transaction(async (tx) => {
        const raised = await bumpDivisions(tx, [divisionId]);
        const config = await this.effectiveConfig(tx, divisionId);
        // `find`, not a property lookup: the column is untrusted text.
        const column = config.columns.find((c) => c.key === dto.column);
        if (!column || column.kind !== 'sum') throw invalid('standings.invalidColumn');
        const entered =
          isId(dto.teamId) &&
          (await tx.divisionEntry.count({ where: { divisionId, teamId: dto.teamId } })) > 0;
        if (!entered) throw invalid('standings.teamNotInDivision');
        const created = await tx.standingAdjustment.create({
          data: {
            organisationId: ctx.orgId,
            divisionId,
            teamId: dto.teamId,
            column: column.key,
            delta: dto.delta,
            reason: dto.reason,
          },
        });
        await audit(tx, ctx, 'standings.adjust', 'StandingAdjustment', created.id, {
          divisionId,
          teamId: dto.teamId,
          column: column.key,
          delta: dto.delta,
          reason: dto.reason,
          version: raised[0]?.version ?? 0,
        });
        return { row: created, bumped: raised };
      });
      await enqueueBumped(this.queue, ctx.orgId, bumped);
      return toView(row);
    } catch (err) {
      if (prismaCode(err) === 'P2003') throw invalid('standings.teamNotInDivision');
      throw err;
    }
  }
}
