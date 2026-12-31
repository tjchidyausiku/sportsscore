import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ServiceUnavailableException } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { PrismaClient, type FixtureStatus, type Role } from '@ss/db';
import {
  NOTIFICATIONS_QUEUE,
  notifyJobId,
  STANDINGS_QUEUE,
  type NotifyJob,
  type StandingsJob,
} from '@ss/jobs';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { LivePublisher } from '../src/live/live-publisher.service';
import { NotifyQueueService } from '../src/live/notify-queue.service';
import { MatchStateService } from '../src/matches/match-state.service';
import { SyncService } from '../src/scoring/sync.service';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

interface EventBody {
  id: string;
  seq: number;
  type: string;
  clientId: string | null;
  voided: boolean;
}
interface LineupEntryBody {
  playerId: string;
  starter: boolean;
  shirtNumber: number | null;
  position: string | null;
}
interface StateBody {
  revision: number;
  status: FixtureStatus;
  period: number;
  running: boolean;
  periodEnded: boolean;
  elapsedMs: number;
  serverNow: string;
  anchorAt: string;
  homeScore: number;
  awayScore: number;
  resultSource: string | null;
  officialScore: { home: number; away: number } | null;
  seats: { side: string; deviceId: string; name: string; kind: string; doneAt: string | null }[];
  clockPhone: { deviceId: string; name: string } | null;
  twoTeam: boolean;
  lineups: { home: LineupEntryBody[]; away: LineupEntryBody[] };
  events: EventBody[];
  signOffs: { role: string; name: string; signedAt: string }[];
  flags: FlagBody[];
}
interface FlagBody {
  id: string;
  opId: string;
  bySide: string;
  about: string | null;
  missing: { type: string; period: number; clockMs: number } | null;
  note: string | null;
  outcome: string;
  decidedBy: string | null;
  decidedAt: string | null;
}
interface SyncBody {
  results: {
    opId: string;
    outcome: string;
    part?: string;
    holderName?: string;
    error?: string;
  }[];
  state: StateBody;
}
interface PackBody {
  fixture: Record<string, unknown> & { id: string };
  timezone: string;
  squads: Record<
    'home' | 'away',
    { playerId: string; name: string; shirtNumber: number | null; position: string | null }[]
  >;
  mySides: string[];
  teamSides: string[];
  state: StateBody;
}
interface Match {
  competitionId: string;
  seasonId: string;
  divisionId: string;
  homeId: string;
  awayId: string;
  fixtureId: string;
  /** Players: p1, p2 for home; q1 for away. */
  p1: string;
  p2: string;
  q1: string;
}
type Op = { opId: string; at: number; kind: string } & Record<string, unknown>;

const PREFIX = 'ss-test';
const HOUR = 3_600_000;
const HALF = 45 * 60_000;
/** What a phone sends that takes the whole match. */
const TAKE_ALL = { take: ['home', 'away', 'clock'] };

describe('Scoring: fixtures, offline pack and sync', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let redis: Redis;
  let queue: Queue<StandingsJob>;
  let news: Queue<NotifyJob>;
  let owner: RegisteredUser;
  let scorer: RegisteredUser;
  let manager: RegisteredUser;
  let homeScorer: RegisteredUser;
  let awayScorer: RegisteredUser;
  let fan: RegisteredUser;
  let otherOwner: RegisteredUser;
  let orgId: string;
  let otherOrgId: string;
  let otherPlayerId: string;
  let seq = 0;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function newOrg(u: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...as(u))
      .send({ type: 'LEAGUE', name: 'Scoring', slug: uniqueSlug('score'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function post(path: string, body: object, u = owner, org = orgId): Promise<string> {
    const res = await http()
      .post(`/v1/orgs/${org}${path}`)
      .set(...as(u))
      .send(body)
      .expect(201);
    return (res.body as { id: string }).id;
  }

  const put = (path: string, body: object) =>
    http()
      .put(`/v1/orgs/${orgId}${path}`)
      .set(...as(owner))
      .send(body)
      .expect(200);

  const mkPlayer = (extra: object = {}, u = owner, org = orgId) =>
    post(
      '/players',
      { firstName: 'Tendai', lastName: uname('Moyo'), gender: 'MALE', ...extra },
      u,
      org,
    );

  async function mkMatch(
    kickoffDate = '2027-04-03',
    kickoffTime = '15:00',
    sport = 'football',
  ): Promise<Match> {
    const competitionId = await post('/competitions', { name: uname('Cup'), sport });
    const seasonId = await post(`/competitions/${competitionId}/seasons`, {
      name: uname('Season'),
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const divisionId = await post(`/seasons/${seasonId}/divisions`, { name: uname('Div') });
    const mkTeam = () => post('/teams', { name: uname('Team'), sport, gender: 'MEN' });
    const homeId = await mkTeam();
    const awayId = await mkTeam();
    await put(`/divisions/${divisionId}/teams`, { teamIds: [homeId, awayId] });
    const fixtureId = await post(`/divisions/${divisionId}/fixtures`, {
      round: 1,
      homeTeamId: homeId,
      awayTeamId: awayId,
      kickoffDate,
      kickoffTime,
    });
    return {
      competitionId,
      seasonId,
      divisionId,
      homeId,
      awayId,
      fixtureId,
      p1: await mkPlayer(),
      p2: await mkPlayer(),
      q1: await mkPlayer(),
    };
  }

  const op = (kind: string, fields: object = {}): Op => ({
    opId: randomUUID(),
    at: Date.now(),
    kind,
    ...fields,
  });
  const goal = (m: Match, fields: object = {}): Op =>
    op('event', {
      type: 'goal',
      teamId: m.homeId,
      playerId: m.p1,
      period: 1,
      clockMs: 60_000,
      ...fields,
    });
  const clock = (fields: object = {}): Op =>
    op('clock', { period: 1, running: true, periodEnded: false, elapsedMs: 0, ...fields });
  const lineup = (m: Match, side: 'home' | 'away' = 'home'): Op =>
    side === 'home'
      ? op('lineup', {
          teamId: m.homeId,
          entries: [
            { playerId: m.p1, starter: true, shirtNumber: 9, position: 'FWD' },
            { playerId: m.p2, starter: false },
          ],
        })
      : op('lineup', { teamId: m.awayId, entries: [{ playerId: m.q1, starter: true }] });
  /** `score`: what was signed. By default that of `wholeMatch`. */
  const signOff = (role = 'REFEREE', name = 'R Moyo', [homeScore, awayScore] = [1, 0]): Op =>
    op('signOff', { role, name, homeScore, awayScore });

  const send = (m: Match, ops: unknown[], extra: object = {}, u = scorer) =>
    http()
      .post(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}/sync`)
      .set(...as(u))
      .send({ deviceId: 'phone-a', sentAt: Date.now(), ops, ...extra });
  const sync = async (m: Match, ops: unknown[], extra: object = {}, u = scorer) =>
    (await send(m, ops, extra, u).expect(200)).body as SyncBody;
  const outcomes = (body: SyncBody) =>
    body.results.map((r) => [r.outcome, r.part, r.error].filter(Boolean).join(' '));
  /** The seats as `<side> <phone> <kind>`. */
  const seatsOf = (state: StateBody) =>
    state.seats.map((seat) => `${seat.side} ${seat.deviceId} ${seat.kind}`);
  const getPack = async (m: Match, u = scorer) =>
    (
      await http()
        .get(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}`)
        .set(...as(u))
        .expect(200)
    ).body as PackBody;

  const setStatus = (m: Match, status: FixtureStatus) =>
    http()
      .patch(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}`)
      .set(...as(owner))
      .send({ status })
      .expect(200);
  const typeResult = (m: Match) =>
    put(`/fixtures/${m.fixtureId}/result`, { home: { score: 5 }, away: { score: 4 } });

  /** Everything a repeated batch must leave alone. */
  async function footprint(m: Match) {
    const fixtureId = m.fixtureId;
    const [state, seats, fixture, division, audits, events, ops, stats, jobs] = await Promise.all([
      db.matchState.findUnique({ where: { fixtureId } }),
      db.matchSeat.findMany({ where: { fixtureId }, orderBy: { side: 'asc' } }),
      db.fixture.findUniqueOrThrow({ where: { id: fixtureId } }),
      db.division.findUniqueOrThrow({ where: { id: m.divisionId } }),
      db.auditLog.count({ where: { organisationId: orgId } }),
      db.matchEvent.findMany({ where: { fixtureId }, orderBy: { seq: 'asc' } }),
      db.scoringOp.count({ where: { fixtureId } }),
      db.playerMatchStat.count({ where: { fixtureId } }),
      jobsOf(m),
    ]);
    return {
      state,
      seats,
      status: fixture.status,
      homeResult: fixture.homeResult,
      resultEnteredAt: fixture.resultEnteredAt,
      version: division.resultsVersion,
      divisionUpdatedAt: division.updatedAt,
      audits,
      events,
      ops,
      stats,
      jobs,
    };
  }

  const jobsOf = async (m: Match) =>
    (await queue.getJobs()).filter((j) => j.data.divisionId === m.divisionId).length;

  const wholeMatch = (m: Match): Op[] => {
    const second = goal(m, { period: 2, clockMs: HALF + 60_000, playerId: m.p1 });
    return [
      lineup(m, 'home'),
      lineup(m, 'away'),
      clock(),
      goal(m),
      clock({ running: false, periodEnded: true, elapsedMs: HALF }),
      clock({ period: 2 }),
      second,
      op('void', { eventOpId: second.opId }),
      clock({ period: 2, running: false, periodEnded: true, elapsedMs: HALF }),
      op('finish'),
    ];
  };

  /** Team managers and team scorers act only for the teams they are linked to. */
  const link = (u: RegisteredUser, ...teamIds: string[]) =>
    db.teamAssignment.createMany({
      data: teamIds.map((teamId) => ({ organisationId: orgId, teamId, userId: u.user.id })),
    });
  const unlink = (u: RegisteredUser, ...teamIds: string[]) =>
    db.teamAssignment.deleteMany({ where: { userId: u.user.id, teamId: { in: teamIds } } });
  const linkManager = (...teamIds: string[]) => link(manager, ...teamIds);

  beforeAll(async () => {
    const config = loadConfig();
    expect(config.QUEUE_PREFIX).toBe(PREFIX);
    app = await createApp(config);
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue<StandingsJob>(STANDINGS_QUEUE, { connection: redis, prefix: PREFIX });
    await queue.obliterate({ force: true });
    news = new Queue<NotifyJob>(NOTIFICATIONS_QUEUE, { connection: redis, prefix: PREFIX });
    await news.obliterate({ force: true });
    owner = await registerUser(app, undefined, 'Owner Ncube');
    otherOwner = await registerUser(app);
    orgId = await newOrg(owner);
    otherOrgId = await newOrg(otherOwner);
    const member = async (role: Role, name: string) => {
      const u = await registerUser(app, undefined, name);
      await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
      return u;
    };
    scorer = await member('SCORER', 'Scorer Sibanda');
    manager = await member('TEAM_MANAGER', 'Manager Dube');
    homeScorer = await member('TEAM_SCORER', 'Home Banda');
    awayScorer = await member('TEAM_SCORER', 'Away Zhou');
    fan = await member('FAN', 'Fan Phiri');
    otherPlayerId = await mkPlayer({}, otherOwner, otherOrgId);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await news.obliterate({ force: true });
    await news.close();
    redis.disconnect();
    await db.$disconnect();
    await app.close();
  });

  describe('sync: exactly once', () => {
    it('a whole match in one batch', async () => {
      const m = await mkMatch();
      const before = await footprint(m);
      const ops = wholeMatch(m);
      const body = await sync(m, ops);
      expect(body.results).toEqual(ops.map((o) => ({ opId: o.opId, outcome: 'applied' })));
      expect(body.state).toMatchObject({
        status: 'COMPLETED',
        homeScore: 1,
        awayScore: 0,
        resultSource: 'EVENTS',
        period: 2,
        running: false,
        periodEnded: true,
        elapsedMs: HALF,
        clockPhone: null,
        twoTeam: false,
      });
      expect(body.state.seats).toEqual([
        {
          side: 'home',
          deviceId: 'phone-a',
          name: 'Scorer Sibanda',
          kind: 'neutral',
          doneAt: null,
        },
      ]);
      expect(body.state.lineups.home).toEqual([
        { playerId: m.p1, starter: true, shirtNumber: 9, position: 'FWD' },
        { playerId: m.p2, starter: false, shirtNumber: null, position: null },
      ]);
      expect(body.state.lineups.away.map((e) => e.playerId)).toEqual([m.q1]);
      expect(body.state.events.map((e) => [e.clientId, e.voided])).toEqual([
        [ops[3]?.opId, false],
        [ops[6]?.opId, true],
      ]);
      const after = await footprint(m);
      expect(after.homeResult).toEqual({ score: 1 });
      expect(after.version).toBe(before.version + 1);
      expect(after.jobs).toBe(before.jobs + 1);
      const stat = await db.playerMatchStat.findFirstOrThrow({
        where: { fixtureId: m.fixtureId, playerId: m.p1 },
      });
      expect(stat.minutesPlayed).toBe(90);
      expect(stat.stats).toMatchObject({ goals: 1 });
    });

    it('the same batch twice changes nothing the second time', async () => {
      const m = await mkMatch();
      // One of them is refused, and stays refused with the same reason.
      const ops = [goal(m, { type: 'nope' }), ...wholeMatch(m)];
      const first = await sync(m, ops);
      const before = await footprint(m);
      const second = await sync(m, ops);
      expect(outcomes(second)).toEqual([
        'rejected results.unknownAction',
        ...ops.slice(1).map(() => 'duplicate'),
      ]);
      expect(second.state.revision).toBe(first.state.revision);
      expect(second.state.clockPhone).toBeNull();
      expect(await footprint(m)).toEqual(before);
    });

    it('two identical batches at once apply once', async () => {
      for (let round = 0; round < 3; round++) {
        const m = await mkMatch();
        const before = await footprint(m);
        const ops = [goal(m, { type: 'nope' }), ...wholeMatch(m)];
        const answers = await Promise.all([sync(m, ops), sync(m, ops), sync(m, ops)]);
        for (const [i, o] of ops.entries()) {
          const got = answers.map((a) => a.results[i]);
          expect(got.map((r) => r?.opId)).toEqual([o.opId, o.opId, o.opId]);
          const kinds = got.map((r) => r?.outcome).sort();
          expect(kinds).toEqual(
            i === 0 ? ['rejected', 'rejected', 'rejected'] : ['applied', 'duplicate', 'duplicate'],
          );
        }
        const after = await footprint(m);
        expect(after.events).toHaveLength(2);
        expect(after.ops).toBe(ops.length);
        expect(after.version).toBe(before.version + 1);
        expect(after.jobs).toBe(before.jobs + 1);
        expect(after.homeResult).toEqual({ score: 1 });
        expect(after.state?.deviceId).toBeNull();
        expect(
          await db.auditLog.count({
            where: { entityId: m.fixtureId, action: 'result.fromEvents' },
          }),
        ).toBe(1);
      }
    });

    it('a batch that overlaps an earlier one applies only what is new', async () => {
      const m = await mkMatch();
      const a = goal(m);
      const b = goal(m);
      await sync(m, [a]);
      const body = await sync(m, [a, b, b]);
      expect(outcomes(body)).toEqual(['duplicate', 'applied', 'duplicate']);
      expect(body.state.homeScore).toBe(2);
    });

    it('a rejected operation does not stop the ones after it', async () => {
      const m = await mkMatch();
      const body = await sync(m, [
        goal(m),
        goal(m, { type: 'nope' }),
        goal(m, { teamId: 'elsewhere' }),
        goal(m, { period: 99 }),
        op('void', { eventOpId: randomUUID() }),
        op('void', { eventId: 'missing' }),
        clock({ period: 0, running: false }),
        clock({ period: 4_000_000_000 }),
        goal(m),
      ]);
      expect(outcomes(body)).toEqual([
        'applied',
        'rejected results.unknownAction',
        'rejected fixtures.teamNotInFixture',
        'rejected results.invalidPeriod',
        'rejected results.eventNotFound',
        'rejected results.eventNotFound',
        'rejected results.invalidPeriod',
        'rejected results.invalidPeriod',
        'applied',
      ]);
      expect(body.state.homeScore).toBe(2);
      expect(body.state.events.map((e) => e.seq)).toEqual([1, 2]);
    });

    it('a rejected operation is never applied later, even once it would be allowed', async () => {
      const m = await mkMatch();
      const o = op('signOff', { role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 });
      expect(outcomes(await sync(m, [o]))).toEqual(['rejected scoring.notFinished']);
      await sync(m, wholeMatch(m));
      expect(outcomes(await sync(m, [o]))).toEqual(['rejected scoring.notFinished']);
      expect(await db.matchSignOff.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it.each([
      ['an unknown error', () => new Error('boom')],
      ['a server error', () => new ServiceUnavailableException({ message: 'errors.unknown' })],
    ])('%s aborts the batch, and sending it again finishes it', async (_what, error) => {
      const m = await mkMatch();
      const ops = [goal(m), goal(m), goal(m)];
      const states = app.get(MatchStateService);
      const touch = states.touchState.bind(states);
      let calls = 0;
      const spy = jest.spyOn(states, 'touchState').mockImplementation((...args) => {
        if (++calls === 2) return Promise.reject(error());
        return touch(...args);
      });
      const res = await send(m, ops);
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
      spy.mockRestore();
      const body = await sync(m, ops);
      expect(outcomes(body)).toEqual(['duplicate', 'applied', 'applied']);
      expect(body.state.homeScore).toBe(3);
    });

    it('voids an event logged on the web by its id', async () => {
      const m = await mkMatch();
      const eventId = await post(`/fixtures/${m.fixtureId}/events`, {
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        clockMs: 1000,
      });
      const body = await sync(m, [op('void', { eventId })]);
      expect(outcomes(body)).toEqual(['applied']);
      expect(body.state).toMatchObject({ homeScore: 0, events: [{ id: eventId, voided: true }] });
    });

    it("an operation naming another organisation's player is rejected", async () => {
      const m = await mkMatch();
      const body = await sync(m, [
        goal(m, { playerId: otherPlayerId }),
        op('lineup', { teamId: m.homeId, entries: [{ playerId: otherPlayerId, starter: true }] }),
      ]);
      expect(outcomes(body)).toEqual(['rejected players.notFound', 'rejected players.notFound']);
      expect(JSON.stringify(body.state)).not.toContain(otherPlayerId);
    });

    it("another organisation's or a missing fixture is not found", async () => {
      const m = await mkMatch();
      const res = await http()
        .post(`/v1/orgs/${otherOrgId}/scoring/fixtures/${m.fixtureId}/sync`)
        .set(...as(otherOwner))
        .send({ deviceId: 'phone-a', sentAt: Date.now(), ops: [goal(m)] })
        .expect(404);
      expect(res.body).toEqual({ message: 'fixtures.notFound' });
      await http()
        .get(`/v1/orgs/${otherOrgId}/scoring/fixtures/${m.fixtureId}`)
        .set(...as(otherOwner))
        .expect(404);
      await send({ ...m, fixtureId: 'missing' }, []).expect(404);
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });
  });

  describe('changes on the web that name what they were based on', () => {
    type Seen = { ifRevision: number | string };
    const url = (m: Match, path = '') => `/v1/orgs/${orgId}/fixtures/${m.fixtureId}${path}`;
    const typed = { home: { score: 5 }, away: { score: 4 } };
    const ways = {
      'typing a result': (m: Match) => http().put(url(m, '/result')).send(typed),
      'a result from events': (m: Match) => http().post(url(m, '/result/from-events')),
      'clearing a result': (m: Match) => http().delete(url(m, '/result')),
      'abandoning a match': (m: Match) => http().patch(url(m)).send({ status: 'ABANDONED' }),
    };
    const run = (way: keyof typeof ways, m: Match, seen: Partial<Seen>) =>
      ways[way](m)
        .query(seen)
        .set(...as(owner));
    const seenOf = async (m: Match): Promise<Seen> => ({
      ifRevision: (await getPack(m)).state.revision,
    });
    /** A match in play on phone-a; one with a result and the phone back on it, for clearing. */
    const start = async (way: keyof typeof ways) => {
      const m = await mkMatch();
      await sync(m, [lineup(m), clock(), goal(m)]);
      if (way === 'clearing a result') {
        await typeResult(m);
        await sync(m, [goal(m)]);
      }
      return m;
    };

    it.each(Object.keys(ways) as (keyof typeof ways)[])(
      '%s is refused once anything changed, and goes through when nothing did',
      async (way) => {
        const m = await start(way);
        const seen = await seenOf(m);
        await sync(m, [goal(m)]);
        let before = await footprint(m);
        const late = await run(way, m, seen).expect(409);
        expect(late.body).toEqual({ message: 'fixtures.changed' });
        expect(await footprint(m)).toEqual(before);

        // So is a match that another phone has taken.
        for (const take of [['clock'], ['home']]) {
          const current = await seenOf(m);
          await sync(m, [], { deviceId: 'phone-b', take });
          before = await footprint(m);
          expect((await run(way, m, current).expect(409)).body).toEqual({
            message: 'fixtures.changed',
          });
          expect(await footprint(m)).toEqual(before);
        }

        await run(way, m, await seenOf(m)).expect(200);
        const { state } = await getPack(m);
        expect(state.clockPhone).toBeNull();
        // The clock is free, but each side keeps its phone.
        expect(seatsOf(state)).toEqual(['home phone-b neutral']);
      },
    );

    it.each(Object.keys(ways) as (keyof typeof ways)[])(
      '%s needs no such words, and refuses ones it cannot read',
      async (way) => {
        const m = await start(way);
        const before = await footprint(m);
        for (const ifRevision of ['', 'x', '-1', '1.5']) {
          const res = await run(way, m, { ifRevision }).expect(400);
          expect(res.body).toEqual({ message: 'fixtures.invalidCondition' });
        }
        expect(await footprint(m)).toEqual(before);
        await run(way, m, {}).expect(200);
      },
    );

    it('a match that nobody touched is at revision 0', async () => {
      const m = await mkMatch();
      await run('typing a result', m, { ifRevision: 1 }).expect(409);
      await run('typing a result', m, { ifRevision: 0 }).expect(200);
    });

    it('a goal and a conditional result at once: never both unseen', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await start('typing a result');
        const seen = await seenOf(m);
        const [res] = await Promise.all([run('typing a result', m, seen), sync(m, [goal(m)])]);
        const { status, homeScore } = (await getPack(m)).state;
        expect(homeScore).toBe(2);
        expect([res.status, status]).toEqual(
          res.status === 200 ? [200, 'COMPLETED'] : [409, 'LIVE'],
        );
      }
    });
  });

  it('a fixture list with a match in play cannot be deleted, not even before the first event', async () => {
    const m = await mkMatch();
    await sync(m, [clock()]);
    const before = await footprint(m);
    const res = await http()
      .delete(`/v1/orgs/${orgId}/divisions/${m.divisionId}/fixtures`)
      .set(...as(owner))
      .expect(409);
    expect(res.body).toEqual({ message: 'fixtures.beingPlayed' });
    expect(await footprint(m)).toEqual(before);
    expect(outcomes(await sync(m, [goal(m)]))).toEqual(['applied']);
  });

  describe('sync: a seat for each side, and one clock phone', () => {
    const B = { deviceId: 'phone-b' };
    const HOME = { deviceId: 'phone-home' };
    const AWAY = { deviceId: 'phone-away' };
    const FORBIDDEN = 'scoring.teamForbidden';
    const awayGoal = (m: Match, fields: object = {}) =>
      goal(m, { teamId: m.awayId, playerId: m.q1, ...fields });
    /** A match with a scorer linked to each team. */
    const twoTeams = async () => {
      const m = await mkMatch();
      await link(homeScorer, m.homeId);
      await link(awayScorer, m.awayId);
      return m;
    };
    const ours = (m: Match, ops: unknown[], extra: object = {}) =>
      sync(m, ops, { ...HOME, ...extra }, homeScorer);
    const theirs = (m: Match, ops: unknown[], extra: object = {}) =>
      sync(m, ops, { ...AWAY, ...extra }, awayScorer);
    const opsOf = (m: Match) => db.scoringOp.count({ where: { fixtureId: m.fixtureId } });
    const repeat = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
    /** Runs `then` right after the batch's operation `n` was answered. */
    const after = (n: number, then: () => Promise<unknown>) => {
      const service = app.get(SyncService) as unknown as {
        answer(...args: unknown[]): Promise<unknown>;
      };
      const answer = service.answer.bind(service);
      let calls = 0;
      jest.spyOn(service, 'answer').mockImplementation(async (...args) => {
        const result = await answer(...args);
        if (++calls === n) await then();
        return result;
      });
    };

    it('two phones record one side each, at the same moment', async () => {
      for (let round = 0; round < 3; round++) {
        const m = await twoTeams();
        const home = [lineup(m), clock(), ...repeat(10, () => goal(m))];
        const away = [lineup(m, 'away'), ...repeat(10, () => awayGoal(m))];
        // Each sends twice at once, as after a lost answer.
        const answers = await Promise.all([
          ours(m, home),
          theirs(m, away),
          ours(m, home),
          theirs(m, away),
        ]);
        for (const [i, ops] of [home, away].entries()) {
          for (const n of ops.keys()) {
            const got = [answers[i], answers[i + 2]].map((a) => a?.results[n]?.outcome).sort();
            expect(got).toEqual(['applied', 'duplicate']);
          }
        }
        const { state } = await getPack(m);
        expect(state).toMatchObject({
          homeScore: 10,
          awayScore: 10,
          status: 'LIVE',
          twoTeam: true,
          clockPhone: { deviceId: 'phone-home', name: 'Home Banda' },
          // One for each operation: a seat that comes with one raises it no further.
          revision: home.length + away.length,
        });
        expect(state.seats).toEqual([
          { side: 'home', ...HOME, name: 'Home Banda', kind: 'team', doneAt: null },
          { side: 'away', ...AWAY, name: 'Away Zhou', kind: 'team', doneAt: null },
        ]);
        expect(state.events.map((e) => e.seq)).toEqual(repeat(20, () => 0).map((_, i) => i + 1));
        const sent = [...home, ...away].filter((o) => o.kind === 'event').map((o) => o.opId);
        expect(state.events.map((e) => e.clientId).sort()).toEqual(sent.sort());
      }
    });

    it("an away phone's home goal answers forbidden and stores nothing", async () => {
      const m = await twoTeams();
      const [first, own] = [goal(m), awayGoal(m)];
      await ours(m, [first]);
      const { state } = await theirs(m, [own]);
      const eventId = state.events[0]?.id;
      const ops = [
        goal(m),
        op('void', { eventOpId: first.opId }),
        op('void', { eventId }),
        // Neither in place of an action of the other team, nor for it in place of an own one.
        awayGoal(m, { replaces: { eventOpId: first.opId } }),
        awayGoal(m, { replaces: { eventId } }),
        goal(m, { replaces: { eventOpId: own.opId } }),
        lineup(m),
      ];
      const before = await footprint(m);
      for (const extra of [{}, TAKE_ALL, { take: ['home'] }]) {
        const body = await theirs(m, ops, extra);
        expect(body.results).toEqual(
          ops.map(({ opId }) => ({
            opId,
            outcome: 'forbidden',
            part: 'home',
            error: FORBIDDEN,
          })),
        );
        expect(seatsOf(body.state)).toEqual(['home phone-home team', 'away phone-away team']);
        if (!('take' in extra)) expect(await footprint(m)).toEqual(before);
      }
      expect(await opsOf(m)).toBe(2);
      expect((await getPack(m)).state.events.map((e) => e.voided)).toEqual([false, false]);
    });

    it('an action that replaces one of the other side needs both sides', async () => {
      const m = await twoTeams();
      const [first, wrong] = [goal(m), goal(m)];
      await ours(m, [first]);
      // The league's scorer has the away side only.
      const swap = [
        op('void', { eventOpId: first.opId }),
        awayGoal(m, { replaces: { eventOpId: first.opId } }),
      ];
      expect(outcomes(await sync(m, [awayGoal(m), ...swap]))).toEqual([
        'applied',
        'taken home',
        'taken home',
      ]);
      const body = await sync(m, [...swap, wrong], { take: ['home'] });
      expect(outcomes(body)).toEqual(['applied', 'applied', 'applied']);
      expect(body.state).toMatchObject({ homeScore: 1, awayScore: 2 });
    });

    it('taking over the away side leaves the home phone alone', async () => {
      const m = await twoTeams();
      await linkManager(m.awayId);
      await ours(m, [clock(), goal(m)]);
      const late = awayGoal(m);
      await theirs(m, [awayGoal(m)]);
      const home = (await footprint(m)).seats[0];

      // Without asking for it, a colleague does not get the side either.
      const asked = await sync(m, [awayGoal(m)], B, manager);
      expect(asked.results[0]).toMatchObject({
        outcome: 'taken',
        part: 'away',
        holderName: 'Away Zhou',
      });
      const taken = await sync(m, [awayGoal(m)], { ...B, take: ['away'] }, manager);
      expect(outcomes(taken)).toEqual(['applied']);
      expect(seatsOf(taken.state)).toEqual(['home phone-home team', 'away phone-b team']);

      const body = await theirs(m, [late]);
      expect(body.results).toEqual([
        { opId: late.opId, outcome: 'taken', part: 'away', holderName: 'Manager Dube' },
      ]);
      expect(outcomes(await ours(m, [goal(m), clock()]))).toEqual(['applied', 'applied']);
      expect((await footprint(m)).seats[0]).toEqual(home);
      // Taken back, what was kept arrives.
      expect(outcomes(await theirs(m, [late], { take: ['away'] }))).toEqual(['applied']);
      expect((await getPack(m)).state).toMatchObject({ homeScore: 2, awayScore: 3 });
    });

    it('a side that is held answers taken, and the clock and other side in that batch are applied', async () => {
      const m = await twoTeams();
      await ours(m, [goal(m)]);
      const ops = [goal(m), clock(), awayGoal(m), goal(m), lineup(m), awayGoal(m), op('finish')];
      const body = await sync(m, ops);
      // A lineup needs no seat, only the right to set it.
      expect(outcomes(body)).toEqual([
        'taken home',
        'applied',
        'applied',
        'taken home',
        'applied',
        'applied',
        'rejected results.playerNotInLineup',
      ]);
      expect(body.state).toMatchObject({ homeScore: 1, awayScore: 2 });
      expect(seatsOf(body.state)).toEqual(['home phone-home team', 'away phone-a neutral']);
      expect(await opsOf(m)).toBe(6);
    });

    it('covering needs a free side and take, and the real team gets its side back without', async () => {
      const m = await twoTeams();
      await put(`/seasons/${m.seasonId}/teams/${m.awayId}/squad`, {
        members: [{ playerId: m.q1, shirtNumber: 4 }],
      });
      const refused = `forbidden away ${FORBIDDEN}`;
      const covered = awayGoal(m);
      expect(outcomes(await ours(m, [covered, lineup(m, 'away')]))).toEqual([refused, refused]);
      expect(await opsOf(m)).toBe(0);
      expect((await getPack(m, homeScorer)).squads.away).toEqual([]);

      const body = await ours(m, [covered, lineup(m, 'away')], { take: ['away'] });
      expect(outcomes(body)).toEqual(['applied', 'applied']);
      expect(seatsOf(body.state)).toEqual(['away phone-home covering']);
      expect(body.state.twoTeam).toBe(true);
      // Covered once, the side needs no asking.
      expect(outcomes(await ours(m, [awayGoal(m), goal(m)]))).toEqual(['applied', 'applied']);
      const pack = await getPack(m, homeScorer);
      expect(pack).toMatchObject({ mySides: ['home'], teamSides: ['home'] });
      expect(pack.squads.away).toMatchObject([{ playerId: m.q1, shirtNumber: 4 }]);
      // The league's scorer has to ask.
      expect(outcomes(await sync(m, [awayGoal(m)]))).toEqual(['taken away']);

      const back = await theirs(m, [awayGoal(m)]);
      expect(outcomes(back)).toEqual(['applied']);
      expect(seatsOf(back.state)).toEqual(['home phone-home team', 'away phone-away team']);
      const late = [awayGoal(m), lineup(m, 'away'), goal(m)];
      for (const extra of [{}, { take: ['away'] }]) {
        expect(outcomes(await ours(m, late.slice(0, 2), extra))).toEqual([refused, refused]);
      }
      expect(outcomes(await ours(m, late))).toEqual([refused, refused, 'applied']);
      expect((await getPack(m, homeScorer)).state).toMatchObject({ homeScore: 2, awayScore: 3 });
    });

    it('whoever covers a side can go on with another phone, but has to ask', async () => {
      const m = await twoTeams();
      await ours(m, [awayGoal(m)], { take: ['away'] });
      const late = awayGoal(m);
      expect(outcomes(await ours(m, [late], B))).toEqual([`forbidden away ${FORBIDDEN}`]);
      const body = await ours(m, [late], { ...B, take: ['away'] });
      expect(outcomes(body)).toEqual(['applied']);
      expect(seatsOf(body.state)).toEqual(['away phone-b covering']);
    });

    it('a covering seat is free again once its holder may record nothing here', async () => {
      const m = await twoTeams();
      await linkManager(m.homeId);
      await ours(m, [awayGoal(m)], { take: ['away'] });
      const cover = { ...B, take: ['away'] };
      const refused = `forbidden away ${FORBIDDEN}`;
      expect(outcomes(await sync(m, [awayGoal(m)], cover, manager))).toEqual([refused]);
      await unlink(homeScorer, m.homeId);
      const body = await sync(m, [awayGoal(m)], cover, manager);
      expect(outcomes(body)).toEqual(['applied']);
      expect(seatsOf(body.state)).toEqual(['away phone-b covering']);
    });

    describe('cover: a side that nobody has', () => {
      const COVER = { cover: ['away'] };
      const refused = `forbidden away ${FORBIDDEN}`;

      it('is given before the operations, so that the result has its goals', async () => {
        const m = await twoTeams();
        const ops = [
          lineup(m, 'away'),
          lineup(m),
          clock(),
          goal(m),
          awayGoal(m),
          awayGoal(m),
          op('finish'),
        ];
        const body = await ours(m, ops, COVER);
        expect(outcomes(body)).toEqual(ops.map(() => 'applied'));
        expect(seatsOf(body.state)).toEqual(['home phone-home team', 'away phone-home covering']);
        expect(body.state).toMatchObject({
          status: 'COMPLETED',
          homeScore: 1,
          awayScore: 2,
          officialScore: { home: 1, away: 2 },
        });

        // Once more, as after a lost answer.
        const before = await footprint(m);
        const again = await ours(m, ops, COVER);
        expect(outcomes(again)).toEqual(ops.map(() => 'duplicate'));
        expect(again.state.revision).toBe(body.state.revision);
        expect(await footprint(m)).toEqual(before);
      });

      it("comes with the kind of seat that the person's rights give", async () => {
        const m = await twoTeams();
        expect(seatsOf((await ours(m, [], { cover: ['home', 'away'] })).state)).toEqual([
          'home phone-home team',
          'away phone-home covering',
        ]);
        const other = await twoTeams();
        expect(seatsOf((await sync(other, [], COVER)).state)).toEqual(['away phone-a neutral']);
      });

      it('raises the revision once, together with `take`', async () => {
        const m = await twoTeams();
        const { state } = await ours(m, [], { take: ['home', 'clock'], ...COVER });
        expect(state.revision).toBe(1);
        expect(seatsOf(state)).toEqual(['home phone-home team', 'away phone-home covering']);
        expect(state.clockPhone?.deviceId).toBe('phone-home');
      });

      it('leaves the side with another phone, whoever has it and whoever asks', async () => {
        const m = await twoTeams();
        await linkManager(m.homeId);
        await ours(m, [awayGoal(m)], COVER);
        const stays = async (ask: () => Promise<SyncBody>, answers: string[]) => {
          const before = await footprint(m);
          expect(outcomes(await ask())).toEqual(answers);
          expect(await footprint(m)).toEqual(before);
        };
        // Another person who would cover, and the same one on another phone.
        await stays(() => sync(m, [awayGoal(m)], { ...B, ...COVER }, manager), [refused]);
        await stays(() => ours(m, [awayGoal(m)], { ...B, ...COVER }), [refused]);
        // Neutral scorers may record the side, and the team may have it back: by asking for it.
        await stays(() => sync(m, [awayGoal(m)], COVER), ['taken away']);
        await stays(() => sync(m, [], COVER), []);
        await stays(() => theirs(m, [], COVER), []);

        await theirs(m, [awayGoal(m)]);
        await stays(() => ours(m, [awayGoal(m)], COVER), [refused]);
        await stays(() => theirs(m, [awayGoal(m)], { ...B, ...COVER }), ['taken away']);
        await stays(() => sync(m, [awayGoal(m)], COVER), ['taken away']);
      });

      it('may have a seat of someone who may record nothing here any more', async () => {
        const m = await twoTeams();
        await linkManager(m.homeId);
        await ours(m, [awayGoal(m)], COVER);
        await unlink(homeScorer, m.homeId);
        const body = await sync(m, [awayGoal(m)], { ...B, ...COVER }, manager);
        expect(outcomes(body)).toEqual(['applied']);
        expect(seatsOf(body.state)).toEqual(['away phone-b covering']);
      });

      it('goes to one of two phones that name it at the same moment', async () => {
        for (let round = 0; round < 5; round++) {
          const m = await twoTeams();
          await linkManager(m.homeId);
          const bodies = await Promise.all([
            ours(m, [awayGoal(m), awayGoal(m)], COVER),
            sync(m, [awayGoal(m), awayGoal(m)], { ...B, ...COVER }, manager),
          ]);
          expect(bodies.map((b) => outcomes(b).join()).sort()).toEqual([
            'applied,applied',
            `${refused},${refused}`,
          ]);
          const { state } = await getPack(m);
          const winner =
            outcomes(bodies[0] as SyncBody)[0] === 'applied' ? 'phone-home' : 'phone-b';
          expect(seatsOf(state)).toEqual([`away ${winner} covering`]);
          expect(state.awayScore).toBe(2);
        }
      });

      it.each(['POSTPONED', 'CANCELLED'] as const)('is not given while %s', async (status) => {
        const m = await twoTeams();
        await setStatus(m, status);
        const before = await footprint(m);
        expect(outcomes(await ours(m, [lineup(m, 'away')], COVER))).toEqual([refused]);
        expect(await footprint(m)).toEqual(before);
      });

      it('is for those who may record in the match', async () => {
        const m = await twoTeams();
        await linkManager(
          await post('/teams', { name: uname('Team'), sport: 'football', gender: 'MEN' }),
        );
        await send(m, [], COVER, manager).expect(403);
        expect((await getPack(m)).state.seats).toEqual([]);
      });
    });

    it('the away phone takes the clock when the home phone is gone', async () => {
      const m = await twoTeams();
      await ours(m, [clock(), goal(m)]);
      await theirs(m, [awayGoal(m)]);
      const half = clock({ running: false, periodEnded: true, elapsedMs: HALF });
      const refused = await theirs(m, [half]);
      expect(refused.results).toEqual([
        { opId: half.opId, outcome: 'taken', part: 'clock', holderName: 'Home Banda' },
      ]);
      expect(refused.state).toMatchObject({ running: true, periodEnded: false });
      const body = await theirs(m, [half, clock({ period: 2 })], { take: ['clock'] });
      expect(outcomes(body)).toEqual(['applied', 'applied']);
      expect(body.state.clockPhone).toEqual({ ...AWAY, name: 'Away Zhou' });
      expect(seatsOf(body.state)).toEqual(['home phone-home team', 'away phone-away team']);

      // The old clock phone comes back: its side counts, its clock and its end do not.
      const old = [clock({ period: 1 }), goal(m), op('finish')];
      const back = await ours(m, old);
      expect(outcomes(back)).toEqual(['taken clock', 'applied', 'taken clock']);
      expect(back.state).toMatchObject({ status: 'LIVE', period: 2, running: true });

      await theirs(m, [lineup(m, 'away')]);
      await ours(m, [lineup(m)]);
      const done = await theirs(m, [op('finish')]);
      expect(outcomes(done)).toEqual(['applied']);
      expect(done.state).toMatchObject({
        status: 'COMPLETED',
        officialScore: { home: 2, away: 1 },
        clockPhone: null,
      });
      expect(seatsOf(done.state)).toHaveLength(2);
      // Nobody has the clock now, so the other team may end the match again after a correction.
      expect(outcomes(await ours(m, [goal(m), op('finish')]))).toEqual(['applied', 'applied']);
      expect((await getPack(m)).state.officialScore).toEqual({ home: 3, away: 1 });
    });

    it('of two phones that start the clock at once, one runs it', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await twoTeams();
        const bodies = await Promise.all([
          ours(m, [clock(), goal(m), clock({ elapsedMs: 1 })]),
          theirs(m, [clock(), awayGoal(m), clock({ elapsedMs: 2 })]),
        ]);
        expect(bodies.map((b) => outcomes(b).join()).sort()).toEqual([
          'applied,applied,applied',
          'taken clock,applied,taken clock',
        ]);
        const { state } = await getPack(m);
        const mine = outcomes(bodies[0] as SyncBody)[0] === 'applied';
        expect(state).toMatchObject({
          elapsedMs: mine ? 1 : 2,
          clockPhone: { deviceId: mine ? 'phone-home' : 'phone-away' },
        });
      }
    });

    it('rights removed in the middle of a match answer forbidden; linked again, the same operation is applied once', async () => {
      const m = await twoTeams();
      await link(homeScorer, m.awayId);
      await ours(m, [goal(m), awayGoal(m)]);
      await unlink(homeScorer, m.homeId);
      const kept = goal(m);
      for (let i = 0; i < 2; i++) {
        expect(outcomes(await ours(m, [kept, awayGoal(m)]))).toEqual([
          `forbidden home ${FORBIDDEN}`,
          'applied',
        ]);
      }
      await link(homeScorer, m.homeId);
      expect(outcomes(await ours(m, [kept]))).toEqual(['applied']);
      expect(outcomes(await ours(m, [kept]))).toEqual(['duplicate']);
      expect((await getPack(m)).state.homeScore).toBe(2);
    });

    it.each([
      ['a link', () => 'taken'],
      ['every role', () => 'gone'],
    ])('%s removed in the middle of a batch counts at once', async (_what, how) => {
      const m = await twoTeams();
      const helper = await registerUser(app, undefined, 'Helper Nkomo');
      const roles = how() === 'gone' ? (['SCORER'] as const) : (['TEAM_SCORER'] as const);
      await db.membership.createMany({
        data: roles.map((role) => ({ userId: helper.user.id, organisationId: orgId, role })),
      });
      await link(helper, m.homeId, m.awayId);
      const ops = [goal(m), goal(m), awayGoal(m)];
      after(1, async () => {
        if (how() === 'gone') await db.membership.deleteMany({ where: { userId: helper.user.id } });
        else await unlink(helper, m.homeId);
      });
      const body = await sync(m, ops, B, helper);
      const [home, away] = ['home', 'away'].map((side) => `forbidden ${side} ${FORBIDDEN}`);
      expect(outcomes(body)).toEqual(['applied', home, how() === 'gone' ? away : 'applied']);
    });

    it('a clock change of someone who lost every right ends the batch, and is not refused for good', async () => {
      const m = await twoTeams();
      const ops = [goal(m), clock()];
      after(1, () => unlink(homeScorer, m.homeId));
      const res = await send(m, ops, HOME, homeScorer).expect(403);
      expect(res.body).toEqual({ message: 'orgs.forbidden' });
      await link(homeScorer, m.homeId);
      expect(outcomes(await ours(m, ops))).toEqual(['duplicate', 'applied']);
    });

    it('a repeated batch is all duplicate, also when the side and the right are gone', async () => {
      const m = await twoTeams();
      await link(homeScorer, m.awayId);
      const first = goal(m);
      const ops = [lineup(m), clock(), first, op('void', { eventOpId: first.opId }), awayGoal(m)];
      await ours(m, ops);
      await sync(m, [], { ...B, ...TAKE_ALL }, owner);
      await unlink(homeScorer, m.homeId);
      const before = await footprint(m);
      expect(outcomes(await ours(m, ops))).toEqual(ops.map(() => 'duplicate'));
      expect(await footprint(m)).toEqual(before);
    });

    it('what is about an action that was not taken gets the same answer', async () => {
      const m = await twoTeams();
      await ours(m, [goal(m)]);
      await theirs(m, [awayGoal(m)]);
      const chain = (first: Op, make: () => Op) => {
        const next = { ...make(), replaces: { eventOpId: first.opId } };
        return [
          first,
          op('void', { eventOpId: first.opId }),
          next,
          op('void', { eventOpId: next.opId }),
        ];
      };
      const before = await footprint(m);
      const ops = chain(goal(m), () => goal(m));
      const taken = await sync(m, ops);
      expect(taken.results).toEqual(
        ops.map(({ opId }) => ({
          opId,
          outcome: 'taken',
          part: 'home',
          holderName: 'Home Banda',
        })),
      );
      // The second action would be for a side that the phone has.
      const across = chain(goal(m), () => awayGoal(m));
      expect(outcomes(await theirs(m, across))).toEqual(
        across.map(() => `forbidden home ${FORBIDDEN}`),
      );
      expect(await footprint(m)).toEqual(before);
      const late = await sync(m, ops, { take: ['home'] });
      expect(outcomes(late)).toEqual(ops.map(() => 'applied'));
      expect(late.state.homeScore).toBe(1);
    });

    it('the void of an unsent action that was wrong itself is still refused', async () => {
      const m = await twoTeams();
      const wrong = goal(m, { type: 'nope' });
      const body = await ours(m, [wrong, op('void', { eventOpId: wrong.opId })]);
      expect(outcomes(body)).toEqual([
        'rejected results.unknownAction',
        'rejected results.eventNotFound',
      ]);
      // Nothing was applied, so the side is still free.
      expect(body.state.seats).toEqual([]);
    });

    it('tells followers of a correction whose event came too late for the seat', async () => {
      const m = await twoTeams();
      const [first, second] = [goal(m), goal(m)];
      await ours(m, [first, second]);
      await sleep(200);
      await news.obliterate({ force: true });
      const ops = [
        op('void', { eventOpId: second.opId }),
        goal(m, { playerId: m.p2, replaces: { eventOpId: second.opId } }),
      ];
      after(1, () => sync(m, [], { ...B, take: ['home'] }, owner));
      expect(outcomes(await ours(m, ops))).toEqual(['applied', 'taken home']);
      const told = async () =>
        (await news.getJobs()).filter((j) => j.data.fixtureId === m.fixtureId);
      for (let i = 0; i < 50 && (await told()).length < 1; i++) await sleep(20);
      expect((await told()).map((j) => `${j.data.kind} ${j.data.marker}`)).toEqual(['score 1']);
      // Sent again, the void is a duplicate, and there is nothing to tell.
      jest.restoreAllMocks();
      await news.obliterate({ force: true });
      expect(outcomes(await ours(m, ops))).toEqual(['duplicate', 'taken home']);
      await sleep(200);
      expect(await told()).toEqual([]);
      // Taken back, the correction still counts.
      const back = await ours(m, ops, { take: ['home'] });
      expect(outcomes(back)).toEqual(['duplicate', 'applied']);
      expect(back.state.homeScore).toBe(2);
    });

    it('of two phones that record the same side at once, exactly one gets it', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await mkMatch();
        const bodies = await Promise.all([
          sync(m, [goal(m), goal(m)]),
          sync(m, [goal(m), goal(m)], B, owner),
        ]);
        expect(bodies.map((b) => outcomes(b).join()).sort()).toEqual([
          'applied,applied',
          'taken home,taken home',
        ]);
        expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(2);
      }
    });

    it('two phones that take the same side at once lose and double nothing', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await mkMatch();
        const [a, b] = [repeat(8, () => goal(m)), repeat(8, () => goal(m))];
        const bodies = await Promise.all([
          sync(m, a, TAKE_ALL),
          sync(m, b, { ...B, ...TAKE_ALL }, owner),
        ]);
        const kinds = bodies.flatMap(outcomes);
        expect(new Set([...kinds, 'applied', 'taken home']).size).toBe(2);
        const ids = bodies.flatMap((body) =>
          body.results.filter((r) => r.outcome === 'applied').map((r) => r.opId),
        );
        const { state } = await getPack(m);
        expect(state.events.map((e) => e.clientId).sort()).toEqual(ids.sort());
        // The phone that has the side now had all of its actions applied.
        const mine = state.seats[0]?.deviceId === 'phone-a' ? bodies[0] : bodies[1];
        expect(outcomes(mine as SyncBody)).toEqual(repeat(8, () => 'applied'));
        const rest = bodies[0] === mine ? sync(m, b, { ...B, take: ['home'] }, owner) : null;
        const last = await (rest ?? sync(m, a, { take: ['home'] }));
        expect(last.state.homeScore).toBe(16);
      }
    });

    it('a take-over in the middle of a batch refuses the rest of it, and nothing is lost', async () => {
      const m = await mkMatch();
      const ops = repeat(100, () => goal(m));
      const running = send(m, ops).then((r) => r);
      const deadline = Date.now() + 10_000;
      while ((await opsOf(m)) < 3 && Date.now() < deadline) await sleep(2);
      const last = goal(m);
      await sync(m, [last], { ...B, take: ['home'] }, owner);
      const res = await running;
      expect(res.status).toBe(200);
      const kinds = outcomes(res.body as SyncBody);
      const applied = kinds.filter((k) => k === 'applied').length;
      expect(applied).toBeGreaterThanOrEqual(3);
      expect(applied).toBeLessThan(100);
      expect(kinds).toEqual(ops.map((_, i) => (i < applied ? 'applied' : 'taken home')));
      expect(await opsOf(m)).toBe(applied + 1);
      // Nothing of the first phone came after the other one's goal.
      const newest = await db.matchEvent.findFirstOrThrow({
        where: { fixtureId: m.fixtureId },
        orderBy: { seq: 'desc' },
      });
      expect(newest.clientId).toBe(last.opId);

      const again = await sync(m, ops, { take: ['home'] });
      expect(again.results.filter((r) => r.outcome === 'duplicate')).toHaveLength(applied);
      expect(again.results.filter((r) => r.outcome === 'applied')).toHaveLength(100 - applied);
      expect(again.state.homeScore).toBe(101);
    });

    it('a side that comes back in the middle of a batch does not let later actions overtake', async () => {
      const m = await mkMatch();
      await sync(m, [goal(m)], B, owner);
      const ops = repeat(3, () => goal(m));
      after(1, () => sync(m, [], { take: ['home'] }));
      expect(outcomes(await sync(m, ops))).toEqual(repeat(3, () => 'taken home'));
      jest.restoreAllMocks();
      expect(outcomes(await sync(m, ops))).toEqual(repeat(3, () => 'applied'));
    });

    it('taking raises the revision once, keeps the sign-offs and tells followers nothing', async () => {
      const m = await mkMatch();
      await sync(m, [...wholeMatch(m), signOff()]);
      await sleep(200);
      await news.obliterate({ force: true });
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');
      const { state: before } = await getPack(m);
      const { state } = await sync(m, [], { ...B, ...TAKE_ALL }, owner);
      expect(state).toMatchObject({
        revision: before.revision + 1,
        homeScore: 1,
        status: 'COMPLETED',
        clockPhone: { deviceId: 'phone-b', name: 'Owner Ncube' },
      });
      expect(seatsOf(state)).toEqual(['home phone-b neutral', 'away phone-b neutral']);
      expect(state.signOffs).toEqual(before.signOffs);
      const again = await sync(m, [], { ...B, ...TAKE_ALL }, owner);
      expect(again.state.revision).toBe(state.revision);
      await sleep(200);
      expect(changed).not.toHaveBeenCalled();
      expect((await news.getJobs()).filter((j) => j.data.fixtureId === m.fixtureId)).toEqual([]);
    });

    it('nothing is taken while the match is postponed or cancelled', async () => {
      const m = await mkMatch();
      await setStatus(m, 'CANCELLED');
      const before = await footprint(m);
      const { state } = await sync(m, [], TAKE_ALL);
      expect(state).toMatchObject({ seats: [], clockPhone: null });
      expect(await footprint(m)).toMatchObject({ state: before.state, seats: [] });
    });

    it('a seat belongs to the phone, and the next user of it needs the right', async () => {
      const m = await twoTeams();
      const both = [goal(m), awayGoal(m)];
      await ours(m, [goal(m)]);
      // The away team's scorer signs in on the home team's phone.
      const body = await sync(m, both, { ...HOME, take: ['home'] }, awayScorer);
      expect(outcomes(body)).toEqual([`forbidden home ${FORBIDDEN}`, 'applied']);
      const next = await sync(m, both, HOME, scorer);
      expect(outcomes(next)).toEqual(['applied', 'duplicate']);
      expect(next.state.seats.map((s) => [s.side, s.name, s.kind])).toEqual([
        ['home', 'Scorer Sibanda', 'neutral'],
        ['away', 'Away Zhou', 'team'],
      ]);
      // It stays a match of two teams.
      expect((await sync(m, [], { ...HOME, take: ['away'] })).state.twoTeam).toBe(true);
    });

    it('an admin who is also linked to the team records as the team', async () => {
      const m = await mkMatch();
      const admin = await registerUser(app, undefined, 'Admin Gumbo');
      for (const role of ['LEAGUE_ADMIN', 'TEAM_MANAGER'] as const) {
        await db.membership.create({
          data: { userId: admin.user.id, organisationId: orgId, role },
        });
      }
      await link(admin, m.homeId);
      const { state } = await sync(m, [goal(m), awayGoal(m)], B, admin);
      expect(seatsOf(state)).toEqual(['home phone-b team', 'away phone-b neutral']);
    });

    it('"done" ends when another phone takes the side, and not before', async () => {
      const m = await twoTeams();
      await ours(m, [goal(m)]);
      const doneAt = new Date();
      await db.matchSeat.updateMany({ where: { fixtureId: m.fixtureId }, data: { doneAt } });
      const same = await sync(m, [goal(m)], HOME, scorer);
      expect(same.state.seats[0]?.doneAt).toBe(doneAt.toISOString());
      const other = await sync(m, [], { ...B, take: ['home'] });
      expect(other.state.seats[0]).toMatchObject({ deviceId: 'phone-b', doneAt: null });
    });

    it('a lineup neither takes a side nor is refused because another phone has it', async () => {
      const m = await mkMatch();
      await linkManager(m.homeId, m.awayId);
      const phone = { deviceId: 'phone-m' };
      const free = await sync(m, [lineup(m)], phone, manager);
      expect(outcomes(free)).toEqual(['applied']);
      expect(free.state).toMatchObject({ seats: [], clockPhone: null });
      await sync(m, [goal(m), awayGoal(m)]);
      const held = await sync(m, [lineup(m, 'away')], phone, manager);
      expect(outcomes(held)).toEqual(['applied']);
      expect(seatsOf(held.state)).toEqual(['home phone-a neutral', 'away phone-a neutral']);
    });

    it('a team manager records the linked team, and signs nothing off', async () => {
      const m = await mkMatch();
      await linkManager(m.homeId);
      const ops = [lineup(m), clock(), goal(m), op('finish'), signOff(), lineup(m, 'away')];
      const body = await sync(m, ops, B, manager);
      expect(outcomes(body)).toEqual([
        'applied',
        'applied',
        'applied',
        'applied',
        'rejected scoring.signOnline',
        `forbidden away ${FORBIDDEN}`,
      ]);
      await send(m, [lineup(m)], {}, fan).expect(403);
    });

    it('a match of other teams is closed to a team scorer, whatever is asked', async () => {
      const [m, other] = [await twoTeams(), await mkMatch()];
      await ours(m, [goal(m)]);
      const get = (match: Match, path = '') =>
        http()
          .get(`/v1/orgs/${orgId}/scoring/fixtures/${match.fixtureId}${path}`)
          .set(...as(homeScorer));
      const closed = async (match: Match) => {
        for (const req of [
          get(match),
          get(match, '/state'),
          send(match, [], TAKE_ALL, homeScorer),
          send(match, [goal(match)], HOME, homeScorer),
        ]) {
          expect((await req.expect(403)).body).toEqual({ message: 'orgs.forbidden' });
        }
      };
      await closed(other);
      await get(m).expect(200);
      await unlink(homeScorer, m.homeId);
      await closed(m);
      expect(await opsOf(other)).toBe(0);
    });

    it('finishing again after a correction needs no clock phone', async () => {
      const m = await mkMatch();
      const ops = wholeMatch(m);
      await sync(m, ops);
      const fixed = await sync(m, [op('void', { eventOpId: ops[3]?.opId })]);
      expect(fixed.state).toMatchObject({ homeScore: 0, clockPhone: null });
      const done = await sync(m, [op('finish')]);
      expect(outcomes(done)).toEqual(['applied']);
      expect(done.state).toMatchObject({ status: 'COMPLETED', clockPhone: null });
      expect((await footprint(m)).homeResult).toEqual({ score: 0 });
    });

    it('a sign-off needs no seat and takes none', async () => {
      const m = await mkMatch();
      await sync(m, wholeMatch(m));
      const mine = await sync(m, [signOff('HOME_CAPTAIN', 'H One')]);
      expect(outcomes(mine)).toEqual(['applied']);
      const other = await sync(m, [signOff('AWAY_CAPTAIN', 'A Two')], B, owner);
      expect(outcomes(other)).toEqual(['applied']);
      expect(other.state.signOffs.map((s) => s.name)).toEqual(['H One', 'A Two']);
      expect(other.state.clockPhone).toBeNull();
      expect(seatsOf(other.state)).toEqual(['home phone-a neutral']);
      // To correct the match, the next phone has to take the side.
      expect(outcomes(await sync(m, [goal(m)], B, owner))).toEqual(['taken home']);
      const next = await sync(m, [goal(m)], { ...B, take: ['home'] }, owner);
      expect(seatsOf(next.state)).toEqual(['home phone-b neutral']);
    });

    it('finish and sign-offs in one batch leave the clock free', async () => {
      const m = await mkMatch();
      const body = await sync(m, [...wholeMatch(m), signOff(), signOff('HOME_CAPTAIN')]);
      expect(body.results.every((r) => r.outcome === 'applied')).toBe(true);
      expect(body.state.clockPhone).toBeNull();
      expect(body.state.signOffs).toHaveLength(2);
    });

    it('neither names nor phones reach the audit log', async () => {
      const m = await twoTeams();
      await ours(m, [goal(m)]);
      await theirs(m, [awayGoal(m)]);
      await sync(m, [goal(m)], TAKE_ALL);
      const events = await db.matchEvent.findMany({ where: { fixtureId: m.fixtureId } });
      const audits = await db.auditLog.findMany({
        where: { entityId: { in: events.map((e) => e.id) } },
      });
      expect(audits).toHaveLength(3);
      expect(JSON.stringify(audits)).not.toMatch(/phone-|Banda|Zhou|Sibanda/);
    });
  });

  describe('sync: flags', () => {
    const HOME = { deviceId: 'phone-home' };
    const AWAY = { deviceId: 'phone-away' };
    const awayGoal = (m: Match, fields: object = {}) =>
      goal(m, { teamId: m.awayId, playerId: m.q1, ...fields });
    const flag = (eventOpId: string, fields: object = {}, side = 'home') =>
      op('flag', { side, about: { eventOpId }, ...fields });
    const missing = (fields: object = {}, side = 'home') =>
      op('flag', { side, missing: { type: 'goal', period: 1, clockMs: 90_000 }, ...fields });
    const withdraw = (flagOpId: string) => op('withdrawFlag', { flagOpId });
    const ours = (m: Match, ops: unknown[], extra: object = {}) =>
      sync(m, ops, { ...HOME, ...extra }, homeScorer);
    const theirs = (m: Match, ops: unknown[], extra: object = {}) =>
      sync(m, ops, { ...AWAY, ...extra }, awayScorer);
    /** A match with a scorer linked to each team, and a goal of the away one. */
    const flagged = async () => {
      const m = await mkMatch();
      await link(homeScorer, m.homeId);
      await link(awayScorer, m.awayId);
      const entry = awayGoal(m);
      const { state } = await theirs(m, [clock(), entry]);
      return { m, entry, eventId: state.events[0]?.id ?? '' };
    };
    const decide = (m: Match, flagId: string, body: object, u = owner, org = orgId) =>
      http()
        .post(`/v1/orgs/${org}/scoring/fixtures/${m.fixtureId}/flags/${flagId}/decision`)
        .set(...as(u))
        .send(body);
    const UPHELD = { outcome: 'upheld' };
    const DISMISSED = { outcome: 'dismissed' };
    const said = (state: StateBody) => state.flags.map((f) => f.outcome);
    const idOf = (body: SyncBody, n = 0) => body.state.flags[n]?.id ?? '';
    const stored = (m: Match) => db.matchFlag.findMany({ where: { fixtureId: m.fixtureId } });

    it('a flag made offline arrives after the goal it is about', async () => {
      const { m, entry, eventId } = await flagged();
      const wrong = flag(entry.opId, { note: '  Offside, ask the referee ' });
      const lost = missing({}, 'home');
      const body = await ours(m, [wrong, lost]);
      expect(outcomes(body)).toEqual(['applied', 'applied']);
      const open = { outcome: 'open', decidedBy: null, decidedAt: null };
      expect(body.state.flags).toEqual([
        {
          id: expect.any(String),
          opId: wrong.opId,
          bySide: 'home',
          about: eventId,
          missing: null,
          note: 'Offside, ask the referee',
          ...open,
        },
        {
          id: expect.any(String),
          opId: lost.opId,
          bySide: 'home',
          about: null,
          missing: { type: 'goal', period: 1, clockMs: 90_000 },
          note: null,
          ...open,
        },
      ]);
      // Like an action, it takes the free side of its team.
      expect(seatsOf(body.state)).toEqual(['home phone-home team', 'away phone-away team']);
      // The other phone hears of both, and may name the entry by its id on the server.
      expect((await getPack(m, awayScorer)).state.flags).toEqual(body.state.flags);
      expect(outcomes(await ours(m, [wrong]))).toEqual(['duplicate']);
      expect((await stored(m)).map((f) => f.raisedById)).toEqual([
        homeScorer.user.id,
        homeScorer.user.id,
      ]);
    });

    it('flagging the same entry twice keeps one open flag', async () => {
      const { m, entry, eventId } = await flagged();
      const first = flag(entry.opId);
      const { state } = await ours(m, [first]);
      const again = op('flag', { side: 'home', about: { eventId }, note: 'Again' });
      const body = await ours(m, [again]);
      expect(outcomes(body)).toEqual(['applied']);
      expect(body.state.flags).toEqual(state.flags);
      expect(body.state.revision).toBe(state.revision);
      // Whoever takes the second one back means the flag that there is.
      const back = await ours(m, [withdraw(again.opId)]);
      expect(outcomes(back)).toEqual(['applied']);
      expect(back.state.flags).toMatchObject([
        { opId: first.opId, outcome: 'withdrawn', decidedBy: 'Home Banda' },
      ]);
      // After that it may be flagged again.
      expect(said((await ours(m, [flag(entry.opId)])).state)).toEqual(['withdrawn', 'open']);
    });

    it('two phones that flag the same entry at the same moment keep one open flag', async () => {
      const { m, entry } = await flagged();
      await ours(m, [goal(m)]);
      const answers = await Promise.all([1, 2, 3].map(() => ours(m, [flag(entry.opId)])));
      expect(answers.map(outcomes)).toEqual([['applied'], ['applied'], ['applied']]);
      expect(said((await getPack(m)).state)).toEqual(['open']);
    });

    it('a flag on an own entry is refused', async () => {
      const { m, entry, eventId } = await flagged();
      const own = flag(entry.opId, {}, 'away');
      const byId = op('flag', { side: 'away', about: { eventId } });
      const body = await theirs(m, [own, byId, flag(randomUUID(), {}, 'away')]);
      expect(outcomes(body)).toEqual([
        'rejected scoring.flagOwnEntry',
        'rejected scoring.flagOwnEntry',
        'rejected results.eventNotFound',
      ]);
      expect(body.state.flags).toEqual([]);
    });

    it('is only for a match that two teams record, and not for a phone that has both sides', async () => {
      const alone = await mkMatch();
      const entry = awayGoal(alone);
      expect(outcomes(await sync(alone, [entry, flag(entry.opId)]))).toEqual([
        'applied',
        'rejected scoring.flagNotTwoTeam',
      ]);
      const m = await mkMatch();
      await link(homeScorer, m.homeId);
      const covered = awayGoal(m);
      const body = await ours(m, [goal(m), covered, flag(covered.opId), missing()], {
        cover: ['away'],
      });
      expect(outcomes(body)).toEqual([
        'applied',
        'applied',
        'rejected scoring.flagSamePhone',
        'rejected scoring.flagSamePhone',
      ]);
      expect(body.state.flags).toEqual([]);
    });

    it('needs the seat of its side, as an action does', async () => {
      const { m, entry } = await flagged();
      const ops = [flag(entry.opId), missing()];
      const refused = 'forbidden home scoring.teamForbidden';
      expect(outcomes(await theirs(m, ops))).toEqual([refused, refused]);
      await ours(m, [goal(m)]);
      expect(outcomes(await sync(m, ops))).toEqual(['taken home', 'taken home']);
      expect((await getPack(m)).state.flags).toEqual([]);
      // A neutral phone that has the side may flag too.
      expect(outcomes(await sync(m, ops, { take: ['home'] }))).toEqual(['applied', 'applied']);
    });

    it('what is missing has to be an action of the sport, in a period it has', async () => {
      const { m } = await flagged();
      const wrong = (fields: object) =>
        missing({ missing: { type: 'goal', period: 1, clockMs: 0, ...fields } });
      expect(outcomes(await ours(m, [wrong({ type: 'try' }), wrong({ period: 99 })]))).toEqual([
        'rejected results.unknownAction',
        'rejected results.invalidPeriod',
      ]);
    });

    it('correcting or voiding the entry settles it as corrected', async () => {
      const { m, entry } = await flagged();
      const second = awayGoal(m);
      const third = awayGoal(m);
      await theirs(m, [second, third]);
      await ours(m, [flag(entry.opId), flag(second.opId), flag(third.opId), missing()]);
      const fixed = await theirs(m, [
        op('void', { eventOpId: entry.opId }),
        awayGoal(m, { clockMs: 1, replaces: { eventOpId: entry.opId } }),
        op('void', { eventOpId: second.opId }),
      ]);
      expect(said(fixed.state)).toEqual(['corrected', 'corrected', 'open', 'open']);
      expect(fixed.state.flags[0]).toMatchObject({
        decidedBy: 'Away Zhou',
        decidedAt: expect.any(String),
      });
      // On the web as well.
      const last = fixed.state.events.find((e) => e.clientId === third.opId);
      await http()
        .post(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/events/${last?.id}/void`)
        .set(...as(owner))
        .expect((res) => expect(res.status).toBeLessThan(300));
      const { state } = await getPack(m);
      expect(said(state)).toEqual(['corrected', 'corrected', 'corrected', 'open']);
      expect(state.flags[2]?.decidedBy).toBe('Owner Ncube');
      // One that arrives only now was right, and is kept as settled.
      const late = await ours(m, [flag(third.opId, { note: 'Late' })]);
      expect(outcomes(late)).toEqual(['applied']);
      expect(late.state.flags[4]).toMatchObject({ note: 'Late', outcome: 'corrected' });
    });

    it('adding the missing entry settles it', async () => {
      const { m } = await flagged();
      const asked = await ours(m, [missing()]);
      const added = awayGoal(m, { clockMs: 90_000, answers: idOf(asked) });
      const body = await theirs(m, [added]);
      expect(outcomes(body)).toEqual(['applied']);
      expect(body.state).toMatchObject({ awayScore: 2 });
      expect(body.state.flags).toMatchObject([{ outcome: 'corrected', decidedBy: 'Away Zhou' }]);
      // Removing it later does not open the flag again.
      const gone = await theirs(m, [op('void', { eventOpId: added.opId })]);
      expect(said(gone.state)).toEqual(['corrected']);
    });

    it('a goal counts whatever flag it answers', async () => {
      const { m, entry } = await flagged();
      const lost = missing();
      const body = await ours(m, [flag(entry.opId), lost, withdraw(lost.opId), missing()]);
      const [wrong, over, open] = [0, 1, 2].map((n) => idOf(body, n));
      const goals = [
        awayGoal(m, { answers: wrong }),
        awayGoal(m, { answers: over }),
        awayGoal(m, { answers: 'nothing' }),
      ];
      expect(outcomes(await theirs(m, goals))).toEqual(['applied', 'applied', 'applied']);
      // Nor does a goal of the team that asked.
      const own = await ours(m, [goal(m, { answers: open })]);
      expect(outcomes(own)).toEqual(['applied']);
      expect(own.state).toMatchObject({ homeScore: 1, awayScore: 4 });
      expect(said(own.state)).toEqual(['open', 'withdrawn', 'open']);
    });

    it('only the flagging side withdraws', async () => {
      const { m, entry } = await flagged();
      const wrong = flag(entry.opId);
      await ours(m, [wrong]);
      expect(outcomes(await theirs(m, [withdraw(wrong.opId)]))).toEqual([
        'forbidden home scoring.teamForbidden',
      ]);
      expect(outcomes(await sync(m, [withdraw(wrong.opId)]))).toEqual(['taken home']);
      const lost = missing();
      const body = await ours(m, [
        withdraw(wrong.opId),
        withdraw(wrong.opId),
        lost,
        withdraw(lost.opId),
        withdraw(randomUUID()),
      ]);
      expect(outcomes(body)).toEqual([
        'applied',
        'applied',
        'applied',
        'applied',
        'rejected scoring.flagNotFound',
      ]);
      expect(body.state.flags).toMatchObject([
        { outcome: 'withdrawn', decidedBy: 'Home Banda' },
        { outcome: 'withdrawn', decidedBy: 'Home Banda' },
      ]);
    });

    it('what is about a flag that was not taken gets the same answer', async () => {
      const { m, entry } = await flagged();
      await ours(m, [goal(m)]);
      const wrong = flag(entry.opId);
      expect(outcomes(await sync(m, [wrong, withdraw(wrong.opId)]))).toEqual([
        'taken home',
        'taken home',
      ]);
      const own = flag(entry.opId, {}, 'away');
      expect(outcomes(await theirs(m, [own, withdraw(own.opId)]))).toEqual([
        'rejected scoring.flagOwnEntry',
        'rejected scoring.flagNotFound',
      ]);
    });

    it('a flag changes neither score nor notifications', async () => {
      const { m, entry } = await flagged();
      await ours(m, [lineup(m), goal(m)]);
      await theirs(m, [
        lineup(m, 'away'),
        clock({ running: false, periodEnded: true, elapsedMs: HALF }),
        clock({ period: 2, running: false, periodEnded: true, elapsedMs: HALF }),
        op('finish'),
      ]);
      await theirs(m, [op('done', { side: 'away' })]);
      const { state } = await ours(m, [op('done', { side: 'home' })]);
      const { recordHash } = state as unknown as { recordHash: string };
      await http()
        .post(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}/sign`)
        .set(...as(homeScorer))
        .send({ side: 'home', recordHash })
        .expect(200);
      const before = await footprint(m);
      const announce = jest.spyOn(app.get(NotifyQueueService), 'announce');
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');
      const wrong = flag(entry.opId);
      // The match is over, and may be flagged all the same.
      const body = await ours(m, [wrong, missing(), withdraw(wrong.opId)]);
      expect(outcomes(body)).toEqual(['applied', 'applied', 'applied']);
      expect(announce.mock.calls.flatMap(([jobs]) => jobs)).toEqual([]);
      // The other phone hears that there is something new, and of a change each.
      expect(changed.mock.calls).toEqual([[orgId, m.fixtureId]]);
      const after = await footprint(m);
      expect(after.state).toMatchObject({
        homeScore: 1,
        awayScore: 1,
        revision: (before.state?.revision ?? 0) + 3,
      });
      const { status, homeResult, version, divisionUpdatedAt, events, stats, jobs } = before;
      expect(after).toMatchObject({
        status,
        homeResult,
        version,
        divisionUpdatedAt,
        events,
        stats,
        jobs,
      });
      expect(body.state.signOffs).toHaveLength(1);
    });

    it('waits while the match is called off, and goes on when it is abandoned', async () => {
      const { m, entry } = await flagged();
      const lost = missing();
      const ops = [flag(entry.opId), lost, withdraw(lost.opId)];
      // A match in play can only be abandoned, and is called off after that.
      await setStatus(m, 'ABANDONED');
      for (const status of ['POSTPONED', 'CANCELLED'] as const) {
        await setStatus(m, 'SCHEDULED');
        await setStatus(m, status);
        expect(outcomes(await ours(m, ops))).toEqual(['held', 'held', 'held']);
      }
      expect(await stored(m)).toEqual([]);
      await setStatus(m, 'SCHEDULED');
      await setStatus(m, 'ABANDONED');
      expect(outcomes(await ours(m, ops))).toEqual(['applied', 'applied', 'applied']);
    });

    it('refuses a flag whose form is wrong, and leaves an empty note out', async () => {
      const { m, entry } = await flagged();
      const about = { eventOpId: entry.opId };
      const lost = { type: 'goal', period: 1, clockMs: 0 };
      for (const fields of [
        { side: 'home' },
        { side: 'home', about, missing: lost },
        { side: 'home', about: {} },
        { side: 'home', about: { ...about, eventId: 'x' } },
        { about },
        { side: 'both', about },
        { side: 'home', about, note: 'x'.repeat(201) },
        { side: 'home', about, note: 'a\nb' },
        { side: 'home', missing: { ...lost, clockMs: -1 } },
        { side: 'home', about, extra: 1 },
      ]) {
        const res = await send(m, [op('flag', fields)], HOME, homeScorer).expect(400);
        expect(res.body).toMatchObject({ message: 'scoring.invalid' });
      }
      const body = await ours(m, [
        flag(entry.opId, { note: '  ' }),
        missing({ note: 'x'.repeat(200) }),
      ]);
      expect(outcomes(body)).toEqual(['applied', 'applied']);
      expect(body.state.flags.map((f) => f.note?.length ?? null)).toEqual([null, 200]);
    });

    describe('the decision', () => {
      it('a scorer or team manager gets 403 on a decision', async () => {
        const { m, entry } = await flagged();
        await linkManager(m.homeId);
        const id = idOf(await ours(m, [flag(entry.opId)]));
        for (const u of [scorer, manager, homeScorer, fan]) {
          const res = await decide(m, id, DISMISSED, u).expect(403);
          expect(res.body).toEqual({ message: 'orgs.forbidden' });
        }
        expect(said((await getPack(m)).state)).toEqual(['open']);
      });

      it('upholding voids the goal and the live score follows', async () => {
        const { m, entry, eventId } = await flagged();
        const id = idOf(await ours(m, [flag(entry.opId)]));
        const changed = jest.spyOn(app.get(LivePublisher), 'changed');
        const res = await decide(m, id, UPHELD).expect(200);
        expect(res.body).toMatchObject({
          id,
          about: eventId,
          outcome: 'upheld',
          decidedBy: 'Owner Ncube',
        });
        expect(changed.mock.calls).toEqual([[orgId, m.fixtureId]]);
        const { state } = await getPack(m);
        expect(state).toMatchObject({ homeScore: 0, awayScore: 0 });
        expect(state.events.map((e) => e.voided)).toEqual([true]);
        expect(state.flags).toEqual([res.body]);
        // A correction that the team made before it heard of this must not bring the goal back.
        const late = await theirs(m, [
          op('void', { eventOpId: entry.opId }),
          awayGoal(m, { replaces: { eventOpId: entry.opId } }),
        ]);
        expect(outcomes(late)).toEqual(['applied', 'rejected scoring.eventRemoved']);
        expect(said(late.state)).toEqual(['upheld']);
      });

      it('a dismissed flag leaves the entry, and it cannot be flagged again', async () => {
        const { m, entry } = await flagged();
        const wrong = flag(entry.opId);
        const id = idOf(await ours(m, [wrong]));
        await decide(m, id, DISMISSED).expect(200);
        const before = await footprint(m);
        for (const body of [UPHELD, DISMISSED]) {
          expect((await decide(m, id, body).expect(409)).body).toEqual({
            message: 'scoring.flagDecided',
          });
        }
        expect(await footprint(m)).toEqual(before);
        // Taking it back changes nothing any more.
        const body = await ours(m, [withdraw(wrong.opId), flag(entry.opId), missing()]);
        expect(outcomes(body)).toEqual(['applied', 'rejected scoring.flagDecided', 'applied']);
        expect(said(body.state)).toEqual(['dismissed', 'open']);
        expect(body.state.awayScore).toBe(1);
      });

      it('upholding what is missing logs the entry, for the other side', async () => {
        const { m, entry } = await flagged();
        const id = idOf(await ours(m, [missing(), flag(entry.opId)]));
        const event = {
          type: 'goal',
          teamId: m.awayId,
          playerId: m.q1,
          period: 1,
          clockMs: 90_000,
        };
        const refused = async (body: object, message: string) =>
          expect((await decide(m, id, body).expect(400)).body).toEqual({ message });
        await refused(UPHELD, 'scoring.flagNeedsEvent');
        await refused(
          { ...UPHELD, event: { ...event, teamId: m.homeId } },
          'scoring.flagOtherTeam',
        );
        await refused({ ...UPHELD, event: { ...event, type: 'nope' } }, 'results.unknownAction');
        await decide(m, id, { ...UPHELD, event: { ...event, clockMs: -1 } }).expect(400);
        await decide(m, id, { outcome: 'corrected' }).expect(400);
        expect(said((await getPack(m)).state)).toEqual(['open', 'open']);
        const res = await decide(m, id, { ...UPHELD, event }).expect(200);
        expect(res.body).toMatchObject({ outcome: 'upheld', decidedBy: 'Owner Ncube' });
        const { state } = await getPack(m);
        expect(state).toMatchObject({ awayScore: 2 });
        expect(said(state)).toEqual(['upheld', 'open']);
        // It says which entry the admin added.
        expect(state.flags[0]).toMatchObject({
          about: state.events.at(-1)?.id,
          missing: { type: 'goal' },
        });
      });

      it('an admin may add another action at another time than the flag says', async () => {
        const { m } = await flagged();
        const id = idOf(await ours(m, [missing()]));
        const event = { type: 'yellowCard', playerId: m.q1, period: 2, clockMs: 50 * 60_000 };
        const wrongSide = { ...event, teamId: m.homeId };
        await decide(m, id, { ...UPHELD, event: wrongSide }).expect(400);
        await decide(m, id, { ...UPHELD, event: { ...event, teamId: m.awayId } }).expect(200);
        const { state } = await getPack(m);
        expect(state.events.at(-1)).toMatchObject({ ...event, teamId: m.awayId });
        expect(said(state)).toEqual(['upheld']);
      });

      it('a flag of another match or organisation is not found', async () => {
        const { m, entry } = await flagged();
        const other = await mkMatch();
        const id = idOf(await ours(m, [flag(entry.opId)]));
        for (const res of [
          await decide(other, id, UPHELD),
          await decide(m, 'missing', UPHELD),
          await decide(m, id, UPHELD, otherOwner, otherOrgId),
        ]) {
          expect(res.status).toBe(404);
        }
        expect(said((await getPack(m)).state)).toEqual(['open']);
      });

      it('two decisions at the same moment: one counts', async () => {
        const { m, entry } = await flagged();
        const id = idOf(await ours(m, [flag(entry.opId)]));
        const answers = await Promise.all([UPHELD, DISMISSED].map((body) => decide(m, id, body)));
        expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      });
    });

    it('no public answer, socket message, log or audit row holds a note', async () => {
      const NOTE = 'Zqflagnote';
      const { m, entry } = await flagged();
      const written: string[] = [];
      for (const stream of [process.stdout, process.stderr]) {
        jest.spyOn(stream, 'write').mockImplementation((text) => {
          written.push(String(text));
          return true;
        });
      }
      const listener = new Redis(loadConfig().REDIS_URL, { maxRetriesPerRequest: null });
      const heard: string[] = [];
      listener.on('pmessage', (_pattern, _channel, text: string) => heard.push(text));
      const flags: FlagBody[] = [];
      try {
        await listener.psubscribe('*');
        const { state } = await ours(m, [
          flag(entry.opId, { note: NOTE }),
          missing({ note: NOTE }),
          // Refused ones too.
          flag(randomUUID(), { note: NOTE }),
        ]);
        flags.push(...state.flags);
        const long = missing({ note: `${NOTE}\n${'x'.repeat(300)}` });
        await send(m, [long], HOME, homeScorer).expect(400);
        await decide(m, flags[0]?.id ?? '', UPHELD).expect(200);
        await decide(m, flags[1]?.id ?? '', DISMISSED).expect(200);
        await sleep(200);
      } finally {
        listener.disconnect();
        jest.restoreAllMocks();
      }
      expect(JSON.stringify((await getPack(m)).state)).toContain(NOTE);
      expect(heard.some((text) => text.includes(m.fixtureId))).toBe(true);
      const rows = [
        await db.auditLog.findMany({ where: { organisationId: orgId } }),
        await db.scoringOp.findMany({ where: { fixtureId: m.fixtureId } }),
        await news.getJobs(),
        await queue.getJobs(),
      ];
      expect(JSON.stringify([heard, written, rows])).not.toContain(NOTE);
      const audits = await db.auditLog.findMany({ where: { entity: 'MatchFlag' } });
      expect(audits.filter((a) => a.entityId === flags[0]?.id)).toMatchObject([
        { action: 'flag.decide', data: { fixtureId: m.fixtureId, outcome: 'upheld' } },
      ]);
    });
  });

  describe('the state on its own', () => {
    const get = (m: Match, query = '', u = scorer) =>
      http()
        .get(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}/state${query}`)
        .set(...as(u));
    const stateOf = async (m: Match, query = '', u = scorer) =>
      ((await get(m, query, u).expect(200)).body as { state: StateBody | null }).state;

    it('is null for a known revision, until a side or the clock changes hands', async () => {
      const m = await mkMatch();
      expect(await stateOf(m, '?revision=0')).toBeNull();
      expect(await stateOf(m)).toMatchObject({ revision: 0, seats: [] });
      const { state } = await sync(m, [goal(m)]);
      const now = await stateOf(m, '?revision=0');
      expect(now).toEqual({ ...state, serverNow: now?.serverNow, anchorAt: expect.any(String) });
      let { revision } = state;
      for (const take of ['home', 'away', 'clock']) {
        expect(await stateOf(m, `?revision=${revision}`)).toBeNull();
        await sync(m, [], { deviceId: 'phone-b', take: [take] }, owner);
        const next = await stateOf(m, `?revision=${revision}`);
        expect(next?.revision).toBe(revision + 1);
        revision += 1;
      }
      // A revision that the match never had is not a known one.
      expect(await stateOf(m, '?revision=999')).toMatchObject({ revision });
    });

    it('refuses a revision that is none, a missing match, and who may not score', async () => {
      const m = await mkMatch();
      for (const revision of ['', 'x', '-1', '1.5', '1e3']) {
        await get(m, `?revision=${revision}`).expect(400);
      }
      await get({ ...m, fixtureId: 'missing' }).expect(404);
      await get(m, '', fan).expect(403);
      await link(homeScorer, m.homeId);
      expect(await stateOf(m, '', homeScorer)).toMatchObject({ revision: 0 });
    });
  });

  describe('sync: the clock, the result and the sign-off', () => {
    it('the clock is anchored correctly for a phone whose time is 3 hours wrong', async () => {
      for (const wrong of [3 * HOUR, -3 * HOUR]) {
        const m = await mkMatch();
        const phoneNow = Date.now() + wrong;
        const before = Date.now();
        const { state } = await sync(m, [clock({ at: phoneNow - 90_000, elapsedMs: 5000 })], {
          sentAt: phoneNow,
        });
        expect(state).toMatchObject({
          status: 'LIVE',
          period: 1,
          running: true,
          periodEnded: false,
          elapsedMs: 5000,
        });
        const anchor = Date.parse(state.anchorAt);
        expect(anchor).toBeGreaterThanOrEqual(before - 90_000);
        expect(anchor).toBeLessThanOrEqual(Date.now() - 90_000);
        expect(Date.parse(state.serverNow)).toBeGreaterThanOrEqual(before);
      }
    });

    it('an operation from after the batch was sent counts as now', async () => {
      const m = await mkMatch();
      const before = Date.now();
      const { state } = await sync(m, [clock({ at: before + HOUR })], { sentAt: before });
      expect(Date.parse(state.anchorAt)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(state.anchorAt)).toBeLessThanOrEqual(Date.now());
    });

    it.each([
      ['running', { running: true }, 'LIVE'],
      ['at a break', { running: false, periodEnded: true, elapsedMs: HALF }, 'LIVE'],
      ['set before kick-off', { running: false }, 'SCHEDULED'],
    ])('a scheduled match with its clock %s', async (_what, fields, status) => {
      const m = await mkMatch();
      const { state } = await sync(m, [clock(fields)]);
      expect(state).toMatchObject({ status, revision: 1 });
      const next = await sync(m, [clock()]);
      expect(next.state).toMatchObject({ status: 'LIVE', revision: 2 });
    });

    it('a finish that arrives late stops the clock when the scorer pressed it', async () => {
      const MINUTE = 60_000;
      const m = await mkMatch();
      const sentAt = Date.now() + 3 * HOUR; // the phone's own, wrong time
      const before = Date.now();
      const { state } = await sync(
        m,
        [
          clock({ period: 2, at: sentAt - 165 * MINUTE }),
          { ...op('finish'), at: sentAt - 120 * MINUTE },
        ],
        { sentAt },
      );
      expect(state).toMatchObject({ status: 'COMPLETED', running: false, elapsedMs: HALF });
      const stopped = Date.parse(state.anchorAt);
      expect(stopped).toBeGreaterThanOrEqual(before - 120 * MINUTE);
      expect(stopped).toBeLessThanOrEqual(Date.now() - 120 * MINUTE);
    });

    it('a finish from before the clock was started adds no time', async () => {
      const m = await mkMatch();
      const sentAt = Date.now();
      const { state } = await sync(
        m,
        [
          clock({ at: sentAt - 60_000, elapsedMs: 5000 }),
          { ...op('finish'), at: sentAt - 120_000 },
        ],
        { sentAt },
      );
      expect(state).toMatchObject({ status: 'COMPLETED', running: false, elapsedMs: 5000 });
    });

    it('a finish dated after it was sent stops the clock now', async () => {
      const m = await mkMatch();
      const sentAt = Date.now();
      const { state } = await sync(
        m,
        [clock({ at: sentAt - 60_000 }), { ...op('finish'), at: sentAt + HOUR }],
        { sentAt },
      );
      expect(state.elapsedMs).toBe(60_000);
      expect(Date.parse(state.anchorAt)).toBeLessThanOrEqual(Date.now());
    });

    it('a clock on a finished match is rejected with scoring.finished', async () => {
      const m = await mkMatch();
      await sync(m, wholeMatch(m));
      const body = await sync(m, [clock({ period: 2 })]);
      expect(outcomes(body)).toEqual(['rejected scoring.finished']);
      expect(body.state).toMatchObject({ status: 'COMPLETED', running: false });
    });

    it('finish does not complete a match that an admin abandoned', async () => {
      const m = await mkMatch();
      await sync(m, [lineup(m), clock(), goal(m)]);
      await setStatus(m, 'ABANDONED');
      const before = await footprint(m);
      const body = await sync(m, [op('finish')]);
      expect(outcomes(body)).toEqual(['held']);
      expect(body.state).toMatchObject({
        status: 'ABANDONED',
        resultSource: null,
        clockPhone: null,
      });
      expect(await footprint(m)).toMatchObject({
        status: 'ABANDONED',
        homeResult: null,
        version: before.version,
        jobs: before.jobs,
        audits: before.audits,
        stats: 0,
      });
      // On the web an admin still can.
      await http()
        .post(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/result/from-events`)
        .set(...as(owner))
        .expect(200);
    });

    it('a typed result is not overwritten by finish', async () => {
      const m = await mkMatch();
      await sync(m, [lineup(m), clock(), goal(m)]);
      await typeResult(m);
      const before = await footprint(m);
      const body = await sync(m, [op('finish')]);
      expect(outcomes(body)).toEqual(['rejected scoring.resultEntered']);
      expect(body.state).toMatchObject({ resultSource: 'MANUAL', status: 'COMPLETED' });
      const after = await footprint(m);
      expect(after.homeResult).toEqual({ score: 5 });
      expect(after).toMatchObject({
        version: before.version,
        jobs: before.jobs,
        audits: before.audits,
      });
    });

    it('a result typed while a phone finishes always wins, without a deadlock', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await mkMatch();
        await sync(m, [lineup(m), goal(m)]);
        const [body] = await Promise.all([sync(m, [op('finish')]), typeResult(m)]);
        expect(['applied', 'rejected scoring.resultEntered']).toContain(outcomes(body)[0]);
        expect((await footprint(m)).homeResult).toEqual({ score: 5 });
      }
    });

    it('takes sign-offs only of a finished match, and the same role replaces its name', async () => {
      const m = await mkMatch();
      expect(outcomes(await sync(m, [signOff()]))).toEqual(['rejected scoring.notFinished']);
      await sync(m, wholeMatch(m));
      const sentAt = Date.now();
      const { state } = await sync(
        m,
        [
          signOff('HOME_CAPTAIN', 'H One'),
          signOff('REFEREE', 'First'),
          { ...signOff('REFEREE', '  Second '), at: sentAt - 60_000 },
        ],
        { sentAt },
      );
      expect(state.signOffs.map((s) => [s.role, s.name])).toEqual([
        ['HOME_CAPTAIN', 'H One'],
        ['REFEREE', 'Second'],
      ]);
      const signedAt = Date.parse(state.signOffs[1]?.signedAt ?? '');
      expect(Math.abs(signedAt - (sentAt - 60_000))).toBeLessThan(10_000);
      const audits = await db.auditLog.findMany({
        where: { entityId: m.fixtureId, action: 'match.signOff' },
      });
      expect(audits).toHaveLength(3);
      expect(JSON.stringify(audits)).not.toContain('Second');
      // Changing the match afterwards takes the agreement away.
      expect((await sync(m, [goal(m)])).state.signOffs).toEqual([]);
    });
  });

  describe('sync: a match that an admin called off', () => {
    const signed = () => [
      signOff('HOME_CAPTAIN', 'H Dube'),
      signOff('AWAY_CAPTAIN', 'A Phiri'),
      signOff(),
    ];
    const held = (n: number) => Array.from({ length: n }, () => 'held');
    const applied = (n: number) => Array.from({ length: n }, () => 'applied');

    /** `wholeMatch` with its sign-offs arrived, once. */
    async function expectWhole(m: Match, state: StateBody, version: number) {
      expect(state).toMatchObject({
        status: 'COMPLETED',
        resultSource: 'EVENTS',
        officialScore: { home: 1, away: 0 },
        period: 2,
        running: false,
        elapsedMs: HALF,
        clockPhone: null,
      });
      expect(state.events.map((e) => e.voided)).toEqual([false, true]);
      expect(state.signOffs.map((s) => s.name)).toEqual(['H Dube', 'A Phiri', 'R Moyo']);
      const after = await footprint(m);
      expect(after).toMatchObject({ homeResult: { score: 1 }, version });
      expect(after.jobs).toBeGreaterThan(0);
      const stat = await db.playerMatchStat.findFirstOrThrow({
        where: { fixtureId: m.fixtureId, playerId: m.p1 },
      });
      expect(stat).toMatchObject({ minutesPlayed: 90, stats: { goals: 1 } });
    }

    it.each(['POSTPONED', 'CANCELLED'] as const)(
      '%s: everything but lineups is held, and nothing of it is stored',
      async (status) => {
        const m = await mkMatch();
        await setStatus(m, status);
        const before = await footprint(m);
        const ops = [
          clock(),
          goal(m),
          goal(m, { type: 'nope' }),
          op('void', { eventId: 'x' }),
          op('finish'),
          signOff(),
        ];
        for (let i = 0; i < 2; i++) {
          const body = await sync(m, ops);
          expect(body.results).toEqual(ops.map(({ opId }) => ({ opId, outcome: 'held' })));
          expect(body.state).toMatchObject({ status, clockPhone: null, seats: [] });
        }
        expect(await footprint(m)).toEqual(before);
        expect(outcomes(await sync(m, [clock(), lineup(m), goal(m)]))).toEqual([
          'held',
          'applied',
          'held',
        ]);
      },
    );

    it('a whole match that was postponed unheard arrives after Reinstate, once', async () => {
      const m = await mkMatch();
      await setStatus(m, 'POSTPONED');
      const { version } = await footprint(m);
      const ops = [...wholeMatch(m), ...signed()];
      expect(outcomes(await sync(m, ops))).toEqual([...applied(2), ...held(ops.length - 2)]);
      await setStatus(m, 'SCHEDULED');
      // Its answer is lost, so the phone sends it again.
      const rest = ops.slice(2);
      expect(outcomes(await sync(m, rest))).toEqual(applied(rest.length));
      const again = await sync(m, rest);
      expect(outcomes(again)).toEqual(rest.map(() => 'duplicate'));
      await expectWhole(m, again.state, version + 1);
    });

    it('abandoned in the second half: actions arrive at once, the clock and the end after Reinstate', async () => {
      const m = await mkMatch();
      const ops = [...wholeMatch(m), ...signed()];
      const { version } = await footprint(m);
      await sync(m, ops.slice(0, 6));
      await setStatus(m, 'ABANDONED');
      const rest = ops.slice(6);
      const kept = held(5);
      const body = await sync(m, rest);
      expect(outcomes(body)).toEqual([...applied(2), ...kept]);
      expect(body.state).toMatchObject({ status: 'ABANDONED', running: false });
      expect(body.state.events).toHaveLength(2);
      expect(outcomes(await sync(m, rest))).toEqual(['duplicate', 'duplicate', ...kept]);
      expect((await footprint(m)).version).toBe(version);
      await setStatus(m, 'SCHEDULED');
      const last = await sync(m, rest);
      expect(outcomes(last)).toEqual(['duplicate', 'duplicate', ...applied(5)]);
      await expectWhole(m, last.state, version + 1);
    });

    it('a wrong action on an abandoned match is still refused for good', async () => {
      const m = await mkMatch();
      await setStatus(m, 'ABANDONED');
      const wrong = goal(m, { type: 'nope' });
      expect(outcomes(await sync(m, [wrong]))).toEqual(['rejected results.unknownAction']);
      await setStatus(m, 'SCHEDULED');
      expect(outcomes(await sync(m, [wrong]))).toEqual(['rejected results.unknownAction']);
    });

    it.each(['POSTPONED', 'ABANDONED'] as const)(
      'reinstated in the middle of a batch (%s): nothing overtakes what was held',
      async (status) => {
        const m = await mkMatch();
        await sync(m, [lineup(m)]);
        await setStatus(m, status);
        const first = goal(m);
        const ops = [clock(), first, op('void', { eventOpId: first.opId }), goal(m), op('finish')];
        const service = app.get(SyncService) as unknown as {
          answer(...args: unknown[]): Promise<{ outcome: string }>;
        };
        const answer = service.answer.bind(service);
        let calls = 0;
        const spy = jest.spyOn(service, 'answer').mockImplementation(async (...args) => {
          const result = await answer(...args);
          // Once the clock was held, and for a postponed match a goal too.
          if (++calls === 2) await setStatus(m, 'SCHEDULED');
          return result;
        });
        const body = await sync(m, ops);
        expect(outcomes(body)).toEqual(
          status === 'POSTPONED' ? held(5) : ['held', ...applied(3), 'held'],
        );
        spy.mockRestore();
        const last = await sync(m, ops);
        expect(outcomes(last)).not.toContain('held');
        expect(outcomes(last).join()).not.toContain('rejected');
        expect(last.state).toMatchObject({
          status: 'COMPLETED',
          officialScore: { home: 1, away: 0 },
        });
      },
    );

    it('a second phone, while what the first one logged is held', async () => {
      const m = await mkMatch();
      await setStatus(m, 'POSTPONED');
      const [a, b] = [goal(m), goal(m)];
      expect(outcomes(await sync(m, [a]))).toEqual(['held']);
      const other = { deviceId: 'phone-b' };
      expect(outcomes(await sync(m, [b], { ...other, ...TAKE_ALL }))).toEqual(['held']);
      expect((await getPack(m)).state).toMatchObject({ clockPhone: null, seats: [] });
      await setStatus(m, 'SCHEDULED');
      // Now the first to send has the side, and the other asks, as always.
      expect(outcomes(await sync(m, [b], other))).toEqual(['applied']);
      expect(outcomes(await sync(m, [a]))).toEqual(['taken home']);
      const body = await sync(m, [a], { take: ['home'] });
      expect(outcomes(body)).toEqual(['applied']);
      expect(body.state.homeScore).toBe(2);
    });

    it('on an abandoned match an action takes its side, and nothing takes the clock', async () => {
      const m = await mkMatch();
      await setStatus(m, 'ABANDONED');
      const end = [clock(), op('finish')];
      expect((await sync(m, end)).state).toMatchObject({ clockPhone: null, seats: [] });
      const { state } = await sync(m, [...end, goal(m)]);
      expect(state.clockPhone).toBeNull();
      expect(seatsOf(state)).toEqual(['home phone-a neutral']);
      expect(outcomes(await sync(m, end, { deviceId: 'phone-b' }))).toEqual(held(2));
    });

    it('keeps the order of each side, and gives both their answers once it is reinstated', async () => {
      const m = await mkMatch();
      await link(homeScorer, m.homeId);
      await link(awayScorer, m.awayId);
      await setStatus(m, 'POSTPONED');
      const mistake = goal(m);
      const ours = [clock(), mistake, op('void', { eventOpId: mistake.opId }), goal(m)];
      const theirs = [1, 2, 3].map((n) =>
        goal(m, { teamId: m.awayId, playerId: m.q1, clockMs: n }),
      );
      const both = () =>
        Promise.all([
          sync(m, ours, { deviceId: 'home' }, homeScorer),
          sync(m, theirs, { deviceId: 'away' }, awayScorer),
        ]);
      expect((await both()).map(outcomes)).toEqual([held(4), held(3)]);
      expect((await footprint(m)).ops).toBe(0);
      await setStatus(m, 'SCHEDULED');
      expect((await both()).map(outcomes)).toEqual([applied(4), applied(3)]);
      // The answers are lost.
      expect((await both()).flatMap(outcomes)).toEqual(Array(7).fill('duplicate'));
      const { state } = await getPack(m);
      expect(state).toMatchObject({ homeScore: 1, awayScore: 3 });
      const order = state.events.map((e) => e.clientId);
      for (const sent of [[mistake, ours[3]], theirs]) {
        const ids = sent.map((o) => o?.opId);
        expect(order.filter((id) => ids.includes(id ?? ''))).toEqual(ids);
      }
    });

    it('announces what was applied, and nothing for what was held', async () => {
      const m = await mkMatch();
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');
      await setStatus(m, 'POSTPONED');
      changed.mockClear();
      await sync(m, [clock(), goal(m)]);
      expect(changed).not.toHaveBeenCalled();
      await sync(m, [clock(), lineup(m)]);
      expect(changed).toHaveBeenCalledTimes(1);
    });
  });

  describe('sync: the official score', () => {
    const official = async (m: Match) => (await getPack(m)).state.officialScore;

    it('comes with every state, and only a result changes it', async () => {
      const m = await mkMatch();
      const ops = wholeMatch(m);
      expect((await sync(m, ops.slice(0, 4))).state.officialScore).toBeNull();
      expect((await sync(m, ops.slice(4))).state.officialScore).toEqual({ home: 1, away: 0 });
      // An action that arrives later is in the match, but not in the result.
      const late = await sync(m, [goal(m)], { deviceId: 'phone-b', take: ['home'] }, owner);
      expect(late.state).toMatchObject({ homeScore: 2, officialScore: { home: 1, away: 0 } });
      expect(await official(m)).toEqual({ home: 1, away: 0 });
      const again = await sync(m, [op('finish')], { deviceId: 'phone-b' }, owner);
      expect(again.state.officialScore).toEqual({ home: 2, away: 0 });
      await typeResult(m);
      expect((await sync(m, [])).state).toMatchObject({
        homeScore: 2,
        officialScore: { home: 5, away: 4 },
      });
      await http()
        .delete(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/result`)
        .set(...as(owner))
        .expect(200);
      expect(await official(m)).toBeNull();
    });

    it('a sign-off of a score that an admin has replaced is refused, each time it is sent', async () => {
      const m = await mkMatch();
      await sync(m, wholeMatch(m));
      const signed = signOff();
      await typeResult(m);
      for (let i = 0; i < 2; i++) {
        const body = await sync(m, [signed]);
        expect(outcomes(body)).toEqual(['rejected scoring.otherScore']);
        expect(body.state.signOffs).toEqual([]);
      }
      expect(outcomes(await sync(m, [signOff('REFEREE', 'R Moyo', [5, 4])]))).toEqual(['applied']);
    });

    it('a sign-off after a correction whose finish was refused is refused too', async () => {
      const m = await mkMatch();
      await sync(m, wholeMatch(m));
      // Nobody of the lineup scored this one, so it cannot be finished with it.
      const stranger = goal(m, { playerId: m.q1 });
      const body = await sync(m, [
        stranger,
        op('finish'),
        signOff('REFEREE', 'R Moyo', [2, 0]),
        op('void', { eventOpId: stranger.opId }),
        op('finish'),
        signOff(),
      ]);
      expect(outcomes(body)).toEqual([
        'applied',
        'rejected results.playerNotInLineup',
        'rejected scoring.otherScore',
        'applied',
        'applied',
        'applied',
      ]);
      expect(body.state.signOffs).toHaveLength(1);
    });
  });

  describe('sync: a correction of an event that was removed', () => {
    const REMOVED = 'rejected scoring.eventRemoved';
    /** What a phone sends for a correction. */
    const correction = (m: Match, event: object, fields: object = {}): Op[] => [
      op('void', event),
      goal(m, { playerId: m.p2, replaces: event, ...fields }),
    ];
    const voidOnWeb = (m: Match, eventId: string) =>
      http()
        .post(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/events/${eventId}/void`)
        .set(...as(owner));
    const started = async () => {
      const m = await mkMatch();
      const first = goal(m);
      const { state } = await sync(m, [lineup(m), clock(), first]);
      return { m, first, eventId: state.events[0]?.id ?? '' };
    };

    it('does not bring it back when an admin removed it, also when it is sent again', async () => {
      const { m, first, eventId } = await started();
      expect((await voidOnWeb(m, eventId)).status).toBeLessThan(300);
      const ops = [...correction(m, { eventOpId: first.opId }), op('finish')];
      const body = await sync(m, ops);
      expect(outcomes(body)).toEqual(['applied', REMOVED, 'applied']);
      expect(body.state).toMatchObject({ homeScore: 0, officialScore: { home: 0, away: 0 } });
      expect(outcomes(await sync(m, ops))).toEqual(['duplicate', REMOVED, 'duplicate']);
    });

    it('nor when another phone removed or corrected it', async () => {
      const { m, first, eventId } = await started();
      const other = { deviceId: 'phone-b', ...TAKE_ALL };
      await sync(m, correction(m, { eventId }), other, owner);
      const body = await sync(m, correction(m, { eventOpId: first.opId }), TAKE_ALL);
      expect(outcomes(body)).toEqual(['applied', REMOVED]);
      expect(body.state.homeScore).toBe(1);
    });

    it('is applied by the phone that removed it, once, also when its answers were lost', async () => {
      const { m, first } = await started();
      const [removal, again] = correction(m, { eventOpId: first.opId });
      expect(outcomes(await sync(m, [removal]))).toEqual(['applied']);
      expect(outcomes(await sync(m, [removal, again]))).toEqual(['duplicate', 'applied']);
      expect(outcomes(await sync(m, [removal, again]))).toEqual(['duplicate', 'duplicate']);
      // The correction can be corrected, but the first event not a second time.
      const next = await sync(m, correction(m, { eventOpId: again?.opId }));
      expect(outcomes(next)).toEqual(['applied', 'applied']);
      const twice = await sync(m, correction(m, { eventOpId: first.opId }));
      expect(outcomes(twice)).toEqual(['applied', REMOVED]);
      expect(twice.state.homeScore).toBe(1);
    });

    it('is applied when the server never had the event: nobody removed it', async () => {
      const { m } = await started();
      const wrong = goal(m, { playerId: otherPlayerId });
      const body = await sync(m, [wrong, ...correction(m, { eventOpId: wrong.opId })]);
      expect(outcomes(body)).toEqual([
        'rejected players.notFound',
        'rejected results.eventNotFound',
        'applied',
      ]);
    });

    describe.each([
      ['an admin removed it', 0],
      ['another phone corrected it', 1],
    ])('corrected several times without a connection, after %s', (_, homeScore) => {
      it.each([
        [2, 4],
        [2, 3],
        [2, 2],
        [2, 1],
        [3, 6],
        [3, 4],
        [3, 3],
        [3, 2],
      ])('%d corrections, the first %d operations in a batch of their own', async (times, cut) => {
        const { m, first, eventId } = await started();
        if (homeScore === 0) await voidOnWeb(m, eventId);
        else {
          const other = { deviceId: 'phone-b', ...TAKE_ALL };
          await sync(m, correction(m, { eventId }), other, owner);
        }
        const ops: Op[] = [];
        let last = first;
        for (let i = 0; i < times; i++) {
          const [removal, again] = correction(m, { eventOpId: last.opId });
          if (!removal || !again) throw new Error('no correction');
          ops.push(removal, again);
          last = again;
        }
        const taken = TAKE_ALL;
        const answers = outcomes(await sync(m, ops.slice(0, cut), taken));
        if (cut < ops.length) answers.push(...outcomes(await sync(m, ops.slice(cut), taken)));
        const missing = ['rejected results.eventNotFound', REMOVED];
        expect(answers).toEqual(['applied', REMOVED, ...missing, ...(times > 2 ? missing : [])]);
        const { state } = await sync(m, [op('finish')], taken);
        expect(state).toMatchObject({ homeScore, officialScore: { home: homeScore, away: 0 } });
      });
    });

    it('is applied when only the correction before it was wrong', async () => {
      const { m, first } = await started();
      const [removal, wrong] = correction(
        m,
        { eventOpId: first.opId },
        { playerId: otherPlayerId },
      );
      const body = await sync(m, [removal, wrong, ...correction(m, { eventOpId: wrong?.opId })]);
      expect(outcomes(body)).toEqual([
        'applied',
        'rejected players.notFound',
        'rejected results.eventNotFound',
        'applied',
      ]);
      expect(body.state.homeScore).toBe(1);
    });

    it('is refused when it is not removed at all', async () => {
      const { m, first } = await started();
      const body = await sync(m, [goal(m, { replaces: { eventOpId: first.opId } })]);
      expect(outcomes(body)).toEqual([REMOVED]);
    });
  });

  describe('sync: what followers may be told', () => {
    /** The notification jobs of a match as `<kind> <marker>`, the oldest first. */
    async function toldOf(m: Match, expected: number) {
      const jobsNow = async () =>
        (await news.getJobs()).filter((j) => j.data.fixtureId === m.fixtureId);
      // The answer does not wait for them.
      for (let i = 0; i < 50 && (await jobsNow()).length < expected; i++) await sleep(20);
      return (await jobsNow()).sort((a, b) => a.timestamp - b.timestamp);
    }
    const names = async (m: Match, expected: number) =>
      (await toldOf(m, expected)).map((j) => `${j.data.kind} ${j.data.marker}`).sort();

    it('a match scored live queues each thing once, 20 seconds later', async () => {
      const m = await mkMatch();
      const ops = wholeMatch(m);
      await sync(m, ops);
      const all = [
        'fullTime once',
        'kickoff once',
        'lineups once',
        'periodEnd 1',
        'periodEnd 2',
        // Of the first goal and the second, which was undone.
        'score 1',
        'score 2',
      ];
      expect(await names(m, all.length)).toEqual(all);
      for (const job of await toldOf(m, all.length)) {
        expect(job.id).toBe(notifyJobId(job.data));
        expect(job.opts.delay).toBe(20_000);
        expect(Object.keys(job.data).sort()).toEqual([
          'at',
          'fixtureId',
          'kind',
          'marker',
          'organisationId',
        ]);
      }
      // The same batch again: nothing new.
      await news.obliterate({ force: true });
      await sync(m, ops);
      await sleep(200);
      expect(await toldOf(m, 0)).toEqual([]);
    });

    it('says when it happened, by the clock of the server', async () => {
      const m = await mkMatch();
      const phoneNow = Date.now() + 3 * HOUR;
      await sync(m, [{ ...goal(m), at: phoneNow - 4 * 60_000 }], { sentAt: phoneNow });
      const [job] = await toldOf(m, 1);
      const at = Date.parse(job?.data.at ?? '');
      expect(Math.abs(at - (Date.now() - 4 * 60_000))).toBeLessThan(10_000);
    });

    it('a match sent hours later queues only its full time', async () => {
      const m = await mkMatch();
      const at = Date.now() - 2 * HOUR;
      await sync(
        m,
        wholeMatch(m).map((o) => ({ ...o, at })),
      );
      expect(await names(m, 1)).toEqual(['fullTime once']);
      const late = await mkMatch();
      await sync(
        late,
        wholeMatch(late).map((o) => ({ ...o, at: Date.now() - 13 * HOUR })),
      );
      await sleep(200);
      expect(await names(late, 0)).toEqual([]);
    });

    it('a correction of the scorer is the same goal; one of the team is a new score', async () => {
      const m = await mkMatch();
      const first = goal(m);
      await sync(m, [first]);
      const [told] = await toldOf(m, 1);
      expect(told?.data.marker).toBe('1');
      await news.obliterate({ force: true });

      const second = goal(m, { playerId: m.p2, replaces: { eventOpId: first.opId } });
      await sync(m, [op('void', { eventOpId: first.opId }), second]);
      // The same news as before, which the worker does not announce twice.
      expect((await toldOf(m, 1)).map((j) => j.data)).toEqual([told?.data]);
      await news.obliterate({ force: true });
      const third = goal(m, { playerId: m.p1, replaces: { eventOpId: second.opId } });
      await sync(m, [op('void', { eventOpId: second.opId }), third]);
      expect((await toldOf(m, 1)).map((j) => j.data)).toEqual([told?.data]);
      await news.obliterate({ force: true });

      await sync(m, [
        op('void', { eventOpId: third.opId }),
        goal(m, { teamId: m.awayId, playerId: m.q1, replaces: { eventOpId: third.opId } }),
      ]);
      expect(await names(m, 1)).toEqual(['score 4']);
    });

    it('undoing a goal reports the one before it, as of when that was scored', async () => {
      const m = await mkMatch();
      const first = { ...goal(m), at: Date.now() - 5 * 60_000 };
      const second = goal(m);
      await sync(m, [first, second]);
      expect(await names(m, 2)).toEqual(['score 1', 'score 2']);
      const [told] = (await toldOf(m, 2)).filter((j) => j.data.marker === '1');
      await news.obliterate({ force: true });
      await sync(m, [op('void', { eventOpId: second.opId })]);
      expect((await toldOf(m, 1)).map((j) => j.data)).toEqual([told?.data]);

      // 0-0 is no news.
      await news.obliterate({ force: true });
      await sync(m, [op('void', { eventOpId: first.opId })]);
      await sleep(200);
      expect(await names(m, 0)).toEqual([]);
    });

    it('the void half of a correction reports nothing', async () => {
      const m = await mkMatch();
      const second = goal(m);
      await sync(m, [goal(m), second]);
      expect(await names(m, 2)).toEqual(['score 1', 'score 2']);
      await news.obliterate({ force: true });
      await sync(m, [
        op('void', { eventOpId: second.opId }),
        goal(m, { playerId: m.p2, replaces: { eventOpId: second.opId } }),
      ]);
      await sleep(200);
      expect(await names(m, 1)).toEqual(['score 2']);
    });

    describe('a correction is one change', () => {
      const correct = (event: Op, by: Op): Op[] => [
        op('void', { eventOpId: event.opId }),
        { ...by, replaces: { eventOpId: event.opId } },
      ];
      const card = (m: Match, fields: object = {}) => goal(m, { type: 'yellowCard', ...fields });
      /** Two goals, of which followers have heard nothing yet. */
      async function twoGoals() {
        const m = await mkMatch();
        const [first, second] = [goal(m), goal(m, { playerId: m.p2 })];
        await sync(m, [first, second]);
        const [told] = (await toldOf(m, 2)).filter((j) => j.data.marker === '1');
        await news.obliterate({ force: true });
        return { m, first, second, told: told?.data };
      }

      it('a mistaken goal that becomes a card reports the goal before it', async () => {
        const { m, second, told } = await twoGoals();
        const body = await sync(m, correct(second, card(m, { playerId: m.p2 })));
        expect(body.state.homeScore).toBe(1);
        expect((await toldOf(m, 1)).map((j) => j.data)).toEqual([told]);
      });

      it('so does one whose correction is refused, for only the goal is gone', async () => {
        const { m, second, told } = await twoGoals();
        const body = await sync(m, correct(second, card(m, { playerId: otherPlayerId })));
        expect(outcomes(body)).toEqual(['applied', 'rejected players.notFound']);
        expect((await toldOf(m, 1)).map((j) => j.data)).toEqual([told]);
      });

      it('the only goal that becomes a card, and a card that becomes another, report nothing', async () => {
        const m = await mkMatch();
        const [first, booked] = [goal(m), card(m)];
        await sync(m, [first, booked]);
        await toldOf(m, 1);
        await news.obliterate({ force: true });
        await sync(m, correct(booked, card(m, { type: 'redCard' })));
        await sync(m, correct(first, card(m)));
        await sleep(200);
        expect(await names(m, 0)).toEqual([]);
      });

      it('another action with the same points for the same team is the same score', async () => {
        const rugby = await mkMatch(undefined, undefined, 'rugby');
        const football = await mkMatch();
        for (const [m, was, is] of [
          [rugby, { type: 'penaltyGoal' }, { type: 'dropGoal' }],
          [football, {}, { type: 'ownGoal', teamId: football.awayId, playerId: football.q1 }],
        ] as const) {
          const first = goal(m, was);
          await sync(m, [first]);
          await toldOf(m, 1);
          const body = await sync(m, correct(first, goal(m, is)));
          expect(outcomes(body)).toEqual(['applied', 'applied']);
          await sleep(200);
          expect(await names(m, 1)).toEqual(['score 1']);
        }
      });

      it('other points for the same team are another score', async () => {
        const m = await mkMatch(undefined, undefined, 'rugby');
        const first = goal(m, { type: 'penaltyGoal' });
        await sync(m, [first]);
        await toldOf(m, 1);
        await news.obliterate({ force: true });
        await sync(m, correct(first, goal(m, { type: 'try' })));
        expect(await names(m, 1)).toEqual(['score 2']);
      });

      it('corrections in a row, one of them refused, are the same goal', async () => {
        const m = await mkMatch();
        const first = goal(m);
        await sync(m, [first]);
        const wrong = goal(m, { playerId: otherPlayerId, replaces: { eventOpId: first.opId } });
        const body = await sync(m, [
          op('void', { eventOpId: first.opId }),
          wrong,
          ...correct(wrong, goal(m, { playerId: m.p2 })),
        ]);
        expect(outcomes(body)).toEqual([
          'applied',
          'rejected players.notFound',
          'rejected results.eventNotFound',
          'applied',
        ]);
        await sleep(200);
        expect(await names(m, 1)).toEqual(['score 1']);
      });
    });

    it('but not one of more than 10 minutes ago, nor one logged on the web', async () => {
      const old = await mkMatch();
      const undone = goal(old);
      await sync(old, [{ ...goal(old), at: Date.now() - 11 * 60_000 }, undone]);
      expect(await names(old, 1)).toEqual(['score 2']);
      await news.obliterate({ force: true });
      await sync(old, [op('void', { eventOpId: undone.opId })]);

      const web = await mkMatch();
      const eventId = await post(`/fixtures/${web.fixtureId}/events`, {
        type: 'goal',
        teamId: web.homeId,
        playerId: web.p1,
        clockMs: 1000,
      });
      const mistake = goal(web);
      await sync(web, [mistake]);
      await toldOf(web, 1);
      await news.obliterate({ force: true });
      await sync(web, [op('void', { eventOpId: mistake.opId })]);
      // A phone that corrects it does not make it live scoring.
      await sync(web, [op('void', { eventId }), goal(web, { replaces: { eventId } })]);
      await sleep(200);
      expect([...(await names(old, 0)), ...(await names(web, 0))]).toEqual([]);
    });

    it('a match started again in the middle of a half is no kick-off', async () => {
      const m = await mkMatch();
      await sync(m, [clock({ elapsedMs: 30 * 60_000 })]);
      await sleep(200);
      expect(await names(m, 0)).toEqual([]);
      const late = await mkMatch();
      await sync(late, [clock({ elapsedMs: 2 * 60_000 })]);
      const [job] = await toldOf(late, 1);
      const at = Date.parse(job?.data.at ?? '');
      expect(Math.abs(at - (Date.now() - 2 * 60_000))).toBeLessThan(10_000);
    });

    it('finishing again half a day later only corrects the match', async () => {
      const m = await mkMatch();
      await sync(m, [lineup(m), clock(), goal(m), op('finish')]);
      expect(await names(m, 3)).toContain('fullTime once');
      await news.obliterate({ force: true });
      await sync(m, [op('finish')]);
      expect(await names(m, 1)).toEqual(['fullTime once']);

      await news.obliterate({ force: true });
      await db.scoringOp.updateMany({
        where: { fixtureId: m.fixtureId, kind: 'finish' },
        data: { createdAt: new Date(Date.now() - 13 * HOUR) },
      });
      await sync(m, [op('finish')]);
      await sleep(200);
      expect(await names(m, 0)).toEqual([]);
    });

    it('rejected operations, typed results and events of the web queue nothing', async () => {
      const m = await mkMatch();
      await sync(m, [goal(m, { type: 'nonsense' })]);
      await post(`/fixtures/${m.fixtureId}/events`, {
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        clockMs: 1000,
      });
      await typeResult(m);
      await sleep(200);
      expect(await names(m, 0)).toEqual([]);
    });

    it('with Redis away the goal is saved and answered all the same', async () => {
      const m = await mkMatch();
      const down = await createApp({ ...loadConfig(), REDIS_URL: 'redis://127.0.0.1:1' });
      const announce = jest.spyOn(down.get(NotifyQueueService), 'announce');
      try {
        const res = await request(down.getHttpServer())
          .post(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}/sync`)
          .set(...as(scorer))
          .send({ deviceId: 'phone-a', sentAt: Date.now(), ops: [goal(m)] })
          .expect(200);
        expect(outcomes(res.body as SyncBody)).toEqual(['applied']);
        expect((res.body as SyncBody).state.homeScore).toBe(1);
        expect(announce).toHaveBeenCalledTimes(1);
        expect(announce.mock.calls[0]?.[0]).toHaveLength(1);
      } finally {
        await down.close();
      }
    });
  });

  describe('sync: malformed bodies', () => {
    it('101 operations are refused with 400', async () => {
      const m = await mkMatch();
      const ops = Array.from({ length: 101 }, () => goal(m));
      const res = await send(m, ops).expect(400);
      expect(res.body).toMatchObject({ message: 'scoring.invalid', path: 'ops' });
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('one malformed operation refuses the whole batch', async () => {
      const m = await mkMatch();
      const both = { eventId: 'x', eventOpId: randomUUID() };
      const bad: Record<string, unknown>[] = [
        op('nope'),
        op('constructor'),
        { ...goal(m), opId: 'not-a-uuid' },
        { ...goal(m), at: '5' },
        { ...goal(m), at: -1 },
        { ...goal(m), at: Number.MAX_SAFE_INTEGER },
        goal(m, { clockMs: -1 }),
        goal(m, { clockMs: 86_400_001 }),
        goal(m, { period: 1.5 }),
        goal(m, { period: undefined }),
        goal(m, { extra: 1 }),
        goal(m, { playerId: 5 }),
        clock({ periodEnded: true }),
        clock({ elapsedMs: 1.5 }),
        clock({ running: 'yes' }),
        op('void'),
        op('void', both),
        op('lineup', { teamId: m.homeId }),
        op('lineup', { teamId: m.homeId, entries: [{ playerId: m.p1 }] }),
        op('lineup', {
          teamId: m.homeId,
          entries: [{ playerId: m.p1, starter: true, shirtNumber: 1000 }],
        }),
        op('lineup', {
          teamId: m.homeId,
          entries: Array.from({ length: 61 }, () => ({ playerId: m.p1, starter: true })),
        }),
        signOff('COACH'),
        signOff('REFEREE', '   '),
        signOff('REFEREE', 'x'.repeat(121)),
        signOff('REFEREE', 'a\u0000b'),
        op('signOff', { role: 'REFEREE', name: 'R Moyo' }),
        signOff('REFEREE', 'R Moyo', [-1, 0]),
        signOff('REFEREE', 'R Moyo', [1.5, 0]),
        goal(m, { replaces: {} }),
        goal(m, { replaces: { eventId: 'x', eventOpId: randomUUID() } }),
      ];
      for (const b of bad) {
        const res = await send(m, [goal(m), b]);
        expect([JSON.stringify(b), res.status]).toEqual([JSON.stringify(b), 400]);
        expect(res.body).toMatchObject({ message: 'scoring.invalid' });
      }
      for (const extra of [
        { deviceId: '' },
        { deviceId: 'a\u0000b' },
        { deviceId: 'x'.repeat(65) },
        { sentAt: undefined },
        { take: 'home' },
        { take: ['both'] },
        { take: ['home', 'away', 'clock', 'home'] },
        { cover: 'home' },
        { cover: ['clock'] },
        { cover: ['home', 'away', 'home'] },
        { ops: undefined },
        { other: 1 },
      ]) {
        await send(m, [goal(m)], extra).expect(400);
      }
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect(await db.matchState.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('takes the largest batch there can be, but only on this route', async () => {
      const m = await mkMatch();
      await linkManager(m.homeId);
      const entries = Array.from({ length: 60 }, (_, i) => ({
        playerId: `${'x'.repeat(30)}${i}`,
        starter: true,
        shirtNumber: 100 + i,
        position: 'FWD',
      }));
      const ops = Array.from({ length: 100 }, () => op('lineup', { teamId: m.homeId, entries }));
      const body = await sync(m, ops, {}, manager);
      expect(outcomes(body)).toEqual(ops.map(() => 'rejected players.notFound'));
      await http()
        .put(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
        .set(...as(owner))
        .send({ entries: ops.flatMap(() => entries) })
        .expect(413);
    });
  });

  describe('the offline pack', () => {
    it('holds the fixture, both squads, the time zone and the state', async () => {
      const m = await mkMatch();
      const nick = await mkPlayer({ firstName: 'Knowledge', lastName: 'M', displayName: 'Smiley' });
      const gone = await mkPlayer();
      await put(`/seasons/${m.seasonId}/teams/${m.homeId}/squad`, {
        members: [
          { playerId: m.p1, shirtNumber: 10, position: 'MID' },
          { playerId: nick, shirtNumber: 7 },
          { playerId: gone },
        ],
      });
      await db.player.update({ where: { id: gone }, data: { archivedAt: new Date() } });
      await linkManager(m.homeId, m.awayId);
      const pack = await getPack(m, manager);
      expect(pack).toMatchObject({ mySides: ['home', 'away'], teamSides: ['home', 'away'] });
      expect(pack.timezone).toBe('Africa/Harare');
      const competition = await db.competition.findUniqueOrThrow({
        where: { id: m.competitionId },
      });
      const division = await db.division.findUniqueOrThrow({ where: { id: m.divisionId } });
      expect(pack.fixture).toMatchObject({
        id: m.fixtureId,
        sport: 'football',
        home: { id: m.homeId },
        competitionName: competition.name,
        divisionName: division.name,
        seasonId: m.seasonId,
      });
      expect(pack.squads.home).toEqual([
        { playerId: nick, name: 'Smiley', shirtNumber: 7, position: null },
        {
          playerId: m.p1,
          name: expect.stringMatching(/^Tendai Moyo/) as string,
          shirtNumber: 10,
          position: 'MID',
        },
      ]);
      expect(pack.squads.away).toEqual([]);
      expect(pack.state).toMatchObject({
        revision: 0,
        status: 'SCHEDULED',
        period: 0,
        running: false,
        elapsedMs: 0,
        homeScore: 0,
        clockPhone: null,
        seats: [],
        twoTeam: false,
        resultSource: null,
        events: [],
        signOffs: [],
      });
    });

    it('has the crest of each team, and so has the list', async () => {
      const m = await mkMatch('2028-05-06');
      const logoUrl = '/media/0b0f4c1e-1111-4222-8333-444455556666.webp';
      await db.team.update({ where: { id: m.homeId }, data: { logoUrl } });
      const teams = { home: { id: m.homeId, logoUrl }, away: { id: m.awayId, logoUrl: null } };
      expect((await getPack(m)).fixture).toMatchObject(teams);
      const list = await http()
        .get(`/v1/orgs/${orgId}/scoring/fixtures?from=2028-05-06&to=2028-05-06`)
        .set(...as(scorer))
        .expect(200);
      expect(list.body).toMatchObject([teams]);
    });

    it('also names players of the match who are not in the squad', async () => {
      const m = await mkMatch();
      await sync(m, [lineup(m), goal(m, { teamId: m.awayId, playerId: m.q1 })]);
      const { squads } = await getPack(m);
      expect(squads.home.map((p) => p.playerId).sort()).toEqual([m.p1, m.p2].sort());
      expect(squads.away.map((p) => p.playerId)).toEqual([m.q1]);
    });

    it('a match without a saved state shows the score of its events, and reading saves nothing', async () => {
      const m = await mkMatch();
      const undone = goal(m);
      await sync(m, [goal(m), goal(m), undone, op('void', { eventOpId: undone.opId })]);
      // As a match scored before match states existed.
      await db.matchState.delete({ where: { fixtureId: m.fixtureId } });
      const score = { homeScore: 2, awayScore: 0 };
      expect((await getPack(m)).state).toMatchObject({ ...score, revision: 0 });
      expect((await sync(m, [])).state).toMatchObject(score);
      expect(await db.matchState.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      // A refused action takes nothing.
      await sync(m, [goal(m, { type: 'nope' })]);
      expect(await db.matchState.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      // Taking the clock saves a state, with the right score even if nothing is applied.
      const held = await sync(m, [], { take: ['clock'] });
      expect(held.state).toMatchObject({ ...score, clockPhone: { deviceId: 'phone-a' } });
    });

    it('the pack of a team scorer names no player of the other team outside its lineup', async () => {
      const m = await mkMatch();
      await link(homeScorer, m.homeId);
      await link(awayScorer, m.awayId);
      const [bench, scored, mine] = [await mkPlayer(), await mkPlayer(), await mkPlayer()];
      const squad = (teamId: string, members: object[]) =>
        put(`/seasons/${m.seasonId}/teams/${teamId}/squad`, { members });
      await squad(m.homeId, [{ playerId: m.p1 }, { playerId: mine }]);
      await squad(m.awayId, [
        { playerId: m.q1, shirtNumber: 4 },
        { playerId: bench, shirtNumber: 5 },
        { playerId: scored, shirtNumber: 6 },
      ]);
      const before = await getPack(m, homeScorer);
      expect(before).toMatchObject({ mySides: ['home'], teamSides: ['home'] });
      expect(before.squads.home.map((p) => p.playerId).sort()).toEqual([m.p1, mine].sort());
      expect(before.squads.away).toEqual([]);

      const theirs = [lineup(m, 'away'), goal(m, { teamId: m.awayId, playerId: scored })];
      await sync(m, theirs, { deviceId: 'away' }, awayScorer);
      const after = await getPack(m, homeScorer);
      expect(after.squads.away.map((p) => [p.playerId, p.shirtNumber])).toEqual([
        [m.q1, 4],
        [scored, 6],
      ]);
      const hidden = await db.player.findUniqueOrThrow({ where: { id: bench } });
      expect(JSON.stringify([before, after])).not.toContain(bench);
      expect(JSON.stringify([before, after])).not.toContain(hidden.lastName);
      expect((await getPack(m)).squads.away).toHaveLength(3);
      // The league's scorer belongs to neither team.
      expect(await getPack(m)).toMatchObject({ mySides: ['home', 'away'], teamSides: [] });
    });

    it('the pack holds no date of birth', async () => {
      const m = await mkMatch();
      const child = await mkPlayer({ dateOfBirth: '2013-08-17' });
      await put(`/seasons/${m.seasonId}/teams/${m.homeId}/squad`, {
        members: [{ playerId: child }],
      });
      const res = await http()
        .get(`/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}`)
        .set(...as(scorer))
        .expect(200);
      expect(res.text).toContain(child);
      expect(res.text).not.toContain('2013-08-17');
      expect(res.text).not.toMatch(/dateOfBirth/i);
    });
  });

  describe('the list of fixtures', () => {
    const list = (query: string, u = scorer) =>
      http()
        .get(`/v1/orgs/${orgId}/scoring/fixtures${query}`)
        .set(...as(u));
    const ids = (res: request.Response) => (res.body as { id: string }[]).map((f) => f.id);

    it("covers whole days of the organisation's time zone, in kickoff order", async () => {
      // Harare is UTC+2: 00:30 and 23:30 there are on two different UTC days.
      const late = await mkMatch('2028-02-05', '23:30');
      const early = await mkMatch('2028-02-05', '00:30');
      const next = await mkMatch('2028-02-06', '00:00');
      const res = await list('?from=2028-02-05&to=2028-02-05').expect(200);
      expect(ids(res)).toEqual([early.fixtureId, late.fixtureId]);
      expect((res.body as object[])[0]).toMatchObject({
        seasonId: early.seasonId,
        competitionName: expect.any(String) as string,
        divisionName: expect.any(String) as string,
        status: 'SCHEDULED',
      });
      // Without `to`: seven days on.
      expect(ids(await list('?from=2028-01-30').expect(200))).toContain(next.fixtureId);
      expect(ids(await list('?from=2028-01-29').expect(200))).toEqual([
        early.fixtureId,
        late.fixtureId,
      ]);
    });

    it('starts today by default', async () => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Harare' }).format();
      const m = await mkMatch(today, '00:00');
      const other = await mkMatch('2029-01-01');
      const found = ids(await list('').expect(200));
      expect(found).toContain(m.fixtureId);
      expect(found).not.toContain(other.fixtureId);
    });

    it('refuses more than 31 days, a reversed range and dates that do not exist', async () => {
      await list('?from=2028-03-01&to=2028-04-01').expect(200);
      for (const q of ['from=2028-03-01&to=2028-04-02', 'from=2028-03-02&to=2028-03-01']) {
        const res = await list(`?${q}`).expect(400);
        expect(res.body).toEqual({ message: 'scoring.invalidRange' });
      }
      const res = await list('?from=2028-02-30').expect(400);
      expect(res.body).toEqual({ message: 'fixtures.invalidDate' });
      await list('?from=tomorrow').expect(400);
      await list('', manager).expect(200);
      await list('', fan).expect(403);
    });

    it('shows a team scorer only the matches of linked teams', async () => {
      const [home, away, other] = [
        await mkMatch('2028-07-01'),
        await mkMatch('2028-07-01'),
        await mkMatch('2028-07-01'),
      ];
      const day = '?from=2028-07-01&to=2028-07-01';
      expect(ids(await list(day, homeScorer).expect(200))).toEqual([]);
      await link(homeScorer, home.homeId, away.awayId);
      expect(ids(await list(day, homeScorer).expect(200)).sort()).toEqual(
        [home.fixtureId, away.fixtureId].sort(),
      );
      expect(ids(await list(day).expect(200))).toContain(other.fixtureId);
    });
  });
});
