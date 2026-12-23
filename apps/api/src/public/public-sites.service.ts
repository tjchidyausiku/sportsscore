import { Injectable } from '@nestjs/common';
import { localParts } from '@ss/core';
import { currentSeason } from './current-season';
import { siteNotFound, type PublicSiteCtx } from './public-site.guard';
import {
  PUBLIC_COMPETITION_SELECT,
  PUBLIC_DIVISION_SELECT,
  PUBLIC_ORG_SELECT,
  PUBLIC_SEASON_SELECT,
  PUBLIC_SETTINGS_SELECT,
  toPublicDivision,
  toPublicSeason,
  toPublicSite,
  type PublicCompetition,
  type PublicSite,
} from './views';

@Injectable()
export class PublicSitesService {
  async get(site: PublicSiteCtx): Promise<PublicSite> {
    const [org, settings] = await Promise.all([
      // Organisation is not tenant-scoped: only ever the guarded site's own id.
      site.db.organisation.findUnique({ where: { id: site.orgId }, select: PUBLIC_ORG_SELECT }),
      site.db.siteSettings.findUnique({
        where: { organisationId: site.orgId },
        select: PUBLIC_SETTINGS_SELECT,
      }),
    ]);
    // Deleted since the guard looked.
    if (!org || !settings) throw siteNotFound();
    return toPublicSite(org, settings, site);
  }

  /** By name, each with its seasons, newest first. Archived competitions are left out. */
  async competitions(site: PublicSiteCtx): Promise<PublicCompetition[]> {
    const competitions = await site.db.competition.findMany({
      where: { archivedAt: null },
      select: PUBLIC_COMPETITION_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const seasons = await site.db.season.findMany({
      where: { competitionId: { in: competitions.map((c) => c.id) } },
      select: PUBLIC_SEASON_SELECT,
      orderBy: [{ startsOn: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const divisions = await site.db.division.findMany({
      where: { seasonId: { in: seasons.map((s) => s.id) } },
      select: PUBLIC_DIVISION_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    const { date: today } = localParts(new Date(), site.timezone);
    return competitions.map((competition) => {
      const views = seasons
        .filter((s) => s.competitionId === competition.id)
        .map((s) =>
          toPublicSeason(s, divisions.filter((d) => d.seasonId === s.id).map(toPublicDivision)),
        );
      const current = currentSeason(views, today);
      return {
        id: competition.id,
        name: competition.name,
        sport: competition.sport,
        seasons: views.map((s) => ({ ...s, current: s === current })),
      };
    });
  }
}
