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

/** What one player did for one team in the division, added up. */
interface Total {
  playerId: string;
  teamId: string;
  values: Map<string, number>;
}

/** One total for each player and team, of the given stats; zeros are not kept. */
function totalsOf(
  rows: readonly { playerId: string; teamId: string; stats: Prisma.JsonValue }[],
  stats: readonly string[],
): Total[] {
  const totals = new Map<string, Total>();
  for (const row of rows) {
    const stored = (row.stats ?? {}) as Record<string, unknown>;
    for (const stat of stats) {
      const value = stored[stat];
      if (typeof value !== 'number' || value === 0) continue;
      const key = `${row.playerId}:${row.teamId}`;
      const total = totals.get(key) ?? {
        playerId: row.playerId,
        teamId: row.teamId,
        values: new Map<string, number>(),
      };
      total.values.set(stat, (total.values.get(stat) ?? 0) + value);
      totals.set(key, total);
    }
  }
  return [...totals.values()];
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
        compareText(a.player.id, b.player.id) ||
        compareText(a.team.id, b.team.id),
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
