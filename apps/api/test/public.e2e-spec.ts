import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import Redis from 'ioredis';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { PublicSitesService } from '../src/public/public-sites.service';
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
      expect(warn).toHaveBeenCalledTimes(1);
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
      const closed = listRoutes(app).filter((r) => !open.test(r.path));
      expect(closed.length).toBeGreaterThan(40);
      for (const { method, path } of closed) {
        const call = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        const res = await http()[call](path.replace(/:\w+/g, 'x'));
        expect({ method, path, status: res.status }).toEqual({ method, path, status: 401 });
      }
    });
  });
});
