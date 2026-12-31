import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { PrismaClient, publicVerification, type FixtureStatus, type Role } from '@ss/db';
import { NOTIFICATIONS_QUEUE, STANDINGS_QUEUE, type NotifyJob, type StandingsJob } from '@ss/jobs';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { LivePublisher } from '../src/live/live-publisher.service';
import { ResultsService } from '../src/matches/results.service';
import { SyncService } from '../src/scoring/sync.service';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

type Side = 'home' | 'away';
type Op = { opId: string; at: number; kind: string } & Record<string, unknown>;
interface SignOffBody {
  role: string;
  method: string;
  name: string;
  userId: string | null;
  reason: string | null;
  appointedName: string | null;
  side: Side | null;
  signedAt: string;
}
interface StateBody {
  revision: number;
  status: FixtureStatus;
  period: number;
  elapsedMs: number;
  anchorAt: string;
  homeScore: number;
  awayScore: number;
  resultSource: string | null;
  resultStale: boolean;
  resultProblem: string | null;
  recordHash: string | null;
  verification: string | null;
  officialScore: { home: number; away: number } | null;
  seats: { side: Side; deviceId: string; kind: string; doneAt: string | null }[];
  clockPhone: { deviceId: string } | null;
  twoTeam: boolean;
  refereeMustSign: boolean;
  events: { id: string; clientId: string | null; voided: boolean }[];
  signOffs: SignOffBody[];
  flags: { id: string; outcome: string }[];
}
interface SyncBody {
  results: { opId: string; outcome: string; part?: string; error?: string }[];
  state: StateBody;
}
interface WaitingBody {
  more: boolean;
  items: {
    id: string;
    home: { id: string; name: string };
    competitionName: string;
    openFlags: number;
    notDone: Side[];
    notSigned: Side[];
    refereeMissing: boolean;
    resultProblem: string | null;
  }[];
}
interface Match {
  competitionId: string;
  divisionId: string;
  homeId: string;
  awayId: string;
  fixtureId: string;
  home: RegisteredUser;
  away: RegisteredUser;
  /** Players: p1, p2 for home; q1, q2 for away. */
  p1: string;
  p2: string;
  q1: string;
  q2: string;
}

const PREFIX = 'ss-test';
const HOUR = 3_600_000;
const HALF = 45 * 60_000;
const HOME = { deviceId: 'phone-home' };
const AWAY = { deviceId: 'phone-away' };

describe('Scoring: the shared record and its signatures', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let redis: Redis;
  let queue: Queue<StandingsJob>;
  let news: Queue<NotifyJob>;
  let owner: RegisteredUser;
  let scorer: RegisteredUser;
  let orgId: string;
  let seq = 0;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function post(path: string, body: object): Promise<string> {
    const res = await http()
      .post(`/v1/orgs${path}`)
      .set(...as(owner))
      .send(body)
      .expect(201);
    return (res.body as { id: string }).id;
  }
  const inOrg = (path: string, body: object) => post(`/${orgId}${path}`, body);
  const member = async (role: Role, name: string) => {
    const u = await registerUser(app, undefined, name);
    await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
    return u;
  };
  const link = (u: RegisteredUser, teamId: string) =>
    db.teamAssignment.create({ data: { organisationId: orgId, teamId, userId: u.user.id } });

  /** A match with a scorer linked to each team. */
  async function mkMatch(sport = 'football', refereeMustSign = false): Promise<Match> {
    const cup = { name: uname('Cup'), sport, refereeMustSign };
    const competitionId = await inOrg('/competitions', cup);
    const seasonId = await inOrg(`/competitions/${competitionId}/seasons`, {
      name: uname('Season'),
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const divisionId = await inOrg(`/seasons/${seasonId}/divisions`, { name: uname('Div') });
    const mkTeam = () => inOrg('/teams', { name: uname('Team'), sport, gender: 'MEN' });
    const [homeId, awayId] = [await mkTeam(), await mkTeam()];
    await http()
      .put(`/v1/orgs/${orgId}/divisions/${divisionId}/teams`)
      .set(...as(owner))
      .send({ teamIds: [homeId, awayId] })
      .expect(200);
    const fixtureId = await inOrg(`/divisions/${divisionId}/fixtures`, {
      round: 1,
      homeTeamId: homeId,
      awayTeamId: awayId,
      kickoffDate: '2027-04-03',
      kickoffTime: '15:00',
    });
    const mkPlayer = () =>
      inOrg('/players', { firstName: 'Tendai', lastName: uname('Moyo'), gender: 'MALE' });
    const [home, away] = [
      await member('TEAM_SCORER', 'Home Banda'),
      await member('TEAM_SCORER', 'Away Zhou'),
    ];
    await link(home, homeId);
    await link(away, awayId);
    return {
      ...{ competitionId, divisionId, homeId, awayId, fixtureId, home, away },
      ...{ p1: await mkPlayer(), p2: await mkPlayer(), q1: await mkPlayer(), q2: await mkPlayer() },
    };
  }

  const op = (kind: string, fields: object = {}): Op => ({
    ...{ opId: randomUUID(), at: Date.now(), kind },
    ...fields,
  });
  const goal = (m: Match, side: Side, fields: object = {}): Op =>
    op('event', {
      type: 'goal',
      teamId: side === 'home' ? m.homeId : m.awayId,
      playerId: side === 'home' ? m.p1 : m.q1,
      period: 1,
      clockMs: 60_000,
      ...fields,
    });
  const clock = (fields: object = {}): Op =>
    op('clock', { period: 1, running: true, periodEnded: false, elapsedMs: 0, ...fields });
  const lineup = (m: Match, side: Side, starters = 1): Op => {
    const players = side === 'home' ? [m.p1, m.p2] : [m.q1, m.q2];
    return op('lineup', {
      teamId: side === 'home' ? m.homeId : m.awayId,
      entries: players.map((playerId, i) => ({ playerId, starter: i < starters, shirtNumber: i })),
    });
  };
  const done = (side: Side): Op => op('done', { side });
  const flagOn = (eventOpId: string, side: Side) => op('flag', { side, about: { eventOpId } });

  const call = (m: Match, path: string, u: RegisteredUser, body?: object) => {
    const url = `/v1/orgs/${orgId}/scoring/fixtures/${m.fixtureId}${path}`;
    const req = body === undefined ? http().get(url) : http().post(url).send(body);
    return req.set(...as(u));
  };
  const sync = async (m: Match, u: RegisteredUser, phone: object, ops: Op[], extra: object = {}) =>
    (
      await call(m, '/sync', u, { ...phone, sentAt: Date.now(), ops, ...extra }).expect((res) => {
        if (res.status !== 200) throw new Error(JSON.stringify(res.body));
      })
    ).body as SyncBody;
  const ours = (m: Match, ops: Op[], extra: object = {}) => sync(m, m.home, HOME, ops, extra);
  const theirs = (m: Match, ops: Op[], extra: object = {}) => sync(m, m.away, AWAY, ops, extra);
  const neutral = (m: Match, ops: Op[], extra: object = {}) =>
    sync(m, scorer, { deviceId: 'phone-n' }, ops, extra);
  const outcomes = (body: SyncBody) =>
    body.results.map((r) => [r.outcome, r.part, r.error].filter(Boolean).join(' '));
  const stateOf = async (m: Match, u = m.home) =>
    ((await call(m, '/state', u).expect(200)).body as { state: StateBody }).state;
  const row = (m: Match) => db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
  const stateRow = (m: Match) =>
    db.matchState.findUniqueOrThrow({ where: { fixtureId: m.fixtureId } });
  const verificationOf = async (m: Match) => (await row(m)).verification;
  const rowsOf = (m: Match) => db.matchSignOff.findMany({ where: { fixtureId: m.fixtureId } });
  const versionOf = async ({ divisionId }: Match) =>
    (await db.division.findUniqueOrThrow({ where: { id: divisionId } })).resultsVersion;
  const minutesOf = async (m: Match, playerId: string) =>
    (await db.playerMatchStat.findFirst({ where: { fixtureId: m.fixtureId, playerId } }))
      ?.minutesPlayed;
  const newsOf = async (m: Match) =>
    (await news.getJobs()).filter((j) => j.data.fixtureId === m.fixtureId).map((j) => j.data.kind);

  const sign = (m: Match, side: Side, u: RegisteredUser, recordHash: string | null) =>
    call(m, '/sign', u, { side, recordHash });
  const refereeSign = (m: Match, u: RegisteredUser, name: unknown, recordHash: unknown) =>
    call(m, '/referee-sign', u, { name, recordHash });
  const appoint = async (m: Match, fullName: string) => {
    const officialId = await inOrg('/officials', { fullName });
    const body = [{ role: 'REFEREE', officialId }];
    await web('put', `/fixtures/${m.fixtureId}/officials`, body).expect(200);
    return officialId;
  };
  const setting = (m: Match, refereeMustSign: boolean) =>
    web('patch', `/competitions/${m.competitionId}`, { refereeMustSign }).expect(200);
  const refereeOf = (state: StateBody) => state.signOffs.find((s) => s.role === 'REFEREE');
  const confirm = (m: Match, body: object, u = owner) => call(m, '/confirm', u, body);
  /** Whether the answer is this error. */
  const says = (message: string) => (res: request.Response) => {
    expect(res.body).toMatchObject({ message });
  };
  const web = (
    method: 'put' | 'post' | 'delete' | 'patch',
    path: string,
    body?: object,
    u = owner,
  ) => {
    const req = http()[method](`/v1/orgs/${orgId}${path}`);
    return req.set(...as(u)).send(body);
  };

  const homeOps = (m: Match) => [
    lineup(m, 'home'),
    clock(),
    goal(m, 'home'),
    clock({ running: false, periodEnded: true, elapsedMs: HALF }),
    clock({ period: 2 }),
    clock({ period: 2, running: false, periodEnded: true, elapsedMs: HALF }),
    op('finish'),
  ];
  /** The same, logged some minutes ago, and not sent then. */
  const ago = (ops: Op[], minutes = 1) => ops.map((o) => ({ ...o, at: o.at - minutes * 60_000 }));
  /** Played and ended; the away side has sent `away`. It is 1-0 without a goal in that. */
  async function finished(
    away: (m: Match) => Op[] = (m) => [lineup(m, 'away')],
    sport?: string,
    refereeMustSign?: boolean,
  ) {
    const m = await mkMatch(sport, refereeMustSign);
    await theirs(m, away(m));
    await ours(m, homeOps(m));
    return m;
  }
  /** The same, and both have entered everything. */
  async function ready(refereeMustSign = false): Promise<{ m: Match; hash: string }> {
    const m = await finished(undefined, undefined, refereeMustSign);
    await ours(m, [done('home')]);
    const { state } = await theirs(m, [done('away')]);
    return { m, hash: state.recordHash ?? '' };
  }
  async function confirmed() {
    const { m, hash } = await ready();
    await sign(m, 'home', m.home, hash).expect(200);
    await sign(m, 'away', m.away, hash).expect(200);
    expect(await verificationOf(m)).toBe('confirmed');
    return { m, hash };
  }
  async function byLeague() {
    const { m, hash } = await ready();
    await confirm(m, { reason: 'Seen by the referee', recordHash: hash }).expect(200);
    expect(await verificationOf(m)).toBe('league');
    return { m, hash };
  }

  beforeAll(async () => {
    const config = loadConfig();
    expect(config.QUEUE_PREFIX).toBe(PREFIX);
    app = await createApp(config);
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue<StandingsJob>(STANDINGS_QUEUE, { connection: redis, prefix: PREFIX });
    news = new Queue<NotifyJob>(NOTIFICATIONS_QUEUE, { connection: redis, prefix: PREFIX });
    await queue.obliterate({ force: true });
    await news.obliterate({ force: true });
    owner = await registerUser(app, undefined, 'Owner Ncube');
    orgId = await post('', {
      ...{ type: 'LEAGUE', name: 'Signing', slug: uniqueSlug('sign'), countryCode: 'ZW' },
    });
    scorer = await member('SCORER', 'Scorer Sibanda');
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

  describe('the result follows the entries', () => {
    it('the away phone was offline all match and sends after full time', async () => {
      const m = await mkMatch();
      const start = await ours(m, homeOps(m));
      expect(start.state).toMatchObject({ officialScore: { home: 1, away: 0 }, twoTeam: true });
      expect(await verificationOf(m)).toBe('provisional');
      const [version, before] = [await versionOf(m), await stateRow(m)];
      const enteredAt = (await row(m)).resultEnteredAt;
      await news.obliterate({ force: true });
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');

      const late = [
        lineup(m, 'away'),
        goal(m, 'away', { period: 2, clockMs: HALF + 60_000 }),
        goal(m, 'away', { period: 2, clockMs: HALF + 120_000 }),
        op('event', {
          ...{ type: 'substitution', teamId: m.awayId, playerId: m.q1, secondaryPlayerId: m.q2 },
          ...{ period: 2, clockMs: HALF + 15 * 60_000 },
        }),
      ];
      const { results, state } = await theirs(m, late);
      expect(results.map((r) => r.outcome)).toEqual(late.map(() => 'applied'));
      expect(state).toMatchObject({
        ...{ status: 'COMPLETED', homeScore: 1, awayScore: 2, period: 2, elapsedMs: HALF },
        ...{ officialScore: { home: 1, away: 2 }, resultStale: false, resultProblem: null },
        ...{ clockPhone: null, verification: 'provisional' },
      });
      // Not the clock, nor when the match ended.
      expect((await stateRow(m)).anchorAt).toEqual(before.anchorAt);
      expect((await row(m)).resultEnteredAt).toEqual(enteredAt);
      expect(state.seats.map((s) => `${s.side} ${s.deviceId}`)).toEqual([
        'home phone-home',
        'away phone-away',
      ]);
      expect(await minutesOf(m, m.q1)).toBe(60);
      expect(await minutesOf(m, m.q2)).toBe(30);
      expect(await minutesOf(m, m.p1)).toBe(90);
      // Once for the batch.
      expect(await versionOf(m)).toBe(version + 1);
      expect(changed.mock.calls).toEqual([[orgId, m.fixtureId]]);
      const jobs = (await queue.getJobs()).filter((j) => j.data.divisionId === m.divisionId);
      expect(jobs.map((j) => j.data.version)).toContain(version + 1);
      await sleep(200);
      // The result was provisional before, so its change is no news.
      expect(await newsOf(m)).not.toContain('fullTime');

      // And nothing the second time.
      const again = await theirs(m, late);
      expect(again.results.map((r) => r.outcome)).toEqual(late.map(() => 'duplicate'));
      expect(await versionOf(m)).toBe(version + 1);
      expect(again.state.revision).toBe(state.revision);
    });

    it('tells followers nothing when the score is the same', async () => {
      const m = await finished();
      await news.obliterate({ force: true });
      const { state } = await theirs(m, [
        op('event', { type: 'yellow', teamId: m.awayId, playerId: m.q1, period: 1, clockMs: 5 }),
      ]);
      expect(outcomes({ results: [], state })).toEqual([]);
      expect(state.resultStale).toBe(false);
      await sleep(200);
      expect(await newsOf(m)).toEqual([]);
    });

    it('also of a batch that stopped halfway', async () => {
      const m = await finished();
      const service = app.get(SyncService) as unknown as {
        answer(...args: unknown[]): Promise<unknown>;
      };
      const answer = service.answer.bind(service);
      let calls = 0;
      jest.spyOn(service, 'answer').mockImplementation(async (...args) => {
        if (++calls === 2) throw new Error('the database is gone');
        return answer(...args);
      });
      const body = { ...AWAY, sentAt: Date.now(), ops: [goal(m, 'away'), goal(m, 'away')] };
      await call(m, '/sync', m.away, body).expect(500);
      expect((await row(m)).awayResult).toMatchObject({ score: 1 });
      expect((await stateRow(m)).resultStale).toBe(false);
    });

    it('a failure to make it again fails nothing, and reading the state tries again', async () => {
      const m = await finished();
      const service = app.get(ResultsService);
      jest.spyOn(service, 'renewIn').mockRejectedValueOnce(new Error('a deadlock'));
      const { results, state } = await theirs(m, [goal(m, 'away')]);
      expect(results[0]?.outcome).toBe('applied');
      expect(state).toMatchObject({
        ...{ awayScore: 1, officialScore: { home: 1, away: 0 }, resultStale: true },
        ...{ resultProblem: null, recordHash: null },
      });
      // Also for a phone that has this revision already.
      const url = `/state?revision=${state.revision}`;
      const next = (await call(m, url, m.home).expect(200)).body as { state: StateBody | null };
      expect(next.state).toMatchObject({
        ...{ officialScore: { home: 1, away: 1 }, resultStale: false },
      });
      expect(next.state?.recordHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('stays when the entries make no valid result, and the state says why', async () => {
      // A drawn basketball match is none.
      const basket = (m: Match, side: Side) => goal(m, side, { type: 'twoPointer' });
      const m = await mkMatch('basketball');
      await theirs(m, [lineup(m, 'away')]);
      await ours(m, [lineup(m, 'home'), clock(), basket(m, 'home'), op('finish')]);
      const version = await versionOf(m);
      const { state } = await theirs(m, [basket(m, 'away')]);
      expect(state).toMatchObject({
        ...{ homeScore: 2, awayScore: 2, officialScore: { home: 2, away: 0 } },
        ...{ resultStale: true, resultProblem: 'results.drawNotAllowed', recordHash: null },
        verification: 'provisional',
      });
      expect(await versionOf(m)).toBe(version);
      // Not tried again until something changes.
      const make = jest.spyOn(app.get(ResultsService), 'renewIn');
      expect((await stateOf(m)).revision).toBe(state.revision);
      expect(make).not.toHaveBeenCalled();
      expect((await theirs(m, [basket(m, 'away')])).state).toMatchObject({
        ...{ officialScore: { home: 2, away: 4 }, resultStale: false, resultProblem: null },
      });
    });

    it('upholding a flag after full time changes the result and the table', async () => {
      const m = await mkMatch();
      const entry = goal(m, 'away');
      await theirs(m, [lineup(m, 'away'), entry]);
      const { state } = await ours(m, [...homeOps(m), flagOn(entry.opId, 'home')]);
      expect(state.officialScore).toEqual({ home: 1, away: 1 });
      const version = await versionOf(m);
      const flagId = state.flags[0]?.id ?? '';
      await call(m, `/flags/${flagId}/decision`, owner, { outcome: 'upheld' }).expect(200);
      expect((await row(m)).awayResult).toMatchObject({ score: 0 });
      expect(await versionOf(m)).toBe(version + 1);
      expect(await stateRow(m)).toMatchObject({ resultStale: false });
    });

    it('an entry or a lineup of the web changes it too', async () => {
      const m = await finished();
      const body = { type: 'goal', teamId: m.awayId, playerId: m.q1, period: 1, clockMs: 9 };
      const res = await web('post', `/fixtures/${m.fixtureId}/events`, body).expect(201);
      expect((await row(m)).awayResult).toMatchObject({ score: 1 });
      const { id } = res.body as { id: string };
      await web('post', `/fixtures/${m.fixtureId}/events/${id}/void`).expect(200);
      expect((await row(m)).awayResult).toMatchObject({ score: 0 });
      expect(await minutesOf(m, m.q2)).toBe(0);
      const entries = [m.q1, m.q2].map((playerId) => ({ playerId, starter: true }));
      await web('put', `/fixtures/${m.fixtureId}/lineups/${m.awayId}`, { entries }).expect(200);
      expect(await minutesOf(m, m.q2)).toBe(90);
    });

    it('a typed result is never made again by itself', async () => {
      const m = await finished();
      const typed = { home: { score: 5 }, away: { score: 4 } };
      await web('put', `/fixtures/${m.fixtureId}/result`, typed).expect(200);
      const { state } = await theirs(m, [goal(m, 'away')]);
      expect(state).toMatchObject({
        ...{ officialScore: { home: 5, away: 4 }, resultStale: false },
        ...{ recordHash: null, verification: null },
      });
    });

    it('one phone needs a finish, as before', async () => {
      const m = await mkMatch();
      await neutral(m, [lineup(m, 'home'), clock(), goal(m, 'home'), op('finish')]);
      const { state } = await neutral(m, [goal(m, 'home')]);
      expect(state).toMatchObject({
        ...{ homeScore: 2, officialScore: { home: 1, away: 0 }, twoTeam: false },
        ...{ resultStale: false, recordHash: null, verification: null },
      });
      expect((await neutral(m, [op('finish')])).state.officialScore).toEqual({ home: 2, away: 0 });
    });

    it('of one phone that becomes one of two teams follows from then on, without typed names', async () => {
      const m = await mkMatch();
      const typed = { role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 };
      const { state } = await neutral(m, [
        ...[lineup(m, 'home'), lineup(m, 'away'), clock(), goal(m, 'home')],
        ...[op('finish'), op('signOff', typed)],
      ]);
      expect(state).toMatchObject({ verification: 'onePhone' });
      expect(state.signOffs).toMatchObject([{ role: 'REFEREE', method: 'typed', userId: null }]);
      const joined = await theirs(m, [goal(m, 'away')]);
      expect(joined.state).toMatchObject({
        ...{ twoTeam: true, verification: 'provisional', signOffs: [], resultStale: false },
        ...{ officialScore: { home: 1, away: 1 } },
      });
    });

    it('two batches that both make it again leave one right result, and no deadlock', async () => {
      const m = await finished();
      for (let round = 1; round <= 4; round++) {
        const answers = await Promise.all([
          ours(m, [goal(m, 'home')]),
          theirs(m, [goal(m, 'away')]),
          ours(m, [goal(m, 'home')]),
          stateOf(m, m.away),
        ]);
        expect(answers.slice(0, 3).flatMap((a) => outcomes(a as SyncBody))).toEqual([
          ...['applied', 'applied', 'applied'],
        ]);
        const { homeResult, awayResult } = await row(m);
        expect([homeResult, awayResult]).toMatchObject([
          { score: 1 + 2 * round },
          { score: round },
        ]);
        expect(await stateRow(m)).toMatchObject({ resultStale: false, resultProblem: null });
      }
    });

    it('a flag decision, a sync, a typed kick-off and a new result at once: no deadlock', async () => {
      for (let round = 0; round < 4; round++) {
        const m = await mkMatch();
        const entry = goal(m, 'away');
        await theirs(m, [lineup(m, 'away'), entry]);
        const { state } = await ours(m, [...homeOps(m), flagOn(entry.opId, 'home')]);
        const flagId = state.flags[0]?.id ?? '';
        const answers = await Promise.all([
          call(m, `/flags/${flagId}/decision`, owner, { outcome: 'upheld' }),
          call(m, '/sync', m.away, { ...AWAY, sentAt: Date.now(), ops: [goal(m, 'away')] }),
          web('patch', `/fixtures/${m.fixtureId}`, { kickoffTime: '16:00' }),
          web('post', `/fixtures/${m.fixtureId}/result/from-events`),
        ]);
        expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
        // One goal was removed and one added.
        expect((await stateOf(m)).officialScore).toEqual({ home: 1, away: 1 });
      }
    });
  });

  describe('done: a side has entered everything', () => {
    const doneOf = (state: StateBody) => state.seats.filter((s) => s.doneAt).map((s) => s.side);

    it('is said for each side, before the other phone has finished the match, and stays', async () => {
      const m = await mkMatch();
      // The home phone has no signal, and sends this later.
      const played = ago(homeOps(m));
      // A team may have nothing to record: it gets its side with it.
      const first = await theirs(m, [done('away')]);
      expect(outcomes(first)).toEqual(['applied']);
      expect(first.state.seats).toMatchObject([
        { side: 'away', ...AWAY, kind: 'team', doneAt: expect.any(String) as string },
      ]);
      const { state } = await ours(m, [...played, done('home')]);
      expect(doneOf(state)).toEqual(['home', 'away']);
      // A later entry leaves it.
      const late = await theirs(m, [goal(m, 'away')]);
      expect(doneOf(late.state)).toEqual(['home', 'away']);
    });

    it('needs the seat, and the right to it', async () => {
      const m = await finished();
      expect(outcomes(await ours(m, [done('away')]))).toEqual([
        'forbidden away scoring.teamForbidden',
      ]);
      const other = { deviceId: 'phone-away-2' };
      await theirs(m, [goal(m, 'away')]);
      expect(outcomes(await sync(m, m.away, other, [done('away')]))).toEqual(['taken away']);
      expect(doneOf(await stateOf(m))).toEqual([]);
    });

    it('is only for a match of two teams', async () => {
      const m = await mkMatch();
      expect(outcomes(await neutral(m, [goal(m, 'home'), done('home')]))).toEqual([
        'applied',
        'rejected scoring.flagNotTwoTeam',
      ]);
    });

    it('of a covered side is for the covering phone, until the team takes it back', async () => {
      const m = await mkMatch();
      const cover = { cover: ['away'] };
      const { state } = await ours(m, [...homeOps(m), done('home'), done('away')], cover);
      expect(doneOf(state)).toEqual(['home', 'away']);
      expect(doneOf((await theirs(m, [goal(m, 'away')])).state)).toEqual(['home']);
    });

    it('waits behind a side that was refused in the same batch', async () => {
      const m = await finished();
      const batch = [goal(m, 'away'), done('away'), goal(m, 'home'), done('home')];
      expect(outcomes(await sync(m, m.home, HOME, batch))).toEqual([
        'forbidden away scoring.teamForbidden',
        'forbidden away scoring.teamForbidden',
        'applied',
        'applied',
      ]);
    });

    it.each(['CANCELLED', 'ABANDONED'] as const)('is held while %s', async (status) => {
      const m = await mkMatch();
      await theirs(m, [lineup(m, 'away')]);
      await web('patch', `/fixtures/${m.fixtureId}`, { status }).expect(200);
      expect(outcomes(await ours(m, [done('home')]))).toEqual(['held']);
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId, kind: 'done' } })).toBe(0);
    });

    it('ends when another period starts after it was said', async () => {
      const m = await mkMatch();
      const played = ago(homeOps(m).slice(0, -1), 2);
      await theirs(m, ago([done('away')]));
      // The home phone was offline: its two halves were over when the away team said so.
      expect(doneOf((await ours(m, played)).state)).toEqual(['away']);
      expect(doneOf((await ours(m, [done('home')])).state)).toEqual(['home', 'away']);
      const pause = clock({ period: 2, running: false, periodEnded: true, elapsedMs: HALF });
      expect(doneOf((await ours(m, [pause])).state)).toEqual(['home', 'away']);
      const { state } = await ours(m, [clock({ period: 3 })]);
      expect(state.period).toBe(3);
      expect(doneOf(state)).toEqual([]);
      expect(doneOf((await theirs(m, [done('away')])).state)).toEqual(['away']);
    });

    it('ends when an abandoned match is scheduled again', async () => {
      const m = await mkMatch();
      await ours(m, homeOps(m).slice(0, -1));
      await theirs(m, [done('away')]);
      const set = (status: FixtureStatus) =>
        web('patch', `/fixtures/${m.fixtureId}`, { status }).expect(200);
      await set('ABANDONED');
      expect(doneOf(await stateOf(m))).toEqual(['away']);
      await set('SCHEDULED');
      expect(doneOf(await stateOf(m))).toEqual([]);
    });

    it('is cleared with the result', async () => {
      const { m } = await ready();
      await web('delete', `/fixtures/${m.fixtureId}/result`).expect(200);
      const state = await stateOf(m);
      expect(doneOf(state)).toEqual([]);
      expect(state).toMatchObject({ verification: null, recordHash: null, resultStale: false });
    });
  });

  describe('the record and its hash', () => {
    it('is the same whatever arrived first, and for whoever asks', async () => {
      const m = await mkMatch();
      const a = goal(m, 'away', { clockMs: 1000 });
      const b = goal(m, 'away', { clockMs: 2000 });
      await theirs(m, [lineup(m, 'away'), a, b]);
      const first = (await ours(m, homeOps(m))).state.recordHash;
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect((await stateOf(m, m.away)).recordHash).toBe(first);
      // The same entries again, in the other order.
      const again = [b, a].map((e) => ({ ...e, opId: randomUUID() }));
      const voids = [a, b].map((e) => op('void', { eventOpId: e.opId }));
      const { state } = await theirs(m, [...voids, ...again]);
      expect(state.recordHash).toBe(first);
      // A fact about who records is not in it.
      expect((await theirs(m, [done('away')])).state.recordHash).toBe(first);
      expect((await theirs(m, [goal(m, 'away')])).state.recordHash).not.toBe(first);
    });

    it('is not there while the match goes on, and not for one phone', async () => {
      const m = await mkMatch();
      expect((await ours(m, [clock(), goal(m, 'home')])).state.recordHash).toBeNull();
      const one = await mkMatch();
      const { state } = await neutral(one, [
        lineup(one, 'home'),
        clock(),
        goal(one, 'home'),
        op('finish'),
      ]);
      expect(state.recordHash).toBeNull();
    });
  });

  describe('signing', () => {
    it('both sign: confirmed', async () => {
      const { m, hash } = await ready();
      const before = await stateOf(m);
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');
      const first = (await sign(m, 'home', m.home, hash).expect(200)).body as StateBody;
      expect(first).toMatchObject({ verification: 'provisional', recordHash: hash });
      expect(first.revision).toBe(before.revision + 1);
      expect(first.signOffs).toEqual([
        {
          ...{ role: 'HOME_TEAM', method: 'account', name: 'Home Banda' },
          ...{ userId: m.home.user.id, reason: null, signedAt: expect.any(String) as string },
          ...{ appointedName: null, side: null },
        },
      ]);
      const second = (await sign(m, 'away', m.away, hash).expect(200)).body as StateBody;
      expect(second).toMatchObject({ verification: 'confirmed', recordHash: hash });
      expect(second.signOffs.map((s) => s.role)).toEqual(['HOME_TEAM', 'AWAY_TEAM']);
      // The first signature shows nowhere in public.
      expect(changed.mock.calls).toEqual([[orgId, m.fixtureId]]);
      expect(await verificationOf(m)).toBe('confirmed');
      expect((await rowsOf(m)).map((r) => r.recordHash)).toEqual([hash, hash]);
    });

    it('signing again changes nothing, and a colleague does not replace the first', async () => {
      const { m, hash } = await ready();
      const first = (await sign(m, 'home', m.home, hash).expect(200)).body as StateBody;
      const colleague = await member('TEAM_MANAGER', 'Second Dube');
      await link(colleague, m.homeId);
      for (const u of [m.home, colleague]) {
        const again = (await sign(m, 'home', u, hash).expect(200)).body as StateBody;
        expect(again.revision).toBe(first.revision);
        expect(again.signOffs).toEqual(first.signOffs);
      }
    });

    it('a person linked to the away team signs without having recorded', async () => {
      const { m, hash } = await ready();
      const manager = await member('TEAM_MANAGER', 'Manager');
      await db.user.update({ where: { id: manager.user.id }, data: { displayName: '' } });
      await link(manager, m.awayId);
      const { signOffs } = (await sign(m, 'away', manager, hash).expect(200)).body as StateBody;
      // An empty name stays empty.
      expect(signOffs).toMatchObject([{ role: 'AWAY_TEAM', name: '' }]);
    });

    it('nobody signs for a team without a link to it: no admin, scorer or other team', async () => {
      const { m, hash } = await ready();
      for (const u of [owner, scorer, m.away]) {
        await sign(m, 'home', u, hash).expect(403).expect(says('scoring.teamForbidden'));
      }
      const fan = await member('FAN', 'Fan');
      await sign(m, 'home', fan, hash).expect(403);
      await db.teamAssignment.deleteMany({ where: { userId: m.home.user.id } });
      await sign(m, 'home', m.home, hash).expect(403);
      expect(await rowsOf(m)).toEqual([]);
    });

    it('one person linked to both teams signs once only', async () => {
      const { m, hash } = await ready();
      await link(m.home, m.awayId);
      await sign(m, 'home', m.home, hash).expect(200);
      await sign(m, 'away', m.home, hash).expect(409).expect(says('scoring.sameSigner'));
      expect(await verificationOf(m)).toBe('provisional');
    });

    it('says what comes first, in order', async () => {
      const m = await mkMatch();
      const none = 'a'.repeat(64);
      const entry = goal(m, 'away');
      await theirs(m, [lineup(m, 'away'), entry]);
      await sign(m, 'home', m.home, none).expect(409).expect(says('scoring.notFinished'));
      const { state } = await ours(m, [...homeOps(m), flagOn(entry.opId, 'home')]);
      const hash = state.recordHash;
      await sign(m, 'home', m.home, none).expect(409).expect(says('scoring.recordChanged'));
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.flagsOpen'));
      await ours(m, [op('withdrawFlag', { flagOpId: flagOpOf(state) })]);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.notDone'));
      await ours(m, [done('home')]);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.notDone'));
      await theirs(m, [done('away')]);
      await sign(m, 'home', m.home, hash).expect(200);
      const typed = { home: { score: 5 }, away: { score: 4 } };
      await web('put', `/fixtures/${m.fixtureId}/result`, typed).expect(200);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.resultEntered'));
      expect(await rowsOf(m)).toEqual([]);
    });

    it('a stale result is made again first, and one that cannot be stops signing', async () => {
      const { m, hash } = await ready();
      jest.spyOn(app.get(ResultsService), 'renewIn').mockRejectedValue(new Error('a deadlock'));
      const { state } = await theirs(m, [goal(m, 'away')]);
      expect(state.resultStale).toBe(true);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.recordChanged'));
      jest.restoreAllMocks();
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.recordChanged'));
      const now = await stateOf(m);
      expect(now.officialScore).toEqual({ home: 1, away: 1 });
      await sign(m, 'home', m.home, now.recordHash).expect(200);
    });

    it('is only for a match of two teams', async () => {
      const m = await mkMatch();
      await neutral(m, [lineup(m, 'home'), clock(), goal(m, 'home'), op('finish')]);
      const res = await sign(m, 'home', m.home, 'a'.repeat(64)).expect(409);
      says('scoring.flagNotTwoTeam')(res);
    });

    it('refuses a body whose form is wrong, and a missing match', async () => {
      const { m, hash } = await ready();
      for (const body of [
        {},
        { side: 'both', recordHash: hash },
        { side: 'home' },
        { side: 'home', recordHash: `${hash}0` },
        { side: 'home', recordHash: null },
      ]) {
        await call(m, '/sign', m.home, body).expect(400);
      }
      await sign({ ...m, fixtureId: 'nope' }, 'home', m.home, hash).expect(404);
    });

    it('extra time without an entry is another record: it gives other minutes', async () => {
      const { m, hash } = await ready();
      await web('delete', `/fixtures/${m.fixtureId}/result`).expect((res) => {
        if (res.status >= 300) throw new Error(JSON.stringify(res.body));
      });
      const { state } = await ours(m, [
        clock({ period: 3 }),
        clock({ period: 3, running: false, periodEnded: true, elapsedMs: HALF / 3 }),
        op('finish'),
        done('home'),
      ]);
      expect(state).toMatchObject({ status: 'COMPLETED', officialScore: { home: 1, away: 0 } });
      expect(state.recordHash).not.toBe(hash);
      await theirs(m, [done('away')]);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.recordChanged'));
    });

    it('typed names are for one phone only', async () => {
      const { m } = await ready();
      const typed = { role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 };
      const signOff = op('signOff', typed);
      for (const send of [neutral, ours]) {
        expect(outcomes(await send(m, [signOff]))).toEqual(['rejected scoring.signOnline']);
      }
      // Nor can a phone type a signature of an account.
      for (const role of ['HOME_TEAM', 'LEAGUE']) {
        const ops = [op('signOff', { ...typed, role })];
        await call(m, '/sync', scorer, { ...HOME, sentAt: 1, ops }).expect(400);
      }
    });

    it('a typed name of someone who lost the right to it waits on the phone', async () => {
      const m = await mkMatch();
      const u = await member('SCORER', 'Once Scorer');
      const send = (ops: Op[]) => sync(m, u, { deviceId: 'phone-n' }, ops);
      await send([lineup(m, 'home'), clock(), goal(m, 'home'), op('finish')]);
      const mine = { userId: u.user.id };
      await db.membership.updateMany({ where: mine, data: { role: 'TEAM_SCORER' } });
      await link(u, m.homeId);
      const typed = { role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 };
      const signOff = op('signOff', typed);
      expect(outcomes(await send([signOff]))).toEqual(['held orgs.forbidden']);
      await db.membership.updateMany({ where: mine, data: { role: 'SCORER' } });
      expect(outcomes(await send([signOff]))).toEqual(['applied']);
      expect(await verificationOf(m)).toBe('onePhone');
    });
  });

  describe('what changes a confirmed match', () => {
    const entryOf = async (m: Match) => (await stateOf(m)).events[0]?.id ?? '';
    const ways: Record<string, (m: Match) => Promise<unknown>> = {
      'a new entry': (m) => theirs(m, [goal(m, 'away')]),
      'a correction': async (m) => {
        const ref = { eventId: await entryOf(m) };
        return ours(m, [op('void', ref), goal(m, 'home', { clockMs: 99, replaces: ref })]);
      },
      'a lineup': (m) => theirs(m, [lineup(m, 'away', 2)]),
      'an entry on the web': async (m) =>
        web('post', `/fixtures/${m.fixtureId}/events/${await entryOf(m)}/void`).expect(200),
      'a lineup on the web': (m) =>
        web('put', `/fixtures/${m.fixtureId}/lineups/${m.awayId}`, { entries: [] }).expect(200),
      'a flag': async (m) => ours(m, [flagOn((await lateGoal(m)) ?? '', 'home')]),
      'the result made again': (m) =>
        web('post', `/fixtures/${m.fixtureId}/result/from-events`).expect(200),
    };
    /** A goal of the away side, with new signatures below it. */
    const lateGoal = async (m: Match) => {
      const entry = goal(m, 'away');
      const { state } = await theirs(m, [entry]);
      await sign(m, 'home', m.home, state.recordHash).expect(200);
      await sign(m, 'away', m.away, state.recordHash).expect(200);
      expect(await verificationOf(m)).toBe('confirmed');
      return entry.opId;
    };

    it.each(Object.keys(ways))('%s: provisional again, both signatures gone', async (way) => {
      const { m } = await confirmed();
      await ways[way]?.(m);
      expect(await verificationOf(m)).toBe('provisional');
      expect(await rowsOf(m)).toEqual([]);
    });

    it.each(['typed', 'cleared'])('a result that is %s takes them away', async (way) => {
      const { m } = await confirmed();
      const path = `/fixtures/${m.fixtureId}/result`;
      if (way === 'cleared') await web('delete', path).expect(200);
      else await web('put', path, { home: { score: 1 }, away: { score: 0 } }).expect(200);
      expect(await verificationOf(m)).toBeNull();
      expect(await rowsOf(m)).toEqual([]);
    });

    it('what is no change of the record leaves them', async () => {
      const m = await mkMatch();
      const entry = goal(m, 'away');
      const played = ago(homeOps(m));
      await theirs(m, [lineup(m, 'away'), entry, done('away')]);
      const flags = [flagOn(entry.opId, 'home')];
      const { state } = await ours(m, [...played, done('home'), ...flags]);
      const decide = `/flags/${state.flags[0]?.id ?? ''}/decision`;
      await call(m, decide, owner, { outcome: 'dismissed' }).expect(200);
      await sign(m, 'home', m.home, state.recordHash).expect(200);
      await sign(m, 'away', m.away, state.recordHash).expect(200);
      // Another phone of the team, `done` once more, and a second end of the match.
      await sync(m, m.away, { deviceId: 'phone-away-2' }, [done('away')], { take: ['away'] });
      expect(
        outcomes(await ours(m, [op('finish'), op('withdrawFlag', { flagOpId: flags[0]?.opId })])),
      ).toEqual(['applied', 'applied']);
      expect(await verificationOf(m)).toBe('confirmed');
      expect(await rowsOf(m)).toHaveLength(2);
    });

    it('stays confirmed when the account of a signer is deleted', async () => {
      const { m } = await confirmed();
      await db.auditLog.deleteMany({ where: { actorUserId: m.home.user.id } });
      await db.user.delete({ where: { id: m.home.user.id } });
      const { signOffs, verification } = await stateOf(m, m.away);
      expect(signOffs[0]).toMatchObject({ role: 'HOME_TEAM', name: 'Home Banda', userId: null });
      expect(verification).toBe('confirmed');
    });
  });

  describe('two things at the same moment', () => {
    it('a goal that arrives between reading and signing refuses the signature', async () => {
      const { m, hash } = await ready();
      await theirs(m, [goal(m, 'away')]);
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.recordChanged'));
      expect(await rowsOf(m)).toEqual([]);
    });

    it('a goal and a signature: it never stands on what was not seen', async () => {
      const { m } = await ready();
      for (let round = 0; round < 12; round++) {
        const { recordHash } = await stateOf(m);
        const [signed, sent] = await Promise.all([
          sign(m, 'home', m.home, recordHash),
          theirs(m, [goal(m, 'away')]),
        ]);
        expect(outcomes(sent)).toEqual(['applied']);
        if (signed.status !== 200) says('scoring.recordChanged')(signed);
        // Whichever came first: the goal removed the signature, or stopped it.
        expect(await rowsOf(m)).toEqual([]);
        expect(await verificationOf(m)).toBe('provisional');
      }
    });

    it('two signatures: both count, and one of the same side once', async () => {
      for (let round = 0; round < 4; round++) {
        const { m, hash } = await ready();
        const answers = await Promise.all([
          sign(m, 'home', m.home, hash),
          sign(m, 'away', m.away, hash),
          sign(m, 'home', m.home, hash),
        ]);
        expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
        expect(await verificationOf(m)).toBe('confirmed');
        expect(await rowsOf(m)).toHaveLength(2);
      }
    });

    it('one person for both teams: one counts', async () => {
      const { m, hash } = await ready();
      await link(m.home, m.awayId);
      const answers = await Promise.all([
        sign(m, 'home', m.home, hash),
        sign(m, 'away', m.home, hash),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(await rowsOf(m)).toHaveLength(1);
    });

    it("a signature and an admin's change: no signature is left on the old record", async () => {
      for (let round = 0; round < 4; round++) {
        const { m, hash } = await ready();
        await sign(m, 'home', m.home, hash).expect(200);
        const typed = { home: { score: 5 }, away: { score: 4 } };
        const [signed, set] = await Promise.all([
          sign(m, 'away', m.away, hash),
          web('put', `/fixtures/${m.fixtureId}/result`, typed),
        ]);
        expect(set.status).toBe(200);
        expect([200, 409]).toContain(signed.status);
        expect(await rowsOf(m)).toEqual([]);
        expect(await verificationOf(m)).toBeNull();
      }
    });

    it('a flag and the second signature: never confirmed with an open disagreement', async () => {
      for (let round = 0; round < 4; round++) {
        const m = await finished((x) => [lineup(x, 'away'), goal(x, 'away')]);
        await ours(m, [done('home')]);
        const { state } = await theirs(m, [done('away')]);
        await sign(m, 'home', m.home, state.recordHash).expect(200);
        const about = state.events.find((e) => !e.voided)?.clientId ?? '';
        const [signed] = await Promise.all([
          sign(m, 'away', m.away, state.recordHash),
          ours(m, [flagOn(about, 'home')]),
        ]);
        expect([200, 409]).toContain(signed.status);
        expect(await verificationOf(m)).toBe('provisional');
      }
    });
  });

  describe('confirmed by the league', () => {
    const REASON = 'Zqreason: seen by the referee';

    it('an admin confirms with a reason, also when a side is not done', async () => {
      const m = await finished();
      await ours(m, [done('home')]);
      const { recordHash } = await stateOf(m);
      const res = await confirm(m, { reason: `  ${REASON} `, recordHash }).expect(200);
      expect(res.body).toMatchObject({ verification: 'league', recordHash });
      expect((await stateOf(m, m.away)).signOffs).toMatchObject([
        { role: 'LEAGUE', method: 'league', name: 'Owner Ncube', reason: REASON },
      ]);
    });

    it('leaves a signature that is there', async () => {
      const { m, hash } = await ready();
      await sign(m, 'home', m.home, hash).expect(200);
      await confirm(m, { reason: REASON, recordHash: hash }).expect(200);
      expect((await rowsOf(m)).map((r) => r.role).sort()).toEqual(['HOME_TEAM', 'LEAGUE']);
      await sign(m, 'away', m.away, hash).expect(409).expect(says('scoring.finished'));
      await confirm(m, { reason: REASON, recordHash: hash })
        .expect(409)
        .expect(says('scoring.finished'));
    });

    it('is for admins, of what they saw, with a reason and no open flags', async () => {
      const m = await mkMatch();
      const entry = goal(m, 'away');
      await theirs(m, [lineup(m, 'away'), entry]);
      const { state } = await ours(m, [...homeOps(m), flagOn(entry.opId, 'home')]);
      const body = { reason: REASON, recordHash: state.recordHash };
      for (const u of [scorer, m.home]) await confirm(m, body, u).expect(403);
      for (const reason of [undefined, '', '   ', 'x'.repeat(201), 'a\nb']) {
        await confirm(m, { ...body, reason }).expect(400);
      }
      await confirm(m, { ...body, recordHash: 'a'.repeat(64) })
        .expect(409)
        .expect(says('scoring.recordChanged'));
      await confirm(m, body).expect(409).expect(says('scoring.flagsOpen'));
      expect(await rowsOf(m)).toEqual([]);
      const both = await confirmed();
      await confirm(both.m, { reason: REASON, recordHash: both.hash })
        .expect(409)
        .expect(says('scoring.finished'));
    });

    it('people with limited teams change nothing any more', async () => {
      const { m } = await byLeague();
      const [event] = (await stateOf(m)).events;
      const ref = { eventId: event?.id };
      const ops = [
        ...[goal(m, 'home'), op('void', ref), goal(m, 'home', { replaces: ref })],
        ...[lineup(m, 'home', 2), flagOn(randomUUID(), 'home'), op('finish')],
      ];
      expect(outcomes(await ours(m, ops))).toEqual(ops.map(() => 'rejected scoring.finished'));
      const manager = await member('TEAM_MANAGER', 'Manager');
      await link(manager, m.homeId);
      const path = `/fixtures/${m.fixtureId}/lineups/${m.homeId}`;
      const refused = await web('put', path, { entries: [] }, manager).expect(409);
      says('scoring.finished')(refused);
      expect(await verificationOf(m)).toBe('league');
      expect((await stateOf(m)).officialScore).toEqual({ home: 1, away: 0 });
    });

    it.each(['a scorer on a phone', 'an admin on the web'])('%s can', async (who) => {
      const { m } = await byLeague();
      if (who === 'an admin on the web') {
        const body = { type: 'goal', teamId: m.awayId, playerId: m.q1, period: 1, clockMs: 9 };
        await web('post', `/fixtures/${m.fixtureId}/events`, body).expect(201);
      } else {
        const take = { take: ['away'] };
        expect(outcomes(await neutral(m, [goal(m, 'away')], take))).toEqual(['applied']);
      }
      expect(await verificationOf(m)).toBe('provisional');
      expect(await rowsOf(m)).toEqual([]);
      expect((await stateOf(m)).officialScore).toEqual({ home: 1, away: 1 });
    });

    describe('one phone recorded it, and no referee came', () => {
      /** The league's scorer recorded the home team only, so the away side is free. */
      async function onePhone() {
        const m = await mkMatch('football', true);
        const { state } = await neutral(m, homeOps(m));
        const { recordHash } = state;
        const { body } = await confirm(m, { reason: REASON, recordHash }).expect(200);
        expect(body).toMatchObject({ verification: 'league', twoTeam: false });
        return m;
      }
      async function expectSettled(m: Match) {
        const state = await stateOf(m);
        expect(state).toMatchObject({
          ...{ verification: 'league', twoTeam: false, officialScore: { home: 1, away: 0 } },
          signOffs: [{ role: 'LEAGUE', method: 'league', reason: REASON }],
        });
        expect(state.seats.map((s) => s.side)).toEqual(['home']);
        // What everybody sees.
        expect(publicVerification(await row(m))).toBe('confirmed');
      }

      it('a late phone of the other team, with goals and `done`, leaves it so', async () => {
        const m = await onePhone();
        const late = await theirs(m, [goal(m, 'away'), goal(m, 'away'), done('away')]);
        expect(outcomes(late)).toEqual(late.results.map(() => 'rejected scoring.finished'));
        await expectSettled(m);
      });

      it.each(['take', 'cover'])('so does `%s`, and the batch goes on', async (how) => {
        const m = await onePhone();
        expect((await theirs(m, [], { [how]: ['away'] })).results).toEqual([]);
        const late = await theirs(m, [goal(m, 'away')], { [how]: ['away'] });
        expect(outcomes(late)).toEqual(['rejected scoring.finished']);
        await expectSettled(m);
      });

      it('nor does somebody of the home team get to cover the free side', async () => {
        const m = await onePhone();
        const late = await ours(m, [goal(m, 'away'), done('away')], { cover: ['away'] });
        // Not stored: their phone keeps it, and says that it does not count.
        const refused = 'forbidden away scoring.teamForbidden';
        expect(outcomes(late)).toEqual([refused, refused]);
        await expectSettled(m);
      });

      it('nor does `take` move a side or the clock from another phone', async () => {
        const m = await onePhone();
        const { state } = await ours(m, [], { take: ['home', 'clock'] });
        expect(state).toMatchObject({ clockPhone: null, verification: 'league' });
        expect(state.seats).toMatchObject([{ side: 'home', deviceId: 'phone-n' }]);
      });

      it('a scorer still takes a side, and changes it', async () => {
        const m = await onePhone();
        const other = { deviceId: 'phone-n2' };
        const { state } = await sync(m, scorer, other, [], { take: ['home', 'away'] });
        expect(state.seats.map((s) => s.deviceId)).toEqual(['phone-n2', 'phone-n2']);
        expect(state.verification).toBe('league');
        expect(outcomes(await sync(m, scorer, other, [goal(m, 'away')]))).toEqual(['applied']);
        expect(await verificationOf(m)).toBe('provisional');
        expect(await rowsOf(m)).toEqual([]);
      });
    });
  });

  describe('the referee signs first', () => {
    it('a required referee comes before the teams, and is part of what they sign', async () => {
      const { m, hash } = await ready(true);
      await appoint(m, 'T Moyo');
      expect(await stateOf(m)).toMatchObject({ refereeMustSign: true, recordHash: hash });
      await sign(m, 'home', m.home, hash).expect(409).expect(says('scoring.refereeFirst'));
      const before = await stateRow(m);
      const res = await refereeSign(m, m.home, ' T Moyo ', hash).expect(200);
      const state = res.body as StateBody;
      expect(refereeOf(state)).toEqual({
        ...{ role: 'REFEREE', method: 'typed', name: 'T Moyo', userId: m.home.user.id },
        ...{ reason: null, appointedName: 'T Moyo', side: 'home' },
        signedAt: expect.any(String) as string,
      });
      expect(state.recordHash).toMatch(/^[0-9a-f]{64}$/);
      expect(state.recordHash).not.toBe(hash);
      expect(state.verification).toBe('provisional');
      expect(state.revision).toBe(before.revision + 1);
      expect(await rowsOf(m)).toMatchObject([
        { role: 'REFEREE', deviceId: 'phone-home', side: 'home', recordHash: hash },
      ]);
      // The hash of before is another record now.
      await sign(m, 'away', m.away, hash).expect(409).expect(says('scoring.recordChanged'));
      await sign(m, 'home', m.home, state.recordHash).expect(200);
      await sign(m, 'away', m.away, state.recordHash).expect(200);
      expect(await verificationOf(m)).toBe('confirmed');
    });

    it('the first thing in the way is another: done comes before the referee', async () => {
      const m = await finished(undefined, undefined, true);
      const { state } = await ours(m, [done('home')]);
      await sign(m, 'home', m.home, state.recordHash).expect(409).expect(says('scoring.notDone'));
    });

    it('without the setting the teams sign without a referee', async () => {
      const { m } = await confirmed();
      expect(await stateOf(m)).toMatchObject({ refereeMustSign: false, verification: 'confirmed' });
    });

    it('a stand-in’s name is kept with the name of the appointed referee', async () => {
      const { m, hash } = await ready();
      const official = await appoint(m, 'T Moyo');
      const { body } = await refereeSign(m, m.away, 'S Dube', hash).expect(200);
      const first = body as StateBody;
      expect(refereeOf(first)).toMatchObject({
        ...{ name: 'S Dube', appointedName: 'T Moyo', side: 'away' },
      });
      // What counts is who was appointed then, and another appointment cancels nothing.
      await web('patch', `/officials/${official}`, { fullName: 'Other' }).expect(200);
      await web('put', `/fixtures/${m.fixtureId}/officials`, []).expect(200);
      const now = await stateOf(m);
      expect(refereeOf(now)).toMatchObject({ appointedName: 'T Moyo' });
      expect(now.recordHash).toBe(first.recordHash);
      const again = await refereeSign(m, m.away, 'S Dube', first.recordHash).expect(200);
      expect(refereeOf(again.body as StateBody)).toMatchObject({ appointedName: null });
    });

    it('an answer that was lost: the same request again changes nothing', async () => {
      const { m, hash } = await ready();
      const { body } = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
      const { revision, recordHash } = body as StateBody;
      await sign(m, 'away', m.away, recordHash).expect(200);
      const again = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
      expect(again.body).toMatchObject({ revision: revision + 1, recordHash });
      expect((await rowsOf(m)).map((r) => r.role).sort()).toEqual(['AWAY_TEAM', 'REFEREE']);
      // Another name, or somebody else, is not the same request.
      for (const [u, name] of [
        [m.home, 'S Dube'],
        [m.away, 'T Moyo'],
      ] as const) {
        await refereeSign(m, u, name, hash).expect(409).expect(says('scoring.recordChanged'));
      }
    });

    it('a new name removes the signatures of both teams', async () => {
      const { m, hash } = await ready();
      const { body } = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
      const { recordHash } = body as StateBody;
      await sign(m, 'home', m.home, recordHash).expect(200);
      await sign(m, 'away', m.away, recordHash).expect(200);
      expect(await verificationOf(m)).toBe('confirmed');
      const after = (await refereeSign(m, m.away, 'S Dube', recordHash).expect(200))
        .body as StateBody;
      expect(after.signOffs).toMatchObject([{ role: 'REFEREE', name: 'S Dube', side: 'away' }]);
      expect(after.verification).toBe('provisional');
      expect(after.recordHash).not.toBe(recordHash);
    });

    it('a referee who comes after a team did removes that signature', async () => {
      const { m, hash } = await ready();
      await sign(m, 'home', m.home, hash).expect(200);
      const { body } = await refereeSign(m, m.away, 'T Moyo', hash).expect(200);
      expect((body as StateBody).signOffs.map((s) => s.role)).toEqual(['REFEREE']);
    });

    it('needs both done, no open flags, and the record that was seen', async () => {
      const m = await finished((x) => [lineup(x, 'away'), goal(x, 'away')]);
      const { recordHash } = await stateOf(m);
      await refereeSign(m, m.home, 'T Moyo', recordHash)
        .expect(409)
        .expect(says('scoring.notDone'));
      await ours(m, [done('home')]);
      const { state } = await theirs(m, [done('away')]);
      const about = state.events.find((e) => !e.voided)?.clientId ?? '';
      const flag = flagOn(about, 'home');
      await ours(m, [flag]);
      await refereeSign(m, m.home, 'T Moyo', recordHash)
        .expect(409)
        .expect(says('scoring.flagsOpen'));
      await refereeSign(m, m.home, 'T Moyo', 'b'.repeat(64))
        .expect(409)
        .expect(says('scoring.recordChanged'));
      await ours(m, [op('withdrawFlag', { flagOpId: flag.opId })]);
      for (const name of ['', '  ', 'x'.repeat(121), 'a\nb', 7, null]) {
        await refereeSign(m, m.home, name, recordHash).expect(400);
      }
      await refereeSign(m, m.home, 'x'.repeat(120), recordHash).expect(200);
    });

    it('needs a match of two teams that is over, with a result of its entries', async () => {
      const m = await mkMatch();
      await ours(m, [clock(), goal(m, 'home')]);
      const none = 'a'.repeat(64);
      await refereeSign(m, m.home, 'R', none).expect(409).expect(says('scoring.notFinished'));
      const one = await mkMatch();
      const { state } = await neutral(one, homeOps(one));
      await refereeSign(one, scorer, 'R', state.recordHash ?? none)
        .expect(409)
        .expect(says('scoring.flagNotTwoTeam'));
      const { m: typed, hash } = await ready();
      const result = { home: { score: 2 }, away: { score: 0 } };
      await web('put', `/fixtures/${typed.fixtureId}/result`, result).expect(200);
      await refereeSign(typed, typed.home, 'R', hash)
        .expect(409)
        .expect(says('scoring.resultEntered'));
    });

    it('is for those with a seat, admins and neutral scorers', async () => {
      const { m, hash } = await ready();
      const colleague = await member('TEAM_SCORER', 'Colleague');
      await link(colleague, m.homeId);
      await refereeSign(m, colleague, 'R', hash).expect(403).expect(says('scoring.teamForbidden'));
      await refereeSign(m, await member('TEAM_SCORER', 'Nobody'), 'R', hash).expect(403);
      await refereeSign(m, await member('FAN', 'Fan'), 'R', hash).expect(403);
      const by = async (u: RegisteredUser, recordHash: string | null) =>
        (await refereeSign(m, u, 'R', recordHash).expect(200)).body as StateBody;
      const first = await by(scorer, hash);
      expect(refereeOf(first)).toMatchObject({ side: null });
      expect(refereeOf(await by(owner, first.recordHash))).toMatchObject({ side: null });
      // The link is gone, and with it the right, although the phone still has its seat.
      await db.teamAssignment.deleteMany({ where: { userId: m.home.user.id } });
      await refereeSign(m, m.home, 'R', hash).expect(403);
    });

    it('names the team of whoever records both sides', async () => {
      const m = await mkMatch();
      const { state } = await ours(m, [...homeOps(m), done('home'), done('away')], {
        cover: ['away'],
      });
      expect(state.seats.map((s) => s.kind)).toEqual(['team', 'covering']);
      const { body } = await refereeSign(m, m.home, 'R', state.recordHash).expect(200);
      expect(refereeOf(body as StateBody)).toMatchObject({ side: 'home' });
    });

    it('names the team of a phone that only stands in for the other one', async () => {
      const m = await mkMatch();
      const second = await member('TEAM_SCORER', 'Second');
      await link(second, m.homeId);
      await ours(m, homeOps(m).slice(0, 2));
      await sync(m, second, { deviceId: 'phone-2' }, [lineup(m, 'away'), goal(m, 'away')], {
        cover: ['away'],
      });
      await ours(m, [...homeOps(m).slice(2), done('home')]);
      const { state } = await sync(m, second, { deviceId: 'phone-2' }, [done('away')]);
      const { body } = await refereeSign(m, second, 'R', state.recordHash).expect(200);
      expect(refereeOf(body as StateBody)).toMatchObject({ side: 'home' });
      expect(await rowsOf(m)).toMatchObject([{ deviceId: 'phone-2' }]);
    });

    it('names the side of the only phone of somebody who is linked to both teams', async () => {
      const m = await mkMatch();
      await ours(m, [...homeOps(m), done('home')]);
      await theirs(m, [lineup(m, 'away')]);
      await link(m.away, m.homeId);
      const { state } = await theirs(m, [done('away')]);
      const { body } = await refereeSign(m, m.away, 'R', state.recordHash).expect(200);
      expect(refereeOf(body as StateBody)).toMatchObject({ side: 'away' });
    });

    it('a change of the record removes the referee’s signature too', async () => {
      const { m, hash } = await ready(true);
      const { body } = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
      await sign(m, 'home', m.home, (body as StateBody).recordHash).expect(200);
      const { state } = await theirs(m, [goal(m, 'away')]);
      expect(state).toMatchObject({ signOffs: [], refereeMustSign: true });
      await sign(m, 'home', m.home, state.recordHash)
        .expect(409)
        .expect(says('scoring.refereeFirst'));
    });

    it('a new flag leaves it: the record is the same', async () => {
      const { m, hash } = await ready();
      const { body } = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
      const { recordHash, events } = body as StateBody;
      await sign(m, 'home', m.home, recordHash).expect(200);
      await sign(m, 'away', m.away, recordHash).expect(200);
      const flag = flagOn(events.find((e) => !e.voided)?.clientId ?? '', 'away');
      const { state } = await theirs(m, [flag]);
      expect(state).toMatchObject({ verification: 'provisional', recordHash });
      expect(state.signOffs.map((s) => s.role)).toEqual(['REFEREE']);
    });

    it('after the league confirmed, only admins and neutral scorers change it', async () => {
      const { m, hash } = await byLeague();
      await refereeSign(m, m.home, 'R', hash).expect(409).expect(says('scoring.finished'));
      const { body } = await refereeSign(m, scorer, 'R', hash).expect(200);
      expect(body).toMatchObject({ verification: 'provisional', signOffs: [{ role: 'REFEREE' }] });
    });

    it('an admin confirms without a referee', async () => {
      const { m, hash } = await ready(true);
      await confirm(m, { reason: 'No referee came', recordHash: hash }).expect(200);
      expect(await verificationOf(m)).toBe('league');
    });

    it('a new name and a team’s signature at once: never signed for another referee', async () => {
      for (let round = 0; round < 4; round++) {
        const { m, hash } = await ready();
        const { body } = await refereeSign(m, m.home, 'T Moyo', hash).expect(200);
        const { recordHash } = body as StateBody;
        const [signed, named] = await Promise.all([
          sign(m, 'away', m.away, recordHash),
          refereeSign(m, m.home, 'S Dube', recordHash),
        ]);
        expect(named.status).toBe(200);
        expect([200, 409]).toContain(signed.status);
        expect((await rowsOf(m)).map((r) => r.role)).toEqual(['REFEREE']);
      }
    });
  });

  describe('the setting and matches with a result', () => {
    it('a match keeps the setting that it got its result with', async () => {
      const { m, hash } = await ready();
      await setting(m, true);
      expect(await stateOf(m)).toMatchObject({ refereeMustSign: false });
      await sign(m, 'home', m.home, hash).expect(200);
      // Made again from its entries, it is still the same match.
      const { state } = await theirs(m, [goal(m, 'away')]);
      expect(state).toMatchObject({ refereeMustSign: false, officialScore: { home: 1, away: 1 } });
      await sign(m, 'home', m.home, state.recordHash).expect(200);

      const { m: strict, hash: seen } = await ready(true);
      await setting(strict, false);
      await sign(strict, 'home', strict.home, seen)
        .expect(409)
        .expect(says('scoring.refereeFirst'));
      // Cleared, it has none, and takes over what is set by then.
      const path = `/fixtures/${strict.fixtureId}/result`;
      await web('delete', path).expect(200);
      expect((await row(strict)).refereeMustSign).toBeNull();
      expect(await stateOf(strict)).toMatchObject({ refereeMustSign: false });
      await web('post', `${path}/from-events`, {}).expect(200);
      expect((await row(strict)).refereeMustSign).toBe(false);
    });

    it('a typed result never waits for a referee', async () => {
      const m = await mkMatch('football', true);
      const result = { home: { score: 2 }, away: { score: 0 } };
      await web('put', `/fixtures/${m.fixtureId}/result`, result).expect(200);
      expect(await verificationOf(m)).toBeNull();
      expect(await stateOf(m)).toMatchObject({ refereeMustSign: false, recordHash: null });
      // Made from the entries after all, it does.
      await web('post', `/fixtures/${m.fixtureId}/result/from-events`, {}).expect(200);
      expect(await verificationOf(m)).toBe('provisional');
    });
  });

  describe('one phone, and the referee must sign', () => {
    const signOff = (role: string, name: string) =>
      op('signOff', { role, name, homeScore: 1, awayScore: 0 });

    it('is provisional and waits until the referee’s name is typed', async () => {
      const m = await mkMatch('football', true);
      await appoint(m, 'T Moyo');
      const { state } = await neutral(m, [...homeOps(m), signOff('HOME_CAPTAIN', 'C')]);
      expect(state).toMatchObject({ verification: 'provisional', twoTeam: false });
      const waiting = await http()
        .get(`/v1/orgs/${orgId}/scoring/waiting`)
        .set(...as(owner))
        .expect(200);
      const item = (waiting.body as WaitingBody).items.find((i) => i.id === m.fixtureId);
      expect(item).toMatchObject({
        ...{ refereeMissing: true, notDone: [], notSigned: [], openFlags: 0 },
      });
      const signed = await neutral(m, [signOff('REFEREE', 's  dube')]);
      expect(signed.state.verification).toBe('onePhone');
      expect(refereeOf(signed.state)).toMatchObject({ name: 's  dube', appointedName: 'T Moyo' });
      // A change takes the name away again.
      expect((await neutral(m, [goal(m, 'home')])).state).toMatchObject({
        ...{ verification: 'provisional', signOffs: [] },
      });
    });

    it('an admin confirms it instead, for what they saw', async () => {
      const m = await mkMatch('football', true);
      const { state } = await neutral(m, homeOps(m));
      const body = { reason: 'No referee came', recordHash: 'a'.repeat(64) };
      await confirm(m, body).expect(409).expect(says('scoring.recordChanged'));
      const { recordHash } = state;
      const res = await confirm(m, { ...body, recordHash }).expect(200);
      expect(res.body).toMatchObject({ verification: 'league' });
      expect((await neutral(m, [goal(m, 'home')])).state).toMatchObject({
        ...{ verification: 'provisional', signOffs: [] },
      });
    });

    it('is not confirmed with a score that its entries no longer make, until a new finish', async () => {
      const m = await mkMatch('football', true);
      const before = (await neutral(m, homeOps(m))).state;
      const { state } = await neutral(m, [goal(m, 'home')]);
      expect(state).toMatchObject({
        ...{ verification: 'provisional', officialScore: { home: 1, away: 0 }, homeScore: 2 },
        ...{ resultStale: true, recordHash: null },
      });
      const body = { reason: 'No referee came', recordHash: before.recordHash };
      await confirm(m, body).expect(409).expect(says('scoring.finishAgain'));
      expect(await rowsOf(m)).toEqual([]);
      const again = (await neutral(m, [op('finish')])).state;
      expect(again).toMatchObject({ resultStale: false, officialScore: { home: 2, away: 0 } });
      await confirm(m, { ...body, recordHash: again.recordHash }).expect(200);
      expect(await verificationOf(m)).toBe('league');
    });

    it('nor when the entries make no result at all', async () => {
      const m = await mkMatch('basketball', true);
      const basket = (side: Side) => goal(m, side, { type: 'twoPointer' });
      const { state } = await neutral(m, [
        ...[lineup(m, 'home'), lineup(m, 'away'), clock(), basket('home'), op('finish')],
      ]);
      expect(state).toMatchObject({ verification: 'provisional', resultStale: false });
      expect((await neutral(m, [basket('away')])).state).toMatchObject({ resultStale: true });
      await confirm(m, { reason: 'Why', recordHash: state.recordHash })
        .expect(409)
        .expect(says('scoring.finishAgain'));
    });

    it('is confirmed when an entry came after the result that changes nothing of it', async () => {
      const m = await mkMatch('football', true);
      await neutral(m, homeOps(m));
      const { state } = await neutral(m, [goal(m, 'home', { type: 'yellowCard' })]);
      expect(state).toMatchObject({ resultStale: false, officialScore: { home: 1, away: 0 } });
      await confirm(m, { reason: 'Why', recordHash: state.recordHash }).expect(200);
    });

    it('is as before without the setting, and cannot be confirmed', async () => {
      const m = await mkMatch();
      const { state } = await neutral(m, homeOps(m));
      expect(state).toMatchObject({ verification: null, recordHash: null });
      await confirm(m, { reason: 'Why', recordHash: 'a'.repeat(64) })
        .expect(409)
        .expect(says('scoring.flagNotTwoTeam'));
    });
  });

  it('the pack has the officials by name, and says who may type sign-offs', async () => {
    const m = await mkMatch();
    await appoint(m, 'T Moyo');
    const both = await member('TEAM_SCORER', 'Both');
    await link(both, m.homeId);
    await link(both, m.awayId);
    const packOf = async (u: RegisteredUser) => (await call(m, '', u).expect(200)).body as object;
    const officials = [{ role: 'REFEREE', name: 'T Moyo' }];
    expect(await packOf(m.away)).toMatchObject({ officials, everyTeam: false });
    expect(await packOf(both)).toMatchObject({ officials, everyTeam: false });
    expect(await packOf(scorer)).toMatchObject({ officials, everyTeam: true });
    expect(await packOf(owner)).toMatchObject({ officials, everyTeam: true });
  });

  describe('the waiting list', () => {
    const waiting = async (u = owner, status = 200) =>
      (
        await http()
          .get(`/v1/orgs/${orgId}/scoring/waiting`)
          .set(...as(u))
          .expect(status)
      ).body as WaitingBody;
    const itemOf = async (m: Match) => (await waiting()).items.find((i) => i.id === m.fixtureId);

    it('says what each provisional match waits for', async () => {
      const m = await mkMatch();
      const entry = goal(m, 'away');
      await theirs(m, [lineup(m, 'away'), entry]);
      expect(await itemOf(m)).toBeUndefined();
      await ours(m, [...homeOps(m), flagOn(entry.opId, 'home'), done('home')]);
      expect(await itemOf(m)).toMatchObject({
        ...{ home: { id: m.homeId }, competitionName: expect.any(String) as string },
        ...{ openFlags: 1, notDone: ['away'], notSigned: ['home', 'away'], resultProblem: null },
      });
      const { m: other, hash } = await ready();
      await sign(other, 'away', other.away, hash).expect(200);
      expect(await itemOf(other)).toMatchObject({ openFlags: 0, notDone: [], notSigned: ['home'] });
      await sign(other, 'home', other.home, hash).expect(200);
      expect(await itemOf(other)).toBeUndefined();
      const { m: strict, hash: seen } = await ready(true);
      expect(await itemOf(strict)).toMatchObject({ refereeMissing: true });
      await refereeSign(strict, strict.home, 'R', seen).expect(200);
      expect(await itemOf(strict)).toMatchObject({ refereeMissing: false });
    });

    it('has the oldest first, at most 100, and says when there are more', async () => {
      const m = await finished();
      const { organisationId, divisionId, homeTeamId, awayTeamId } = await row(m);
      const create = (n: number) =>
        db.fixture.createMany({
          data: Array.from({ length: n }, (_, i) => ({
            ...{ organisationId, divisionId, homeTeamId, awayTeamId, round: 2 },
            ...{ status: 'COMPLETED' as const, verification: 'provisional' as const },
            kickoffAt: new Date(Date.UTC(2020, 0, 1) - i * HOUR),
          })),
        });
      await create(99);
      const full = await waiting();
      expect(full.items).toHaveLength(100);
      const [first] = await db.fixture.findMany({
        where: { organisationId, verification: 'provisional' },
        orderBy: { kickoffAt: 'asc' },
        take: 1,
      });
      expect(full.items[0]).toMatchObject({ id: first?.id, notDone: [] });
      expect(full.more).toBe(true);
      await db.fixture.deleteMany({ where: { divisionId, round: 2 } });
      expect((await waiting()).more).toBe(false);
    });

    it('is for admins', async () => {
      const u = await member('TEAM_MANAGER', 'Manager');
      await waiting(u, 403);
      await waiting(scorer, 403);
    });
  });

  describe('who follows a match, and who has it open', () => {
    const typed = { role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 };
    /** The jobs that `work` queues for the followers. */
    const newsAfter = async (m: Match, work: () => Promise<unknown>) => {
      // What came before is on its way until then.
      await sleep(200);
      await news.obliterate({ force: true });
      await work();
      await sleep(200);
      return newsOf(m);
    };
    /** How often `work` tells the open pages. */
    const toldBy = async (m: Match, work: () => Promise<unknown>) => {
      const changed = jest.spyOn(app.get(LivePublisher), 'changed');
      await work();
      const { length } = changed.mock.calls.filter(([, id]) => id === m.fixtureId);
      changed.mockRestore();
      return length;
    };
    /** Recorded by one phone, and finished. */
    const alone = async (refereeMustSign: boolean) => {
      const m = await mkMatch('football', refereeMustSign);
      const lineups = [lineup(m, 'home'), lineup(m, 'away')];
      await neutral(m, [...lineups, clock(), goal(m, 'home'), op('finish')]);
      return m;
    };

    it('confirming or changing a provisional result sends no message', async () => {
      const { m, hash } = await ready(true);
      const again = async () => {
        const entry = goal(m, 'away');
        await theirs(m, [entry]);
        const { state } = await ours(m, [flagOn(entry.opId, 'home')]);
        const flagId = state.flags[0]?.id ?? '';
        await call(m, `/flags/${flagId}/decision`, owner, { outcome: 'upheld' }).expect(200);
      };
      const changes: Record<string, () => Promise<unknown>> = {
        'a late goal, and one that an admin removes': again,
        'the end of the match on the other phone': () => theirs(m, [goal(m, 'away'), op('finish')]),
        'the signatures': async () => {
          const { recordHash } = await stateOf(m);
          expect(recordHash).not.toBe(hash);
          await refereeSign(m, m.home, 'R', recordHash).expect(200);
          const signed = (await stateOf(m)).recordHash;
          await sign(m, 'home', m.home, signed).expect(200);
          await sign(m, 'away', m.away, signed).expect(200);
          expect(await verificationOf(m)).toBe('confirmed');
        },
      };
      for (const [what, change] of Object.entries(changes)) {
        expect([what, await newsAfter(m, change)]).toEqual([what, []]);
      }
      const { m: other, hash: seen } = await ready();
      const byAdmin = () => confirm(other, { reason: 'Why', recordHash: seen }).expect(200);
      expect(await newsAfter(other, byAdmin)).toEqual([]);
    });

    it('a change of a confirmed result is told once, and the next ones are not', async () => {
      const { m } = await confirmed();
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual(['fullTime']);
      expect(await verificationOf(m)).toBe('provisional');
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual([]);
    });

    it('also when the result could not be made again at once', async () => {
      const { m } = await confirmed();
      jest.spyOn(app.get(ResultsService), 'renewIn').mockRejectedValue(new Error('a deadlock'));
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual([]);
      jest.restoreAllMocks();
      expect(await newsAfter(m, () => stateOf(m))).toEqual(['fullTime']);
    });

    it('of one phone it stays as it was, until the referee is missing', async () => {
      const change = (m: Match) => () => neutral(m, [goal(m, 'home'), op('finish')]);
      const m = await alone(false);
      expect(await newsAfter(m, change(m))).toEqual(['fullTime']);
      expect(await newsAfter(m, change(m))).toEqual(['fullTime']);

      const strict = await alone(true);
      expect(await verificationOf(strict)).toBe('provisional');
      expect(await newsAfter(strict, change(strict))).toEqual([]);
      const signOff = op('signOff', { ...typed, homeScore: 2 });
      expect(await newsAfter(strict, () => neutral(strict, [signOff]))).toEqual([]);
      expect(await verificationOf(strict)).toBe('onePhone');
      expect(await newsAfter(strict, change(strict))).toEqual(['fullTime']);
      expect(await newsAfter(strict, change(strict))).toEqual([]);
    });

    it('a late goal that makes it a match of two teams is told', async () => {
      const m = await alone(false);
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual(['fullTime']);
      expect(await verificationOf(m)).toBe('provisional');
    });

    it('a side that is taken before the late goal does not hide it', async () => {
      const m = await alone(false);
      const take = { take: ['away'] };
      expect(await newsAfter(m, () => theirs(m, [], take))).toEqual([]);
      expect(await verificationOf(m)).toBe('provisional');
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual(['fullTime']);
      expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual([]);
    });

    it('nor does a change that leaves the score alone', async () => {
      const card = (m: Match) => goal(m, 'away', { type: 'yellowCard' });
      const changes = [(m: Match) => [card(m)], (m: Match) => [lineup(m, 'away')]];
      for (const change of changes) {
        const { m } = await confirmed();
        expect(await newsAfter(m, () => theirs(m, change(m)))).toEqual([]);
        expect(await verificationOf(m)).toBe('provisional');
        expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual(['fullTime']);
        expect(await newsAfter(m, () => theirs(m, [goal(m, 'away')]))).toEqual([]);
      }
      // Whoever read "provisional" is not told, whatever came before.
      const { m } = await ready();
      for (const op of [card(m), goal(m, 'away')]) {
        expect(await newsAfter(m, () => theirs(m, [op]))).toEqual([]);
      }
    });

    it('a result that is typed or cleared is another one: nothing is left to tell', async () => {
      const typeIt = { home: { score: 1 }, away: { score: 0 } };
      for (const [method, body] of [['put', typeIt], ['delete']] as const) {
        const { m } = await confirmed();
        await theirs(m, [goal(m, 'away', { type: 'yellowCard' })]);
        expect((await stateRow(m)).tellCorrection).toBe(true);
        await web(method, `/fixtures/${m.fixtureId}/result`, body).expect(200);
        expect((await stateRow(m)).tellCorrection).toBe(false);
      }
    });

    it('the first end of a match on a phone is told, whatever the web did before', async () => {
      const m = await mkMatch();
      await theirs(m, [lineup(m, 'away')]);
      await ours(m, [lineup(m, 'home'), clock(), goal(m, 'home')]);
      await web('post', `/fixtures/${m.fixtureId}/result/from-events`).expect(200);
      expect(await newsAfter(m, () => ours(m, [op('finish')]))).toEqual(['fullTime']);
    });

    it('an open page hears of what it can show, once, and of nothing else', async () => {
      const m = await finished((x) => [lineup(x, 'away'), goal(x, 'away')]);
      const about = (await stateOf(m)).events.find((e) => e.clientId)?.clientId ?? '';
      const entry = goal(m, 'away');
      const flag = flagOn(entry.opId, 'home');
      let hash: string | null = null;
      const steps: [string, number, () => Promise<unknown>][] = [
        ['a late goal', 1, () => theirs(m, [entry])],
        ['the same again, for the first answer may be lost', 1, () => theirs(m, [entry])],
        ['a flag on a provisional result', 0, () => ours(m, [flag])],
        [
          'a dismissed flag',
          0,
          async () => {
            const id = (await stateOf(m)).flags[0]?.id ?? '';
            await call(m, `/flags/${id}/decision`, owner, { outcome: 'dismissed' }).expect(200);
          },
        ],
        ['a side that is done', 0, () => ours(m, [done('home')])],
        ['the other side', 0, () => theirs(m, [done('away')])],
        [
          'the first signature',
          0,
          async () => {
            hash = (await stateOf(m)).recordHash;
            await sign(m, 'home', m.home, hash).expect(200);
          },
        ],
        ['the second signature', 1, () => sign(m, 'away', m.away, hash).expect(200)],
        ['a flag on a confirmed result', 1, () => ours(m, [flagOn(about, 'home')])],
      ];
      for (const [what, times, step] of steps) {
        expect([what, await toldBy(m, step)]).toEqual([what, times]);
      }
      expect(await verificationOf(m)).toBe('provisional');
    });

    it('and of a match that becomes one of two teams, and of the name of its referee', async () => {
      const m = await alone(false);
      const cover = { cover: ['away'] };
      expect(await toldBy(m, () => ours(m, [], cover))).toBe(1);
      expect(await verificationOf(m)).toBe('provisional');
      const strict = await alone(true);
      expect(await toldBy(strict, () => neutral(strict, [op('signOff', typed)]))).toBe(1);
      const free = await alone(false);
      expect(await toldBy(free, () => neutral(free, [op('signOff', typed)]))).toBe(0);
    });
  });

  it('no public answer, socket message, log or audit row holds a signer, a reason or a hash', async () => {
    const REASON = 'Zqreason';
    const { m, hash } = await ready();
    await db.user.update({ where: { id: m.home.user.id }, data: { displayName: 'Zqsigner' } });
    const hashes = [hash];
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
    try {
      await listener.psubscribe('*');
      await appoint(m, 'Zqappointed');
      const named = await refereeSign(m, m.home, 'Zqreferee', hash).expect(200);
      hashes.push((named.body as StateBody).recordHash ?? '');
      // The phone it was typed on stays here too.
      expect(refereeOf(named.body as StateBody)).not.toHaveProperty('deviceId');
      await sign(m, 'home', m.home, hashes[1] ?? '').expect(200);
      await confirm(m, { reason: REASON, recordHash: hashes[1] }).expect(200);
      await sleep(200);
    } finally {
      listener.disconnect();
      jest.restoreAllMocks();
    }
    expect(heard.some((text) => text.includes(m.fixtureId))).toBe(true);
    const audits = await db.auditLog.findMany({ where: { organisationId: orgId } });
    const all = JSON.stringify([heard, written, audits, await news.getJobs()]);
    for (const secret of [REASON, 'Zqsigner', 'Zqreferee', 'Zqappointed', ...hashes])
      expect(all).not.toContain(secret);
    const own = audits.filter((a) => a.entityId === m.fixtureId);
    expect(own.filter((a) => a.action.startsWith('match.')).map((a) => [a.action, a.data])).toEqual(
      expect.arrayContaining([
        ['match.refereeSign', { side: 'home' }],
        ['match.sign', { side: 'home' }],
        ['match.confirm', { outcome: 'league' }],
      ]),
    );
  });

  const flagOpOf = (state: StateBody) =>
    (state.flags[0] as unknown as { opId: string } | undefined)?.opId;
});
