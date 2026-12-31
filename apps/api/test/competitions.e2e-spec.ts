import { localParts } from '@ss/core';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type FixtureStatus, type Role } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

interface Named {
  id: string;
  name: string;
}
interface TeamBody extends Named {
  sport: string;
  homeVenueId: string | null;
  archivedAt: string | null;
}
interface PlayerBody {
  id: string;
  firstName: string;
  lastName: string;
}
interface CompetitionBody extends Named {
  sport: string;
  archivedAt: string | null;
  organisationId?: string;
}
interface SeasonBody extends Named {
  competitionId: string;
  startsOn: string;
  endsOn: string;
  tableConfig: unknown;
}
interface DivisionBody extends Named {
  seasonId: string;
}
interface SquadBody {
  seasonId: string;
  teamId: string;
  members: {
    playerId: string;
    shirtNumber: number | null;
    position: string | null;
    player: Record<string, unknown> & { id: string };
  }[];
}
interface FixtureBody {
  id: string;
  divisionId: string;
  round: number;
  home: Named;
  away: Named;
  venue: Named | null;
  kickoffAt: string;
  status: FixtureStatus;
  homeResult: unknown;
  awayResult: unknown;
  resultSource: string | null;
  sport: string;
}
interface FixturePage {
  items: FixtureBody[];
  nextCursor: string | null;
}
interface TableConfigBody {
  columns: { key: string; labelKey: string; kind: string; expr?: string; format: string }[];
  sort: unknown[];
}

const GENERATE = {
  doubleRound: false,
  firstRoundDate: '2027-03-06',
  daysBetweenRounds: 7,
  kickoffTime: '15:00',
  useHomeVenues: false,
};

/** Code-unit order, the same on every machine. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

describe('Competitions, seasons, divisions, squads and fixtures', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let otherOwner: RegisteredUser;
  let orgId: string;
  let otherOrgId: string;
  let seq = 0;
  const members = {} as Record<Role, RegisteredUser>;
  // Rows in the other org that must never be reachable from orgId.
  let otherCompetitionId: string;
  let otherSeasonId: string;
  let otherDivisionId: string;
  let otherFixtureId: string;
  let otherTeamId: string;
  let otherPlayerId: string;
  let otherVenueId: string;
  let footballTable: TableConfigBody;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const base = () => `/v1/orgs/${orgId}`;
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;

  async function newOrg(u: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...as(u))
      .send({ type: 'LEAGUE', name: 'Comp Test', slug: uniqueSlug('comp'), countryCode: 'ZW' })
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

  const mkCompetition = (sport = 'football', org = orgId, u = owner) =>
    post<CompetitionBody>(u, org, '/competitions', { name: uname('Comp'), sport });
  const mkSeason = (competitionId: string, extra: Record<string, unknown> = {}) =>
    post<SeasonBody>(owner, orgId, `/competitions/${competitionId}/seasons`, {
      name: uname('Season'),
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
      ...extra,
    });
  const mkDivision = (seasonId: string) =>
    post<DivisionBody>(owner, orgId, `/seasons/${seasonId}/divisions`, { name: uname('Div') });
  const mkTeam = (extra: Record<string, unknown> = {}, org = orgId, u = owner) =>
    post<TeamBody>(u, org, '/teams', {
      name: uname('Team'),
      sport: 'football',
      gender: 'MEN',
      ...extra,
    });
  const mkPlayer = (extra: Record<string, unknown> = {}, org = orgId, u = owner) =>
    post<PlayerBody>(u, org, '/players', {
      firstName: 'Tendai',
      lastName: uname('Moyo'),
      gender: 'MALE',
      ...extra,
    });
  const mkVenue = (org = orgId, u = owner) =>
    post<Named>(u, org, '/venues', { name: uname('Ground') });

  async function putTeams(divisionId: string, teamIds: string[], u = owner, status = 200) {
    return http()
      .put(`${base()}/divisions/${divisionId}/teams`)
      .set(...as(u))
      .send({ teamIds })
      .expect(status);
  }

  /** A football competition, season and division with `n` fresh football teams as entries. */
  async function setup(n: number, teamExtra: Record<string, unknown> = {}) {
    const competition = await mkCompetition();
    const season = await mkSeason(competition.id);
    const division = await mkDivision(season.id);
    const teams: TeamBody[] = [];
    for (let i = 0; i < n; i++) teams.push(await mkTeam(teamExtra));
    if (n > 0)
      await putTeams(
        division.id,
        teams.map((t) => t.id),
      );
    return { competition, season, division, teams };
  }

  const generate = (divisionId: string, body: object = GENERATE, u = owner) =>
    http()
      .post(`${base()}/divisions/${divisionId}/fixtures/generate`)
      .set(...as(u))
      .send(body);

  async function generated(divisionId: string, body: object = GENERATE): Promise<FixtureBody[]> {
    const res = await generate(divisionId, body).expect(201);
    return res.body as FixtureBody[];
  }

  async function auditRows(action: string, entityId: string) {
    return db.auditLog.findMany({ where: { organisationId: orgId, action, entityId } });
  }

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
    otherOwner = await registerUser(app);
    orgId = await newOrg(owner);
    otherOrgId = await newOrg(otherOwner);
    for (const role of [
      'CLUB_ADMIN',
      'LEAGUE_ADMIN',
      'TEAM_MANAGER',
      'SCORER',
      'REFEREE',
      'PLAYER',
      'FAN',
    ] as const) {
      const u = await registerUser(app);
      await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
      members[role] = u;
    }
    // A full set of rows in the other org, including a fixture.
    const oc = await mkCompetition('football', otherOrgId, otherOwner);
    otherCompetitionId = oc.id;
    const os = await post<SeasonBody>(otherOwner, otherOrgId, `/competitions/${oc.id}/seasons`, {
      name: 'Other season',
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    otherSeasonId = os.id;
    const od = await post<DivisionBody>(otherOwner, otherOrgId, `/seasons/${os.id}/divisions`, {
      name: 'Other division',
    });
    otherDivisionId = od.id;
    const ot1 = await mkTeam({}, otherOrgId, otherOwner);
    const ot2 = await mkTeam({}, otherOrgId, otherOwner);
    otherTeamId = ot1.id;
    await http()
      .put(`/v1/orgs/${otherOrgId}/divisions/${od.id}/teams`)
      .set(...as(otherOwner))
      .send({ teamIds: [ot1.id, ot2.id] })
      .expect(200);
    const fx = await http()
      .post(`/v1/orgs/${otherOrgId}/divisions/${od.id}/fixtures/generate`)
      .set(...as(otherOwner))
      .send(GENERATE)
      .expect(201);
    otherFixtureId = (fx.body as FixtureBody[])[0]?.id ?? '';
    otherPlayerId = (await mkPlayer({}, otherOrgId, otherOwner)).id;
    otherVenueId = (await mkVenue(otherOrgId, otherOwner)).id;
    const sports = await http()
      .get('/v1/sports')
      .set(...as(owner))
      .expect(200);
    footballTable = (sports.body as { key: string; table: TableConfigBody }[]).find(
      (s) => s.key === 'football',
    )?.table as TableConfigBody;
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  // ---------------------------------------------------------- org timezone
  describe('org view', () => {
    it("includes the country's timezone", async () => {
      const res = await http()
        .get(base())
        .set(...as(owner))
        .expect(200);
      expect((res.body as { timezone: string }).timezone).toBe('Africa/Harare');
    });
  });

  // ---------------------------------------------------------- competitions
  describe('competitions', () => {
    it('creates a competition, trims, hides organisationId and audits it', async () => {
      const res = await http()
        .post(`${base()}/competitions`)
        .set(...as(owner))
        .send({ name: '  Premier League ', sport: 'football' })
        .expect(201);
      const c = res.body as CompetitionBody;
      expect(c).toMatchObject({ name: 'Premier League', sport: 'football', archivedAt: null });
      expect(c.organisationId).toBeUndefined();
      const rows = await auditRows('competition.create', c.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actorUserId).toBe(owner.user.id);
    });

    it.each(['nope', 'constructor', '__proto__', ''])('rejects sport %j', async (sport) => {
      const res = await http()
        .post(`${base()}/competitions`)
        .set(...as(owner))
        .send({ name: 'X', sport })
        .expect(400);
      if (sport !== '') expect(res.body).toEqual({ message: 'sports.unknown' });
    });

    it.each([
      ['empty name', { name: '', sport: 'football' }],
      ['blank name', { name: '   ', sport: 'football' }],
      ['long name', { name: 'x'.repeat(121), sport: 'football' }],
      ['control chars', { name: 'a\u0000b', sport: 'football' }],
      ['missing sport', { name: 'x' }],
      ['unknown property', { name: 'x', sport: 'football', organisationId: 'o' }],
    ])('rejects %s with 400', async (_n, body) => {
      await http()
        .post(`${base()}/competitions`)
        .set(...as(owner))
        .send(body)
        .expect(400);
    });

    it.each(['TEAM_MANAGER', 'SCORER', 'REFEREE', 'PLAYER', 'FAN'] as const)(
      '%s cannot create (403)',
      async (role) => {
        await http()
          .post(`${base()}/competitions`)
          .set(...as(members[role]))
          .send({ name: 'x', sport: 'football' })
          .expect(403);
      },
    );

    it.each(['CLUB_ADMIN', 'LEAGUE_ADMIN'] as const)('%s can create', async (role) => {
      await http()
        .post(`${base()}/competitions`)
        .set(...as(members[role]))
        .send({ name: uname('Cup'), sport: 'rugby' })
        .expect(201);
    });

    it('lists sorted by name, any member may read, and never lists another org', async () => {
      const tag = Date.now().toString(36);
      const second = await post<CompetitionBody>(owner, orgId, '/competitions', {
        name: `Bbb ${tag}`,
        sport: 'football',
      });
      const a = await post<CompetitionBody>(owner, orgId, '/competitions', {
        name: `Aaa ${tag}`,
        sport: 'football',
      });
      const list = await http()
        .get(`${base()}/competitions`)
        .set(...as(members.FAN))
        .expect(200);
      const items = list.body as CompetitionBody[];
      expect(Array.isArray(items)).toBe(true);
      expect(items.map((c) => c.id)).toContain(a.id);
      expect(items.map((c) => c.id)).not.toContain(otherCompetitionId);
      const ids = items.map((c) => c.id);
      expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(second.id));
    });

    it('gets one; foreign, missing and malformed ids are 404 competitions.notFound', async () => {
      const c = await mkCompetition('netball');
      const got = await http()
        .get(`${base()}/competitions/${c.id}`)
        .set(...as(members.FAN))
        .expect(200);
      expect(got.body).toMatchObject({ id: c.id, sport: 'netball' });
      for (const id of [otherCompetitionId, 'clnotarealid0000000000000', '%27x', 'a'.repeat(65)]) {
        const res = await http()
          .get(`${base()}/competitions/${id}`)
          .set(...as(owner))
          .expect(404);
        expect(res.body).toEqual({ message: 'competitions.notFound' });
      }
    });
  });

  // --------------------------------------------------------------- seasons
  describe('seasons', () => {
    let competition: CompetitionBody;
    beforeAll(async () => {
      competition = await mkCompetition();
    });

    it('creates a season with dates as YYYY-MM-DD, null tableConfig and an audit row', async () => {
      const res = await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(owner))
        .send({ name: ' 2027 ', startsOn: '2027-03-01', endsOn: '2027-11-30' })
        .expect(201);
      const s = res.body as SeasonBody;
      expect(s).toMatchObject({
        name: '2027',
        competitionId: competition.id,
        startsOn: '2027-03-01',
        endsOn: '2027-11-30',
        tableConfig: null,
      });
      expect((s as unknown as { organisationId?: string }).organisationId).toBeUndefined();
      expect(await auditRows('season.create', s.id)).toHaveLength(1);
    });

    it('allows one-day seasons but rejects endsOn before startsOn (seasons.invalidDates)', async () => {
      await mkSeason(competition.id, { startsOn: '2027-05-05', endsOn: '2027-05-05' });
      const res = await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(owner))
        .send({ name: uname('S'), startsOn: '2027-05-06', endsOn: '2027-05-05' })
        .expect(400);
      expect(res.body).toEqual({ message: 'seasons.invalidDates' });
    });

    it.each([
      ['impossible day', '2027-02-30'],
      ['month 13', '2027-13-01'],
    ])('rejects an %s (seasons.invalidDates)', async (_n, startsOn) => {
      const res = await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(owner))
        .send({ name: uname('S'), startsOn, endsOn: '2028-01-01' })
        .expect(400);
      expect(res.body).toEqual({ message: 'seasons.invalidDates' });
    });

    it.each([
      ['not padded', { startsOn: '2027-3-1' }],
      ['with time', { startsOn: '2027-03-01T00:00:00Z' }],
      ['number', { startsOn: 20270301 }],
      ['missing endsOn', { endsOn: undefined }],
      ['empty name', { name: '' }],
      ['long name', { name: 'x'.repeat(121) }],
    ])('rejects %s with 400', async (_n, patch) => {
      await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(owner))
        .send({ name: uname('S'), startsOn: '2027-03-01', endsOn: '2027-11-30', ...patch })
        .expect(400);
    });

    it('409 seasons.duplicate for the same name in a competition; ok in another', async () => {
      const name = uname('Dup');
      await mkSeason(competition.id, { name });
      const res = await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(owner))
        .send({ name, startsOn: '2027-03-01', endsOn: '2027-11-30' })
        .expect(409);
      expect(res.body).toEqual({ message: 'seasons.duplicate' });
      const other = await mkCompetition();
      await mkSeason(other.id, { name });
    });

    it('404 competitions.notFound for a foreign competition (body is not leaked)', async () => {
      const res = await http()
        .post(`${base()}/competitions/${otherCompetitionId}/seasons`)
        .set(...as(owner))
        .send({ name: 'x', startsOn: '2027-03-01', endsOn: '2027-11-30' })
        .expect(404);
      expect(res.body).toEqual({ message: 'competitions.notFound' });
      await http()
        .get(`${base()}/competitions/${otherCompetitionId}/seasons`)
        .set(...as(owner))
        .expect(404);
    });

    it('lists a competition seasons, newest first, to any member', async () => {
      const c = await mkCompetition();
      const a = await mkSeason(c.id, { startsOn: '2026-03-01', endsOn: '2026-11-30' });
      const b = await mkSeason(c.id, { startsOn: '2027-03-01', endsOn: '2027-11-30' });
      const res = await http()
        .get(`${base()}/competitions/${c.id}/seasons`)
        .set(...as(members.FAN))
        .expect(200);
      expect((res.body as SeasonBody[]).map((s) => s.id)).toEqual([b.id, a.id]);
    });

    it('gets a season; foreign or malformed ids are 404 seasons.notFound', async () => {
      const s = await mkSeason(competition.id);
      const got = await http()
        .get(`${base()}/seasons/${s.id}`)
        .set(...as(members.REFEREE))
        .expect(200);
      expect(got.body).toMatchObject({
        id: s.id,
        competitionId: competition.id,
        tableConfig: null,
      });
      for (const id of [otherSeasonId, 'clnotarealid0000000000000', "x'y"]) {
        const res = await http()
          .get(`${base()}/seasons/${id}`)
          .set(...as(owner))
          .expect(404);
        expect(res.body).toEqual({ message: 'seasons.notFound' });
      }
    });

    it('only admins create seasons', async () => {
      await http()
        .post(`${base()}/competitions/${competition.id}/seasons`)
        .set(...as(members.SCORER))
        .send({ name: 'x', startsOn: '2027-03-01', endsOn: '2027-11-30' })
        .expect(403);
    });
  });

  // ---------------------------------------------------------- table config
  describe('PUT /seasons/:seasonId/table-config', () => {
    const put = (seasonId: string, body: unknown, u = owner) =>
      http()
        .put(`${base()}/seasons/${seasonId}/table-config`)
        .set(...as(u))
        .send(body as object);

    const withPts = (expr: string): TableConfigBody => ({
      ...footballTable,
      columns: footballTable.columns.map((c) => (c.key === 'PTS' ? { ...c, expr } : c)),
    });

    it('stores a valid config and audits; null restores the default', async () => {
      const c = await mkCompetition();
      const s = await mkSeason(c.id);
      const config = withPts('W*2 + D');
      const res = await put(s.id, { config }).expect(200);
      expect(res.body).toMatchObject({ id: s.id, competitionId: c.id });
      expect((res.body as SeasonBody).tableConfig).toEqual(config);
      const got = await http()
        .get(`${base()}/seasons/${s.id}`)
        .set(...as(owner))
        .expect(200);
      expect((got.body as SeasonBody).tableConfig).toEqual(config);
      const cleared = await put(s.id, { config: null }).expect(200);
      expect((cleared.body as SeasonBody).tableConfig).toBeNull();
      expect(await auditRows('season.tableConfig', s.id)).toHaveLength(2);
    });

    it('an unknown variable is 400 equations.invalid with column, position and code', async () => {
      const s = await mkSeason((await mkCompetition()).id);
      const res = await put(s.id, { config: withPts('W*3 + BONUS') }).expect(400);
      expect(res.body).toEqual({
        message: 'equations.invalid',
        column: 'PTS',
        position: 6,
        code: 'unknownVariable',
      });
      const got = await http()
        .get(`${base()}/seasons/${s.id}`)
        .set(...as(owner));
      expect((got.body as SeasonBody).tableConfig).toBeNull();
    });

    it('a syntax error is reported the same way', async () => {
      const s = await mkSeason((await mkCompetition()).id);
      const res = await put(s.id, { config: withPts('W*') }).expect(400);
      expect(res.body).toMatchObject({
        message: 'equations.invalid',
        column: 'PTS',
        code: 'syntax',
      });
    });

    it("accepts the sport's own match variables only", async () => {
      const rugby = await mkSeason((await mkCompetition('rugby')).id);
      await put(rugby.id, { config: withPts('W*4 + TF') }).expect(200);
      const football = await mkSeason((await mkCompetition('football')).id);
      const res = await put(football.id, { config: withPts('W*4 + TF') }).expect(400);
      expect(res.body).toMatchObject({ message: 'equations.invalid', code: 'unknownVariable' });
    });

    it.each([
      [
        'no PTS column',
        (c: TableConfigBody) => ({ ...c, columns: c.columns.filter((x) => x.key !== 'PTS') }),
      ],
      ['unknown key', (c: TableConfigBody) => ({ ...c, extra: 1 })],
      ['empty columns', (c: TableConfigBody) => ({ ...c, columns: [] })],
      [
        'bad sort column',
        (c: TableConfigBody) => ({ ...c, sort: [{ column: 'NOPE', dir: 'asc' }] }),
      ],
      ['bad kind', (c: TableConfigBody) => ({ ...c, columns: [{ ...c.columns[0], kind: 'x' }] })],
    ])('a malformed config (%s) is 400 seasons.invalidTableConfig', async (_n, mutate) => {
      const s = await mkSeason((await mkCompetition()).id);
      const res = await put(s.id, { config: mutate(footballTable) }).expect(400);
      expect(res.body).toEqual({ message: 'seasons.invalidTableConfig' });
    });

    it.each([
      ['a NUL character', 'a\u0000b'],
      ['a lone high surrogate', 'a\ud800b'],
      ['a lone low surrogate', 'a\udc00b'],
      ['a newline', 'a\nb'],
    ])('a labelKey with %s is 400 seasons.invalidTableConfig, not a 500', async (_n, labelKey) => {
      const s = await mkSeason((await mkCompetition()).id);
      const config = {
        ...footballTable,
        columns: footballTable.columns.map((c, i) => (i === 0 ? { ...c, labelKey } : c)),
      };
      const res = await put(s.id, { config }).expect(400);
      expect(res.body).toEqual({ message: 'seasons.invalidTableConfig' });
    });

    it.each([
      ['string', 'x'],
      ['number', 5],
      ['array', []],
    ])('a %s config is 400', async (_n, config) => {
      const s = await mkSeason((await mkCompetition()).id);
      await put(s.id, { config }).expect(400);
    });

    it('requires the config key', async () => {
      const s = await mkSeason((await mkCompetition()).id);
      await put(s.id, {}).expect(400);
    });

    it('404 seasons.notFound for foreign seasons; 403 for non-admins', async () => {
      const res = await put(otherSeasonId, { config: null }).expect(404);
      expect(res.body).toEqual({ message: 'seasons.notFound' });
      const s = await mkSeason((await mkCompetition()).id);
      await put(s.id, { config: null }, members.SCORER).expect(403);
    });
  });

  // ------------------------------------------------------------- divisions
  describe('divisions', () => {
    let season: SeasonBody;
    beforeAll(async () => {
      season = await mkSeason((await mkCompetition()).id);
    });

    it('creates, trims, audits; lists sorted by name; any member reads', async () => {
      const res = await http()
        .post(`${base()}/seasons/${season.id}/divisions`)
        .set(...as(owner))
        .send({ name: '  Division B ' })
        .expect(201);
      const d = res.body as DivisionBody;
      expect(d).toMatchObject({ name: 'Division B', seasonId: season.id });
      expect(await auditRows('division.create', d.id)).toHaveLength(1);
      const a = await post<DivisionBody>(owner, orgId, `/seasons/${season.id}/divisions`, {
        name: 'Division A',
      });
      const list = await http()
        .get(`${base()}/seasons/${season.id}/divisions`)
        .set(...as(members.FAN))
        .expect(200);
      expect((list.body as DivisionBody[]).map((x) => x.id)).toEqual([a.id, d.id]);
    });

    it('409 divisions.duplicate for a repeated name in a season; ok in another season', async () => {
      const name = uname('Dup');
      await post(owner, orgId, `/seasons/${season.id}/divisions`, { name });
      const res = await http()
        .post(`${base()}/seasons/${season.id}/divisions`)
        .set(...as(owner))
        .send({ name })
        .expect(409);
      expect(res.body).toEqual({ message: 'divisions.duplicate' });
      const s2 = await mkSeason((await mkCompetition()).id);
      await post(owner, orgId, `/seasons/${s2.id}/divisions`, { name });
    });

    it.each([
      ['empty', ''],
      ['long', 'x'.repeat(121)],
      ['control', 'a\u0007b'],
    ])('rejects a %s name', async (_n, name) => {
      await http()
        .post(`${base()}/seasons/${season.id}/divisions`)
        .set(...as(owner))
        .send({ name })
        .expect(400);
    });

    it('gets a division; foreign season/division ids are 404', async () => {
      const d = await mkDivision(season.id);
      const got = await http()
        .get(`${base()}/divisions/${d.id}`)
        .set(...as(members.PLAYER))
        .expect(200);
      expect(got.body).toMatchObject({ id: d.id, seasonId: season.id, name: d.name });
      expect(
        (
          await http()
            .get(`${base()}/divisions/${otherDivisionId}`)
            .set(...as(owner))
            .expect(404)
        ).body,
      ).toEqual({ message: 'divisions.notFound' });
      for (const call of [
        http().get(`${base()}/seasons/${otherSeasonId}/divisions`),
        http().post(`${base()}/seasons/${otherSeasonId}/divisions`).send({ name: 'x' }),
      ]) {
        const res = await call.set(...as(owner)).expect(404);
        expect(res.body).toEqual({ message: 'seasons.notFound' });
      }
    });

    it('only admins create divisions', async () => {
      await http()
        .post(`${base()}/seasons/${season.id}/divisions`)
        .set(...as(members.TEAM_MANAGER))
        .send({ name: 'x' })
        .expect(403);
    });
  });

  // --------------------------------------------------------------- entries
  describe('division entries', () => {
    it('replaces the entries, lists them by name, and audits', async () => {
      const { division, teams } = await setup(0);
      const [a, b, c] = [
        await mkTeam({ name: uname('Bravo') }),
        await mkTeam({ name: uname('Alpha') }),
        await mkTeam({ name: uname('Charlie') }),
      ];
      teams.push(a, b, c);
      const first = await putTeams(division.id, [a.id, b.id]);
      expect((first.body as TeamBody[]).map((t) => t.id)).toEqual([b.id, a.id]);
      const second = await putTeams(division.id, [c.id, a.id]);
      expect((second.body as TeamBody[]).map((t) => t.id)).toEqual([a.id, c.id]);
      const list = await http()
        .get(`${base()}/divisions/${division.id}/teams`)
        .set(...as(members.FAN))
        .expect(200);
      expect((list.body as TeamBody[]).map((t) => t.id)).toEqual([a.id, c.id]);
      expect(await auditRows('division.entries', division.id)).toHaveLength(2);
      await putTeams(division.id, []);
      const empty = await http()
        .get(`${base()}/divisions/${division.id}/teams`)
        .set(...as(owner))
        .expect(200);
      expect(empty.body).toEqual([]);
    });

    it('unchanged entries keep their rows (ids stay)', async () => {
      const { division, teams } = await setup(3);
      const before = await db.divisionEntry.findMany({ where: { divisionId: division.id } });
      await putTeams(division.id, [teams[2]?.id ?? '', teams[0]?.id ?? '', teams[1]?.id ?? '']);
      const after = await db.divisionEntry.findMany({ where: { divisionId: division.id } });
      expect(after.map((e) => e.id).sort()).toEqual(before.map((e) => e.id).sort());
    });

    it('rejects duplicate team ids (divisions.duplicateTeams) and more than 64', async () => {
      const { division, teams } = await setup(2);
      const t = teams[0] as TeamBody;
      const dup = await putTeams(division.id, [t.id, t.id], owner, 400);
      expect(dup.body).toEqual({ message: 'divisions.duplicateTeams' });
      const ids = Array.from({ length: 65 }, (_, i) => `team${i}`);
      await putTeams(division.id, ids, owner, 400);
      await putTeams(
        division.id,
        Array.from({ length: 64 }, (_, i) => `team${i}`),
        owner,
        404,
      );
    });

    it('rejects non-array and non-string bodies with 400', async () => {
      const { division } = await setup(0);
      for (const body of [{}, { teamIds: 'x' }, { teamIds: [1] }, { teamIds: null }]) {
        await http()
          .put(`${base()}/divisions/${division.id}/teams`)
          .set(...as(owner))
          .send(body)
          .expect(400);
      }
    });

    it("404 teams.notFound for another org's, missing or malformed team ids", async () => {
      const { division, teams } = await setup(1);
      for (const bad of [otherTeamId, 'clnotarealid0000000000000', "x'y", '']) {
        const res = await putTeams(division.id, [teams[0]?.id ?? '', bad], owner, 404);
        expect(res.body).toEqual({ message: 'teams.notFound' });
      }
      // Nothing was changed by the failed calls.
      const list = await http()
        .get(`${base()}/divisions/${division.id}/teams`)
        .set(...as(owner));
      expect((list.body as TeamBody[]).map((t) => t.id)).toEqual([teams[0]?.id]);
    });

    it('400 teams.wrongSport for a team of another sport', async () => {
      const { division } = await setup(0);
      const rugby = await mkTeam({ sport: 'rugby' });
      const res = await putTeams(division.id, [rugby.id], owner, 400);
      expect(res.body).toEqual({ message: 'teams.wrongSport' });
    });

    it('newly adding an archived team is 400 teams.archived; an existing one may stay', async () => {
      const { division, teams } = await setup(2);
      const [a, b] = teams as [TeamBody, TeamBody];
      const fresh = await mkTeam();
      await http()
        .post(`${base()}/teams/${fresh.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const res = await putTeams(division.id, [a.id, b.id, fresh.id], owner, 400);
      expect(res.body).toEqual({ message: 'teams.archived' });
      await http()
        .post(`${base()}/teams/${a.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const kept = await putTeams(division.id, [a.id, b.id]);
      expect((kept.body as TeamBody[]).map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
    });

    it('409 divisions.teamHasFixtures when removing a team that has fixtures', async () => {
      const { division, teams } = await setup(4);
      await generated(division.id);
      const ids = teams.map((t) => t.id);
      const res = await putTeams(division.id, ids.slice(1), owner, 409);
      expect(res.body).toEqual({ message: 'divisions.teamHasFixtures' });
      const list = await http()
        .get(`${base()}/divisions/${division.id}/teams`)
        .set(...as(owner));
      expect(list.body).toHaveLength(4);
      // Adding a team is fine; and a newly added team with no fixtures may be removed again.
      const extra = await mkTeam();
      await putTeams(division.id, [...ids, extra.id]);
      await putTeams(division.id, ids);
    });

    it('404 divisions.notFound for foreign divisions; 403 for non-admins; reads for members', async () => {
      const res = await putTeams(otherDivisionId, [], owner, 404);
      expect(res.body).toEqual({ message: 'divisions.notFound' });
      const { division } = await setup(0);
      await putTeams(division.id, [], members.TEAM_MANAGER, 403);
      await http()
        .get(`${base()}/divisions/${otherDivisionId}/teams`)
        .set(...as(owner))
        .expect(404);
      await http()
        .get(`${base()}/divisions/${division.id}/teams`)
        .set(...as(members.REFEREE))
        .expect(200);
    });
  });

  // ---------------------------------------------------------------- squads
  describe('squads', () => {
    const putSquad = (seasonId: string, teamId: string, members_: unknown, u = owner) =>
      http()
        .put(`${base()}/seasons/${seasonId}/teams/${teamId}/squad`)
        .set(...as(u))
        .send({ members: members_ });
    const getSquad = (seasonId: string, teamId: string, u = owner) =>
      http()
        .get(`${base()}/seasons/${seasonId}/teams/${teamId}/squad`)
        .set(...as(u));

    let season: SeasonBody;
    let team: TeamBody;
    beforeAll(async () => {
      season = await mkSeason((await mkCompetition()).id);
    });
    beforeEach(async () => {
      team = await mkTeam();
    });

    it('stores the squad: GK is a football position; shirt numbers may repeat; no date of birth', async () => {
      const p1 = await mkPlayer({ dateOfBirth: '2005-05-05' });
      const p2 = await mkPlayer({ dateOfBirth: '2006-06-06' });
      const res = await putSquad(season.id, team.id, [
        { playerId: p1.id, shirtNumber: 1, position: 'GK' },
        { playerId: p2.id, shirtNumber: 1 },
      ]).expect(200);
      const squad = res.body as SquadBody;
      expect(squad).toMatchObject({ seasonId: season.id, teamId: team.id });
      expect(squad.members).toHaveLength(2);
      const m1 = squad.members.find((m) => m.playerId === p1.id);
      expect(m1).toMatchObject({ shirtNumber: 1, position: 'GK' });
      expect(squad.members.find((m) => m.playerId === p2.id)).toMatchObject({
        shirtNumber: 1,
        position: null,
      });
      for (const m of squad.members) {
        expect(m.player).not.toHaveProperty('dateOfBirth');
        expect(JSON.stringify(m)).not.toMatch(/2005|2006|dateOfBirth/);
        expect(m.player.id).toBe(m.playerId);
      }
      expect(m1?.player).toMatchObject({ firstName: 'Tendai', lastName: p1.lastName });
      const got = await getSquad(season.id, team.id, members.FAN).expect(200);
      expect(JSON.stringify(got.body)).not.toMatch(/dateOfBirth/);
      expect((got.body as SquadBody).members).toHaveLength(2);
      expect(await auditRows('squad.replace', team.id)).toHaveLength(1);
    });

    it("400 players.invalidPosition for another sport's position", async () => {
      const p = await mkPlayer();
      const res = await putSquad(season.id, team.id, [{ playerId: p.id, position: 'PROP' }]).expect(
        400,
      );
      expect(res.body).toEqual({ message: 'players.invalidPosition' });
      for (const position of ['gk', '__proto__', 'constructor']) {
        await putSquad(season.id, team.id, [{ playerId: p.id, position }]).expect(400);
      }
    });

    it('a rugby squad accepts PROP', async () => {
      const rs = await mkSeason((await mkCompetition('rugby')).id);
      const rt = await mkTeam({ sport: 'rugby' });
      const p = await mkPlayer();
      await putSquad(rs.id, rt.id, [{ playerId: p.id, position: 'PROP' }]).expect(200);
    });

    it.each([
      ['zero', 0, 200],
      ['999', 999, 200],
      ['1000', 1000, 400],
      ['negative', -1, 400],
      ['fraction', 1.5, 400],
      ['string', '7', 400],
    ])('shirt number %s', async (_n, shirtNumber, status) => {
      const p = await mkPlayer();
      await putSquad(season.id, team.id, [{ playerId: p.id, shirtNumber }]).expect(status);
    });

    it('rejects duplicate players in a squad (players.duplicateInSquad)', async () => {
      const p = await mkPlayer();
      const res = await putSquad(season.id, team.id, [
        { playerId: p.id, shirtNumber: 1 },
        { playerId: p.id, shirtNumber: 2 },
      ]).expect(400);
      expect(res.body).toEqual({ message: 'players.duplicateInSquad' });
    });

    it('404 players.notFound for a foreign, missing or malformed player; no partial write', async () => {
      const p = await mkPlayer();
      for (const bad of [otherPlayerId, 'clnotarealid0000000000000', "x'y"]) {
        const res = await putSquad(season.id, team.id, [
          { playerId: p.id },
          { playerId: bad },
        ]).expect(404);
        expect(res.body).toEqual({ message: 'players.notFound' });
      }
      const got = await getSquad(season.id, team.id).expect(200);
      expect((got.body as SquadBody).members).toEqual([]);
    });

    it('404 teams.notFound / seasons.notFound on the path', async () => {
      const t = await putSquad(season.id, otherTeamId, []).expect(404);
      expect(t.body).toEqual({ message: 'teams.notFound' });
      const s = await putSquad(otherSeasonId, team.id, []).expect(404);
      expect(s.body).toEqual({ message: 'seasons.notFound' });
      await getSquad(otherSeasonId, team.id).expect(404);
      await getSquad(season.id, otherTeamId).expect(404);
    });

    it('400 teams.wrongSport when the team plays another sport than the competition', async () => {
      const rugby = await mkTeam({ sport: 'rugby' });
      const res = await putSquad(season.id, rugby.id, []).expect(400);
      expect(res.body).toEqual({ message: 'teams.wrongSport' });
    });

    it('replaces the squad; players already present may be archived and stay; new archived are 400', async () => {
      const [p1, p2, p3] = [await mkPlayer(), await mkPlayer(), await mkPlayer()] as [
        PlayerBody,
        PlayerBody,
        PlayerBody,
      ];
      await putSquad(season.id, team.id, [{ playerId: p1.id }, { playerId: p2.id }]).expect(200);
      await http()
        .post(`${base()}/players/${p1.id}/archive`)
        .set(...as(owner))
        .expect(200);
      await http()
        .post(`${base()}/players/${p3.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const bad = await putSquad(season.id, team.id, [
        { playerId: p1.id, shirtNumber: 9 },
        { playerId: p3.id },
      ]).expect(400);
      expect(bad.body).toEqual({ message: 'players.archived' });
      const ok = await putSquad(season.id, team.id, [{ playerId: p1.id, shirtNumber: 9 }]).expect(
        200,
      );
      expect((ok.body as SquadBody).members).toEqual([
        expect.objectContaining({ playerId: p1.id, shirtNumber: 9 }),
      ]);
      const cleared = await putSquad(season.id, team.id, []).expect(200);
      expect((cleared.body as SquadBody).members).toEqual([]);
    });

    it('is separate per season and per team', async () => {
      const other = await mkSeason((await mkCompetition()).id);
      const p = await mkPlayer();
      await putSquad(season.id, team.id, [{ playerId: p.id }]).expect(200);
      const got = await getSquad(other.id, team.id).expect(200);
      expect((got.body as SquadBody).members).toEqual([]);
      const t2 = await mkTeam();
      const got2 = await getSquad(season.id, t2.id).expect(200);
      expect((got2.body as SquadBody).members).toEqual([]);
    });

    it('rejects more than 200 members, bad bodies and unknown properties', async () => {
      const many = Array.from({ length: 201 }, (_, i) => ({ playerId: `p${i}` }));
      await putSquad(season.id, team.id, many).expect(400);
      await putSquad(season.id, team.id, 'x').expect(400);
      await putSquad(season.id, team.id, [{ shirtNumber: 1 }]).expect(400);
      await putSquad(season.id, team.id, [{ playerId: 5 }]).expect(400);
      const p = await mkPlayer();
      await putSquad(season.id, team.id, [{ playerId: p.id, teamId: 'x' }]).expect(400);
    });

    it('LINEUP_ROLES may write, others get 403, every member may read', async () => {
      const p = await mkPlayer();
      // A team manager may do so for linked teams only.
      await db.teamAssignment.create({
        data: { organisationId: orgId, teamId: team.id, userId: members.TEAM_MANAGER.user.id },
      });
      for (const role of ['TEAM_MANAGER', 'SCORER', 'CLUB_ADMIN', 'LEAGUE_ADMIN'] as const) {
        await putSquad(season.id, team.id, [{ playerId: p.id }], members[role]).expect(200);
      }
      for (const role of ['REFEREE', 'PLAYER', 'FAN'] as const) {
        await putSquad(season.id, team.id, [], members[role]).expect(403);
        await getSquad(season.id, team.id, members[role]).expect(200);
      }
    });
  });

  // ------------------------------------------------------------ generation
  describe('fixture generation', () => {
    it('single round, 5 teams: 10 fixtures over rounds 1..5 with the odd-team bye', async () => {
      const { division, teams } = await setup(5);
      const res = await generate(division.id).expect(201);
      const fixtures = res.body as FixtureBody[];
      expect(fixtures).toHaveLength(10);
      expect([...new Set(fixtures.map((f) => f.round))].sort()).toEqual([1, 2, 3, 4, 5]);
      const kickoff = (round: number) =>
        fixtures.filter((f) => f.round === round).map((f) => f.kickoffAt);
      expect(new Set(kickoff(1))).toEqual(new Set(['2027-03-06T13:00:00.000Z']));
      expect(new Set(kickoff(2))).toEqual(new Set(['2027-03-13T13:00:00.000Z']));
      expect(new Set(kickoff(5))).toEqual(new Set(['2027-04-03T13:00:00.000Z']));
      // Bye: two matches a round, so each round one team sits out, and each team once.
      const sitOut = new Map<string, number>();
      for (let r = 1; r <= 5; r++) {
        const inRound = fixtures.filter((f) => f.round === r);
        expect(inRound).toHaveLength(2);
        const playing = new Set(inRound.flatMap((f) => [f.home.id, f.away.id]));
        expect(playing.size).toBe(4);
        for (const t of teams) {
          if (!playing.has(t.id)) sitOut.set(t.id, (sitOut.get(t.id) ?? 0) + 1);
        }
      }
      expect([...sitOut.values()]).toEqual([1, 1, 1, 1, 1]);
      // Every pair meets exactly once.
      const pairs = fixtures.map((f) => [f.home.id, f.away.id].sort().join('|'));
      expect(new Set(pairs).size).toBe(10);
      expect(fixtures[0]).toMatchObject({
        divisionId: division.id,
        status: 'SCHEDULED',
        homeResult: null,
        awayResult: null,
        resultSource: null,
        sport: 'football',
        venue: null,
      });
      expect(fixtures[0]?.home).toEqual({ id: expect.any(String), name: expect.any(String) });
    });

    it('generating again is 409 fixtures.alreadyGenerated', async () => {
      const { division } = await setup(4);
      await generated(division.id);
      const res = await generate(division.id).expect(409);
      expect(res.body).toEqual({ message: 'fixtures.alreadyGenerated' });
      const count = await db.fixture.count({ where: { divisionId: division.id } });
      expect(count).toBe(6);
    });

    it('a double round with 4 teams: 12 fixtures, rounds 1..6, second half mirrors the first', async () => {
      const { division } = await setup(4);
      const fixtures = await generated(division.id, { ...GENERATE, doubleRound: true });
      expect(fixtures).toHaveLength(12);
      expect([...new Set(fixtures.map((f) => f.round))].sort()).toEqual([1, 2, 3, 4, 5, 6]);
      for (const f of fixtures.filter((x) => x.round <= 3)) {
        const mirror = fixtures.find(
          (x) => x.round === f.round + 3 && x.home.id === f.away.id && x.away.id === f.home.id,
        );
        expect(mirror).toBeDefined();
      }
      const round6 = fixtures.filter((f) => f.round === 6);
      expect(new Set(round6.map((f) => f.kickoffAt))).toEqual(
        new Set(['2027-04-10T13:00:00.000Z']),
      );
    });

    it('a double round with 5 teams: 20 fixtures, rounds 1..10, each team sits out twice', async () => {
      const { division, teams } = await setup(5);
      const fixtures = await generated(division.id, { ...GENERATE, doubleRound: true });
      expect(fixtures).toHaveLength(20);
      expect(Math.max(...fixtures.map((f) => f.round))).toBe(10);
      for (const t of teams) {
        const played = fixtures.filter((f) => f.home.id === t.id || f.away.id === t.id);
        expect(played).toHaveLength(8);
        expect(new Set(played.map((f) => f.round)).size).toBe(8);
        expect(played.filter((f) => f.home.id === t.id)).toHaveLength(4);
      }
      for (const f of fixtures.filter((x) => x.round <= 5)) {
        expect(
          fixtures.some(
            (x) => x.round === f.round + 5 && x.home.id === f.away.id && x.away.id === f.home.id,
          ),
        ).toBe(true);
      }
    });

    it('2 teams: a single match; home is the later team in (name, id) order', async () => {
      const { division, teams } = await setup(0);
      const zulu = await mkTeam({ name: `Zulu ${uname('')}` });
      const alpha = await mkTeam({ name: `alpha ${uname('')}` });
      teams.push(zulu, alpha);
      await putTeams(division.id, [zulu.id, alpha.id]);
      const fixtures = await generated(division.id);
      expect(fixtures).toHaveLength(1);
      // Code-unit order puts "Zulu" before "alpha"; a locale-aware sort would not.
      expect(fixtures[0]?.home.id).toBe(alpha.id);
      expect(fixtures[0]?.away.id).toBe(zulu.id);
    });

    it('breaks name ties by id', async () => {
      const { division } = await setup(0);
      const name = uname('Same');
      const men = await mkTeam({ name, gender: 'MEN' });
      const women = await mkTeam({ name, gender: 'WOMEN' });
      await putTeams(division.id, [men.id, women.id]);
      const fixtures = await generated(division.id);
      const [first, second] = [men.id, women.id].sort(byCodeUnit);
      expect(fixtures[0]?.home.id).toBe(second);
      expect(fixtures[0]?.away.id).toBe(first);
    });

    it('is independent of the order the entries were saved in', async () => {
      const mk = async (order: 'asc' | 'desc') => {
        const { division, teams } = await setup(0);
        const ts = [
          await mkTeam({ name: `B ${uname('')}` }),
          await mkTeam({ name: `A ${uname('')}` }),
          await mkTeam({ name: `C ${uname('')}` }),
        ];
        teams.push(...ts);
        const ids = ts.map((t) => t.id);
        await putTeams(division.id, order === 'asc' ? ids : [...ids].reverse());
        const fixtures = await generated(division.id);
        const nameOf = new Map(ts.map((t) => [t.id, t.name.charAt(0)]));
        return fixtures.map((f) => `${f.round}:${nameOf.get(f.home.id)}-${nameOf.get(f.away.id)}`);
      };
      expect(await mk('asc')).toEqual(await mk('desc'));
    });

    it('fewer than 2 entries is 400 fixtures.notEnoughTeams', async () => {
      for (const n of [0, 1]) {
        const { division } = await setup(n);
        const res = await generate(division.id).expect(400);
        expect(res.body).toEqual({ message: 'fixtures.notEnoughTeams' });
        expect(await db.fixture.count({ where: { divisionId: division.id } })).toBe(0);
      }
    });

    it('useHomeVenues sets the venue from the home team; teams without one get null', async () => {
      const { division } = await setup(0);
      const venue = await mkVenue();
      const withVenue = await mkTeam({ homeVenueId: venue.id });
      const without = await mkTeam();
      await putTeams(division.id, [withVenue.id, without.id]);
      const fixtures = await generated(division.id, { ...GENERATE, useHomeVenues: true });
      expect(fixtures).toHaveLength(1);
      const f = fixtures[0] as FixtureBody;
      expect(f.venue).toEqual(
        f.home.id === withVenue.id ? { id: venue.id, name: venue.name } : null,
      );
      // Double round: each team is home once, so one fixture has the venue and one does not.
      const d2 = await setup(0);
      await putTeams(d2.division.id, [withVenue.id, without.id]);
      const both = await generated(d2.division.id, {
        ...GENERATE,
        doubleRound: true,
        useHomeVenues: true,
      });
      expect(both.filter((x) => x.venue !== null)).toHaveLength(1);
      expect(both.find((x) => x.venue !== null)?.home.id).toBe(withVenue.id);
      expect(both.find((x) => x.venue === null)?.home.id).toBe(without.id);
    });

    it('useHomeVenues false leaves venues empty even for teams with a home venue', async () => {
      const { division } = await setup(0);
      const venue = await mkVenue();
      const a = await mkTeam({ homeVenueId: venue.id });
      const b = await mkTeam({ homeVenueId: venue.id });
      await putTeams(division.id, [a.id, b.id]);
      const fixtures = await generated(division.id);
      expect(fixtures.every((f) => f.venue === null)).toBe(true);
    });

    it('persists what it returns, and audits once', async () => {
      const { division } = await setup(4);
      const fixtures = await generated(division.id);
      const rows = await db.fixture.findMany({ where: { divisionId: division.id } });
      expect(rows.map((r) => r.id).sort()).toEqual(fixtures.map((f) => f.id).sort());
      expect(rows.every((r) => r.organisationId === orgId)).toBe(true);
      const audit = await auditRows('fixture.generate', division.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]?.data).toMatchObject({ count: 6, doubleRound: false });
    });

    it('returns fixtures ordered by kickoff, then round and id', async () => {
      const { division } = await setup(4);
      const fixtures = await generated(division.id, { ...GENERATE, doubleRound: true });
      const keys = fixtures.map((f) => `${f.kickoffAt}|${f.id}`);
      expect(keys).toEqual([...keys].sort(byCodeUnit));
    });

    it.each([
      ['days 0', { daysBetweenRounds: 0 }],
      ['days 29', { daysBetweenRounds: 29 }],
      ['days 1.5', { daysBetweenRounds: 1.5 }],
      ['days string', { daysBetweenRounds: '7' }],
      ['time 25:00', { kickoffTime: '25:00' }],
      ['time 9:00', { kickoffTime: '9:00' }],
      ['time 15:60', { kickoffTime: '15:60' }],
      ['time with seconds', { kickoffTime: '15:00:00' }],
      ['date not padded', { firstRoundDate: '2027-3-6' }],
      ['date with time', { firstRoundDate: '2027-03-06T00:00' }],
      ['doubleRound string', { doubleRound: 'yes' }],
      ['useHomeVenues number', { useHomeVenues: 1 }],
      ['unknown property', { extra: true }],
    ])('rejects %s with 400', async (_n, patch) => {
      const { division } = await setup(3);
      await generate(division.id, { ...GENERATE, ...patch }).expect(400);
      expect(await db.fixture.count({ where: { divisionId: division.id } })).toBe(0);
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
    ])('rejects a %s kickoffTime', async (_n, v) => {
      const { division } = await setup(3);
      await generate(division.id, { ...GENERATE, kickoffTime: v }).expect(400);
    });

    it.each(['2027-02-30', '2027-13-01', '9999-12-31', '0001-01-01'])(
      'rejects the first round date %s with 400 fixtures.invalidDate',
      async (firstRoundDate) => {
        const { division } = await setup(4);
        const res = await generate(division.id, { ...GENERATE, firstRoundDate }).expect(400);
        expect(res.body).toEqual({ message: 'fixtures.invalidDate' });
      },
    );

    it('accepts the limits: 28 days between rounds, 00:00 and 23:59', async () => {
      const { division } = await setup(3);
      const fixtures = await generated(division.id, {
        ...GENERATE,
        daysBetweenRounds: 28,
        kickoffTime: '23:59',
      });
      const r1 = fixtures.find((f) => f.round === 1);
      const r2 = fixtures.find((f) => f.round === 2);
      expect(r1?.kickoffAt).toBe('2027-03-06T21:59:00.000Z');
      expect(r2?.kickoffAt).toBe('2027-04-03T21:59:00.000Z');
      const mid = await setup(3);
      const m = await generated(mid.division.id, { ...GENERATE, kickoffTime: '00:00' });
      expect(m.find((f) => f.round === 1)?.kickoffAt).toBe('2027-03-05T22:00:00.000Z');
    });

    it('404 divisions.notFound for foreign or malformed divisions; 403 for non-admins', async () => {
      for (const id of [otherDivisionId, 'clnotarealid0000000000000', "x'y"]) {
        const res = await generate(id).expect(404);
        expect(res.body).toEqual({ message: 'divisions.notFound' });
      }
      const { division } = await setup(3);
      await generate(division.id, GENERATE, members.SCORER).expect(403);
      await generate(division.id, GENERATE, members.FAN).expect(403);
    });

    it('two concurrent generate calls: exactly one succeeds, the other is 409', async () => {
      for (let i = 0; i < 5; i++) {
        const { division } = await setup(8);
        const results = await Promise.all([generate(division.id), generate(division.id)]);
        expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(await db.fixture.count({ where: { divisionId: division.id } })).toBe(28);
        const loser = results.find((r) => r.status === 409);
        expect(loser?.body).toEqual({ message: 'fixtures.alreadyGenerated' });
      }
    });

    it('generate racing with an entry replacement never leaves fixtures for non-entries', async () => {
      for (let i = 0; i < 3; i++) {
        const { division, teams } = await setup(4);
        const keep = teams.slice(0, 3).map((t) => t.id);
        const [gen, put] = await Promise.all([
          generate(division.id),
          http()
            .put(`${base()}/divisions/${division.id}/teams`)
            .set(...as(owner))
            .send({ teamIds: keep }),
        ]);
        expect(gen.status).toBe(201);
        expect([200, 409]).toContain(put.status);
        const entries = await db.divisionEntry.findMany({ where: { divisionId: division.id } });
        const entryIds = new Set(entries.map((e) => e.teamId));
        const fixtures = await db.fixture.findMany({ where: { divisionId: division.id } });
        for (const f of fixtures) {
          expect(entryIds.has(f.homeTeamId)).toBe(true);
          expect(entryIds.has(f.awayTeamId)).toBe(true);
        }
        if (put.status === 409) expect(entryIds.size).toBe(4);
      }
    });
  });

  // -------------------------------------------------------- single fixture
  describe('POST /divisions/:divisionId/fixtures', () => {
    const create = (divisionId: string, body: unknown, u = owner) =>
      http()
        .post(`${base()}/divisions/${divisionId}/fixtures`)
        .set(...as(u))
        .send(body as object);

    it('creates a fixture in the org timezone and audits it', async () => {
      const { division, teams } = await setup(3);
      const venue = await mkVenue();
      const [h, a] = teams as [TeamBody, TeamBody];
      const res = await create(division.id, {
        round: 3,
        homeTeamId: h.id,
        awayTeamId: a.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
        venueId: venue.id,
      }).expect(201);
      const f = res.body as FixtureBody;
      expect(f).toMatchObject({
        divisionId: division.id,
        round: 3,
        home: { id: h.id, name: h.name },
        away: { id: a.id, name: a.name },
        venue: { id: venue.id, name: venue.name },
        kickoffAt: '2027-05-01T12:30:00.000Z',
        status: 'SCHEDULED',
        sport: 'football',
      });
      expect(await auditRows('fixture.create', f.id)).toHaveLength(1);
      const got = await http()
        .get(`${base()}/fixtures/${f.id}`)
        .set(...as(members.FAN))
        .expect(200);
      expect(got.body).toEqual(f);
    });

    it('venue is optional', async () => {
      const { division, teams } = await setup(2);
      const res = await create(division.id, {
        round: 1,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(201);
      expect((res.body as FixtureBody).venue).toBeNull();
    });

    it('400 fixtures.sameTeam for the same home and away', async () => {
      const { division, teams } = await setup(2);
      const t = teams[0] as TeamBody;
      const res = await create(division.id, {
        round: 1,
        homeTeamId: t.id,
        awayTeamId: t.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(400);
      expect(res.body).toEqual({ message: 'fixtures.sameTeam' });
    });

    it.each([0, 1000, -1, 1.5, '1', null])('rejects round %j with 400', async (round) => {
      const { division, teams } = await setup(2);
      await create(division.id, {
        round,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(400);
    });

    it.each([1, 999])('accepts round %i', async (round) => {
      const { division, teams } = await setup(2);
      await create(division.id, {
        round,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(201);
    });

    it('400 fixtures.teamNotInDivision for existing teams that are not entries', async () => {
      const { division, teams } = await setup(2);
      const outsider = await mkTeam();
      const res = await create(division.id, {
        round: 1,
        homeTeamId: teams[0]?.id,
        awayTeamId: outsider.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(400);
      expect(res.body).toEqual({ message: 'fixtures.teamNotInDivision' });
    });

    it("404 teams.notFound for another org's or malformed teams; 404 venues.notFound for venues", async () => {
      const { division, teams } = await setup(2);
      const ok = {
        round: 1,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      };
      for (const bad of [otherTeamId, "x'y"]) {
        const res = await create(division.id, { ...ok, awayTeamId: bad }).expect(404);
        expect(res.body).toEqual({ message: 'teams.notFound' });
        const res2 = await create(division.id, { ...ok, homeTeamId: bad }).expect(404);
        expect(res2.body).toEqual({ message: 'teams.notFound' });
      }
      for (const bad of [otherVenueId, "x'y", 'clnotarealid0000000000000']) {
        const res = await create(division.id, { ...ok, venueId: bad }).expect(404);
        expect(res.body).toEqual({ message: 'venues.notFound' });
      }
    });

    it('404 divisions.notFound; 403 for non-admins; bad dates and times are 400', async () => {
      const { division, teams } = await setup(2);
      const ok = {
        round: 1,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      };
      const res = await create(otherDivisionId, ok).expect(404);
      expect(res.body).toEqual({ message: 'divisions.notFound' });
      await create(division.id, ok, members.SCORER).expect(403);
      await create(division.id, { ...ok, kickoffTime: '24:00' }).expect(400);
      await create(division.id, { ...ok, kickoffDate: 'soon' }).expect(400);
      await create(division.id, { ...ok, extra: 1 }).expect(400);
      const bad = await create(division.id, { ...ok, kickoffDate: '2027-02-30' }).expect(400);
      expect(bad.body).toEqual({ message: 'fixtures.invalidDate' });
    });

    it('generation afterwards is 409 once a single fixture exists', async () => {
      const { division, teams } = await setup(3);
      await create(division.id, {
        round: 1,
        homeTeamId: teams[0]?.id,
        awayTeamId: teams[1]?.id,
        kickoffDate: '2027-05-01',
        kickoffTime: '14:30',
      }).expect(201);
      const res = await generate(division.id).expect(409);
      expect(res.body).toEqual({ message: 'fixtures.alreadyGenerated' });
    });

    it('a removed team can no longer be fixtured: racing create and entry removal stay consistent', async () => {
      for (let i = 0; i < 3; i++) {
        const { division, teams } = await setup(3);
        const [a, b, c] = teams as [TeamBody, TeamBody, TeamBody];
        const [cr, put] = await Promise.all([
          create(division.id, {
            round: 1,
            homeTeamId: a.id,
            awayTeamId: c.id,
            kickoffDate: '2027-05-01',
            kickoffTime: '14:30',
          }),
          http()
            .put(`${base()}/divisions/${division.id}/teams`)
            .set(...as(owner))
            .send({ teamIds: [a.id, b.id] }),
        ]);
        // Either the fixture wins (then c cannot be removed) or the removal wins (then
        // c is no longer an entry); never both succeed.
        expect([cr.status === 201, put.status === 200].filter(Boolean).length).toBeLessThanOrEqual(
          1,
        );
        const entries = await db.divisionEntry.findMany({ where: { divisionId: division.id } });
        const entryIds = new Set(entries.map((e) => e.teamId));
        for (const f of await db.fixture.findMany({ where: { divisionId: division.id } })) {
          expect(entryIds.has(f.homeTeamId) && entryIds.has(f.awayTeamId)).toBe(true);
        }
      }
    });
  });

  // ---------------------------------------------------------------- listing
  describe('GET /divisions/:divisionId/fixtures', () => {
    let division: DivisionBody;
    let all: FixtureBody[];
    beforeAll(async () => {
      const s = await setup(5);
      division = s.division;
      all = await generated(division.id);
    });

    const list = (query: string, id = division.id, u = members.FAN) =>
      http()
        .get(`${base()}/divisions/${id}/fixtures${query}`)
        .set(...as(u));

    it('returns every fixture by (kickoffAt, id) with nextCursor null', async () => {
      const res = await list('').expect(200);
      const page = res.body as FixturePage;
      expect(page.nextCursor).toBeNull();
      expect(page.items).toHaveLength(10);
      const keys = page.items.map((f) => `${f.kickoffAt}|${f.id}`);
      expect(keys).toEqual([...keys].sort(byCodeUnit));
      expect(page.items.map((f) => f.id).sort()).toEqual(all.map((f) => f.id).sort());
    });

    it('pages with keyset cursors without gaps or repeats (including equal kickoffs)', async () => {
      const full = await list('').expect(200);
      const expected = (full.body as FixturePage).items.map((f) => f.id);
      for (const limit of [1, 3, 4]) {
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 20; guard++) {
          const res = await list(`?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
          const page = res.body as FixturePage;
          expect(page.items.length).toBeLessThanOrEqual(limit);
          seen.push(...page.items.map((f) => f.id));
          cursor = page.nextCursor;
          if (cursor === null) break;
        }
        expect(seen).toEqual(expected);
      }
    });

    it('a page exactly filling the list has no nextCursor', async () => {
      const res = await list('?limit=10').expect(200);
      expect((res.body as FixturePage).nextCursor).toBeNull();
      const part = await list('?limit=9').expect(200);
      expect((part.body as FixturePage).nextCursor).not.toBeNull();
    });

    it('filters by round, also while paging', async () => {
      const res = await list('?round=2').expect(200);
      const items = (res.body as FixturePage).items;
      expect(items).toHaveLength(2);
      expect(items.every((f) => f.round === 2)).toBe(true);
      const p1 = await list('?round=2&limit=1').expect(200);
      const first = (p1.body as FixturePage).items[0] as FixtureBody;
      const p2 = await list(
        `?round=2&limit=1&cursor=${(p1.body as FixturePage).nextCursor}`,
      ).expect(200);
      expect((p2.body as FixturePage).items[0]?.id).not.toBe(first.id);
      expect((p2.body as FixturePage).items[0]?.round).toBe(2);
      expect((p2.body as FixturePage).nextCursor).toBeNull();
      const none = await list('?round=99').expect(200);
      expect((none.body as FixturePage).items).toEqual([]);
    });

    it.each([
      'limit=0',
      'limit=101',
      'limit=abc',
      'limit=-1',
      'limit=1.5',
      'round=0',
      'round=1000',
      'round=x',
    ])('rejects %s with 400', async (q) => {
      await list(`?${q}`).expect(400);
    });

    it('accepts limit 100', async () => {
      await list('?limit=100').expect(200);
    });

    it('a bad cursor is 400 fixtures.invalidCursor', async () => {
      const other = await setup(3);
      const otherFixtures = await generated(other.division.id);
      for (const cursor of [
        'nope',
        'clnotarealid0000000000000',
        otherFixtureId,
        otherFixtures[0]?.id ?? '',
        "x'y",
        'a'.repeat(65),
        Buffer.from('{"k":"x","i":"y"}').toString('base64url'),
        Buffer.from('not json').toString('base64url'),
        Buffer.from('{"k":"2027-03-06T13:00:00.000Z"}').toString('base64url'),
        Buffer.from('[]').toString('base64url'),
        '',
      ]) {
        const res = await list(`?cursor=${encodeURIComponent(cursor)}`).expect(400);
        expect(res.body).toEqual({ message: 'fixtures.invalidCursor' });
      }
    });

    it.each([
      '+275760-09-13T00:00:00.000Z',
      '-000001-01-01T00:00:00.000Z',
      '+010000-01-01T00:00:00.000Z',
    ])('an extended-year cursor (%s) is 400 fixtures.invalidCursor', async (k) => {
      const cursor = Buffer.from(JSON.stringify({ k, i: all[0]?.id })).toString('base64url');
      const res = await list(`?cursor=${cursor}`);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'fixtures.invalidCursor' });
    });

    it('a year-0000 cursor is never a 500', async () => {
      const cursor = Buffer.from(
        JSON.stringify({ k: '0000-01-01T00:00:00.000Z', i: all[0]?.id }),
      ).toString('base64url');
      const res = await list(`?cursor=${cursor}&limit=100`);
      expect(res.status).toBeLessThan(500);
    });

    it('a cursor is opaque and a foreign position cannot reveal another division', async () => {
      const first = await list('?limit=1').expect(200);
      const cursor = (first.body as FixturePage).nextCursor as string;
      expect(all.map((f) => f.id)).not.toContain(cursor);
      // Same shape of cursor, pointing at the other org's fixture position.
      const foreign = Buffer.from(
        JSON.stringify({ k: '2000-01-01T00:00:00.000Z', i: otherFixtureId }),
      ).toString('base64url');
      const res = await list(`?cursor=${foreign}&limit=100`).expect(200);
      const ids = (res.body as FixturePage).items.map((f) => f.id);
      expect(ids).not.toContain(otherFixtureId);
      expect(new Set(ids)).toEqual(new Set(all.map((f) => f.id)));
    });

    it('moving the cursor fixture between pages does not skip rows', async () => {
      const s = await setup(5);
      const everything = await generated(s.division.id);
      const listIn = (q: string) =>
        http()
          .get(`${base()}/divisions/${s.division.id}/fixtures${q}`)
          .set(...as(owner));
      const p1 = (await listIn('?limit=3').expect(200)).body as FixturePage;
      const last = p1.items[2] as FixtureBody;
      // Move the cursor fixture far into the future.
      await http()
        .patch(`${base()}/fixtures/${last.id}`)
        .set(...as(owner))
        .send({ kickoffDate: '2027-12-01' })
        .expect(200);
      const rest: string[] = [];
      let cursor: string | null = p1.nextCursor;
      while (cursor) {
        const page = (await listIn(`?limit=2&cursor=${cursor}`).expect(200)).body as FixturePage;
        rest.push(...page.items.map((f) => f.id));
        cursor = page.nextCursor;
      }
      const seen = new Set([...p1.items.map((f) => f.id), ...rest]);
      expect(seen).toEqual(new Set(everything.map((f) => f.id)));
      expect(new Set(rest).size).toBe(rest.length);
    });

    it('404 divisions.notFound for foreign or malformed divisions', async () => {
      for (const id of [otherDivisionId, "x'y"]) {
        const res = await list('', id).expect(404);
        expect(res.body).toEqual({ message: 'divisions.notFound' });
      }
    });

    it('does not show another division fixtures', async () => {
      const s = await setup(2);
      const res = await list('', s.division.id).expect(200);
      expect((res.body as FixturePage).items).toEqual([]);
    });
  });

  // ------------------------------------------------------------ get / patch
  describe('fixtures: get and patch', () => {
    const patch = (id: string, body: unknown, u = owner) =>
      http()
        .patch(`${base()}/fixtures/${id}`)
        .set(...as(u))
        .send(body as object);

    async function oneFixture(): Promise<FixtureBody> {
      const { division } = await setup(2);
      const fixtures = await generated(division.id);
      return fixtures[0] as FixtureBody;
    }

    it('gets a fixture; foreign, missing or malformed ids are 404 fixtures.notFound', async () => {
      const f = await oneFixture();
      const got = await http()
        .get(`${base()}/fixtures/${f.id}`)
        .set(...as(members.PLAYER))
        .expect(200);
      expect(got.body).toEqual(f);
      for (const id of [otherFixtureId, 'clnotarealid0000000000000', "x'y"]) {
        for (const call of [
          http().get(`${base()}/fixtures/${id}`),
          http().patch(`${base()}/fixtures/${id}`).send({ status: 'POSTPONED' }),
        ]) {
          const res = await call.set(...as(owner)).expect(404);
          expect(res.body).toEqual({ message: 'fixtures.notFound' });
        }
      }
    });

    it('SCHEDULED -> POSTPONED is ok; -> COMPLETED is 400 fixtures.useResultEndpoint', async () => {
      const f = await oneFixture();
      const ok = await patch(f.id, { status: 'POSTPONED' }).expect(200);
      expect((ok.body as FixtureBody).status).toBe('POSTPONED');
      const res = await patch(f.id, { status: 'COMPLETED' }).expect(400);
      expect(res.body).toEqual({ message: 'fixtures.useResultEndpoint' });
      expect((await db.fixture.findUniqueOrThrow({ where: { id: f.id } })).status).toBe(
        'POSTPONED',
      );
    });

    const moves: [FixtureStatus, FixtureStatus, number, string][] = [
      ['SCHEDULED', 'POSTPONED', 200, ''],
      ['POSTPONED', 'SCHEDULED', 200, ''],
      ['SCHEDULED', 'CANCELLED', 200, ''],
      ['POSTPONED', 'CANCELLED', 200, ''],
      ['CANCELLED', 'SCHEDULED', 200, ''],
      ['SCHEDULED', 'ABANDONED', 200, ''],
      ['LIVE', 'ABANDONED', 200, ''],
      ['ABANDONED', 'SCHEDULED', 200, ''],
      ['SCHEDULED', 'COMPLETED', 400, 'fixtures.useResultEndpoint'],
      ['LIVE', 'COMPLETED', 400, 'fixtures.useResultEndpoint'],
      ['POSTPONED', 'COMPLETED', 400, 'fixtures.useResultEndpoint'],
      ['COMPLETED', 'SCHEDULED', 400, 'fixtures.useResultEndpoint'],
      ['COMPLETED', 'POSTPONED', 400, 'fixtures.useResultEndpoint'],
      ['COMPLETED', 'CANCELLED', 400, 'fixtures.useResultEndpoint'],
      ['COMPLETED', 'ABANDONED', 400, 'fixtures.useResultEndpoint'],
      ['COMPLETED', 'LIVE', 400, 'fixtures.useResultEndpoint'],
      ['SCHEDULED', 'LIVE', 400, 'fixtures.invalidStatus'],
      ['POSTPONED', 'LIVE', 400, 'fixtures.invalidStatus'],
      ['POSTPONED', 'ABANDONED', 400, 'fixtures.invalidStatus'],
      ['CANCELLED', 'POSTPONED', 400, 'fixtures.invalidStatus'],
      ['CANCELLED', 'ABANDONED', 400, 'fixtures.invalidStatus'],
      ['CANCELLED', 'LIVE', 400, 'fixtures.invalidStatus'],
      ['LIVE', 'SCHEDULED', 400, 'fixtures.invalidStatus'],
      ['LIVE', 'POSTPONED', 400, 'fixtures.invalidStatus'],
      ['LIVE', 'CANCELLED', 400, 'fixtures.invalidStatus'],
      ['ABANDONED', 'POSTPONED', 400, 'fixtures.invalidStatus'],
      ['ABANDONED', 'CANCELLED', 400, 'fixtures.invalidStatus'],
      ['ABANDONED', 'LIVE', 400, 'fixtures.invalidStatus'],
    ];
    it.each(moves)('status %s -> %s is %i %s', async (from, to, status, key) => {
      const f = await oneFixture();
      await db.fixture.update({ where: { id: f.id }, data: { status: from } });
      const res = await patch(f.id, { status: to }).expect(status);
      const now = (await db.fixture.findUniqueOrThrow({ where: { id: f.id } })).status;
      if (status === 200) {
        expect((res.body as FixtureBody).status).toBe(to);
        expect(now).toBe(to);
        expect(await auditRows('fixture.update', f.id)).toHaveLength(1);
      } else {
        expect(res.body).toEqual({ message: key });
        expect(now).toBe(from);
        expect(await auditRows('fixture.update', f.id)).toHaveLength(0);
      }
    });

    it.each(['SCHEDULED', 'LIVE', 'COMPLETED', 'POSTPONED', 'CANCELLED', 'ABANDONED'] as const)(
      'setting the current status (%s) is a no-op: 200, nothing written, no audit',
      async (status) => {
        const f = await oneFixture();
        await db.fixture.update({ where: { id: f.id }, data: { status } });
        const before = await db.fixture.findUniqueOrThrow({ where: { id: f.id } });
        const res = await patch(f.id, { status }).expect(200);
        expect((res.body as FixtureBody).status).toBe(status);
        const after = await db.fixture.findUniqueOrThrow({ where: { id: f.id } });
        expect(after.updatedAt).toEqual(before.updatedAt);
        expect(await auditRows('fixture.update', f.id)).toHaveLength(0);
      },
    );

    it('one request gives a POSTPONED fixture a new kickoff and puts it back to SCHEDULED', async () => {
      const f = await oneFixture();
      await patch(f.id, { status: 'POSTPONED' }).expect(200);
      const res = await patch(f.id, {
        kickoffDate: '2027-08-14',
        kickoffTime: '18:30',
        status: 'SCHEDULED',
      }).expect(200);
      expect(res.body).toMatchObject({
        status: 'SCHEDULED',
        kickoffAt: '2027-08-14T16:30:00.000Z',
      });
    });

    it('rejects unknown status values and nulls', async () => {
      const f = await oneFixture();
      for (const status of ['DONE', 'scheduled', 5, null]) {
        await patch(f.id, { status }).expect(400);
      }
    });

    it('a status change is conditional on the status that was read (no lost update)', async () => {
      for (let i = 0; i < 4; i++) {
        const f = await oneFixture();
        const [a, b] = await Promise.all([
          patch(f.id, { status: 'CANCELLED' }),
          patch(f.id, { status: 'ABANDONED' }),
        ]);
        const ok = [a, b].filter((r) => r.status === 200);
        expect(ok).toHaveLength(1);
        const loser = a.status === 200 ? b : a;
        expect([400, 409]).toContain(loser.status);
        const winner = a.status === 200 ? 'CANCELLED' : 'ABANDONED';
        expect((await db.fixture.findUniqueOrThrow({ where: { id: f.id } })).status).toBe(winner);
        if (loser.status === 409) expect(loser.body).toEqual({ message: 'fixtures.statusChanged' });
      }
    });

    it('kickoffDate alone keeps the local time; kickoffTime alone keeps the local date', async () => {
      const f = await oneFixture(); // 2027-03-06 15:00 Harare
      expect(f.kickoffAt).toBe('2027-03-06T13:00:00.000Z');
      const d = await patch(f.id, { kickoffDate: '2027-04-01' }).expect(200);
      expect((d.body as FixtureBody).kickoffAt).toBe('2027-04-01T13:00:00.000Z');
      const t = await patch(f.id, { kickoffTime: '18:30' }).expect(200);
      expect((t.body as FixtureBody).kickoffAt).toBe('2027-04-01T16:30:00.000Z');
      const both = await patch(f.id, { kickoffDate: '2027-04-02', kickoffTime: '09:05' }).expect(
        200,
      );
      expect((both.body as FixtureBody).kickoffAt).toBe('2027-04-02T07:05:00.000Z');
    });

    it('concurrent date-only and time-only edits both stick', async () => {
      for (let i = 0; i < 5; i++) {
        const f = await oneFixture(); // 2027-03-06 15:00 Harare
        const [a, b] = await Promise.all([
          patch(f.id, { kickoffDate: '2027-04-10' }),
          patch(f.id, { kickoffTime: '18:30' }),
        ]);
        expect([a.status, b.status]).toEqual([200, 200]);
        const row = await db.fixture.findUniqueOrThrow({ where: { id: f.id } });
        expect(row.kickoffAt.toISOString()).toBe('2027-04-10T16:30:00.000Z');
      }
    });

    it('around local midnight the UTC date differs, but the local date is kept', async () => {
      const f = await oneFixture();
      const t = await patch(f.id, { kickoffTime: '00:30' }).expect(200);
      expect((t.body as FixtureBody).kickoffAt).toBe('2027-03-05T22:30:00.000Z');
      const d = await patch(f.id, { kickoffDate: '2027-03-07' }).expect(200);
      expect((d.body as FixtureBody).kickoffAt).toBe('2027-03-06T22:30:00.000Z');
      const t2 = await patch(f.id, { kickoffTime: '23:45' }).expect(200);
      expect((t2.body as FixtureBody).kickoffAt).toBe('2027-03-07T21:45:00.000Z');
    });

    it.each([
      ['impossible date', { kickoffDate: '2027-02-30' }, 'fixtures.invalidDate'],
      ['year too far', { kickoffDate: '9999-12-31' }, 'fixtures.invalidDate'],
    ])('rejects %s', async (_n, body, key) => {
      const f = await oneFixture();
      const res = await patch(f.id, body).expect(400);
      expect(res.body).toEqual({ message: key });
    });

    it.each([
      { kickoffDate: '2027-3-6' },
      { kickoffDate: null },
      { kickoffDate: 5 },
      { kickoffTime: '24:00' },
      { kickoffTime: null },
      { kickoffTime: '9:00' },
      { round: 4 },
      { homeTeamId: 'x' },
    ])('rejects %j with 400', async (body) => {
      const f = await oneFixture();
      await patch(f.id, body).expect(400);
    });

    it('sets and clears the venue; unknown venues are 404 venues.notFound', async () => {
      const f = await oneFixture();
      const venue = await mkVenue();
      const set = await patch(f.id, { venueId: venue.id }).expect(200);
      expect((set.body as FixtureBody).venue).toEqual({ id: venue.id, name: venue.name });
      const cleared = await patch(f.id, { venueId: null }).expect(200);
      expect((cleared.body as FixtureBody).venue).toBeNull();
      for (const bad of [otherVenueId, "x'y", 'clnotarealid0000000000000']) {
        const res = await patch(f.id, { venueId: bad }).expect(404);
        expect(res.body).toEqual({ message: 'venues.notFound' });
      }
      expect((await db.fixture.findUniqueOrThrow({ where: { id: f.id } })).venueId).toBeNull();
    });

    it('applies several fields at once and audits the field names', async () => {
      const f = await oneFixture();
      const venue = await mkVenue();
      const res = await patch(f.id, {
        kickoffDate: '2027-06-01',
        venueId: venue.id,
        status: 'POSTPONED',
      }).expect(200);
      expect(res.body).toMatchObject({
        kickoffAt: '2027-06-01T13:00:00.000Z',
        venue: { id: venue.id, name: venue.name },
        status: 'POSTPONED',
      });
      const rows = await auditRows('fixture.update', f.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.data).toMatchObject({ fields: ['kickoffAt', 'status', 'venueId'] });
    });

    it('an empty body changes nothing and is not audited', async () => {
      const f = await oneFixture();
      const res = await patch(f.id, {}).expect(200);
      expect(res.body).toEqual(f);
      expect(await auditRows('fixture.update', f.id)).toHaveLength(0);
    });

    it('an unchanged save writes no audit row', async () => {
      const f = await oneFixture();
      const venue = await mkVenue();
      await patch(f.id, { venueId: venue.id }).expect(200);
      const before = await db.fixture.findUniqueOrThrow({ where: { id: f.id } });
      const shown = localParts(before.kickoffAt, 'Africa/Harare');
      for (const body of [
        { venueId: venue.id },
        { kickoffDate: shown.date },
        { kickoffDate: shown.date, kickoffTime: shown.time, venueId: venue.id },
      ]) {
        await patch(f.id, body).expect(200);
      }
      const after = await db.fixture.findUniqueOrThrow({ where: { id: f.id } });
      expect([after.kickoffAt, after.venueId]).toEqual([before.kickoffAt, before.venueId]);
      // Only the patch that set the venue.
      expect(await auditRows('fixture.update', f.id)).toHaveLength(1);
    });

    // The date and time as shown do not say which instant it was: it stays.
    it('keeps the instant in the second of two equal local hours, and its seconds', async () => {
      const code = 'ZZ';
      await db.country.create({
        data: {
          code,
          name: 'Clocks go back',
          currencies: ['USD'],
          defaultCurrency: 'USD',
          locales: ['en'],
          timezone: 'America/New_York',
          phonePrefix: '+1',
        },
      });
      const f = await oneFixture();
      try {
        await db.organisation.update({ where: { id: orgId }, data: { countryCode: code } });
        // 01:30 happens twice on this night: this is the second one, plus seconds.
        const stored = new Date('2027-11-07T06:30:25.000Z');
        await db.fixture.update({ where: { id: f.id }, data: { kickoffAt: stored } });
        await patch(f.id, { kickoffDate: '2027-11-07', kickoffTime: '01:30' }).expect(200);
        expect((await db.fixture.findUniqueOrThrow({ where: { id: f.id } })).kickoffAt).toEqual(
          stored,
        );
        expect(await auditRows('fixture.update', f.id)).toHaveLength(0);
        // Another time is a change.
        await patch(f.id, { kickoffTime: '03:00' }).expect(200);
        expect(await auditRows('fixture.update', f.id)).toHaveLength(1);
      } finally {
        await db.organisation.update({ where: { id: orgId }, data: { countryCode: 'ZW' } });
        await db.country.delete({ where: { code } });
      }
    });

    it('only admins patch (403), every member reads', async () => {
      const f = await oneFixture();
      for (const role of ['TEAM_MANAGER', 'SCORER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
        await patch(f.id, { status: 'POSTPONED' }, members[role]).expect(403);
        await http()
          .get(`${base()}/fixtures/${f.id}`)
          .set(...as(members[role]))
          .expect(200);
      }
      await patch(f.id, { status: 'POSTPONED' }, members.CLUB_ADMIN).expect(200);
    });
  });

  // -------------------------------------------------------- no cross-tenant
  describe('tenant isolation', () => {
    it("never writes foreign ids into this org's rows", async () => {
      const { division } = await setup(0);
      await putTeams(division.id, [otherTeamId], owner, 404);
      expect(await db.divisionEntry.count({ where: { divisionId: division.id } })).toBe(0);
      expect(
        await db.fixture.count({ where: { organisationId: orgId, divisionId: otherDivisionId } }),
      ).toBe(0);
    });
  });
});
