import type {
  PublicCompetition,
  PublicFixture,
  PublicLive,
  PublicMatch,
  PublicSite,
  PublicStandings,
  PublicTimelineEvent,
} from '@ss/sdk';
import type { LiveMatch } from '@ss/sdk/live';
import { network, type FakeRequest } from './fakes';

/** The public side of a server that behaves: tests change single answers with `network.on`. */

export const site = (slug: string, name: string, over: Partial<PublicSite> = {}): PublicSite => ({
  slug,
  name,
  type: 'LEAGUE',
  logoUrl: null,
  primaryColor: null,
  timezone: 'Africa/Harare',
  defaultLocale: 'en',
  showPlayers: true,
  tagline: null,
  about: null,
  contactEmail: null,
  contactPhone: null,
  links: { facebook: null, instagram: null, x: null, youtube: null },
  ...over,
});

const teamId = (name: string) => `t-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`;
export const team = (name: string) => ({
  id: teamId(name),
  name,
  gender: 'MEN' as const,
  ageGroup: null,
  logoUrl: null,
});

export function match(
  id: string,
  home: string,
  away: string,
  kickoffAt: string,
  over: Partial<PublicFixture> = {},
): PublicFixture {
  return {
    id,
    divisionId: 'd1',
    divisionName: 'Division One',
    competitionName: 'Premier',
    sport: 'football',
    round: 1,
    home: team(home),
    away: team(away),
    venue: { name: 'Rufaro', address: 'Mbare, Harare', latitude: null, longitude: null },
    kickoffAt,
    status: 'SCHEDULED',
    homeResult: null,
    awayResult: null,
    verification: null,
    live: null,
    revision: 0,
    ...over,
  };
}

/** A match in play. The clock of it runs unless told otherwise. */
export function playing(
  of: PublicFixture,
  score: [number, number],
  revision: number,
  clock: Partial<PublicLive> = {},
): PublicFixture {
  return {
    ...of,
    status: 'LIVE',
    revision,
    live: {
      home: score[0],
      away: score[1],
      period: 1,
      running: true,
      periodEnded: false,
      elapsedMs: 10 * 60_000,
      asOf: new Date().toISOString(),
      ...clock,
    },
  };
}

export const ended = (of: PublicFixture, score: [number, number], revision = 9): PublicFixture => ({
  ...of,
  status: 'COMPLETED',
  revision,
  homeResult: { score: score[0] },
  awayResult: { score: score[1] },
  live: null,
});

/** The result of a match that two teams recorded. */
export const provisional = (
  of: PublicFixture,
  score: [number, number],
  revision?: number,
): PublicFixture => ({ ...ended(of, score, revision), verification: 'provisional' });
export const confirmed = (
  of: PublicFixture,
  score: [number, number],
  revision?: number,
): PublicFixture => ({ ...ended(of, score, revision), verification: 'confirmed' });

export const goal = (
  minute: number,
  side: 'home' | 'away',
  name: string | null,
  over: Partial<PublicTimelineEvent> = {},
): PublicTimelineEvent => ({
  type: 'goal',
  labelKey: 'sports.football.action.goal',
  side,
  minute,
  added: 0,
  player: name === null ? null : { id: `p-${name}`, name },
  secondaryPlayer: null,
  ...over,
});

export const whole = (of: PublicFixture, over: Partial<PublicMatch> = {}): PublicMatch => ({
  ...of,
  lineups: null,
  timeline: [],
  pastMeetings: [],
  ...over,
});

/** What the socket sends. */
export const message = (
  slug: string,
  fixture: PublicFixture,
  timeline: PublicTimelineEvent[] = [],
  lineups: PublicMatch['lineups'] = null,
): LiveMatch => ({ slug, fixture, timeline, lineups });

export const PREMIER: PublicCompetition = {
  id: 'c1',
  name: 'Premier',
  sport: 'football',
  seasons: [
    {
      id: 's1',
      name: '2026/27',
      startsOn: '2026-09-01',
      endsOn: '2027-05-31',
      current: true,
      divisions: [{ id: 'd1', name: 'Division One' }],
    },
  ],
};

export const standings = (names: string[]): PublicStandings => ({
  division: {
    id: 'd1',
    name: 'Division One',
    seasonName: '2026/27',
    competitionName: 'Premier',
    sport: 'football',
  },
  columns: [
    { key: 'P', labelKey: 'sports.football.column.P', format: 'int' },
    { key: 'PTS', labelKey: 'sports.football.column.PTS', format: 'int' },
  ],
  tables: {
    overall: names.map((name, i) => ({
      position: i + 1,
      teamId: teamId(name),
      teamName: name,
      values: { P: 2, PTS: 9 - i },
      form: [],
      streak: '',
    })),
    home: [],
    away: [],
  },
  computedAt: '2026-12-23T08:00:00.000Z',
  includesProvisional: false,
  teams: names.map(team),
  adjustments: [],
});

export interface FanSite {
  site: PublicSite;
  competitions?: PublicCompetition[];
  fixtures?: PublicFixture[];
  /** More of a match than its fixture says. */
  matches?: Record<string, Partial<PublicMatch>>;
}

export const NOT_PUBLIC = { status: 404, body: { message: 'sites.notFound' } };

/**
 * Answers for these sites. The returned list can be changed by a test: what is asked later is
 * answered from it as it then is.
 */
export function serveSites(...sites: FanSite[]): FanSite[] {
  const answer = (make: (found: FanSite, request: FakeRequest) => unknown) => {
    return (request: FakeRequest) => {
      const slug = request.path.split('?')[0]?.split('/')[3];
      const found = sites.find((s) => s.site.slug === slug);
      if (!found) return NOT_PUBLIC;
      const body = make(found, request);
      return body === undefined
        ? { status: 404, body: { message: 'fixtures.notFound' } }
        : { status: 200, body };
    };
  };
  const last = (request: FakeRequest) => request.path.split('?')[0]?.split('/').at(-1);
  network.on(
    'GET /public/sites/*',
    answer((s) => s.site),
  );
  network.on(
    'GET /public/sites/*/competitions',
    answer((s) => s.competitions ?? [PREMIER]),
  );
  network.on(
    'GET /public/sites/*/news',
    answer(() => ({ items: [], nextCursor: null })),
  );
  network.on(
    'GET /public/sites/*/divisions/*/standings',
    answer(() => standings([])),
  );
  network.on(
    'GET /public/sites/*/divisions/*/leaders',
    answer(() => ({ boards: [] })),
  );
  network.on(
    'GET /public/sites/*/fixtures/*',
    answer((s, request) => {
      const found = s.fixtures?.find((f) => f.id === last(request));
      return found && whole(found, s.matches?.[found.id]);
    }),
  );
  network.on(
    'GET /public/sites/*/teams/*',
    answer((s, request) => {
      const all = (s.fixtures ?? []).flatMap((f) => [f.home, f.away]);
      const found = all.find((t) => t.id === last(request));
      return found && { ...found, sport: 'football', homeVenue: null, divisions: [], squad: null };
    }),
  );
  network.on(
    'GET /public/sites/*/fixtures',
    answer((s, request) => {
      const query = new URLSearchParams(request.path.split('?')[1]);
      const [of, division, view] = ['teamId', 'divisionId', 'view'].map((key) => query.get(key));
      const found = (s.fixtures ?? [])
        .filter((f) => of === null || f.home.id === of || f.away.id === of)
        .filter((f) => division === null || f.divisionId === division)
        .filter((f) => (view === 'results') === (f.status === 'COMPLETED'))
        .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt));
      if (view === 'results') found.reverse();
      return { items: found.slice(0, Number(query.get('limit') ?? 20)), nextCursor: null };
    }),
  );
  return sites;
}

/** A server that keeps phones and what they follow, as the real one does. */
export function serveDevices(shows: (slug: string) => boolean = () => true) {
  const phones = {
    known: new Map<string, { slug: string; kind: string; targetId: string }[]>(),
    registered: 0,
    /** By phone: its push token and its language. */
    tokens: new Map<string, string | null>(),
    locales: new Map<string, string>(),
  };
  const unknown = { status: 401, body: { message: 'devices.unauthorized' } };
  network.on('POST /devices', ({ body }) => {
    phones.registered += 1;
    const id = `phone${phones.registered}`;
    phones.known.set(`${id}.secret${phones.registered}`, []);
    phones.locales.set(id, (body as { locale: string }).locale);
    return { status: 201, body: { deviceId: id, secret: `secret${phones.registered}` } };
  });
  network.on('PUT /devices/me/follows', ({ device, body }) => {
    if (device === null || !phones.known.has(device)) {
      return unknown;
    }
    const { follows } = body as { follows: { slug: string; kind: string; targetId: string }[] };
    const kept = follows.filter((f) => shows(f.slug));
    phones.known.set(device, kept);
    return { status: 200, body: kept };
  });
  network.on('PATCH /devices/me', ({ device, body }) => {
    if (device === null || !phones.known.has(device)) return unknown;
    const [id = ''] = device.split('.');
    const { pushToken, locale } = body as { pushToken?: string | null; locale?: string };
    if (pushToken !== undefined) phones.tokens.set(id, pushToken);
    if (locale !== undefined) phones.locales.set(id, locale);
    return { status: 204 };
  });
  network.on('DELETE /devices/me', ({ device }) => {
    if (device === null || !phones.known.has(device)) return unknown;
    phones.known.delete(device);
    phones.tokens.delete(device.split('.')[0] ?? '');
    return { status: 204 };
  });
  return phones;
}
