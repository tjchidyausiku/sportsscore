import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { PrismaClient, type FixtureStatus, type Role } from '@ss/db';
import { STANDINGS_QUEUE, standingsJobId, type StandingsJob } from '@ss/jobs';
import type { SportDefinition } from '@ss/sport-engine';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import {
  bearer,
  createAppWithSports,
  registerUser,
  uniqueSlug,
  type RegisteredUser,
} from './helpers';

interface Named {
  id: string;
  name: string;
}
interface FixtureBody {
  id: string;
  divisionId: string;
  home: Named;
  away: Named;
  status: FixtureStatus;
  kickoffAt: string;
  homeResult: Record<string, number> | null;
  awayResult: Record<string, number> | null;
  resultSource: string | null;
}
interface EventBody {
  id: string;
  fixtureId: string;
  seq: number;
  type: string;
  teamId: string;
  playerId: string | null;
  secondaryPlayerId: string | null;
  clockMs: number;
  voided: boolean;
  period: number | null;
  position: string | null;
  clientId: string | null;
}
interface LineupBody {
  fixtureId: string;
  teamId: string;
  entries: {
    playerId: string;
    starter: boolean;
    shirtNumber: number | null;
    position: string | null;
    player: Record<string, unknown>;
  }[];
}
interface StandingsBody {
  tables: unknown;
  computedAt: string | null;
  version: number;
  stale: boolean;
}
interface AdjustmentBody {
  id: string;
  divisionId: string;
  teamId: string;
  column: string;
  delta: number;
  reason: string;
}

/** A sport that exists only in this test: no migration, no API change. */
const tugofwar: SportDefinition = {
  key: 'tugofwar',
  version: 1,
  nameKey: 'sports.tugofwar',
  clock: 'up',
  notify: 'everyScore',
  leaders: [],
  periods: { count: 1, minutes: 10 },
  positions: [{ key: 'anchor', labelKey: 'sports.tugofwar.position.anchor', group: 'anchor' }],
  actions: [
    {
      key: 'pull',
      labelKey: 'sports.tugofwar.action.pull',
      requiresPlayer: true,
      secondary: null,
      effects: { score: 1, player: { pulls: 1 } },
    },
  ],
  sideFields: [],
  allowsDraw: false,
  matchVariables: () => ({}),
  table: {
    columns: [
      { key: 'P', labelKey: 'c.P', kind: 'sum', expr: 'P', format: 'int' },
      { key: 'W', labelKey: 'c.W', kind: 'sum', expr: 'W', format: 'int' },
      { key: 'PTS', labelKey: 'c.PTS', kind: 'sum', expr: 'W*2', format: 'int' },
    ],
    sort: [{ column: 'PTS', dir: 'desc' }, { tieBreaker: 'name' }],
  },
  fantasy: { pointsFor: () => 0 },
};

const PREFIX = 'ss-test';

describe('Lineups, match events, results and the standings queue', () => {
  jest.setTimeout(30000);
  let app: INestApplication;
  let db: PrismaClient;
  let redis: Redis;
  let queue: Queue<StandingsJob>;
  let owner: RegisteredUser;
  let otherOwner: RegisteredUser;
  let orgId: string;
  let otherOrgId: string;
  let seq = 0;
  const members = {} as Record<Role, RegisteredUser>;
  let otherPlayerId: string;
  let otherFixtureId: string;
  let otherDivisionId: string;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const base = () => `/v1/orgs/${orgId}`;
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function newOrg(u: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...as(u))
      .send({ type: 'LEAGUE', name: 'Match Test', slug: uniqueSlug('match'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function post<T>(
    u: RegisteredUser,
    org: string,
    path: string,
    body: object,
    status = 201,
  ): Promise<T> {
    const res = await http()
      .post(`/v1/orgs/${org}${path}`)
      .set(...as(u))
      .send(body)
      .expect(status);
    return res.body as T;
  }

  const mkPlayer = (org = orgId, u = owner, extra: Record<string, unknown> = {}) =>
    post<Named & { id: string }>(u, org, '/players', {
      firstName: 'Tendai',
      lastName: uname('Moyo'),
      gender: 'MALE',
      ...extra,
    }).then((p) => p.id);

  interface Match {
    sport: string;
    competitionId: string;
    seasonId: string;
    divisionId: string;
    homeId: string;
    awayId: string;
    fixtureId: string;
    /** Players: p1, p2 for home; q1, q2 for away. */
    p1: string;
    p2: string;
    q1: string;
    q2: string;
  }

  /** A competition, season, division with two entered teams, one fixture and four players. */
  async function mkMatch(sport = 'football', org = orgId, u = owner): Promise<Match> {
    const competition = await post<Named>(u, org, '/competitions', { name: uname('Cup'), sport });
    const season = await post<Named>(u, org, `/competitions/${competition.id}/seasons`, {
      name: uname('Season'),
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const division = await post<Named>(u, org, `/seasons/${season.id}/divisions`, {
      name: uname('Div'),
    });
    const mkTeam = () =>
      post<Named>(u, org, '/teams', { name: uname('Team'), sport, gender: 'MEN' }).then(
        (t) => t.id,
      );
    const [homeId, awayId] = [await mkTeam(), await mkTeam()] as [string, string];
    await http()
      .put(`/v1/orgs/${org}/divisions/${division.id}/teams`)
      .set(...as(u))
      .send({ teamIds: [homeId, awayId] })
      .expect(200);
    const fixture = await post<FixtureBody>(u, org, `/divisions/${division.id}/fixtures`, {
      round: 1,
      homeTeamId: homeId,
      awayTeamId: awayId,
      kickoffDate: '2027-04-03',
      kickoffTime: '15:00',
    });
    // Entering the teams raised the version: start every test from a clean 0.
    await db.division.update({ where: { id: division.id }, data: { resultsVersion: 0 } });
    await queue.remove(
      standingsJobId({ organisationId: org, divisionId: division.id, version: 1 }),
    );
    return {
      sport,
      competitionId: competition.id,
      seasonId: season.id,
      divisionId: division.id,
      homeId,
      awayId,
      fixtureId: fixture.id,
      p1: await mkPlayer(org, u),
      p2: await mkPlayer(org, u),
      q1: await mkPlayer(org, u),
      q2: await mkPlayer(org, u),
    };
  }

  /** Another fixture between the same two teams in the same division. */
  async function extraFixture(m: Match, round: number): Promise<string> {
    return (
      await post<FixtureBody>(owner, orgId, `/divisions/${m.divisionId}/fixtures`, {
        round,
        homeTeamId: m.homeId,
        awayTeamId: m.awayId,
        kickoffDate: '2027-05-01',
        kickoffTime: '15:00',
      })
    ).id;
  }

  const putLineup = (
    fixtureId: string,
    teamId: string,
    entries: object[],
    u = owner,
    org = orgId,
  ) =>
    http()
      .put(`/v1/orgs/${org}/fixtures/${fixtureId}/lineups/${teamId}`)
      .set(...as(u))
      .send({ entries });

  const link = (u: RegisteredUser, teamId: string, organisationId = orgId) =>
    db.teamAssignment.create({ data: { organisationId, teamId, userId: u.user.id } });

  const logEvent = (fixtureId: string, body: object, u = owner, org = orgId) =>
    http()
      .post(`/v1/orgs/${org}/fixtures/${fixtureId}/events`)
      .set(...as(u))
      .send(body);

  const putResult = (fixtureId: string, body: object, u = owner, org = orgId) =>
    http()
      .put(`/v1/orgs/${org}/fixtures/${fixtureId}/result`)
      .set(...as(u))
      .send(body);

  const fromEvents = (fixtureId: string, u = owner, org = orgId) =>
    http()
      .post(`/v1/orgs/${org}/fixtures/${fixtureId}/result/from-events`)
      .set(...as(u));

  const clearResult = (fixtureId: string, u = owner, org = orgId) =>
    http()
      .delete(`/v1/orgs/${org}/fixtures/${fixtureId}/result`)
      .set(...as(u));

  const standings = (divisionId: string, u = owner, org = orgId) =>
    http()
      .get(`/v1/orgs/${org}/divisions/${divisionId}/standings`)
      .set(...as(u));

  const adjust = (divisionId: string, body: object, u = owner, org = orgId) =>
    http()
      .post(`/v1/orgs/${org}/divisions/${divisionId}/adjustments`)
      .set(...as(u))
      .send(body);

  const goal = (m: Match, side: 'home' | 'away', playerId: string, clockMs: number) =>
    logEvent(m.fixtureId, {
      type: 'goal',
      teamId: side === 'home' ? m.homeId : m.awayId,
      playerId,
      clockMs,
    });

  async function version(divisionId: string): Promise<number> {
    return (await db.division.findUniqueOrThrow({ where: { id: divisionId } })).resultsVersion;
  }

  const jobFor = (divisionId: string, v: number) =>
    queue.getJob(standingsJobId({ organisationId: orgId, divisionId, version: v }));

  async function auditRows(action: string, entityId: string) {
    return db.auditLog.findMany({ where: { organisationId: orgId, action, entityId } });
  }

  async function lineupFootball(m: Match): Promise<void> {
    await putLineup(m.fixtureId, m.homeId, [
      { playerId: m.p1, starter: true, position: 'FWD' },
      { playerId: m.p2, starter: false, position: 'MID' },
    ]).expect(200);
    await putLineup(m.fixtureId, m.awayId, [{ playerId: m.q1, starter: true }]).expect(200);
  }

  /** The brief's flow: goal p1 10', substitution p1 -> p2 at 60', goal p2 at 80'. */
  async function eventFlow(m: Match): Promise<EventBody[]> {
    await lineupFootball(m);
    const out: EventBody[] = [];
    out.push((await goal(m, 'home', m.p1, 600000).expect(201)).body as EventBody);
    out.push(
      (
        await logEvent(m.fixtureId, {
          type: 'substitution',
          teamId: m.homeId,
          playerId: m.p1,
          secondaryPlayerId: m.p2,
          clockMs: 3600000,
        }).expect(201)
      ).body as EventBody,
    );
    out.push((await goal(m, 'home', m.p2, 4800000).expect(201)).body as EventBody);
    return out;
  }

  beforeAll(async () => {
    const config = loadConfig();
    expect(config.QUEUE_PREFIX).toBe(PREFIX);
    app = await createApp(config);
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue<StandingsJob>(STANDINGS_QUEUE, { connection: redis, prefix: PREFIX });
    await queue.obliterate({ force: true });
    owner = await registerUser(app);
    otherOwner = await registerUser(app);
    orgId = await newOrg(owner);
    otherOrgId = await newOrg(otherOwner);
    for (const role of ['LEAGUE_ADMIN', 'TEAM_MANAGER', 'SCORER', 'REFEREE', 'FAN'] as const) {
      const u = await registerUser(app);
      await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
      members[role] = u;
    }
    otherPlayerId = await mkPlayer(otherOrgId, otherOwner);
    const other = await mkMatch('football', otherOrgId, otherOwner);
    otherFixtureId = other.fixtureId;
    otherDivisionId = other.divisionId;
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    redis.disconnect();
    await db.$disconnect();
    await app.close();
  });

  // ------------------------------------------------------------------ results

  describe('manual results and the queue', () => {
    it('saves a football result, bumps the version and queues a standings job', async () => {
      const m = await mkMatch();
      expect(await version(m.divisionId)).toBe(0);
      const res = await putResult(m.fixtureId, { home: { score: 2 }, away: { score: 0 } }).expect(
        200,
      );
      const body = res.body as FixtureBody;
      expect(body.status).toBe('COMPLETED');
      expect(body.resultSource).toBe('MANUAL');
      expect(body.homeResult).toEqual({ score: 2 });
      expect(body.awayResult).toEqual({ score: 0 });
      const row = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(row.resultEnteredAt).not.toBeNull();

      expect(await version(m.divisionId)).toBe(1);
      const jobId = `standings-${m.divisionId}-1`;
      expect(jobId).not.toContain(':');
      const job = await queue.getJob(jobId);
      expect(job?.data).toEqual({ organisationId: orgId, divisionId: m.divisionId, version: 1 });
      expect(job?.opts.attempts).toBe(3);
      expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 1000 });
      expect(job?.opts.removeOnComplete).toBe(true);
      expect(job?.opts.removeOnFail).toBe(true);

      const s = (await standings(m.divisionId).expect(200)).body as StandingsBody;
      expect(s).toEqual({ tables: null, computedAt: null, version: 1, stale: true });
    });

    it('bumps once per change and keeps the versions distinct and consecutive', async () => {
      const m = await mkMatch();
      const second = await extraFixture(m, 2);
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 1 } }).expect(200);
      await putResult(second, { home: { score: 3 }, away: { score: 1 } }).expect(200);
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 2 } }).expect(200);
      expect(await version(m.divisionId)).toBe(3);
      for (const v of [1, 2, 3]) expect(await jobFor(m.divisionId, v)).toBeTruthy();
    });

    it('serialises concurrent results in one division: no lost versions', async () => {
      const m = await mkMatch();
      const ids = [m.fixtureId];
      for (let r = 2; r <= 6; r++) ids.push(await extraFixture(m, r));
      const results = await Promise.all(
        ids.map((id) => putResult(id, { home: { score: 1 }, away: { score: 0 } })),
      );
      expect(results.map((r) => r.status)).toEqual(ids.map(() => 200));
      expect(await version(m.divisionId)).toBe(6);
      for (let v = 1; v <= 6; v++) expect(await jobFor(m.divisionId, v)).toBeTruthy();
    });

    it('refuses a draw where the sport has none, and saves nothing', async () => {
      const m = await mkMatch('basketball');
      const res = await putResult(m.fixtureId, { home: { score: 80 }, away: { score: 80 } }).expect(
        400,
      );
      expect(res.body).toMatchObject({ message: 'results.drawNotAllowed' });
      const row = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(row.status).toBe('SCHEDULED');
      expect(row.homeResult).toBeNull();
      expect(await version(m.divisionId)).toBe(0);
      await putResult(m.fixtureId, { home: { score: 81 }, away: { score: 80 } }).expect(200);
    });

    it('accepts a draw in football', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 1 } }).expect(200);
    });

    it('takes the side fields of the sport (rugby tries)', async () => {
      const m = await mkMatch('rugby');
      await putResult(m.fixtureId, {
        home: { score: 12, tries: 2 },
        away: { score: 7, tries: 1 },
      }).expect(200);
      const bad = await putResult(m.fixtureId, {
        home: { score: 12, goals: 2 },
        away: { score: 7, tries: 1 },
      }).expect(400);
      expect(bad.body).toMatchObject({ message: 'results.invalid' });
    });

    it.each([
      ['a negative score', { home: { score: -1 }, away: { score: 0 } }],
      ['a fractional score', { home: { score: 1.5 }, away: { score: 0 } }],
      ['a score above 99999', { home: { score: 100000 }, away: { score: 0 } }],
      ['a string score', { home: { score: '2' }, away: { score: 0 } }],
      ['an unknown field', { home: { score: 1, tries: 1 }, away: { score: 0 } }],
      ['a prototype key', { home: { score: 1, constructor: 1 }, away: { score: 0 } }],
      ['a missing side', { home: { score: 1 } }],
      ['a null side', { home: null, away: { score: 0 } }],
      ['an array side', { home: [1], away: { score: 0 } }],
      ['a missing score', { home: {}, away: { score: 0 } }],
    ])('answers %s with 400 results.invalid', async (_name, body) => {
      const m = await mkMatch();
      const res = await putResult(m.fixtureId, body).expect(400);
      expect(res.body).toMatchObject({ message: 'results.invalid' });
      expect(await version(m.divisionId)).toBe(0);
    });

    it('accepts the largest allowed score, 99999', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 99999 }, away: { score: 0 } }).expect(200);
    });

    it('refuses results on POSTPONED and CANCELLED fixtures (409), and allows ABANDONED', async () => {
      for (const status of ['POSTPONED', 'CANCELLED'] as const) {
        const m = await mkMatch();
        await http()
          .patch(`${base()}/fixtures/${m.fixtureId}`)
          .set(...as(owner))
          .send({ status })
          .expect(200);
        const res = await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(
          409,
        );
        expect(res.body).toMatchObject({ message: 'fixtures.notPlayable' });
        expect(await version(m.divisionId)).toBe(0);
        const ev = await fromEvents(m.fixtureId).expect(409);
        expect(ev.body).toMatchObject({ message: 'fixtures.notPlayable' });
      }
      const m = await mkMatch();
      await http()
        .patch(`${base()}/fixtures/${m.fixtureId}`)
        .set(...as(owner))
        .send({ status: 'ABANDONED' })
        .expect(200);
      const res = await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(
        200,
      );
      expect((res.body as FixtureBody).status).toBe('COMPLETED');
    });

    it('corrects a completed result and bumps again', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      const res = await putResult(m.fixtureId, { home: { score: 0 }, away: { score: 4 } }).expect(
        200,
      );
      expect((res.body as FixtureBody).awayResult).toEqual({ score: 4 });
      expect(await version(m.divisionId)).toBe(2);
    });

    it('answers 404 for a missing fixture and for another org', async () => {
      const body = { home: { score: 1 }, away: { score: 0 } };
      for (const id of ['clnotarealfixture0000000', 'x', encodeURIComponent("' OR 1=1 --")]) {
        const res = await putResult(id, body).expect(404);
        expect(res.body).toMatchObject({ message: 'fixtures.notFound' });
      }
      const res = await putResult(otherFixtureId, body).expect(404);
      expect(res.body).toMatchObject({ message: 'fixtures.notFound' });
      expect(await version(otherDivisionId)).toBe(0);
    });

    it('writes one audit row per result change, in the same transaction', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      await putResult(m.fixtureId, { home: { score: 5 }, away: { score: 0 } }).expect(200);
      expect(await auditRows('result.set', m.fixtureId)).toHaveLength(2);
      await putResult(m.fixtureId, { home: { score: -5 }, away: { score: 0 } }).expect(400);
      expect(await auditRows('result.set', m.fixtureId)).toHaveLength(2);
    });

    it('records the previous and new side results in the audit data', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      await putResult(m.fixtureId, { home: { score: 5 }, away: { score: 2 } }).expect(200);
      const rows = (await auditRows('result.set', m.fixtureId)).sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
      expect(rows.map((r) => r.data)).toEqual([
        expect.objectContaining({
          previous: null,
          next: { home: { score: 1 }, away: { score: 0 } },
        }),
        expect.objectContaining({
          previous: { home: { score: 1 }, away: { score: 0 } },
          next: { home: { score: 5 }, away: { score: 2 } },
        }),
      ]);
    });
  });

  // ----------------------------------------------------------------- clearing

  describe('clearing a result', () => {
    it('returns the fixture to SCHEDULED, keeps events and lineups, bumps and queues', async () => {
      const m = await mkMatch();
      await eventFlow(m);
      await fromEvents(m.fixtureId).expect(200);
      expect(await db.playerMatchStat.count({ where: { fixtureId: m.fixtureId } })).toBeGreaterThan(
        0,
      );
      const before = await version(m.divisionId);
      const res = await clearResult(m.fixtureId).expect(200);
      const body = res.body as FixtureBody;
      expect(body.status).toBe('SCHEDULED');
      expect(body.homeResult).toBeNull();
      expect(body.awayResult).toBeNull();
      expect(body.resultSource).toBeNull();
      const row = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(row.resultEnteredAt).toBeNull();
      expect(await db.playerMatchStat.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(3);
      expect(await db.lineupEntry.count({ where: { fixtureId: m.fixtureId } })).toBe(3);
      expect(await version(m.divisionId)).toBe(before + 1);
      expect(await jobFor(m.divisionId, before + 1)).toBeTruthy();
      expect(await auditRows('result.clear', m.fixtureId)).toHaveLength(1);
    });

    it('records the removed result in the audit data', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 3 }, away: { score: 1 } }).expect(200);
      await clearResult(m.fixtureId).expect(200);
      const [row] = await auditRows('result.clear', m.fixtureId);
      expect(row?.data).toMatchObject({
        previous: { home: { score: 3 }, away: { score: 1 } },
        next: null,
      });
    });

    it('answers 409 results.notEntered when there is no result, and changes nothing', async () => {
      const m = await mkMatch();
      const res = await clearResult(m.fixtureId).expect(409);
      expect(res.body).toMatchObject({ message: 'results.notEntered' });
      expect(await version(m.divisionId)).toBe(0);
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      await clearResult(m.fixtureId).expect(200);
      await clearResult(m.fixtureId).expect(409);
      expect(await version(m.divisionId)).toBe(2);
    });

    it('answers 404 for a fixture of another org', async () => {
      await clearResult(otherFixtureId).expect(404);
    });
  });

  // ------------------------------------------------------------------- events

  describe('lineups', () => {
    it('replaces a team lineup, reads it back and never shows dates of birth', async () => {
      const m = await mkMatch();
      const born = await mkPlayer(orgId, owner, { dateOfBirth: '2001-02-03' });
      const put = await putLineup(m.fixtureId, m.homeId, [
        { playerId: m.p1, starter: true, shirtNumber: 9, position: 'FWD' },
        { playerId: born, starter: false },
      ]).expect(200);
      const get = await http()
        .get(`${base()}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
        .set(...as(members.FAN))
        .expect(200);
      for (const res of [put, get]) {
        expect(JSON.stringify(res.body)).not.toMatch(/dateOfBirth|2001-02-03/);
        const b = res.body as LineupBody;
        expect(b.fixtureId).toBe(m.fixtureId);
        expect(b.teamId).toBe(m.homeId);
        expect(b.entries.map((e) => e.playerId).sort()).toEqual([m.p1, born].sort());
        const first = b.entries.find((e) => e.playerId === m.p1);
        expect(first).toMatchObject({ starter: true, shirtNumber: 9, position: 'FWD' });
      }
      // A second PUT replaces the first.
      await putLineup(m.fixtureId, m.homeId, [{ playerId: m.p2, starter: true }]).expect(200);
      const again = (
        await http()
          .get(`${base()}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
          .set(...as(owner))
          .expect(200)
      ).body as LineupBody;
      expect(again.entries.map((e) => e.playerId)).toEqual([m.p2]);
      expect(await auditRows('lineup.replace', m.fixtureId)).toHaveLength(2);
      // An empty lineup clears it.
      await putLineup(m.fixtureId, m.homeId, []).expect(200);
    });

    it('accepts 60 entries and refuses 61', async () => {
      const m = await mkMatch();
      const ids: string[] = [];
      for (let i = 0; i < 61; i++) {
        const p = await db.player.create({
          data: {
            organisationId: orgId,
            firstName: 'Bulk',
            lastName: `P${i}-${Date.now()}`,
            gender: 'MALE',
          },
        });
        ids.push(p.id);
      }
      const entries = (n: number) =>
        ids.slice(0, n).map((playerId) => ({ playerId, starter: false }));
      await putLineup(m.fixtureId, m.homeId, entries(60)).expect(200);
      await putLineup(m.fixtureId, m.homeId, entries(61)).expect(400);
      expect(await db.lineupEntry.count({ where: { fixtureId: m.fixtureId } })).toBe(60);
    });

    it('refuses a team that is not in the fixture, unknown positions and duplicates', async () => {
      const m = await mkMatch();
      const stranger = await post<Named>(owner, orgId, '/teams', {
        name: uname('Stranger'),
        sport: 'football',
        gender: 'MEN',
      });
      let res = await putLineup(m.fixtureId, stranger.id, [
        { playerId: m.p1, starter: true },
      ]).expect(400);
      expect(res.body).toMatchObject({ message: 'fixtures.teamNotInFixture' });
      res = await putLineup(m.fixtureId, "' OR 1=1 --", []).expect(400);
      expect(res.body).toMatchObject({ message: 'fixtures.teamNotInFixture' });

      res = await putLineup(m.fixtureId, m.homeId, [
        { playerId: m.p1, starter: true, position: 'WING' },
      ]).expect(400);
      expect(res.body).toMatchObject({ message: 'players.invalidPosition' });

      res = await putLineup(m.fixtureId, m.homeId, [
        { playerId: m.p1, starter: true },
        { playerId: m.p1, starter: false },
      ]).expect(400);
      expect(res.body).toMatchObject({ message: 'results.duplicatePlayer' });

      await putLineup(m.fixtureId, m.homeId, [{ playerId: m.p1, starter: true }]).expect(200);
      res = await putLineup(m.fixtureId, m.awayId, [{ playerId: m.p1, starter: true }]).expect(400);
      expect(res.body).toMatchObject({ message: 'results.duplicatePlayer' });
      // The same player may be re-submitted for the same team.
      await putLineup(m.fixtureId, m.homeId, [{ playerId: m.p1, starter: false }]).expect(200);
    });

    it('answers 404 for players of another org and for fixtures of another org', async () => {
      const m = await mkMatch();
      const res = await putLineup(m.fixtureId, m.homeId, [
        { playerId: otherPlayerId, starter: true },
      ]).expect(404);
      expect(res.body).toMatchObject({ message: 'players.notFound' });
      await putLineup(m.fixtureId, m.homeId, [{ playerId: 'x', starter: true }]).expect(404);
      const foreign = await putLineup(otherFixtureId, m.homeId, []).expect(404);
      expect(foreign.body).toMatchObject({ message: 'fixtures.notFound' });
      await http()
        .get(`${base()}/fixtures/${otherFixtureId}/lineups/${m.homeId}`)
        .set(...as(owner))
        .expect(404);
      expect(await db.lineupEntry.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('answers 400 to malformed bodies without a 500', async () => {
      const m = await mkMatch();
      for (const body of [
        {},
        { entries: 'x' },
        { entries: [{ starter: true }] },
        { entries: [{ playerId: m.p1 }] },
        { entries: [{ playerId: m.p1, starter: true, shirtNumber: -1 }] },
        { entries: [{ playerId: m.p1, starter: true, extra: 1 }] },
        { entries: [], extra: 1 },
        { constructor: 1 },
      ]) {
        const res = await http()
          .put(`${base()}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
          .set(...as(owner))
          .send(body);
        expect(res.status).toBe(400);
      }
    });

    it('never answers 500 to prototype keys (class-transformer skips them)', async () => {
      const m = await mkMatch();
      for (const body of [
        { entries: [], constructor: 1 },
        { entries: [{ playerId: m.p1, starter: true, constructor: 1 }] },
        JSON.parse('{"entries":[{"playerId":"x","starter":true,"__proto__":{"a":1}}]}'),
      ]) {
        const res = await http()
          .put(`${base()}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
          .set(...as(owner))
          .send(body);
        expect(res.status).toBeLessThan(500);
      }
    });

    it('is open to admins, team managers and scorers, and readable by any member', async () => {
      const m = await mkMatch();
      const entry = [{ playerId: m.p1, starter: true }];
      await link(members.TEAM_MANAGER, m.homeId);
      for (const role of ['LEAGUE_ADMIN', 'TEAM_MANAGER', 'SCORER'] as const) {
        await putLineup(m.fixtureId, m.homeId, entry, members[role]).expect(200);
      }
      for (const role of ['REFEREE', 'FAN'] as const) {
        await putLineup(m.fixtureId, m.homeId, entry, members[role]).expect(403);
      }
      for (const role of ['FAN', 'REFEREE', 'TEAM_MANAGER'] as const) {
        await http()
          .get(`${base()}/fixtures/${m.fixtureId}/lineups/${m.homeId}`)
          .set(...as(members[role]))
          .expect(200);
      }
    });
  });

  describe('team limits', () => {
    /** Someone new who holds `roles`, linked to `teamIds`. */
    async function member(roles: Role[], teamIds: string[] = []): Promise<RegisteredUser> {
      const u = await registerUser(app);
      for (const role of roles) {
        await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
      }
      for (const teamId of teamIds) await link(u, teamId);
      return u;
    }

    const putSquad = (m: Match, teamId: string, playerId: string, u: RegisteredUser) =>
      http()
        .put(`${base()}/seasons/${m.seasonId}/teams/${teamId}/squad`)
        .set(...as(u))
        .send({ members: [{ playerId }] });

    const FORBIDDEN = { message: 'orgs.forbidden' };

    it('a team manager sets the lineup of a linked team and gets 403 orgs.forbidden for any other', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_MANAGER'], [m.homeId]);
      await putLineup(m.fixtureId, m.homeId, [{ playerId: m.p1, starter: true }], u).expect(200);
      const res = await putLineup(
        m.fixtureId,
        m.awayId,
        [{ playerId: m.q1, starter: true }],
        u,
      ).expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await db.lineupEntry.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
    });

    it('a team manager sets the squad of a linked team and gets 403 orgs.forbidden for any other', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_MANAGER'], [m.homeId]);
      await putSquad(m, m.homeId, m.p1, u).expect(200);
      const res = await putSquad(m, m.awayId, m.q1, u).expect(403);
      expect(res.body).toEqual(FORBIDDEN);
      expect(await db.squadMember.count({ where: { teamId: m.awayId } })).toBe(0);
    });

    it('a team manager without a link can change no team', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_MANAGER']);
      for (const teamId of [m.homeId, m.awayId]) {
        await putLineup(m.fixtureId, teamId, [], u).expect(403);
        await putSquad(m, teamId, m.p1, u).expect(403);
      }
    });

    it('a link that is removed counts at once', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_MANAGER'], [m.homeId]);
      await putLineup(m.fixtureId, m.homeId, [], u).expect(200);
      await http()
        .put(`${base()}/members/${u.user.id}/teams`)
        .set(...as(owner))
        .send({ teamIds: [] })
        .expect(200);
      await putLineup(m.fixtureId, m.homeId, [], u).expect(403);
      await putSquad(m, m.homeId, m.p1, u).expect(403);
    });

    it('a link that is removed while the change waits for the match counts too', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_MANAGER'], [m.homeId]);
      let waiting: Promise<request.Response> | undefined;
      await db.$transaction(async (tx) => {
        await tx.fixture.update({ where: { id: m.fixtureId }, data: { updatedAt: new Date() } });
        waiting = putLineup(m.fixtureId, m.homeId, [], u).then((r) => r);
        await sleep(500);
        await tx.teamAssignment.deleteMany({ where: { userId: u.user.id } });
      });
      expect((await waiting)?.status).toBe(403);
    });

    it('an admin and a scorer act for every team', async () => {
      const m = await mkMatch();
      const linkedScorer = await member(['TEAM_MANAGER', 'SCORER'], [m.homeId]);
      for (const u of [owner, members.LEAGUE_ADMIN, members.SCORER, linkedScorer]) {
        for (const [teamId, playerId] of [
          [m.homeId, m.p1],
          [m.awayId, m.q1],
        ] as const) {
          await putLineup(m.fixtureId, teamId, [{ playerId, starter: true }], u).expect(200);
          await putSquad(m, teamId, playerId, u).expect(200);
        }
      }
    });

    it('a team scorer edits no lineup, squad or event on the web, and opens linked matches to score', async () => {
      const m = await mkMatch();
      const u = await member(['TEAM_SCORER'], [m.homeId]);
      await putLineup(m.fixtureId, m.homeId, [], u).expect(403);
      await putSquad(m, m.homeId, m.p1, u).expect(403);
      await logEvent(
        m.fixtureId,
        { type: 'goal', teamId: m.homeId, playerId: m.p1, clockMs: 1 },
        u,
      ).expect(403);
      await http()
        .get(`${base()}/scoring/fixtures/${m.fixtureId}`)
        .set(...as(u))
        .expect(200);
    });

    it('a team scorer reads no date of birth', async () => {
      const m = await mkMatch();
      const DOB = '2012-02-29';
      const lastName = uname('Child');
      const child = await mkPlayer(orgId, owner, { dateOfBirth: DOB, lastName });
      await putSquad(m, m.homeId, child, owner).expect(200);
      const lineup = [{ playerId: child, starter: true }];
      await putLineup(m.fixtureId, m.homeId, lineup).expect(200);
      const u = await member(['TEAM_SCORER'], [m.homeId]);
      const paths = [
        `/players/${child}`,
        `/players?q=${encodeURIComponent(lastName)}`,
        `/seasons/${m.seasonId}/teams/${m.homeId}/squad`,
        `/fixtures/${m.fixtureId}/lineups/${m.homeId}`,
      ];
      for (const path of paths) {
        const res = await http()
          .get(`${base()}${path}`)
          .set(...as(u))
          .expect(200);
        expect(res.text).toContain(child);
        expect(res.text).not.toContain(DOB);
      }
      const seen = await http()
        .get(`${base()}/players/${child}`)
        .set(...as(owner))
        .expect(200);
      expect(seen.text).toContain(DOB);
    });
  });

  describe('logging events', () => {
    it('numbers events from 1, sets SCHEDULED fixtures LIVE and lists them in order', async () => {
      const m = await mkMatch();
      await lineupFootball(m);
      const first = (await goal(m, 'home', m.p1, 600000).expect(201)).body as EventBody;
      expect(first).toMatchObject({
        seq: 1,
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        secondaryPlayerId: null,
        clockMs: 600000,
        voided: false,
      });
      const fixture = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(fixture.status).toBe('LIVE');
      const second = (await goal(m, 'away', m.q1, 700000).expect(201)).body as EventBody;
      expect(second.seq).toBe(2);
      const list = (
        await http()
          .get(`${base()}/fixtures/${m.fixtureId}/events`)
          .set(...as(members.FAN))
          .expect(200)
      ).body as EventBody[];
      expect(list.map((e) => e.seq)).toEqual([1, 2]);
      expect(await auditRows('event.create', first.id)).toHaveLength(1);
      // Logging an event is not a result change.
      expect(await version(m.divisionId)).toBe(0);
    });

    it('gives concurrent posts distinct, consecutive seq values', async () => {
      const m = await mkMatch();
      const res = await Promise.all(
        Array.from({ length: 10 }, (_, i) => goal(m, 'home', m.p1, 1000 * (i + 1))),
      );
      expect(res.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 201));
      const seqs = res.map((r) => (r.body as EventBody).seq).sort((a, b) => a - b);
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it('refuses an unknown type, including prototype names (400 results.unknownAction)', async () => {
      const m = await mkMatch();
      for (const type of ['constructor', '__proto__', 'toString', 'nope', 'GOAL']) {
        const res = await logEvent(m.fixtureId, {
          type,
          teamId: m.homeId,
          playerId: m.p1,
          clockMs: 1,
        }).expect(400);
        expect(res.body).toMatchObject({ message: 'results.unknownAction' });
      }
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('refuses a team that is not in the fixture (400 fixtures.teamNotInFixture)', async () => {
      const m = await mkMatch();
      const other = await mkMatch();
      for (const teamId of [other.homeId, 'x']) {
        const res = await logEvent(m.fixtureId, {
          type: 'goal',
          teamId,
          playerId: m.p1,
          clockMs: 1,
        }).expect(400);
        expect(res.body).toMatchObject({ message: 'fixtures.teamNotInFixture' });
      }
    });

    it('requires the player, and the incoming player of a substitution', async () => {
      const m = await mkMatch();
      let res = await logEvent(m.fixtureId, { type: 'goal', teamId: m.homeId, clockMs: 1 }).expect(
        400,
      );
      expect(res.body).toMatchObject({ message: 'results.playerRequired' });
      res = await logEvent(m.fixtureId, {
        type: 'substitution',
        teamId: m.homeId,
        playerId: m.p1,
        clockMs: 1,
      }).expect(400);
      expect(res.body).toMatchObject({ message: 'results.playerRequired' });
      res = await logEvent(m.fixtureId, {
        type: 'substitution',
        teamId: m.homeId,
        secondaryPlayerId: m.p2,
        clockMs: 1,
      }).expect(400);
      expect(res.body).toMatchObject({ message: 'results.playerRequired' });
    });

    it('treats a null playerId or secondaryPlayerId as "none", not as a missing player', async () => {
      const m = await mkMatch();
      await lineupFootball(m);
      const ok = await logEvent(m.fixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        secondaryPlayerId: null,
        clockMs: 1,
      }).expect(201);
      expect(ok.body).toMatchObject({ playerId: m.p1, secondaryPlayerId: null });
      let res = await logEvent(m.fixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: null,
        clockMs: 2,
      }).expect(400);
      expect(res.body).toMatchObject({ message: 'results.playerRequired' });
      res = await logEvent(m.fixtureId, {
        type: 'substitution',
        teamId: m.homeId,
        playerId: m.p1,
        secondaryPlayerId: null,
        clockMs: 3,
      }).expect(400);
      expect(res.body).toMatchObject({ message: 'results.playerRequired' });
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
    });

    it('answers 404 players.notFound for players of another org, in either slot', async () => {
      const m = await mkMatch();
      let res = await logEvent(m.fixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: otherPlayerId,
        clockMs: 1,
      }).expect(404);
      expect(res.body).toMatchObject({ message: 'players.notFound' });
      res = await logEvent(m.fixtureId, {
        type: 'substitution',
        teamId: m.homeId,
        playerId: m.p1,
        secondaryPlayerId: otherPlayerId,
        clockMs: 1,
      }).expect(404);
      expect(res.body).toMatchObject({ message: 'players.notFound' });
      await logEvent(m.fixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: 'nope',
        clockMs: 1,
      }).expect(404);
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect((await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } })).status).toBe(
        'SCHEDULED',
      );
    });

    it('checks clockMs as an integer from 0 to 86400000', async () => {
      const m = await mkMatch();
      for (const clockMs of [0, 86400000]) {
        await logEvent(m.fixtureId, {
          type: 'goal',
          teamId: m.homeId,
          playerId: m.p1,
          clockMs,
        }).expect(201);
      }
      for (const clockMs of [-1, 86400001, 1.5, '1', null, undefined]) {
        const res = await logEvent(m.fixtureId, {
          type: 'goal',
          teamId: m.homeId,
          playerId: m.p1,
          clockMs,
        });
        expect(res.status).toBe(400);
      }
    });

    it('never answers 500 to bodies with prototype keys', async () => {
      const m = await mkMatch();
      const good = { type: 'goal', teamId: m.homeId, playerId: m.p1, clockMs: 1 };
      expect((await logEvent(m.fixtureId, { constructor: 1 })).status).toBe(400);
      expect((await logEvent(m.fixtureId, { ...good, toString: 1 })).status).toBeLessThan(500);
      // class-transformer skips a "constructor" key, so the rest is judged on its own.
      expect((await logEvent(m.fixtureId, { ...good, constructor: 1 })).status).toBeLessThan(500);
      const adj = { teamId: m.homeId, column: 'PTS', delta: 1, reason: 'x' };
      expect((await adjust(m.divisionId, { constructor: 1 })).status).toBe(400);
      expect((await adjust(m.divisionId, { ...adj, constructor: 1 })).status).toBeLessThan(500);
      for (const body of [
        { constructor: 1 },
        { home: { score: 1 }, away: { score: 0 }, constructor: 1 },
      ]) {
        expect((await putResult(m.fixtureId, body)).status).toBe(400);
      }
    });

    it('refuses events on POSTPONED and CANCELLED fixtures, allows ABANDONED', async () => {
      for (const status of ['POSTPONED', 'CANCELLED'] as const) {
        const m = await mkMatch();
        await http()
          .patch(`${base()}/fixtures/${m.fixtureId}`)
          .set(...as(owner))
          .send({ status })
          .expect(200);
        const res = await goal(m, 'home', m.p1, 1).expect(409);
        expect(res.body).toMatchObject({ message: 'fixtures.notPlayable' });
      }
      const m = await mkMatch();
      await http()
        .patch(`${base()}/fixtures/${m.fixtureId}`)
        .set(...as(owner))
        .send({ status: 'ABANDONED' })
        .expect(200);
      await goal(m, 'home', m.p1, 1).expect(201);
      expect((await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } })).status).toBe(
        'ABANDONED',
      );
    });

    it('allows events and voids after COMPLETED without changing status or result', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 2 }, away: { score: 1 } }).expect(200);
      const ev = (await goal(m, 'home', m.p1, 5000).expect(201)).body as EventBody;
      await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${ev.id}/void`)
        .set(...as(owner))
        .expect(200);
      const row = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(row.status).toBe('COMPLETED');
      expect(row.homeResult).toEqual({ score: 2 });
      expect(await version(m.divisionId)).toBe(1);
    });

    it('answers 404 for another org fixture and 403 for readers', async () => {
      const m = await mkMatch();
      await logEvent(otherFixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        clockMs: 1,
      }).expect(404);
      for (const role of ['TEAM_MANAGER', 'REFEREE', 'FAN'] as const) {
        await logEvent(
          m.fixtureId,
          { type: 'goal', teamId: m.homeId, playerId: m.p1, clockMs: 1 },
          members[role],
        ).expect(403);
      }
      await logEvent(
        m.fixtureId,
        { type: 'goal', teamId: m.homeId, playerId: m.p1, clockMs: 1 },
        members.SCORER,
      ).expect(201);
      await http()
        .get(`${base()}/fixtures/${otherFixtureId}/events`)
        .set(...as(owner))
        .expect(404);
    });
  });

  describe('voiding events', () => {
    it('is idempotent, audited once, and listed with a voided flag', async () => {
      const m = await mkMatch();
      const ev = (await goal(m, 'home', m.p1, 1000).expect(201)).body as EventBody;
      const keep = (await goal(m, 'home', m.p1, 2000).expect(201)).body as EventBody;
      const void1 = await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${ev.id}/void`)
        .set(...as(owner))
        .expect(200);
      expect((void1.body as EventBody).voided).toBe(true);
      await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${ev.id}/void`)
        .set(...as(owner))
        .expect(200);
      expect(await auditRows('event.void', ev.id)).toHaveLength(1);
      const list = (
        await http()
          .get(`${base()}/fixtures/${m.fixtureId}/events`)
          .set(...as(owner))
          .expect(200)
      ).body as EventBody[];
      expect(list.map((e) => [e.id, e.voided])).toEqual([
        [ev.id, true],
        [keep.id, false],
      ]);
    });

    it('answers 404 results.eventNotFound for a missing event or one on another fixture', async () => {
      const m = await mkMatch();
      const n = await mkMatch();
      const ev = (await goal(n, 'home', n.p1, 1000).expect(201)).body as EventBody;
      for (const id of [ev.id, 'clnotarealevent000000000', 'x']) {
        const res = await http()
          .post(`${base()}/fixtures/${m.fixtureId}/events/${id}/void`)
          .set(...as(owner))
          .expect(404);
        expect(res.body).toMatchObject({ message: 'results.eventNotFound' });
      }
      expect((await db.matchEvent.findUniqueOrThrow({ where: { id: ev.id } })).voidedAt).toBeNull();
      const foreign = await http()
        .post(`${base()}/fixtures/${otherFixtureId}/events/${ev.id}/void`)
        .set(...as(owner))
        .expect(404);
      expect(foreign.body).toMatchObject({ message: 'fixtures.notFound' });
    });

    it('is refused on POSTPONED fixtures and for readers', async () => {
      const m = await mkMatch();
      const ev = (await goal(m, 'home', m.p1, 1000).expect(201)).body as EventBody;
      await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${ev.id}/void`)
        .set(...as(members.FAN))
        .expect(403);
      await db.fixture.update({ where: { id: m.fixtureId }, data: { status: 'POSTPONED' } });
      const res = await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${ev.id}/void`)
        .set(...as(owner))
        .expect(409);
      expect(res.body).toMatchObject({ message: 'fixtures.notPlayable' });
    });
  });

  // -------------------------------------------------------------- from events

  describe('results from events', () => {
    it('reduces lineups and events into a result and player stats', async () => {
      const m = await mkMatch();
      await eventFlow(m);
      const res = await fromEvents(m.fixtureId).expect(200);
      const body = res.body as FixtureBody;
      expect(body.status).toBe('COMPLETED');
      expect(body.resultSource).toBe('EVENTS');
      expect(body.homeResult).toMatchObject({ score: 2 });
      expect(body.awayResult).toMatchObject({ score: 0 });
      const stats = await db.playerMatchStat.findMany({ where: { fixtureId: m.fixtureId } });
      const byPlayer = new Map(stats.map((s) => [s.playerId, s]));
      expect(byPlayer.get(m.p1)?.minutesPlayed).toBe(60);
      expect(byPlayer.get(m.p2)?.minutesPlayed).toBe(30);
      expect(byPlayer.get(m.q1)?.minutesPlayed).toBe(90);
      expect(byPlayer.get(m.p1)).toMatchObject({ teamId: m.homeId, position: 'FWD' });
      expect(byPlayer.get(m.p1)?.stats).toMatchObject({ goals: 1 });
      expect(await version(m.divisionId)).toBe(1);
      expect(await jobFor(m.divisionId, 1)).toBeTruthy();
      expect(await auditRows('result.fromEvents', m.fixtureId)).toHaveLength(1);
      const [row] = await auditRows('result.fromEvents', m.fixtureId);
      expect(row?.data).toMatchObject({
        previous: null,
        next: { home: { score: 2 }, away: { score: 0 } },
      });
    });

    it('re-finalising after voiding the second goal gives score 1 and a new version', async () => {
      const m = await mkMatch();
      const events = await eventFlow(m);
      await fromEvents(m.fixtureId).expect(200);
      const lastGoal = events[2] as EventBody;
      await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${lastGoal.id}/void`)
        .set(...as(owner))
        .expect(200);
      // Voiding alone does not change the stored result.
      expect(
        (await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } })).homeResult,
      ).toMatchObject({ score: 2 });
      expect(await version(m.divisionId)).toBe(1);
      const res = await fromEvents(m.fixtureId).expect(200);
      expect((res.body as FixtureBody).homeResult).toMatchObject({ score: 1 });
      expect(await version(m.divisionId)).toBe(2);
      expect(await jobFor(m.divisionId, 2)).toBeTruthy();
      const stats = await db.playerMatchStat.findMany({ where: { fixtureId: m.fixtureId } });
      expect(stats).toHaveLength(3);
      expect(stats.find((s) => s.playerId === m.p2)?.stats).not.toMatchObject({ goals: 1 });
    });

    it('applies the draw rule to events too', async () => {
      const m = await mkMatch('basketball');
      const res = await fromEvents(m.fixtureId).expect(400);
      expect(res.body).toMatchObject({ message: 'results.drawNotAllowed' });
      expect(await version(m.divisionId)).toBe(0);
      expect((await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } })).status).toBe(
        'SCHEDULED',
      );
    });

    it('turns engine errors into 400 with the engine key and saves nothing', async () => {
      const m = await mkMatch();
      // p1 scores but is in nobody's lineup.
      await goal(m, 'home', m.p1, 1000).expect(201);
      let res = await fromEvents(m.fixtureId).expect(400);
      expect(res.body).toMatchObject({ message: 'results.playerNotInLineup' });
      expect(await version(m.divisionId)).toBe(0);
      expect(await db.playerMatchStat.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect((await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } })).homeResult).toBe(
        null,
      );

      const n = await mkMatch('netball');
      await putLineup(n.fixtureId, n.homeId, [
        { playerId: n.p1, starter: true, position: 'GK' },
      ]).expect(200);
      await logEvent(n.fixtureId, {
        type: 'goal',
        teamId: n.homeId,
        playerId: n.p1,
        clockMs: 1000,
      }).expect(201);
      res = await fromEvents(n.fixtureId).expect(400);
      expect(res.body).toMatchObject({ message: 'results.positionCannotScore' });
    });

    it('replaces the stats of an earlier from-events and manual entry deletes them', async () => {
      const m = await mkMatch();
      await eventFlow(m);
      await fromEvents(m.fixtureId).expect(200);
      await fromEvents(m.fixtureId).expect(200);
      expect(await db.playerMatchStat.count({ where: { fixtureId: m.fixtureId } })).toBe(3);
      const res = await putResult(m.fixtureId, { home: { score: 3 }, away: { score: 0 } }).expect(
        200,
      );
      expect((res.body as FixtureBody).resultSource).toBe('MANUAL');
      expect(await db.playerMatchStat.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('answers 404 for another org fixture', async () => {
      await fromEvents(otherFixtureId).expect(404);
    });
  });

  // ------------------------------------------------------------ match state

  describe('periods, positions and match state', () => {
    const state = (fixtureId: string) => db.matchState.findUnique({ where: { fixtureId } });
    const signOffs = (fixtureId: string) => db.matchSignOff.count({ where: { fixtureId } });
    const sign = async (fixtureId: string) => {
      await db.matchSignOff.create({
        data: {
          organisationId: orgId,
          fixtureId,
          role: 'REFEREE',
          name: 'R Moyo',
          signedAt: new Date(),
        },
      });
    };
    const voidEvent = (fixtureId: string, eventId: string) =>
      http()
        .post(`${base()}/fixtures/${fixtureId}/events/${eventId}/void`)
        .set(...as(owner));
    const goalAt = (m: Match, extra: object) =>
      logEvent(m.fixtureId, {
        type: 'goal',
        teamId: m.homeId,
        playerId: m.p1,
        clockMs: 1000,
        ...extra,
      });

    it('stores the period and position of an event and shows its client id', async () => {
      const m = await mkMatch();
      const created = (await goalAt(m, { period: 2, position: 'FWD' }).expect(201))
        .body as EventBody;
      expect(created).toMatchObject({ period: 2, position: 'FWD', clientId: null });
      const bare = (await goalAt(m, {}).expect(201)).body as EventBody;
      expect(bare).toMatchObject({ period: null, position: null, clientId: null });
      await goalAt(m, { clientId: 'phone-1' }).expect(400);
    });

    it('period 5 in football is refused with results.invalidPeriod only past extra time', async () => {
      const m = await mkMatch();
      // Football has extra time: 2 periods, then up to 10 more.
      await goalAt(m, { period: 5 }).expect(201);
      await goalAt(m, { period: 12 }).expect(201);
      for (const period of [0, -1, 13, 1000000]) {
        const res = await goalAt(m, { period }).expect(400);
        expect(res.body).toMatchObject({ message: 'results.invalidPeriod' });
      }
      await goalAt(m, { period: 1.5 }).expect(400);
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(2);
    });

    it('an unknown position is refused with players.invalidPosition', async () => {
      const m = await mkMatch();
      for (const position of ['GS', 'constructor', '']) {
        const res = await goalAt(m, { position }).expect(400);
        expect(res.body).toMatchObject({ message: 'players.invalidPosition' });
      }
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });

    it('a position change needs a position, and from-events applies it', async () => {
      const m = await mkMatch('netball');
      await putLineup(m.fixtureId, m.homeId, [
        { playerId: m.p1, starter: true, position: 'WA' },
      ]).expect(200);
      const move = { type: 'positionChange', teamId: m.homeId, playerId: m.p1, clockMs: 1000 };
      const res = await logEvent(m.fixtureId, move).expect(400);
      expect(res.body).toMatchObject({ message: 'results.positionRequired' });
      await logEvent(m.fixtureId, { ...move, position: 'GS' }).expect(201);
      await goalAt(m, { clockMs: 2000 }).expect(201);
      const done = await fromEvents(m.fixtureId).expect(200);
      expect((done.body as FixtureBody).homeResult).toMatchObject({ score: 1 });
    });

    it('from-events uses the periods that were played, then stops and releases the match', async () => {
      const m = await mkMatch();
      await eventFlow(m);
      await db.matchState.update({
        where: { fixtureId: m.fixtureId },
        data: { period: 4, running: true, deviceId: 'device-1', scorerUserId: owner.user.id },
      });
      const before = await state(m.fixtureId);
      await fromEvents(m.fixtureId).expect(200);
      const stats = await db.playerMatchStat.findMany({ where: { fixtureId: m.fixtureId } });
      expect(stats.find((s) => s.playerId === m.q1)?.minutesPlayed).toBe(120);
      expect(await state(m.fixtureId)).toMatchObject({
        period: 4,
        running: false,
        deviceId: null,
        scorerUserId: null,
        homeScore: 2,
        awayScore: 0,
        revision: (before?.revision ?? 0) + 1,
      });
    });

    it('logging raises the revision, and voiding a goal lowers the live score', async () => {
      const m = await mkMatch();
      expect(await state(m.fixtureId)).toBeNull();
      await lineupFootball(m);
      expect(await state(m.fixtureId)).toMatchObject({ revision: 2, period: 0, homeScore: 0 });
      const scored = (await goal(m, 'home', m.p1, 1000).expect(201)).body as EventBody;
      await goal(m, 'away', m.q1, 2000).expect(201);
      expect(await state(m.fixtureId)).toMatchObject({
        revision: 4,
        homeScore: 1,
        awayScore: 1,
        running: false,
        periodEnded: false,
        elapsedMs: 0,
      });
      await voidEvent(m.fixtureId, scored.id).expect(200);
      expect(await state(m.fixtureId)).toMatchObject({ revision: 5, homeScore: 0, awayScore: 1 });
      // Voiding again changes nothing, so it says nothing.
      await voidEvent(m.fixtureId, scored.id).expect(200);
      expect((await state(m.fixtureId))?.revision).toBe(5);
    });

    it('entering and clearing a result by hand, and a status move, raise the revision', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 3 }, away: { score: 0 } }).expect(200);
      // The live score is what the events say.
      expect(await state(m.fixtureId)).toMatchObject({ revision: 1, homeScore: 0 });
      await clearResult(m.fixtureId).expect(200);
      expect((await state(m.fixtureId))?.revision).toBe(2);

      const other = await mkMatch();
      const patch = (body: object) =>
        http()
          .patch(`${base()}/fixtures/${other.fixtureId}`)
          .set(...as(owner))
          .send(body)
          .expect(200);
      await patch({ kickoffTime: '16:00' });
      expect(await state(other.fixtureId)).toBeNull();
      await patch({ status: 'POSTPONED' });
      expect((await state(other.fixtureId))?.revision).toBe(1);
    });

    const HOUR = 3_600_000;
    const patchFixture = (fixtureId: string, body: object) =>
      http()
        .patch(`${base()}/fixtures/${fixtureId}`)
        .set(...as(owner))
        .send(body)
        .expect(200);
    /** A state as a scoring phone leaves it mid-half: 1 s played up to `ago` ms back. */
    const startClock = async (fixtureId: string, ago = 60_000, running = true) => {
      const data = {
        period: 2,
        periodEnded: true,
        running,
        elapsedMs: 1000,
        anchorAt: new Date(Date.now() - ago),
        deviceId: 'device-1',
        scorerUserId: owner.user.id,
      };
      await db.matchState.upsert({
        where: { fixtureId },
        create: { organisationId: orgId, fixtureId, ...data },
        update: data,
      });
    };
    const typed = { home: { score: 1 }, away: { score: 0 } };
    type Change = (m: Match) => Promise<unknown>;
    const move =
      (status: FixtureStatus): Change =>
      (m) =>
        patchFixture(m.fixtureId, { status });
    const enterResult: Change = (m) => putResult(m.fixtureId, typed).expect(200);

    it.each<[string, Change, Change]>([
      ['a result by hand', async () => undefined, enterResult],
      ['clearing the result', enterResult, (m) => clearResult(m.fixtureId).expect(200)],
      ['finishing from events', eventFlow, (m) => fromEvents(m.fixtureId).expect(200)],
      ['abandoning', (m) => lineupFootball(m), move('ABANDONED')],
      ['postponing', async () => undefined, move('POSTPONED')],
      ['cancelling', async () => undefined, move('CANCELLED')],
      ['scheduling again', move('POSTPONED'), move('SCHEDULED')],
    ])('%s stops the clock, keeps its time and releases the phone', async (_w, before, change) => {
      const m = await mkMatch();
      await before(m);
      await startClock(m.fixtureId);
      // Without events, clearing and scheduling again would start the time over.
      if ((await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })) === 0) {
        await db.matchEvent.create({
          data: {
            organisationId: orgId,
            fixtureId: m.fixtureId,
            seq: 1,
            type: 'goal',
            teamId: m.homeId,
            clockMs: 1000,
          },
        });
      }
      await change(m);
      const after = await state(m.fixtureId);
      expect(after).toMatchObject({ running: false, deviceId: null, scorerUserId: null });
      expect(after?.elapsedMs).toBeGreaterThanOrEqual(61_000);
      expect(after?.elapsedMs).toBeLessThan(91_000);
      expect(Date.now() - (after?.anchorAt.getTime() ?? 0)).toBeLessThan(30_000);
    });

    it.each([
      ['adds at most 3 hours', 5 * HOUR, true, 1000 + 3 * HOUR],
      ['adds nothing for an anchor ahead of the server', -HOUR, true, 1000],
      ['adds nothing to a clock that was not running', HOUR, false, 1000],
    ])('stopping the clock %s', async (_w, ago, running, elapsedMs) => {
      const m = await mkMatch();
      await startClock(m.fixtureId, ago, running);
      await enterResult(m);
      expect(await state(m.fixtureId)).toMatchObject({ running: false, elapsedMs });
    });

    describe.each<[string, Change, Change]>([
      ['clearing the result', enterResult, (m) => clearResult(m.fixtureId).expect(200)],
      ['scheduling again', move('ABANDONED'), move('SCHEDULED')],
    ])('%s', (_w, before, change) => {
      const played = async (voided: boolean) => {
        const m = await mkMatch();
        const event = (await goal(m, 'home', m.p1, 1000).expect(201)).body as EventBody;
        if (voided) await voidEvent(m.fixtureId, event.id).expect(200);
        await before(m);
        await startClock(m.fixtureId);
        await change(m);
        return state(m.fixtureId);
      };

      it('starts the clock over when no event is left', async () => {
        expect(await played(true)).toMatchObject({
          period: 0,
          periodEnded: false,
          elapsedMs: 0,
          running: false,
          deviceId: null,
        });
      });

      it('keeps the time played while there are events', async () => {
        const after = await played(false);
        expect(after).toMatchObject({ period: 2, periodEnded: true, running: false });
        expect(after?.elapsedMs).toBeGreaterThanOrEqual(61_000);
      });
    });

    it('correcting an event of a finished match clears its sign-offs', async () => {
      const m = await mkMatch();
      const events = await eventFlow(m);
      await fromEvents(m.fixtureId).expect(200);
      await sign(m.fixtureId);
      await voidEvent(m.fixtureId, (events[2] as EventBody).id).expect(200);
      expect(await signOffs(m.fixtureId)).toBe(0);
    });

    it.each([
      ['a new event', (m: Match) => goal(m, 'home', m.p1, 1000).expect(201)],
      [
        'a lineup change',
        (m: Match) =>
          putLineup(m.fixtureId, m.homeId, [{ playerId: m.p1, starter: true }]).expect(200),
      ],
      ['finishing from events', (m: Match) => fromEvents(m.fixtureId).expect(200)],
      [
        'a result by hand',
        (m: Match) =>
          putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200),
      ],
      ['clearing the result', (m: Match) => clearResult(m.fixtureId).expect(200)],
    ])('%s clears the sign-offs', async (_what, change) => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      await sign(m.fixtureId);
      await change(m);
      expect(await signOffs(m.fixtureId)).toBe(0);
    });
  });

  // -------------------------------------------------------------- standings

  describe('standings', () => {
    it('reports no table for a fresh division, and queues its current version', async () => {
      const m = await mkMatch();
      const s = (await standings(m.divisionId, members.FAN).expect(200)).body as StandingsBody;
      expect(s).toEqual({ tables: null, computedAt: null, version: 0, stale: true });
      expect(await jobFor(m.divisionId, 0)).toBeTruthy();
    });

    it('re-queues the current version when stale (the job id dedupes)', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      const job = await jobFor(m.divisionId, 1);
      expect(job).toBeTruthy();
      await job?.remove();
      expect(await jobFor(m.divisionId, 1)).toBeFalsy();
      await standings(m.divisionId).expect(200);
      expect(await jobFor(m.divisionId, 1)).toBeTruthy();
      await standings(m.divisionId).expect(200);
      const waiting = await queue.getJobs(['waiting', 'delayed', 'active']);
      expect(
        waiting.filter(
          (j) =>
            j.id ===
            standingsJobId({ organisationId: orgId, divisionId: m.divisionId, version: 1 }),
        ),
      ).toHaveLength(1);
    });

    it('is stale only while the snapshot is older than the division version', async () => {
      const m = await mkMatch();
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      const tables = { overall: [], home: [], away: [] };
      const snap = await db.standingsSnapshot.create({
        data: {
          organisationId: orgId,
          divisionId: m.divisionId,
          sourceVersion: 0,
          tables,
          computedAt: new Date('2027-01-01T10:00:00Z'),
        },
      });
      let s = (await standings(m.divisionId).expect(200)).body as StandingsBody;
      expect(s).toEqual({
        tables,
        computedAt: '2027-01-01T10:00:00.000Z',
        version: 1,
        stale: true,
      });
      await db.standingsSnapshot.update({ where: { id: snap.id }, data: { sourceVersion: 1 } });
      s = (await standings(m.divisionId).expect(200)).body as StandingsBody;
      expect(s.stale).toBe(false);
      expect(s.version).toBe(1);
      expect(s.tables).toEqual(tables);
    });

    it('answers 404 divisions.notFound for a missing or foreign division', async () => {
      for (const id of ['clnotarealdivision000000', 'x', otherDivisionId]) {
        const res = await standings(id).expect(404);
        expect(res.body).toMatchObject({ message: 'divisions.notFound' });
      }
    });
  });

  describe('adjustments', () => {
    it('adds a points adjustment, bumps the version, queues a job and lists it', async () => {
      const m = await mkMatch();
      const res = await adjust(m.divisionId, {
        teamId: m.homeId,
        column: 'PTS',
        delta: -3,
        reason: 'Fielded an ineligible player',
      }).expect(201);
      const body = res.body as AdjustmentBody;
      expect(body).toMatchObject({
        divisionId: m.divisionId,
        teamId: m.homeId,
        column: 'PTS',
        delta: -3,
        reason: 'Fielded an ineligible player',
      });
      expect(await version(m.divisionId)).toBe(1);
      expect(await jobFor(m.divisionId, 1)).toBeTruthy();
      expect(await auditRows('standings.adjust', body.id)).toHaveLength(1);
      const [adjustAudit] = await auditRows('standings.adjust', body.id);
      expect(adjustAudit?.data).toMatchObject({
        column: 'PTS',
        delta: -3,
        reason: 'Fielded an ineligible player',
      });
      const s = (await standings(m.divisionId).expect(200)).body as StandingsBody;
      expect(s.version).toBe(1);
      const list = (
        await http()
          .get(`${base()}/divisions/${m.divisionId}/adjustments`)
          .set(...as(members.FAN))
          .expect(200)
      ).body as AdjustmentBody[];
      expect(list.map((a) => a.id)).toEqual([body.id]);
    });

    it('refuses derived and unknown columns (400 standings.invalidColumn)', async () => {
      const m = await mkMatch();
      for (const column of ['GD', 'nope', 'constructor', '__proto__', 'pts']) {
        const res = await adjust(m.divisionId, {
          teamId: m.homeId,
          column,
          delta: 1,
          reason: 'x',
        }).expect(400);
        expect(res.body).toMatchObject({ message: 'standings.invalidColumn' });
      }
      expect(await version(m.divisionId)).toBe(0);
    });

    it("uses the season's own table config when there is one", async () => {
      const m = await mkMatch();
      await http()
        .put(`${base()}/seasons/${m.seasonId}/table-config`)
        .set(...as(owner))
        .send({
          config: {
            columns: [
              { key: 'P', labelKey: 'c.P', kind: 'sum', expr: 'P', format: 'int' },
              { key: 'BONUS', labelKey: 'c.BONUS', kind: 'sum', expr: 'W*10', format: 'int' },
              { key: 'PTS', labelKey: 'c.PTS', kind: 'derived', expr: 'P + BONUS', format: 'int' },
              {
                key: 'DIFF',
                labelKey: 'c.DIFF',
                kind: 'derived',
                expr: 'PTS - BONUS',
                format: 'int',
              },
            ],
            sort: [{ column: 'BONUS', dir: 'desc' }, { tieBreaker: 'name' }],
          },
        })
        .expect(200);
      await adjust(m.divisionId, {
        teamId: m.homeId,
        column: 'BONUS',
        delta: 5,
        reason: 'x',
      }).expect(201);
      for (const column of ['PTS', 'DIFF']) {
        const res = await adjust(m.divisionId, {
          teamId: m.homeId,
          column,
          delta: 5,
          reason: 'x',
        }).expect(400);
        expect(res.body).toMatchObject({ message: 'standings.invalidColumn' });
      }
    });

    it('requires an entered team (400 standings.teamNotInDivision)', async () => {
      const m = await mkMatch();
      const stranger = await post<Named>(owner, orgId, '/teams', {
        name: uname('Stranger'),
        sport: 'football',
        gender: 'MEN',
      });
      for (const teamId of [stranger.id, 'x', 'clnotarealteam0000000000']) {
        const res = await adjust(m.divisionId, {
          teamId,
          column: 'PTS',
          delta: 1,
          reason: 'x',
        }).expect(400);
        expect(res.body).toMatchObject({ message: 'standings.teamNotInDivision' });
      }
      expect(await version(m.divisionId)).toBe(0);
    });

    it('checks delta (non-zero integer, -1000..1000) and reason (1..200 characters)', async () => {
      const m = await mkMatch();
      const ok = { teamId: m.homeId, column: 'PTS', delta: 1, reason: 'ok' };
      for (const bad of [
        { delta: 0 },
        { delta: 1001 },
        { delta: -1001 },
        { delta: 1.5 },
        { delta: '1' },
        { delta: null },
        { reason: '' },
        { reason: '   ' },
        { reason: 'x'.repeat(201) },
        { reason: 'bad\u0000reason' },
        { reason: 5 },
        { extra: 1 },
      ]) {
        const res = await adjust(m.divisionId, { ...ok, ...bad });
        expect(res.status).toBe(400);
      }
      await adjust(m.divisionId, { ...ok, delta: 1000, reason: 'x'.repeat(200) }).expect(201);
      await adjust(m.divisionId, { ...ok, delta: -1000 }).expect(201);
      expect(await version(m.divisionId)).toBe(2);
    });

    it('is for admins only, and readable by any member', async () => {
      const m = await mkMatch();
      const body = { teamId: m.homeId, column: 'PTS', delta: 1, reason: 'ok' };
      for (const role of ['SCORER', 'TEAM_MANAGER', 'FAN'] as const) {
        await adjust(m.divisionId, body, members[role]).expect(403);
      }
      await adjust(m.divisionId, body, members.LEAGUE_ADMIN).expect(201);
      await http()
        .get(`${base()}/divisions/${m.divisionId}/adjustments`)
        .set(...as(members.REFEREE))
        .expect(200);
    });

    it('answers 404 for a missing or foreign division', async () => {
      const m = await mkMatch();
      for (const id of ['x', otherDivisionId]) {
        const res = await adjust(id, {
          teamId: m.homeId,
          column: 'PTS',
          delta: 1,
          reason: 'x',
        }).expect(404);
        expect(res.body).toMatchObject({ message: 'divisions.notFound' });
        await http()
          .get(`${base()}/divisions/${id}/adjustments`)
          .set(...as(owner))
          .expect(404);
      }
    });
  });

  // ------------------------------------------------------ other invalidations

  describe('other changes that invalidate a table', () => {
    it('replacing division entries bumps and queues', async () => {
      const m = await mkMatch();
      const extra = await post<Named>(owner, orgId, '/teams', {
        name: uname('Third'),
        sport: 'football',
        gender: 'MEN',
      });
      await http()
        .put(`${base()}/divisions/${m.divisionId}/teams`)
        .set(...as(owner))
        .send({ teamIds: [m.homeId, m.awayId, extra.id] })
        .expect(200);
      expect(await version(m.divisionId)).toBe(1);
      expect(await jobFor(m.divisionId, 1)).toBeTruthy();
      // A failed replacement bumps nothing.
      await http()
        .put(`${base()}/divisions/${m.divisionId}/teams`)
        .set(...as(owner))
        .send({ teamIds: [m.homeId, m.homeId] })
        .expect(400);
      expect(await version(m.divisionId)).toBe(1);
    });

    it("changing a season's table config bumps and queues every division of the season", async () => {
      const m = await mkMatch();
      const second = await post<Named>(owner, orgId, `/seasons/${m.seasonId}/divisions`, {
        name: uname('Second'),
      });
      const before = [await version(m.divisionId), await version(second.id)];
      await http()
        .put(`${base()}/seasons/${m.seasonId}/table-config`)
        .set(...as(owner))
        .send({ config: null })
        .expect(200);
      expect(await version(m.divisionId)).toBe((before[0] as number) + 1);
      expect(await version(second.id)).toBe((before[1] as number) + 1);
      expect(await jobFor(m.divisionId, (before[0] as number) + 1)).toBeTruthy();
      expect(await jobFor(second.id, (before[1] as number) + 1)).toBeTruthy();
      // An invalid config changes nothing.
      await http()
        .put(`${base()}/seasons/${m.seasonId}/table-config`)
        .set(...as(owner))
        .send({ config: { columns: [], sort: [] } })
        .expect(400);
      expect(await version(m.divisionId)).toBe((before[0] as number) + 1);
    });

    it('renaming a team bumps the divisions it is entered in, and no others', async () => {
      const m = await mkMatch();
      const n = await mkMatch();
      const before = [await version(m.divisionId), await version(n.divisionId)];
      await http()
        .patch(`${base()}/teams/${m.homeId}`)
        .set(...as(owner))
        .send({ name: uname('Renamed') })
        .expect(200);
      expect(await version(m.divisionId)).toBe((before[0] as number) + 1);
      expect(await jobFor(m.divisionId, (before[0] as number) + 1)).toBeTruthy();
      expect(await version(n.divisionId)).toBe(before[1]);
      // Changing something other than the name does not.
      await http()
        .patch(`${base()}/teams/${m.homeId}`)
        .set(...as(owner))
        .send({ shortName: 'RN' })
        .expect(200);
      expect(await version(m.divisionId)).toBe((before[0] as number) + 1);
    });

    it('changing the kickoff of a COMPLETED fixture bumps; of other fixtures it does not', async () => {
      const m = await mkMatch();
      const patch = (id: string, body: object) =>
        http()
          .patch(`${base()}/fixtures/${id}`)
          .set(...as(owner))
          .send(body);
      const open = await extraFixture(m, 2);
      const v0 = await version(m.divisionId);
      await patch(open, { kickoffDate: '2027-05-02' }).expect(200);
      expect(await version(m.divisionId)).toBe(v0);

      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      expect(await version(m.divisionId)).toBe(v0 + 1);
      await patch(m.fixtureId, { kickoffTime: '17:30' }).expect(200);
      expect(await version(m.divisionId)).toBe(v0 + 2);
      expect(await jobFor(m.divisionId, v0 + 2)).toBeTruthy();
      // Same kickoff again, and venue-only edits, are not changes.
      await patch(m.fixtureId, { kickoffTime: '17:30' }).expect(200);
      await patch(m.fixtureId, { venueId: null }).expect(200);
      expect(await version(m.divisionId)).toBe(v0 + 2);
    });

    it('does not deadlock when results, clears, kickoff edits and entries race', async () => {
      const m = await mkMatch();
      const second = await extraFixture(m, 2);
      await putResult(m.fixtureId, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      const calls: Promise<request.Response>[] = [];
      for (let i = 0; i < 6; i++) {
        calls.push(
          Promise.resolve(
            putResult(i % 2 === 0 ? m.fixtureId : second, {
              home: { score: i },
              away: { score: 0 },
            }),
          ),
          Promise.resolve(
            http()
              .patch(`${base()}/fixtures/${m.fixtureId}`)
              .set(...as(owner))
              .send({ kickoffTime: `1${i}:00` }),
          ),
          Promise.resolve(clearResult(second)),
          Promise.resolve(
            http()
              .put(`${base()}/divisions/${m.divisionId}/teams`)
              .set(...as(owner))
              .send({ teamIds: [m.homeId, m.awayId] }),
          ),
        );
      }
      const results = await Promise.all(calls);
      for (const r of results) expect([200, 409]).toContain(r.status);
      // Every bump has a distinct version, and each has its job.
      const v = await version(m.divisionId);
      for (let i = 1; i <= v; i++) expect(await jobFor(m.divisionId, i)).toBeTruthy();
    });
  });

  // ------------------------------------------------- deleting a fixture list

  describe('DELETE /divisions/:divisionId/fixtures', () => {
    const removeAll = (divisionId: string, u = owner, org = orgId) =>
      http()
        .delete(`/v1/orgs/${org}/divisions/${divisionId}/fixtures`)
        .set(...as(u));
    const fixtureCount = (divisionId: string) => db.fixture.count({ where: { divisionId } });

    it('deletes the fixtures with their lineups, audits the count, bumps and queues', async () => {
      const m = await mkMatch();
      const n = await mkMatch();
      await extraFixture(m, 2);
      await lineupFootball(m);
      const res = await removeAll(m.divisionId).expect(200);
      expect(res.body).toEqual({ deleted: 2 });
      expect(await fixtureCount(m.divisionId)).toBe(0);
      expect(await db.lineupEntry.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect(await version(m.divisionId)).toBe(1);
      expect(await jobFor(m.divisionId, 1)).toBeTruthy();
      const audits = await auditRows('fixture.deleteAll', m.divisionId);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entity: 'Division', data: { count: 2 } });
      // Another division is untouched, and this one can be generated again.
      expect(await fixtureCount(n.divisionId)).toBe(1);
      await post(owner, orgId, `/divisions/${m.divisionId}/fixtures/generate`, {
        doubleRound: false,
        firstRoundDate: '2027-03-06',
        daysBetweenRounds: 7,
        kickoffTime: '15:00',
        useHomeVenues: false,
      });
    });

    it('is a no-op on a division without fixtures: nothing audited, no bump', async () => {
      const m = await mkMatch();
      await removeAll(m.divisionId).expect(200);
      const res = await removeAll(m.divisionId).expect(200);
      expect(res.body).toEqual({ deleted: 0 });
      expect(await version(m.divisionId)).toBe(1);
      expect(await auditRows('fixture.deleteAll', m.divisionId)).toHaveLength(1);
    });

    it('refuses with 409 when any fixture has a result, and deletes nothing', async () => {
      const m = await mkMatch();
      const second = await extraFixture(m, 2);
      await putResult(second, { home: { score: 0 }, away: { score: 0 } }).expect(200);
      const v = await version(m.divisionId);
      const res = await removeAll(m.divisionId).expect(409);
      expect(res.body).toEqual({ message: 'fixtures.haveResults' });
      expect(await fixtureCount(m.divisionId)).toBe(2);
      expect(await version(m.divisionId)).toBe(v);
      expect(await auditRows('fixture.deleteAll', m.divisionId)).toHaveLength(0);
      // Once the result is cleared the list may go.
      await clearResult(second).expect(200);
      await removeAll(m.divisionId).expect(200);
    });

    it('refuses with 409 when any fixture has a match event, a voided one included', async () => {
      const m = await mkMatch();
      const event = (await goal(m, 'home', m.p1, 1000).expect(201)).body as EventBody;
      expect((await removeAll(m.divisionId).expect(409)).body).toEqual({
        message: 'fixtures.haveResults',
      });
      await http()
        .post(`${base()}/fixtures/${m.fixtureId}/events/${event.id}/void`)
        .set(...as(owner))
        .expect(200);
      expect((await removeAll(m.divisionId).expect(409)).body).toEqual({
        message: 'fixtures.haveResults',
      });
      expect(await fixtureCount(m.divisionId)).toBe(1);
    });

    it('is for admins only', async () => {
      const m = await mkMatch();
      for (const role of ['TEAM_MANAGER', 'SCORER', 'REFEREE', 'FAN'] as const) {
        await removeAll(m.divisionId, members[role]).expect(403);
      }
      expect(await fixtureCount(m.divisionId)).toBe(1);
      await removeAll(m.divisionId, members.LEAGUE_ADMIN).expect(200);
    });

    it('answers 404 divisions.notFound for a foreign, missing or malformed division', async () => {
      for (const id of [otherDivisionId, 'clnotarealid0000000000000', "x'y", '%00']) {
        const res = await removeAll(id).expect(404);
        expect(res.body).toEqual({ message: 'divisions.notFound' });
      }
      expect(await fixtureCount(otherDivisionId)).toBe(1);
    });

    it('racing with results and events never deletes a recorded match', async () => {
      for (let i = 0; i < 6; i++) {
        const m = await mkMatch();
        const second = await extraFixture(m, 2);
        const [removed, result, event] = await Promise.all([
          removeAll(m.divisionId),
          putResult(second, { home: { score: 1 }, away: { score: 0 } }),
          goal(m, 'home', m.p1, 1000),
        ]);
        if (removed.status === 200) {
          expect([result.status, event.status]).toEqual([404, 404]);
          expect(await fixtureCount(m.divisionId)).toBe(0);
        } else {
          expect(removed.status).toBe(409);
          expect([result.status, event.status]).toEqual([200, 201]);
          expect(await fixtureCount(m.divisionId)).toBe(2);
        }
      }
    });
  });

  // -------------------------------------------------------------- extensibility

  describe('a new sport needs no migration', () => {
    let extApp: INestApplication;
    const extHttp = () => request(extApp.getHttpServer());

    beforeAll(async () => {
      extApp = await createAppWithSports(loadConfig(), [tugofwar]);
    });
    afterAll(async () => {
      await extApp.close();
    });

    it('refuses extra time in a sport without it (400 results.invalidPeriod)', async () => {
      const m = await mkMatch();
      // The fixture's competition becomes one of the new sport: one period, no extra time.
      await db.competition.update({
        where: { id: m.competitionId },
        data: { sport: 'tugofwar' },
      });
      const res = await extHttp()
        .post(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/events`)
        .set(...as(owner))
        .send({ type: 'pull', teamId: m.homeId, playerId: m.p1, clockMs: 1, period: 2 })
        .expect(400);
      expect(res.body).toMatchObject({ message: 'results.invalidPeriod' });
    });

    it('accepts tugofwar teams, fixtures and results, queues a job and reports stale', async () => {
      const ext = <T>(path: string, body: object, status = 201) =>
        extHttp()
          .post(`/v1/orgs/${orgId}${path}`)
          .set(...as(owner))
          .send(body)
          .expect(status)
          .then((r) => r.body as T);
      const competition = await ext<Named>('/competitions', {
        name: uname('Rope cup'),
        sport: 'tugofwar',
      });
      const season = await ext<Named>(`/competitions/${competition.id}/seasons`, {
        name: uname('S'),
        startsOn: '2027-03-01',
        endsOn: '2027-11-30',
      });
      const division = await ext<Named>(`/seasons/${season.id}/divisions`, { name: uname('D') });
      const teams = [
        await ext<Named>('/teams', { name: uname('Pullers'), sport: 'tugofwar', gender: 'MEN' }),
        await ext<Named>('/teams', { name: uname('Anchors'), sport: 'tugofwar', gender: 'MEN' }),
      ];
      await extHttp()
        .put(`/v1/orgs/${orgId}/divisions/${division.id}/teams`)
        .set(...as(owner))
        .send({ teamIds: teams.map((t) => t.id) })
        .expect(200);
      const fixtures = await ext<FixtureBody[]>(`/divisions/${division.id}/fixtures/generate`, {
        doubleRound: true,
        firstRoundDate: '2027-03-06',
        daysBetweenRounds: 7,
        kickoffTime: '15:00',
        useHomeVenues: false,
      });
      expect(fixtures).toHaveLength(2);
      // Registered only in the overridden registry:
      await http()
        .get('/v1/sports')
        .set(...as(owner))
        .expect(200)
        .then((r) =>
          expect((r.body as { key: string }[]).map((s) => s.key)).not.toContain('tugofwar'),
        );
      for (const f of fixtures) {
        await extHttp()
          .put(`/v1/orgs/${orgId}/fixtures/${f.id}/result`)
          .set(...as(owner))
          .send({ home: { score: 2 }, away: { score: 1 } })
          .expect(200);
      }
      // Draws are not allowed in the definition.
      const draw = await extHttp()
        .put(`/v1/orgs/${orgId}/fixtures/${fixtures[0]?.id}/result`)
        .set(...as(owner))
        .send({ home: { score: 1 }, away: { score: 1 } })
        .expect(400);
      expect(draw.body).toMatchObject({ message: 'results.drawNotAllowed' });
      // Version 1 was the entries, 2 and 3 the two results.
      const job = await jobFor(division.id, 3);
      expect(job?.data).toEqual({ organisationId: orgId, divisionId: division.id, version: 3 });
      const s = (
        await extHttp()
          .get(`/v1/orgs/${orgId}/divisions/${division.id}/standings`)
          .set(...as(owner))
          .expect(200)
      ).body as StandingsBody;
      expect(s).toMatchObject({ stale: true, version: 3, tables: null });
    });
  });

  // ------------------------------------------------------------------ Redis down

  describe('with Redis unreachable', () => {
    it('still saves the result and answers within 2.5 seconds', async () => {
      const downApp = await createApp({ ...loadConfig(), REDIS_URL: 'redis://127.0.0.1:1' });
      try {
        const m = await mkMatch();
        const started = Date.now();
        const res = await request(downApp.getHttpServer())
          .put(`${base()}/fixtures/${m.fixtureId}/result`)
          .set(...as(owner))
          .send({ home: { score: 1 }, away: { score: 0 } });
        expect(res.status).toBe(200);
        expect(Date.now() - started).toBeLessThan(2500);
        expect(await version(m.divisionId)).toBe(1);
        expect(await jobFor(m.divisionId, 1)).toBeFalsy();
        await sleep(0);
      } finally {
        await downApp.close();
      }
    });
  });
});
