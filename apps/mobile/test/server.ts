import type { Me, OrgWithRoles, Role, ScoringFixture, ScoringPack } from '@ss/sdk';
import { network, secure } from './fakes';

/** A server that behaves: tests change single answers with `network.on`. */

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

let issued = 0;
/** An access token as the API makes them: valid for 15 minutes. */
export function accessToken(): string {
  const iat = Math.floor(Date.now() / 1000);
  issued += 1;
  return `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', iat, exp: iat + 900, n: issued })}.sig`;
}
export const pair = (refreshToken: string) => ({ accessToken: accessToken(), refreshToken });

export const ME: Me = {
  id: 'u1',
  email: 'rudo@example.com',
  displayName: 'Rudo Moyo',
  locale: 'en',
  memberships: [{ organisationId: 'o1', role: 'SCORER' }],
};

export function org(id: string, name: string, roles: Role[], timezone = 'Africa/Harare') {
  return {
    id,
    type: 'LEAGUE',
    name,
    slug: id,
    countryCode: 'ZW',
    parentId: null,
    logoUrl: null,
    primaryColor: null,
    defaultLocale: 'en',
    timezone,
    createdAt: '2026-01-01T00:00:00.000Z',
    roles,
  } satisfies OrgWithRoles;
}
export const ORG = org('o1', 'Harare League', ['SCORER']);

export function fixture(
  id: string,
  home: string,
  away: string,
  kickoffAt: string,
  over: Partial<ScoringFixture> = {},
): ScoringFixture {
  return {
    id,
    divisionId: 'd1',
    divisionName: 'Premier',
    competitionName: 'League Cup',
    seasonId: 's1',
    round: 1,
    home: { id: `${id}-h`, name: home },
    away: { id: `${id}-a`, name: away },
    venue: { id: 'v1', name: 'Rufaro' },
    kickoffAt,
    status: 'SCHEDULED',
    homeResult: null,
    awayResult: null,
    resultSource: null,
    sport: 'football',
    ...over,
  };
}

export function pack(of: ScoringFixture): ScoringPack {
  const now = new Date().toISOString();
  return {
    fixture: of,
    timezone: 'Africa/Harare',
    squads: {
      home: [{ playerId: 'p1', name: 'Tino Banda', shirtNumber: 9, position: null }],
      away: [],
    },
    state: {
      revision: 0,
      status: of.status,
      period: 0,
      running: false,
      periodEnded: false,
      elapsedMs: 0,
      serverNow: now,
      anchorAt: now,
      homeScore: 0,
      awayScore: 0,
      resultSource: null,
      holder: null,
      lineups: { home: [], away: [] },
      events: [],
      signOffs: [],
    },
  };
}

/** Answers everything the app asks for a scorer of `ORG`. */
export function serve({ orgs = [ORG], fixtures = [] as ScoringFixture[], me = ME } = {}): void {
  network.on('POST /auth/login', () => ({ status: 200, body: { user: me, ...pair('refresh-1') } }));
  network.on('POST /auth/logout', { status: 204 });
  network.on('POST /auth/refresh', () => ({ status: 200, body: pair('refresh-2') }));
  network.on('GET /me', { status: 200, body: me });
  network.on('GET /orgs', { status: 200, body: orgs });
  network.on('GET /orgs/*/scoring/fixtures', { status: 200, body: fixtures });
  network.on('GET /orgs/*/scoring/fixtures/*', (request) => {
    const found = fixtures.find((f) => request.path.endsWith(f.id));
    return found
      ? { status: 200, body: pack(found) }
      : { status: 404, body: { message: 'fixtures.notFound' } };
  });
  network.on('POST /orgs/*/scoring/fixtures/*/sync', (request) => {
    const { ops } = request.body as { ops: { opId: string }[] };
    const id = request.path.split('/').at(-2);
    const found = fixtures.find((f) => f.id === id) ?? fixture(String(id), 'A', 'B', '');
    return {
      status: 200,
      body: {
        results: ops.map(({ opId }) => ({ opId, outcome: 'applied' })),
        state: pack(found).state,
      },
    };
  });
}

/** All that SecureStore holds, as text. */
export const secrets = (): string => [...secure.items.values()].join('\n');
