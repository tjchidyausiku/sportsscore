import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import type { SportRegistry } from '@ss/sport-engine';
import { isId, notFound } from '../club/common';
import { compareText, DIVISION_NOT_FOUND } from '../competitions/common';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import type { PublicSiteCtx } from './public-site.guard';
import {
  PUBLIC_STAT_SELECT,
  PUBLIC_TEAM_SELECT,
  toPublicTeamRef,
  type NamePlayer,
  type PublicLeaderRow,
  type PublicLeaders,
  type PublicTeamRef,
} from './views';
import { loadPublicPlayers } from './visibility';

const BOARD_ROWS = 20;

/** What one player did in the division, added up over all their teams. */
interface Total {
  playerId: string;
  /** The team of the latest match. */
  teamId: string;
  values: Map<string, number>;
}

/**
 * One total for each player, of the given stats; zeros are not kept. `rows` are
 * in the order the matches were played.
 */
function totalsOf(
  rows: readonly { playerId: string; teamId: string; stats: Prisma.JsonValue }[],
  stats: readonly string[],
): Total[] {
  const totals = new Map<string, Total>();
  for (const row of rows) {
    const total = totals.get(row.playerId) ?? {
      playerId: row.playerId,
      teamId: row.teamId,
      values: new Map<string, number>(),
    };
    total.teamId = row.teamId;
    totals.set(row.playerId, total);
    const stored = (row.stats ?? {}) as Record<string, unknown>;
    for (const stat of stats) {
      const value = stored[stat];
      if (typeof value !== 'number' || value === 0) continue;
      total.values.set(stat, (total.values.get(stat) ?? 0) + value);
    }
  }
  return [...totals.values()].filter((total) => total.values.size > 0);
}

/**
 * The best of one stat. Players who may not be named are left out before ranking,
 * so the ranks show no gap where they were.
 */
function boardRows(
  totals: readonly Total[],
  stat: string,
  namePlayer: NamePlayer,
  teams: ReadonlyMap<string, PublicTeamRef>,
): PublicLeaderRow[] {
  const rows = totals
    .flatMap(({ playerId, teamId, values }) => {
      const value = values.get(stat);
      const player = namePlayer(playerId);
      const team = teams.get(teamId);
      return value && player && team ? [{ player, team, value }] : [];
    })
    .sort(
      (a, b) =>
        b.value - a.value ||
        compareText(a.player.name, b.player.name) ||
        compareText(a.player.id, b.player.id),
    );
  return rows.slice(0, BOARD_ROWS).map((row) => ({
    // One more than the number who did better.
    rank: rows.findIndex((other) => other.value === row.value) + 1,
    ...row,
  }));
}

@Injectable()
export class PublicLeadersService {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

  /** The sport's leader boards, from the player statistics of completed matches. */
  async get(site: PublicSiteCtx, divisionId: string): Promise<PublicLeaders> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    const division = await site.db.division.findFirst({
      where: { id: divisionId, season: { competition: { archivedAt: null } } },
      select: { seasonId: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const season = await site.db.season.findUnique({
      where: { id: division.seasonId },
      select: { competition: { select: { sport: true } } },
    });
    if (!season) throw notFound(DIVISION_NOT_FOUND);
    // A sport that is no longer registered has no boards.
    const leaders =
      this.registry.list().find((s) => s.key === season.competition.sport)?.leaders ?? [];
    if (leaders.length === 0) return { boards: [] };

    // As for the tables, only completed matches count.
    const rows = await site.db.playerMatchStat.findMany({
      where: { fixture: { divisionId, status: 'COMPLETED' } },
      select: PUBLIC_STAT_SELECT,
      // Matches at the same time go by id, so that the team is always the same one.
      orderBy: [{ fixture: { kickoffAt: 'asc' } }, { fixtureId: 'asc' }],
    });
    const totals = totalsOf(
      rows,
      leaders.map((l) => l.stat),
    );
    const [namePlayer, teamRows] = await Promise.all([
      loadPublicPlayers(
        site,
        totals.map((t) => t.playerId),
      ),
      site.db.team.findMany({
        where: { id: { in: [...new Set(totals.map((t) => t.teamId))] } },
        select: PUBLIC_TEAM_SELECT,
      }),
    ]);
    const teams = new Map(teamRows.map((t) => [t.id, toPublicTeamRef(t)]));
    return {
      boards: leaders.map(({ stat, labelKey }) => ({
        stat,
        labelKey,
        rows: boardRows(totals, stat, namePlayer, teams),
      })),
    };
  }
}
