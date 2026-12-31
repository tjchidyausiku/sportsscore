import {
  publicVerification,
  type FixtureStatus,
  type OrgType,
  type Prisma,
  type PublicVerification,
  type TeamGender,
} from '@ss/db';
import { matchMinute } from '@ss/sport-engine';
import type {
  SideResult,
  SportDefinition,
  StandingsRow,
  StandingsTables,
  TableColumn,
} from '@ss/sport-engine';
import { fromDateOnly } from '../competitions/common';
import { MAX_CLOCK_RUN_MS, type Score } from '../matches/match-state.service';
import { excerpt } from './excerpt';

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

/** A player who may be named (see visibility.ts, which alone makes these). */
export interface PublicPlayer {
  id: string;
  name: string;
}

/** The public form of a player id, or null for nobody and for anyone who may not be named. */
export type NamePlayer = (id: string | null) => PublicPlayer | null;

export interface PublicTeamRef {
  id: string;
  name: string;
  gender: TeamGender;
  ageGroup: string | null;
  logoUrl: string | null;
}

/** The score and clock of a match in play. */
export interface PublicLive {
  home: number;
  away: number;
  /** From 1; 0 while no phone has set the clock. */
  period: number;
  running: boolean;
  /** Tells a break between periods from a pause within one. */
  periodEnded: boolean;
  /** Time played in the period, at the moment `asOf`. */
  elapsedMs: number;
  /** This server's time (ISO). */
  asOf: string;
}

export interface PublicFixture {
  id: string;
  divisionId: string;
  divisionName: string;
  competitionName: string;
  sport: string;
  round: number;
  home: PublicTeamRef;
  away: PublicTeamRef;
  venue: {
    name: string;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
  } | null;
  /** UTC instant (ISO). */
  kickoffAt: string;
  status: FixtureStatus;
  homeResult: SideResult | null;
  awayResult: SideResult | null;
  /** Null for a result that nobody has to confirm, and without a result. */
  verification: PublicVerification | null;
  /** Only while `status` is LIVE. */
  live: PublicLive | null;
  /** Rises when the match is scored; 0 before that. */
  revision: number;
}

export interface PublicFixturePage {
  items: PublicFixture[];
  nextCursor: string | null;
}

export interface PublicLineupEntry {
  player: PublicPlayer | null;
  starter: boolean;
  shirtNumber: number | null;
  position: string | null;
}

export interface PublicTimelineEvent {
  type: string;
  /** null when the sport no longer has this type of event. */
  labelKey: string | null;
  side: 'home' | 'away';
  /** Starts at 1. */
  minute: number;
  /** Stoppage time: minute 45, added 3 reads 45+3. */
  added: number;
  player: PublicPlayer | null;
  secondaryPlayer: PublicPlayer | null;
}

export interface PublicMatch extends PublicFixture {
  /** null when neither side has a lineup. */
  lineups: { home: PublicLineupEntry[]; away: PublicLineupEntry[] } | null;
  timeline: PublicTimelineEvent[];
  pastMeetings: PublicFixture[];
}

export interface PublicStandings {
  division: {
    id: string;
    name: string;
    seasonName: string;
    competitionName: string;
    sport: string;
  };
  columns: PublicColumn[];
  tables: StandingsTables | null;
  computedAt: string | null;
  /** A provisional result counts in it. */
  includesProvisional: boolean;
  teams: PublicTeamRef[];
  adjustments: { teamId: string; column: string; delta: number }[];
}

export type PublicColumn = Pick<TableColumn, 'key' | 'labelKey' | 'format'>;

export type PublicTeamListItem = PublicTeamRef & { sport: string };

export interface PublicTeamDivision {
  id: string;
  name: string;
  competitionName: string;
  seasonName: string;
  current: boolean;
}

export interface PublicSquadMember {
  player: PublicPlayer;
  shirtNumber: number | null;
  position: string | null;
}

export interface PublicTeam extends PublicTeamListItem {
  homeVenue: { name: string; address: string | null } | null;
  divisions: PublicTeamDivision[];
  squad: PublicSquadMember[] | null;
}

export interface PublicNewsListItem {
  slug: string;
  title: string;
  excerpt: string;
  /** UTC instant (ISO). */
  publishedAt: string;
}

export interface PublicNewsPage {
  items: PublicNewsListItem[];
  nextCursor: string | null;
}

export interface PublicNewsPost {
  slug: string;
  title: string;
  /** Plain text with `\n` line breaks: show it as text, never as HTML. */
  body: string;
  /** UTC instant (ISO). */
  publishedAt: string;
}

export interface PublicDirectoryItem {
  slug: string;
  name: string;
  type: OrgType;
  logoUrl: string | null;
}

export interface PublicDirectoryPage {
  items: PublicDirectoryItem[];
  nextCursor: string | null;
}

export interface PublicLeaderRow {
  /** Equal values share a rank. */
  rank: number;
  player: PublicPlayer;
  team: PublicTeamRef;
  value: number;
}

export interface PublicLeaders {
  boards: { stat: string; labelKey: string; rows: PublicLeaderRow[] }[];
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

/** What a list of sites shows of each. */
export const PUBLIC_DIRECTORY_SELECT = {
  slug: true,
  name: true,
  type: true,
  logoUrl: true,
} as const satisfies Prisma.OrganisationSelect;

export const PUBLIC_STAT_SELECT = {
  playerId: true,
  teamId: true,
  stats: true,
} as const satisfies Prisma.PlayerMatchStatSelect;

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

export const PUBLIC_TEAM_SELECT = {
  id: true,
  name: true,
  sport: true,
  gender: true,
  ageGroup: true,
  logoUrl: true,
} as const satisfies Prisma.TeamSelect;

export const PUBLIC_STATE_SELECT = {
  period: true,
  running: true,
  periodEnded: true,
  elapsedMs: true,
  anchorAt: true,
  homeScore: true,
  awayScore: true,
  revision: true,
} as const satisfies Prisma.MatchStateSelect;

/** With `seasonId` the competition can be looked up: the scoped client selects one level deep. */
export const PUBLIC_FIXTURE_SELECT = {
  id: true,
  round: true,
  kickoffAt: true,
  status: true,
  homeResult: true,
  awayResult: true,
  verification: true,
  division: { select: PUBLIC_DIVISION_SELECT },
  homeTeam: { select: PUBLIC_TEAM_SELECT },
  awayTeam: { select: PUBLIC_TEAM_SELECT },
  venue: { select: { name: true, address: true, latitude: true, longitude: true } },
  matchState: { select: PUBLIC_STATE_SELECT },
} as const satisfies Prisma.FixtureSelect;

/**
 * For calendar feeds. `updatedAt` is otherwise never public: it leaves only as
 * an event's DTSTAMP and LAST-MODIFIED, which tell apps that a match changed.
 */
export const PUBLIC_CALENDAR_SELECT = {
  ...PUBLIC_FIXTURE_SELECT,
  updatedAt: true,
} as const satisfies Prisma.FixtureSelect;

export const PUBLIC_LINEUP_SELECT = {
  teamId: true,
  playerId: true,
  starter: true,
  shirtNumber: true,
  position: true,
} as const satisfies Prisma.LineupEntrySelect;

export const PUBLIC_EVENT_SELECT = {
  type: true,
  teamId: true,
  playerId: true,
  secondaryPlayerId: true,
  clockMs: true,
  period: true,
} as const satisfies Prisma.MatchEventSelect;

/** `id` only orders posts and makes cursors: it is not part of a view. */
export const PUBLIC_NEWS_SELECT = {
  id: true,
  slug: true,
  title: true,
  body: true,
  publishedAt: true,
} as const satisfies Prisma.NewsPostSelect;

export type PublicNewsRow = Prisma.NewsPostGetPayload<{ select: typeof PUBLIC_NEWS_SELECT }> & {
  publishedAt: Date;
};

export type PublicFixtureRow = Prisma.FixtureGetPayload<{ select: typeof PUBLIC_FIXTURE_SELECT }>;
type PublicTeamRow = Prisma.TeamGetPayload<{ select: typeof PUBLIC_TEAM_SELECT }>;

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

export function toPublicDirectoryItem(
  org: Prisma.OrganisationGetPayload<{ select: typeof PUBLIC_DIRECTORY_SELECT }>,
): PublicDirectoryItem {
  return { slug: org.slug, name: org.name, type: org.type, logoUrl: org.logoUrl };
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

export function toPublicTeamRef(team: PublicTeamRow): PublicTeamRef {
  return {
    id: team.id,
    name: team.name,
    gender: team.gender,
    ageGroup: team.ageGroup.trim() === '' ? null : team.ageGroup,
    logoUrl: team.logoUrl,
  };
}

export function toPublicTeamListItem(team: PublicTeamRow): PublicTeamListItem {
  return { ...toPublicTeamRef(team), sport: team.sport };
}

/** Only the numbers of a stored object: text in it, whatever put it there, stays private. */
function numbersOf(stored: object): Record<string, number> {
  return Object.fromEntries(
    Object.entries(stored).filter((e): e is [string, number] => typeof e[1] === 'number'),
  );
}

function toPublicResult(stored: Prisma.JsonValue): SideResult | null {
  if (typeof stored !== 'object' || stored === null) return null;
  return numbersOf(stored) as SideResult;
}

type PublicStateRow = Prisma.MatchStateGetPayload<{ select: typeof PUBLIC_STATE_SELECT }>;

function toPublicLive(state: PublicStateRow | null, scoreOfEvents: () => Score): PublicLive {
  const now = new Date();
  const ran = state?.running ? now.getTime() - state.anchorAt.getTime() : 0;
  // Nobody has touched the clock for hours: whoever ran it is gone, so it stopped somewhere since.
  const running = state?.running === true && ran < MAX_CLOCK_RUN_MS;
  const score = state ? { home: state.homeScore, away: state.awayScore } : scoreOfEvents();
  return {
    home: score.home,
    away: score.away,
    period: state?.period ?? 0,
    running,
    periodEnded: state?.periodEnded ?? false,
    elapsedMs: (state?.elapsedMs ?? 0) + (running ? Math.max(0, ran) : 0),
    asOf: now.toISOString(),
  };
}

/** `scoreOfEvents` gives the score of a live match that has no state (see `needsEventScore`). */
export function toPublicFixture(
  fixture: PublicFixtureRow,
  competition: { name: string; sport: string },
  scoreOfEvents: (fixtureId: string) => Score,
): PublicFixture {
  const { venue, matchState } = fixture;
  return {
    id: fixture.id,
    divisionId: fixture.division.id,
    divisionName: fixture.division.name,
    competitionName: competition.name,
    sport: competition.sport,
    round: fixture.round,
    home: toPublicTeamRef(fixture.homeTeam),
    away: toPublicTeamRef(fixture.awayTeam),
    venue: venue && {
      name: venue.name,
      address: venue.address,
      latitude: venue.latitude === null ? null : Number(venue.latitude),
      longitude: venue.longitude === null ? null : Number(venue.longitude),
    },
    kickoffAt: fixture.kickoffAt.toISOString(),
    status: fixture.status,
    homeResult: toPublicResult(fixture.homeResult),
    awayResult: toPublicResult(fixture.awayResult),
    verification: publicVerification(fixture),
    live:
      fixture.status === 'LIVE' ? toPublicLive(matchState, () => scoreOfEvents(fixture.id)) : null,
    revision: matchState?.revision ?? 0,
  };
}

/** Matches scored before states were kept have events, but no state until their next change. */
export const needsEventScore = (fixture: PublicFixtureRow): boolean =>
  fixture.status === 'LIVE' && fixture.matchState === null;

export function toPublicLineupEntry(
  entry: Prisma.LineupEntryGetPayload<{ select: typeof PUBLIC_LINEUP_SELECT }>,
  namePlayer: NamePlayer,
): PublicLineupEntry {
  return {
    player: namePlayer(entry.playerId),
    starter: entry.starter,
    shirtNumber: entry.shirtNumber,
    position: entry.position,
  };
}

export function toPublicTimelineEvent(
  event: Prisma.MatchEventGetPayload<{ select: typeof PUBLIC_EVENT_SELECT }>,
  homeTeamId: string,
  sport: SportDefinition | undefined,
  namePlayer: NamePlayer,
): PublicTimelineEvent {
  return {
    type: event.type,
    labelKey: sport?.actions.find((a) => a.key === event.type)?.labelKey ?? null,
    side: event.teamId === homeTeamId ? 'home' : 'away',
    // Without the sport there are no periods to count stoppage time against.
    ...(sport
      ? matchMinute(sport, event)
      : { minute: Math.floor(event.clockMs / 60_000) + 1, added: 0 }),
    player: namePlayer(event.playerId),
    secondaryPlayer: namePlayer(event.secondaryPlayerId),
  };
}

export function toPublicColumn(column: TableColumn): PublicColumn {
  return { key: column.key, labelKey: column.labelKey, format: column.format };
}

function toPublicStandingsRow(row: StandingsRow): StandingsRow {
  return {
    position: row.position,
    teamId: row.teamId,
    teamName: row.teamName,
    values: numbersOf(row.values),
    form: row.form,
    streak: row.streak,
  };
}

/** A stored snapshot, which only the worker writes, from the engine's StandingsTables. */
export function toPublicTables(stored: Prisma.JsonValue): StandingsTables {
  const tables = stored as unknown as StandingsTables;
  return {
    overall: tables.overall.map(toPublicStandingsRow),
    home: tables.home.map(toPublicStandingsRow),
    away: tables.away.map(toPublicStandingsRow),
  };
}

export function toPublicNewsPost(post: PublicNewsRow): PublicNewsPost {
  return {
    slug: post.slug,
    title: post.title,
    body: post.body,
    publishedAt: post.publishedAt.toISOString(),
  };
}

export function toPublicNewsListItem(post: PublicNewsRow): PublicNewsListItem {
  return {
    slug: post.slug,
    title: post.title,
    excerpt: excerpt(post.body),
    publishedAt: post.publishedAt.toISOString(),
  };
}
