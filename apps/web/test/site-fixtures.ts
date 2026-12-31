import type { PublicFixture, PublicMatch, PublicSite, PublicTeamRef } from '@ss/sdk';

/** Ready-made answers of the public API for the tests of public pages. */

export const SITE: PublicSite = {
  slug: 'harare',
  name: 'Harare League',
  type: 'LEAGUE',
  logoUrl: null,
  primaryColor: null,
  timezone: 'Africa/Harare',
  defaultLocale: 'en',
  showPlayers: false,
  tagline: null,
  about: null,
  contactEmail: null,
  contactPhone: null,
  links: { facebook: null, instagram: null, x: null, youtube: null },
};

export const team = (id: string, name: string): PublicTeamRef => ({
  id,
  name,
  gender: 'MEN',
  ageGroup: null,
  logoUrl: null,
});

export const fixture = (change: Partial<PublicFixture> = {}): PublicFixture => ({
  id: 'f1',
  divisionId: 'd1',
  divisionName: 'Division One',
  competitionName: 'Cup',
  sport: 'football',
  round: 1,
  home: team('h', 'Dynamos'),
  away: team('a', 'Highlanders'),
  venue: null,
  kickoffAt: '2026-12-23T22:30:00.000Z',
  status: 'SCHEDULED',
  homeResult: null,
  awayResult: null,
  verification: null,
  live: null,
  revision: 0,
  ...change,
});

export const match = (change: Partial<PublicMatch> = {}): PublicMatch => ({
  ...fixture(),
  lineups: null,
  timeline: [],
  pastMeetings: [],
  ...change,
});
