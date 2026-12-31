import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type Role } from '@ss/db';
import Redis from 'ioredis';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { JoinService } from '../src/scoring/join.service';
import { SyncService } from '../src/scoring/sync.service';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

type Side = 'home' | 'away';
type Op = { opId: string; at: number; kind: string } & Record<string, unknown>;
interface StateBody {
  homeScore: number;
  awayScore: number;
  recordHash: string | null;
  verification: string | null;
  seats: { side: Side; deviceId: string; kind: string }[];
  signOffs: { role: string; name: string; side: Side | null; userId: string | null }[];
}
interface SyncBody {
  results: { opId: string; outcome: string; part?: string; error?: string }[];
  state: StateBody;
}
interface PackBody {
  squads: Record<Side, { playerId: string }[]>;
  mySides: Side[];
  teamSides: Side[];
  everyTeam: boolean;
  byCode: boolean;
  orgName: string;
  state: StateBody;
}
interface Match {
  seasonId: string;
  homeId: string;
  awayId: string;
  fixtureId: string;
  p1: string;
  q1: string;
}

const HOUR = 3_600_000;
const HALF = 45 * 60_000;
const BAD_CODE = { message: 'scoring.badCode' };
const NOT_FOUND = { message: 'orgs.notFound' };
const TEAM_FORBIDDEN = 'scoring.teamForbidden';

describe('Match codes for stand-in scorers', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let orgId: string;
  let otherOwner: RegisteredUser;
  let otherOrgId: string;
  let seq = 0;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;
  /** Every join of these tests comes from an address of its own. */
  const address = () => `10.${++seq % 250}.${Date.now() % 250}.${Math.floor(Math.random() * 250)}`;

  async function post(path: string, body: object, u = owner): Promise<string> {
    const res = await http()
      .post(`/v1/orgs${path}`)
      .set(...as(u))
      .send(body)
      .expect(201);
    return (res.body as { id: string }).id;
  }
  const inOrg = (path: string, body: object) => post(`/${orgId}${path}`, body);
  const newOrg = (u: RegisteredUser) =>
    post('', { type: 'LEAGUE', name: 'Codes', slug: uniqueSlug('codes'), countryCode: 'ZW' }, u);
  /** Somebody who belongs to no organisation. */
  const outsider = (name = 'Stand In') => registerUser(app, undefined, name);
  const give = (u: RegisteredUser, ...roles: Role[]) =>
    db.membership.createMany({
      data: roles.map((role) => ({ userId: u.user.id, organisationId: orgId, role })),
    });
  const member = async (...roles: Role[]) => {
    const u = await outsider('Member');
    await give(u, ...roles);
    return u;
  };
  const link = (u: RegisteredUser, teamId: string) =>
    db.teamAssignment.create({ data: { organisationId: orgId, teamId, userId: u.user.id } });

  async function mkMatch(): Promise<Match> {
    const competitionId = await inOrg('/competitions', { name: uname('Cup'), sport: 'football' });
    const seasonId = await inOrg(`/competitions/${competitionId}/seasons`, {
      name: uname('Season'),
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const divisionId = await inOrg(`/seasons/${seasonId}/divisions`, { name: uname('Div') });
    const mkTeam = () => inOrg('/teams', { name: uname('Team'), sport: 'football', gender: 'MEN' });
    const [homeId, awayId] = [await mkTeam(), await mkTeam()];
    await http()
      .put(`/v1/orgs/${orgId}/divisions/${divisionId}/teams`)
      .set(...as(owner))
      .send({ teamIds: [homeId, awayId] })
      .expect(200);
    const fixtureId = await inOrg(`/divisions/${divisionId}/fixtures`, {
      ...{ round: 1, homeTeamId: homeId, awayTeamId: awayId },
      ...{ kickoffDate: '2027-04-03', kickoffTime: '15:00' },
    });
    return { seasonId, homeId, awayId, fixtureId, p1: await mkPlayer(), q1: await mkPlayer() };
  }
  const mkPlayer = (fields: object = {}) =>
    inOrg('/players', {
      ...{ firstName: 'Tendai', lastName: uname('Moyo'), gender: 'MALE' },
      ...fields,
    });
  const teamOf = (m: Match, side: Side) => (side === 'home' ? m.homeId : m.awayId);
  const kickOff = (m: Match, kickoffAt: Date) =>
    db.fixture.update({ where: { id: m.fixtureId }, data: { kickoffAt } });
  /** The match kicked off so long ago that its codes have run out. */
  const runOut = (m: Match) => kickOff(m, new Date(Date.now() - 24 * HOUR - 1000));

  const url = (m: Match, path = '', org = orgId) =>
    `/v1/orgs/${org}/scoring/fixtures/${m.fixtureId}${path}`;
  const call = (m: Match, path: string, u: RegisteredUser, body?: object, org = orgId) => {
    const at = url(m, path, org);
    const req = body === undefined ? http().get(at) : http().post(at).send(body);
    return req.set(...as(u));
  };
  const makeCode = (m: Match, side: Side, u = owner) =>
    call(m, '/codes', u, { teamId: teamOf(m, side) });
  const codeOf = async (m: Match, side: Side, u = owner) =>
    ((await makeCode(m, side, u).expect(201)).body as { code: string }).code;
  const cancel = (m: Match, side: Side, u = owner) =>
    http()
      .delete(url(m, `/codes/${teamOf(m, side)}`))
      .set(...as(u));
  const codesOf = async (m: Match, u = owner) =>
    (await call(m, '/codes', u).expect(200)).body as {
      teamId: string;
      hasCode: boolean;
      joined: number;
      expiresAt: string;
    }[];
  const join = (u: RegisteredUser, body: unknown, ip = address()) =>
    http()
      .post('/v1/scoring/join')
      .set(...as(u))
      .set('x-forwarded-for', ip)
      .send(body as object);
  /** Somebody from outside who has joined for the team. */
  async function standIn(m: Match, side: Side, name?: string): Promise<RegisteredUser> {
    const u = await outsider(name);
    await join(u, { code: await codeOf(m, side) }).expect(200);
    return u;
  }
  const grantsOf = (m: Match) => db.matchGrant.findMany({ where: { fixtureId: m.fixtureId } });

  const op = (kind: string, fields: object = {}): Op => ({
    ...{ opId: randomUUID(), at: Date.now(), kind },
    ...fields,
  });
  const goal = (m: Match, side: Side): Op =>
    op('event', {
      ...{ type: 'goal', teamId: teamOf(m, side), playerId: side === 'home' ? m.p1 : m.q1 },
      ...{ period: 1, clockMs: 60_000 },
    });
  const lineup = (m: Match, side: Side): Op =>
    op('lineup', {
      teamId: teamOf(m, side),
      entries: [{ playerId: side === 'home' ? m.p1 : m.q1, starter: true, shirtNumber: 9 }],
    });
  const clock = (fields: object = {}): Op =>
    op('clock', { period: 1, running: true, periodEnded: false, elapsedMs: 0, ...fields });
  const done = (side: Side): Op => op('done', { side });
  const send = (m: Match, u: RegisteredUser, ops: Op[], extra: object = {}, org = orgId) =>
    call(m, '/sync', u, { deviceId: u.user.id, sentAt: Date.now(), ops, ...extra }, org);
  const sync = async (m: Match, u: RegisteredUser, ops: Op[], extra: object = {}) =>
    (
      await send(m, u, ops, extra).expect((res) => {
        if (res.status !== 200) throw new Error(JSON.stringify(res.body));
      })
    ).body as SyncBody;
  const outcomes = (body: SyncBody) =>
    body.results.map((r) => [r.outcome, r.part, r.error].filter(Boolean).join(' '));
  const packOf = async (m: Match, u: RegisteredUser) =>
    (await call(m, '', u).expect(200)).body as PackBody;

  /** Runs `then` once the server has answered this many operations of the next batch. */
  function after(count: number, then: () => Promise<unknown>): void {
    const service = app.get(SyncService) as unknown as {
      answer(...args: unknown[]): Promise<unknown>;
    };
    const answer = service.answer.bind(service);
    let answered = 0;
    jest.spyOn(service, 'answer').mockImplementation(async (...args) => {
      const result = await answer(...args);
      if (++answered === count) await then();
      return result;
    });
  }

  /** The home side plays and ends the match; both have entered everything. */
  async function ready(m: Match, home: RegisteredUser, away: RegisteredUser): Promise<string> {
    await sync(m, away, [lineup(m, 'away')]);
    await sync(m, home, [
      lineup(m, 'home'),
      clock(),
      goal(m, 'home'),
      clock({ running: false, periodEnded: true, elapsedMs: HALF }),
      clock({ period: 2 }),
      clock({ period: 2, running: false, periodEnded: true, elapsedMs: HALF }),
      op('finish'),
      done('home'),
    ]);
    return (await sync(m, away, [done('away')])).state.recordHash ?? '';
  }
  const sign = (m: Match, side: Side, u: RegisteredUser, recordHash: string | null) =>
    call(m, '/sign', u, { side, recordHash });

  beforeAll(async () => {
    app = await createApp(loadConfig({ ...process.env, TRUST_PROXY: '1' }));
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app, undefined, 'Owner Ncube');
    orgId = await newOrg(owner);
    otherOwner = await registerUser(app);
    otherOrgId = await newOrg(otherOwner);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe('making and cancelling a code', () => {
    it('gives the code once and stores only its hash', async () => {
      const m = await mkMatch();
      const { body } = await makeCode(m, 'home').expect(201);
      const { code, expiresAt } = body as { code: string; expiresAt: string };
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
      const { kickoffAt } = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      expect(expiresAt).toBe(new Date(kickoffAt.getTime() + 24 * HOUR).toISOString());
      const rows = await db.matchJoinCode.findMany({ where: { fixtureId: m.fixtureId } });
      // Whoever has the table alone can't try all the codes against it.
      const { JWT_ACCESS_SECRET } = loadConfig();
      const key = hkdfSync('sha256', JWT_ACCESS_SECRET, '', 'sports-score match code', 32);
      const codeHash = createHmac('sha256', Buffer.from(key)).update(code).digest('hex');
      expect(rows).toMatchObject([{ teamId: m.homeId, codeHash, createdById: owner.user.id }]);
      expect(JSON.stringify(rows)).not.toContain(createHash('sha256').update(code).digest('hex'));
      expect(JSON.stringify(rows)).not.toContain(code);
      const res = await call(m, '/codes', owner).expect(200);
      expect(res.text).not.toContain(code);
      expect(res.body).toEqual([
        { teamId: m.homeId, hasCode: true, joined: 0, expiresAt },
        { teamId: m.awayId, hasCode: false, joined: 0, expiresAt },
      ]);
    });

    it('is for admins, and for a team manager of that team', async () => {
      const m = await mkMatch();
      const manager = await member('TEAM_MANAGER');
      await link(manager, m.homeId);
      await codeOf(m, 'home', manager);
      expect((await codesOf(m, manager)).map((c) => c.teamId)).toEqual([m.homeId]);
      await makeCode(m, 'away', manager).expect(403).expect({ message: 'orgs.forbidden' });
      await codeOf(m, 'away');
      await cancel(m, 'away', manager).expect(403);
      await cancel(m, 'home', manager).expect(204);

      const teamScorer = await member('TEAM_SCORER');
      await link(teamScorer, m.homeId);
      // Acting for every team as a scorer gives no more than the link does.
      const both = await member('SCORER', 'TEAM_MANAGER');
      await link(both, m.homeId);
      await makeCode(m, 'away', both).expect(403);
      await codeOf(m, 'home', both);
      for (const u of [teamScorer, await member('SCORER'), await member('FAN')]) {
        await makeCode(m, 'home', u).expect(403);
        await cancel(m, 'home', u).expect(403);
        await call(m, '/codes', u).expect(403);
      }
      for (const u of [await outsider(), otherOwner, await standIn(m, 'home')]) {
        await makeCode(m, 'home', u).expect(404).expect(NOT_FOUND);
        await cancel(m, 'home', u).expect(404).expect(NOT_FOUND);
        await call(m, '/codes', u).expect(404).expect(NOT_FOUND);
      }
      expect((await codesOf(m)).map((c) => c.hasCode)).toEqual([true, true]);
    });

    it('is for a team of the match only', async () => {
      const [m, other] = [await mkMatch(), await mkMatch()];
      const wrong = { message: 'fixtures.teamNotInFixture' };
      await call(m, '/codes', owner, { teamId: other.homeId }).expect(400).expect(wrong);
      await http()
        .delete(url(m, `/codes/${other.homeId}`))
        .set(...as(owner))
        .expect(400);
      await call(m, '/codes', otherOwner, { teamId: m.homeId }, otherOrgId)
        .expect(404)
        .expect({ message: 'fixtures.notFound' });
    });

    it('a new code replaces the old one, and who has joined stays in', async () => {
      const m = await mkMatch();
      const old = await codeOf(m, 'home');
      const first = await outsider();
      await join(first, { code: old }).expect(200);
      const next = await codeOf(m, 'home');
      expect(next).not.toBe(old);
      await join(await outsider(), { code: old })
        .expect(404)
        .expect(BAD_CODE);
      await join(await outsider(), { code: next }).expect(200);
      await call(m, '/state', first).expect(200);
      expect((await codesOf(m))[0]).toMatchObject({ hasCode: true, joined: 2 });
    });

    it('cancelling ends the code and every access for that team, and no other', async () => {
      const m = await mkMatch();
      const first = await standIn(m, 'home');
      // From an earlier code, too.
      const code = await codeOf(m, 'home');
      const away = await standIn(m, 'away');
      await cancel(m, 'home').expect(204);
      await cancel(m, 'home').expect(204);
      await join(await outsider(), { code })
        .expect(404)
        .expect(BAD_CODE);
      await call(m, '', first).expect(404).expect(NOT_FOUND);
      await call(m, '', away).expect(200);
      expect(await codesOf(m)).toMatchObject([
        { hasCode: false, joined: 0 },
        { hasCode: true, joined: 1 },
      ]);
    });

    it('lasts until 24 hours after the kickoff as it is now', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const u = await outsider();
      await join(u, { code }).expect(200);

      await runOut(m);
      await join(await outsider(), { code })
        .expect(404)
        .expect(BAD_CODE);
      for (const path of ['', '/state']) await call(m, path, u).expect(404).expect(NOT_FOUND);
      await send(m, u, [goal(m, 'home')])
        .expect(404)
        .expect(NOT_FOUND);
      await makeCode(m, 'away').expect(409).expect({ message: 'scoring.codeTooLate' });
      expect(await joined(u)).toEqual([]);

      // Played later after all.
      await kickOff(m, new Date(Date.now() - 23 * HOUR));
      await call(m, '', u).expect(200);
      await join(await outsider(), { code }).expect(200);
      await codeOf(m, 'away');
    });

    it.each(['CANCELLED', 'ABANDONED'] as const)('works by the kickoff when %s', async (status) => {
      const m = await mkMatch();
      await db.fixture.update({ where: { id: m.fixtureId }, data: { status } });
      await call(m, '', await standIn(m, 'home')).expect(200);
    });
  });

  describe('joining', () => {
    it('needs an account', async () => {
      await http().post('/v1/scoring/join').send({ code: 'ABCD2345' }).expect(401);
      await http().get('/v1/scoring/joined').expect(401);
    });

    it('takes small letters, spaces and the hyphen', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'away');
      const typed = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `;
      const res = await join(await outsider(), { code: typed }).expect(200);
      expect(res.body).toEqual({ orgId, fixtureId: m.fixtureId, teamId: m.awayId });
    });

    it('answers the same whatever is wrong', async () => {
      const m = await mkMatch();
      const cancelled = await codeOf(m, 'home');
      await cancel(m, 'home').expect(204);
      const late = await mkMatch();
      const expired = await codeOf(late, 'home');
      await runOut(late);
      const bodies = [
        { code: 'ABCD2345' },
        { code: cancelled },
        { code: expired },
        ...[{ code: 'ABC' }, { code: '' }, { code: 12345678 }, { code: null }, { code: ['A'] }],
        ...[{}, [], { code: 'ABCD2345', more: 1 }, { code: 'A'.repeat(5000) }],
      ];
      for (const body of bodies) {
        const res = await join(await outsider(), body).expect(404);
        expect(res.body).toEqual(BAD_CODE);
      }
    });

    it('stores nothing for whoever may record the team anyway', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const linked = await member('TEAM_SCORER');
      await link(linked, m.homeId);
      for (const u of [owner, await member('SCORER'), linked]) {
        await join(u, { code }).expect(200);
      }
      expect(await grantsOf(m)).toEqual([]);
      // Nor does an admin sign for a team by it.
      const pack = await packOf(m, owner);
      expect(pack).toMatchObject({ teamSides: [], everyTeam: true, byCode: false });
    });

    it('refuses whoever acts for the other team, once the code proved right', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const linked = await member('TEAM_MANAGER');
      await link(linked, m.awayId);
      const both = { message: 'scoring.otherTeam' };
      const away = await standIn(m, 'away');
      for (const u of [linked, away]) {
        await join(u, { code: 'ABCD2345' }).expect(404).expect(BAD_CODE);
        await join(u, { code }).expect(409).expect(both);
      }
      expect((await grantsOf(m)).map((g) => g.teamId)).toEqual([m.awayId]);
      // A link without a team role gives nothing, so it is in nobody's way.
      const fan = await member('FAN');
      await link(fan, m.awayId);
      await join(fan, { code }).expect(200);
    });

    it('with the codes of both teams at once, gets one of them', async () => {
      const m = await mkMatch();
      const codes = [await codeOf(m, 'home'), await codeOf(m, 'away')];
      const u = await outsider();
      const answers = await Promise.all(codes.map((code) => join(u, { code }).then((r) => r)));
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await grantsOf(m)).toHaveLength(1);
    });

    it('twice changes nothing', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const u = await outsider();
      for (let i = 0; i < 2; i++) await join(u, { code }).expect(200);
      expect(await grantsOf(m)).toHaveLength(1);
      const audits = await db.auditLog.findMany({ where: { entityId: m.fixtureId } });
      expect(audits.filter((a) => a.action === 'matchCode.join')).toHaveLength(1);
    });

    it('keeps the code out of the log, the audit rows and Redis', async () => {
      const m = await mkMatch();
      const written: string[] = [];
      for (const stream of [process.stdout, process.stderr]) {
        jest.spyOn(stream, 'write').mockImplementation((text) => {
          written.push(String(text));
          return true;
        });
      }
      const listener = new Redis(loadConfig().REDIS_URL, { maxRetriesPerRequest: null });
      const heard: string[] = [];
      const monitor = await listener.monitor();
      monitor.on('monitor', (_time, args: string[]) => heard.push(args.join(' ')));
      let code: string;
      let hash = '';
      const u = await outsider('Zqstandin');
      try {
        code = await codeOf(m, 'home');
        const row = await db.matchJoinCode.findFirst({ where: { fixtureId: m.fixtureId } });
        hash = row?.codeHash ?? '';
        await join(u, { code }).expect(200);
        await join(u, { code: `${code}X` }).expect(404);
        await cancel(m, 'home').expect(204);
        await cancel(m, 'home').expect(204);
        await join(u, { code }).expect(404);
      } finally {
        monitor.disconnect();
        listener.disconnect();
        jest.restoreAllMocks();
      }
      const audits = await db.auditLog.findMany({
        where: { entityId: m.fixtureId, action: { startsWith: 'matchCode.' } },
        orderBy: { createdAt: 'asc' },
      });
      const data = { teamId: m.homeId };
      expect(audits).toMatchObject([
        { action: 'matchCode.create', actorUserId: owner.user.id, entity: 'Fixture', data },
        { action: 'matchCode.join', actorUserId: u.user.id, entity: 'Fixture', data },
        { action: 'matchCode.cancel', actorUserId: owner.user.id, entity: 'Fixture', data },
      ]);
      // Redis did count.
      expect(heard.length).toBeGreaterThan(0);
      const kept = JSON.stringify([audits, heard, written]);
      expect(hash).toHaveLength(64);
      for (const secret of [code, code.toLowerCase(), hash, 'Zqstandin']) {
        expect(kept).not.toContain(secret);
      }
    });

    it('the eleventh attempt in a minute gives 429, whatever the ones before it were', async () => {
      // A minute that has just begun.
      const start = Math.ceil(Date.now() / 60_000) * 60_000;
      jest.spyOn(Date, 'now').mockReturnValue(start);
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const u = await outsider();
      for (let i = 0; i < 10; i++) {
        const body = i % 3 === 0 ? { code } : i % 3 === 1 ? { code: 'ABCD2345' } : {};
        await join(u, body).expect(i % 3 === 0 ? 200 : 404);
      }
      const res = await join(u, { code }).expect(429);
      expect(res.body).toEqual({ message: 'rate.limited' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Somebody else is not in the way of it.
      await join(await outsider(), { code }).expect(200);
      await http()
        .get('/v1/scoring/joined')
        .set(...as(u))
        .expect(200);
    });

    it('600 an hour from one address, however many accounts it has', async () => {
      const start = Math.ceil(Date.now() / HOUR) * HOUR;
      jest.spyOn(Date, 'now').mockReturnValue(start);
      const ip = address();
      const { REDIS_URL, QUEUE_PREFIX } = loadConfig();
      const redis = new Redis(REDIS_URL);
      // All but one of them were made.
      await redis.set(`${QUEUE_PREFIX}:rl:join:${ip}:${start / HOUR}`, 599, 'EX', 3600);
      redis.disconnect();
      await join(await outsider(), { code: 'ABCD2345' }, ip).expect(404);
      const u = await outsider();
      const res = await join(u, { code: 'ABCD2345' }, ip).expect(429);
      expect(res.headers['retry-after']).toBe('3600');
      await join(u, { code: 'ABCD2345' }).expect(404);
    });
  });

  describe('removing somebody, a role or a team link', () => {
    const removeRole = (u: RegisteredUser, role: Role, by = owner) =>
      http()
        .delete(`/v1/orgs/${orgId}/members/${u.user.id}/roles/${role}`)
        .set(...as(by))
        .then((res) => expect(res.status).toBe(204));
    const setTeams = (u: RegisteredUser, ...teamIds: string[]) =>
      http()
        .put(`/v1/orgs/${orgId}/members/${u.user.id}/teams`)
        .set(...as(owner))
        .send({ teamIds })
        .expect(200);
    const manager = async (...teamIds: string[]) => {
      const u = await member('TEAM_MANAGER');
      for (const teamId of teamIds) await link(u, teamId);
      return u;
    };
    const works = async (code: string) => {
      const { status } = await join(await outsider(), { code });
      return status === 200;
    };

    it('a manager takes no code along for later, and leaves in who has joined', async () => {
      const [m, later] = [await mkMatch(), await mkMatch()];
      const u = await manager(m.homeId, later.homeId);
      const codes = [await codeOf(m, 'home', u), await codeOf(later, 'home', u)];
      const others = await codeOf(m, 'away');
      const colleague = await outsider();
      await join(colleague, { code: codes[0] }).expect(200);
      await removeRole(u, 'TEAM_MANAGER');
      for (const code of codes) {
        await join(u, { code }).expect(404).expect(BAD_CODE);
        expect(await works(code)).toBe(false);
      }
      expect(await works(others)).toBe(true);
      await call(m, '/state', colleague).expect(200);
      expect((await codesOf(m))[0]).toMatchObject({ hasCode: false, joined: 1 });
      // And an admin can still put them out.
      await cancel(m, 'home').expect(204);
      await call(m, '/state', colleague).expect(404);
    });

    it('an access from before a link does not outlive it', async () => {
      const [m, other] = [await mkMatch(), await mkMatch()];
      const u = await standIn(m, 'home');
      await join(u, { code: await codeOf(other, 'home') }).expect(200);
      await give(u, 'TEAM_SCORER');
      await setTeams(u, m.homeId);
      await setTeams(u);
      await call(m, '', u).expect(403);
      expect(await grantsOf(m)).toEqual([]);
      // They were never linked to that team.
      await call(other, '', u).expect(200);
    });

    it('nor when the links go with the last team role', async () => {
      const m = await mkMatch();
      const u = await standIn(m, 'home');
      await give(u, 'TEAM_SCORER', 'FAN');
      await setTeams(u, m.homeId);
      await removeRole(u, 'TEAM_SCORER');
      await call(m, '', u).expect(403);
      expect(await grantsOf(m)).toEqual([]);
    });

    it('with the last role goes every access here, and none of anybody else', async () => {
      const [m, second] = [await mkMatch(), await mkMatch()];
      const u = await standIn(m, 'home');
      const colleague = await outsider();
      const code = await codeOf(second, 'away');
      for (const one of [u, colleague]) await join(one, { code }).expect(200);
      await give(u, 'FAN', 'REFEREE');
      await removeRole(u, 'FAN');
      await call(m, '', u).expect(200);
      await removeRole(u, 'REFEREE');
      for (const match of [m, second]) await call(match, '', u).expect(404).expect(NOT_FOUND);
      expect(await joined(u)).toEqual([]);
      await call(second, '', colleague).expect(200);
    });

    it.each(['SCORER', 'LEAGUE_ADMIN', 'TEAM_SCORER'] as const)(
      'an access from before does not outlive the role %s, also for who stays a member',
      async (role) => {
        const [m, second] = [await mkMatch(), await mkMatch()];
        const u = await standIn(m, 'home');
        await join(u, { code: await codeOf(second, 'away') }).expect(200);
        await give(u, role, 'FAN');
        await removeRole(u, role);
        for (const match of [m, second]) {
          await call(match, '', u).expect(403);
          expect(await grantsOf(match)).toEqual([]);
        }
      },
    );

    /**
     * Somebody and a colleague have joined with one code, and somebody else's codes are open
     * elsewhere. After `remove` the first can't come back with the code they kept.
     */
    async function keepsNoCode(remove: (u: RegisteredUser, m: Match) => Promise<unknown>) {
      const [m, elsewhere] = [await mkMatch(), await mkMatch()];
      const [u, colleague] = [await outsider(), await outsider()];
      const code = await codeOf(m, 'home');
      const untouched = [await codeOf(m, 'away'), await codeOf(elsewhere, 'home')];
      for (const one of [u, colleague]) await join(one, { code }).expect(200);
      await remove(u, m);
      await join(u, { code }).expect(404).expect(BAD_CODE);
      expect(await works(code)).toBe(false);
      expect(await db.matchGrant.count({ where: { userId: u.user.id } })).toBe(0);
      expect(outcomes(await sync(m, colleague, [lineup(m, 'home')]))).toEqual(['applied']);
      for (const other of untouched) expect(await works(other)).toBe(true);
    }

    it('the code of an access that ends with a link ends too, whoever made it', () =>
      keepsNoCode(async (u, m) => {
        await give(u, 'TEAM_SCORER');
        await setTeams(u, m.homeId);
        await setTeams(u);
      }));

    it('and that of an access that ends with the last role', () =>
      keepsNoCode(async (u) => {
        await give(u, 'FAN');
        await removeRole(u, 'FAN');
      }));

    it('and that of an access that ends with a role that records', () =>
      keepsNoCode(async (u) => {
        await give(u, 'SCORER', 'FAN');
        await removeRole(u, 'SCORER');
      }));

    it("whoever joins with a colleague's code while the role goes cannot do so again", async () => {
      const m = await mkMatch();
      const u = await member('FAN');
      const code = await codeOf(m, 'home');
      const removal = start(() => removeRole(u, 'FAN'));
      betweenCheckAndWrite(removal.begin);
      await join(u, { code }).expect(200);
      await removal.ended();
      expect(await grantsOf(m)).toEqual([]);
      await join(u, { code }).expect(404).expect(BAD_CODE);
    });

    it('a link that still stands is not touched by it', async () => {
      const m = await mkMatch();
      const u = await member('TEAM_SCORER', 'SCORER');
      await link(u, m.homeId);
      await removeRole(u, 'SCORER');
      expect(await packOf(m, u)).toMatchObject({ teamSides: ['home'], byCode: false });
    });

    it.each(['FAN', 'PLAYER', 'REFEREE'] as const)(
      'the role %s allows no recording, so losing it ends nothing',
      async (role) => {
        const m = await mkMatch();
        const u = await standIn(m, 'home');
        await give(u, role, 'TEAM_SCORER');
        await removeRole(u, role);
        expect(await packOf(m, u)).toMatchObject({ teamSides: ['home'], byCode: true });
      },
    );

    it('unlinking a team ends the codes made for that team only', async () => {
      const m = await mkMatch();
      const u = await manager(m.homeId, m.awayId);
      const codes = [await codeOf(m, 'home', u), await codeOf(m, 'away', u)];
      await setTeams(u, m.awayId);
      expect(await Promise.all(codes.map(works))).toEqual([false, true]);
    });

    it('a code that somebody else made in its place stays', async () => {
      const m = await mkMatch();
      const u = await manager(m.homeId);
      await codeOf(m, 'home', u);
      const code = await codeOf(m, 'home');
      await removeRole(u, 'TEAM_MANAGER');
      expect(await works(code)).toBe(true);
    });

    it('keeps the codes that the roles left still allow', async () => {
      const m = await mkMatch();
      const admin = await member('LEAGUE_ADMIN', 'CLUB_ADMIN', 'TEAM_MANAGER', 'TEAM_SCORER');
      await link(admin, m.homeId);
      const codes = [await codeOf(m, 'home', admin), await codeOf(m, 'away', admin)];
      const still = () => Promise.all(codes.map(works));
      await removeRole(admin, 'CLUB_ADMIN');
      await setTeams(admin);
      expect(await still()).toEqual([true, true]);
      await setTeams(admin, m.homeId);
      await removeRole(admin, 'LEAGUE_ADMIN');
      expect(await still()).toEqual([true, false]);
      // Still linked, but a scorer makes no codes.
      await removeRole(admin, 'TEAM_MANAGER');
      expect(await still()).toEqual([false, false]);
    });

    /** Calls `then` when making a code or joining has checked, and not yet written, anything. */
    function betweenCheckAndWrite(then: () => Promise<unknown>): void {
      const service = app.get(JoinService) as unknown as {
        matchOf(...args: unknown[]): Promise<unknown>;
      };
      const matchOf = service.matchOf.bind(service);
      jest.spyOn(service, 'matchOf').mockImplementationOnce(async (...args) => {
        await then();
        return matchOf(...args);
      });
    }
    /** Starts it and goes on after a while, whether it has ended or waits for a lock. */
    function start(work: () => Promise<unknown>) {
      const started: { all: Promise<unknown> } = { all: Promise.resolve() };
      const begin = async () => {
        started.all = work();
        await Promise.race([started.all, new Promise((resolve) => setTimeout(resolve, 400))]);
      };
      return { begin, ended: () => started.all };
    }

    it('a code that is being made while the role goes is gone as well', async () => {
      const m = await mkMatch();
      const u = await manager(m.homeId);
      const removal = start(() => removeRole(u, 'TEAM_MANAGER'));
      betweenCheckAndWrite(removal.begin);
      const code = await codeOf(m, 'home', u);
      await removal.ended();
      expect(await works(code)).toBe(false);
    });

    it('whoever joins with an own code while the role goes keeps nothing', async () => {
      const m = await mkMatch();
      const u = await manager(m.homeId);
      const code = await codeOf(m, 'home', u);
      const removal = start(() => removeRole(u, 'TEAM_MANAGER'));
      betweenCheckAndWrite(removal.begin);
      await join(u, { code });
      await removal.ended();
      expect(await grantsOf(m)).toEqual([]);
      await call(m, '', u).expect(404);
    });

    it('nor does a removal that has begun let a code or an access through', async () => {
      const m = await mkMatch();
      const u = await manager(m.homeId);
      const old = await codeOf(m, 'home', u);
      const admin = await member('LEAGUE_ADMIN');
      let making: Promise<{ status: number }>;
      let joining: Promise<{ status: number }>;
      let removal: Promise<unknown>;
      const pause = () => new Promise((resolve) => setTimeout(resolve, 400));
      await db.$transaction(
        async (tx) => {
          // The audit row waits for this, when everything else of the removal is written.
          await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${admin.user.id} FOR UPDATE`;
          removal = removeRole(u, 'TEAM_MANAGER', admin);
          await pause();
          joining = join(u, { code: old }).then((res) => res);
          making = makeCode(m, 'home', u).then((res) => res);
          await pause();
        },
        { timeout: 10_000 },
      );
      await removal!;
      expect((await making!).status).toBe(403);
      expect((await joining!).status).toBe(404);
      expect(await db.matchJoinCode.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
      expect(await grantsOf(m)).toEqual([]);
    });

    it('deleting the fixtures of a division waits its turn before it locks any of them', async () => {
      const m = await mkMatch();
      await codeOf(m, 'home');
      const { divisionId } = await db.fixture.findUniqueOrThrow({ where: { id: m.fixtureId } });
      let deleting: Promise<{ status: number }>;
      await db.$transaction(async (tx) => {
        await tx.organisation.update({ where: { id: orgId }, data: { updatedAt: new Date() } });
        deleting = http()
          .delete(`/v1/orgs/${orgId}/divisions/${divisionId}/fixtures`)
          .set(...as(owner))
          .then((res) => res);
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(await tx.fixture.count({ where: { id: m.fixtureId } })).toBe(1);
        // Throws if somebody has them.
        await tx.$queryRaw`SELECT 1 FROM "Division" WHERE "id" = ${divisionId} FOR UPDATE NOWAIT`;
        await tx.$queryRaw`SELECT 1 FROM "Fixture" WHERE "id" = ${m.fixtureId} FOR UPDATE NOWAIT`;
      });
      expect((await deleting!).status).toBe(200);
      expect(await db.matchJoinCode.count({ where: { fixtureId: m.fixtureId } })).toBe(0);
    });
  });

  const joined = async (u: RegisteredUser) =>
    (
      await http()
        .get('/v1/scoring/joined')
        .set(...as(u))
        .expect(200)
    ).body as {
      org: { id: string; name: string; timezone: string };
      teamId: string;
      fixture: { id: string; competitionName: string };
    }[];

  describe('what the access gives', () => {
    it('a stand-in without membership records and signs for that team in that match', async () => {
      const m = await mkMatch();
      const [home, away] = [await standIn(m, 'home', 'Home In'), await standIn(m, 'away')];
      const hash = await ready(m, home, away);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      await sign(m, 'away', home, hash).expect(403).expect({ message: TEAM_FORBIDDEN });
      const { body } = await sign(m, 'home', home, hash).expect(200);
      expect((body as StateBody).signOffs).toMatchObject([
        { role: 'HOME_TEAM', name: 'Home In', userId: home.user.id },
      ]);
      const last = (await sign(m, 'away', away, hash).expect(200)).body as StateBody;
      expect(last.verification).toBe('confirmed');
      expect(last.seats.map((s) => `${s.side} ${s.kind}`)).toEqual(['home team', 'away team']);
    });

    it('and nothing else: no list, no other match, not by another organisation', async () => {
      const [m, other] = [await mkMatch(), await mkMatch()];
      const u = await standIn(m, 'home');
      const hash = 'a'.repeat(64);
      const tries = (at: Match, org = orgId) => [
        call(at, '', u, undefined, org),
        call(at, '/state', u, undefined, org),
        send(at, u, [goal(at, 'home')], {}, org),
        call(at, '/sign', u, { side: 'home', recordHash: hash }, org),
        call(at, '/referee-sign', u, { name: 'R', recordHash: hash }, org),
      ];
      for (const req of [...tries(other), ...tries(m, otherOrgId), ...tries(m, 'nope')]) {
        expect((await req.expect(404)).body).toEqual(NOT_FOUND);
      }
      const closed = [
        call(m, '/confirm', u, { reason: 'x', recordHash: hash }),
        call(m, '/flags/f1/decision', u, { outcome: 'upheld' }),
        http()
          .get(`/v1/orgs/${orgId}/scoring/fixtures`)
          .set(...as(u)),
      ];
      for (const req of closed) expect((await req.expect(404)).body).toEqual(NOT_FOUND);
      // Both organisations have it: the fixture is not the other one's.
      await db.membership.create({
        data: { userId: u.user.id, organisationId: otherOrgId, role: 'SCORER' },
      });
      for (const req of tries(m, otherOrgId)) {
        expect((await req.expect(404)).body).toEqual({ message: 'fixtures.notFound' });
      }
      expect(
        (
          await http()
            .get('/v1/orgs')
            .set(...as(u))
        ).body,
      ).toHaveLength(1);
      expect(await db.matchEvent.count({ where: { fixtureId: other.fixtureId } })).toBe(0);
    });

    it('a code for the away team gives no home rights, nor a way to cover without take', async () => {
      const m = await mkMatch();
      const u = await standIn(m, 'away');
      expect(outcomes(await sync(m, u, [goal(m, 'home'), lineup(m, 'home')]))).toEqual([
        `forbidden home ${TEAM_FORBIDDEN}`,
        `forbidden home ${TEAM_FORBIDDEN}`,
      ]);
      // As for a team scorer: while nobody has the side, and by name.
      const covering = await sync(m, u, [goal(m, 'home')], { take: ['home'] });
      expect(outcomes(covering)).toEqual(['applied']);
      expect(covering.state.seats).toMatchObject([{ side: 'home', kind: 'covering' }]);
      const home = await standIn(m, 'home');
      expect(outcomes(await sync(m, home, [goal(m, 'home')]))).toEqual(['applied']);
      const back = await sync(m, u, [goal(m, 'home')], { take: ['home'], cover: ['home'] });
      expect(outcomes(back)).toEqual([`forbidden home ${TEAM_FORBIDDEN}`]);
    });

    it('two people may use one code, and the second has to take the seat', async () => {
      const m = await mkMatch();
      const code = await codeOf(m, 'home');
      const [first, second] = [await outsider('First In'), await outsider()];
      for (const u of [first, second]) await join(u, { code }).expect(200);
      await sync(m, first, [goal(m, 'home')]);
      const refused = await sync(m, second, [goal(m, 'home')]);
      expect(outcomes(refused)).toEqual(['taken home']);
      expect(refused.results[0]).toMatchObject({ holderName: 'First In' });
      const taken = await sync(m, second, [goal(m, 'home')], { take: ['home'] });
      expect(outcomes(taken)).toEqual(['applied']);
    });

    it.each([
      ['cancelled', (m: Match) => cancel(m, 'home').expect(204)],
      ['run out', (m: Match) => runOut(m)],
    ])('%s in the middle of a batch, it ends at once', async (_what, end) => {
      const m = await mkMatch();
      const u = await standIn(m, 'home');
      after(1, async () => end(m));
      const ops = [goal(m, 'home'), goal(m, 'home'), goal(m, 'home')];
      const none = `forbidden home ${TEAM_FORBIDDEN}`;
      expect(outcomes(await sync(m, u, ops))).toEqual(['applied', none, none]);
      jest.restoreAllMocks();
      expect(await db.matchEvent.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
      expect(await db.scoringOp.count({ where: { fixtureId: m.fixtureId } })).toBe(1);
      await send(m, u, ops).expect(404).expect(NOT_FOUND);

      // Nothing is lost when it comes back.
      await kickOff(m, new Date(Date.now() + HOUR));
      await join(u, { code: await codeOf(m, 'home') }).expect(200);
      expect(outcomes(await sync(m, u, ops))).toEqual(['duplicate', 'applied', 'applied']);
    });

    it('ends for a covering seat as well: that side is free again', async () => {
      const m = await mkMatch();
      const u = await standIn(m, 'home');
      await sync(m, u, [goal(m, 'away')], { cover: ['away'] });
      await cancel(m, 'home').expect(204);
      const next = await standIn(m, 'home');
      const { state } = await sync(m, next, [goal(m, 'away')], { cover: ['away'] });
      expect(state.seats).toMatchObject([{ side: 'away', deviceId: next.user.id }]);
    });

    it('lets in members whose role would not, and gives them nothing beside it', async () => {
      const m = await mkMatch();
      const other = await mkMatch();
      const elsewhere = await member('TEAM_SCORER');
      await link(elsewhere, other.homeId);
      for (const [u, side] of [
        [await member('FAN'), 'home'],
        [elsewhere, 'away'],
      ] as const) {
        await join(u, { code: await codeOf(m, side) }).expect(200);
        const pack = await packOf(m, u);
        expect(pack).toMatchObject({
          ...{ mySides: [side], teamSides: [side], everyTeam: false, byCode: true },
        });
        expect(outcomes(await sync(m, u, [lineup(m, side)]))).toEqual(['applied']);
        // Not in the routes of the web, which know nothing of codes.
        await http()
          .post(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/events`)
          .set(...as(u))
          .send({ type: 'goal', teamId: teamOf(m, side), playerId: m.p1, clockMs: 1 })
          .expect(403);
        await http()
          .put(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/lineups/${teamOf(m, side)}`)
          .set(...as(u))
          .send({ entries: [] })
          .expect(403);
      }
      const fan = await member('FAN');
      await call(m, '', fan).expect(403);
    });

    it('never counts beside a link to the other team', async () => {
      const m = await mkMatch();
      const u = await standIn(m, 'home');
      await give(u, 'TEAM_SCORER');
      await link(u, m.awayId);
      expect(await packOf(m, u)).toMatchObject({ mySides: ['away'], teamSides: ['away'] });
      expect(outcomes(await sync(m, u, [goal(m, 'home'), goal(m, 'away')]))).toEqual([
        `forbidden home ${TEAM_FORBIDDEN}`,
        'applied',
      ]);
    });

    it('lets nobody sign for both teams by one code after the other', async () => {
      const m = await mkMatch();
      const [home, away] = [await standIn(m, 'home'), await standIn(m, 'away')];
      const hash = await ready(m, home, away);
      await sign(m, 'home', home, hash).expect(200);
      await cancel(m, 'home').expect(204);
      await join(home, { code: await codeOf(m, 'away') }).expect(200);
      await sign(m, 'away', home, hash).expect(409).expect({ message: 'scoring.sameSigner' });
    });

    it.each(['home', 'away'] as const)(
      'the referee who signs on the phone of the %s stand-in signs on that of this team',
      async (side) => {
        const m = await mkMatch();
        const people = { home: await standIn(m, 'home'), away: await standIn(m, 'away') };
        const recordHash = await ready(m, people.home, people.away);
        const refereeSign = (u: RegisteredUser) =>
          call(m, '/referee-sign', u, { name: 'T Moyo', recordHash });
        // Joined, but records nothing.
        const idle = await outsider();
        await join(idle, { code: await codeOf(m, side) }).expect(200);
        await refereeSign(idle).expect(403);
        const { body } = await refereeSign(people[side]).expect(200);
        expect((body as StateBody).signOffs).toMatchObject([
          { role: 'REFEREE', name: 'T Moyo', side, userId: people[side].user.id },
        ]);
      },
    );

    it('the pack has what a team scorer gets, and no more', async () => {
      const m = await mkMatch();
      const child = await mkPlayer({ dateOfBirth: '2013-08-17' });
      const bench = await mkPlayer({ lastName: uname('Zqbench') });
      const squad = (teamId: string, members: object[]) =>
        http()
          .put(`/v1/orgs/${orgId}/seasons/${m.seasonId}/teams/${teamId}/squad`)
          .set(...as(owner))
          .send({ members })
          .expect(200);
      await squad(m.homeId, [{ playerId: m.p1 }, { playerId: child }]);
      await squad(m.awayId, [{ playerId: m.q1 }, { playerId: bench }]);
      const officialId = await inOrg('/officials', {
        ...{ fullName: 'Ref Zulu', phone: '+263771234567', email: 'zqref@example.com' },
      });
      await http()
        .put(`/v1/orgs/${orgId}/fixtures/${m.fixtureId}/officials`)
        .set(...as(owner))
        .send([{ role: 'REFEREE', officialId }])
        .expect(200);
      const teamScorer = await member('TEAM_SCORER');
      await link(teamScorer, m.homeId);
      await sync(m, await standIn(m, 'away'), [lineup(m, 'away')]);

      const res = await call(m, '', await standIn(m, 'home')).expect(200);
      const pack = res.body as PackBody;
      expect(pack.squads.home.map((p) => p.playerId).sort()).toEqual([m.p1, child].sort());
      expect(pack.squads.away.map((p) => p.playerId)).toEqual([m.q1]);
      expect(res.text).not.toMatch(/2013-08-17|dateOfBirth|Zqbench|\+26377|zqref|codeHash/i);
      expect(pack).toMatchObject({ byCode: true, orgName: 'Codes' });
      const own = (await call(m, '', teamScorer).expect(200)).body as PackBody;
      expect(own.byCode).toBe(false);
      // The moments of two answers are not the same.
      const plain = ({ state, ...rest }: PackBody) => ({
        ...rest,
        byCode: null,
        state: { ...state, serverNow: null, anchorAt: null },
      });
      expect(plain(pack)).toEqual(plain(own));
    });
  });

  it('lists the matches that somebody has joined, of every organisation', async () => {
    const [m, late, gone] = [await mkMatch(), await mkMatch(), await mkMatch()];
    const u = await outsider();
    for (const [match, side] of [
      [late, 'home'],
      [m, 'away'],
      [gone, 'home'],
    ] as const) {
      await join(u, { code: await codeOf(match, side) }).expect(200);
    }
    await cancel(gone, 'home').expect(204);
    await kickOff(late, new Date('2027-05-01T13:00:00Z'));
    expect(await joined(u)).toMatchObject([
      {
        org: { id: orgId, name: 'Codes', timezone: 'Africa/Harare' },
        teamId: m.awayId,
        fixture: { id: m.fixtureId, home: { id: m.homeId }, status: 'SCHEDULED' },
      },
      { teamId: late.homeId, fixture: { id: late.fixtureId } },
    ]);
    expect(await joined(await outsider())).toEqual([]);
  });
});
