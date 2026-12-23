import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import Redis from 'ioredis';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

const RATE_KEYS = 'ss-test:rl:*';
const LIMIT = 5;

interface Phone {
  deviceId: string;
  secret: string;
}
interface FollowBody {
  slug: string;
  kind: string;
  targetId: string;
}
interface Site {
  orgId: string;
  slug: string;
  team: string;
  competition: string;
  fixture: string;
}

/** Freezes the clock the API reads; timers, sockets and promises keep running. */
function freeze(now: number): void {
  jest.useFakeTimers({
    now,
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

const credential = (p: Phone) => `${p.deviceId}.${p.secret}`;
const device = (p: Phone): [string, string] => ['x-device', credential(p)];

describe('Devices: anonymous phones, their limits and follows', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let redis: Redis;
  let owner: RegisteredUser;
  let site: Site;
  let second: Site;
  let hidden: Site;
  const apps: INestApplication[] = [];
  let seq = 0;

  const http = (a: INestApplication = app) => request(a.getHttpServer());

  async function post(orgId: string, path: string, body: object): Promise<string> {
    const res = await http()
      .post(`/v1/orgs/${orgId}${path}`)
      .set(...bearer(owner.accessToken))
      .send(body)
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function mkSite(published = true): Promise<Site> {
    const slug = uniqueSlug('fans');
    const created = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'Fans', slug, countryCode: 'ZW' })
      .expect(201);
    const orgId = (created.body as { id: string }).id;
    const competition = await post(orgId, '/competitions', { name: 'Cup', sport: 'football' });
    const season = await post(orgId, `/competitions/${competition}/seasons`, {
      name: '2027',
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const division = await post(orgId, `/seasons/${season}/divisions`, { name: 'One' });
    const mkTeam = () =>
      post(orgId, '/teams', { name: `Team ${++seq}`, sport: 'football', gender: 'MEN' });
    const [team, away] = [await mkTeam(), await mkTeam()];
    await http()
      .put(`/v1/orgs/${orgId}/divisions/${division}/teams`)
      .set(...bearer(owner.accessToken))
      .send({ teamIds: [team, away] })
      .expect(200);
    const fixture = await post(orgId, `/divisions/${division}/fixtures`, {
      round: 1,
      homeTeamId: team,
      awayTeamId: away,
      kickoffDate: '2027-04-03',
      kickoffTime: '15:00',
    });
    await http()
      .patch(`/v1/orgs/${orgId}/site`)
      .set(...bearer(owner.accessToken))
      .send({ published })
      .expect(200);
    return { orgId, slug, team, competition, fixture };
  }

  async function register(a: INestApplication = app): Promise<Phone> {
    const res = await http(a)
      .post('/v1/devices')
      .send({ platform: 'android', locale: 'en' })
      .expect(201);
    return res.body as Phone;
  }

  const follow = (s: Site, kind: 'TEAM' | 'COMPETITION' | 'FIXTURE', targetId?: string) => ({
    slug: s.slug,
    kind,
    targetId: targetId ?? { TEAM: s.team, COMPETITION: s.competition, FIXTURE: s.fixture }[kind],
  });
  const putFollows = (p: Phone, follows: unknown) =>
    http()
      .put('/v1/devices/me/follows')
      .set(...device(p))
      .send({ follows });
  const getFollows = async (p: Phone, a: INestApplication = app) =>
    (
      await http(a)
        .get('/v1/devices/me/follows')
        .set(...device(p))
        .expect(200)
    ).body as FollowBody[];
  const patch = (p: Phone, body: object) =>
    http()
      .patch('/v1/devices/me')
      .set(...device(p))
      .send(body);
  const row = (p: Phone) => db.device.findUniqueOrThrow({ where: { id: p.deviceId } });
  const sorted = (follows: FollowBody[]) =>
    [...follows].sort((a, b) =>
      `${a.slug} ${a.kind} ${a.targetId}`.localeCompare(`${b.slug} ${b.kind} ${b.targetId}`),
    );

  async function clearRateKeys(): Promise<void> {
    const keys = await redis.keys(RATE_KEYS);
    if (keys.length > 0) await redis.del(...keys);
  }

  /** An app of its own with low limits. */
  async function limited(env: NodeJS.ProcessEnv = {}): Promise<INestApplication> {
    const a = await createApp(
      loadConfig({ ...process.env, PUBLIC_RATE_LIMIT: String(LIMIT), ...env }),
    );
    apps.push(a);
    return a;
  }
  async function statuses(
    a: INestApplication,
    count: number,
    headers: Record<string, string> = {},
  ): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      out.push((await http(a).get(`/v1/public/sites/${site.slug}`).set(headers)).status);
    }
    return out;
  }

  beforeAll(async () => {
    app = await createApp(loadConfig());
    await app.listen(0);
    db = new PrismaClient();
    redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
    owner = await registerUser(app);
    site = await mkSite();
    second = await mkSite();
    hidden = await mkSite(false);
  });

  beforeEach(clearRateKeys);
  afterEach(async () => {
    jest.useRealTimers();
    await Promise.all(apps.splice(0).map((a) => a.close()));
  });
  afterAll(async () => {
    await clearRateKeys();
    await redis.quit();
    await db.$disconnect();
    await app.close();
  });

  describe('registering', () => {
    it('gives an id and a secret, and the secret is stored only as a hash', async () => {
      const phone = await register();
      expect(Object.keys(phone).sort()).toEqual(['deviceId', 'secret']);
      expect(phone.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const stored = await row(phone);
      expect(stored.secretHash).toBe(createHash('sha256').update(phone.secret).digest('hex'));
      expect(JSON.stringify(stored)).not.toContain(phone.secret);
      expect(stored).toMatchObject({ platform: 'android', locale: 'en', pushToken: null });
    });

    it.each([
      [{ platform: 'windows', locale: 'en' }],
      [{ platform: 'ios', locale: 'fr' }],
      [{ platform: 'ios' }],
      [{ platform: 'ios', locale: 'en', pushToken: 'ExpoPushToken[abc]' }],
    ])('refuses %j', async (body) => {
      await http().post('/v1/devices').send(body).expect(400);
    });

    it('registering is limited per address', async () => {
      freeze(Date.now());
      const a = await limited({ DEVICE_REGISTRATION_LIMIT: '2', TRUST_PROXY: '1' });
      const from = (ip: string) =>
        http(a)
          .post('/v1/devices')
          .set('x-forwarded-for', ip)
          .send({ platform: 'ios', locale: 'sn' });
      await from('203.0.113.1').expect(201);
      await from('203.0.113.1').expect(201);
      const res = await from('203.0.113.1').expect(429);
      expect(res.body).toEqual({ message: 'rate.limited' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(3600);
      await from('203.0.113.2').expect(201);
    });
  });

  describe('limits', () => {
    beforeEach(() => freeze(Date.now()));

    it('two phones behind one address each get the full limit', async () => {
      const [one, two] = [await register(), await register()];
      const a = await limited();
      for (const phone of [one, two]) {
        expect(await statuses(a, LIMIT + 1, { 'x-device': credential(phone) })).toEqual([
          200, 200, 200, 200, 200, 429,
        ]);
      }
      // Nor did they use up what the address has without a phone.
      expect(await statuses(a, LIMIT + 1)).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it('a wrong secret counts against the address, not the phone', async () => {
      const [phone, other] = [await register(), await register()];
      const a = await limited();
      const wrong = { 'x-device': `${phone.deviceId}.${other.secret}` };
      expect(await statuses(a, LIMIT, wrong)).toEqual([200, 200, 200, 200, 200]);
      // The address is used up: by the wrong secret, by nonsense and by no header alike.
      for (const headers of [wrong, { 'x-device': 'nonsense' }, {}] as Record<string, string>[]) {
        expect(await statuses(a, 1, headers)).toEqual([429]);
      }
      expect(await statuses(a, LIMIT, { 'x-device': credential(phone) })).toEqual([
        200, 200, 200, 200, 200,
      ]);
    });
  });

  describe('who may', () => {
    it('needs the right secret on every route of a phone', async () => {
      const [phone, other] = [await register(), await register()];
      const headers = [
        undefined,
        'nonsense',
        phone.deviceId,
        `${phone.deviceId}.${other.secret}`,
        `${other.deviceId}.${phone.secret}`,
        `${credential(phone)}x`,
      ];
      for (const header of headers) {
        const set: Record<string, string> = header === undefined ? {} : { 'x-device': header };
        for (const call of [
          http().patch('/v1/devices/me').send({ locale: 'sn' }),
          http().delete('/v1/devices/me'),
          http().get('/v1/devices/me/follows'),
          http().put('/v1/devices/me/follows').send({ follows: [] }),
        ]) {
          const res = await call.set(set).expect(401);
          expect(res.body).toEqual({ message: 'devices.unauthorized' });
        }
      }
      expect(await row(phone)).toMatchObject({ locale: 'en' });
    });

    it('a phone cannot read another’s follows', async () => {
      const [mine, theirs] = [await register(), await register()];
      await putFollows(mine, [follow(site, 'TEAM')]).expect(200);
      expect(await getFollows(theirs)).toEqual([]);
      await putFollows(theirs, []).expect(200);
      expect(await getFollows(mine)).toEqual([follow(site, 'TEAM')]);
    });
  });

  describe('push token and locale', () => {
    const token = () => `ExponentPushToken[${uniqueSlug('t')}]`;

    it('changes them', async () => {
      const phone = await register();
      const pushToken = token();
      await patch(phone, { pushToken, locale: 'nd' }).expect(204);
      expect(await row(phone)).toMatchObject({ pushToken, locale: 'nd' });
      await patch(phone, {}).expect(204);
      expect(await row(phone)).toMatchObject({ pushToken, locale: 'nd' });
      await patch(phone, { pushToken: null }).expect(204);
      expect(await row(phone)).toMatchObject({ pushToken: null, locale: 'nd' });
    });

    it.each([
      [{ pushToken: 'abc' }],
      [{ pushToken: '' }],
      [{ pushToken: 'ExponentPushToken[]' }],
      [{ pushToken: `ExpoPushToken[${'a'.repeat(200)}]` }],
      [{ pushToken: 'ExpoPushToken[a b]' }],
      [{ pushToken: 7 }],
      [{ locale: 'fr' }],
      [{ locale: null }],
      [{ platform: 'ios' }],
    ])('refuses %j', async (body) => {
      await patch(await register(), body).expect(400);
    });

    it('a push token moves to the phone that registered it last', async () => {
      const [old, next] = [await register(), await register()];
      const pushToken = token();
      await patch(old, { pushToken }).expect(204);
      await patch(next, { pushToken }).expect(204);
      expect((await row(old)).pushToken).toBeNull();
      expect((await row(next)).pushToken).toBe(pushToken);
    });

    it('a phone deleted elsewhere is refused, and takes no token with it', async () => {
      const [holder, gone] = [await register(), await register()];
      const pushToken = token();
      await patch(holder, { pushToken }).expect(204);
      // Still remembered by this process when another one deletes it.
      await getFollows(gone);
      await db.device.delete({ where: { id: gone.deviceId } });
      for (const body of [{ pushToken }, { locale: 'sn' }, {}]) {
        const res = await patch(gone, body).expect(401);
        expect(res.body).toEqual({ message: 'devices.unauthorized' });
      }
      expect((await row(holder)).pushToken).toBe(pushToken);
    });

    it('two phones swapping tokens at once both succeed', async () => {
      const phones = [await register(), await register()];
      const tokens = [token(), token()];
      await patch(phones[0]!, { pushToken: tokens[0] }).expect(204);
      await patch(phones[1]!, { pushToken: tokens[1] }).expect(204);
      for (let round = 1; round <= 40; round++) {
        const results = await Promise.all(
          phones.map((p, i) => patch(p, { pushToken: tokens[(i + round) % 2] })),
        );
        expect(results.map((r) => r.status)).toEqual([204, 204]);
      }
    });

    it('two phones claiming one token at once leave it with exactly one', async () => {
      const phones = [await register(), await register(), await register()];
      const pushToken = token();
      const results = await Promise.all(phones.map((p) => patch(p, { pushToken })));
      expect(results.map((r) => r.status)).toEqual([204, 204, 204]);
      expect(await db.device.count({ where: { pushToken } })).toBe(1);
    });
  });

  describe('follows', () => {
    it('replaces them, across organisations, merging duplicates', async () => {
      const phone = await register();
      const all = sorted([
        follow(site, 'TEAM'),
        follow(site, 'COMPETITION'),
        follow(site, 'FIXTURE'),
        follow(second, 'TEAM'),
      ]);
      const res = await putFollows(phone, [...all, follow(second, 'TEAM')]).expect(200);
      expect(sorted(res.body as FollowBody[])).toEqual(all);
      expect(sorted(await getFollows(phone))).toEqual(all);
      const rows = await db.follow.findMany({ where: { deviceId: phone.deviceId } });
      expect(rows.map((r) => r.organisationId).sort()).toEqual(
        [site.orgId, site.orgId, site.orgId, second.orgId].sort(),
      );

      const less = await putFollows(phone, [follow(second, 'FIXTURE')]).expect(200);
      expect(less.body).toEqual([follow(second, 'FIXTURE')]);
      expect(await getFollows(phone)).toEqual([follow(second, 'FIXTURE')]);
      await putFollows(phone, []).expect(200);
      expect(await db.follow.count({ where: { deviceId: phone.deviceId } })).toBe(0);
    });

    it('follows of an unpublished site are dropped', async () => {
      const phone = await register();
      const res = await putFollows(phone, [
        follow(hidden, 'TEAM'),
        follow(hidden, 'COMPETITION'),
        follow(site, 'TEAM'),
      ]).expect(200);
      expect(res.body).toEqual([follow(site, 'TEAM')]);
      expect(await db.follow.count({ where: { organisationId: hidden.orgId } })).toBe(0);
    });

    it('unknown, foreign and archived targets are dropped', async () => {
      const phone = await register();
      const gone = await mkSite();
      await db.team.update({ where: { id: gone.team }, data: { archivedAt: new Date() } });
      const old = await mkSite();
      await db.competition.update({
        where: { id: old.competition },
        data: { archivedAt: new Date() },
      });
      // A team of no competition is not on the public site.
      const idle = await post(site.orgId, '/teams', {
        name: `Idle ${++seq}`,
        sport: 'football',
        gender: 'MEN',
      });
      const res = await putFollows(phone, [
        follow(gone, 'TEAM'),
        follow(old, 'TEAM'),
        follow(old, 'COMPETITION'),
        follow(old, 'FIXTURE'),
        follow(site, 'TEAM', idle),
        follow(site, 'TEAM', 'nothing'),
        follow(site, 'TEAM', second.team),
        follow(site, 'FIXTURE', site.team),
        { slug: 'no-such-league', kind: 'TEAM', targetId: site.team },
        { slug: 'NOT A SLUG', kind: 'TEAM', targetId: site.team },
        follow(site, 'COMPETITION'),
      ]).expect(200);
      expect(res.body).toEqual([follow(site, 'COMPETITION')]);
    });

    it('leaves out what has gone from the public site since', async () => {
      const phone = await register();
      const later = await mkSite();
      await putFollows(phone, [follow(later, 'TEAM'), follow(site, 'TEAM')]).expect(200);
      await http()
        .patch(`/v1/orgs/${later.orgId}/site`)
        .set(...bearer(owner.accessToken))
        .send({ published: false })
        .expect(200);
      expect(await getFollows(phone)).toEqual([follow(site, 'TEAM')]);
    });

    it('a slug that is now reserved has no public site, for reading as for writing', async () => {
      const phone = await register();
      const taken = await mkSite();
      await putFollows(phone, [follow(taken, 'TEAM'), follow(site, 'TEAM')]).expect(200);
      // As for an organisation older than the reservation of its slug.
      const rename = (slug: string) =>
        db.organisation.update({ where: { id: taken.orgId }, data: { slug } });
      await rename('support');
      try {
        await http().get('/v1/public/sites/support').expect(404);
        expect(await getFollows(phone)).toEqual([follow(site, 'TEAM')]);
        const res = await putFollows(phone, [
          { ...follow(taken, 'TEAM'), slug: 'support' },
          // Not a slug at all, and not something to ask the database about.
          { ...follow(taken, 'TEAM'), slug: 'a\u0000b' },
        ]).expect(200);
        expect(res.body).toEqual([]);
      } finally {
        await rename(taken.slug);
      }
    });

    it('takes 200 and no more', async () => {
      const phone = await register();
      const many = (n: number) => Array.from({ length: n }, () => follow(site, 'TEAM'));
      await putFollows(phone, many(200)).expect(200);
      await putFollows(phone, many(201)).expect(400);
      expect(await getFollows(phone)).toEqual([follow(site, 'TEAM')]);
    });

    it.each([
      [undefined],
      [null],
      [{}],
      [[null]],
      [[[]]],
      [['x']],
      [[{ slug: 'a', kind: 'PLAYER', targetId: 'x' }]],
      [[{ slug: 'a', kind: 'TEAM' }]],
      [[{ slug: 'a', kind: 'TEAM', targetId: 7 }]],
      [[{ slug: 'a', kind: 'TEAM', targetId: 'x', organisationId: 'y' }]],
    ])('refuses follows %j and keeps the list', async (follows) => {
      const phone = await register();
      await putFollows(phone, [follow(site, 'TEAM')]).expect(200);
      await putFollows(phone, follows).expect(400);
      expect(await getFollows(phone)).toEqual([follow(site, 'TEAM')]);
    });

    it('two replacements at once never mix', async () => {
      const phone = await register();
      const lists = [
        sorted([follow(site, 'TEAM'), follow(second, 'TEAM')]),
        sorted([follow(site, 'COMPETITION'), follow(second, 'COMPETITION')]),
        sorted([follow(site, 'FIXTURE'), follow(second, 'FIXTURE')]),
      ];
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all(lists.map((list) => putFollows(phone, list)));
        expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
        expect(lists).toContainEqual(sorted(await getFollows(phone)));
      }
    });
  });

  describe('deleting', () => {
    it('deleting the phone deletes its follows, and it is forgotten at once', async () => {
      const phone = await register();
      await putFollows(phone, [follow(site, 'TEAM'), follow(second, 'TEAM')]).expect(200);
      await http()
        .delete('/v1/devices/me')
        .set(...device(phone))
        .expect(204);
      expect(await db.device.findUnique({ where: { id: phone.deviceId } })).toBeNull();
      expect(await db.follow.count({ where: { deviceId: phone.deviceId } })).toBe(0);
      await http()
        .get('/v1/devices/me/follows')
        .set(...device(phone))
        .expect(401);
    });
  });
});
