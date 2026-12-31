import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaClient, tenantScoped } from '@ss/db';
import Redis from 'ioredis';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { StandingsQueueService } from '../src/matches/standings-queue.service';
import { PublicDirectoryService } from '../src/public/public-directory.service';
import { PublicLeadersService } from '../src/public/public-leaders.service';
import { PublicMatchesService } from '../src/public/public-matches.service';
import type { PublicSiteCtx } from '../src/public/public-site.guard';
import { PublicSitesService } from '../src/public/public-sites.service';
import { loadPublicPlayers } from '../src/public/visibility';
import type { PrismaService } from '../src/prisma.service';
import { SPORT_REGISTRY } from '../src/sports/sport-registry.provider';
import { bearer, listRoutes, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

const NOT_FOUND = { message: 'sites.notFound' };
const RATE_KEYS = 'ss-test:rl:*';
const TOKEN = 'e2e-internal-token-0123456789abcdef';
const EVIL = 'https://evil.test';

/** Freezes the clock the API reads; timers, sockets and promises keep running. */
function freeze(now: Date | string | number): void {
  jest.useFakeTimers({
    now: new Date(now),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

interface CompetitionBody {
  id: string;
  name: string;
  sport: string;
  seasons: {
    id: string;
    name: string;
    startsOn: string;
    endsOn: string;
    current: boolean;
    divisions: { id: string; name: string }[];
  }[];
}

describe('Public API', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let redis: Redis;
  let owner: RegisteredUser;
  let orgId: string;
  let slug: string;

  const http = (a = app) => request(a.getHttpServer());
  const url = (s = slug) => `/v1/public/sites/${s}`;

  async function post(path: string, body: object): Promise<string> {
    const res = await http()
      .post(`/v1/orgs${path}`)
      .set(...bearer(owner.accessToken))
      .send(body)
      .expect(201);
    return (res.body as { id: string }).id;
  }
  const patchSite = (body: object) =>
    http()
      .patch(`/v1/orgs/${orgId}/site`)
      .set(...bearer(owner.accessToken))
      .send(body)
      .expect(200);
  const newOrg = async (): Promise<void> => {
    slug = uniqueSlug('pub');
    orgId = await post('', { type: 'LEAGUE', name: 'Public League', slug, countryCode: 'ZW' });
  };
  const competitions = async (): Promise<CompetitionBody[]> =>
    (await http().get(`${url()}/competitions`).expect(200)).body as CompetitionBody[];

  /** Only this suite's kind of key, only under the test prefix. */
  async function clearRateKeys(): Promise<void> {
    const keys = await redis.keys(RATE_KEYS);
    if (keys.length > 0) await redis.del(...keys);
  }

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    redis = new Redis(loadConfig().REDIS_URL);
    owner = await registerUser(app);
  });

  beforeEach(newOrg);

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await clearRateKeys();
    await redis.quit();
    await db.$disconnect();
    await app.close();
  });

  describe('which sites exist', () => {
    it('an unknown, reserved or unpublished slug gives the same 404', async () => {
      // An organisation from before the word was reserved, with a published site.
      const old = await db.organisation.upsert({
        where: { slug: 'demo' },
        create: { type: 'CLUB', name: 'Old', slug: 'demo', countryCode: 'ZW' },
        update: {},
      });
      await db.siteSettings.upsert({
        where: { organisationId: old.id },
        create: { organisationId: old.id, publishedAt: new Date() },
        update: { publishedAt: new Date() },
      });
      const settingsButUnpublished = async (): Promise<string> => {
        await patchSite({ tagline: 'Not yet' });
        return slug;
      };
      const neverSaved = slug;
      await newOrg();
      const slugs = [
        'no-such-league',
        'demo',
        neverSaved,
        await settingsButUnpublished(),
        'x',
        'xn--abc',
        '%00',
        encodeURIComponent("' OR 1=1 --"),
        encodeURIComponent('../../me'),
        'a'.repeat(500),
      ];
      for (const s of slugs) {
        for (const path of [url(s), `${url(s)}/competitions`]) {
          const res = await http().get(path).expect(404);
          expect(res.body).toEqual(NOT_FOUND);
          expect(res.headers['cache-control']).toBe('no-store');
        }
      }
    });

    it('takes a slug only in lower case', async () => {
      await patchSite({ published: true });
      await http().get(url()).expect(200);
      for (const s of [slug.toUpperCase(), `P${slug.slice(1)}`, `${slug}%20`, `${slug}.`]) {
        expect((await http().get(url(s)).expect(404)).body).toEqual(NOT_FOUND);
      }
    });

    it('publishing makes the site readable without a token, unpublishing hides it', async () => {
      await patchSite({
        published: true,
        primaryColor: '#0b3d91',
        tagline: 'Football in Harare',
        about: 'One\nTwo',
        contactEmail: 'info@example.com',
        contactPhone: '+263 77 000 0000',
        facebookUrl: 'https://facebook.com/l',
        xUrl: 'https://x.com/l',
      });
      const res = await http().get(url()).expect(200);
      expect(res.body).toEqual({
        slug,
        name: 'Public League',
        type: 'LEAGUE',
        logoUrl: null,
        primaryColor: '#0b3d91',
        timezone: 'Africa/Harare',
        defaultLocale: 'en',
        showPlayers: false,
        tagline: 'Football in Harare',
        about: 'One\nTwo',
        contactEmail: 'info@example.com',
        contactPhone: '+263 77 000 0000',
        links: {
          facebook: 'https://facebook.com/l',
          instagram: null,
          x: 'https://x.com/l',
          youtube: null,
        },
      });
      expect(res.headers['cache-control']).toBe('public, max-age=1');
      expect((await http().get(`${url()}/competitions`).expect(200)).body).toEqual([]);

      await patchSite({ published: false });
      expect((await http().get(url()).expect(404)).body).toEqual(NOT_FOUND);
      expect((await http().get(`${url()}/competitions`).expect(404)).body).toEqual(NOT_FOUND);
    });
  });

  describe('the directory', () => {
    interface Item {
      slug: string;
      name: string;
      type: string;
      logoUrl: string | null;
    }
    interface Listing {
      items: Item[];
      nextCursor: string | null;
    }

    /** A word no other organisation of this run has, so that a search finds only these. */
    let word: string;
    let count = 0;
    beforeEach(() => {
      word = `dir${Date.now().toString(36)}x${++count}`;
    });

    async function addOrg(name: string, more: { slug?: string; published?: boolean } = {}) {
      const org = await db.organisation.create({
        data: { type: 'CLUB', name, slug: more.slug ?? uniqueSlug('dir'), countryCode: 'ZW' },
      });
      await db.siteSettings.create({
        data: {
          organisationId: org.id,
          publishedAt: more.published === false ? null : new Date(),
        },
      });
      return org;
    }
    const get = async (query: Record<string, string> = {}): Promise<Listing> =>
      (await http().get('/v1/public/directory').query(query).expect(200)).body as Listing;
    const names = async (q: string): Promise<string[]> =>
      (await get({ q })).items.map((i) => i.name);

    it('the directory lists published sites only, and an unpublished one disappears', async () => {
      await patchSite({ published: true });
      await db.organisation.update({
        where: { id: orgId },
        data: { name: `${word} Shown`, logoUrl: '/media/logo.webp', primaryColor: '#000000' },
      });
      await addOrg(`${word} Hidden`, { published: false });
      await db.organisation.create({
        data: { type: 'CLUB', name: `${word} Unsaved`, slug: uniqueSlug('dir'), countryCode: 'ZW' },
      });
      // An organisation from before its slug was reserved has no site.
      const old = await db.organisation.upsert({
        where: { slug: 'blog' },
        create: { type: 'CLUB', name: `${word} Reserved`, slug: 'blog', countryCode: 'ZW' },
        update: { name: `${word} Reserved` },
      });
      await db.siteSettings.upsert({
        where: { organisationId: old.id },
        create: { organisationId: old.id, publishedAt: new Date() },
        update: { publishedAt: new Date() },
      });

      const res = await http().get('/v1/public/directory').query({ q: word }).expect(200);
      expect(res.body).toEqual({
        items: [{ slug, name: `${word} Shown`, type: 'LEAGUE', logoUrl: '/media/logo.webp' }],
        nextCursor: null,
      });
      expect(res.headers['cache-control']).toBe('public, max-age=1');

      await patchSite({ published: false });
      expect((await get({ q: word })).items).toEqual([]);
    });

    it('every word of q must match, whatever its case', async () => {
      await addOrg(`${word} Harare City`);
      await addOrg(`${word} Harare United`);
      expect(await names(`  CITY  ${word.toUpperCase()} hara `)).toEqual([`${word} Harare City`]);
      expect(await names(`${word} city united`)).toEqual([]);
      expect(await names(`${word} harare`)).toHaveLength(2);
    });

    it('takes the wildcards of a pattern as plain characters', async () => {
      await addOrg(`${word} 100% Club`);
      await addOrg(`${word} Under_Dogs`);
      await addOrg(`${word} Back\\Slash`);
      await addOrg(`${word} Plain 1000`);
      expect(await names(`${word} %`)).toEqual([`${word} 100% Club`]);
      expect(await names(`${word} _`)).toEqual([`${word} Under_Dogs`]);
      expect(await names(`${word} \\`)).toEqual([`${word} Back\\Slash`]);
      expect(await names(`${word} 100%`)).toEqual([`${word} 100% Club`]);
    });

    it('goes by name, then slug, a page at a time', async () => {
      const slugs = [uniqueSlug('dir-a'), uniqueSlug('dir-b'), uniqueSlug('dir-c')];
      await addOrg(`${word} Twin`, { slug: slugs[1] });
      await addOrg(`${word} Twin`, { slug: slugs[2] });
      await addOrg(`${word} Twin`, { slug: slugs[0] });
      const first = await addOrg(`${word} Alpha`);
      const want = [first.slug, ...slugs];

      expect((await get({ q: word })).items.map((i) => i.slug)).toEqual(want);
      for (const limit of ['1', '2', '3']) {
        const got: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Listing = await get({ q: word, limit, ...(cursor ? { cursor } : {}) });
          got.push(...page.items.map((i) => i.slug));
          cursor = page.nextCursor;
        } while (cursor !== null && got.length <= want.length);
        expect(got).toEqual(want);
      }
      expect((await get({ q: word, limit: '4' })).nextCursor).toBeNull();
    });

    it('lists all without a q, 20 at a time, at most 50', async () => {
      for (let i = 0; i < 51; i++) await addOrg(`${word} ${i}`);
      const all = await get();
      expect(all.items).toHaveLength(20);
      expect(all.nextCursor).not.toBeNull();
      expect(await get({ q: '   ' })).toEqual(all);
      expect((await get({ q: word, limit: '50' })).items).toHaveLength(50);
    });

    const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    it.each([
      ['limit=0', 'directory.invalidLimit'],
      ['limit=51', 'directory.invalidLimit'],
      ['limit=x', 'directory.invalidLimit'],
      ['cursor=', 'directory.invalidCursor'],
      ['cursor=%25%25', 'directory.invalidCursor'],
      [`cursor=${cursor('x')}`, 'directory.invalidCursor'],
      [`cursor=${cursor({ n: 'a' })}`, 'directory.invalidCursor'],
      [`cursor=${cursor({ n: 'a\u0000', s: 'b' })}`, 'directory.invalidCursor'],
      [`cursor=a&cursor=b`, 'directory.invalidCursor'],
      // Half of a surrogate pair: JSON can spell it, the database client refuses it.
      [`cursor=${cursor({ n: 'a\ud800', s: 'b' })}`, 'directory.invalidCursor'],
      [`cursor=${cursor({ n: 'a', s: 'b\udc00' })}`, 'directory.invalidCursor'],
      [`q=${'a'.repeat(101)}`, 'directory.invalidQuery'],
      ['q=a&q=b', 'directory.invalidQuery'],
      ['q[a]=b', 'directory.invalidQuery'],
      ['q=%00', 'directory.invalidQuery'],
    ])('%s is 400 %s', async (query, message) => {
      const res = await http().get(`/v1/public/directory?${query}`).expect(400);
      expect(res.body).toEqual({ message });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('takes back every cursor it gives out, whatever the name', async () => {
      const odd = [`\u{1F600}`.repeat(50), '"\\ \u5175\u5EAB', 'Tab\there', 'z'.repeat(100)];
      for (const name of odd) await addOrg(`${word} ${name}`);
      const got: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Listing = await get({ q: word, limit: '1', ...(cursor ? { cursor } : {}) });
        got.push(...page.items.map((i) => i.name));
        cursor = page.nextCursor;
      } while (cursor !== null && got.length <= odd.length);
      expect(got.sort()).toEqual(odd.map((name) => `${word} ${name}`).sort());
    });

    // Not text in any encoding: the query parser leaves such escapes as they are.
    it.each(['q=%ED%A0%80', 'q=a%ED%B0%80', 'q=%C0%80', 'q=%FF', 'q=%F4%90%80%80'])(
      '%s is answered',
      async (query) => {
        await http().get(`/v1/public/directory?${query}`).expect(200);
      },
    );

    it('takes a q of 100 characters', async () => {
      await get({ q: ` ${'a'.repeat(100)} ` });
    });
  });

  describe('competitions', () => {
    const season = (competitionId: string, name: string, startsOn: string, endsOn: string) =>
      post(`/${orgId}/competitions/${competitionId}/seasons`, { name, startsOn, endsOn });
    const competition = (name: string) =>
      post(`/${orgId}/competitions`, { name, sport: 'football' });

    beforeEach(() => patchSite({ published: true }));

    it('lists competitions by name, seasons newest first and divisions, and nothing else', async () => {
      const zeta = await competition('Zeta Cup');
      const alpha = await competition('Alpha League');
      const s26 = await season(alpha, '2026', '2026-03-01', '2026-11-30');
      const s27 = await season(alpha, '2027', '2027-03-01', '2027-11-30');
      const b = await post(`/${orgId}/seasons/${s26}/divisions`, { name: 'Division B' });
      const a = await post(`/${orgId}/seasons/${s26}/divisions`, { name: 'Division A' });
      freeze('2026-07-01T12:00:00Z');
      expect(await competitions()).toEqual([
        {
          id: alpha,
          name: 'Alpha League',
          sport: 'football',
          seasons: [
            {
              id: s27,
              name: '2027',
              startsOn: '2027-03-01',
              endsOn: '2027-11-30',
              current: false,
              divisions: [],
            },
            {
              id: s26,
              name: '2026',
              startsOn: '2026-03-01',
              endsOn: '2026-11-30',
              current: true,
              divisions: [
                { id: a, name: 'Division A' },
                { id: b, name: 'Division B' },
              ],
            },
          ],
        },
        // No seasons yet: an empty list and no current season.
        { id: zeta, name: 'Zeta Cup', sport: 'football', seasons: [] },
      ]);
    });

    it('archived competitions are absent', async () => {
      const kept = await competition('Kept');
      const gone = await competition('Gone');
      await season(gone, '2026', '2026-03-01', '2026-11-30');
      await db.competition.update({ where: { id: gone }, data: { archivedAt: new Date() } });
      expect((await competitions()).map((c) => c.id)).toEqual([kept]);
    });

    it("never shows another organisation's competitions", async () => {
      await competition('Mine');
      const mine = slug;
      await newOrg();
      await competition('Theirs');
      await patchSite({ published: true });
      expect((await competitions()).map((c) => c.name)).toEqual(['Theirs']);
      slug = mine;
      expect((await competitions()).map((c) => c.name)).toEqual(['Mine']);
    });

    it.each([
      ['inside a season', '2026-07-01T12:00:00Z', '2026'],
      ['before every season', '2020-01-01T12:00:00Z', '2026'],
      ['between seasons', '2026-12-15T12:00:00Z', '2027'],
      ['after every season', '2030-01-01T12:00:00Z', '2027'],
      // Harare is UTC+2: 23:30 UTC on the last day is already the next day there.
      ['at 21:30 UTC on the last day', '2026-11-30T21:30:00Z', '2026'],
      ['at 23:30 UTC on the last day', '2026-11-30T23:30:00Z', '2027'],
      ['at 23:30 UTC on the day before the first', '2027-02-28T23:30:00Z', '2027'],
    ])('marks the current season %s', async (_label, now, expected) => {
      const id = await competition('League');
      await season(id, '2026', '2026-03-01', '2026-11-30');
      await season(id, '2027', '2027-03-01', '2027-11-30');
      freeze(now);
      const [league] = await competitions();
      expect(league?.seasons.filter((s) => s.current).map((s) => s.name)).toEqual([expected]);
    });
  });

  describe('match data', () => {
    // Wednesday 1 July 2026, 14:00 in Harare; its day started at 22:00 UTC the day before.
    const NOW = '2026-07-01T12:00:00Z';
    const SEASON = { name: '2026', startsOn: '2026-03-01', endsOn: '2026-11-30' };
    const FIXTURE_404 = { message: 'fixtures.notFound' };
    const DIVISION_404 = { message: 'divisions.notFound' };
    const TEAM_404 = { message: 'teams.notFound' };

    interface Division {
      competitionId: string;
      seasonId: string;
      divisionId: string;
    }
    interface FixtureRow {
      id: string;
      kickoffAt: string;
      status: string;
    }
    interface Named {
      id: string;
      name: string;
    }
    interface LineupRow {
      player: Named | null;
      starter: boolean;
      shirtNumber: number | null;
      position: string | null;
    }
    interface MatchBody extends FixtureRow {
      lineups: { home: LineupRow[]; away: LineupRow[] } | null;
      timeline: {
        type: string;
        labelKey: string | null;
        side: string;
        minute: number;
        added: number;
        player: Named | null;
        secondaryPlayer: Named | null;
      }[];
      pastMeetings: FixtureRow[];
    }
    interface TeamBody extends Named {
      divisions: { id: string; competitionName: string; seasonName: string; current: boolean }[];
      squad: { player: Named; shirtNumber: number | null; position: string | null }[] | null;
    }

    let home: string;
    let away: string;
    let league: Division;

    // The rows are written directly: the admin routes have their own suites.
    const addTeam = async (name: string, more: object = {}): Promise<string> =>
      (
        await db.team.create({
          data: { organisationId: orgId, name, sport: 'football', gender: 'MEN', ...more },
        })
      ).id;
    async function addSeason(competitionId: string, dates = SEASON) {
      const season = await db.season.create({
        data: {
          organisationId: orgId,
          competitionId,
          name: dates.name,
          startsOn: new Date(dates.startsOn),
          endsOn: new Date(dates.endsOn),
        },
      });
      const division = await db.division.create({
        data: { organisationId: orgId, seasonId: season.id, name: 'Premier' },
      });
      return { competitionId, seasonId: season.id, divisionId: division.id };
    }
    async function addCompetition(name: string, teamIds: string[]): Promise<Division> {
      const { id } = await db.competition.create({
        data: { organisationId: orgId, name, sport: 'football' },
      });
      const added = await addSeason(id);
      await enter(added.divisionId, teamIds);
      return added;
    }
    const enter = (divisionId: string, teamIds: string[]) =>
      db.divisionEntry.createMany({
        data: teamIds.map((teamId) => ({ organisationId: orgId, divisionId, teamId })),
      });
    const archive = (competitionId: string) =>
      db.competition.update({ where: { id: competitionId }, data: { archivedAt: new Date() } });
    const addFixture = async (kickoffAt: string, more: object = {}): Promise<string> =>
      (
        await db.fixture.create({
          data: {
            organisationId: orgId,
            divisionId: league.divisionId,
            round: 1,
            homeTeamId: home,
            awayTeamId: away,
            kickoffAt: new Date(kickoffAt),
            ...more,
          },
        })
      ).id;
    const addPlayer = async (firstName: string, more: object = {}): Promise<string> =>
      (
        await db.player.create({
          data: {
            organisationId: orgId,
            firstName,
            lastName: 'Moyo',
            gender: 'UNDISCLOSED',
            dateOfBirth: new Date('1995-05-05'),
            ...more,
          },
        })
      ).id;
    const CHILD = { dateOfBirth: new Date('2014-05-05') };
    const addToSquad = (playerId: string, teamId = home, more: object = {}) =>
      db.squadMember.create({
        data: { organisationId: orgId, seasonId: league.seasonId, teamId, playerId, ...more },
      });
    const addToLineup = (fixtureId: string, playerId: string, more: object = {}) =>
      db.lineupEntry.create({
        data: { organisationId: orgId, fixtureId, teamId: home, playerId, starter: true, ...more },
      });
    let seq = 0;
    const addEvent = (fixtureId: string, more: object = {}) =>
      db.matchEvent.create({
        data: {
          organisationId: orgId,
          fixtureId,
          seq: ++seq,
          type: 'goal',
          teamId: home,
          clockMs: 0,
          ...more,
        },
      });

    /** A site whose database queries are counted. */
    function countingSite(showPlayers = true) {
      const counting = new PrismaClient({
        datasourceUrl: process.env.DATABASE_URL,
        log: [{ emit: 'event', level: 'query' }],
      });
      let queries = 0;
      // Prisma checks an idle connection with a SELECT 1 of its own.
      counting.$on('query', (e) => {
        if (!/^\s*SELECT 1\s*;?\s*$/i.test(e.query)) queries++;
      });
      const site: PublicSiteCtx = {
        db: tenantScoped(counting, orgId),
        orgId,
        slug,
        timezone: 'Africa/Harare',
        showPlayers,
      };
      /** Query events arrive after the answer: waits until no more of them come in. */
      const settled = async (): Promise<number> => {
        for (let last = -1; last !== queries;) {
          last = queries;
          await new Promise((r) => setTimeout(r, 150));
        }
        return queries;
      };
      const queriesOf = async (work: () => Promise<unknown>): Promise<number> => {
        const before = await settled();
        await work();
        return (await settled()) - before;
      };
      return { site, counting, queriesOf, close: () => counting.$disconnect() };
    }

    const read = async <T>(path: string): Promise<T> =>
      (await http().get(`${url()}${path}`).expect(200)).body as T;
    const missing = async (path: string): Promise<unknown> =>
      (await http().get(`${url()}${path}`).expect(404)).body;
    const list = (query = '') =>
      read<{ items: FixtureRow[]; nextCursor: string | null }>(`/fixtures${query}`);
    const ids = async (query = ''): Promise<string[]> => (await list(query)).items.map((f) => f.id);
    /** Follows the cursors to the end; `between` runs after the first page. */
    async function pages(query: string, between?: () => Promise<unknown>): Promise<string[]> {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 50; i++) {
        const page: Awaited<ReturnType<typeof list>> = await list(
          `${query}${cursor === null ? '' : `&cursor=${cursor}`}`,
        );
        seen.push(...page.items.map((f) => f.id));
        cursor = page.nextCursor;
        if (cursor === null) return seen;
        if (i === 0) await between?.();
      }
      throw new Error('the pages never end');
    }

    beforeEach(async () => {
      await patchSite({ published: true, showPlayers: true });
      home = await addTeam('Home FC');
      away = await addTeam('Away FC');
      league = await addCompetition('League', [home, away]);
      freeze(NOW);
    });

    describe('fixtures', () => {
      it('shows exactly the public fields', async () => {
        const venue = await db.venue.create({
          data: {
            organisationId: orgId,
            name: 'Rufaro',
            address: 'Mbare',
            latitude: '-17.85',
            longitude: '31.03',
            capacity: 35000,
          },
        });
        const juniors = await addTeam('Juniors', { ageGroup: 'U15', gender: 'MIXED' });
        const id = await addFixture('2026-06-01T13:00:00Z', {
          awayTeamId: juniors,
          venueId: venue.id,
          round: 3,
          status: 'COMPLETED',
          homeResult: { score: 2 },
          awayResult: { score: 1 },
          resultSource: 'MANUAL',
        });
        const fixture = {
          id,
          divisionId: league.divisionId,
          divisionName: 'Premier',
          competitionName: 'League',
          sport: 'football',
          round: 3,
          home: { id: home, name: 'Home FC', gender: 'MEN', ageGroup: null, logoUrl: null },
          away: { id: juniors, name: 'Juniors', gender: 'MIXED', ageGroup: 'U15', logoUrl: null },
          venue: { name: 'Rufaro', address: 'Mbare', latitude: -17.85, longitude: 31.03 },
          kickoffAt: '2026-06-01T13:00:00.000Z',
          status: 'COMPLETED',
          homeResult: { score: 2 },
          awayResult: { score: 1 },
          verification: null,
          live: null,
          revision: 0,
        };
        expect(await list()).toEqual({ items: [fixture], nextCursor: null });
        expect(await read(`/fixtures/${id}`)).toEqual({
          ...fixture,
          lineups: null,
          timeline: [],
          pastMeetings: [],
        });
      });

      it('says whether a result is confirmed, and never by whom', async () => {
        const result = { homeResult: { score: 2 }, awayResult: { score: 1 } };
        const add = (over: object) => addFixture('2026-06-01T13:00:00Z', { ...result, ...over });
        const cases = [
          ['COMPLETED', 'provisional', 'provisional'],
          ['COMPLETED', 'confirmed', 'confirmed'],
          ['COMPLETED', 'league', 'confirmed'],
          ['COMPLETED', 'onePhone', null],
          ['COMPLETED', null, null],
          // Nothing writes these, and still nobody may read "confirmed" without a result.
          ['SCHEDULED', 'provisional', null],
          ['LIVE', 'provisional', null],
          ['POSTPONED', 'confirmed', null],
          ['CANCELLED', 'league', null],
          ['ABANDONED', 'confirmed', null],
        ] as const;
        const wanted = new Map<string, string | null>();
        for (const [status, verification, shown] of cases) {
          wanted.set(await add({ status, verification }), shown);
        }
        const { items } = await list('?limit=100');
        type Shown = { id: string; verification: string | null };
        const got = (items as unknown as Shown[]).map((f) => [f.id, f.verification]);
        expect(new Map(got as [string, string | null][])).toEqual(wanted);
        // The page of a match, and the matches that it lists.
        const [id] = [...wanted.keys()];
        const later = await addFixture('2026-06-02T13:00:00Z');
        const page = await read<Shown & { pastMeetings: Shown[] }>(`/fixtures/${later}`);
        expect(page.verification).toBeNull();
        expect(page.pastMeetings.map((f) => f.verification).sort()).toEqual(
          ['confirmed', 'confirmed', 'provisional', null, null].sort(),
        );
        expect(await read(`/fixtures/${id}`)).toMatchObject({ verification: 'provisional' });
      });

      it("upcoming keeps today's match after kickoff and called-off ones, and drops yesterday's and completed ones", async () => {
        for (const status of ['SCHEDULED', 'CANCELLED', 'ABANDONED']) {
          await addFixture('2026-06-30T21:59:59.999Z', { status });
        }
        // The first moment of the day in Harare.
        const early = await addFixture('2026-06-30T22:00:00Z');
        const started = await addFixture('2026-07-01T10:00:00Z', { status: 'LIVE' });
        const late = await addFixture('2026-07-02T10:00:00Z', { status: 'POSTPONED' });
        const abandoned = await addFixture('2026-07-01T11:00:00Z', { status: 'ABANDONED' });
        const cancelled = await addFixture('2026-07-03T10:00:00Z', { status: 'CANCELLED' });
        for (const day of ['2026-07-01', '2026-07-03']) {
          await addFixture(`${day}T11:00:00Z`, { status: 'COMPLETED' });
        }
        expect(await ids('?view=upcoming')).toEqual([early, started, abandoned, late, cancelled]);
        expect(await ids('?view=all')).toHaveLength(10);
        expect(await ids()).toEqual(await ids('?view=all'));
      });

      it('results are newest first', async () => {
        const status = 'COMPLETED';
        const b = await addFixture('2026-05-02T13:00:00Z', { status });
        const a = await addFixture('2026-05-01T13:00:00Z', { status });
        const c = await addFixture('2026-05-03T13:00:00Z', { status });
        await addFixture('2026-05-04T13:00:00Z');
        expect(await ids('?view=results')).toEqual([c, b, a]);
      });

      describe.each([
        ['upcoming', ['SCHEDULED', 'CANCELLED', 'ABANDONED']],
        ['results', ['COMPLETED']],
        ['all', ['SCHEDULED', 'COMPLETED', 'CANCELLED']],
      ])('paging %s', (view, statuses) => {
        const DAYS = ['2026-07-02', '2026-07-03', '2026-07-03', '2026-07-03', '2026-07-03'];
        const seed = async (): Promise<string[]> => {
          for (const [i, day] of [...DAYS, '2026-07-04'].entries()) {
            await addFixture(`${day}T13:00:00Z`, { status: statuses[i % statuses.length] });
          }
          return ids(`?view=${view}`);
        };

        it('neither repeats nor loses matches with equal kickoffs', async () => {
          const all = await seed();
          expect(new Set(all).size).toBe(6);
          for (const limit of [1, 2, 3, 5, 6]) {
            expect(await pages(`?view=${view}&limit=${limit}`)).toEqual(all);
          }
        });

        it('pages without gaps when a match moves between pages', async () => {
          for (const to of ['2026-07-01T13:00:00Z', '2026-07-09T13:00:00Z']) {
            await db.fixture.deleteMany({ where: { organisationId: orgId } });
            const all = await seed();
            // The last match of the first page, which its cursor points at.
            const moved = all[2] as string;
            const seen = await pages(`?view=${view}&limit=3`, () =>
              db.fixture.update({ where: { id: moved }, data: { kickoffAt: new Date(to) } }),
            );
            expect(seen.filter((id) => id !== moved)).toEqual(all.filter((id) => id !== moved));
          }
        });
      });

      it('filters by division and team, and shows nothing for what is not public', async () => {
        const third = await addTeam('Third FC');
        const cup = await addCompetition('Cup', [home, third]);
        const gone = await addCompetition('Gone', [home, away]);
        const l = await addFixture('2026-07-02T13:00:00Z');
        const c = await addFixture('2026-07-03T13:00:00Z', {
          divisionId: cup.divisionId,
          homeTeamId: third,
          awayTeamId: home,
        });
        await addFixture('2026-07-02T09:00:00Z', { divisionId: gone.divisionId });
        await archive(gone.competitionId);

        // A full page: the archived match, first by date, takes no place in it.
        expect(await ids('?limit=2')).toEqual([l, c]);
        expect(await ids(`?divisionId=${cup.divisionId}`)).toEqual([c]);
        expect(await ids(`?teamId=${home}`)).toEqual([l, c]);
        expect(await ids(`?teamId=${third}`)).toEqual([c]);
        expect(await ids(`?teamId=${away}&divisionId=${cup.divisionId}`)).toEqual([]);

        const mine = slug;
        const theirs = { team: home, division: league.divisionId };
        await newOrg();
        await patchSite({ published: true });
        const empty = { items: [], nextCursor: null };
        for (const query of [
          `divisionId=${theirs.division}`,
          `teamId=${theirs.team}`,
          'teamId=nobody',
          'teamId=',
          'divisionId=%00',
          `divisionId=${encodeURIComponent("' OR 1=1 --")}`,
          'teamId=a&teamId=b',
          'teamId[not]=x',
        ]) {
          expect(await list(`?${query}`)).toEqual(empty);
        }
        slug = mine;
        expect(await list(`?divisionId=${gone.divisionId}`)).toEqual(empty);
      });

      it.each([
        ['view=past', 'fixtures.invalidView'],
        ['view=', 'fixtures.invalidView'],
        ['view=constructor', 'fixtures.invalidView'],
        ['view=all&view=all', 'fixtures.invalidView'],
        ['limit=0', 'fixtures.invalidLimit'],
        ['limit=101', 'fixtures.invalidLimit'],
        ['limit=-1', 'fixtures.invalidLimit'],
        ['limit=1.5', 'fixtures.invalidLimit'],
        ['limit=ten', 'fixtures.invalidLimit'],
        ['limit=', 'fixtures.invalidLimit'],
        ['cursor=', 'fixtures.invalidCursor'],
        ['cursor=nope', 'fixtures.invalidCursor'],
        ['cursor=a&cursor=b', 'fixtures.invalidCursor'],
      ])('%s is 400 %s', async (query, message) => {
        const res = await http().get(`${url()}/fixtures?${query}`).expect(400);
        expect(res.body).toEqual({ message });
        expect(res.headers['cache-control']).toBe('no-store');
      });

      it('has 20 a page unless asked, and at most 100', async () => {
        await db.fixture.createMany({
          data: Array.from({ length: 101 }, (_, i) => ({
            organisationId: orgId,
            divisionId: league.divisionId,
            round: 1,
            homeTeamId: home,
            awayTeamId: away,
            kickoffAt: new Date(Date.UTC(2026, 7, 1, 0, i)),
          })),
        });
        expect(await ids()).toHaveLength(20);
        expect(await ids('?limit=100')).toHaveLength(100);
      });

      it('asks the database the same number of times for one match as for many', async () => {
        const { site, queriesOf, close } = countingSite();
        const count = () =>
          queriesOf(() => app.get(PublicMatchesService).list(site, { limit: '100' }));
        try {
          // Live without a state: their scores come from the events, for all at once.
          const live = async (more: object = {}) =>
            addEvent(await addFixture('2026-07-01T11:00:00Z', { status: 'LIVE', ...more }));
          await live();
          await count();
          const one = await count();
          expect(one).toBeGreaterThan(0);
          for (let i = 0; i < 8; i++) {
            const teams = [await addTeam(`H${i}`), await addTeam(`A${i}`)];
            const { divisionId } = await addCompetition(`Cup ${i}`, teams);
            await live({ divisionId, homeTeamId: teams[0], awayTeamId: teams[1] });
          }
          expect(await count()).toBe(one);
        } finally {
          await close();
        }
      });
    });

    it('a fixture, team or division of an archived competition is 404', async () => {
      const [x, y] = [await addTeam('Old X'), await addTeam('Old Y')];
      const old = await addCompetition('Old', [x, y]);
      const fixture = await addFixture('2026-07-02T13:00:00Z', {
        divisionId: old.divisionId,
        homeTeamId: x,
        awayTeamId: y,
      });
      const standings = `/divisions/${old.divisionId}/standings`;
      await read(`/fixtures/${fixture}`);
      await read(`/teams/${x}`);
      await read(standings);
      await archive(old.competitionId);
      expect(await missing(`/fixtures/${fixture}`)).toEqual(FIXTURE_404);
      expect(await missing(`/teams/${x}`)).toEqual(TEAM_404);
      expect(await missing(standings)).toEqual(DIVISION_404);
    });

    it("a foreign org's id is 404, like one that cannot exist", async () => {
      const fixture = await addFixture('2026-07-02T13:00:00Z');
      const theirs = { fixture, team: home, division: league.divisionId };
      // Their division is live, with statistics: its own site shows it.
      await patchSite({ published: true });
      await db.playerMatchStat.create({
        data: {
          organisationId: orgId,
          fixtureId: await addFixture('2026-06-01T12:00:00Z', { status: 'COMPLETED' }),
          playerId: await addPlayer('Theirs'),
          teamId: home,
          minutesPlayed: 90,
          stats: { goals: 1 },
        },
      });
      expect(await read(`/divisions/${theirs.division}/leaders`)).toMatchObject({
        boards: [{ stat: 'goals', rows: [{ value: 1 }] }, { stat: 'assists' }],
      });
      await newOrg();
      await patchSite({ published: true });
      for (const id of [theirs.fixture, 'nope', '%00', 'a'.repeat(200), '..%2Fx']) {
        expect(await missing(`/fixtures/${id}`)).toEqual(FIXTURE_404);
      }
      for (const id of [theirs.team, 'nope', '%00']) {
        expect(await missing(`/teams/${id}`)).toEqual(TEAM_404);
      }
      for (const id of [theirs.division, 'nope', '%00']) {
        expect(await missing(`/divisions/${id}/standings`)).toEqual(DIVISION_404);
        expect(await missing(`/divisions/${id}/leaders`)).toEqual(DIVISION_404);
      }
    });

    describe('standings', () => {
      const path = () => `/divisions/${league.divisionId}/standings`;
      const row = (teamId: string, teamName: string, position: number) => ({
        position,
        teamId,
        teamName,
        values: { P: 1, PTS: 3 },
        form: ['W'],
        streak: 'W1',
      });

      it('a table shows its columns and point changes without the reason', async () => {
        const rows = [row(home, 'Home FC', 1), row(away, 'Away FC', 2)];
        await db.standingsSnapshot.create({
          data: {
            organisationId: orgId,
            divisionId: league.divisionId,
            sourceVersion: 0,
            // More than the engine writes: none of the rest may get out.
            tables: {
              overall: rows.map((r) => ({ ...r, note: 'secret' })),
              home: [],
              away: [{ ...row(away, 'Away FC', 1), values: { P: 1, note: 'secret' } }],
              notes: 'secret',
            },
            computedAt: new Date('2026-06-30T10:00:00Z'),
          },
        });
        await db.standingAdjustment.create({
          data: {
            organisationId: orgId,
            divisionId: league.divisionId,
            teamId: away,
            column: 'PTS',
            delta: -3,
            reason: 'Fielded a secret player',
          },
        });
        const body = await read<{ columns: { key: string }[] }>(path());
        expect(body).toEqual({
          division: {
            id: league.divisionId,
            name: 'Premier',
            seasonName: '2026',
            competitionName: 'League',
            sport: 'football',
          },
          columns: expect.any(Array),
          tables: {
            overall: rows,
            home: [],
            away: [{ ...row(away, 'Away FC', 1), values: { P: 1 } }],
          },
          computedAt: '2026-06-30T10:00:00.000Z',
          includesProvisional: false,
          teams: [
            { id: away, name: 'Away FC', gender: 'MEN', ageGroup: null, logoUrl: null },
            { id: home, name: 'Home FC', gender: 'MEN', ageGroup: null, logoUrl: null },
          ],
          adjustments: [{ teamId: away, column: 'PTS', delta: -3 }],
        });
        expect(body.columns).toContainEqual({
          key: 'PTS',
          labelKey: 'sports.football.column.PTS',
          format: 'int',
        });
        for (const c of body.columns) {
          expect(Object.keys(c).sort()).toEqual(['format', 'key', 'labelKey']);
        }
        expect(JSON.stringify(body)).not.toContain('secret');
      });

      it('says when a provisional result counts in it, and only then', async () => {
        const says = async () =>
          (await read<{ includesProvisional: boolean }>(path())).includesProvisional;
        const done = {
          ...{ status: 'COMPLETED', homeResult: { score: 2 }, awayResult: { score: 1 } },
          ...{ resultSource: 'EVENTS', verification: 'provisional' },
        } as const;
        const id = await addFixture('2026-06-01T13:00:00Z', done);
        // No table yet, so nothing counts in it.
        expect(await says()).toBe(false);
        await db.standingsSnapshot.create({
          data: {
            organisationId: orgId,
            divisionId: league.divisionId,
            sourceVersion: 0,
            tables: { overall: [], home: [], away: [] },
            computedAt: new Date(),
          },
        });
        expect(await says()).toBe(true);
        for (const verification of ['confirmed', 'league', 'onePhone', null] as const) {
          await db.fixture.update({ where: { id }, data: { verification } });
          expect([verification, await says()]).toEqual([verification, false]);
        }
        // Neither one of another division, nor one that is not played.
        const cup = await addCompetition('Cup', [home, away]);
        await addFixture('2026-06-01T13:00:00Z', { ...done, divisionId: cup.divisionId });
        await addFixture('2026-06-08T13:00:00Z', { ...done, status: 'ABANDONED' });
        expect(await says()).toBe(false);
      });

      it("shows the season's own columns when it has them", async () => {
        const tableConfig = {
          columns: [{ key: 'PTS', labelKey: 'Points', kind: 'sum', expr: 'W*2', format: 'int' }],
          sort: [{ column: 'PTS', dir: 'desc' }],
        };
        await db.season.update({ where: { id: league.seasonId }, data: { tableConfig } });
        expect(await read(path())).toMatchObject({
          columns: [{ key: 'PTS', labelKey: 'Points', format: 'int' }],
        });
      });

      it('leaves out point changes that no longer apply', async () => {
        const left = await addTeam('Left the division');
        for (const [teamId, column] of [
          [left, 'PTS'],
          [home, 'OLD'],
          [home, 'PTS'],
        ] as const) {
          await db.standingAdjustment.create({
            data: {
              organisationId: orgId,
              divisionId: league.divisionId,
              teamId,
              column,
              delta: 1,
              reason: 'x',
            },
          });
        }
        expect(await read(path())).toMatchObject({
          adjustments: [{ teamId: home, column: 'PTS', delta: 1 }],
        });
      });

      it('a division with no table yet returns tables null, and reading queues nothing', async () => {
        const enqueue = jest.spyOn(StandingsQueueService.prototype, 'enqueue');
        expect(await read(path())).toMatchObject({
          tables: null,
          computedAt: null,
          adjustments: [],
        });
        expect(enqueue).not.toHaveBeenCalled();
      });
    });

    describe('leaders', () => {
      interface Row {
        rank: number;
        player: Named;
        team: { id: string; name: string };
        value: number;
      }
      interface Boards {
        boards: { stat: string; labelKey: string; rows: Row[] }[];
      }
      const path = (divisionId = league.divisionId) => `/divisions/${divisionId}/leaders`;
      const boards = async (divisionId?: string) => (await read<Boards>(path(divisionId))).boards;
      const rows = async (stat = 'goals', divisionId?: string): Promise<Row[]> =>
        (await boards(divisionId)).find((b) => b.stat === stat)!.rows;
      /** `[rank, first name, value]` of each row. */
      const table = async (stat = 'goals') =>
        (await rows(stat)).map((r) => [r.rank, r.player.name.split(' ')[0], r.value]);

      const played = (more: object = {}) =>
        addFixture('2026-06-01T12:00:00Z', { status: 'COMPLETED', ...more });
      const addStat = (
        fixtureId: string,
        playerId: string,
        stats: Record<string, number>,
        teamId = home,
      ) =>
        db.playerMatchStat.create({
          data: { organisationId: orgId, fixtureId, playerId, teamId, minutesPlayed: 90, stats },
        });
      /** Players of one completed match, by first name, with their goals. */
      async function scorers(goals: Record<string, number>, more: object = {}) {
        const fixtureId = await played();
        const ids: Record<string, string> = {};
        for (const [name, value] of Object.entries(goals)) {
          ids[name] = await addPlayer(name, more);
          await addStat(fixtureId, ids[name]!, { goals: value });
        }
        return ids;
      }

      it('leaders add up every match of the division', async () => {
        const [first, second] = [await played(), await played()];
        const tariro = await addPlayer('Tariro');
        const chipo = await addPlayer('Chipo', { displayName: 'CM' });
        await addStat(first, tariro, { goals: 2, assists: 0, yellowCards: 1 });
        await addStat(second, tariro, { goals: 1 });
        await addStat(second, chipo, { goals: 1, assists: 2 }, away);
        // Not counted: a match without a result, and another division's.
        for (const status of ['LIVE', 'ABANDONED', 'SCHEDULED']) {
          await addStat(await played({ status }), tariro, { goals: 10 });
        }
        const other = await addCompetition('Other', [home, away]);
        await addStat(await played({ divisionId: other.divisionId }), tariro, { goals: 7 });

        const ref = (id: string, name: string) => ({
          id,
          name,
          gender: 'MEN',
          ageGroup: null,
          logoUrl: null,
        });
        const res = await http().get(`${url()}${path()}`).expect(200);
        expect(res.headers['cache-control']).toBe('public, max-age=1');
        expect(res.body).toEqual({
          boards: [
            {
              stat: 'goals',
              labelKey: 'sports.football.leader.goals',
              rows: [
                {
                  rank: 1,
                  player: { id: tariro, name: 'Tariro Moyo' },
                  team: ref(home, 'Home FC'),
                  value: 3,
                },
                {
                  rank: 2,
                  player: { id: chipo, name: 'CM' },
                  team: ref(away, 'Away FC'),
                  value: 1,
                },
              ],
            },
            {
              stat: 'assists',
              labelKey: 'sports.football.leader.assists',
              rows: [
                {
                  rank: 1,
                  player: { id: chipo, name: 'CM' },
                  team: ref(away, 'Away FC'),
                  value: 2,
                },
              ],
            },
          ],
        });
        expect((await rows('goals', other.divisionId)).map((r) => r.value)).toEqual([7]);
      });

      const on = (day: string, more: object = {}) =>
        played({ kickoffAt: new Date(`2026-06-${day}T12:00:00Z`), ...more });
      const teamsAndValues = async () =>
        (await rows()).map((r) => [r.rank, r.player.name.split(' ')[0], r.team.id, r.value]);

      it('a player of two teams has one row, with the team of the latest match', async () => {
        const [tariro, chipo] = [await addPlayer('Tariro'), await addPlayer('Chipo')];
        // The later match is stored first.
        await addStat(await on('20'), tariro, { goals: 3 }, away);
        await addStat(await on('10'), tariro, { goals: 3 });
        await addStat(await on('10'), chipo, { goals: 5 });
        // Neither a match that is not completed nor one of another division moves them.
        await addStat(await on('25', { status: 'ABANDONED' }), tariro, { goals: 1 });
        const other = await addCompetition('Other', [home, away]);
        await addStat(await on('26', { divisionId: other.divisionId }), tariro, { goals: 1 });
        expect(await teamsAndValues()).toEqual([
          [1, 'Tariro', away, 6],
          [2, 'Chipo', home, 5],
        ]);

        // A later match counts for the team even when the player did nothing in it.
        await addStat(await on('28'), tariro, { goals: 0 });
        expect((await teamsAndValues())[0]).toEqual([1, 'Tariro', home, 6]);
      });

      it('of two matches at the same time, the one with the later id names the team', async () => {
        const tariro = await addPlayer('Tariro');
        const [first, second] = [await on('10'), await on('10')].sort();
        await addStat(second!, tariro, { goals: 1 }, away);
        await addStat(first!, tariro, { goals: 1 });
        expect(await teamsAndValues()).toEqual([[1, 'Tariro', away, 2]]);
      });

      it('ties share a rank: 1, 2, 2, 4', async () => {
        await scorers({ Dudu: 1, Chipo: 3, Anesu: 5, Bongani: 3, Edgar: 0 });
        expect(await table()).toEqual([
          [1, 'Anesu', 5],
          [2, 'Bongani', 3],
          [2, 'Chipo', 3],
          [4, 'Dudu', 1],
        ]);
      });

      it('gives 20 rows at most, a tie at the edge cut by name', async () => {
        const goals: Record<string, number> = {};
        for (let i = 10; i < 29; i++) goals[`P${i}`] = 100 - i;
        await scorers({ ...goals, Zed: 1, Abel: 1, Mary: 1 });
        const got = await table();
        expect(got).toHaveLength(20);
        expect(got[19]).toEqual([20, 'Abel', 1]);
      });

      it('a player who may not be named is left out, and ranks do not show the gap', async () => {
        const ids = await scorers({ Open: 2 });
        const fixtureId = await played();
        const unnamed = [
          await addPlayer('Hidden', { hiddenFromPublic: true }),
          await addPlayer('Child', CHILD),
          await addPlayer('Ageless', { dateOfBirth: null, wasInAgeGroupTeam: true }),
        ];
        for (const id of unnamed) await addStat(fixtureId, id, { goals: 9, assists: 9 });

        expect(await table()).toEqual([[1, 'Open', 2]]);
        const raw = (await http().get(`${url()}${path()}`).expect(200)).text;
        for (const hidden of [...unnamed, 'Hidden', 'Child', 'Ageless']) {
          expect(raw).not.toContain(hidden);
        }
        expect(raw).toContain(ids.Open);
        // A board that only they are on is there, and empty.
        expect(await rows('assists')).toEqual([]);
      });

      it('with player names off, boards are empty', async () => {
        await scorers({ Tariro: 2 });
        await patchSite({ showPlayers: false });
        expect((await boards()).map((b) => [b.stat, b.rows])).toEqual([
          ['goals', []],
          ['assists', []],
        ]);
      });

      it('asks as many queries for many players and clubs as for one', async () => {
        await patchSite({ published: true });
        const { site, counting, queriesOf, close } = countingSite();
        const leaders = new PublicLeadersService(app.get(SPORT_REGISTRY));
        const directory = new PublicDirectoryService({
          organisation: counting.organisation,
          forOrg: (id: string) => tenantScoped(counting, id),
        } as unknown as PrismaService);
        const boardsQueries = () => queriesOf(() => leaders.get(site, league.divisionId));
        // Without a date of birth, so that age-group teams are looked up too.
        const ageless = { dateOfBirth: null };
        try {
          await scorers({ One: 1 }, ageless);
          const one = await boardsQueries();
          const listedOne = await queriesOf(() => directory.list({ limit: '1' }));
          await scorers({ Two: 2, Three: 3, Four: 4, Five: 5 }, ageless);
          expect(await boardsQueries()).toBe(one);
          expect(await queriesOf(() => directory.list({ limit: '50' }))).toBe(listedOne);
          expect(one).toBeGreaterThan(0);
          expect(listedOne).toBeGreaterThan(0);
        } finally {
          await close();
        }
      });

      it('a sport that is gone has no boards', async () => {
        await scorers({ Tariro: 2 });
        await db.competition.update({
          where: { id: league.competitionId },
          data: { sport: 'quidditch' },
        });
        expect(await boards()).toEqual([]);
      });

      it('is 404 for an unknown or archived division', async () => {
        for (const id of ['nope', 'c'.repeat(25)]) {
          expect(await missing(path(id))).toEqual(DIVISION_404);
        }
        await archive(league.competitionId);
        expect(await missing(path())).toEqual(DIVISION_404);
      });
    });

    describe('teams', () => {
      it('lists the teams of competitions that are not archived, by name', async () => {
        const retired = await addTeam('Retired', { archivedAt: new Date() });
        await enter(league.divisionId, [retired]);
        await addTeam('Never entered');
        const old = await addTeam('Old');
        await archive((await addCompetition('Gone', [old, home])).competitionId);
        await addCompetition('Cup', [home]);
        const ref = { gender: 'MEN', ageGroup: null, logoUrl: null, sport: 'football' };
        expect(await read('/teams')).toEqual([
          { id: away, name: 'Away FC', ...ref },
          { id: home, name: 'Home FC', ...ref },
        ]);
        expect(await missing(`/teams/${old}`)).toEqual(TEAM_404);
      });

      it('an archived team has no page but keeps its place in its matches', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z');
        await db.team.update({ where: { id: away }, data: { archivedAt: new Date() } });
        expect(await missing(`/teams/${away}`)).toEqual(TEAM_404);
        expect(await read(`/fixtures/${id}`)).toMatchObject({ away: { name: 'Away FC' } });
        expect(await read(`/divisions/${league.divisionId}/standings`)).toMatchObject({
          teams: [{ id: away }, { id: home }],
        });
      });

      it('shows a team with its divisions and current squad', async () => {
        const venue = await db.venue.create({
          data: { organisationId: orgId, name: 'Rufaro', address: null, latitude: 1, longitude: 2 },
        });
        await db.team.update({ where: { id: home }, data: { homeVenueId: venue.id } });
        const last = await addSeason(league.competitionId, {
          name: '2025',
          startsOn: '2025-03-01',
          endsOn: '2025-11-30',
        });
        await enter(last.divisionId, [home]);
        const former = await addPlayer('Former');
        await addToSquad(former, home, { seasonId: last.seasonId });
        await archive((await addCompetition('Gone', [home])).competitionId);

        const unnumbered = await addPlayer('Unnumbered');
        const ten = await addPlayer('Ten', { displayName: 'Tenner' });
        await addToSquad(unnumbered);
        await addToSquad(ten, home, { shirtNumber: 10, position: 'FWD' });
        await addToSquad(await addPlayer('Other'), away);
        // The same player in a cup squad is still one player.
        const cup = await addCompetition('Cup', [home]);
        await addToSquad(ten, home, { seasonId: cup.seasonId, shirtNumber: 10, position: 'FWD' });

        const division = { name: 'Premier', competitionName: 'League' };
        expect(await read(`/teams/${home}`)).toEqual({
          id: home,
          name: 'Home FC',
          gender: 'MEN',
          ageGroup: null,
          logoUrl: null,
          sport: 'football',
          homeVenue: { name: 'Rufaro', address: null },
          divisions: [
            {
              id: cup.divisionId,
              name: 'Premier',
              competitionName: 'Cup',
              seasonName: '2026',
              current: true,
            },
            { id: league.divisionId, ...division, seasonName: '2026', current: true },
            { id: last.divisionId, ...division, seasonName: '2025', current: false },
          ],
          squad: [
            { player: { id: ten, name: 'Tenner' }, shirtNumber: 10, position: 'FWD' },
            {
              player: { id: unnumbered, name: 'Unnumbered Moyo' },
              shirtNumber: null,
              position: null,
            },
          ],
        });
      });

      it('an archived player leaves the squad but stays in past lineups and events', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        const gone = await addPlayer('Gone', { archivedAt: new Date() });
        const open = await addPlayer('Open');
        await addToSquad(gone);
        await addToSquad(open);
        await addToLineup(id, gone);
        await addEvent(id, { playerId: gone });
        const { squad } = await read<TeamBody>(`/teams/${home}`);
        expect(squad?.map((m) => m.player.id)).toEqual([open]);
        const named = { id: gone, name: 'Gone Moyo' };
        expect(await read(`/fixtures/${id}`)).toMatchObject({
          lineups: { home: [{ player: named }] },
          timeline: [{ player: named }],
        });
      });

      it('looks for age-group teams only for players without a date of birth', async () => {
        const adult = await addPlayer('Adult');
        const unknown = await addPlayer('Unknown', { dateOfBirth: null });
        const queries = async (showPlayers: boolean, playerIds: string[]) => {
          const { site, queriesOf, close } = countingSite(showPlayers);
          try {
            return await queriesOf(() => loadPublicPlayers(site, playerIds));
          } finally {
            await close();
          }
        };
        expect(await queries(false, [adult, unknown])).toBe(0);
        expect(await queries(true, [adult])).toBe(1);
        expect(await queries(true, [adult, unknown])).toBeGreaterThan(1);
      });

      it('has no squad at all while players are not shown', async () => {
        await addToSquad(await addPlayer('Open'));
        expect((await read<TeamBody>(`/teams/${home}`)).squad).toHaveLength(1);
        await db.siteSettings.update({
          where: { organisationId: orgId },
          data: { showPlayers: false },
        });
        expect((await read<TeamBody>(`/teams/${home}`)).squad).toBeNull();
      });
    });

    describe('match page', () => {
      it("a child's goal shows in the timeline without a name", async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        const child = await addPlayer('Child', CHILD);
        const adult = await addPlayer('Adult');
        await addEvent(id, { playerId: child, secondaryPlayerId: adult });
        await addEvent(id, { playerId: adult, secondaryPlayerId: child, teamId: away });
        const goal = { type: 'goal', labelKey: 'sports.football.action.goal', minute: 1, added: 0 };
        const named = { id: adult, name: 'Adult Moyo' };
        const body = await read<MatchBody>(`/fixtures/${id}`);
        expect(body.timeline).toEqual([
          { ...goal, side: 'home', player: null, secondaryPlayer: named },
          { ...goal, side: 'away', player: named, secondaryPlayer: null },
        ]);
        expect(JSON.stringify(body)).not.toContain(child);
      });

      it('voided events are left out', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        await addEvent(id, { voidedAt: new Date() });
        await addEvent(id, { type: 'yellowCard' });
        const { timeline } = await read<MatchBody>(`/fixtures/${id}`);
        expect(timeline.map((e) => e.type)).toEqual(['yellowCard']);
      });

      it('the minute is clock time rounded down plus one', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        // Logged out of order: shown in clock order.
        for (const clockMs of [5_400_000, 0, 59_999, 60_000]) await addEvent(id, { clockMs });
        const { timeline } = await read<MatchBody>(`/fixtures/${id}`);
        // An event without a period on the boundary ends the earlier one: 90+1.
        expect(timeline.map((e) => [e.minute, e.added])).toEqual([
          [1, 0],
          [1, 0],
          [2, 0],
          [90, 1],
        ]);
      });

      it('an event at 47:10 of period 1 is public as minute 45, added 3', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        // The second half starts at 45:00, so by the clock alone this would be later.
        await addEvent(id, { period: 2, clockMs: 2_730_000, type: 'yellowCard' });
        await addEvent(id, { period: 1, clockMs: 2_830_000 });
        // No period: resolved from the clock as the first half.
        await addEvent(id, { clockMs: 60_000 });
        const { timeline } = await read<MatchBody>(`/fixtures/${id}`);
        expect(timeline.map((e) => [e.type, e.minute, e.added])).toEqual([
          ['goal', 2, 0],
          ['goal', 45, 3],
          ['yellowCard', 46, 0],
        ]);
      });

      it('an event type the sport no longer has is still shown, without a label', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        await addEvent(id, { type: 'constructor', data: { note: 'secret' } });
        const body = await read<MatchBody>(`/fixtures/${id}`);
        expect(body.timeline).toEqual([
          {
            type: 'constructor',
            labelKey: null,
            side: 'home',
            minute: 1,
            added: 0,
            player: null,
            secondaryPlayer: null,
          },
        ]);
        expect(JSON.stringify(body)).not.toContain('secret');
      });

      it('a hidden player is missing from the squad and unnamed in the lineup', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z');
        const open = await addPlayer('Open');
        const hidden = await addPlayer('Hidden', { hiddenFromPublic: true });
        await addToSquad(open, home, { shirtNumber: 7 });
        await addToSquad(hidden, home, { shirtNumber: 9 });
        await addToLineup(id, open, { starter: false, shirtNumber: 7 });
        await addToLineup(id, hidden, { shirtNumber: 9, position: 'FWD' });

        const team = await read<TeamBody>(`/teams/${home}`);
        expect(team.squad?.map((m) => m.player.id)).toEqual([open]);
        const body = await read<MatchBody>(`/fixtures/${id}`);
        expect(body.lineups).toEqual({
          home: [
            { player: null, starter: true, shirtNumber: 9, position: 'FWD' },
            {
              player: { id: open, name: 'Open Moyo' },
              starter: false,
              shirtNumber: 7,
              position: null,
            },
          ],
          away: [],
        });
        for (const answer of [team, body]) expect(JSON.stringify(answer)).not.toContain(hidden);
      });

      it('a player of unknown age is unnamed once in any age-group squad, whatever the match', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z');
        const unknown = await addPlayer('Unknown', { dateOfBirth: null });
        await addToLineup(id, unknown);
        const inLineup = async () =>
          (await read<MatchBody>(`/fixtures/${id}`)).lineups?.home.map((e) => e.player);
        expect(await inLineup()).toEqual([{ id: unknown, name: 'Unknown Moyo' }]);

        // Blank is no age group.
        await addToSquad(unknown, await addTeam('Blank', { ageGroup: '  ' }));
        expect(await inLineup()).toEqual([{ id: unknown, name: 'Unknown Moyo' }]);

        // Years ago, in a team and a competition that are both archived.
        const juniors = await addTeam('Juniors', { ageGroup: 'U15', archivedAt: new Date() });
        const gone = await addCompetition('Gone', [juniors]);
        await addToSquad(unknown, juniors, { seasonId: gone.seasonId });
        await archive(gone.competitionId);
        expect(await inLineup()).toEqual([null]);
      });

      describe('a player who is in no squad of an age-group team, but played for one', () => {
        let juniors: string;
        let juniorMatch: string;
        let seniorMatch: string;

        beforeEach(async () => {
          juniors = await addTeam('Juniors', { ageGroup: 'U15' });
          juniorMatch = await addFixture('2026-05-01T13:00:00Z', { awayTeamId: juniors });
          seniorMatch = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        });

        /** Puts the player in a senior squad, lineup and timeline; reads every place that could name them. */
        async function shownNames(playerId: string): Promise<(string | null | undefined)[]> {
          await addToSquad(playerId);
          await addToLineup(seniorMatch, playerId);
          await addEvent(seniorMatch, { playerId, secondaryPlayerId: playerId });
          const team = await read<TeamBody>(`/teams/${home}`);
          const senior = await read<MatchBody>(`/fixtures/${seniorMatch}`);
          const junior = await read<MatchBody>(`/fixtures/${juniorMatch}`);
          const names = [
            team.squad?.[0]?.player.name ?? null,
            senior.lineups?.home[0]?.player?.name ?? null,
            senior.timeline[0]?.player?.name ?? null,
            senior.timeline[0]?.secondaryPlayer?.name ?? null,
            ...[...(junior.lineups?.home ?? []), ...(junior.lineups?.away ?? [])].map(
              (e) => e.player?.name ?? null,
            ),
            ...junior.timeline.flatMap((e) => [
              e.player?.name ?? null,
              e.secondaryPlayer?.name ?? null,
            ]),
          ];
          if (names.every((n) => n === null)) {
            expect(JSON.stringify([team, senior, junior])).not.toContain(playerId);
          }
          return names;
        }
        const NOBODY = { dateOfBirth: null };

        it('is unnamed everywhere after a lineup, when their age is unknown', async () => {
          const player = await addPlayer('Unknown', NOBODY);
          await addToLineup(juniorMatch, player, { teamId: juniors });
          expect(await shownNames(player)).toEqual([null, null, null, null, null]);
        });

        it.each(['playerId', 'secondaryPlayerId'])(
          'is unnamed everywhere after an event as %s, when their age is unknown',
          async (role) => {
            const player = await addPlayer('Unknown', NOBODY);
            await addEvent(juniorMatch, { teamId: juniors, [role]: player });
            expect(await shownNames(player)).toEqual([null, null, null, null, null, null]);
          },
        );

        it('is named when known to be an adult', async () => {
          const player = await addPlayer('Adult');
          await addToLineup(juniorMatch, player, { teamId: juniors });
          await addEvent(juniorMatch, { teamId: juniors, playerId: player });
          const name = 'Adult Moyo';
          expect(await shownNames(player)).toEqual([name, name, name, name, name, name, null]);
        });

        it('an opponent of the age-group team is named', async () => {
          const player = await addPlayer('Opponent', NOBODY);
          await addToLineup(juniorMatch, player, { teamId: home });
          await addEvent(juniorMatch, { teamId: home, playerId: player });
          const name = 'Opponent Moyo';
          expect(await shownNames(player)).toEqual([name, name, name, name, name, name, null]);
        });
      });

      it("judges age by the date in the organisation's timezone", async () => {
        const id = await addFixture('2026-06-01T13:00:00Z');
        const player = await addPlayer('Almost', { dateOfBirth: new Date('2008-07-02') });
        await addToLineup(id, player);
        const names = async () =>
          (await read<MatchBody>(`/fixtures/${id}`)).lineups?.home.map((e) => e.player?.name);
        freeze('2026-07-01T21:59:00Z');
        expect(await names()).toEqual([undefined]);
        freeze('2026-07-01T22:01:00Z');
        expect(await names()).toEqual(['Almost Moyo']);
      });

      it('while players are not shown, the lineup and timeline keep their shape', async () => {
        const id = await addFixture('2026-06-01T13:00:00Z', { status: 'LIVE' });
        const adult = await addPlayer('Adult');
        await addToLineup(id, adult, { shirtNumber: 4 });
        await addEvent(id, { playerId: adult });
        await db.siteSettings.update({
          where: { organisationId: orgId },
          data: { showPlayers: false },
        });
        const body = await read<MatchBody>(`/fixtures/${id}`);
        expect(body.lineups?.home).toEqual([
          { player: null, starter: true, shirtNumber: 4, position: null },
        ]);
        expect(body.timeline).toMatchObject([{ type: 'goal', player: null }]);
        expect(JSON.stringify(body)).not.toContain(adult);
      });

      it('past meetings are the last 5 completed matches between the two teams, either way round, before this kickoff', async () => {
        const status = 'COMPLETED';
        const swapped = { homeTeamId: away, awayTeamId: home, status };
        const third = await addTeam('Third FC');
        const gone = await addCompetition('Gone', [home, away]);
        const cup = await addCompetition('Cup', [home, away]);
        const expected: string[] = [];
        for (let day = 1; day <= 6; day++) {
          expected.unshift(
            await addFixture(`2026-05-0${day}T13:00:00Z`, {
              status,
              ...(day % 2 === 0 ? swapped : {}),
              ...(day === 3 ? { divisionId: cup.divisionId } : {}),
            }),
          );
        }
        await addFixture('2026-05-10T13:00:00Z');
        await addFixture('2026-05-11T13:00:00Z', { status, awayTeamId: third });
        await addFixture('2026-05-12T13:00:00Z', { status, divisionId: gone.divisionId });
        await archive(gone.competitionId);
        const id = await addFixture('2026-06-01T13:00:00Z', { status });
        await addFixture('2026-06-01T13:00:00Z', { status });
        await addFixture('2026-06-02T13:00:00Z', { status });
        const { pastMeetings } = await read<MatchBody>(`/fixtures/${id}`);
        expect(pastMeetings.map((f) => f.id)).toEqual(expected.slice(0, 5));
        expect(Object.keys(pastMeetings[0] ?? {}).sort()).toEqual(
          Object.keys((await list()).items[0] ?? {}).sort(),
        );
      });
    });
  });

  describe('errors are never cached', () => {
    it('whatever goes wrong under /v1/public', async () => {
      await patchSite({ published: true });
      for (const [path, status] of [
        ['/v1/public', 404],
        ['/v1/public/nothing-here', 404],
        [`${url()}/nothing-here`, 404],
        ['/v1/public/sites/%E0%A4%A', 400],
        ['/v1/public/media/nope', 404],
      ] as const) {
        const res = await http().get(path).expect(status);
        expect(res.headers['cache-control']).toBe('no-store');
      }
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(app.get(PublicSitesService), 'get').mockRejectedValue(new Error('secret detail'));
      const res = await http().get(url()).expect(500);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).not.toContain('secret');
    });
  });

  describe('rate limit', () => {
    const LIMIT = 3;
    const apps: INestApplication[] = [];

    /** An app of its own with a low limit. */
    async function limited(env: NodeJS.ProcessEnv = {}): Promise<INestApplication> {
      const a = await createApp(
        loadConfig({
          ...process.env,
          PUBLIC_RATE_LIMIT: String(LIMIT),
          INTERNAL_API_TOKEN: TOKEN,
          ...env,
        }),
      );
      apps.push(a);
      return a;
    }
    /** Statuses of `count` requests, one after another. */
    async function statuses(
      a: INestApplication,
      count: number,
      headers: (i: number) => Record<string, string> = () => ({}),
      path = url(),
    ): Promise<number[]> {
      const out: number[] = [];
      for (let i = 0; i < count; i++) out.push((await http(a).get(path).set(headers(i))).status);
      return out;
    }

    beforeEach(async () => {
      await patchSite({ published: true });
      await clearRateKeys();
      // A minute that cannot end halfway through a test.
      freeze(Date.now());
    });
    afterEach(async () => {
      await Promise.all(apps.splice(0).map((a) => a.close()));
      await clearRateKeys();
    });

    it('limits one client and tells it when to retry', async () => {
      const a = await limited();
      expect(await statuses(a, LIMIT)).toEqual([200, 200, 200]);
      const res = await http(a).get(url()).expect(429);
      expect(res.body).toEqual({ message: 'rate.limited' });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['access-control-allow-origin']).toBe('*');
      const retry = Number(res.headers['retry-after']);
      expect(retry).toBeGreaterThanOrEqual(1);
      expect(retry).toBeLessThanOrEqual(60);

      const key = `ss-test:rl:127.0.0.1:${Math.floor(Date.now() / 60_000)}`;
      expect(await redis.keys(RATE_KEYS)).toEqual([key]);
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);

      // The next minute starts again.
      freeze(Date.now() + 60_000);
      await http(a).get(url()).expect(200);
    });

    it('counts requests that arrive together', async () => {
      const a = await limited();
      await a.listen(0);
      const all = await Promise.all(Array.from({ length: 12 }, () => http(a).get(url())));
      expect(all.filter((r) => r.status === 200)).toHaveLength(LIMIT);
      expect(all.filter((r) => r.status === 429)).toHaveLength(12 - LIMIT);
    });

    it('limits probing for sites and images too', async () => {
      const a = await limited();
      expect(await statuses(a, LIMIT, undefined, url('no-such-league'))).toEqual([404, 404, 404]);
      await http(a).get(url('no-such-league')).expect(429);
      await http(a).get('/v1/public/media/nope').expect(429);
      // Nothing else is limited.
      await http(a).get('/v1/me').expect(401);
      await http(a).get('/health').expect(200);
    });

    it('limits the directory too', async () => {
      const a = await limited();
      const got = await statuses(a, LIMIT + 1, undefined, '/v1/public/directory');
      expect(got).toEqual([200, 200, 200, 429]);
    });

    it("the web server's token is not limited", async () => {
      const a = await limited();
      const ok = await statuses(a, LIMIT + 2, () => ({ 'x-internal-token': TOKEN }));
      expect(ok).toEqual([200, 200, 200, 200, 200]);
      expect(await redis.keys(RATE_KEYS)).toEqual([]);
    });

    it('a wrong token is limited', async () => {
      const a = await limited();
      const wrong = [`${TOKEN}x`, TOKEN.slice(1), '', 'undefined'];
      const got = await statuses(a, 4, (i) => ({ 'x-internal-token': wrong[i] ?? '' }));
      expect(got).toEqual([200, 200, 200, 429]);
    });

    it('without a configured token nobody is exempt', async () => {
      const a = await limited({ INTERNAL_API_TOKEN: '' });
      const sent = ['', 'undefined', TOKEN, ''];
      const got = await statuses(a, 4, (i) => ({ 'x-internal-token': sent[i] ?? '' }));
      expect(got).toEqual([200, 200, 200, 429]);
    });

    it('a forged X-Forwarded-For does not reset the limit', async () => {
      const a = await limited({ TRUST_PROXY: '0' });
      const got = await statuses(a, 4, (i) => ({ 'x-forwarded-for': `203.0.113.${i}` }));
      expect(got).toEqual([200, 200, 200, 429]);
    });

    it('behind one proxy, only the address that proxy added counts', async () => {
      const a = await limited({ TRUST_PROXY: '1' });
      const from = (real: string) => (i: number) => ({
        'x-forwarded-for': `203.0.113.${i}, ${real}`,
      });
      expect(await statuses(a, 4, from('198.51.100.1'))).toEqual([200, 200, 200, 429]);
      expect(await statuses(a, 1, from('198.51.100.2'))).toEqual([200]);
    });

    it('keeps answering when Redis is down', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const a = await limited({ REDIS_URL: 'redis://127.0.0.1:1' });
      expect(await statuses(a, LIMIT + 2)).toEqual([200, 200, 200, 200, 200]);
      // The live scores say so too, for themselves.
      const own = warn.mock.calls.filter(([text]) => String(text).includes('not rate limited'));
      expect(own).toHaveLength(1);
    });

    it('keeps answering, soon, when Redis accepts connections but never replies', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const sockets = new Set<Socket>();
      const silent: Server = createServer((s) => sockets.add(s.on('error', () => undefined)));
      await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
      const { port } = silent.address() as AddressInfo;
      const a = await limited({ REDIS_URL: `redis://127.0.0.1:${port}` });
      const started = performance.now();
      expect(await statuses(a, LIMIT + 1)).toEqual([200, 200, 200, 200]);
      expect(performance.now() - started).toBeLessThan(3000);
      await Promise.all(apps.splice(0).map((x) => x.close()));
      sockets.forEach((s) => s.destroy());
      await new Promise((done) => silent.close(done));
    });
  });

  describe('other websites', () => {
    const cors = (headers: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(headers).filter(([k]) => k.startsWith('access-control-') || k === 'vary'),
      );
    const preflight = (path: string, method: string) =>
      http()
        .options(path)
        .set('Origin', EVIL)
        .set('Access-Control-Request-Method', method)
        .set('Access-Control-Request-Headers', 'authorization');

    it('any website may read public data, but not the rest of the API', async () => {
      await patchSite({ published: true });
      // Express matches paths whatever their case, so CORS has to as well.
      for (const path of [url(), url('no-such-league'), `/V1/Public/sites/${slug}`]) {
        const res = await http().get(path).set('Origin', EVIL);
        expect(cors(res.headers)).toEqual({
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'Retry-After',
        });
      }
      const own = {
        'access-control-allow-origin': process.env.WEB_ORIGIN,
        vary: 'Origin',
      };
      for (const path of ['/v1/me', '/v1/sports', '/v1/nothing', '/health', '/v1/publicity']) {
        expect(cors((await http().get(path).set('Origin', EVIL)).headers)).toEqual(own);
      }
    });

    it('a preflight allows GET without credentials on public routes only', async () => {
      const open = await preflight(url(), 'POST').expect(204);
      expect(cors(open.headers)).toEqual({
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET',
        'access-control-allow-headers': '*',
        'access-control-expose-headers': 'Retry-After',
      });
      const rest = await preflight('/v1/orgs', 'POST').expect(204);
      expect(cors(rest.headers)).toEqual({
        'access-control-allow-origin': process.env.WEB_ORIGIN,
        'access-control-allow-methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
        'access-control-allow-headers': 'authorization',
        vary: 'Origin, Access-Control-Request-Headers',
      });
    });
  });

  describe('the router', () => {
    it('only GET exists under /v1/public', () => {
      const routes = listRoutes(app).filter((r) => /^\/v1\/public(\/|$)/i.test(r.path));
      expect(routes.length).toBeGreaterThanOrEqual(3);
      expect(routes.filter((r) => r.method !== 'GET')).toEqual([]);
    });

    it('every route outside public, auth, health, sports and media needs a token', async () => {
      const open = /^\/(health$|v1\/(public|auth|sports)(\/|$))/;
      // Registering a fan's phone is open; what a phone does next needs its secret.
      const closed = listRoutes(app).filter(
        (r) => !open.test(r.path) && !(r.method === 'POST' && r.path === '/v1/devices'),
      );
      expect(closed.length).toBeGreaterThan(40);
      for (const { method, path } of closed) {
        const call = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        const res = await http()[call](path.replace(/:\w+/g, 'x'));
        expect({ method, path, status: res.status }).toEqual({ method, path, status: 401 });
      }
    });
  });
});
