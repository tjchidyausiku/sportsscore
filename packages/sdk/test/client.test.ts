import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createApiClient,
  type FetchLike,
  type FetchResponseLike,
  type ScoringOp,
} from '../src';

function res(status: number, body?: unknown): FetchResponseLike {
  const text = body === undefined ? '' : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text };
}

const ME = { id: 'u1', email: 'a@b.co', displayName: 'Taka', locale: 'en', memberships: [] };

const FINISH: ScoringOp = { opId: '3f0c', at: 1, kind: 'finish' };

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
};

function mockFetch(handler: (call: Call) => FetchResponseLike | Promise<FetchResponseLike>) {
  const calls: Call[] = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    return handler(call);
  });
  return { fetch, calls };
}

describe('createApiClient', () => {
  it('sends the bearer token and parses JSON', async () => {
    const { fetch, calls } = mockFetch(() => res(200, ME));
    const api = createApiClient({ baseUrl: 'http://api.test/', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(calls[0]?.url).toBe('http://api.test/v1/me');
    expect(calls[0]?.headers.authorization).toBe('Bearer A1');
  });

  it('posts JSON bodies to the right endpoints', async () => {
    const { fetch, calls } = mockFetch(() => res(201, { id: 'o1' }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.orgs.create({
      type: 'LEAGUE',
      name: 'Harare Premier',
      slug: 'hp',
      countryCode: 'ZW',
    });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('http://api.test/v1/orgs');
    expect(calls[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(String(calls[0]?.body))).toEqual({
      type: 'LEAGUE',
      name: 'Harare Premier',
      slug: 'hp',
      countryCode: 'ZW',
    });
  });

  it('reads members, links their teams and takes a role away', async () => {
    const { fetch, calls } = mockFetch((c) => (c.method === 'DELETE' ? res(204) : res(200, [])));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.orgs.members('o1');
    await api.orgs.setMemberTeams('o1', 'u/1', ['t1']);
    await api.orgs.removeMemberRole('o1', 'u1', 'TEAM_SCORER');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://api.test/v1/orgs/o1/members',
      'PUT http://api.test/v1/orgs/o1/members/u%2F1/teams',
      'DELETE http://api.test/v1/orgs/o1/members/u1/roles/TEAM_SCORER',
    ]);
    expect(JSON.parse(String(calls[1]?.body))).toEqual({ teamIds: ['t1'] });
  });

  it('reads and patches site settings', async () => {
    const { fetch, calls } = mockFetch(() => res(200, { published: false }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.site.get('o/1');
    await api.site.update('o1', { published: true, tagline: null });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://api.test/v1/orgs/o%2F1/site',
      'PATCH http://api.test/v1/orgs/o1/site',
    ]);
    expect(JSON.parse(String(calls[1]?.body))).toEqual({ published: true, tagline: null });
  });

  it('sends logos as raw bytes with their own content type', async () => {
    const { fetch, calls } = mockFetch(() => res(200, { logoUrl: null }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    const bytes = new Uint8Array([137, 80, 78, 71]);
    await api.site.setLogo('o1', bytes, 'image/png');
    await api.teams.setLogo('o1', 't/1', bytes, 'image/webp');
    await api.site.removeLogo('o1');
    await api.teams.removeLogo('o1', 't1');
    expect(calls.map((c) => `${c.method} ${c.url} ${c.headers['content-type'] ?? '-'}`)).toEqual([
      'PUT http://api.test/v1/orgs/o1/site/logo image/png',
      'PUT http://api.test/v1/orgs/o1/teams/t%2F1/logo image/webp',
      'DELETE http://api.test/v1/orgs/o1/site/logo -',
      'DELETE http://api.test/v1/orgs/o1/teams/t1/logo -',
    ]);
    expect(calls[0]?.body).toBe(bytes);
    expect(calls[1]?.body).toBe(bytes);
    expect(calls.every((c) => c.headers.authorization === 'Bearer A1')).toBe(true);
  });

  it('resends the same bytes after refreshing the session', async () => {
    const { fetch, calls } = mockFetch((c) =>
      c.headers.authorization === 'Bearer A2' ? res(200, { logoUrl: null }) : res(401),
    );
    const api = createApiClient({
      baseUrl: 'http://api.test',
      getAccessToken: () => 'A1',
      onRefresh: async () => 'A2',
      fetch,
    });
    const bytes = new Uint8Array([1, 2, 3]);
    await api.site.setLogo('o1', bytes, 'image/png');
    expect(calls.map((c) => c.body)).toEqual([bytes, bytes]);
  });

  it('url-encodes path params', async () => {
    const { fetch, calls } = mockFetch(() => res(200, { organisationId: 'o', role: 'FAN' }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.orgs.acceptInvite('a/b?c');
    expect(calls[0]?.url).toBe('http://api.test/v1/invitations/a%2Fb%3Fc/accept');
  });

  it('returns undefined for 204 responses', async () => {
    const { fetch } = mockFetch(() => res(204));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => null, fetch });
    await expect(api.auth.logout('R1')).resolves.toBeUndefined();
  });

  it('maps error responses to a typed ApiError', async () => {
    const { fetch } = mockFetch(() => res(409, { message: 'orgs.slugTaken', statusCode: 409 }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    const err = await api.orgs.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, message: 'orgs.slugTaken' });
  });

  it('maps validation arrays and unparseable bodies to generic keys', async () => {
    const { fetch } = mockFetch((c) =>
      c.url.endsWith('/orgs')
        ? res(400, { message: ['slug must be a string'], error: 'Bad Request' })
        : { status: 502, ok: false, text: async () => '<html>' },
    );
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await expect(api.orgs.list()).rejects.toMatchObject({
      status: 400,
      message: 'errors.validation',
    });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 502, message: 'errors.unknown' });
  });

  describe('error message mapping (never leak raw server messages)', () => {
    async function errorFor(status: number, body: unknown) {
      const { fetch } = mockFetch(() => res(status, body));
      const api = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 'A1', fetch });
      return api.orgs.list().catch((e: unknown) => e as ApiError);
    }

    it('maps any 5xx to errors.unknown, even with an i18n-shaped message', async () => {
      await expect(
        errorFor(500, { statusCode: 500, message: 'Internal server error' }),
      ).resolves.toMatchObject({ status: 500, message: 'errors.unknown' });
      await expect(errorFor(502, { message: 'orgs.inviteEmailFailed' })).resolves.toMatchObject({
        status: 502,
        message: 'errors.unknown',
      });
      await expect(errorFor(503, { message: ['x must be y'] })).resolves.toMatchObject({
        status: 503,
        message: 'errors.unknown',
      });
    });

    it('maps raw (non-key) 4xx messages to errors.validation', async () => {
      for (const message of [
        'Cannot POST /v1/nope',
        'Unexpected token } in JSON at position 3',
        'Forbidden resource',
        'orgs',
        'orgs.',
        'Orgs.slugTaken',
        'orgs.slug taken',
        'orgs.slug-taken',
      ]) {
        await expect(errorFor(400, { statusCode: 400, message })).resolves.toMatchObject({
          status: 400,
          message: 'errors.validation',
        });
      }
    });

    it('passes i18n-key-shaped 4xx messages through', async () => {
      for (const message of ['orgs.slugTaken', 'orgs.invite.subject', 'invitations.notFound']) {
        await expect(errorFor(409, { message })).resolves.toMatchObject({ status: 409, message });
      }
    });
  });

  it('maps network failures to status 0', async () => {
    const fetch = vi.fn<FetchLike>(async () => {
      throw new TypeError('fetch failed');
    });
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
  });

  it('on 401 refreshes once and retries once with the new token', async () => {
    const { fetch, calls } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, ME)
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://api.test',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.headers.authorization)).toEqual(['Bearer OLD', 'Bearer NEW']);
  });

  it('does not loop when the retried request is still 401', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.unauthorized' }));
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://api.test',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).rejects.toMatchObject({
      status: 401,
      message: 'auth.unauthorized',
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry when refresh fails (returns null or throws)', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.unauthorized' }));
    const failNull = vi.fn(async () => null);
    const api1 = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh: failNull,
      fetch,
    });
    await expect(api1.auth.me()).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);

    const failThrow = vi.fn(async () => {
      throw new Error('boom');
    });
    const api2 = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh: failThrow,
      fetch,
    });
    await expect(api2.auth.me()).rejects.toMatchObject({
      status: 401,
      message: 'auth.unauthorized',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(failThrow).toHaveBeenCalledTimes(1);
  });

  it('single-flights refresh: two parallel 401s trigger one refresh', async () => {
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, [])
        : res(401, { message: 'auth.unauthorized' }),
    );
    let release!: (t: string) => void;
    const onRefresh = vi.fn(() => new Promise<string>((r) => (release = r)));
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    const both = Promise.all([api.orgs.list(), api.auth.me()]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    release('NEW');
    await expect(both).resolves.toEqual([[], []]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('a late 401 for an already-refreshed token reuses the refresh result', async () => {
    let current = 'OLD';
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, [])
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => current,
      onRefresh,
      fetch,
    });
    await api.orgs.list();
    // A second call that still sends the stale token after the refresh finished.
    await api.orgs.list();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    current = 'NEW';
    await api.orgs.list();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('never refreshes for credential endpoints (a 401 from login is a real error)', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.invalidCredentials' }));
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({
      status: 401,
      message: 'auth.invalidCredentials',
    });
    await expect(api.auth.refresh('R1')).rejects.toMatchObject({ status: 401 });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0]?.[1].headers.authorization).toBeUndefined();
  });
  it('maps a failure while reading the response body to errors.network', async () => {
    const fetch = vi.fn<FetchLike>(async () => ({
      status: 200,
      ok: true,
      text: async () => {
        throw new TypeError('terminated');
      },
    }));
    const api = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
  });

  it('surfaces an ApiError thrown by onRefresh instead of the 401, and does not cache it', async () => {
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, ME)
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ApiError(0, 'errors.network'))
      .mockResolvedValueOnce('NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
    // The failed refresh is not remembered: the next 401 refreshes again.
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});

describe('resource groups', () => {
  function setup(status = 200, body?: unknown) {
    const { fetch, calls } = mockFetch(() => res(status, body));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    return { api, calls };
  }
  const base = 'http://api.test/v1/orgs/o1';

  it('players.list sends q and limit as a query and types a paged response', async () => {
    const page = { items: [], nextCursor: null };
    const { api, calls } = setup(200, page);
    const result = await api.players.list('o1', { q: 'mo', limit: 2 });
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toBe(`${base}/players?q=mo&limit=2`);
    // Compile-time: the page has `items` and a nullable string `nextCursor`.
    const cursor: string | null = result.nextCursor;
    expect(cursor).toBeNull();
    expect(result.items).toEqual([]);
  });

  it('omits the query string when there is nothing to send', async () => {
    const { api, calls } = setup(200, { items: [], nextCursor: null });
    await api.players.list('o1');
    await api.players.list('o1', { q: undefined, cursor: undefined });
    expect(calls.map((c) => c.url)).toEqual([`${base}/players`, `${base}/players`]);
  });

  it('url-encodes path ids and query values (cursors are opaque)', async () => {
    const { api, calls } = setup(200, { items: [], nextCursor: null });
    await api.players.list('o/1', { q: 'a&b=c d', cursor: 'x/y?z#', includeArchived: true });
    await api.players.get('o1', '../x');
    await api.fixtures.list('o1', 'd 1', { round: 2, cursor: 'a+b/c', limit: 10 });
    expect(calls.map((c) => c.url)).toEqual([
      'http://api.test/v1/orgs/o%2F1/players?q=a%26b%3Dc%20d&cursor=x%2Fy%3Fz%23&includeArchived=true',
      `${base}/players/..%2Fx`,
      `${base}/divisions/d%201/fixtures?round=2&cursor=a%2Bb%2Fc&limit=10`,
    ]);
  });

  it('maps every route to its method, path and body', async () => {
    const { api, calls } = setup(200);
    const table: [string, () => Promise<unknown>, string, string, unknown?][] = [
      ['sports.list', () => api.sports.list(), 'GET', 'http://api.test/v1/sports'],
      ['venues.list', () => api.venues.list('o1'), 'GET', `${base}/venues`],
      [
        'venues.create',
        () => api.venues.create('o1', { name: 'Rufaro', capacity: 100 }),
        'POST',
        `${base}/venues`,
        { name: 'Rufaro', capacity: 100 },
      ],
      [
        'venues.update',
        () => api.venues.update('o1', 'v1', { address: null }),
        'PATCH',
        `${base}/venues/v1`,
        { address: null },
      ],
      ['venues.remove', () => api.venues.remove('o1', 'v1'), 'DELETE', `${base}/venues/v1`],
      [
        'teams.list',
        () => api.teams.list('o1', { sport: 'football', includeArchived: false }),
        'GET',
        `${base}/teams?sport=football&includeArchived=false`,
      ],
      ['teams.get', () => api.teams.get('o1', 't1'), 'GET', `${base}/teams/t1`],
      [
        'teams.create',
        () => api.teams.create('o1', { name: 'A', sport: 'football', gender: 'MEN' }),
        'POST',
        `${base}/teams`,
        { name: 'A', sport: 'football', gender: 'MEN' },
      ],
      [
        'teams.update',
        () => api.teams.update('o1', 't1', { homeVenueId: null }),
        'PATCH',
        `${base}/teams/t1`,
        { homeVenueId: null },
      ],
      ['teams.archive', () => api.teams.archive('o1', 't1'), 'POST', `${base}/teams/t1/archive`],
      ['players.get', () => api.players.get('o1', 'p1'), 'GET', `${base}/players/p1`],
      [
        'players.create',
        () => api.players.create('o1', { firstName: 'R', lastName: 'M', gender: 'FEMALE' }),
        'POST',
        `${base}/players`,
        { firstName: 'R', lastName: 'M', gender: 'FEMALE' },
      ],
      [
        'players.update',
        () => api.players.update('o1', 'p1', { dateOfBirth: null }),
        'PATCH',
        `${base}/players/p1`,
        { dateOfBirth: null },
      ],
      [
        'players.archive',
        () => api.players.archive('o1', 'p1'),
        'POST',
        `${base}/players/p1/archive`,
      ],
      ['competitions.list', () => api.competitions.list('o1'), 'GET', `${base}/competitions`],
      [
        'competitions.get',
        () => api.competitions.get('o1', 'c1'),
        'GET',
        `${base}/competitions/c1`,
      ],
      [
        'competitions.create',
        () => api.competitions.create('o1', { name: 'HPL', sport: 'football' }),
        'POST',
        `${base}/competitions`,
        { name: 'HPL', sport: 'football' },
      ],
      [
        'competitions.update',
        () => api.competitions.update('o1', 'c/1', { refereeMustSign: true }),
        'PATCH',
        `${base}/competitions/c%2F1`,
        { refereeMustSign: true },
      ],
      ['officials.list', () => api.officials.list('o1'), 'GET', `${base}/officials`],
      [
        'officials.list(all)',
        () => api.officials.list('o1', { includeArchived: true }),
        'GET',
        `${base}/officials?includeArchived=true`,
      ],
      [
        'officials.create',
        () => api.officials.create('o1', { fullName: 'T Moyo', phone: null }),
        'POST',
        `${base}/officials`,
        { fullName: 'T Moyo', phone: null },
      ],
      [
        'officials.update',
        () => api.officials.update('o1', 'r/1', { archived: true }),
        'PATCH',
        `${base}/officials/r%2F1`,
        { archived: true },
      ],
      [
        'officials.ofFixture',
        () => api.officials.ofFixture('o1', 'f/1'),
        'GET',
        `${base}/fixtures/f%2F1/officials`,
      ],
      [
        'officials.appoint',
        () => api.officials.appoint('o1', 'f/1', [{ role: 'REFEREE', officialId: 'r1' }]),
        'PUT',
        `${base}/fixtures/f%2F1/officials`,
        [{ role: 'REFEREE', officialId: 'r1' }],
      ],
      [
        'competitions.seasons',
        () => api.competitions.seasons('o1', 'c1'),
        'GET',
        `${base}/competitions/c1/seasons`,
      ],
      [
        'competitions.createSeason',
        () =>
          api.competitions.createSeason('o1', 'c1', {
            name: '2027',
            startsOn: '2027-03-01',
            endsOn: '2027-11-30',
          }),
        'POST',
        `${base}/competitions/c1/seasons`,
        { name: '2027', startsOn: '2027-03-01', endsOn: '2027-11-30' },
      ],
      [
        'competitions.getSeason',
        () => api.competitions.getSeason('o1', 's1'),
        'GET',
        `${base}/seasons/s1`,
      ],
      [
        'competitions.setTableConfig(null)',
        () => api.competitions.setTableConfig('o1', 's1', null),
        'PUT',
        `${base}/seasons/s1/table-config`,
        { config: null },
      ],
      [
        'competitions.divisions',
        () => api.competitions.divisions('o1', 's1'),
        'GET',
        `${base}/seasons/s1/divisions`,
      ],
      [
        'competitions.createDivision',
        () => api.competitions.createDivision('o1', 's1', { name: 'Main' }),
        'POST',
        `${base}/seasons/s1/divisions`,
        { name: 'Main' },
      ],
      [
        'competitions.getDivision',
        () => api.competitions.getDivision('o1', 'd1'),
        'GET',
        `${base}/divisions/d1`,
      ],
      [
        'competitions.entries',
        () => api.competitions.entries('o1', 'd1'),
        'GET',
        `${base}/divisions/d1/teams`,
      ],
      [
        'competitions.setEntries',
        () => api.competitions.setEntries('o1', 'd1', ['t1', 't2']),
        'PUT',
        `${base}/divisions/d1/teams`,
        { teamIds: ['t1', 't2'] },
      ],
      [
        'competitions.squad',
        () => api.competitions.squad('o1', 's1', 't1'),
        'GET',
        `${base}/seasons/s1/teams/t1/squad`,
      ],
      [
        'competitions.setSquad',
        () =>
          api.competitions.setSquad('o1', 's1', 't1', [
            { playerId: 'p1', shirtNumber: 1, position: 'GK' },
          ]),
        'PUT',
        `${base}/seasons/s1/teams/t1/squad`,
        { members: [{ playerId: 'p1', shirtNumber: 1, position: 'GK' }] },
      ],
      [
        'fixtures.generate',
        () =>
          api.fixtures.generate('o1', 'd1', {
            doubleRound: true,
            firstRoundDate: '2027-03-06',
            daysBetweenRounds: 7,
            kickoffTime: '15:00',
            useHomeVenues: false,
          }),
        'POST',
        `${base}/divisions/d1/fixtures/generate`,
        {
          doubleRound: true,
          firstRoundDate: '2027-03-06',
          daysBetweenRounds: 7,
          kickoffTime: '15:00',
          useHomeVenues: false,
        },
      ],
      [
        'fixtures.create',
        () =>
          api.fixtures.create('o1', 'd1', {
            round: 1,
            homeTeamId: 't1',
            awayTeamId: 't2',
            kickoffDate: '2027-03-06',
            kickoffTime: '15:00',
          }),
        'POST',
        `${base}/divisions/d1/fixtures`,
        {
          round: 1,
          homeTeamId: 't1',
          awayTeamId: 't2',
          kickoffDate: '2027-03-06',
          kickoffTime: '15:00',
        },
      ],
      [
        'fixtures.removeAll',
        () => api.fixtures.removeAll('o1', 'd1'),
        'DELETE',
        `${base}/divisions/d1/fixtures`,
      ],
      ['fixtures.get', () => api.fixtures.get('o1', 'f1'), 'GET', `${base}/fixtures/f1`],
      [
        'fixtures.update',
        () => api.fixtures.update('o1', 'f1', { status: 'POSTPONED' }),
        'PATCH',
        `${base}/fixtures/f1`,
        { status: 'POSTPONED' },
      ],
      [
        'fixtures.lineups',
        () => api.fixtures.lineups('o1', 'f1', 't1'),
        'GET',
        `${base}/fixtures/f1/lineups/t1`,
      ],
      [
        'fixtures.setLineup',
        () => api.fixtures.setLineup('o1', 'f1', 't1', [{ playerId: 'p1', starter: true }]),
        'PUT',
        `${base}/fixtures/f1/lineups/t1`,
        { entries: [{ playerId: 'p1', starter: true }] },
      ],
      [
        'fixtures.events',
        () => api.fixtures.events('o1', 'f1'),
        'GET',
        `${base}/fixtures/f1/events`,
      ],
      [
        'fixtures.addEvent',
        () => api.fixtures.addEvent('o1', 'f1', { type: 'goal', teamId: 't1', clockMs: 1000 }),
        'POST',
        `${base}/fixtures/f1/events`,
        { type: 'goal', teamId: 't1', clockMs: 1000 },
      ],
      [
        'fixtures.voidEvent',
        () => api.fixtures.voidEvent('o1', 'f1', 'e1'),
        'POST',
        `${base}/fixtures/f1/events/e1/void`,
      ],
      [
        'fixtures.setResult',
        () => api.fixtures.setResult('o1', 'f1', { home: { score: 2 }, away: { score: 0 } }),
        'PUT',
        `${base}/fixtures/f1/result`,
        { home: { score: 2 }, away: { score: 0 } },
      ],
      [
        'fixtures.resultFromEvents',
        () => api.fixtures.resultFromEvents('o1', 'f1'),
        'POST',
        `${base}/fixtures/f1/result/from-events`,
      ],
      [
        'fixtures.clearResult',
        () => api.fixtures.clearResult('o1', 'f1'),
        'DELETE',
        `${base}/fixtures/f1/result`,
      ],
      [
        'standings.get',
        () => api.standings.get('o1', 'd1'),
        'GET',
        `${base}/divisions/d1/standings`,
      ],
      [
        'standings.adjustments',
        () => api.standings.adjustments('o1', 'd1'),
        'GET',
        `${base}/divisions/d1/adjustments`,
      ],
      [
        'standings.addAdjustment',
        () =>
          api.standings.addAdjustment('o1', 'd1', {
            teamId: 't1',
            column: 'PTS',
            delta: -3,
            reason: 'Fielded an ineligible player',
          }),
        'POST',
        `${base}/divisions/d1/adjustments`,
        { teamId: 't1', column: 'PTS', delta: -3, reason: 'Fielded an ineligible player' },
      ],
      ['news.list', () => api.news.list('o1'), 'GET', `${base}/news`],
      ['news.get', () => api.news.get('o1', 'p/1'), 'GET', `${base}/news/p%2F1`],
      [
        'news.create',
        () => api.news.create('o1', { title: 'T', body: 'B' }),
        'POST',
        `${base}/news`,
        { title: 'T', body: 'B' },
      ],
      [
        'news.update',
        () => api.news.update('o1', 'p1', { published: true }),
        'PATCH',
        `${base}/news/p1`,
        { published: true },
      ],
      ['news.remove', () => api.news.remove('o1', 'p1'), 'DELETE', `${base}/news/p1`],
      [
        'scoring.fixtures',
        () => api.scoring.fixtures('o1', { from: '2027-03-01', to: '2027-03-31' }),
        'GET',
        `${base}/scoring/fixtures?from=2027-03-01&to=2027-03-31`,
      ],
      [
        'scoring.fixtures without dates',
        () => api.scoring.fixtures('o1'),
        'GET',
        `${base}/scoring/fixtures`,
      ],
      ['scoring.pack', () => api.scoring.pack('o1', 'f1'), 'GET', `${base}/scoring/fixtures/f1`],
      [
        'scoring.state',
        () => api.scoring.state('o1', 'f1', 0),
        'GET',
        `${base}/scoring/fixtures/f1/state?revision=0`,
      ],
      [
        'scoring.state of any revision',
        () => api.scoring.state('o1', 'f1'),
        'GET',
        `${base}/scoring/fixtures/f1/state`,
      ],
      [
        'scoring.sync',
        () => api.scoring.sync('o1', 'f1', { deviceId: 'd1', sentAt: 2, ops: [FINISH] }),
        'POST',
        `${base}/scoring/fixtures/f1/sync`,
        { deviceId: 'd1', sentAt: 2, ops: [FINISH] },
      ],
      [
        'scoring.decideFlag',
        () => api.scoring.decideFlag('o1', 'f1', 'g/1', { outcome: 'dismissed' }),
        'POST',
        `${base}/scoring/fixtures/f1/flags/g%2F1/decision`,
        { outcome: 'dismissed' },
      ],
      [
        'scoring.codes',
        () => api.scoring.codes('o1', 'f1'),
        'GET',
        `${base}/scoring/fixtures/f1/codes`,
      ],
      [
        'scoring.createCode',
        () => api.scoring.createCode('o1', 'f1', 't1'),
        'POST',
        `${base}/scoring/fixtures/f1/codes`,
        { teamId: 't1' },
      ],
      [
        'scoring.cancelCode',
        () => api.scoring.cancelCode('o1', 'f1', 't/1'),
        'DELETE',
        `${base}/scoring/fixtures/f1/codes/t%2F1`,
      ],
      // Never in the address: that is logged on the way.
      [
        'scoring.join',
        () => api.scoring.join('ABCD-2345'),
        'POST',
        'http://api.test/v1/scoring/join',
        { code: 'ABCD-2345' },
      ],
      ['scoring.joined', () => api.scoring.joined(), 'GET', 'http://api.test/v1/scoring/joined'],
      [
        'scoring.sign',
        () => api.scoring.sign('o1', 'f/1', { side: 'home', recordHash: 'abc' }),
        'POST',
        `${base}/scoring/fixtures/f%2F1/sign`,
        { side: 'home', recordHash: 'abc' },
      ],
      [
        'scoring.refereeSign',
        () => api.scoring.refereeSign('o1', 'f/1', { name: 'T Moyo', recordHash: 'abc' }),
        'POST',
        `${base}/scoring/fixtures/f%2F1/referee-sign`,
        { name: 'T Moyo', recordHash: 'abc' },
      ],
      [
        'scoring.confirm',
        () => api.scoring.confirm('o1', 'f/1', { reason: 'Seen', recordHash: 'abc' }),
        'POST',
        `${base}/scoring/fixtures/f%2F1/confirm`,
        { reason: 'Seen', recordHash: 'abc' },
      ],
      [
        'scoring.waiting',
        () => api.scoring.waiting('o1'),
        'GET',
        `${base}/scoring/waiting`,
        undefined,
      ],
    ];
    for (const [name, call, method, url, body] of table) {
      calls.length = 0;
      await call();
      expect(calls, name).toHaveLength(1);
      expect(calls[0]?.method, name).toBe(method);
      expect(calls[0]?.url, name).toBe(url);
      expect(
        calls[0]?.body === undefined ? undefined : JSON.parse(String(calls[0].body)),
        name,
      ).toEqual(body);
    }
  });

  it('resolves undefined for a 204 venue delete and the view for archive/void/clear (200)', async () => {
    const { api } = setup(204);
    await expect(api.venues.remove('o1', 'v1')).resolves.toBeUndefined();
    const { api: ok } = setup(200, { id: 'f1' });
    await expect(ok.fixtures.clearResult('o1', 'f1')).resolves.toEqual({ id: 'f1' });
    await expect(ok.fixtures.voidEvent('o1', 'f1', 'e1')).resolves.toEqual({ id: 'f1' });
  });

  it('adds a 201 adjustment response body unchanged', async () => {
    const { api } = setup(201, { id: 'a1' });
    await expect(
      api.standings.addAdjustment('o1', 'd1', {
        teamId: 't',
        column: 'PTS',
        delta: 1,
        reason: 'r',
      }),
    ).resolves.toEqual({ id: 'a1' });
  });
});

describe('ApiError details', () => {
  async function errorFor(status: number, body: unknown) {
    const { fetch } = mockFetch(() => res(status, body));
    const api = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 'A1', fetch });
    return api.competitions.setTableConfig('o1', 's1', null).catch((e: unknown) => e as ApiError);
  }

  it('carries the extra fields of an i18n-key error (equations.invalid)', async () => {
    const err = await errorFor(400, {
      message: 'equations.invalid',
      column: 'PTS',
      position: 4,
      code: 'unknownVariable',
      statusCode: 400,
      error: 'Bad Request',
    });
    expect(err).toMatchObject({
      status: 400,
      message: 'equations.invalid',
      details: { column: 'PTS', position: 4, code: 'unknownVariable' },
    });
  });

  it('has no details when the body carries nothing extra', async () => {
    const err = await errorFor(404, { message: 'seasons.notFound', statusCode: 404 });
    expect(err).toMatchObject({ status: 404, message: 'seasons.notFound' });
    expect((err as ApiError).details).toBeUndefined();
  });

  it('never exposes details for a 5xx or a raw message', async () => {
    const serverErr = await errorFor(500, { message: 'equations.invalid', column: 'x' });
    expect((serverErr as ApiError).details).toBeUndefined();
    const raw = await errorFor(400, { message: 'Cannot PUT /x', column: 'x' });
    expect(raw).toMatchObject({ message: 'errors.validation' });
    expect((raw as ApiError).details).toBeUndefined();
  });

  it('says how long to wait, when the server does', async () => {
    const answered = async (header: string | null) => {
      const { fetch } = mockFetch(() => ({
        ...res(429, { message: 'rate.limited' }),
        headers: { get: (name) => (name === 'retry-after' ? header : null) },
      }));
      const api = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 'A1', fetch });
      return api.scoring.join('ABCD2345').catch((e: unknown) => e as ApiError);
    };
    expect(await answered('90')).toMatchObject({ message: 'rate.limited', retryAfter: 90 });
    for (const header of [null, '', '-1', 'soon', 'Wed, 21 Oct 2026 07:28:00 GMT']) {
      expect((await answered(header)) as ApiError).toHaveProperty('retryAfter', undefined);
    }
    expect(await errorFor(429, { message: 'rate.limited' })).toHaveProperty(
      'retryAfter',
      undefined,
    );
  });

  it('names what a change of a match was based on only when asked to', async () => {
    const { fetch, calls } = mockFetch(() => res(200, {}));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    const input = { home: { score: 1 }, away: { score: 0 } };
    await api.fixtures.setResult('o', 'f', input, { revision: 0 });
    await api.fixtures.resultFromEvents('o', 'f', { revision: 3 });
    await api.fixtures.clearResult('o', 'f', { revision: 3 });
    await api.fixtures.update('o', 'f', { status: 'ABANDONED' }, { revision: 3 });
    await api.fixtures.clearResult('o', 'f');
    expect(calls.map((c) => c.url.replace('http://api.test/v1/orgs/o/fixtures/f', ''))).toEqual([
      '/result?ifRevision=0',
      '/result/from-events?ifRevision=3',
      '/result?ifRevision=3',
      '?ifRevision=3',
      '/result',
    ]);
  });
});
