import type {
  AcceptInvitationResult,
  AdjustmentInput,
  AdjustmentView,
  AuthResult,
  CompetitionView,
  CreateCompetitionInput,
  CreateDivisionInput,
  CreateFixtureInput,
  CreateInvitationInput,
  CreateOrgInput,
  CreatePlayerInput,
  CreateSeasonInput,
  CreateTeamInput,
  CreateVenueInput,
  DivisionView,
  EventView,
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
  Org,
  OrgWithRoles,
  PlayerPage,
  PlayerView,
  RegisterInput,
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
  UpdateFixtureInput,
  UpdatePlayerInput,
  UpdateSiteSettingsInput,
  UpdateTeamInput,
  UpdateVenueInput,
  VenueView,
} from './types';

/** Minimal fetch surface the client needs (keeps the package free of DOM typings). */
export interface FetchResponseLike {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  cache?: 'no-store';
}
export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

/**
 * A failed API call. `message` is an i18n key (e.g. `auth.invalidCredentials`).
 * `details` holds what came with it: the validation messages of a 400, or the
 * extra fields of a keyed error (`equations.invalid` adds `column`, `position`
 * and `code`). It is never set on a 5xx.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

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

const NETWORK_ERROR = 'errors.network';
const UNKNOWN_ERROR = 'errors.unknown';
const VALIDATION_ERROR = 'errors.validation';

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Shape of an i18n key such as `orgs.slugTaken`: lowercase namespace, dot-separated words. */
const I18N_KEY = /^[a-z]+(\.[A-Za-z]+)+$/;

/** Fields of an error body besides the framework's own (`message`, `statusCode`, `error`). */
function extraFields(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'message' && key !== 'statusCode' && key !== 'error') extra[key] = value;
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/**
 * Only i18n keys from a 4xx reach callers as `message`. Server errors (5xx)
 * and raw framework messages ("Internal server error", "Cannot POST /x")
 * become generic keys, so they are never shown to users verbatim.
 */
function toApiError(status: number, body: unknown): ApiError {
  if (status >= 500) return new ApiError(status, UNKNOWN_ERROR);
  const message = (body as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string' && I18N_KEY.test(message)) {
    return new ApiError(status, message, extraFields(body));
  }
  if (Array.isArray(message)) return new ApiError(status, VALIDATION_ERROR, message);
  if (typeof message === 'string' && message.length > 0) {
    return new ApiError(status, VALIDATION_ERROR);
  }
  return new ApiError(status, UNKNOWN_ERROR);
}

export function createApiClient(options: ApiClientOptions) {
  const base = options.baseUrl.replace(/\/+$/, '') + '/v1';
  const doFetch: FetchLike | undefined =
    options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);
  if (!doFetch) throw new Error('No fetch implementation available');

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
      return await doFetch!(base + path, {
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

    let text: string;
    try {
      text = await res.text();
    } catch {
      // Connection dropped while reading the body.
      throw new ApiError(0, NETWORK_ERROR);
    }
    const body = parseBody(text);
    if (!res.ok) throw toApiError(res.status, body);
    return body as T;
  }

  const seg = encodeURIComponent;
  /** `?a=1&b=2` from the defined values (order kept), or '' when there are none. */
  const qs = (params: object = {}): string => {
    const parts = Object.entries(params as Record<string, string | number | boolean | undefined>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${seg(k)}=${seg(String(v))}`);
    return parts.length > 0 ? `?${parts.join('&')}` : '';
  };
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
    competitions: {
      list: (orgId: string) => request<CompetitionView[]>(`${org(orgId)}/competitions`),
      get: (orgId: string, competitionId: string) =>
        request<CompetitionView>(`${org(orgId)}/competitions/${seg(competitionId)}`),
      create: (orgId: string, input: CreateCompetitionInput) =>
        request<CompetitionView>(`${org(orgId)}/competitions`, { method: 'POST', body: input }),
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
      update: (orgId: string, fixtureId: string, input: UpdateFixtureInput) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}`, {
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
      setResult: (orgId: string, fixtureId: string, input: SetResultInput) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/result`, {
          method: 'PUT',
          body: input,
        }),
      resultFromEvents: (orgId: string, fixtureId: string) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/result/from-events`, {
          method: 'POST',
        }),
      clearResult: (orgId: string, fixtureId: string) =>
        request<FixtureView>(`${org(orgId)}/fixtures/${seg(fixtureId)}/result`, {
          method: 'DELETE',
        }),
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
