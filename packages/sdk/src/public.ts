import {
  apiBase,
  ApiError,
  NETWORK_ERROR,
  qs,
  readJson,
  resolveFetch,
  seg,
  type FetchLike,
  type FetchResponseLike,
} from './http';
import { deviceHeaders, type DeviceCredential } from './devices';
import type {
  FixtureStatus,
  OrgType,
  Page,
  SideResult,
  StandingsTables,
  TableColumn,
  TeamGender,
} from './types';

/** A published organisation (`GET /v1/public/sites/:slug`). */
export interface PublicSite {
  slug: string;
  name: string;
  type: OrgType;
  /** A path such as `/media/<key>`, served by every web host. */
  logoUrl: string | null;
  /** `#rrggbb` */
  primaryColor: string | null;
  /** IANA name, e.g. `Africa/Harare`. */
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
  /** Newest first. */
  seasons: PublicSeason[];
}

/** A player the site may name. Anyone else is `null`, or left out of a list. */
export interface PublicPlayer {
  id: string;
  name: string;
}

export interface PublicTeamRef {
  id: string;
  name: string;
  gender: TeamGender;
  /** null when the team has no age group. */
  ageGroup: string | null;
  logoUrl: string | null;
}

/** The score and clock of a match in play. */
export interface PublicLive {
  home: number;
  away: number;
  /** From 1; 0 while no phone has set the clock. */
  period: number;
  /** A clock nobody has touched for 3 hours is given as stopped. */
  running: boolean;
  /** Tells a break between periods from a pause within one. */
  periodEnded: boolean;
  /** Time played in the period, at the moment `asOf`. A running clock goes on from there. */
  elapsedMs: number;
  /** The server's time (ISO), which may differ from this device's. */
  asOf: string;
}

export type PublicVerification = 'provisional' | 'confirmed';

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
  /** UTC instant (ISO). Show it in the site's `timezone`. */
  kickoffAt: string;
  status: FixtureStatus;
  homeResult: SideResult | null;
  awayResult: SideResult | null;
  /**
   * `provisional`: the result still has to be confirmed. `confirmed`: it is. Null when nobody
   * has to confirm it, and without a result. An answer from before this field was added does
   * not have it, and a value may be added: read it with `verificationOf`.
   */
  verification: PublicVerification | null;
  /** Only while `status` is LIVE. */
  live: PublicLive | null;
  /**
   * Rises when the match is scored; 0 before that. Never replace a match with one
   * of a lower revision. A new kickoff or venue does not raise it.
   */
  revision: number;
}

/**
 * What a match says of its result, also when the answer was stored before there was such a
 * field, or comes from an API that has more values than this. Null means: say nothing.
 */
export function verificationOf(fixture: { verification?: unknown }): PublicVerification | null {
  const { verification } = fixture;
  return verification === 'provisional' || verification === 'confirmed' ? verification : null;
}

export interface PublicFixturesQuery {
  /**
   * `upcoming`: from the start of today (in the site's `timezone`), oldest first,
   * and matches still LIVE up to 24 hours after their kickoff. Every status but
   * COMPLETED, so also cancelled and abandoned matches: show the `status`.
   * `results`: completed, newest first. `all` (the default): everything, oldest first.
   */
  view?: 'upcoming' | 'results' | 'all';
  divisionId?: string;
  teamId?: string;
  /** The previous page's `nextCursor`, unchanged. */
  cursor?: string;
  /** 1 to 100, default 20. */
  limit?: number;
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
  /** null when nobody was recorded or the player may not be named. */
  player: PublicPlayer | null;
  secondaryPlayer: PublicPlayer | null;
}

export interface PublicMatch extends PublicFixture {
  /** null when neither side has a lineup. */
  lineups: { home: PublicLineupEntry[]; away: PublicLineupEntry[] } | null;
  timeline: PublicTimelineEvent[];
  /** Up to 5, newest first. */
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
  columns: Pick<TableColumn, 'key' | 'labelKey' | 'format'>[];
  /** null until the table has been computed once. */
  tables: StandingsTables | null;
  computedAt: string | null;
  /** A provisional result counts in the table. An answer from before this was added has none. */
  includesProvisional: boolean;
  teams: PublicTeamRef[];
  /** Point changes made by the organisers, already part of the overall table. */
  adjustments: { teamId: string; column: string; delta: number }[];
}

export type PublicTeamListItem = PublicTeamRef & { sport: string };

export interface PublicTeam extends PublicTeamListItem {
  homeVenue: { name: string; address: string | null } | null;
  /** Newest season first. */
  divisions: {
    id: string;
    name: string;
    competitionName: string;
    seasonName: string;
    current: boolean;
  }[];
  /** The current season's; null while the site does not show players. */
  squad: { player: PublicPlayer; shirtNumber: number | null; position: string | null }[] | null;
}

export interface PublicNewsListItem {
  slug: string;
  title: string;
  /** The start of the body on one line, at most 200 characters. */
  excerpt: string;
  /** UTC instant (ISO). */
  publishedAt: string;
}

export interface PublicNewsPost {
  slug: string;
  title: string;
  /** Plain text with `\n` line breaks: show it as text, never as HTML. */
  body: string;
  /** UTC instant (ISO). */
  publishedAt: string;
}

export interface PublicNewsQuery {
  /** The previous page's `nextCursor`, unchanged. */
  cursor?: string;
  /** 1 to 100, default 20. */
  limit?: number;
}

/** A published organisation as the directory lists it. */
export interface PublicDirectoryItem {
  slug: string;
  name: string;
  type: OrgType;
  /** A path such as `/media/<key>`, served by every web host. */
  logoUrl: string | null;
}

export interface PublicDirectoryQuery {
  /** Every word must be in the name; at most 100 characters. */
  q?: string;
  /** The previous page's `nextCursor`, unchanged. */
  cursor?: string;
  /** 1 to 50, default 20. */
  limit?: number;
}

export interface PublicLeaderRow {
  /** Equal values share a rank: 1, 2, 2, 4. */
  rank: number;
  player: PublicPlayer;
  team: PublicTeamRef;
  value: number;
}

export interface PublicLeaderBoard {
  /** e.g. `goals` */
  stat: string;
  labelKey: string;
  /** At most 20, best first; empty when there is nobody to name. */
  rows: PublicLeaderRow[];
}

export interface PublicLeaders {
  /** The sport's boards, in its order. */
  boards: PublicLeaderBoard[];
}

export interface PublicClientOptions {
  /** API origin, e.g. `http://localhost:4000`; the `/v1` prefix is added here. */
  baseUrl: string;
  fetch?: FetchLike;
  /** Sent with every request. */
  headers?: Record<string, string>;
  /**
   * A phone's credential, asked for on each request: it then has a rate limit of
   * its own instead of sharing its address's.
   */
  deviceCredential?: DeviceCredential;
}

/**
 * Client for the public, read-only API. It never sends cookies or a session.
 * Failures are ApiErrors, as with createApiClient.
 */
export function createPublicClient(options: PublicClientOptions) {
  const base = `${apiBase(options.baseUrl)}/public`;
  const doFetch = resolveFetch(options.fetch);

  async function get<T>(path: string): Promise<T> {
    const device = await deviceHeaders(options.deviceCredential);
    let res: FetchResponseLike;
    try {
      res = await doFetch(base + path, {
        method: 'GET',
        headers: { accept: 'application/json', ...device, ...options.headers },
        credentials: 'omit',
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR);
    }
    return readJson<T>(res);
  }

  return {
    /** The published organisations, by name. */
    directory: (query?: PublicDirectoryQuery) =>
      get<Page<PublicDirectoryItem>>(`/directory${qs(query)}`),
    site: (slug: string) => {
      const site = `/sites/${seg(slug)}`;
      return {
        get: () => get<PublicSite>(site),
        competitions: () => get<PublicCompetition[]>(`${site}/competitions`),
        fixtures: (query?: PublicFixturesQuery) =>
          get<Page<PublicFixture>>(`${site}/fixtures${qs(query)}`),
        fixture: (id: string) => get<PublicMatch>(`${site}/fixtures/${seg(id)}`),
        standings: (divisionId: string) =>
          get<PublicStandings>(`${site}/divisions/${seg(divisionId)}/standings`),
        leaders: (divisionId: string) =>
          get<PublicLeaders>(`${site}/divisions/${seg(divisionId)}/leaders`),
        teams: () => get<PublicTeamListItem[]>(`${site}/teams`),
        team: (id: string) => get<PublicTeam>(`${site}/teams/${seg(id)}`),
        /** Newest first. */
        news: (query?: PublicNewsQuery) =>
          get<Page<PublicNewsListItem>>(`${site}/news${qs(query)}`),
        newsPost: (postSlug: string) => get<PublicNewsPost>(`${site}/news/${seg(postSlug)}`),
      };
    },
  };
}

export type PublicClient = ReturnType<typeof createPublicClient>;
