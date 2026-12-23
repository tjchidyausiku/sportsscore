import { Injectable } from '@nestjs/common';
import { localParts } from '@ss/core';
import type { Prisma } from '@ss/db';
import { isId, notFound } from '../club/common';
import { compareText, TEAM_NOT_FOUND } from '../competitions/common';
import { currentSeason } from './current-season';
import type { PublicSiteCtx } from './public-site.guard';
import {
  PUBLIC_DIVISION_SELECT,
  PUBLIC_SEASON_SELECT,
  PUBLIC_TEAM_SELECT,
  toPublicSeason,
  toPublicTeamListItem,
  type PublicSquadMember,
  type PublicTeam,
  type PublicTeamListItem,
} from './views';
import { loadPublicPlayers } from './visibility';

/** Entries that make a team public: its competition and the team itself are not archived. */
export const PUBLIC_ENTRY = {
  division: { season: { competition: { archivedAt: null } } },
  team: { archivedAt: null },
} as const satisfies Prisma.DivisionEntryWhereInput;

@Injectable()
export class PublicTeamsService {
  async list(site: PublicSiteCtx): Promise<PublicTeamListItem[]> {
    const entries = await site.db.divisionEntry.findMany({
      where: PUBLIC_ENTRY,
      select: { teamId: true },
      distinct: ['teamId'],
    });
    const teams = await site.db.team.findMany({
      where: { id: { in: entries.map((e) => e.teamId) } },
      select: PUBLIC_TEAM_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return teams.map(toPublicTeamListItem);
  }

  async get(site: PublicSiteCtx, id: string): Promise<PublicTeam> {
    if (!isId(id)) throw notFound(TEAM_NOT_FOUND);
    const [team, entries] = await Promise.all([
      site.db.team.findUnique({
        where: { id },
        select: { ...PUBLIC_TEAM_SELECT, homeVenue: { select: { name: true, address: true } } },
      }),
      site.db.divisionEntry.findMany({
        where: { ...PUBLIC_ENTRY, teamId: id },
        select: { division: { select: PUBLIC_DIVISION_SELECT } },
      }),
    ]);
    if (!team || entries.length === 0) throw notFound(TEAM_NOT_FOUND);

    const seasons = await this.seasonsOf(
      site,
      entries.map((e) => e.division.seasonId),
    );
    // Newest season first, then by name.
    const divisions = entries
      .flatMap(({ division }) => {
        const season = seasons.get(division.seasonId);
        return season ? [{ division, season }] : [];
      })
      .sort(
        (a, b) =>
          compareText(b.season.startsOn, a.season.startsOn) ||
          compareText(a.season.competitionName, b.season.competitionName) ||
          compareText(a.division.name, b.division.name) ||
          compareText(a.division.id, b.division.id),
      );
    const currentSeasonIds = divisions
      .filter((d) => d.season.current)
      .map((d) => d.division.seasonId);
    return {
      ...toPublicTeamListItem(team),
      homeVenue: team.homeVenue && { name: team.homeVenue.name, address: team.homeVenue.address },
      divisions: divisions.map(({ division, season }) => ({
        id: division.id,
        name: division.name,
        competitionName: season.competitionName,
        seasonName: season.name,
        current: season.current,
      })),
      squad: site.showPlayers ? await this.squad(site, id, currentSeasonIds) : null,
    };
  }

  /** The given seasons by id, each marked whether it is its competition's current one. */
  private async seasonsOf(site: PublicSiteCtx, seasonIds: readonly string[]) {
    const own = await site.db.season.findMany({
      where: { id: { in: [...new Set(seasonIds)] } },
      select: { competitionId: true },
    });
    // Which season is current depends on the competition's other seasons too. The
    // same order as in PublicSitesService, so that both choose the same one.
    const rows = await site.db.season.findMany({
      where: {
        competitionId: { in: [...new Set(own.map((s) => s.competitionId))] },
        competition: { archivedAt: null },
      },
      select: { ...PUBLIC_SEASON_SELECT, competition: { select: { name: true } } },
      orderBy: [{ startsOn: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const { date: today } = localParts(new Date(), site.timezone);
    const seasons = rows.map((row) => ({
      ...toPublicSeason(row, []),
      competitionId: row.competitionId,
      competitionName: row.competition.name,
    }));
    return new Map(
      seasons.map((season) => {
        const siblings = seasons.filter((s) => s.competitionId === season.competitionId);
        return [season.id, { ...season, current: currentSeason(siblings, today) === season }];
      }),
    );
  }

  /**
   * The players who may be named and are not archived, by shirt number, then name. A team in several
   * competitions has a squad in each: every player is listed once, as in the
   * first of `seasonIds` that has them.
   */
  private async squad(
    site: PublicSiteCtx,
    teamId: string,
    seasonIds: readonly string[],
  ): Promise<PublicSquadMember[]> {
    const members = await site.db.squadMember.findMany({
      where: { teamId, seasonId: { in: [...seasonIds] }, player: { archivedAt: null } },
      select: { seasonId: true, playerId: true, shirtNumber: true, position: true },
    });
    members.sort((a, b) => seasonIds.indexOf(a.seasonId) - seasonIds.indexOf(b.seasonId));
    const namePlayer = await loadPublicPlayers(
      site,
      members.map((m) => m.playerId),
    );
    const squad = new Map<string, PublicSquadMember>();
    for (const m of members) {
      const player = namePlayer(m.playerId);
      if (player === null || squad.has(player.id)) continue;
      squad.set(player.id, { player, shirtNumber: m.shirtNumber, position: m.position });
    }
    return [...squad.values()].sort(
      (a, b) =>
        (a.shirtNumber ?? Infinity) - (b.shirtNumber ?? Infinity) ||
        compareText(a.player.name, b.player.name) ||
        compareText(a.player.id, b.player.id),
    );
  }
}
