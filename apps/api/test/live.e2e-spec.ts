import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket as TcpSocket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type FixtureStatus } from '@ss/db';
import Redis from 'ioredis';
import request from 'supertest';
import { io, type Socket } from '../../../packages/sdk/test/raw-socket';
import { createLiveClient, type LiveMatch } from '../../../packages/sdk/src/live';
import { createApp } from '../src/app';
import { loadConfig, type AppConfig } from '../src/config';
import { LiveGateway, MAX_PER_ADDRESS } from '../src/live/live.gateway';
import { LivePublisher } from '../src/live/live-publisher.service';
import { LiveSubscription } from '../src/live/live-subscription';
import { LiveViewService } from '../src/live/live-view.service';
import { EventsService } from '../src/matches/events.service';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

const HOUR = 3_600_000;
const SITE_404 = { error: 'sites.notFound' };
const INVALID = { error: 'fixtures.invalidWatch' };
const TOO_MANY = { error: 'fixtures.tooManyWatched' };

type Ack = { ok: true } | { error: string };
interface Seed {
  orgId: string;
  slug: string;
  competitionId: string;
  divisionId: string;
  homeId: string;
  awayId: string;
  playerId: string;
}

/** Waits for `check` to give something, however long that takes within `ms`. */
async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  ms = 5000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const portOf = (app: INestApplication) =>
  ((app.getHttpServer() as { address(): AddressInfo }).address() as AddressInfo).port;

describe('Live scores', () => {
  jest.setTimeout(30_000);
  let app: INestApplication;
  let second: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let seed: Seed;
  /** An organisation that is not `seed`, published too. */
  let other: Seed;
  const sockets: Socket[] = [];
  const apps: INestApplication[] = [];

  async function start(change: Partial<AppConfig> = {}): Promise<INestApplication> {
    const started = await createApp({ ...loadConfig(), ...change });
    await started.listen(0, '127.0.0.1');
    apps.push(started);
    return started;
  }
  async function stop(started: INestApplication): Promise<void> {
    apps.splice(apps.indexOf(started), 1);
    await started.close();
  }

  const call = async (
    method: 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body: object = {},
    on = app,
  ) => {
    const agent = request(on.getHttpServer());
    const res = await agent[method](`/v1/orgs${path}`)
      .set(...bearer(owner.accessToken))
      .send(body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
    return res.body as { id: string };
  };
  const add = async (path: string, body: object) => (await call('post', path, body)).id;
  const publish = (orgId: string, published: boolean) =>
    call('patch', `/${orgId}/site`, { published, showPlayers: true });

  async function newSeed(): Promise<Seed> {
    const slug = uniqueSlug('live');
    const orgId = await add('', { type: 'LEAGUE', name: 'Live League', slug, countryCode: 'ZW' });
    await publish(orgId, true);
    const team = (name: string) =>
      add(`/${orgId}/teams`, { name, sport: 'football', gender: 'MEN' });
    const homeId = await team('Dynamos');
    const awayId = await team('CAPS');
    const competitionId = await add(`/${orgId}/competitions`, { name: 'Cup', sport: 'football' });
    const seasonId = await add(`/${orgId}/competitions/${competitionId}/seasons`, {
      name: '2027',
      startsOn: '2027-01-01',
      endsOn: '2027-12-31',
    });
    const divisionId = await add(`/${orgId}/seasons/${seasonId}/divisions`, { name: 'One' });
    await call('put', `/${orgId}/divisions/${divisionId}/teams`, { teamIds: [homeId, awayId] });
    const playerId = await add(`/${orgId}/players`, {
      firstName: 'Tendai',
      lastName: 'Moyo',
      gender: 'MALE',
      dateOfBirth: '1995-05-05',
    });
    return { orgId, slug, competitionId, divisionId, homeId, awayId, playerId };
  }

  const newFixture = async (
    s = seed,
    kickoffAt = new Date(),
    status: FixtureStatus = 'SCHEDULED',
  ): Promise<string> =>
    (
      await db.fixture.create({
        data: {
          organisationId: s.orgId,
          divisionId: s.divisionId,
          round: 1,
          homeTeamId: s.homeId,
          awayTeamId: s.awayId,
          kickoffAt,
          status,
        },
      })
    ).id;

  /** A socket that keeps what it is sent. */
  function open(on = app, options: Parameters<typeof io>[1] = {}) {
    const socket = io(`http://127.0.0.1:${portOf(on)}`, {
      path: '/v1/live',
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...options,
    });
    sockets.push(socket);
    const matches: LiveMatch[] = [];
    let refused = '';
    let closed = '';
    socket.on('match', (m: LiveMatch) => matches.push(m));
    socket.on('connect_error', (err) => (refused = err.message));
    socket.on('disconnect', (reason) => (closed = reason));
    return {
      socket,
      matches,
      refused: () => refused,
      closed: () => closed,
      connected: () => until('a connection', () => socket.connected),
      send: (event: string, ...args: unknown[]) =>
        socket.timeout(5000).emitWithAck(event, ...args) as Promise<Ack>,
      last: () => matches[matches.length - 1],
    };
  }
  type Watcher = ReturnType<typeof open>;

  /** A socket watching the fixture, once its first message has come. */
  async function watching(fixtureId: string, on = app, s = seed): Promise<Watcher> {
    const w = open(on);
    await w.connected();
    expect(await w.send('watch', { slug: s.slug, fixtureIds: [fixtureId] })).toEqual({ ok: true });
    await until('the first message', () => w.last());
    return w;
  }

  const op = (kind: string, fields: object = {}) => ({
    opId: randomUUID(),
    at: Date.now(),
    kind,
    ...fields,
  });
  const clock = (fields: object = {}) =>
    op('clock', { period: 1, running: true, periodEnded: false, elapsedMs: 0, ...fields });
  const goal = (fields: object = {}) =>
    op('event', {
      type: 'goal',
      teamId: seed.homeId,
      playerId: seed.playerId,
      period: 1,
      clockMs: 22 * 60_000 + 5000,
      ...fields,
    });
  const sync = (fixtureId: string, ops: object[], on = app) =>
    call(
      'post',
      `/${seed.orgId}/scoring/fixtures/${fixtureId}/sync`,
      { deviceId: 'phone-a', sentAt: Date.now(), ops },
      on,
    );
  const score = (m: LiveMatch | undefined) =>
    m?.fixture.live && [m.fixture.live.home, m.fixture.live.away];

  /** The builds of one fixture in one app, and what each gave. */
  function builds(on: INestApplication, fixtureId: string) {
    const results: (LiveMatch | null)[] = [];
    const views = on.get(LiveViewService);
    const build = views.build.bind(views);
    let started = 0;
    jest.spyOn(views, 'build').mockImplementation(async (orgId, id) => {
      if (id === fixtureId) started++;
      const result = await build(orgId, id);
      if (id === fixtureId) results.push(result as LiveMatch | null);
      return result;
    });
    return { started: () => started, results };
  }

  beforeAll(async () => {
    app = await start();
    second = await start();
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
    seed = await newSeed();
    other = await newSeed();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    for (const started of [...apps]) await stop(started);
    await db.$disconnect();
  });

  describe('what a watcher gets', () => {
    it('the match at once, and nothing about anything else', async () => {
      const id = await newFixture();
      const w = await watching(id);
      const http = await request(app.getHttpServer())
        .get(`/v1/public/sites/${seed.slug}/fixtures/${id}`)
        .expect(200);
      const { lineups, timeline, pastMeetings, ...fixture } = http.body as LiveMatch['fixture'] &
        Pick<LiveMatch, 'lineups' | 'timeline'> & { pastMeetings: unknown };
      expect(pastMeetings).toEqual([]);
      expect(w.matches).toEqual([{ slug: seed.slug, fixture, lineups, timeline }]);
      expect(fixture).toMatchObject({ status: 'SCHEDULED', live: null, revision: 0 });
    });

    it('a goal reaches a watcher within 2 seconds', async () => {
      const id = await newFixture();
      const w = await watching(id);
      const sent = Date.now();
      await sync(id, [clock({ elapsedMs: 22 * 60_000 }), goal()]);
      const got = await until('the goal', () => w.matches.find((m) => score(m)?.[0] === 1), 2000);
      expect(Date.now() - sent).toBeLessThan(2000);
      expect(got.fixture).toMatchObject({
        id,
        status: 'LIVE',
        revision: 2,
        live: { home: 1, away: 0, period: 1, running: true, periodEnded: false },
      });
      const { elapsedMs, asOf } = got.fixture.live!;
      expect(elapsedMs).toBeGreaterThanOrEqual(22 * 60_000);
      expect(elapsedMs).toBeLessThan(22 * 60_000 + 3000);
      expect(Math.abs(Date.parse(asOf) - Date.now())).toBeLessThan(3000);
      expect(got.timeline).toEqual([
        {
          type: 'goal',
          labelKey: 'sports.football.action.goal',
          side: 'home',
          minute: 23,
          added: 0,
          player: { id: seed.playerId, name: 'Tendai Moyo' },
          secondaryPlayer: null,
        },
      ]);
    });

    it('a watcher on a second API process gets it too', async () => {
      const id = await newFixture();
      const w = await watching(id, second);
      await sync(id, [clock(), goal()]);
      await until('the goal on the other process', () => score(w.last())?.[0] === 1, 2000);
    });

    it('ten changes in a burst build the view at most twice, and the last message is the final score', async () => {
      const id = await newFixture();
      const watchers = [await watching(id), await watching(id)];
      await sync(
        id,
        Array.from({ length: 9 }, () => goal()),
      );
      await until('nine goals', () => watchers.every((w) => score(w.last())?.[0] === 9));
      const { started } = builds(app, id);
      const publisher = app.get(LivePublisher);
      // The last goal and its message come after the burst began.
      const began = Date.now();
      for (let i = 0; i < 9; i++) publisher.changed(seed.orgId, id);
      await sync(id, [goal()]);
      // Two, unless the machine is so slow that the burst outlasts the pause between builds.
      const most = 1 + Math.ceil((Date.now() - began) / 250);
      await until('the last goal', () => watchers.every((w) => score(w.last())?.[0] === 10));
      expect(started()).toBeGreaterThan(0);
      expect(started()).toBeLessThanOrEqual(most);
    });

    it('a match nobody in the process watches is not built', async () => {
      const [watched, ignored] = [await newFixture(), await newFixture()];
      const w = await watching(watched);
      const { started } = builds(app, ignored);
      await sync(ignored, [clock(), goal()]);
      await sync(watched, [clock(), goal()]);
      await until('the watched goal', () => score(w.last())?.[0] === 1);
      expect(started()).toBe(0);
    });

    it('nothing after unwatch, until it watches again', async () => {
      const [a, b] = [await newFixture(), await newFixture()];
      const w = await watching(a);
      await w.send('watch', { slug: seed.slug, fixtureIds: [b] });
      expect(await w.send('unwatch', { fixtureIds: [a, 'never-watched'] })).toEqual({ ok: true });
      await sync(a, [clock(), goal()]);
      await sync(b, [clock(), goal()]);
      await until(
        'the other match',
        () => w.last()?.fixture.id === b && score(w.last())?.[0] === 1,
      );
      expect(w.matches.filter((m) => m.fixture.id === a && m.fixture.live)).toEqual([]);
      await w.send('watch', { slug: seed.slug, fixtureIds: [a] });
      await until('the first match', () => w.last()?.fixture.id === a);
      expect(score(w.last())).toEqual([1, 0]);
    });

    it('an unpublished site sends nothing more', async () => {
      const mine = await newSeed();
      const id = await newFixture(mine);
      const w = await watching(id, app, mine);
      await publish(mine.orgId, false);
      const { results } = builds(app, id);
      await call('patch', `/${mine.orgId}/fixtures/${id}`, { status: 'POSTPONED' });
      await until('the build', () => results.length > 0);
      expect(results).toEqual([null]);
      // Answers keep their order, so anything sent would have come before this one.
      expect(await w.send('watch', { slug: mine.slug, fixtureIds: [id] })).toEqual(SITE_404);
      expect(w.matches).toHaveLength(1);
      // Nobody took the watch away: once public again it goes on.
      await publish(mine.orgId, true);
      await call('patch', `/${mine.orgId}/fixtures/${id}`, { status: 'SCHEDULED' });
      await until('the match again', () => w.matches.length > 1);
    });

    it('a deleted or archived match sends nothing more', async () => {
      const mine = await newSeed();
      const [gone, archived] = [await newFixture(mine), await newFixture(mine)];
      const w = await watching(gone, app, mine);
      await w.send('watch', { slug: mine.slug, fixtureIds: [archived] });
      await until('both', () => w.matches.length === 2);
      await db.fixture.delete({ where: { id: gone } });
      await db.competition.update({
        where: { id: mine.competitionId },
        data: { archivedAt: new Date() },
      });
      for (const id of [gone, archived]) {
        const { results } = builds(app, id);
        app.get(LivePublisher).changed(mine.orgId, id);
        await until('the build', () => results.length > 0);
        expect(results).toEqual([null]);
        jest.restoreAllMocks();
      }
      await w.send('unwatch', { fixtureIds: [] });
      expect(w.matches).toHaveLength(2);
    });

    it('a build that fails is tried again', async () => {
      const id = await newFixture();
      const w = await watching(id);
      jest.spyOn(app.get(LiveViewService), 'build').mockRejectedValueOnce(new Error('db is away'));
      await sync(id, [clock(), goal()]);
      await until('the goal', () => score(w.last())?.[0] === 1);
    });
  });

  describe('watch and unwatch', () => {
    let w: Watcher;
    beforeEach(async () => {
      w = open();
      await w.connected();
    });

    it('a slug without a public site answers sites.notFound', async () => {
      const id = await newFixture();
      const hidden = await newSeed();
      await publish(hidden.orgId, false);
      for (const slug of ['no-such-league', hidden.slug, 'demo', '', '\u0000', 'x'.repeat(500)]) {
        expect(await w.send('watch', { slug, fixtureIds: [id] })).toEqual(SITE_404);
      }
    });

    it('skips what is not public in silence', async () => {
      const [mine, foreign] = [await newFixture(), await newFixture(other)];
      const past = await newSeed();
      const archived = await newFixture(past);
      await db.competition.update({
        where: { id: past.competitionId },
        data: { archivedAt: new Date() },
      });
      const { started } = builds(app, foreign);
      const fixtureIds = ['nope', '', '\u0000', foreign, mine];
      expect(await w.send('watch', { slug: past.slug, fixtureIds: [archived] })).toEqual({
        ok: true,
      });
      expect(await w.send('watch', { slug: seed.slug, fixtureIds })).toEqual({ ok: true });
      await until('the public one', () => w.last());
      expect(app.get(LiveGateway).server.of('/').adapter.rooms.has(`match:${archived}`)).toBe(
        false,
      );
      // Nor does a change of the other organisation's match come through.
      app.get(LivePublisher).changed(other.orgId, foreign);
      app.get(LivePublisher).changed(seed.orgId, mine);
      await until('the next build', () => w.matches.length === 2);
      expect(w.matches.map((m) => m.fixture.id)).toEqual([mine, mine]);
      expect(started()).toBe(0);
    });

    it.each([
      ['nothing', []],
      ['null', [null]],
      ['text', ['watch']],
      ['a list', [[]]],
      ['no ids', [{ slug: 'x' }]],
      ['ids that are not text', [{ slug: 'x', fixtureIds: [1, {}] }]],
      ['ids that are not a list', [{ slug: 'x', fixtureIds: 'abc' }]],
      ['a slug that is not text', [{ slug: { $ne: '' }, fixtureIds: [] }]],
      ['two payloads', [{ slug: 'x', fixtureIds: [] }, 2]],
    ])('answers %s with an error', async (_label, args) => {
      expect(await w.send('watch', ...args)).toEqual(INVALID);
      if (_label !== 'a slug that is not text') {
        expect(await w.send('unwatch', ...args)).toEqual(INVALID);
      }
    });

    it('survives messages without an answer, and unknown ones', async () => {
      w.socket.emit('watch');
      w.socket.emit('unwatch', 7);
      w.socket.emit('nonsense', { a: 1 });
      expect(await w.send('watch', { slug: seed.slug, fixtureIds: [] })).toEqual({ ok: true });
    });

    it('at most 50 matches for a socket, however many calls it takes', async () => {
      const ids = await Promise.all(Array.from({ length: 51 }, () => newFixture()));
      const ask = (fixtureIds: string[]) => w.send('watch', { slug: seed.slug, fixtureIds });
      expect(await ask(ids)).toEqual(TOO_MANY);
      expect(await ask(ids.slice(0, 50))).toEqual({ ok: true });
      expect(await ask(ids.slice(50))).toEqual(TOO_MANY);
      // Again the same ones, and one instead of another.
      expect(await ask(ids.slice(0, 50))).toEqual({ ok: true });
      await w.send('unwatch', { fixtureIds: ids.slice(0, 1) });
      expect(await ask(ids.slice(50))).toEqual({ ok: true });
    });

    it('ids that are not public take no place', async () => {
      const id = await newFixture();
      const unknown = Array.from({ length: 50 }, (_, i) => `unknown-${i}`);
      expect(await w.send('watch', { slug: seed.slug, fixtureIds: unknown })).toEqual({ ok: true });
      expect(await w.send('watch', { slug: seed.slug, fixtureIds: [id] })).toEqual({ ok: true });
      await until('the match', () => w.last());
    });

    it('unwatch right after watch wins', async () => {
      const [a, b] = [await newFixture(), await newFixture()];
      const answers = Promise.all([
        w.send('watch', { slug: seed.slug, fixtureIds: [a] }),
        w.send('unwatch', { fixtureIds: [a] }),
      ]);
      expect(await answers).toEqual([{ ok: true }, { ok: true }]);
      await w.send('watch', { slug: seed.slug, fixtureIds: [b] });
      app.get(LivePublisher).changed(seed.orgId, a);
      await until('the second', () => w.last());
      expect(w.matches.map((m) => m.fixture.id)).toEqual([b]);
    });

    it('limits how often a socket may call watch', async () => {
      const ask = () => w.send('watch', { slug: 'no-such-league', fixtureIds: [] });
      const answers = await Promise.all(Array.from({ length: 61 }, ask));
      expect(answers.slice(0, 60)).toEqual(Array(60).fill(SITE_404));
      expect(answers[60]).toEqual({ error: 'rate.limited' });
    });

    it('closes a socket that sends too much at once', async () => {
      w.socket.emit('watch', { slug: 'x'.repeat(20_000), fixtureIds: [] });
      await until('the close', () => w.closed());
    });
  });

  describe('connections', () => {
    const register = async (): Promise<string> => {
      const res = await request(app.getHttpServer())
        .post('/v1/devices')
        .send({ platform: 'android', locale: 'en' })
        .expect(201);
      const { deviceId, secret } = res.body as { deviceId: string; secret: string };
      return `${deviceId}.${secret}`;
    };

    it('a phone has at most 3 sockets, by either way of saying who it is', async () => {
      const credential = await register();
      const auth = { auth: { 'x-device': credential } };
      const header = { extraHeaders: { 'x-device': credential } };
      const first = [open(app, auth), open(app, header), open(app, auth)];
      for (const w of first) await w.connected();
      for (const options of [auth, header]) {
        const fourth = open(app, options);
        expect(await until('the refusal', fourth.refused)).toBe('rate.limited');
      }
      // Another phone at the same address is not affected, and a closed socket makes room.
      await open(app, { auth: { 'x-device': await register() } }).connected();
      first[0]!.socket.disconnect();
      await until('a free place', async () => {
        const again = open(app, auth);
        await until('an answer', () => again.socket.connected || again.refused());
        return again.socket.connected;
      });
    });

    it('a wrong credential is only an address', async () => {
      const wrong = [`${(await register()).split('.')[0]}.${'A'.repeat(43)}`, 'nonsense', 7, null];
      for (const credential of [...wrong, wrong[0], wrong[0], wrong[0]]) {
        await open(app, { auth: { 'x-device': credential } }).connected();
      }
    });

    it('an address has at most 500 sockets, phones included', async () => {
      const proxied = await start({ TRUST_PROXY: 1 });
      const { addresses } = proxied.get(LiveGateway);
      const from = (ip: string, more: object = {}) =>
        open(proxied, { extraHeaders: { 'x-forwarded-for': `9.9.9.9, ${ip}` }, ...more });
      const held = Array.from({ length: MAX_PER_ADDRESS - 1 }, () => ({}));
      for (const holder of held) expect(addresses.take('203.0.113.9', holder)).toBe(true);
      const last = from('203.0.113.9');
      await last.connected();
      const auth = { 'x-device': await register() };
      const refused = from('203.0.113.9', { auth });
      expect(await until('the refusal', refused.refused)).toBe('rate.limited');
      await from('203.0.113.10').connected();
      last.socket.disconnect();
      await until('a free place', () => addresses.count('203.0.113.9') === MAX_PER_ADDRESS - 1);
      await from('203.0.113.9').connected();
      for (const holder of held) addresses.release(holder);
      await stop(proxied);
    });

    it('without a trusted proxy a forged address does not count', async () => {
      const { addresses } = app.get(LiveGateway);
      const before = addresses.count('127.0.0.1');
      await open(app, { extraHeaders: { 'x-forwarded-for': '203.0.113.20' } }).connected();
      expect(addresses.count('203.0.113.20')).toBe(0);
      expect(addresses.count('127.0.0.1')).toBe(before + 1);
    });

    it('takes websockets only, and serves no script', async () => {
      const http = () => request(app.getHttpServer());
      await http().get('/v1/live/?EIO=4&transport=polling').expect(400);
      await http().get('/v1/live/socket.io.js').expect(400);
    });

    it('any website may connect', async () => {
      await open(app, { extraHeaders: { origin: 'https://elsewhere.example' } }).connected();
    });
  });

  describe('every write that changes what the match shows is announced once, after its commit', () => {
    let id: string;
    let announced: { orgId: string; fixtureId: string; seen: Promise<string> }[];
    /** What another connection sees of the match now. */
    const visible = async (fixtureId: string) =>
      JSON.stringify([
        await db.fixture.findUnique({ where: { id: fixtureId } }),
        await db.matchState.findUnique({ where: { fixtureId } }),
        await db.matchEvent.findMany({ where: { fixtureId }, orderBy: { seq: 'asc' } }),
        await db.lineupEntry.findMany({ where: { fixtureId }, orderBy: { id: 'asc' } }),
      ]);

    beforeEach(async () => {
      id = await newFixture();
      announced = [];
      jest.spyOn(app.get(LivePublisher), 'changed').mockImplementation((orgId, fixtureId) => {
        announced.push({ orgId, fixtureId, seen: visible(fixtureId) });
      });
    });

    const event = () => ({
      type: 'goal',
      teamId: seed.homeId,
      playerId: seed.playerId,
      clockMs: 1,
    });
    const path = (rest = '') => `/${seed.orgId}/fixtures/${id}${rest}`;
    const result = { home: { score: 1 }, away: { score: 0 } };

    async function once(write: () => Promise<unknown>): Promise<void> {
      announced = [];
      await write();
      expect(announced).toMatchObject([{ orgId: seed.orgId, fixtureId: id }]);
      expect(await announced[0]!.seen).toBe(await visible(id));
    }
    async function never(write: () => Promise<unknown>): Promise<void> {
      announced = [];
      await write();
      expect(announced).toEqual([]);
    }

    it('events and voids', async () => {
      let eventId = '';
      await once(async () => (eventId = await add(path('/events'), event())));
      await once(() => call('post', path(`/events/${eventId}/void`)));
    });

    it('lineups', () =>
      once(() =>
        call('put', path(`/lineups/${seed.homeId}`), {
          entries: [{ playerId: seed.playerId, starter: true }],
        }),
      ));

    it('results: typed, from events and cleared', async () => {
      await once(() => call('put', path('/result'), result));
      await once(() => call('delete', path('/result')));
      await once(() => call('post', path('/result/from-events')));
    });

    it('status, kickoff and venue, but not an edit that changes nothing', async () => {
      const venueId = await add(`/${seed.orgId}/venues`, { name: `Rufaro ${id}` });
      await once(() => call('patch', path(), { status: 'POSTPONED' }));
      await once(() => call('patch', path(), { status: 'SCHEDULED' }));
      await once(() => call('patch', path(), { kickoffDate: '2027-05-01', kickoffTime: '15:00' }));
      await once(() => call('patch', path(), { venueId }));
      await never(() => call('patch', path(), { venueId, status: 'SCHEDULED' }));
    });

    it('a write that is refused announces nothing', () =>
      never(() =>
        expect(call('post', path('/events'), { ...event(), type: 'nonsense' })).rejects.toThrow(
          '400',
        ),
      ));

    it('a batch once, whatever is in it, and not when it changed nothing', async () => {
      const batch = [clock(), goal(), op('void', { eventOpId: randomUUID() }), op('finish')];
      await once(() => sync(id, batch));
      await never(() => sync(id, batch));
      await never(() => sync(id, [op('void', { eventOpId: randomUUID() })]));
      await never(() => sync(id, []));
    });

    it('a batch that stops halfway', async () => {
      // The second goal fails for a reason that may pass, so it ends the batch.
      const service = app.get(EventsService);
      const log = service.logEventIn.bind(service);
      let calls = 0;
      jest.spyOn(service, 'logEventIn').mockImplementation((...args) => {
        if (++calls === 2) throw new Error('connection lost');
        return log(...args);
      });
      await once(() => expect(sync(id, [goal(), goal(), goal()])).rejects.toThrow('500'));
      expect(await db.matchEvent.count({ where: { fixtureId: id } })).toBe(1);
    });
  });

  describe('Redis', () => {
    it('scoring works while Redis is down', async () => {
      const down = await start({ REDIS_URL: 'redis://127.0.0.1:1' });
      const id = await newFixture();
      const timed = async (on: INestApplication) => {
        const started = Date.now();
        await sync(id, [clock(), goal(), goal()], on);
        return Date.now() - started;
      };
      await timed(app);
      const usual = await timed(app);
      for (let i = 0; i < 3; i++) expect(await timed(down)).toBeLessThan(usual + 500);
      // Watching works too, only changes do not come.
      const w = await watching(id, down);
      expect(score(w.last())).toEqual([10, 0]);
      await stop(down);
    });

    it('subscribes again after a lost connection, and sends what was missed', async () => {
      // Our own way to Redis, which can be cut without touching Redis itself.
      const target = new URL(loadConfig().REDIS_URL);
      const links = new Set<TcpSocket>();
      let cut = false;
      const proxy = createServer((from) => {
        if (cut) return from.destroy();
        const to = connect(Number(target.port || 6379), target.hostname);
        for (const s of [from, to]) {
          links.add(s);
          s.on('error', () => undefined);
          s.on('close', () => {
            links.delete(s);
            from.destroy();
            to.destroy();
          });
        }
        from.pipe(to).pipe(from);
        return undefined;
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const url = new URL(target);
      url.hostname = '127.0.0.1';
      url.port = String((proxy.address() as AddressInfo).port);
      const behind = await start({ REDIS_URL: url.toString() });
      const id = await newFixture();
      const w = await watching(id, behind);
      await sync(id, [clock(), goal()]);
      await until('the first goal', () => score(w.last())?.[0] === 1);

      cut = true;
      for (const s of links) s.destroy();
      const { started } = builds(behind, id);
      await sync(id, [goal()]);
      expect(started()).toBe(0);
      cut = false;
      await until('the missed goal', () => score(w.last())?.[0] === 2, 10_000);
      await sync(id, [goal()]);
      await until('the next goal', () => score(w.last())?.[0] === 3);

      await stop(behind);
      await new Promise((resolve) => proxy.close(resolve));
    });

    it('ignores messages it cannot read', async () => {
      const id = await newFixture();
      const w = await watching(id);
      const redis = new Redis(loadConfig().REDIS_URL);
      const channel = `${loadConfig().QUEUE_PREFIX}:live`;
      for (const text of [
        '',
        'null',
        '[]',
        '{',
        '{"fixtureId":1}',
        JSON.stringify({ orgId: 'x' }),
      ]) {
        expect(await redis.publish(channel, text)).toBeGreaterThanOrEqual(2);
      }
      await redis.quit();
      await sync(id, [clock(), goal()]);
      await until('the goal', () => score(w.last())?.[0] === 1);
    });
  });

  describe('shutdown', () => {
    it('closes the sockets, then the subscriber, and does not wait for a phone that is gone', async () => {
      const ending = await start();
      const id = await newFixture();
      const w = await watching(id, ending);
      const { addresses } = ending.get(LiveGateway);
      // A phone that lost its signal: it answers nothing, not even the close.
      const gone = connect(portOf(ending), '127.0.0.1');
      gone.on('error', () => undefined);
      gone.write(
        'GET /v1/live/?EIO=4&transport=websocket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\n' +
          'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n',
      );
      await until('both sockets', () => addresses.count('127.0.0.1') === 2);
      let openAtClose = -1;
      const close = jest.spyOn(LiveSubscription.prototype, 'close');
      close.mockImplementationOnce(function (this: LiveSubscription) {
        openAtClose = addresses.count('127.0.0.1');
        close.mockRestore();
        return this.close();
      });
      const started = Date.now();
      await stop(ending);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(openAtClose).toBe(0);
      // Not "io server disconnect", after which a client would not come back by itself.
      expect(await until('the close', w.closed)).toBe('transport close');
      gone.destroy();
    });
  });

  describe('the SDK client', () => {
    it('keeps what was asked before it connected, and watches again after a break', async () => {
      const [a, b, dropped] = [await newFixture(), await newFixture(), await newFixture()];
      const got: LiveMatch[] = [];
      const statuses: string[] = [];
      let asked = 0;
      const client = createLiveClient({
        baseUrl: `http://127.0.0.1:${portOf(app)}/`,
        deviceCredential: async () => {
          asked++;
          return null;
        },
        onMatch: (m) => got.push(m),
        onStatus: (s) => statuses.push(s),
      });
      try {
        client.watch(seed.slug, [a, b, dropped]);
        client.unwatch([dropped]);
        await until('both', () => got.length === 2);
        expect(got.map((m) => m.fixture.id).sort()).toEqual([a, b].sort());
        expect(statuses).toEqual(['connecting', 'online']);
        expect(asked).toBe(1);

        // As when the network drops it.
        const { addresses } = app.get(LiveGateway);
        for (const conn of addresses.holders() as { close(discard: boolean): void }[]) {
          conn.close(true);
        }
        await until('the return', () => statuses.filter((s) => s === 'online').length === 2);
        await until('both again', () => got.length === 4);
        expect(asked).toBe(2);
        await sync(a, [clock(), goal()]);
        await until('the goal', () => got.some((m) => score(m)?.[0] === 1));
      } finally {
        client.close();
      }
    });
  });

  describe('`live` and `revision` in the public answers', () => {
    const publicGet = async <T>(path: string) =>
      (await request(app.getHttpServer()).get(`/v1/public/sites/${seed.slug}${path}`).expect(200))
        .body as T;
    const get = (id: string) => publicGet<LiveMatch['fixture']>(`/fixtures/${id}`);
    const setState = (fixtureId: string, data: object) =>
      db.matchState.create({
        data: {
          organisationId: seed.orgId,
          fixtureId,
          period: 2,
          revision: 7,
          homeScore: 3,
          ...data,
        },
      });

    it('a running clock counts up to asOf', async () => {
      const id = await newFixture(seed, new Date(), 'LIVE');
      const anchorAt = new Date(Date.now() - 60_000);
      await setState(id, { running: true, elapsedMs: 5000, anchorAt });
      const { live, revision } = await get(id);
      expect(revision).toBe(7);
      expect(live).toMatchObject({
        home: 3,
        away: 0,
        period: 2,
        running: true,
        periodEnded: false,
      });
      expect(live!.elapsedMs).toBe(5000 + Date.parse(live!.asOf) - anchorAt.getTime());
    });

    it('a clock with no update for 3 hours is stopped where it was', async () => {
      const old = await newFixture(seed, new Date(), 'LIVE');
      const recent = await newFixture(seed, new Date(), 'LIVE');
      const clockOf = { running: true, elapsedMs: 5000 };
      await setState(old, { ...clockOf, anchorAt: new Date(Date.now() - 3 * HOUR) });
      await setState(recent, { ...clockOf, anchorAt: new Date(Date.now() - 3 * HOUR + 60_000) });
      expect((await get(old)).live).toMatchObject({ running: false, elapsedMs: 5000 });
      expect((await get(recent)).live).toMatchObject({ running: true });
    });

    it('a stopped clock stays, and an anchor ahead of this server adds nothing', async () => {
      const paused = await newFixture(seed, new Date(), 'LIVE');
      const ahead = await newFixture(seed, new Date(), 'LIVE');
      await setState(paused, { elapsedMs: 9, periodEnded: true, anchorAt: new Date(0) });
      await setState(ahead, { running: true, elapsedMs: 9, anchorAt: new Date(Date.now() + HOUR) });
      expect((await get(paused)).live).toMatchObject({
        elapsedMs: 9,
        running: false,
        periodEnded: true,
      });
      expect((await get(ahead)).live).toMatchObject({ elapsedMs: 9, running: true });
    });

    it('is null unless the match is live, and the revision stays', async () => {
      const id = await newFixture(seed, new Date(), 'COMPLETED');
      await setState(id, {});
      expect(await get(id)).toMatchObject({ live: null, revision: 7 });
    });

    it('a live match without a state has the score of its events, also in lists', async () => {
      const mine = await newSeed();
      const [a, b] = [
        await newFixture(mine, new Date(), 'LIVE'),
        await newFixture(mine, new Date(), 'LIVE'),
      ];
      const events = [
        [a, 1, mine.homeId, null],
        [a, 2, mine.awayId, null],
        [a, 3, mine.homeId, new Date()],
        [b, 1, mine.awayId, null],
      ] as const;
      await db.matchEvent.createMany({
        data: events.map(([fixtureId, seq, teamId, voidedAt]) => ({
          organisationId: mine.orgId,
          fixtureId,
          seq,
          teamId,
          voidedAt,
          type: 'goal',
          clockMs: 0,
        })),
      });
      const res = await request(app.getHttpServer())
        .get(`/v1/public/sites/${mine.slug}/fixtures`)
        .expect(200);
      const { items } = res.body as { items: LiveMatch['fixture'][] };
      const byId = new Map(items.map((f) => [f.id, f]));
      expect(byId.get(a)).toMatchObject({
        revision: 0,
        live: { home: 1, away: 1, period: 0, running: false },
      });
      expect(byId.get(b)).toMatchObject({ revision: 0, live: { home: 0, away: 1 } });
      const w = await watching(a, app, mine);
      expect(score(w.last())).toEqual([1, 1]);
    });

    it('a match that kicked off yesterday and is still live is in the upcoming view', async () => {
      const at = (hours: number) => new Date(Date.now() - hours * HOUR);
      const mine = await newSeed();
      const live = await newFixture(mine, at(23.9), 'LIVE');
      await newFixture(mine, at(25), 'LIVE');
      await newFixture(mine, at(24.5), 'ABANDONED');
      const next = await newFixture(mine, at(-1));
      const list = async (query: string) =>
        (
          await request(app.getHttpServer())
            .get(`/v1/public/sites/${mine.slug}/fixtures?view=upcoming${query}`)
            .expect(200)
        ).body as { items: { id: string }[]; nextCursor: string | null };
      expect((await list('')).items.map((f) => f.id)).toEqual([live, next]);
      const first = await list('&limit=1');
      expect(first.items.map((f) => f.id)).toEqual([live]);
      const rest = await list(`&cursor=${first.nextCursor}`);
      expect(rest.items.map((f) => f.id)).toEqual([next]);
    });
  });
});
