import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type Role } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

interface TeamBody {
  id: string;
  name: string;
  shortName: string | null;
  sport: string;
  gender: string;
  ageGroup: string | null;
  homeVenueId: string | null;
  archivedAt: string | null;
  organisationId?: string;
}

interface PlayerBody {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  dateOfBirth: string | null;
  gender: string;
  archivedAt: string | null;
  organisationId?: string;
}

interface VenueBody {
  id: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  capacity: number | null;
  organisationId?: string;
}

interface PlayerPage {
  items: PlayerBody[];
  nextCursor: string | null;
}

describe('Sports catalogue, venues, teams and players', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let otherOwner: RegisteredUser;
  let orgId: string;
  let otherOrgId: string;
  let otherVenueId: string;
  let otherPlayerId: string;
  let seq = 0;
  const members = {} as Record<Role, RegisteredUser>;

  const http = () => request(app.getHttpServer());
  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const base = () => `/v1/orgs/${orgId}`;
  const uname = (p: string) => `${p} ${Date.now().toString(36)}${++seq}`;

  async function newOrg(u: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...as(u))
      .send({ type: 'LEAGUE', name: 'Club Test', slug: uniqueSlug('club'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function mkVenue(extra: Record<string, unknown> = {}): Promise<VenueBody> {
    const res = await http()
      .post(`${base()}/venues`)
      .set(...as(owner))
      .send({ name: uname('Venue'), ...extra })
      .expect(201);
    return res.body as VenueBody;
  }

  async function mkTeam(extra: Record<string, unknown> = {}): Promise<TeamBody> {
    const res = await http()
      .post(`${base()}/teams`)
      .set(...as(owner))
      .send({ name: uname('Team'), sport: 'football', gender: 'MEN', ...extra })
      .expect(201);
    return res.body as TeamBody;
  }

  async function mkPlayer(extra: Record<string, unknown> = {}): Promise<PlayerBody> {
    const res = await http()
      .post(`${base()}/players`)
      .set(...as(owner))
      .send({ firstName: 'Tendai', lastName: uname('Moyo'), gender: 'MALE', ...extra })
      .expect(201);
    return res.body as PlayerBody;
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
      'TEAM_SCORER',
      'SCORER',
      'REFEREE',
      'PLAYER',
      'FAN',
    ] as const) {
      const u = await registerUser(app);
      await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
      members[role] = u;
    }
    const v = await http()
      .post(`/v1/orgs/${otherOrgId}/venues`)
      .set(...as(otherOwner))
      .send({ name: 'Foreign Ground' })
      .expect(201);
    otherVenueId = (v.body as VenueBody).id;
    const p = await http()
      .post(`/v1/orgs/${otherOrgId}/players`)
      .set(...as(otherOwner))
      .send({ firstName: 'Foreign', lastName: 'Player', gender: 'FEMALE' })
      .expect(201);
    otherPlayerId = (p.body as PlayerBody).id;
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  // ---------------------------------------------------------------- sports
  describe('GET /v1/sports', () => {
    it('lists the four sports with their view shape', async () => {
      const res = await http()
        .get('/v1/sports')
        .set(...as(members.FAN))
        .expect(200);
      const list = res.body as Record<string, unknown>[];
      expect(list.map((s) => s.key)).toEqual(['basketball', 'football', 'netball', 'rugby']);
      const football = list.find((s) => s.key === 'football');
      expect(Object.keys(football ?? {}).sort()).toEqual(
        [
          'actions',
          'allowsDraw',
          'key',
          'nameKey',
          'periods',
          'positions',
          'sideFields',
          'table',
        ].sort(),
      );
      const actions = (football?.actions ?? []) as Record<string, unknown>[];
      expect(Object.keys(actions[0] ?? {}).sort()).toEqual(
        ['key', 'labelKey', 'requiresPlayer', 'secondary'].sort(),
      );
      expect(JSON.stringify(list)).not.toContain('effects');
    });

    it('requires a token', async () => {
      await http().get('/v1/sports').expect(401);
    });
  });

  // ---------------------------------------------------------------- venues
  describe('venues', () => {
    it('creates, lists, patches and deletes (numbers for coordinates, no organisationId)', async () => {
      const v = await mkVenue({
        address: '  1 Main Rd ',
        latitude: -17.8292,
        longitude: 31.0522,
        capacity: 5000,
      });
      expect(v.organisationId).toBeUndefined();
      expect(v.address).toBe('1 Main Rd');
      expect(v.latitude).toBeCloseTo(-17.8292, 6);
      expect(typeof v.latitude).toBe('number');
      expect(typeof v.longitude).toBe('number');
      expect(v.capacity).toBe(5000);

      const list = await http()
        .get(`${base()}/venues`)
        .set(...as(members.FAN))
        .expect(200);
      const found = (list.body as VenueBody[]).find((x) => x.id === v.id);
      expect(found?.latitude).toBeCloseTo(-17.8292, 6);

      const patched = await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .send({ name: '  Renamed  ', capacity: 100 })
        .expect(200);
      const pv = patched.body as VenueBody;
      expect(pv.name).toBe('Renamed');
      expect(pv.capacity).toBe(100);
      expect(pv.address).toBe('1 Main Rd'); // omitted = unchanged
      expect(pv.latitude).toBeCloseTo(-17.8292, 6);

      await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .expect(204);
      await http()
        .get(`${base()}/venues`)
        .set(...as(owner))
        .expect(200)
        .expect((r) => expect((r.body as VenueBody[]).some((x) => x.id === v.id)).toBe(false));
    });

    it('null clears optional fields, including both coordinates', async () => {
      const v = await mkVenue({ address: 'x', latitude: 1.5, longitude: 2.5, capacity: 9 });
      const res = await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .send({ address: null, latitude: null, longitude: null, capacity: null })
        .expect(200);
      expect(res.body).toMatchObject({
        address: null,
        latitude: null,
        longitude: null,
        capacity: null,
      });
    });

    it.each([
      ['latitude without longitude', { latitude: 1 }],
      ['longitude without latitude', { longitude: 1 }],
      ['latitude > 90', { latitude: 90.1, longitude: 0 }],
      ['latitude < -90', { latitude: -91, longitude: 0 }],
      ['longitude > 180', { latitude: 0, longitude: 180.5 }],
      ['longitude < -180', { latitude: 0, longitude: -181 }],
      ['null latitude with numeric longitude', { latitude: null, longitude: 3 }],
      ['non-numeric latitude', { latitude: 'north', longitude: 3 }],
    ])('rejects coordinates: %s', async (_n, body) => {
      await http()
        .post(`${base()}/venues`)
        .set(...as(owner))
        .send({ name: uname('Bad'), ...body })
        .expect(400);
      const v = await mkVenue();
      await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .send(body)
        .expect(400);
    });

    it('rejects a lone coordinate in PATCH even when the venue already has both', async () => {
      const v = await mkVenue({ latitude: 1, longitude: 2 });
      await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .send({ latitude: 5 })
        .expect(400);
    });

    it('rejects blank names, null names, control characters and absurd capacity', async () => {
      for (const body of [
        { name: '   ' },
        { name: null },
        { name: 'a\u0000b' },
        { name: 'ok', capacity: -1 },
        { name: 'ok', capacity: 1.5 },
        { name: 'ok', capacity: 99999999999 },
      ]) {
        await http()
          .post(`${base()}/venues`)
          .set(...as(owner))
          .send(body)
          .expect(400);
      }
    });

    it('limits writes to admin roles; any member may read', async () => {
      for (const role of ['SCORER', 'TEAM_MANAGER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
        await http()
          .post(`${base()}/venues`)
          .set(...as(members[role]))
          .send({ name: 'x' })
          .expect(403);
        await http()
          .get(`${base()}/venues`)
          .set(...as(members[role]))
          .expect(200);
      }
      const v = await mkVenue();
      await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(members.SCORER))
        .send({ name: 'y' })
        .expect(403);
      await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(members.FAN))
        .expect(403);
      for (const role of ['CLUB_ADMIN', 'LEAGUE_ADMIN'] as const) {
        await http()
          .post(`${base()}/venues`)
          .set(...as(members[role]))
          .send({ name: uname('Adm') })
          .expect(201);
      }
    });

    it('404 venues.notFound for missing and foreign venue ids, incl. hostile ids', async () => {
      for (const id of ['nope', otherVenueId, 'a%00b', encodeURIComponent("' OR 1=1 --")]) {
        const p = await http()
          .patch(`${base()}/venues/${id}`)
          .set(...as(owner))
          .send({ name: 'z' })
          .expect(404);
        expect(p.body).toEqual({ message: 'venues.notFound' });
        const d = await http()
          .delete(`${base()}/venues/${id}`)
          .set(...as(owner))
          .expect(404);
        expect(d.body).toEqual({ message: 'venues.notFound' });
      }
    });

    it('blocks deleting a venue used by a team (409 venues.inUse), then allows it once free', async () => {
      const v = await mkVenue();
      const t = await mkTeam({ homeVenueId: v.id });
      const res = await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .expect(409);
      expect(res.body).toEqual({ message: 'venues.inUse' });
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ homeVenueId: null })
        .expect(200);
      await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .expect(204);
    });

    it('blocks deleting a venue used by a fixture', async () => {
      const v = await mkVenue();
      const home = await mkTeam();
      const away = await mkTeam();
      const comp = await db.competition.create({
        data: { organisationId: orgId, name: uname('Comp'), sport: 'football' },
      });
      const season = await db.season.create({
        data: {
          organisationId: orgId,
          competitionId: comp.id,
          name: '2027',
          startsOn: new Date('2027-01-01'),
          endsOn: new Date('2027-12-01'),
        },
      });
      const division = await db.division.create({
        data: { organisationId: orgId, seasonId: season.id, name: 'Premier' },
      });
      await db.fixture.create({
        data: {
          organisationId: orgId,
          divisionId: division.id,
          round: 1,
          homeTeamId: home.id,
          awayTeamId: away.id,
          venueId: v.id,
          kickoffAt: new Date('2027-02-01T10:00:00Z'),
        },
      });
      const res = await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .expect(409);
      expect(res.body).toEqual({ message: 'venues.inUse' });
    });

    it('writes audit rows (entity Venue) for create, update and delete', async () => {
      const v = await mkVenue();
      await http()
        .patch(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .send({ name: 'Audited' })
        .expect(200);
      await http()
        .delete(`${base()}/venues/${v.id}`)
        .set(...as(owner))
        .expect(204);
      const rows = await db.auditLog.findMany({
        where: { organisationId: orgId, entity: 'Venue', entityId: v.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(rows.map((r) => r.action).sort()).toEqual([
        'venue.create',
        'venue.delete',
        'venue.update',
      ]);
      expect(rows.every((r) => r.actorUserId === owner.user.id)).toBe(true);
    });
  });

  // ----------------------------------------------------------------- teams
  describe('teams', () => {
    it('creates a football team (201), trims text, shows ageGroup null, hides organisationId', async () => {
      const name = uname('Dynamos');
      const res = await http()
        .post(`${base()}/teams`)
        .set(...as(owner))
        .send({ name: `  ${name}  `, shortName: ' DYN ', sport: 'football', gender: 'MEN' })
        .expect(201);
      const t = res.body as TeamBody;
      expect(t).toMatchObject({
        name,
        shortName: 'DYN',
        sport: 'football',
        gender: 'MEN',
        ageGroup: null,
        homeVenueId: null,
        archivedAt: null,
      });
      expect(t.organisationId).toBeUndefined();
      const row = await db.team.findUniqueOrThrow({ where: { id: t.id } });
      expect(row.ageGroup).toBe('');
      expect(row.organisationId).toBe(orgId);
    });

    it('409 teams.duplicate for the same team again (also across absent and blank ageGroup)', async () => {
      const name = uname('Dup');
      const body = { name, sport: 'football', gender: 'MEN' };
      await http()
        .post(`${base()}/teams`)
        .set(...as(owner))
        .send(body)
        .expect(201);
      for (const again of [body, { ...body, ageGroup: '  ' }, { ...body, name: ` ${name} ` }]) {
        const res = await http()
          .post(`${base()}/teams`)
          .set(...as(owner))
          .send(again)
          .expect(409);
        expect(res.body).toEqual({ message: 'teams.duplicate' });
      }
      await http()
        .post(`${base()}/teams`)
        .set(...as(owner))
        .send({ ...body, ageGroup: 'U17' })
        .expect(201);
      await http()
        .post(`${base()}/teams`)
        .set(...as(owner))
        .send({ ...body, sport: 'rugby' })
        .expect(201);
    });

    it.each(['cricket', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])(
      'rejects sport %s with 400 sports.unknown',
      async (sport) => {
        const res = await http()
          .post(`${base()}/teams`)
          .set(...as(owner))
          .send({ name: uname('S'), sport, gender: 'MEN' })
          .expect(400);
        expect(res.body).toEqual({ message: 'sports.unknown' });
      },
    );

    it('rejects blank names, bad gender, long shortName and control characters', async () => {
      for (const body of [
        { name: '  ', sport: 'football', gender: 'MEN' },
        { name: 'x', sport: 'football', gender: 'BOTH' },
        { name: 'x', sport: 'football', gender: 'MEN', shortName: 'TOOLONG' },
        { name: 'x\u0000y', sport: 'football', gender: 'MEN' },
        { name: 'x', sport: 'football', gender: 'MEN', ageGroup: 'U\u0000' },
        { name: 'x', gender: 'MEN' },
        { name: 'x', sport: 'football', gender: 'MEN', organisationId: otherOrgId },
      ]) {
        await http()
          .post(`${base()}/teams`)
          .set(...as(owner))
          .send(body)
          .expect(400);
      }
    });

    it("404 venues.notFound for another org's, missing or malformed venue id", async () => {
      for (const homeVenueId of [otherVenueId, 'nope', 'a\u0000b']) {
        const res = await http()
          .post(`${base()}/teams`)
          .set(...as(owner))
          .send({ name: uname('V'), sport: 'football', gender: 'MEN', homeVenueId })
          .expect(404);
        expect(res.body).toEqual({ message: 'venues.notFound' });
      }
    });

    it('accepts an own venue', async () => {
      const v = await mkVenue();
      const t = await mkTeam({ homeVenueId: v.id });
      expect(t.homeVenueId).toBe(v.id);
    });

    it('forbids non-admin roles from creating (403), lets any member read', async () => {
      for (const role of ['SCORER', 'TEAM_MANAGER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
        await http()
          .post(`${base()}/teams`)
          .set(...as(members[role]))
          .send({ name: uname('N'), sport: 'football', gender: 'MEN' })
          .expect(403);
        await http()
          .get(`${base()}/teams`)
          .set(...as(members[role]))
          .expect(200);
      }
      const t = await mkTeam();
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(members.SCORER))
        .send({ name: 'q' })
        .expect(403);
      await http()
        .post(`${base()}/teams/${t.id}/archive`)
        .set(...as(members.TEAM_MANAGER))
        .expect(403);
      await http()
        .get(`${base()}/teams/${t.id}`)
        .set(...as(members.FAN))
        .expect(200);
      for (const role of ['CLUB_ADMIN', 'LEAGUE_ADMIN'] as const) {
        await http()
          .post(`${base()}/teams`)
          .set(...as(members[role]))
          .send({ name: uname('A'), sport: 'netball', gender: 'WOMEN' })
          .expect(201);
      }
    });

    it('lists filtered by sport and hides archived unless includeArchived', async () => {
      const rugby = await mkTeam({ sport: 'rugby' });
      const arch = await mkTeam({ sport: 'rugby' });
      await http()
        .post(`${base()}/teams/${arch.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const ids = async (q: string) =>
        (
          (
            await http()
              .get(`${base()}/teams${q}`)
              .set(...as(members.FAN))
              .expect(200)
          ).body as TeamBody[]
        ).map((t) => t.id);
      const rugbyOnly = await ids('?sport=rugby');
      expect(rugbyOnly).toContain(rugby.id);
      expect(rugbyOnly).not.toContain(arch.id);
      expect((await ids('?sport=rugby&includeArchived=true')).includes(arch.id)).toBe(true);
      expect((await ids('?sport=rugby&includeArchived=false')).includes(arch.id)).toBe(false);
      expect((await ids('?sport=football')).includes(rugby.id)).toBe(false);
      const bad = await http()
        .get(`${base()}/teams?sport=constructor`)
        .set(...as(owner))
        .expect(400);
      expect(bad.body).toEqual({ message: 'sports.unknown' });
      await http()
        .get(`${base()}/teams?includeArchived=maybe`)
        .set(...as(owner))
        .expect(400);
    });

    it('does not list another org’s teams and 404 teams.notFound for foreign/missing ids', async () => {
      const foreign = await http()
        .post(`/v1/orgs/${otherOrgId}/teams`)
        .set(...as(otherOwner))
        .send({ name: uname('Foreign'), sport: 'football', gender: 'MEN' })
        .expect(201);
      const fid = (foreign.body as TeamBody).id;
      const list = await http()
        .get(`${base()}/teams`)
        .set(...as(owner))
        .expect(200);
      expect((list.body as TeamBody[]).some((t) => t.id === fid)).toBe(false);
      for (const id of [fid, 'nope', 'a%00b']) {
        for (const call of [
          http().get(`${base()}/teams/${id}`),
          http().patch(`${base()}/teams/${id}`).send({ name: 'x' }),
          http().post(`${base()}/teams/${id}/archive`),
        ]) {
          const res = await call.set(...as(owner)).expect(404);
          expect(res.body).toEqual({ message: 'teams.notFound' });
        }
      }
    });

    it('PATCH: refuses sport, renames, null clears, omitted unchanged', async () => {
      const v = await mkVenue();
      const t = await mkTeam({ shortName: 'AB', ageGroup: 'U20', homeVenueId: v.id });
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ sport: 'rugby' })
        .expect(400);
      const renamed = await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ name: '  New Name  ', gender: 'WOMEN' })
        .expect(200);
      expect(renamed.body).toMatchObject({
        name: 'New Name',
        gender: 'WOMEN',
        shortName: 'AB',
        ageGroup: 'U20',
        homeVenueId: v.id,
        sport: 'football',
      });
      const cleared = await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ shortName: null, ageGroup: null, homeVenueId: null })
        .expect(200);
      expect(cleared.body).toMatchObject({
        shortName: null,
        ageGroup: null,
        homeVenueId: null,
        name: 'New Name',
      });
      expect((await db.team.findUniqueOrThrow({ where: { id: t.id } })).ageGroup).toBe('');
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ name: null })
        .expect(400);
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ name: '   ' })
        .expect(400);
    });

    it('PATCH: 409 teams.duplicate, 404 venues.notFound', async () => {
      const a = await mkTeam();
      const b = await mkTeam();
      const dup = await http()
        .patch(`${base()}/teams/${b.id}`)
        .set(...as(owner))
        .send({ name: a.name })
        .expect(409);
      expect(dup.body).toEqual({ message: 'teams.duplicate' });
      // clearing ageGroup onto an existing team collides too
      const c = await mkTeam({ name: a.name, ageGroup: 'U13' });
      const dup2 = await http()
        .patch(`${base()}/teams/${c.id}`)
        .set(...as(owner))
        .send({ ageGroup: null })
        .expect(409);
      expect(dup2.body).toEqual({ message: 'teams.duplicate' });
      const nv = await http()
        .patch(`${base()}/teams/${b.id}`)
        .set(...as(owner))
        .send({ homeVenueId: otherVenueId })
        .expect(404);
      expect(nv.body).toEqual({ message: 'venues.notFound' });
    });

    it('archive is idempotent, keeps the first archivedAt, and the team is still fetchable', async () => {
      const t = await mkTeam();
      const first = await http()
        .post(`${base()}/teams/${t.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const at = (first.body as TeamBody).archivedAt;
      expect(at).not.toBeNull();
      await new Promise((r) => setTimeout(r, 15));
      const second = await http()
        .post(`${base()}/teams/${t.id}/archive`)
        .set(...as(owner))
        .expect(200);
      expect((second.body as TeamBody).archivedAt).toBe(at);
      const got = await http()
        .get(`${base()}/teams/${t.id}`)
        .set(...as(members.FAN))
        .expect(200);
      expect((got.body as TeamBody).archivedAt).toBe(at);
      const audits = await db.auditLog.findMany({
        where: { organisationId: orgId, entity: 'Team', entityId: t.id, action: 'team.archive' },
      });
      expect(audits).toHaveLength(1);
    });

    it('writes audit rows with entity Team and no organisation leakage', async () => {
      const t = await mkTeam();
      await http()
        .patch(`${base()}/teams/${t.id}`)
        .set(...as(owner))
        .send({ shortName: 'ZZ' })
        .expect(200);
      const rows = await db.auditLog.findMany({
        where: { organisationId: orgId, entity: 'Team', entityId: t.id },
      });
      expect(rows.map((r) => r.action).sort()).toEqual(['team.create', 'team.update']);
      const upd = rows.find((r) => r.action === 'team.update');
      expect(upd?.data).toEqual({ fields: ['shortName'] });
    });
  });

  // --------------------------------------------------------------- players
  describe('players', () => {
    const DOB = '2010-05-17';

    it('creates a player, trims, hides organisationId, returns dateOfBirth to an admin', async () => {
      const res = await http()
        .post(`${base()}/players`)
        .set(...as(owner))
        .send({
          firstName: '  Rudo ',
          lastName: ' Motsi ',
          displayName: ' R. Motsi ',
          dateOfBirth: DOB,
          gender: 'FEMALE',
        })
        .expect(201);
      const p = res.body as PlayerBody;
      expect(p).toMatchObject({
        firstName: 'Rudo',
        lastName: 'Motsi',
        displayName: 'R. Motsi',
        dateOfBirth: DOB,
        gender: 'FEMALE',
        archivedAt: null,
      });
      expect(p.organisationId).toBeUndefined();
    });

    it.each([
      ['not a date', 'abc'],
      ['impossible day', '2020-02-30'],
      ['month 13', '2020-13-01'],
      ['non-padded', '2020-2-3'],
      ['with time', '2020-02-03T00:00:00Z'],
      ['future', '2999-01-01'],
      ['ancient', '1800-01-01'],
      ['number', 20200101],
      ['empty string', ''],
    ])('rejects dateOfBirth: %s', async (_n, dateOfBirth) => {
      await http()
        .post(`${base()}/players`)
        .set(...as(owner))
        .send({ firstName: 'A', lastName: 'B', gender: 'MALE', dateOfBirth })
        .expect(400);
      const p = await mkPlayer();
      await http()
        .patch(`${base()}/players/${p.id}`)
        .set(...as(owner))
        .send({ dateOfBirth })
        .expect(400);
    });

    it.each([
      ['NUL', 'a\u0000b'],
      ['lone high surrogate', 'a\ud800b'],
      ['lone low surrogate', 'a\udc00b'],
    ])('rejects a team name with %s (400, not a 500)', async (_n, name) => {
      await http()
        .post(`${base()}/teams`)
        .set(...as(owner))
        .send({ name, sport: 'football', gender: 'MEN' })
        .expect(400);
      await http()
        .post(`${base()}/players`)
        .set(...as(owner))
        .send({ firstName: name, lastName: 'B', gender: 'MALE' })
        .expect(400);
    });

    it('a player search that decodes to a lone surrogate is never a 500', async () => {
      const res = await http()
        .get(`${base()}/players?q=a%ED%A0%80b`)
        .set(...as(owner));
      expect(res.status).toBeLessThan(500);
    });

    it('accepts a leap day and today', async () => {
      await mkPlayer({ dateOfBirth: '2004-02-29' });
      await mkPlayer({ dateOfBirth: new Date().toISOString().slice(0, 10) });
    });

    it('rejects blank names, control chars, bad gender; null on required fields', async () => {
      for (const body of [
        { firstName: '  ', lastName: 'B', gender: 'MALE' },
        { firstName: 'A', lastName: '', gender: 'MALE' },
        { firstName: 'A\u0000', lastName: 'B', gender: 'MALE' },
        { firstName: 'A', lastName: 'B', gender: 'ROBOT' },
        { firstName: 'A', lastName: 'B' },
        { firstName: 'A', lastName: 'B', gender: 'MALE', displayName: 'x'.repeat(101) },
      ]) {
        await http()
          .post(`${base()}/players`)
          .set(...as(owner))
          .send(body)
          .expect(400);
      }
    });

    it('limits writes to admin roles', async () => {
      for (const role of ['SCORER', 'TEAM_MANAGER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
        await http()
          .post(`${base()}/players`)
          .set(...as(members[role]))
          .send({ firstName: 'A', lastName: 'B', gender: 'MALE' })
          .expect(403);
      }
      const p = await mkPlayer();
      await http()
        .patch(`${base()}/players/${p.id}`)
        .set(...as(members.TEAM_MANAGER))
        .send({ firstName: 'Q' })
        .expect(403);
      await http()
        .post(`${base()}/players/${p.id}/archive`)
        .set(...as(members.SCORER))
        .expect(403);
      await http()
        .post(`${base()}/players`)
        .set(...as(members.CLUB_ADMIN))
        .send({ firstName: 'A', lastName: 'B', gender: 'MALE', dateOfBirth: DOB })
        .expect(201)
        .expect((r) => expect((r.body as PlayerBody).dateOfBirth).toBe(DOB));
    });

    describe('dateOfBirth visibility', () => {
      let pid: string;
      let lastName: string;

      beforeAll(async () => {
        const p = await mkPlayer({ dateOfBirth: DOB });
        pid = p.id;
        lastName = p.lastName;
      });

      it.each(['TEAM_MANAGER', 'SCORER', 'CLUB_ADMIN', 'LEAGUE_ADMIN'] as const)(
        'shows the real value to %s on get and list',
        async (role) => {
          const got = await http()
            .get(`${base()}/players/${pid}`)
            .set(...as(members[role]))
            .expect(200);
          expect((got.body as PlayerBody).dateOfBirth).toBe(DOB);
          const list = await http()
            .get(`${base()}/players?q=${encodeURIComponent(lastName)}`)
            .set(...as(members[role]))
            .expect(200);
          expect((list.body as PlayerPage).items[0]?.dateOfBirth).toBe(DOB);
        },
      );

      it('shows the real value to a member holding both FAN and SCORER', async () => {
        const u = await registerUser(app);
        for (const role of ['FAN', 'SCORER'] as const) {
          await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
        }
        const got = await http()
          .get(`${base()}/players/${pid}`)
          .set(...as(u))
          .expect(200);
        expect((got.body as PlayerBody).dateOfBirth).toBe(DOB);
        const list = await http()
          .get(`${base()}/players?q=${encodeURIComponent(lastName)}`)
          .set(...as(u))
          .expect(200);
        expect((list.body as PlayerPage).items[0]?.dateOfBirth).toBe(DOB);
      });

      it.each(['TEAM_SCORER', 'FAN', 'REFEREE', 'PLAYER'] as const)(
        'gives null to %s on get and list, but the other fields are intact',
        async (role) => {
          const got = await http()
            .get(`${base()}/players/${pid}`)
            .set(...as(members[role]))
            .expect(200);
          expect(got.body).toMatchObject({ id: pid, lastName, dateOfBirth: null });
          const list = await http()
            .get(`${base()}/players?q=${encodeURIComponent(lastName)}`)
            .set(...as(members[role]))
            .expect(200);
          const items = (list.body as PlayerPage).items;
          expect(items).toHaveLength(1);
          expect(items[0]?.dateOfBirth).toBeNull();
          expect(JSON.stringify(list.body)).not.toContain(DOB);
        },
      );

      it('shows it to an admin on patch and archive responses', async () => {
        const p = await mkPlayer({ dateOfBirth: DOB });
        const patched = await http()
          .patch(`${base()}/players/${p.id}`)
          .set(...as(owner))
          .send({ firstName: 'Zed' })
          .expect(200);
        expect((patched.body as PlayerBody).dateOfBirth).toBe(DOB);
        const arch = await http()
          .post(`${base()}/players/${p.id}/archive`)
          .set(...as(owner))
          .expect(200);
        expect((arch.body as PlayerBody).dateOfBirth).toBe(DOB);
        const asFan = await http()
          .get(`${base()}/players/${p.id}`)
          .set(...as(members.FAN))
          .expect(200);
        expect((asFan.body as PlayerBody).dateOfBirth).toBeNull();
      });

      it('never puts a date of birth in an audit row', async () => {
        const p = await mkPlayer({ dateOfBirth: '2011-07-08' });
        await http()
          .patch(`${base()}/players/${p.id}`)
          .set(...as(owner))
          .send({ dateOfBirth: '2012-09-10', firstName: 'Changed' })
          .expect(200);
        await http()
          .post(`${base()}/players/${p.id}/archive`)
          .set(...as(owner))
          .expect(200);
        const rows = await db.auditLog.findMany({
          where: { organisationId: orgId, entity: 'Player', entityId: p.id },
        });
        expect(rows.map((r) => r.action).sort()).toEqual([
          'player.archive',
          'player.create',
          'player.update',
        ]);
        const dump = JSON.stringify(rows);
        for (const d of ['2011-07-08', '2012-09-10']) {
          expect(dump).not.toContain(d);
        }
        const upd = rows.find((r) => r.action === 'player.update');
        expect(upd?.data).toEqual({ fields: ['dateOfBirth', 'firstName'] });
      });
    });

    it('404 players.notFound for missing, foreign and hostile ids', async () => {
      for (const id of ['nope', otherPlayerId, 'a%00b']) {
        for (const call of [
          http().get(`${base()}/players/${id}`),
          http().patch(`${base()}/players/${id}`).send({ firstName: 'x' }),
          http().post(`${base()}/players/${id}/archive`),
        ]) {
          const res = await call.set(...as(owner)).expect(404);
          expect(res.body).toEqual({ message: 'players.notFound' });
        }
      }
    });

    it('PATCH: null clears optional fields, omitted unchanged, null on required rejected', async () => {
      const p = await mkPlayer({ displayName: 'Dn', dateOfBirth: DOB });
      const keep = await http()
        .patch(`${base()}/players/${p.id}`)
        .set(...as(owner))
        .send({ lastName: '  Newlast ' })
        .expect(200);
      expect(keep.body).toMatchObject({
        lastName: 'Newlast',
        displayName: 'Dn',
        dateOfBirth: DOB,
        firstName: 'Tendai',
      });
      const cleared = await http()
        .patch(`${base()}/players/${p.id}`)
        .set(...as(owner))
        .send({ displayName: null, dateOfBirth: null })
        .expect(200);
      expect(cleared.body).toMatchObject({ displayName: null, dateOfBirth: null });
      for (const body of [
        { firstName: null },
        { lastName: null },
        { gender: null },
        { firstName: ' ' },
      ]) {
        await http()
          .patch(`${base()}/players/${p.id}`)
          .set(...as(owner))
          .send(body)
          .expect(400);
      }
    });

    it('archive is idempotent and archived players can still be fetched', async () => {
      const p = await mkPlayer();
      const first = await http()
        .post(`${base()}/players/${p.id}/archive`)
        .set(...as(owner))
        .expect(200);
      const at = (first.body as PlayerBody).archivedAt;
      expect(at).not.toBeNull();
      await new Promise((r) => setTimeout(r, 15));
      const second = await http()
        .post(`${base()}/players/${p.id}/archive`)
        .set(...as(owner))
        .expect(200);
      expect((second.body as PlayerBody).archivedAt).toBe(at);
      const got = await http()
        .get(`${base()}/players/${p.id}`)
        .set(...as(members.FAN))
        .expect(200);
      expect((got.body as PlayerBody).archivedAt).toBe(at);
      expect(
        await db.auditLog.count({
          where: {
            organisationId: orgId,
            entity: 'Player',
            entityId: p.id,
            action: 'player.archive',
          },
        }),
      ).toBe(1);
    });

    describe('list', () => {
      let o: RegisteredUser;
      let lorg: string;
      const lp = () => `/v1/orgs/${lorg}/players`;
      const add = async (firstName: string, lastName: string, extra = {}) =>
        (
          await http()
            .post(lp())
            .set(...as(o))
            .send({ firstName, lastName, gender: 'MALE', ...extra })
            .expect(201)
        ).body as PlayerBody;
      const page = async (q: string, expected = 200) =>
        (
          await http()
            .get(`${lp()}${q}`)
            .set(...as(o))
            .expect(expected)
        ).body as PlayerPage;

      beforeAll(async () => {
        o = await registerUser(app);
        lorg = await newOrg(o);
      });

      it('pages 3 players with limit=2 then 1, orders by last, first, id', async () => {
        const c = await add('Zed', 'Charlie');
        const a2 = await add('Bea', 'Alpha');
        const a1 = await add('Amy', 'Alpha');
        const p1 = await page('?limit=2');
        expect(p1.items.map((i) => i.id)).toEqual([a1.id, a2.id]);
        expect(p1.nextCursor).toBe(a2.id);
        const p2 = await page(`?limit=2&cursor=${p1.nextCursor}`);
        expect(p2.items.map((i) => i.id)).toEqual([c.id]);
        expect(p2.nextCursor).toBeNull();
        const all = await page('');
        expect(all.items).toHaveLength(3);
        expect(all.nextCursor).toBeNull();
      });

      it('exactly limit rows left gives nextCursor null', async () => {
        const p = await page('?limit=3');
        expect(p.items).toHaveLength(3);
        expect(p.nextCursor).toBeNull();
      });

      it('breaks ties on id so equal names page without loss or repeats', async () => {
        const twins = [
          await add('Twin', 'Samename'),
          await add('Twin', 'Samename'),
          await add('Twin', 'Samename'),
        ];
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const pg: PlayerPage = await page(
            `?q=samename&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
          );
          seen.push(...pg.items.map((i) => i.id));
          cursor = pg.nextCursor;
        } while (cursor);
        expect(seen).toEqual(twins.map((t) => t.id).sort());
      });

      it('search: every word must match first, last or display name, case-insensitively', async () => {
        const o2 = await registerUser(app);
        const org2 = await newOrg(o2);
        const add2 = (firstName: string, lastName: string, extra = {}) =>
          http()
            .post(`/v1/orgs/${org2}/players`)
            .set(...as(o2))
            .send({ firstName, lastName, gender: 'MALE', ...extra })
            .expect(201);
        await add2('Tendai', 'Moyo');
        await add2('Rudo', 'Motsi');
        await add2('Chipo', 'Ncube', { displayName: 'The Wall' });
        const q = async (s: string) =>
          (
            (
              await http()
                .get(`/v1/orgs/${org2}/players?q=${encodeURIComponent(s)}`)
                .set(...as(o2))
                .expect(200)
            ).body as PlayerPage
          ).items.map((i) => `${i.firstName} ${i.lastName}`);
        expect(await q('mo')).toHaveLength(2);
        expect(await q('mots')).toEqual(['Rudo Motsi']);
        expect(await q('MOTS')).toEqual(['Rudo Motsi']);
        expect(await q('  tendai   MOYO ')).toEqual(['Tendai Moyo']);
        expect(await q('moyo tendai')).toEqual(['Tendai Moyo']);
        expect(await q('tendai motsi')).toEqual([]);
        expect(await q('wall')).toEqual(['Chipo Ncube']);
        expect(await q('chipo wall')).toEqual(['Chipo Ncube']);
        expect(await q('   ')).toHaveLength(3);
        expect(await q('')).toHaveLength(3);
      });

      it('treats %, _ and backslash literally', async () => {
        const o3 = await registerUser(app);
        const org3 = await newOrg(o3);
        const add3 = (firstName: string, lastName: string) =>
          http()
            .post(`/v1/orgs/${org3}/players`)
            .set(...as(o3))
            .send({ firstName, lastName, gender: 'MALE' })
            .expect(201);
        await add3('Plain', 'Name');
        await add3('Pct', '100%');
        await add3('Under', 'a_b');
        await add3('Slash', 'c\\d');
        await add3('Other', 'axb');
        const q = async (s: string) =>
          (
            (
              await http()
                .get(`/v1/orgs/${org3}/players?q=${encodeURIComponent(s)}`)
                .set(...as(o3))
                .expect(200)
            ).body as PlayerPage
          ).items.map((i) => i.firstName);
        expect(await q('%')).toEqual(['Pct']);
        expect(await q('100%')).toEqual(['Pct']);
        expect(await q('_')).toEqual(['Under']);
        expect(await q('a_b')).toEqual(['Under']);
        expect(await q('\\')).toEqual(['Slash']);
        expect(await q('c\\d')).toEqual(['Slash']);
        expect(await q('a%b')).toEqual([]);
      });

      it('q longer than 100 characters, or with control characters, is a 400', async () => {
        await page(`?q=${'a'.repeat(101)}`, 400);
        await page(`?q=${'a'.repeat(100)}`, 200);
        await page(`?q=${encodeURIComponent('a\u0000b')}`, 400);
        // trimmed before the length check
        await page(`?q=${encodeURIComponent(`  ${'a'.repeat(100)}  `)}`, 200);
      });

      it('400 players.invalidCursor for an unknown or foreign cursor', async () => {
        for (const cursor of [
          'nope',
          otherPlayerId,
          '',
          encodeURIComponent('a\u0000b'),
          'x'.repeat(200),
        ]) {
          const res = await http()
            .get(`${lp()}?cursor=${cursor}`)
            .set(...as(o))
            .expect(400);
          expect(res.body).toEqual({ message: 'players.invalidCursor' });
        }
      });

      it('validates limit as 1..100 (default 50)', async () => {
        for (const l of ['0', '101', '-1', 'abc', '1.5', '']) {
          await page(`?limit=${l}`, 400);
        }
        await page('?limit=1', 200);
        await page('?limit=100', 200);
        const many = await registerUser(app);
        const morg = await newOrg(many);
        await db.player.createMany({
          data: Array.from({ length: 52 }, (_, i) => ({
            organisationId: morg,
            firstName: 'P',
            lastName: `L${String(i).padStart(2, '0')}`,
            gender: 'MALE' as const,
          })),
        });
        const res = await http()
          .get(`/v1/orgs/${morg}/players`)
          .set(...as(many))
          .expect(200);
        const pg = res.body as PlayerPage;
        expect(pg.items).toHaveLength(50);
        expect(pg.nextCursor).not.toBeNull();
      });

      it('hides archived players unless includeArchived=true', async () => {
        const gone = await add('Gone', 'Zzarch');
        await http()
          .post(`${lp()}/${gone.id}/archive`)
          .set(...as(o))
          .expect(200);
        expect((await page('?q=zzarch')).items).toHaveLength(0);
        expect((await page('?q=zzarch&includeArchived=false')).items).toHaveLength(0);
        const withArch = await page('?q=zzarch&includeArchived=true');
        expect(withArch.items.map((i) => i.id)).toEqual([gone.id]);
        await page('?includeArchived=yes', 400);
      });

      it('never returns another org’s players, and a foreign id is not a usable cursor', async () => {
        const all = await page('?limit=100');
        expect(all.items.some((i) => i.id === otherPlayerId)).toBe(false);
      });
    });
  });
});
