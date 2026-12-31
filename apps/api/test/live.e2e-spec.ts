import { randomUUID } from 'node:crypto';
import {
  connect,
  createServer,
  type AddressInfo,
  type Server,
  type Socket as TcpSocket,
} from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type FixtureStatus } from '@ss/db';
import Redis from 'ioredis';
import type { Socket as ServerSocket } from 'socket.io';
import request from 'supertest';
import { io, type Socket } from '../../../packages/sdk/test/raw-socket';
import { createLiveClient, type LiveMatch } from '../../../packages/sdk/src/live';
import { rawLive, type RawLive } from './raw-live';
import { createApp } from '../src/app';
import { loadConfig, type AppConfig } from '../src/config';
import {
  MAX_PENDING_PER_ADDRESS,
  MAX_PER_ADDRESS,
  MAX_PHONES_PER_ADDRESS,
  MAX_QUEUED_BYTES,
  WATCHES_PER_ADDRESS,
  WATCHES_PER_CONNECTION,
  WATCHES_PER_PHONE,
} from '../src/live/limits';
import { LiveGateway } from '../src/live/live.gateway';
import { LivePublisher } from '../src/live/live-publisher.service';
import { LiveSubscription } from '../src/live/live-subscription';
import { LiveViewService } from '../src/live/live-view.service';
import { EventsService } from '../src/matches/events.service';
import { RedisService } from '../src/redis.service';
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
  const raws: RawLive[] = [];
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

  /** A connection of plain frames, which can do what no Socket.IO client does. */
  async function raw(on = app, headers: Record<string, string> = {}): Promise<RawLive> {
    const live = rawLive(portOf(on), headers);
    raws.push(live);
    await until('the handshake', () => live.frames.length > 0 || live.closed());
    return live;
  }
  async function rawIn(on = app, headers: Record<string, string> = {}): Promise<RawLive> {
    const live = await raw(on, headers);
    live.send('40');
    await until('the admission', () => live.got('40') || live.closed());
    expect(live.closed()).toBe(false);
    return live;
  }
  const register = async (): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post('/v1/devices')
      .send({ platform: 'android', locale: 'en' })
      .expect(201);
    const { deviceId, secret } = res.body as { deviceId: string; secret: string };
    return `${deviceId}.${secret}`;
  };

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
    for (const live of raws.splice(0)) live.destroy();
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

    it('signing reaches an open match page over the socket', async () => {
      const id = await newFixture();
      const phones = await Promise.all(
        [seed.homeId, seed.awayId].map(async (teamId, i) => {
          const u = await registerUser(app, undefined, `Zqsigner ${i}`);
          const who = { organisationId: seed.orgId, userId: u.user.id };
          await db.membership.create({ data: { ...who, role: 'TEAM_SCORER' } });
          await db.teamAssignment.create({ data: { ...who, teamId } });
          const post = async (path: string, body: object) => {
            const res = await request(app.getHttpServer())
              .post(`/v1/orgs/${seed.orgId}/scoring/fixtures/${id}${path}`)
              .set(...bearer(u.accessToken))
              .send(body);
            if (res.status !== 200) throw new Error(`${path}: ${res.status} ${res.text}`);
            return res.body as { state: { recordHash: string } };
          };
          return {
            send: (ops: object[]) =>
              post('/sync', { deviceId: `phone-${i}`, sentAt: Date.now(), ops }),
            sign: (recordHash: string) =>
              post('/sign', { side: i === 0 ? 'home' : 'away', recordHash }),
          };
        }),
      );
      const [ours, theirs] = phones as [(typeof phones)[0], (typeof phones)[0]];
      const lineup = (teamId: string) =>
        op('lineup', { teamId, entries: [{ playerId: seed.playerId, starter: true }] });
      // The home phone had no signal while it played.
      const at = Date.now() - 60_000;
      const played = [lineup(seed.homeId), clock(), goal(), op('finish')].map((o) => ({
        ...o,
        at,
      }));
      await theirs.send([op('done', { side: 'away' })]);
      await ours.send([...played, op('done', { side: 'home' })]);

      // The page is opened after full time.
      const w = await watching(id);
      expect(w.last()?.fixture).toMatchObject({ status: 'COMPLETED', verification: 'provisional' });
      const seen = w.last()?.fixture.revision ?? 0;
      const { recordHash } = (await ours.send([])).state;
      await ours.sign(recordHash);
      await theirs.sign(recordHash);
      const got = await until('the word', () =>
        w.matches.find((m) => m.fixture.verification === 'confirmed'),
      );
      expect(got.fixture.revision).toBeGreaterThan(seen);
      expect(JSON.stringify(w.matches)).not.toMatch(/Zqsigner|signOffs|recordHash/);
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

    it('two calls for one match do not undo each other', async () => {
      const id = await newFixture();
      const ask = (slug: string) => w.send('watch', { slug, fixtureIds: [id] });
      const answers = Promise.all([ask('no-such-league'), ask(seed.slug), ask('no-such-league')]);
      expect(await answers).toEqual([SITE_404, { ok: true }, SITE_404]);
      await until('the match', () => w.last());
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
    it('a phone has at most 3 sockets: the oldest makes room, by either way of saying who it is', async () => {
      const credential = await register();
      const [phone = ''] = credential.split('.');
      const auth = { auth: { 'x-device': credential } };
      const header = { extraHeaders: { 'x-device': credential } };
      const other = open(app, { auth: { 'x-device': await register() } });
      await other.connected();
      const all: Watcher[] = [];
      for (const options of [auth, header, auth, header, auth]) {
        const w = open(app, options);
        await w.connected();
        all.push(w);
      }
      // Not "transport close", after which it would come back at once and push out another.
      for (const w of all.slice(0, 2)) {
        expect(await until('the end', w.closed)).toBe('io server disconnect');
      }
      expect(all.slice(2).map((w) => w.socket.connected)).toEqual([true, true, true]);
      expect(app.get(LiveGateway).phones.count(phone)).toBe(3);
      expect(other.socket.connected).toBe(true);
    });

    it('a wrong credential is only an address', async () => {
      const wrong = [`${(await register()).split('.')[0]}.${'A'.repeat(43)}`, 'nonsense', 7, null];
      for (const credential of [...wrong, wrong[0], wrong[0], wrong[0]]) {
        await open(app, { auth: { 'x-device': credential } }).connected();
      }
    });

    describe('many at one address', () => {
      const IP = '203.0.113.9';
      const from = (ip = IP) => ({ 'x-forwarded-for': `9.9.9.9, ${ip}` });
      let proxied: INestApplication;
      let gateway: LiveGateway;
      beforeEach(async () => {
        proxied = await start({ TRUST_PROXY: 1 });
        gateway = proxied.get(LiveGateway);
      });
      afterEach(() => stop(proxied));
      const visitor = (auth?: object, ip?: string) =>
        open(proxied, { extraHeaders: from(ip), ...(auth && { auth }) });
      const fill = (slots: LiveGateway['addresses'], count: number) => {
        for (let i = 0; i < count; i++) expect(slots.take(IP, {})).toBe(true);
      };

      it('500 sockets without a phone, which take no place from phones', async () => {
        fill(gateway.addresses, MAX_PER_ADDRESS - 1);
        const last = visitor();
        await last.connected();
        expect(await until('the refusal', visitor().refused)).toBe('rate.limited');
        await visitor({ 'x-device': await register() }).connected();
        await visitor(undefined, '203.0.113.10').connected();
        last.socket.disconnect();
        await until('a free place', () => gateway.addresses.count(IP) === MAX_PER_ADDRESS - 1);
        await visitor().connected();
      });

      it('5000 sockets of phones, which take no place from others', async () => {
        fill(gateway.phoneAddresses, MAX_PHONES_PER_ADDRESS - 1);
        await visitor({ 'x-device': await register() }).connected();
        const auth = { 'x-device': await register() };
        expect(await until('the refusal', visitor(auth).refused)).toBe('rate.limited');
        await visitor().connected();
      });

      it('1000 that have not said who they are', async () => {
        const silent = await raw(proxied, from());
        expect(gateway.pending.count(IP)).toBe(1);
        fill(gateway.pending, MAX_PENDING_PER_ADDRESS - 1);
        const refused = await raw(proxied, from());
        await until('the close', refused.closed);
        // One that gets in, or goes, gives its place back.
        silent.send('40');
        await until(
          'a free place',
          () => gateway.pending.count(IP) === MAX_PENDING_PER_ADDRESS - 1,
        );
        const next = await raw(proxied, from());
        next.destroy();
        await until(
          'a free place',
          () => gateway.pending.count(IP) === MAX_PENDING_PER_ADDRESS - 1,
        );
      });

      it('a refused connection is closed by us, and counted until then', async () => {
        fill(gateway.addresses, MAX_PER_ADDRESS);
        const refused = await raw(proxied, from());
        expect(gateway.pending.count(IP)).toBe(1);
        refused.send('40');
        await until('the refusal', () => refused.got('44'));
        expect(refused.got('44')).toContain('rate.limited');
        await until('the close', refused.closed, 1500);
        expect(gateway.pending.count(IP)).toBe(0);
      });

      it('a phone may call watch 300 times a minute, over all its connections', async () => {
        const phone = { ...from(), 'x-device': await register() };
        const calls = async (headers: Record<string, string>, count: number) => {
          const live = await rawIn(proxied, headers);
          for (let i = 0; i < count; i++) live.watch('', []);
          await until('the answers', () => live.acks().length === count);
          live.destroy();
          return live.acks().filter((a) => a.includes('rate.limited')).length;
        };
        const each = WATCHES_PER_CONNECTION;
        for (let i = 0; i < WATCHES_PER_PHONE / each; i++) {
          expect(await calls(phone, each)).toBe(0);
        }
        expect(await calls(phone, 2)).toBe(2);
        expect(await calls({ ...from(), 'x-device': await register() }, 2)).toBe(0);

        // Everybody without a phone shares the address's.
        for (let i = 0; i < WATCHES_PER_ADDRESS / each; i++) {
          expect(await calls(from(), each)).toBe(0);
        }
        expect(await calls(from(), 2)).toBe(2);
        expect(await calls(from('203.0.113.10'), 2)).toBe(0);
        expect(await calls({ ...from(), 'x-device': await register() }, 2)).toBe(0);
      });

      it('a phone on a bad signal that comes back again and again gets its 50 matches each time', async () => {
        const phone = { ...from(), 'x-device': await register() };
        const ids = await Promise.all(Array.from({ length: 50 }, () => newFixture()));
        for (let i = 0; i < 5; i++) {
          const live = await rawIn(proxied, phone);
          // As many calls as when each match is of another site.
          for (let n = 0; n < 49; n++) live.watch('no-such-league', []);
          live.watch(seed.slug, ids);
          await until('the matches', () => live.matches() === 50);
          expect(live.acks()).toHaveLength(50);
          expect(live.acks().join()).not.toContain('rate.limited');
          // The signal is gone: we hear nothing, not even that it left.
          live.pause();
        }
      });
    });

    it('a connection has one socket, however often it asks', async () => {
      const { server } = app.get(LiveGateway);
      let admitted = 0;
      const count = () => admitted++;
      server.of('/').on('connection', count);
      const live = await raw();
      for (let i = 0; i < 200; i++) live.send('40');
      await until('the close', live.closed);
      expect(admitted).toBeLessThanOrEqual(1);

      // Nor can it leave and come in again, with its limits like new.
      const again = await rawIn();
      again.send('41');
      again.send('40');
      await until('the close', again.closed);
      server.of('/').off('connection', count);
    });

    describe('clients that are slower than the matches', () => {
      type Conn = ServerSocket['conn'];
      /** What the gateway keeps of connections and matches. */
      const stateOf = (on: INestApplication) =>
        on.get(LiveGateway) as unknown as {
          clients: Map<Conn, { waiting: Set<string> }>;
          watched: Map<string, { joined: Set<unknown>; changed: boolean }>;
        };
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      /** The connection that came in last. */
      const connOf = (on: INestApplication): Conn => {
        const all = [...on.get(LiveGateway).server.of('/').sockets.values()];
        return all[all.length - 1]!.conn;
      };
      /** What waits in this process for a connection, in bytes. */
      const queued = (conn: Conn): number => {
        const { writeBuffer, transport } = conn as unknown as {
          writeBuffer: { data?: string }[];
          transport: { socket: { bufferedAmount: number } };
        };
        return writeBuffer.reduce(
          (sum, { data }) => sum + (data?.length ?? 0),
          transport.socket.bufferedAmount,
        );
      };
      /** Makes every view this big. Real ones: football 10 kB, basketball 41 to 64 kB. */
      const pad = (on: INestApplication, bytes: number) => {
        const views = on.get(LiveViewService);
        const build = views.build.bind(views);
        jest.spyOn(views, 'build').mockImplementation(async (orgId, id) => {
          const view = await build(orgId, id);
          return view && { ...view, slug: 'x'.repeat(bytes) };
        });
      };
      const matchesIn = (live: RawLive, from = 0) =>
        live.frames
          .slice(from)
          .filter((f) => f.startsWith('42["match"'))
          .map((f) => (JSON.parse(f.slice(2)) as [string, LiveMatch])[1]);

      /**
       * An app whose connections take so many bytes a second. Done where the app writes to
       * its socket: in front of a slow proxy the system's buffers would take in megabytes.
       */
      async function onSlowLine(speed: number | (() => number)): Promise<INestApplication> {
        const slow = await start();
        (slow.getHttpServer() as Server).prependListener('connection', (tcp) => {
          const bytesPerSecond = typeof speed === 'number' ? speed : speed();
          const write = tcp._write.bind(tcp);
          tcp._write = (chunk: Buffer, encoding, done) =>
            write(chunk, encoding, (err) => {
              setTimeout(() => done(err), (chunk.length / bytesPerSecond) * 1000);
            });
          // Without it each chunk goes through `_write`.
          tcp._writev = undefined;
        });
        return slow;
      }

      it('a phone with 50 big matches on a slow line gets them all, and the last score', async () => {
        const slow = await onSlowLine(10_000_000 / 8);
        pad(slow, 60_000);
        const ids = await Promise.all(Array.from({ length: 50 }, () => newFixture()));
        const live = await rawIn(slow);
        const conn = connOf(slow);
        let most = 0;
        const sampling = setInterval(() => (most = Math.max(most, queued(conn))), 1);
        live.watch(seed.slug, ids);
        await until('the first', () => live.matches() > 0);
        // Scored while the first look is still on its way: one it has, and some it waits for.
        const has = matchesIn(live)[0]!.fixture.id;
        const scored = [has, ...ids.filter((id) => id !== has).slice(-3)];
        for (let goals = 0; goals < 3; goals++) {
          for (const id of scored) await sync(id, [clock(), goal()], slow);
        }
        const last = () => new Map(matchesIn(live).map((m) => [m.fixture.id, m]));
        await until(
          'all, and the last scores',
          () => {
            expect(live.closed()).toBe(false);
            if (live.matches() < 50) return false;
            const now = last();
            return now.size === 50 && scored.every((id) => score(now.get(id))?.[0] === 3);
          },
          20_000,
        );
        clearInterval(sampling);
        // Never an older one after a newer one.
        for (const id of scored) {
          const revisions = matchesIn(live)
            .filter((m) => m.fixture.id === id)
            .map((m) => m.fixture.revision);
          expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
        }
        // Little more than one message at a time, and nothing twice without a change.
        expect(most).toBeLessThan(MAX_QUEUED_BYTES + 10_000);
        expect(live.matches()).toBeLessThanOrEqual(50 + 3 * scored.length);
        await stop(slow);
      });

      it('what is unwatched while it waits is not sent', async () => {
        const slow = await onSlowLine(10_000_000 / 8);
        pad(slow, 60_000);
        const ids = await Promise.all(Array.from({ length: 12 }, () => newFixture()));
        const live = await rawIn(slow);
        live.watch(seed.slug, ids);
        await until('the first', () => live.matches() > 0);
        const [keep = '', ...rest] = ids.slice(-4);
        live.send(
          `4299${JSON.stringify(['unwatch', { fixtureIds: ids.filter((id) => id !== keep) }])}`,
        );
        await until('the answer', () => live.got('4399'));
        const from = live.frames.findIndex((f) => f.startsWith('4399'));
        await until('the one it keeps', () => matchesIn(live).some((m) => m.fixture.id === keep));
        // Every other build that was under way is over by the time this one has come.
        await sync(keep, [clock(), goal()], slow);
        await until('the goal', () => matchesIn(live).some((m) => score(m)?.[0] === 1));
        const after = matchesIn(live, from).map((m) => m.fixture.id);
        expect(after.filter((id) => rest.includes(id))).toEqual([]);
        await stop(slow);
      });

      it('each match has its turn, however often others change', async () => {
        const slow = await onSlowLine(10_000_000 / 8);
        const views = slow.get(LiveViewService);
        const build = views.build.bind(views);
        jest.spyOn(views, 'build').mockImplementation(async (orgId, id) => {
          const view = await build(orgId, id);
          // Time for others to come in between.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return view && { ...view, slug: 'x'.repeat(60_000) };
        });
        const ids = await Promise.all(Array.from({ length: 12 }, () => newFixture()));
        const live = await rawIn(slow);
        const { waiting } = stateOf(slow).clients.get(connOf(slow))!;
        live.watch(seed.slug, ids);
        await until('the others to wait', () => waiting.size === 11);
        const order = [...waiting];
        const [first = ''] = ids.filter((id) => !waiting.has(id));
        // The one it has already, and one that waits, change all the time.
        const changing = setInterval(() => {
          for (const id of [first, order[8]!]) slow.get(LivePublisher).changed(seed.orgId, id);
        }, 10);
        await until('a second round', () => live.matches() > 13, 10_000);
        clearInterval(changing);
        const got = matchesIn(live).map((m) => m.fixture.id);
        expect(got.slice(0, 13)).toEqual([first, ...order, first]);
        await stop(slow);
      });

      it('a match that changes while it is next is sent once, then the others have their turn', async () => {
        const slow = await onSlowLine(10_000_000 / 8);
        jest.spyOn(slow.get(LiveViewService), 'build').mockImplementation(async (_org, id) => {
          await pause(60);
          return { slug: 'x'.repeat(60_000), fixture: { id } } as LiveMatch;
        });
        const ids = await Promise.all(Array.from({ length: 12 }, () => newFixture()));
        const live = await rawIn(slow);
        const { waiting } = stateOf(slow).clients.get(connOf(slow))!;
        live.watch(seed.slug, ids);
        await until('the others to wait', () => waiting.size === 11);
        const order = [...waiting];
        const [first = ''] = ids.filter((id) => !waiting.has(id));
        // So a build of it is often under way already when its turn comes.
        const changing = setInterval(() => {
          const [next] = waiting;
          if (next) slow.get(LivePublisher).changed(seed.orgId, next);
        }, 10);
        await until('all of them', () => live.matches() >= 12, 15_000);
        clearInterval(changing);
        const got = matchesIn(live).map((m) => m.fixture.id);
        expect(got.slice(0, 12)).toEqual([first, ...order]);
        await stop(slow);
      });

      it.each([
        ['is unwatched', 'unwatch'],
        ['cannot be read', 'fail'],
        ['is not public any more', 'hide'],
        ['is being built already, for a change', 'change'],
      ])('the next one %s: the others follow at once, and nothing comes twice', async (_, how) => {
        // For the last, a match takes longer than the 250 ms between builds.
        const slow = await onSlowLine(how === 'change' ? 150_000 : 10_000_000 / 8);
        const ids = await Promise.all(Array.from({ length: 4 }, () => newFixture()));
        let next = '';
        let builds = 0;
        let broken = how === 'fail';
        jest.spyOn(slow.get(LiveViewService), 'build').mockImplementation(async (_org, id) => {
          if (id === next) {
            builds++;
            await pause(300);
            if (broken) throw new Error('db is away');
            if (how === 'hide') return null;
          }
          return { slug: 'x'.repeat(60_000), fixture: { id } } as LiveMatch;
        });
        const live = await rawIn(slow);
        const { waiting } = stateOf(slow).clients.get(connOf(slow))!;
        live.watch(seed.slug, ids);
        await until('the others to wait', () => waiting.size === 3);
        const [first = ''] = ids.filter((id) => !waiting.has(id));
        const others = [...waiting].slice(1);
        next = [...waiting][0]!;
        if (how === 'change') slow.get(LivePublisher).changed(seed.orgId, next);
        await until('the build', () => builds === 1);
        // Asks for no answer: that would wake the queue as well.
        if (how === 'unwatch')
          live.send(`42${JSON.stringify(['unwatch', { fixtureIds: [next] }])}`);
        const got = () => matchesIn(live).map((m) => m.fixture.id);
        const most = how === 'change' ? 4000 : 1500;
        await until('the others', () => others.every((id) => got().includes(id)), most);
        broken = false;
        if (how === 'fail') await until('it after all', () => got().includes(next));
        await pause(600);
        const expected = {
          unwatch: [first, ...others],
          fail: [first, ...others, next],
          hide: [first, ...others],
          change: [first, next, ...others],
        }[how];
        expect(got()).toEqual(expected);
        expect(builds).toBe(how === 'fail' ? 2 : 1);
        await stop(slow);
      });

      it('nothing is built for a socket that left while matches waited, though its connection stays', async () => {
        const slow = await onSlowLine(10_000_000 / 8);
        pad(slow, 60_000);
        const ids = await Promise.all(Array.from({ length: 12 }, () => newFixture()));
        // Somebody else watches them too, so they are not forgotten.
        const other = await rawIn(slow);
        other.watch(seed.slug, ids);
        await until('all', () => other.matches() === 12);
        const leaving = await rawIn(slow);
        const conn = connOf(slow);
        const { waiting } = stateOf(slow).clients.get(conn)!;
        leaving.watch(seed.slug, ids);
        await until('some to wait', () => waiting.size > 5);
        leaving.send('41');
        await until('it to leave', () => slow.get(LiveGateway).server.of('/').sockets.size === 1);
        // What was under way may end.
        await pause(600);
        const build = jest.spyOn(slow.get(LiveViewService), 'build');
        build.mockClear();
        await pause(1500);
        expect(build).not.toHaveBeenCalled();
        expect(conn.readyState).toBe('open');
        expect(waiting.size).toBe(0);
        await stop(slow);
      });

      it('in any order of events all end with the last version, and nothing is left behind', async () => {
        // The same choices each time; only their timing differs.
        let state = 20261223;
        const random = () => {
          state = (state + 0x6d2b79f5) | 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
        };
        const speeds = [400_000, 2_000_000, 50_000_000];
        let lines = 0;
        const mixed = await onSlowLine(() => speeds[lines++ % speeds.length]!);
        const views = mixed.get(LiveViewService);
        const gateway = mixed.get(LiveGateway);
        const { clients, watched } = stateOf(mixed);
        const ids = Array.from({ length: 20 }, (_, i) => `m${i}`);
        const some = (share: number) => ids.filter(() => random() < share);
        const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;

        const revisions = new Map(ids.map((id) => [id, 0]));
        const hidden = new Set<string>();
        const building = new Set<string>();
        const startedAt = new Map<string, number>();
        const faults: string[] = [];
        let failing = true;
        let built = 0;
        jest.spyOn(views, 'visible').mockImplementation(async (_site, asked) => [...asked]);
        jest.spyOn(views, 'build').mockImplementation(async (_org, id) => {
          const now = performance.now();
          built++;
          if (building.has(id)) faults.push(`${id} is built twice at a time`);
          // 250 ms apart. A timer can be early by as long as the process was busy.
          if (now - (startedAt.get(id) ?? -Infinity) < 200) faults.push(`${id} is built too soon`);
          building.add(id);
          startedAt.set(id, now);
          const revision = revisions.get(id)!;
          const shown = !hidden.has(id);
          const fails = failing && Math.random() < 0.1;
          await pause(Math.random() * 60);
          building.delete(id);
          if (fails) throw new Error('db is away');
          const slug = 'x'.repeat(2000 + Math.random() * 60_000);
          return shown ? ({ slug, fixture: { id, revision } } as LiveMatch) : null;
        });
        const change = (id: string) => {
          revisions.set(id, revisions.get(id)! + 1);
          mixed.get(LivePublisher).changed(seed.orgId, id);
        };

        interface Phone {
          live: RawLive;
          wants: Set<string>;
          got: Map<string, number>;
          read: number;
        }
        const enter = async (wants: Set<string>): Promise<Phone> => {
          const live = await rawIn(mixed);
          if (wants.size > 0) live.watch(seed.slug, [...wants]);
          return { live, wants, got: new Map(), read: 0 };
        };
        /** Reads what is new, and says whether it has the last version of all it watches. */
        const upToDate = (phone: Phone): boolean => {
          const { live, wants, got } = phone;
          for (const { fixture } of matchesIn(live, phone.read)) {
            if (fixture.revision < (got.get(fixture.id) ?? 0)) faults.push('an older one came');
            got.set(fixture.id, fixture.revision);
          }
          phone.read = live.frames.length;
          return [...wants].every((id) => got.get(id) === revisions.get(id));
        };
        const sampling = setInterval(() => {
          for (const conn of clients.keys()) {
            if (queued(conn) > MAX_QUEUED_BYTES + 10_000) faults.push('too much is queued');
          }
        }, 5);

        const phones: Phone[] = [];
        for (let i = 0; i < 6; i++) phones.push(await enter(new Set(some(0.6))));
        for (let step = 0; step < 400; step++) {
          const at = Math.floor(random() * phones.length);
          const { live, wants } = phones[at]!;
          const what = random();
          if (what < 0.05) {
            const more = some(0.2);
            for (const id of more) wants.add(id);
            live.watch(seed.slug, more);
          } else if (what < 0.1) {
            const fewer = some(0.2);
            for (const id of fewer) wants.delete(id);
            live.send(`42${JSON.stringify(['unwatch', { fixtureIds: fewer }])}`);
          } else if (what < 0.12) {
            // Leaves, but keeps its connection. Or that breaks.
            if (random() < 0.7) live.send('41');
            else live.destroy();
            phones[at] = await enter(wants);
          } else if (what < 0.15) {
            const id = pick(ids);
            if (hidden.delete(id)) change(id);
            else hidden.add(id);
          } else {
            change(pick(ids));
          }
          await pause(10);
        }
        failing = false;
        for (const id of [...hidden]) {
          hidden.delete(id);
          change(id);
        }

        await until('the last versions', () => phones.map(upToDate).every(Boolean), 15_000);
        clearInterval(sampling);
        await pause(500);
        const before = built;
        await pause(1000);
        expect(built).toBe(before);
        expect([...clients.values()].filter((c) => c.waiting.size > 0)).toEqual([]);
        expect([...watched.values()].filter((m) => m.joined.size > 0 || m.changed)).toEqual([]);

        // They leave in each of the ways there are.
        phones.forEach(({ live }, i) => {
          if (i % 3 === 0) live.send('41');
          else if (i % 3 === 1) live.destroy();
          else live.send(`42${JSON.stringify(['unwatch', { fixtureIds: ids }])}`);
        });
        await until('the matches to be forgotten', () => watched.size === 0);
        expect(built).toBe(before);
        for (const live of raws) live.destroy();
        await until('the connections to be forgotten', () => clients.size === 0);
        expect(gateway.addresses.count('127.0.0.1') + gateway.pending.count('127.0.0.1')).toBe(0);
        expect(faults).toEqual([]);
        await stop(mixed);
      });

      it('a phone has a minute to answer a ping, which may wait behind megabytes', async () => {
        const live = await raw();
        const { pingInterval, pingTimeout } = JSON.parse(live.frames[0]!.slice(1)) as {
          pingInterval: number;
          pingTimeout: number;
        };
        expect({ pingInterval, pingTimeout }).toEqual({
          pingInterval: 25_000,
          pingTimeout: 60_000,
        });
      });

      it('one that does not read is cut off, whatever it sends, and holds up nobody', async () => {
        // The gateway reads it from here each time.
        jest.replaceProperty(
          jest.requireActual<{ STALLED_MS: number }>('../src/live/limits'),
          'STALLED_MS',
          1000,
        );
        // Less than MAX_UNREAD_BYTES, so that only the time it takes can end it.
        const big = 300_000;
        pad(app, big);
        const id = await newFixture();
        const reader = await rawIn();
        const stuck = await rawIn();
        const conn = connOf(app);
        for (const live of [stuck, reader]) {
          live.watch(seed.slug, [id]);
          await until('the first', () => live.matches() === 1);
        }
        stuck.pause();
        let most = 0;
        await until(
          'the cut',
          () => {
            app.get(LivePublisher).changed(seed.orgId, id);
            stuck.send('42["unwatch",{"fixtureIds":[]}]');
            most = Math.max(most, queued(conn));
            return conn.readyState === 'closed';
          },
          15_000,
        );
        // One message may be over the limit, but not two.
        expect(most).toBeLessThan(big + 10_000);
        const before = reader.matches();
        app.get(LivePublisher).changed(seed.orgId, id);
        await until('the next', () => reader.matches() > before);
        expect(reader.closed()).toBe(false);
      });

      it('a replaced connection is told so, also while a match is on its way to it', async () => {
        pad(app, 8_000_000);
        const id = await newFixture();
        const phone = { 'x-device': await register() };
        const oldest = await rawIn(app, phone);
        const conn = connOf(app);
        oldest.watch(seed.slug, [id]);
        await until('the first', () => oldest.matches() === 1);
        oldest.pause();
        app.get(LivePublisher).changed(seed.orgId, id);
        await until('one on its way', () => queued(conn) > 0);
        for (let i = 0; i < 3; i++) await rawIn(app, phone);
        oldest.resume();
        await until('the end', oldest.closed);
        expect(oldest.got('41')).toBe('41');
        expect(app.get(LiveGateway).phones.count(phone['x-device'].split('.')[0]!)).toBe(3);
      });
    });

    it('answers pile up no more than matches do', async () => {
      const live = await rawIn();
      const { server } = app.get(LiveGateway);
      const connections = server.engine.clientsCount;
      live.pause();
      await until(
        'the cut',
        () => {
          for (let i = 0; i < 2000; i++) live.send('421["unwatch",{"fixtureIds":[]}]');
          return server.engine.clientsCount === connections - 1;
        },
        15_000,
      );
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

    it('a batch once, whatever is in it, also when it is repeated, and not when it did nothing', async () => {
      const batch = [clock(), goal(), op('void', { eventOpId: randomUUID() }), op('finish')];
      await once(() => sync(id, batch));
      // The answer to the first may have been lost, before it was announced.
      await once(() => sync(id, batch));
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
      for (let i = 0; i < 3; i++) {
        const started = Date.now();
        await sync(id, [clock(), goal(), goal()], down);
        expect(Date.now() - started).toBeLessThan(5000);
      }
      // Watching works too, only changes do not come.
      const w = await watching(id, down);
      expect(score(w.last())).toEqual([6, 0]);
      await stop(down);
    });

    it('scoring does not wait for Redis to answer', async () => {
      const publish = jest.spyOn(app.get(RedisService), 'publish');
      publish.mockReturnValue(new Promise<number>(() => undefined));
      await sync(await newFixture(), [clock(), goal()]);
      expect(publish).toHaveBeenCalledTimes(1);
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
      const { addresses, pending } = ending.get(LiveGateway);
      const connections = () => addresses.count('127.0.0.1') + pending.count('127.0.0.1');
      // A phone that lost its signal: it answers nothing, not even the close.
      const gone = connect(portOf(ending), '127.0.0.1');
      gone.on('error', () => undefined);
      gone.write(
        'GET /v1/live/?EIO=4&transport=websocket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\n' +
          'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n',
      );
      await until('both sockets', () => connections() === 2);
      let openAtClose = -1;
      const close = jest.spyOn(LiveSubscription.prototype, 'close');
      close.mockImplementationOnce(function (this: LiveSubscription) {
        openAtClose = connections();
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
        for (const { conn } of app.get(LiveGateway).server.of('/').sockets.values()) {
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
