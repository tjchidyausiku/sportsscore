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
  holder: { deviceId: string; name: string } | null;
  lineups: { home: LineupEntryBody[]; away: LineupEntryBody[] };
  events: EventBody[];
  signOffs: { role: string; name: string; signedAt: string }[];
}
interface SyncBody {
  results: { opId: string; outcome: string; error?: string }[];
  state: StateBody;
}
interface PackBody {
  fixture: Record<string, unknown> & { id: string };
  timezone: string;
  squads: Record<
    'home' | 'away',
    { playerId: string; name: string; shirtNumber: number | null; position: string | null }[]
  >;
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
    body.results.map((r) => (r.error === undefined ? r.outcome : `${r.outcome} ${r.error}`));
  const refused = async (m: Match, ops: unknown[], extra: object = {}, u = scorer) => {
    const res = await send(m, ops, extra, u).expect(409);
    expect(res.body).toMatchObject({ message: 'scoring.takenOver' });
    return (res.body as { holderName: string }).holderName;
  };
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
    const [state, fixture, division, audits, events, ops, stats, jobs] = await Promise.all([
      db.matchState.findUnique({ where: { fixtureId } }),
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

  /** Team managers act only for the teams they are linked to. */
  const linkManager = (...teamIds: string[]) =>
    db.teamAssignment.createMany({
      data: teamIds.map((teamId) => ({ organisationId: orgId, teamId, userId: manager.user.id })),
    });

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
        holder: null,
      });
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
      expect(second.state.holder).toBeNull();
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
    type Seen = { ifRevision: number | string; ifHolder: string };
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
    const seenOf = async (m: Match): Promise<Seen> => {
      const { state } = await getPack(m);
      return { ifRevision: state.revision, ifHolder: state.holder?.deviceId ?? '' };
    };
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

        // A takeover alone leaves the revision as it is.
        const current = await seenOf(m);
        await sync(m, [], { deviceId: 'phone-b', takeOver: true });
        await sync(m, [clock({ period: 99 })], { deviceId: 'phone-b', takeOver: true });
        expect(await seenOf(m)).toEqual({ ...current, ifHolder: 'phone-b' });
        before = await footprint(m);
        expect((await run(way, m, current).expect(409)).body).toEqual({
          message: 'fixtures.changed',
        });
        expect((await run(way, m, { ...current, ifHolder: '' }).expect(409)).body).toEqual({
          message: 'fixtures.changed',
        });
        expect(await footprint(m)).toEqual(before);

        await run(way, m, await seenOf(m)).expect(200);
        expect((await getPack(m)).state.holder).toBeNull();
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

    it('a match that nobody touched is at revision 0 without a holder', async () => {
      const m = await mkMatch();
      await run('typing a result', m, { ifRevision: 0, ifHolder: 'phone-a' }).expect(409);
      await run('typing a result', m, { ifRevision: 0, ifHolder: '' }).expect(200);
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

  describe('sync: one phone at a time', () => {
    const B = { deviceId: 'phone-b' };

    it('a second phone is refused, then takes over, and the first is refused', async () => {
      const m = await mkMatch();
      const first = await sync(m, [goal(m)]);
      expect(first.state.holder).toEqual({ deviceId: 'phone-a', name: 'Scorer Sibanda' });
      const theirs = goal(m);
      expect(await refused(m, [theirs], B, owner)).toBe('Scorer Sibanda');
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId } })).toBe(1);

      const taken = await sync(m, [theirs], { ...B, takeOver: true }, owner);
      expect(outcomes(taken)).toEqual(['applied']);
      expect(taken.state.holder).toEqual({ deviceId: 'phone-b', name: 'Owner Ncube' });
      // Taken once, the match is theirs without asking again.
      await sync(m, [goal(m)], B, owner);

      const late = goal(m);
      expect(await refused(m, [late])).toBe('Owner Ncube');
      const back = await sync(m, [late], { takeOver: true });
      expect(outcomes(back)).toEqual(['applied']);
      expect(back.state).toMatchObject({ homeScore: 4, holder: { deviceId: 'phone-a' } });
    });

    it('taking over works when everything in the batch was already answered', async () => {
      const m = await mkMatch();
      const a = goal(m);
      await sync(m, [a]);
      await sync(m, [goal(m)], { ...B, takeOver: true }, owner);
      await refused(m, [a]);
      const body = await sync(m, [a], { takeOver: true });
      expect(outcomes(body)).toEqual(['duplicate']);
      expect(body.state.holder?.deviceId).toBe('phone-a');
    });

    it('of two phones that start at once, exactly one gets the match', async () => {
      for (let round = 0; round < 5; round++) {
        const m = await mkMatch();
        const answers = await Promise.all([
          send(m, [goal(m), goal(m)]),
          send(m, [goal(m), goal(m)], B, owner),
        ]);
        expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(2);
      }
    });

    it('a take-over in the middle of a batch refuses the rest of it, and nothing is lost', async () => {
      const m = await mkMatch();
      const ops = Array.from({ length: 100 }, () => goal(m));
      const running = send(m, ops).then((r) => r);
      const mine = () => db.scoringOp.count({ where: { fixtureId: m.fixtureId } });
      const deadline = Date.now() + 10_000;
      while ((await mine()) < 3 && Date.now() < deadline) await sleep(2);
      const theirs = goal(m);
      await sync(m, [theirs], { ...B, takeOver: true }, owner);
      const res = await running;
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        message: 'scoring.takenOver',
        holderName: 'Owner Ncube',
      });
      const applied = (await mine()) - 1;
      expect(applied).toBeGreaterThanOrEqual(3);
      expect(applied).toBeLessThan(100);
      // Nothing of the first phone came after the other one's goal.
      const last = await db.matchEvent.findFirstOrThrow({
        where: { fixtureId: m.fixtureId },
        orderBy: { seq: 'desc' },
      });
      expect(last.clientId).toBe(theirs.opId);

      const again = await sync(m, ops, { takeOver: true });
      expect(again.results.filter((r) => r.outcome === 'duplicate')).toHaveLength(applied);
      expect(again.results.filter((r) => r.outcome === 'applied')).toHaveLength(100 - applied);
      expect(again.state.homeScore).toBe(101);
    });

    it("a team manager's lineup neither takes the match nor is refused", async () => {
      const m = await mkMatch();
      await linkManager(m.homeId, m.awayId);
      const phone = { deviceId: 'phone-m' };
      const free = await sync(m, [lineup(m)], phone, manager);
      expect(outcomes(free)).toEqual(['applied']);
      expect(free.state.holder).toBeNull();
      await sync(m, [goal(m)]);
      const held = await sync(m, [lineup(m, 'away')], phone, manager);
      expect(outcomes(held)).toEqual(['applied']);
      expect(held.state.holder?.deviceId).toBe('phone-a');
      // An empty batch only asks for the state.
      const empty = await sync(m, [], { ...phone, takeOver: true }, owner);
      expect(empty.results).toEqual([]);
      expect(empty.state.holder?.deviceId).toBe('phone-a');
    });

    it('a team manager may set lineups; an event from one is rejected with orgs.forbidden', async () => {
      const m = await mkMatch();
      await linkManager(m.homeId, m.awayId);
      const ops = [lineup(m), goal(m), clock(), op('finish'), signOff(), lineup(m, 'away')];
      const expected = [
        'applied',
        ...Array.from({ length: 4 }, () => 'rejected orgs.forbidden'),
        'applied',
      ];
      const body = await sync(m, ops, {}, manager);
      expect(outcomes(body)).toEqual(expected);
      expect(body.state).toMatchObject({ holder: null, status: 'SCHEDULED', events: [] });

      // Nor can one take the match from the phone that has it.
      await sync(m, [goal(m)]);
      const mixed = await sync(
        m,
        [goal(m), lineup(m)],
        { deviceId: 'phone-m', takeOver: true },
        manager,
      );
      expect(outcomes(mixed)).toEqual(['rejected orgs.forbidden', 'applied']);
      expect(mixed.state).toMatchObject({ homeScore: 1, holder: { deviceId: 'phone-a' } });
      await send(m, [lineup(m)], {}, fan).expect(403);
    });

    it("a team manager's lineup for a team without a link is rejected with orgs.forbidden", async () => {
      const m = await mkMatch();
      await linkManager(m.homeId);
      const body = await sync(m, [lineup(m, 'away'), lineup(m)], {}, manager);
      expect(outcomes(body)).toEqual(['rejected orgs.forbidden', 'applied']);
      const teams = await db.lineupEntry.findMany({ where: { fixtureId: m.fixtureId } });
      expect(new Set(teams.map((l) => l.teamId))).toEqual(new Set([m.homeId]));
    });

    it('finishing again after a correction takes the match and releases it', async () => {
      const m = await mkMatch();
      const ops = wholeMatch(m);
      await sync(m, ops);
      const fixed = await sync(m, [op('void', { eventOpId: ops[3]?.opId })]);
      expect(fixed.state).toMatchObject({ homeScore: 0, holder: { deviceId: 'phone-a' } });
      const done = await sync(m, [op('finish')]);
      expect(outcomes(done)).toEqual(['applied']);
      expect(done.state).toMatchObject({ status: 'COMPLETED', holder: null });
      expect((await footprint(m)).homeResult).toEqual({ score: 0 });
    });

    it('a sign-off never takes the match: after finishing, another phone signs freely', async () => {
      const m = await mkMatch();
      await sync(m, wholeMatch(m));
      const mine = await sync(m, [signOff('HOME_CAPTAIN', 'H One')]);
      expect(outcomes(mine)).toEqual(['applied']);
      expect(mine.state.holder).toBeNull();
      const theirs = await sync(m, [signOff('AWAY_CAPTAIN', 'A Two')], B, owner);
      expect(outcomes(theirs)).toEqual(['applied']);
      expect(theirs.state.holder).toBeNull();
      expect(theirs.state.signOffs.map((s) => s.name)).toEqual(['H One', 'A Two']);
      // The next phone corrects the match without having to take it over.
      const next = await sync(m, [goal(m)], B, owner);
      expect(next.state.holder?.deviceId).toBe('phone-b');
    });

    it('finish and sign-offs in one batch leave the match free', async () => {
      const m = await mkMatch();
      const body = await sync(m, [...wholeMatch(m), signOff(), signOff('HOME_CAPTAIN')]);
      expect(body.results.every((r) => r.outcome === 'applied')).toBe(true);
      expect(body.state.holder).toBeNull();
      expect(body.state.signOffs).toHaveLength(2);
    });

    it('a sign-off is refused while another phone holds the match, and keeps its own hold', async () => {
      const m = await mkMatch();
      const ops = wholeMatch(m);
      await sync(m, ops);
      // A correction takes the finished match again, also together with a sign-off.
      const held = await sync(m, [signOff(), op('void', { eventOpId: ops[3]?.opId })]);
      expect(outcomes(held)).toEqual(['applied', 'applied']);
      expect(held.state.holder?.deviceId).toBe('phone-a');
      expect(await refused(m, [signOff()], B, owner)).toBe('Scorer Sibanda');
      const own = await sync(m, [signOff()]);
      expect(outcomes(own)).toEqual(['applied']);
      expect(own.state.holder?.deviceId).toBe('phone-a');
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
      expect(body.state).toMatchObject({ status: 'ABANDONED', resultSource: null, holder: null });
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
        holder: null,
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
          expect(body.state).toMatchObject({ status, holder: null });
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
      expect(outcomes(await sync(m, [b], { ...other, takeOver: true }))).toEqual(['held']);
      expect((await getPack(m)).state.holder).toBeNull();
      await setStatus(m, 'SCHEDULED');
      // Now the first to send has the match, and the other asks, as always.
      expect(outcomes(await sync(m, [b], other))).toEqual(['applied']);
      expect(await refused(m, [a])).toBe('Scorer Sibanda');
      const body = await sync(m, [a], { takeOver: true });
      expect(outcomes(body)).toEqual(['applied']);
      expect(body.state.homeScore).toBe(2);
    });

    it('an abandoned match is taken by a phone with actions, not by one with only its end', async () => {
      const m = await mkMatch();
      await setStatus(m, 'ABANDONED');
      const end = [clock(), op('finish')];
      expect((await sync(m, end)).state.holder).toBeNull();
      const { state } = await sync(m, [...end, goal(m)]);
      expect(state.holder?.deviceId).toBe('phone-a');
      expect(await refused(m, end, { deviceId: 'phone-b' })).toBe('Scorer Sibanda');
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
      const late = await sync(m, [goal(m)], { deviceId: 'phone-b' }, owner);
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
      const other = { deviceId: 'phone-b', takeOver: true };
      await sync(m, correction(m, { eventId }), other, owner);
      const body = await sync(m, correction(m, { eventOpId: first.opId }), { takeOver: true });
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
          const other = { deviceId: 'phone-b', takeOver: true };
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
        const taken = { takeOver: true };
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
        signOff('REFEREE', 'x'.repeat(81)),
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
        { takeOver: 'yes' },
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
      const pack = await getPack(m, manager);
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
        holder: null,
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
      expect((await getPack(m)).state).toMatchObject({ ...score, revision: 0, holder: null });
      expect((await sync(m, [])).state).toMatchObject(score);
      expect(await db.matchState.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      // Taking the match saves a state, with the right score even if nothing is applied.
      const held = await sync(m, [goal(m, { type: 'nope' })]);
      expect(held.state).toMatchObject({ ...score, holder: { deviceId: 'phone-a' } });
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
  });
});
