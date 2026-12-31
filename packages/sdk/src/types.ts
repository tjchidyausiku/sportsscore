/**
 * Shapes mirroring the API's JSON responses (apps/api). Dates arrive as ISO
 * strings over the wire, so they are typed as `string` here.
 */

import type { OfficialRole } from './scoring';

export const ROLES = [
  'OWNER',
  'LEAGUE_ADMIN',
  'CLUB_ADMIN',
  'TEAM_MANAGER',
  'TEAM_SCORER',
  'SCORER',
  'REFEREE',
  'PLAYER',
  'FAN',
] as const;
export type Role = (typeof ROLES)[number];

/** Roles that manage venues, teams, players and competitions (mirrors the API's ADMIN_ROLES). */
export const ADMIN_ROLES = [
  'OWNER',
  'LEAGUE_ADMIN',
  'CLUB_ADMIN',
] as const satisfies readonly Role[];

/** Roles that enter and clear results (mirrors the API's RESULT_ROLES). Status changes stay with ADMIN_ROLES. */
export const RESULT_ROLES = [...ADMIN_ROLES, 'SCORER'] as const satisfies readonly Role[];

/** Roles that set squads and lineups (mirrors the API's LINEUP_ROLES). */
export const LINEUP_ROLES = [
  ...ADMIN_ROLES,
  'TEAM_MANAGER',
  'SCORER',
] as const satisfies readonly Role[];

/** Roles that act only for the teams they are linked to (mirrors the API's TEAM_ROLES). */
export const TEAM_ROLES = ['TEAM_MANAGER', 'TEAM_SCORER'] as const satisfies readonly Role[];

/** Roles that record a match, a team role for its own side only (mirrors the API's SCORING_ROLES). */
export const SCORING_ROLES = [...LINEUP_ROLES, 'TEAM_SCORER'] as const satisfies readonly Role[];

/** Roles that see the members and invite others (mirrors the API's INVITER_ROLES). */
export const INVITER_ROLES = ADMIN_ROLES;

export const ORG_TYPES = ['FEDERATION', 'LEAGUE', 'CLUB'] as const;
export type OrgType = (typeof ORG_TYPES)[number];

/** Whether someone holding `held` may give the role to others and take it away. The API checks it too. */
export function canGrantRole(held: readonly Role[], role: Role): boolean {
  if (held.includes('OWNER')) return true;
  if (held.includes('LEAGUE_ADMIN')) return role !== 'OWNER';
  return held.includes('CLUB_ADMIN') && role !== 'OWNER' && role !== 'LEAGUE_ADMIN';
}

/** Whether the role exists in an organisation of this type. The API checks it too. */
export function roleFitsOrgType(role: Role, type: OrgType): boolean {
  if (role === 'LEAGUE_ADMIN') return type !== 'CLUB';
  return role !== 'CLUB_ADMIN' || type === 'CLUB';
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  locale: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult extends TokenPair {
  user: PublicUser;
}

export interface Me extends PublicUser {
  memberships: { organisationId: string; role: Role }[];
}

export interface Org {
  id: string;
  type: OrgType;
  name: string;
  slug: string;
  countryCode: string;
  parentId: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  defaultLocale: string;
  /** IANA zone of the org's country (ZW = Africa/Harare); kickoffs are entered and shown in it. */
  timezone: string;
  createdAt: string;
}

export interface OrgWithRoles extends Org {
  roles: Role[];
  /** The teams the user is linked to: a team role acts for these only. */
  teamIds: string[];
}

/** Someone with a role in an organisation, as INVITER_ROLES see them. */
export interface Member {
  userId: string;
  displayName: string;
  email: string;
  roles: Role[];
  /** The linked teams, archived ones too. */
  teamIds: string[];
}

export interface Invitation {
  id: string;
  organisationId: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
}

export interface AcceptInvitationResult {
  organisationId: string;
  role: Role;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  locale?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface CreateOrgInput {
  type: OrgType;
  name: string;
  slug: string;
  countryCode: string;
  parentId?: string;
}

export interface CreateInvitationInput {
  email: string;
  role: Role;
  /** Teams to link once it is accepted; only for one of TEAM_ROLES. */
  teamIds?: string[];
}

// --- sports ----------------------------------------------------------------

/** A result for one side: `score` plus the sport's own side fields (e.g. rugby `tries`). */
export type SideResult = { score: number } & Record<string, number>;

export interface TableColumn {
  key: string;
  labelKey: string;
  kind: 'sum' | 'derived' | 'gamesBack';
  expr?: string;
  format: 'int' | 'dec1' | 'dec3';
}

export type SortKey = { column: string; dir: 'asc' | 'desc' } | { tieBreaker: 'h2h' | 'name' };

export interface TableConfig {
  columns: TableColumn[];
  sort: SortKey[];
}

export interface SportView {
  key: string;
  /** i18n key of the sport's name, e.g. `sports.football`. */
  nameKey: string;
  periods: { count: number; minutes: number; overtimeMinutes?: number };
  positions: { key: string; labelKey: string; group: string }[];
  actions: { key: string; labelKey: string; requiresPlayer: boolean; secondary: string | null }[];
  /** Fields of a side's result besides `score` (e.g. `tries`). */
  sideFields: string[];
  allowsDraw: boolean;
  /** The sport's default table. */
  table: TableConfig;
}

// --- venues ----------------------------------------------------------------

export interface VenueView {
  id: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  capacity: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Latitude and longitude come together or not at all. */
export interface CreateVenueInput {
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  capacity?: number | null;
}

/** PATCH: omitted = unchanged, null = clear (optional fields only). */
export type UpdateVenueInput = Partial<CreateVenueInput>;

// --- teams -----------------------------------------------------------------

export const TEAM_GENDERS = ['MEN', 'WOMEN', 'MIXED', 'OPEN'] as const;
export type TeamGender = (typeof TEAM_GENDERS)[number];

export interface TeamView {
  id: string;
  name: string;
  shortName: string | null;
  sport: string;
  gender: TeamGender;
  /** null when the team has no age group. */
  ageGroup: string | null;
  homeVenueId: string | null;
  logoUrl: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTeamInput {
  name: string;
  shortName?: string | null;
  sport: string;
  gender: TeamGender;
  ageGroup?: string | null;
  homeVenueId?: string | null;
}

/** PATCH: the sport cannot change. */
export type UpdateTeamInput = Partial<Omit<CreateTeamInput, 'sport'>>;

export interface ListTeamsQuery {
  sport?: string;
  includeArchived?: boolean;
}

// --- players ---------------------------------------------------------------

export const PLAYER_GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'] as const;
export type PlayerGender = (typeof PLAYER_GENDERS)[number];

export interface PlayerView {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  /** YYYY-MM-DD. Always null for members without a lineup-capable role, whatever is stored. */
  dateOfBirth: string | null;
  gender: PlayerGender;
  photoUrl: string | null;
  /** Never named on public pages, whatever the organisation allows. */
  hiddenFromPublic: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A page of a keyset-paged list. `nextCursor` is opaque: pass it back as `cursor`. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type PlayerPage = Page<PlayerView>;

export interface CreatePlayerInput {
  firstName: string;
  lastName: string;
  displayName?: string | null;
  /** YYYY-MM-DD */
  dateOfBirth?: string | null;
  gender: PlayerGender;
}

export type UpdatePlayerInput = Partial<CreatePlayerInput> & { hiddenFromPublic?: boolean };

export interface ListPlayersQuery {
  q?: string;
  cursor?: string;
  limit?: number;
  includeArchived?: boolean;
}

// --- officials -------------------------------------------------------------

/** With contact details: only admins get these. */
export interface OfficialView {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  archivedAt: string | null;
}

/** An empty phone or email is stored as null. */
export interface CreateOfficialInput {
  fullName: string;
  phone?: string | null;
  email?: string | null;
}

/** Only what is given changes. `archived: false` brings an official back. */
export interface UpdateOfficialInput extends Partial<CreateOfficialInput> {
  archived?: boolean;
}

export interface AppointmentInput {
  role: OfficialRole;
  officialId: string;
}

/** `name` as it is now. */
export interface AppointmentView extends AppointmentInput {
  name: string;
}

// --- competitions ----------------------------------------------------------

export interface CompetitionView {
  id: string;
  name: string;
  sport: string;
  /** For matches that get their result from now on: the others keep what they had. */
  refereeMustSign: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCompetitionInput {
  name: string;
  sport: string;
  /** False when left out. */
  refereeMustSign?: boolean;
}

export type UpdateCompetitionInput = Pick<CreateCompetitionInput, 'refereeMustSign'>;

export interface SeasonView {
  id: string;
  competitionId: string;
  name: string;
  /** YYYY-MM-DD */
  startsOn: string;
  endsOn: string;
  /** null when the season uses the sport's default table. */
  tableConfig: TableConfig | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSeasonInput {
  name: string;
  /** YYYY-MM-DD */
  startsOn: string;
  endsOn: string;
}

export interface DivisionView {
  id: string;
  seasonId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDivisionInput {
  name: string;
}

export interface SquadPlayerView {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  gender: PlayerGender;
  photoUrl: string | null;
}

export interface SquadMemberView {
  playerId: string;
  shirtNumber: number | null;
  position: string | null;
  player: SquadPlayerView;
}

export interface SquadView {
  seasonId: string;
  teamId: string;
  members: SquadMemberView[];
}

export interface SquadMemberInput {
  playerId: string;
  shirtNumber?: number | null;
  position?: string | null;
}

// --- fixtures --------------------------------------------------------------

export const FIXTURE_STATUSES = [
  'SCHEDULED',
  'LIVE',
  'COMPLETED',
  'POSTPONED',
  'CANCELLED',
  'ABANDONED',
] as const;
export type FixtureStatus = (typeof FIXTURE_STATUSES)[number];

export interface FixtureView {
  id: string;
  divisionId: string;
  round: number;
  home: { id: string; name: string };
  away: { id: string; name: string };
  venue: { id: string; name: string } | null;
  /** UTC instant (ISO). Show it in the org's `timezone`. */
  kickoffAt: string;
  status: FixtureStatus;
  homeResult: SideResult | null;
  awayResult: SideResult | null;
  resultSource: string | null;
  sport: string;
}

export type FixturePage = Page<FixtureView>;

export interface GenerateFixturesInput {
  doubleRound: boolean;
  /** YYYY-MM-DD, in the org's timezone. */
  firstRoundDate: string;
  daysBetweenRounds: number;
  /** HH:mm, in the org's timezone. */
  kickoffTime: string;
  useHomeVenues: boolean;
}

export interface CreateFixtureInput {
  round: number;
  homeTeamId: string;
  awayTeamId: string;
  /** YYYY-MM-DD, in the org's timezone. */
  kickoffDate: string;
  /** HH:mm, in the org's timezone. */
  kickoffTime: string;
  venueId?: string | null;
}

/** PATCH: omitted = unchanged; `venueId: null` clears the venue. */
export interface UpdateFixtureInput {
  kickoffDate?: string;
  kickoffTime?: string;
  venueId?: string | null;
  status?: FixtureStatus;
}

/**
 * How a match stood in the scoring pack when somebody decided to change it: `state.revision`.
 * When it is no longer so, also because another phone took a side or the clock, the change is
 * refused with `fixtures.changed` (409). Left out, a change goes through whatever happened
 * before it.
 */
export interface ExpectedMatch {
  revision: number;
}

export interface ListFixturesQuery {
  round?: number;
  cursor?: string;
  limit?: number;
}

export interface LineupEntryInput {
  playerId: string;
  starter: boolean;
  shirtNumber?: number | null;
  position?: string | null;
}

export interface LineupView {
  fixtureId: string;
  teamId: string;
  entries: {
    playerId: string;
    starter: boolean;
    shirtNumber: number | null;
    position: string | null;
    player: { id: string; firstName: string; lastName: string; displayName: string | null };
  }[];
}

export interface LogEventInput {
  type: string;
  teamId: string;
  playerId?: string | null;
  secondaryPlayerId?: string | null;
  clockMs: number;
  /** From 1; past the sport's periods is extra time. */
  period?: number | null;
  /** The new position, for an action that changes it. */
  position?: string | null;
}

export interface EventView {
  id: string;
  fixtureId: string;
  seq: number;
  type: string;
  teamId: string;
  playerId: string | null;
  secondaryPlayerId: string | null;
  clockMs: number;
  period: number | null;
  position: string | null;
  /** The scoring phone's id for the event; null when it was logged on the web. */
  clientId: string | null;
  voided: boolean;
  voidedAt: string | null;
  createdAt: string;
}

export interface SetResultInput {
  home: SideResult;
  away: SideResult;
}

// --- standings -------------------------------------------------------------

export interface StandingsRow {
  position: number;
  teamId: string;
  teamName: string;
  /** Keyed by the table's column keys. */
  values: Record<string, number>;
  /** Last 5 outcomes, newest first. */
  form: ('W' | 'D' | 'L')[];
  /** Current run, e.g. `W3`; empty when no matches. */
  streak: string;
}

export interface StandingsTables {
  overall: StandingsRow[];
  home: StandingsRow[];
  away: StandingsRow[];
}

export interface StandingsView {
  /** null until the first snapshot exists. */
  tables: StandingsTables | null;
  computedAt: string | null;
  version: number;
  /** True while the snapshot is behind the division's results; refresh shortly. */
  stale: boolean;
}

export interface AdjustmentInput {
  teamId: string;
  /** A `sum` column of the effective table. */
  column: string;
  delta: number;
  reason: string;
}

export interface AdjustmentView {
  id: string;
  divisionId: string;
  teamId: string;
  column: string;
  delta: number;
  reason: string;
  createdAt: string;
}

// --- public site -----------------------------------------------------------

/** What uploading or removing a logo or crest returns. */
export interface LogoResult {
  logoUrl: string | null;
}

export interface SiteSettingsView {
  published: boolean;
  showPlayers: boolean;
  /** `#rrggbb`, lower case. */
  primaryColor: string | null;
  logoUrl: string | null;
  tagline: string | null;
  /** May contain `\n` line breaks. */
  about: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  xUrl: string | null;
  youtubeUrl: string | null;
}

/** PATCH: omitted = unchanged, null or blank = clear. The logo is set by upload. */
export type UpdateSiteSettingsInput = Partial<Omit<SiteSettingsView, 'logoUrl'>>;

export interface NewsPostView {
  id: string;
  /** Made from the first title, and never changes. */
  slug: string;
  title: string;
  /** Plain text with `\n` line breaks. */
  body: string;
  /** null while the post is a draft. */
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateNewsPostInput {
  /** 1 to 160 characters, one line. */
  title: string;
  /** 1 to 20000 characters. */
  body: string;
}

/** PATCH: omitted = unchanged. */
export type UpdateNewsPostInput = Partial<CreateNewsPostInput> & { published?: boolean };
