import type { OrgType, Prisma } from '@ss/db';
import { fromDateOnly } from '../competitions/common';

/**
 * What the public API returns, and the columns it reads for that. Every view
 * names its fields one by one: never spread a row or reuse an admin view, or a
 * column added later would become public by itself. See docs/architecture/tenancy.md.
 */

export interface PublicSite {
  slug: string;
  name: string;
  type: OrgType;
  logoUrl: string | null;
  primaryColor: string | null;
  timezone: string;
  defaultLocale: string;
  showPlayers: boolean;
  tagline: string | null;
  about: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  links: {
    facebook: string | null;
    instagram: string | null;
    x: string | null;
    youtube: string | null;
  };
}

export interface PublicDivision {
  id: string;
  name: string;
}

export interface PublicSeason {
  id: string;
  name: string;
  /** YYYY-MM-DD */
  startsOn: string;
  endsOn: string;
  /** True for exactly one season of a competition that has any. */
  current: boolean;
  divisions: PublicDivision[];
}

export interface PublicCompetition {
  id: string;
  name: string;
  sport: string;
  seasons: PublicSeason[];
}

export const PUBLIC_ORG_SELECT = {
  slug: true,
  name: true,
  type: true,
  logoUrl: true,
  primaryColor: true,
  defaultLocale: true,
} as const satisfies Prisma.OrganisationSelect;

export const PUBLIC_SETTINGS_SELECT = {
  tagline: true,
  about: true,
  contactEmail: true,
  contactPhone: true,
  facebookUrl: true,
  instagramUrl: true,
  xUrl: true,
  youtubeUrl: true,
} as const satisfies Prisma.SiteSettingsSelect;

export const PUBLIC_COMPETITION_SELECT = {
  id: true,
  name: true,
  sport: true,
} as const satisfies Prisma.CompetitionSelect;

export const PUBLIC_SEASON_SELECT = {
  id: true,
  competitionId: true,
  name: true,
  startsOn: true,
  endsOn: true,
} as const satisfies Prisma.SeasonSelect;

export const PUBLIC_DIVISION_SELECT = {
  id: true,
  seasonId: true,
  name: true,
} as const satisfies Prisma.DivisionSelect;

export function toPublicSite(
  org: Prisma.OrganisationGetPayload<{ select: typeof PUBLIC_ORG_SELECT }>,
  settings: Prisma.SiteSettingsGetPayload<{ select: typeof PUBLIC_SETTINGS_SELECT }>,
  site: { timezone: string; showPlayers: boolean },
): PublicSite {
  return {
    slug: org.slug,
    name: org.name,
    type: org.type,
    logoUrl: org.logoUrl,
    primaryColor: org.primaryColor,
    timezone: site.timezone,
    defaultLocale: org.defaultLocale,
    showPlayers: site.showPlayers,
    tagline: settings.tagline,
    about: settings.about,
    contactEmail: settings.contactEmail,
    contactPhone: settings.contactPhone,
    links: {
      facebook: settings.facebookUrl,
      instagram: settings.instagramUrl,
      x: settings.xUrl,
      youtube: settings.youtubeUrl,
    },
  };
}

export function toPublicDivision(
  division: Prisma.DivisionGetPayload<{ select: typeof PUBLIC_DIVISION_SELECT }>,
): PublicDivision {
  return { id: division.id, name: division.name };
}

export function toPublicSeason(
  season: Prisma.SeasonGetPayload<{ select: typeof PUBLIC_SEASON_SELECT }>,
  divisions: PublicDivision[],
): Omit<PublicSeason, 'current'> {
  return {
    id: season.id,
    name: season.name,
    startsOn: fromDateOnly(season.startsOn),
    endsOn: fromDateOnly(season.endsOn),
    divisions,
  };
}
