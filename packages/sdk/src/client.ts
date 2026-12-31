import {
  ApiError,
  apiBase,
  NETWORK_ERROR,
  qs,
  readJson,
  resolveFetch,
  seg,
  type FetchLike,
} from './http';
import type {
  AcceptInvitationResult,
  AdjustmentInput,
  AdjustmentView,
  AuthResult,
  AppointmentInput,
  AppointmentView,
  CompetitionView,
  CreateCompetitionInput,
  CreateDivisionInput,
  CreateFixtureInput,
  CreateInvitationInput,
  CreateNewsPostInput,
  CreateOfficialInput,
  CreateOrgInput,
  CreatePlayerInput,
  CreateSeasonInput,
  CreateTeamInput,
  CreateVenueInput,
  DivisionView,
  EventView,
  ExpectedMatch,
  FixturePage,
  FixtureView,
  GenerateFixturesInput,
  Invitation,
  LineupEntryInput,
  LineupView,
  ListFixturesQuery,
  ListPlayersQuery,
  ListTeamsQuery,
  LogEventInput,
  LoginInput,
  LogoResult,
  Me,
  Member,
  NewsPostView,
  Org,
  OrgWithRoles,
  PlayerPage,
  PlayerView,
  RegisterInput,
  Role,
  SeasonView,
  SetResultInput,
  SiteSettingsView,
  SportView,
  SquadMemberInput,
  SquadView,
  StandingsView,
  TableConfig,
  TeamView,
  TokenPair,
  OfficialView,
  UpdateCompetitionInput,
  UpdateFixtureInput,
  UpdateNewsPostInput,
  UpdateOfficialInput,
  UpdatePlayerInput,
  UpdateSiteSettingsInput,
  UpdateTeamInput,
  UpdateVenueInput,
  VenueView,
} from './types';

import type {
  ConfirmInput,
  FlagDecisionInput,
  JoinedMatch,
  JoinResult,
  MatchCode,
  MatchCodeStatus,
  MatchFlag,
  RefereeSignInput,
  ScoringFixture,
  ScoringFixturesQuery,
  ScoringPack,
  ScoringState,
  SignInput,
  SyncInput,
  SyncResult,
  WaitingMatches,
} from './scoring';

export { ApiError, type FetchInit, type FetchLike, type FetchResponseLike } from './http';

export type MaybePromise<T> = T | Promise<T>;

export interface ApiClientOptions {
  /** API origin, e.g. `http://localhost:4000`; the `/v1` prefix is added here. */
  baseUrl: string;
  getAccessToken: () => MaybePromise<string | null | undefined>;
  /**
   * Called once after a 401 on an authenticated request. Resolve the new access
   * token, or null when the session can't be refreshed. Calls are single-flight
   * per client: concurrent 401s for the same token share one refresh.
   * Throwing an `ApiError` (e.g. the API is unreachable) surfaces that error
   * instead of the 401; any other throw counts as "can't refresh". A rejected
   * refresh is not remembered, so a later 401 may try again.
   */
  onRefresh?: () => Promise<string | null | undefined>;
  fetch?: FetchLike;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** A body sent as it is, instead of `body` as JSON. */
  raw?: { bytes: Uint8Array; contentType: string };
  /** Send the bearer token and refresh on 401. False for credential endpoints. */
  authed?: boolean;
}

export function createApiClient(options: ApiClientOptions) {
  const base = apiBase(options.baseUrl);
  const doFetch = resolveFetch(options.fetch);

  /** The in-flight (or settled) refresh for the access token that was rejected. */
  let refresh: { rejected: string | null; result: Promise<string | null> } | null = null;

  function refreshFor(rejected: string | null): Promise<string | null> {
    if (refresh && refresh.rejected === rejected) return refresh.result;
    const onRefresh = options.onRefresh;
    const result = onRefresh
      ? Promise.resolve()
          .then(() => onRefresh())
          .then(
            (t) => t ?? null,
            (err: unknown) => {
              if (err instanceof ApiError) throw err;
              return null;
            },
          )
      : Promise.resolve(null);
    const entry = { rejected, result };
    refresh = entry;
    result.catch(() => {
      if (refresh === entry) refresh = null;
    });
    return result;
  }

  async function send(path: string, opts: RequestOptions, token: string | null) {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.raw) headers['content-type'] = opts.raw.contentType;
    if (opts.authed && token) headers.authorization = `Bearer ${token}`;
    try {
      return await doFetch(base + path, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.raw?.bytes ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
        cache: 'no-store',
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR);
    }
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const authed = opts.authed ?? true;
    const token = authed ? ((await options.getAccessToken()) ?? null) : null;
    let res = await send(path, { ...opts, authed }, token);

    if (res.status === 401 && authed && options.onRefresh) {
      const fresh = await refreshFor(token);
      if (fresh) res = await send(path, { ...opts, authed }, fresh);
    }

    return readJson<T>(res);
  }

  const conditions = (expected?: ExpectedMatch) =>
    qs(expected && { ifRevision: expected.revision });

  const org = (orgId: string) => `/orgs/${seg(orgId)}`;

  const putLogo = (path: string, bytes: Uint8Array, contentType: string) =>
    request<LogoResult>(path, { method: 'PUT', raw: { bytes, contentType } });
  const deleteLogo = (path: string) => request<LogoResult>(path, { method: 'DELETE' });

  return {
    auth: {
      register: (input: RegisterInput) =>
        request<AuthResult>('/auth/register', { method: 'POST', body: input, authed: false }),
      login: (input: LoginInput) =>
        request<AuthResult>('/auth/login', { method: 'POST', body: input, authed: false }),
      refresh: (refreshToken: string) =>
        request<TokenPair>('/auth/refresh', {
          method: 'POST',
          body: { refreshToken },
          authed: false,
        }),
      logout: (refreshToken: string) =>
        request<void>('/auth/logout', { method: 'POST', body: { refreshToken }, authed: false }),
      me: () => request<Me>('/me'),
    },
    orgs: {
      list: () => request<OrgWithRoles[]>('/orgs'),
      get: (orgId: string) => request<Org>(`/orgs/${seg(orgId)}`),
      create: (input: CreateOrgInput) => request<Org>('/orgs', { method: 'POST', body: input }),
      invite: (orgId: string, input: CreateInvitationInput) =>
        request<Invitation>(`/orgs/${seg(orgId)}/invitations`, { method: 'POST', body: input }),
      members: (orgId: string) => request<Member[]>(`${org(orgId)}/members`),
      /** Replaces the teams the member is linked to. */
      setMemberTeams: (orgId: string, userId: string, teamIds: string[]) =>
        request<Member>(`${org(orgId)}/members/${seg(userId)}/teams`, {
          method: 'PUT',
          body: { teamIds },
        }),
      removeMemberRole: (orgId: string, userId: string, role: Role) =>
        request<void>(`${org(orgId)}/members/${seg(userId)}/roles/${role}`, { method: 'DELETE' }),
      acceptInvite: (token: string) =>
        request<AcceptInvitationResult>(`/invitations/${seg(token)}/accept`, { method: 'POST' }),
    },
    site: {
      get: (orgId: string) => request<SiteSettingsView>(`${org(orgId)}/site`),
      update: (orgId: string, input: UpdateSiteSettingsInput) =>
        request<SiteSettingsView>(`${org(orgId)}/site`, { method: 'PATCH', body: input }),
      /** `bytes` is a PNG, JPEG or WebP of at most 2 MB. */
      setLogo: (orgId: string, bytes: Uint8Array, contentType: string) =>
        putLogo(`${org(orgId)}/site/logo`, bytes, contentType),
      removeLogo: (orgId: string) => deleteLogo(`${org(orgId)}/site/logo`),
    },
    news: {
      /** The 100 newest posts, drafts included. */
      list: (orgId: string) => request<NewsPostView[]>(`${org(orgId)}/news`),
      get: (orgId: string, postId: string) =>
        request<NewsPostView>(`${org(orgId)}/news/${seg(postId)}`),
      create: (orgId: string, input: CreateNewsPostInput) =>
        request<NewsPostView>(`${org(orgId)}/news`, { method: 'POST', body: input }),
      update: (orgId: string, postId: string, input: UpdateNewsPostInput) =>
        request<NewsPostView>(`${org(orgId)}/news/${seg(postId)}`, {
          method: 'PATCH',
          body: input,
        }),
      /** 204: resolves with nothing. */
      remove: (orgId: string, postId: string) =>
        request<void>(`${org(orgId)}/news/${seg(postId)}`, { method: 'DELETE' }),
    },
    sports: {
      list: () => request<SportView[]>('/sports'),
    },
    venues: {
      list: (orgId: string) => request<VenueView[]>(`${org(orgId)}/venues`),
      create: (orgId: string, input: CreateVenueInput) =>
        request<VenueView>(`${org(orgId)}/venues`, { method: 'POST', body: input }),
      update: (orgId: string, venueId: string, input: UpdateVenueInput) =>
        request<VenueView>(`${org(orgId)}/venues/${seg(venueId)}`, {
          method: 'PATCH',
          body: input,
        }),
      /** 204: resolves with nothing. `venues.inUse` (409) while a team or fixture uses it. */
      remove: (orgId: string, venueId: string) =>
        request<void>(`${org(orgId)}/venues/${seg(venueId)}`, { method: 'DELETE' }),
    },
    teams: {
      list: (orgId: string, query?: ListTeamsQuery) =>
        request<TeamView[]>(`${org(orgId)}/teams${qs(query)}`),
      get: (orgId: string, teamId: string) =>
        request<TeamView>(`${org(orgId)}/teams/${seg(teamId)}`),
      create: (orgId: string, input: CreateTeamInput) =>
        request<TeamView>(`${org(orgId)}/teams`, { method: 'POST', body: input }),
      update: (orgId: string, teamId: string, input: UpdateTeamInput) =>
        request<TeamView>(`${org(orgId)}/teams/${seg(teamId)}`, { method: 'PATCH', body: input }),
      archive: (orgId: string, teamId: string) =>
        request<TeamView>(`${org(orgId)}/teams/${seg(teamId)}/archive`, { method: 'POST' }),
      setLogo: (orgId: string, teamId: string, bytes: Uint8Array, contentType: string) =>
        putLogo(`${org(orgId)}/teams/${seg(teamId)}/logo`, bytes, contentType),
      removeLogo: (orgId: string, teamId: string) =>
        deleteLogo(`${org(orgId)}/teams/${seg(teamId)}/logo`),
    },
    players: {
      list: (orgId: string, query?: ListPlayersQuery) =>
        request<PlayerPage>(`${org(orgId)}/players${qs(query)}`),
      get: (orgId: string, playerId: string) =>
        request<PlayerView>(`${org(orgId)}/players/${seg(playerId)}`),
      create: (orgId: string, input: CreatePlayerInput) =>
        request<PlayerView>(`${org(orgId)}/players`, { method: 'POST', body: input }),
      update: (orgId: string, playerId: string, input: UpdatePlayerInput) =>
        request<PlayerView>(`${org(orgId)}/players/${seg(playerId)}`, {
          method: 'PATCH',
          body: input,
        }),
      archive: (orgId: string, playerId: string) =>
        request<PlayerView>(`${org(orgId)}/players/${seg(playerId)}/archive`, { method: 'POST' }),
    },
    /** For admins: referees and other match officials, with their contact details. */
    officials: {
      /** By name. Archived ones only when asked for, and last. */
      list: (orgId: string, query?: { includeArchived?: boolean }) =>
        request<OfficialView[]>(`${org(orgId)}/officials${qs(query)}`),
      create: (orgId: string, input: CreateOfficialInput) =>
        request<OfficialView>(`${org(orgId)}/officials`, { method: 'POST', body: input }),
      update: (orgId: string, officialId: string, input: UpdateOfficialInput) =>
        request<OfficialView>(`${org(orgId)}/officials/${seg(officialId)}`, {
          method: 'PATCH',
          body: input,
        }),
      /** Who has which role in a match, the referee first. For every member. */
      ofFixture: (orgId: string, fixtureId: string) =>
        request<AppointmentView[]>(`${org(orgId)}/fixtures/${seg(fixtureId)}/officials`),
      /** Replaces all of them. */
      appoint: (orgId: string, fixtureId: string, input: AppointmentInput[]) =>
        request<AppointmentView[]>(`${org(orgId)}/fixtures/${seg(fixtureId)}/officials`, {
          method: 'PUT',
          body: input,
        }),
    },
    competitions: {
      list: (orgId: string) => request<CompetitionView[]>(`${org(orgId)}/competitions`),
      get: (orgId: string, competitionId: string) =>
        request<CompetitionView>(`${org(orgId)}/competitions/${seg(competitionId)}`),
      create: (orgId: string, input: CreateCompetitionInput) =>
        request<CompetitionView>(`${org(orgId)}/competitions`, { method: 'POST', body: input }),
      update: (orgId: string, competitionId: string, input: UpdateCompetitionInput) =>
        request<CompetitionView>(`${org(orgId)}/competitions/${seg(competitionId)}`, {
          method: 'PATCH',
          body: input,
        }),
      seasons: (orgId: string, competitionId: string) =>
        request<SeasonView[]>(`${org(orgId)}/competitions/${seg(competitionId)}/seasons`),
      createSeason: (orgId: string, competitionId: string, input: CreateSeasonInput) =>
        request<SeasonView>(`${org(orgId)}/competitions/${seg(competitionId)}/seasons`, {
          method: 'POST',
          body: input,
        }),
      getSeason: (orgId: string, seasonId: string) =>
        request<SeasonView>(`${org(orgId)}/seasons/${seg(seasonId)}`),
      /** `null` resets the season to the sport's default table. `equations.invalid` carries details. */
      setTableConfig: (orgId: string, seasonId: string, config: TableConfig | null) =>
        request<SeasonView>(`${org(orgId)}/seasons/${seg(seasonId)}/table-config`, {
          method: 'PUT',
          body: { config },
        }),
      divisions: (orgId: string, seasonId: string) =>
        request<DivisionView[]>(`${org(orgId)}/seasons/${seg(seasonId)}/divisions`),
      createDivision: (orgId: string, seasonId: string, input: CreateDivisionInput) =>
        request<DivisionView>(`${org(orgId)}/seasons/${seg(seasonId)}/divisions`, {
          method: 'POST',
          body: input,
        }),
      getDivision: (orgId: string, divisionId: string) =>
        request<DivisionView>(`${org(orgId)}/divisions/${seg(divisionId)}`),
      entries: (orgId: string, divisionId: string) =>
        request<TeamView[]>(`${org(orgId)}/divisions/${seg(divisionId)}/teams`),
      /** Replaces the division's teams. */
      setEntries: (orgId: string, divisionId: string, teamIds: string[]) =>
        request<TeamView[]>(`${org(orgId)}/divisions/${seg(divisionId)}/teams`, {
          method: 'PUT',
          body: { teamIds },
        }),
      squad: (orgId: string, seasonId: string, teamId: string) =>
        request<SquadView>(`${org(orgId)}/seasons/${seg(seasonId)}/teams/${seg(teamId)}/squad`),
      /** Replaces the squad. */
      setSquad: (orgId: string, seasonId: string, teamId: string, members: SquadMemberInput[]) =>
        request<SquadView>(`${org(orgId)}/seasons/${seg(seasonId)}/teams/${seg(teamId)}/squad`, {
          method: 'PUT',
          body: { members },
        }),
    },
    fixtures: {
      generate: (orgId: string, divisionId: string, input: GenerateFixturesInput) =>
        request<FixtureView[]>(`${org(orgId)}/divisions/${seg(divisionId)}/fixtures/generate`, {
          method: 'POST',
          body: input,
        }),
      create: (orgId: string, divisionId: string, input: CreateFixtureInput) =>
        request<FixtureView>(`${org(orgId)}/divisions/${seg(divisionId)}/fixtures`, {
          method: 'POST',
          body: input,
        }),
      list: (orgId: string, divisionId: string, query?: ListFixturesQuery) =>
        request<FixturePage>(`${org(orgId)}/divisions/${seg(divisionId)}/fixtures${qs(query)}`),
      /**
       * Deletes every fixture of the division, with their lineups. `fixtures.haveResults`
       * (409) once any of them has a result or a match event.
       */
      removeAll: (orgId: string, divisionId: string) =>
        request<{ deleted: number }>(`${org(orgId)}/divisions/${seg(divisionId)}/fixtures`, {
          method: 'DELETE',
        }),
      get: (orgId: string, fixtureId: string) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}`),
      update: (
        orgId: string,
        fixtureId: string,
        input: UpdateFixtureInput,
        expected?: ExpectedMatch,
      ) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}${conditions(expected)}`, {
          method: 'PATCH',
          body: input,
        }),
      lineups: (orgId: string, fixtureId: string, teamId: string) =>
        request<LineupView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/lineups/${seg(teamId)}`),
      /** Replaces the team's lineup. */
      setLineup: (orgId: string, fixtureId: string, teamId: string, entries: LineupEntryInput[]) =>
        request<LineupView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/lineups/${seg(teamId)}`, {
          method: 'PUT',
          body: { entries },
        }),
      events: (orgId: string, fixtureId: string) =>
        request<EventView[]>(`${org(orgId)}/fixtures/${seg(fixtureId)}/events`),
      addEvent: (orgId: string, fixtureId: string, input: LogEventInput) =>
        request<EventView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/events`, {
          method: 'POST',
          body: input,
        }),
      voidEvent: (orgId: string, fixtureId: string, eventId: string) =>
        request<EventView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/events/${seg(eventId)}/void`, {
          method: 'POST',
        }),
      setResult: (
        orgId: string,
        fixtureId: string,
        input: SetResultInput,
        expected?: ExpectedMatch,
      ) =>
        request<FixtureView>(
          `${org(orgId)}/fixtures/${seg(fixtureId)}/result${conditions(expected)}`,
          {
            method: 'PUT',
            body: input,
          },
        ),
      resultFromEvents: (orgId: string, fixtureId: string, expected?: ExpectedMatch) =>
        request<FixtureView>(
          `${org(orgId)}/fixtures/${seg(fixtureId)}/result/from-events${conditions(expected)}`,
          {
            method: 'POST',
          },
        ),
      clearResult: (orgId: string, fixtureId: string, expected?: ExpectedMatch) =>
        request<FixtureView>(
          `${org(orgId)}/fixtures/${seg(fixtureId)}/result${conditions(expected)}`,
          {
            method: 'DELETE',
          },
        ),
    },
    scoring: {
      /** The fixtures a scorer may choose from, in kickoff order. */
      fixtures: (orgId: string, query?: ScoringFixturesQuery) =>
        request<ScoringFixture[]>(`${org(orgId)}/scoring/fixtures${qs(query)}`),
      pack: (orgId: string, fixtureId: string) =>
        request<ScoringPack>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}`),
      /** `state` is null while the match is still at `revision`. */
      state: (orgId: string, fixtureId: string, revision?: number) =>
        request<{ state: ScoringState | null }>(
          `${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/state${qs({ revision })}`,
        ),
      /**
       * Applies each operation exactly once, so after any failure the same batch can be
       * sent again. An operation for what another phone has is answered `taken`; the others
       * of the batch go on.
       */
      sync: (orgId: string, fixtureId: string, input: SyncInput) =>
        request<SyncResult>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/sync`, {
          method: 'POST',
          body: input,
        }),
      /** For admins. It is final: 409 `scoring.flagDecided` for a flag that is not open. */
      decideFlag: (orgId: string, fixtureId: string, flagId: string, input: FlagDecisionInput) =>
        request<MatchFlag>(
          `${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/flags/${seg(flagId)}/decision`,
          { method: 'POST', body: input },
        ),
      /**
       * Signs for a team that the user is linked to, and gives the state from then on. 409:
       * `scoring.recordChanged` when the match is no longer the one with this hash,
       * `scoring.flagsOpen`, `scoring.notDone`, `scoring.refereeFirst`, or `scoring.sameSigner`
       * for whoever signed for the other team. Do not repeat it unasked: `state` tells whether
       * the signature is there.
       */
      sign: (orgId: string, fixtureId: string, input: SignInput) =>
        request<ScoringState>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/sign`, {
          method: 'POST',
          body: input,
        }),
      /**
       * The referee's name, typed on a phone that records a match of two teams. It is part of
       * the match from then on, so the teams sign (again) after it. The same errors as `sign`,
       * of those that fit. The same request again changes nothing.
       */
      refereeSign: (orgId: string, fixtureId: string, input: RefereeSignInput) =>
        request<ScoringState>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/referee-sign`, {
          method: 'POST',
          body: input,
        }),
      /** For admins: confirms the result in place of the teams. The same errors, without `notDone`
       * and `refereeFirst`. Also in place of a referee who must sign a match of one phone. */
      confirm: (orgId: string, fixtureId: string, input: ConfirmInput) =>
        request<ScoringState>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/confirm`, {
          method: 'POST',
          body: input,
        }),
      /** For admins, and for team managers with a team in the match: those teams only. */
      codes: (orgId: string, fixtureId: string) =>
        request<MatchCodeStatus[]>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/codes`),
      /**
       * Takes the place of the team's earlier code; whoever has joined stays in. 409
       * `scoring.codeTooLate` from 24 hours after the kickoff.
       */
      createCode: (orgId: string, fixtureId: string, teamId: string) =>
        request<MatchCode>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/codes`, {
          method: 'POST',
          body: { teamId },
        }),
      /** Ends the code, and the access of everybody who joined for the team. */
      cancelCode: (orgId: string, fixtureId: string, teamId: string) =>
        request<void>(`${org(orgId)}/scoring/fixtures/${seg(fixtureId)}/codes/${seg(teamId)}`, {
          method: 'DELETE',
        }),
      /**
       * Joins the match of a code, as typed. 404 `scoring.badCode` whatever is wrong with it, 409
       * `scoring.otherTeam` for somebody of the other team, 429 after ten attempts in a minute.
       */
      join: (code: string) =>
        request<JoinResult>('/scoring/join', { method: 'POST', body: { code } }),
      /** The matches that the user has joined with a code, of every organisation. */
      joined: () => request<JoinedMatch[]>('/scoring/joined'),
      /** For admins: the matches whose result nobody has confirmed. */
      waiting: (orgId: string) => request<WaitingMatches>(`${org(orgId)}/scoring/waiting`),
    },
    standings: {
      get: (orgId: string, divisionId: string) =>
        request<StandingsView>(`${org(orgId)}/divisions/${seg(divisionId)}/standings`),
      adjustments: (orgId: string, divisionId: string) =>
        request<AdjustmentView[]>(`${org(orgId)}/divisions/${seg(divisionId)}/adjustments`),
      addAdjustment: (orgId: string, divisionId: string, input: AdjustmentInput) =>
        request<AdjustmentView>(`${org(orgId)}/divisions/${seg(divisionId)}/adjustments`, {
          method: 'POST',
          body: input,
        }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
