import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type Role } from '@ss/db';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { solid } from '../src/media/test-images';
import {
  bearer,
  listRoutes,
  registerUser,
  uniqueEmail,
  uniqueSlug,
  type RegisteredUser,
} from './helpers';

/**
 * Review Focus #2: a member of org A asking for /orgs/{B}/... gets 404, the
 * same answer as for an org that doesn't exist, so B's existence never leaks.
 */
describe('Tenancy (OrgAccessGuard)', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let ownerA: RegisteredUser;
  let ownerB: RegisteredUser;
  let orgA: string;
  let orgB: string;
  // Rows in orgA that the id-bearing routes below act on.
  let venueA: string;
  let venueToDeleteA: string;
  let teamA: string;
  let playerA: string;
  let competitionA: string;
  let seasonA: string;
  let divisionA: string;
  let generateDivisionA: string;
  let fixtureA: string;
  // Not playerA: the players routes archive that one, and archived players can't join squads.
  let squadPlayerA: string;
  let footballTeamsA: string[];
  let eventA: string;
  let flagA: string;
  /** Two matches that wait for signatures, and what there is to sign. */
  let signA: { id: string; recordHash: string };
  let refereeA: { id: string; recordHash: string };
  let officialA: string;
  let confirmA: { id: string; recordHash: string };
  let postA: string;
  let postToDeleteA: string;
  // A member of orgA whose teams are set and whose role is removed.
  let memberA: string;
  // Uploads go to a directory of their own, removed afterwards.
  let mediaDir: string;
  let png: Buffer;

  const http = () => request(app.getHttpServer());

  async function newOrg(owner: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'T', slug: uniqueSlug('ten'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  /**
   * Every org-scoped route; add new ones here as later phases add them. Each row
   * states the status a successful call returns, so a wrong success code fails.
   */
  const routes: [string, number, (orgId: string, token: string) => request.Test][] = [
    [
      'GET /v1/orgs/:orgId',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/invitations',
      201,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/invitations`)
          .set(...bearer(token))
          .send({ email: uniqueEmail('ten'), role: 'FAN' }),
    ],
    [
      'GET /v1/orgs/:orgId/members',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/members`)
          .set(...bearer(token)),
    ],
    [
      'PUT /v1/orgs/:orgId/members/:userId/teams',
      200,
      (orgId, token) =>
        http()
          .put(`/v1/orgs/${orgId}/members/${memberA}/teams`)
          .set(...bearer(token))
          .send({ teamIds: [teamA] }),
    ],
    [
      'DELETE /v1/orgs/:orgId/members/:userId/roles/:role',
      204,
      (orgId, token) =>
        http()
          .delete(`/v1/orgs/${orgId}/members/${memberA}/roles/TEAM_SCORER`)
          .set(...bearer(token)),
    ],
    [
      'GET /v1/orgs/:orgId/site',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/site`)
          .set(...bearer(token)),
    ],
    [
      'PATCH /v1/orgs/:orgId/site',
      200,
      (orgId, token) =>
        http()
          .patch(`/v1/orgs/${orgId}/site`)
          .set(...bearer(token))
          .send({ tagline: 'Tenancy' }),
    ],
    [
      'GET /v1/orgs/:orgId/news',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/news`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/news',
      201,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/news`)
          .set(...bearer(token))
          .send({ title: 'Tenancy', body: 'Tenancy' }),
    ],
    [
      'GET /v1/orgs/:orgId/news/:postId',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/news/${postA}`)
          .set(...bearer(token)),
    ],
    [
      'PATCH /v1/orgs/:orgId/news/:postId',
      200,
      (orgId, token) =>
        http()
          .patch(`/v1/orgs/${orgId}/news/${postA}`)
          .set(...bearer(token))
          .send({ published: true }),
    ],
    [
      'DELETE /v1/orgs/:orgId/news/:postId',
      204,
      (orgId, token) =>
        http()
          .delete(`/v1/orgs/${orgId}/news/${postToDeleteA}`)
          .set(...bearer(token)),
    ],
    [
      'PUT /v1/orgs/:orgId/site/logo',
      200,
      (orgId, token) =>
        http()
          .put(`/v1/orgs/${orgId}/site/logo`)
          .set(...bearer(token))
          .set('Content-Type', 'image/png')
          .send(png),
    ],
    [
      'DELETE /v1/orgs/:orgId/site/logo',
      200,
      (orgId, token) =>
        http()
          .delete(`/v1/orgs/${orgId}/site/logo`)
          .set(...bearer(token)),
    ],
    [
      'PUT /v1/orgs/:orgId/teams/:teamId/logo',
      200,
      (orgId, token) =>
        http()
          .put(`/v1/orgs/${orgId}/teams/${teamA}/logo`)
          .set(...bearer(token))
          .set('Content-Type', 'image/png')
          .send(png),
    ],
    [
      'DELETE /v1/orgs/:orgId/teams/:teamId/logo',
      200,
      (orgId, token) =>
        http()
          .delete(`/v1/orgs/${orgId}/teams/${teamA}/logo`)
          .set(...bearer(token)),
    ],
    [
      'GET /v1/orgs/:orgId/venues',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/venues`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/venues',
      201,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/venues`)
          .set(...bearer(token))
          .send({ name: 'Ground' }),
    ],
    [
      'PATCH /v1/orgs/:orgId/venues/:venueId',
      200,
      (orgId, token) =>
        http()
          .patch(`/v1/orgs/${orgId}/venues/${venueA}`)
          .set(...bearer(token))
          .send({ name: 'Ground 2' }),
    ],
    [
      'DELETE /v1/orgs/:orgId/venues/:venueId',
      204,
      (orgId, token) =>
        http()
          .delete(`/v1/orgs/${orgId}/venues/${venueToDeleteA}`)
          .set(...bearer(token)),
    ],
    [
      'GET /v1/orgs/:orgId/teams',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/teams`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/teams',
      201,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/teams`)
          .set(...bearer(token))
          .send({ name: 'Tenancy FC', sport: 'football', gender: 'MEN' }),
    ],
    [
      'GET /v1/orgs/:orgId/teams/:teamId',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/teams/${teamA}`)
          .set(...bearer(token)),
    ],
    [
      'PATCH /v1/orgs/:orgId/teams/:teamId',
      200,
      (orgId, token) =>
        http()
          .patch(`/v1/orgs/${orgId}/teams/${teamA}`)
          .set(...bearer(token))
          .send({ shortName: 'TFC' }),
    ],
    [
      'POST /v1/orgs/:orgId/teams/:teamId/archive',
      200,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/teams/${teamA}/archive`)
          .set(...bearer(token)),
    ],
    [
      'GET /v1/orgs/:orgId/players',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/players`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/players',
      201,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/players`)
          .set(...bearer(token))
          .send({ firstName: 'Ten', lastName: 'Ancy', gender: 'MALE' }),
    ],
    [
      'GET /v1/orgs/:orgId/players/:playerId',
      200,
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}/players/${playerId()}`)
          .set(...bearer(token)),
    ],
    [
      'PATCH /v1/orgs/:orgId/players/:playerId',
      200,
      (orgId, token) =>
        http()
          .patch(`/v1/orgs/${orgId}/players/${playerId()}`)
          .set(...bearer(token))
          .send({ firstName: 'Tenant' }),
    ],
    [
      'POST /v1/orgs/:orgId/players/:playerId/archive',
      200,
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/players/${playerId()}/archive`)
          .set(...bearer(token)),
    ],
    ...competitionRoutes(),
  ];
  const playerId = () => playerA;

  /** Competition, season, division, squad and fixture routes (rows of orgA's data). */
  function competitionRoutes(): typeof routes {
    const get = (path: () => string) => (orgId: string, token: string) =>
      http()
        .get(`/v1/orgs/${orgId}${path()}`)
        .set(...bearer(token));
    const send =
      (method: 'post' | 'put' | 'patch', path: () => string, body: () => object) =>
      (orgId: string, token: string) => {
        const req = http()[method](`/v1/orgs/${orgId}${path()}`);
        return req.set(...bearer(token)).send(body());
      };
    return [
      [
        'POST /v1/orgs/:orgId/competitions',
        201,
        send(
          'post',
          () => '/competitions',
          () => ({ name: 'Tenancy Cup', sport: 'football' }),
        ),
      ],
      ['GET /v1/orgs/:orgId/competitions', 200, get(() => '/competitions')],
      [
        'GET /v1/orgs/:orgId/competitions/:competitionId',
        200,
        get(() => `/competitions/${competitionA}`),
      ],
      [
        'POST /v1/orgs/:orgId/competitions/:competitionId/seasons',
        201,
        send(
          'post',
          () => `/competitions/${competitionA}/seasons`,
          () => ({ name: uniqueSlug('season'), startsOn: '2027-03-01', endsOn: '2027-11-30' }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/competitions/:competitionId/seasons',
        200,
        get(() => `/competitions/${competitionA}/seasons`),
      ],
      ['GET /v1/orgs/:orgId/seasons/:seasonId', 200, get(() => `/seasons/${seasonA}`)],
      [
        'PUT /v1/orgs/:orgId/seasons/:seasonId/table-config',
        200,
        send(
          'put',
          () => `/seasons/${seasonA}/table-config`,
          () => ({ config: null }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/seasons/:seasonId/divisions',
        201,
        send(
          'post',
          () => `/seasons/${seasonA}/divisions`,
          () => ({ name: uniqueSlug('div') }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/seasons/:seasonId/divisions',
        200,
        get(() => `/seasons/${seasonA}/divisions`),
      ],
      ['GET /v1/orgs/:orgId/divisions/:divisionId', 200, get(() => `/divisions/${divisionA}`)],
      [
        'PUT /v1/orgs/:orgId/divisions/:divisionId/teams',
        200,
        send(
          'put',
          () => `/divisions/${divisionA}/teams`,
          () => ({ teamIds: footballTeamsA }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/divisions/:divisionId/teams',
        200,
        get(() => `/divisions/${divisionA}/teams`),
      ],
      [
        'PUT /v1/orgs/:orgId/seasons/:seasonId/teams/:teamId/squad',
        200,
        send(
          'put',
          () => `/seasons/${seasonA}/teams/${footballTeamsA[0]}/squad`,
          () => ({ members: [{ playerId: squadPlayerA, shirtNumber: 9, position: 'GK' }] }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/seasons/:seasonId/teams/:teamId/squad',
        200,
        get(() => `/seasons/${seasonA}/teams/${footballTeamsA[0]}/squad`),
      ],
      [
        'POST /v1/orgs/:orgId/divisions/:divisionId/fixtures/generate',
        201,
        send(
          'post',
          () => `/divisions/${generateDivisionA}/fixtures/generate`,
          () => ({
            doubleRound: false,
            firstRoundDate: '2027-03-06',
            daysBetweenRounds: 7,
            kickoffTime: '15:00',
            useHomeVenues: false,
          }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/divisions/:divisionId/fixtures',
        201,
        send(
          'post',
          () => `/divisions/${divisionA}/fixtures`,
          () => ({
            round: 9,
            homeTeamId: footballTeamsA[0],
            awayTeamId: footballTeamsA[1],
            kickoffDate: '2027-06-01',
            kickoffTime: '15:00',
          }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/divisions/:divisionId/fixtures',
        200,
        get(() => `/divisions/${divisionA}/fixtures`),
      ],
      ['GET /v1/orgs/:orgId/fixtures/:fixtureId', 200, get(() => `/fixtures/${fixtureA}`)],
      [
        'PUT /v1/orgs/:orgId/fixtures/:fixtureId/lineups/:teamId',
        200,
        send(
          'put',
          () => `/fixtures/${fixtureA}/lineups/${footballTeamsA[0]}`,
          () => ({ entries: [{ playerId: squadPlayerA, starter: true }] }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/fixtures/:fixtureId/lineups/:teamId',
        200,
        get(() => `/fixtures/${fixtureA}/lineups/${footballTeamsA[0]}`),
      ],
      [
        'POST /v1/orgs/:orgId/fixtures/:fixtureId/events',
        201,
        send(
          'post',
          () => `/fixtures/${fixtureA}/events`,
          () => ({
            type: 'goal',
            teamId: footballTeamsA[0],
            playerId: squadPlayerA,
            clockMs: 1000,
          }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/fixtures/:fixtureId/events/:eventId/void',
        200,
        send(
          'post',
          () => `/fixtures/${fixtureA}/events/${eventA}/void`,
          () => ({}),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/fixtures/:fixtureId/events',
        200,
        get(() => `/fixtures/${fixtureA}/events`),
      ],
      [
        'PUT /v1/orgs/:orgId/fixtures/:fixtureId/result',
        200,
        send(
          'put',
          () => `/fixtures/${fixtureA}/result`,
          () => ({ home: { score: 1 }, away: { score: 0 } }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/fixtures/:fixtureId/result/from-events',
        200,
        send(
          'post',
          () => `/fixtures/${fixtureA}/result/from-events`,
          () => ({}),
        ),
      ],
      [
        'DELETE /v1/orgs/:orgId/fixtures/:fixtureId/result',
        200,
        (orgId, token) =>
          http()
            .delete(`/v1/orgs/${orgId}/fixtures/${fixtureA}/result`)
            .set(...bearer(token)),
      ],
      [
        'GET /v1/orgs/:orgId/divisions/:divisionId/standings',
        200,
        get(() => `/divisions/${divisionA}/standings`),
      ],
      [
        'POST /v1/orgs/:orgId/divisions/:divisionId/adjustments',
        201,
        send(
          'post',
          () => `/divisions/${divisionA}/adjustments`,
          () => ({ teamId: footballTeamsA[0], column: 'PTS', delta: -1, reason: 'Tenancy check' }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/divisions/:divisionId/adjustments',
        200,
        get(() => `/divisions/${divisionA}/adjustments`),
      ],
      [
        'GET /v1/orgs/:orgId/scoring/fixtures',
        200,
        get(() => '/scoring/fixtures?from=2027-03-01&to=2027-03-31'),
      ],
      [
        'GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId',
        200,
        get(() => `/scoring/fixtures/${fixtureA}`),
      ],
      [
        'GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId/state',
        200,
        get(() => `/scoring/fixtures/${fixtureA}/state`),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/sync',
        200,
        send(
          'post',
          () => `/scoring/fixtures/${fixtureA}/sync`,
          () => ({ deviceId: 'phone', sentAt: Date.now(), ops: [] }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/flags/:flagId/decision',
        200,
        send(
          'post',
          () => `/scoring/fixtures/${fixtureA}/flags/${flagA}/decision`,
          () => ({ outcome: 'dismissed' }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/sign',
        200,
        send(
          'post',
          () => `/scoring/fixtures/${signA.id}/sign`,
          () => ({ side: 'home', recordHash: signA.recordHash }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/confirm',
        200,
        send(
          'post',
          () => `/scoring/fixtures/${confirmA.id}/confirm`,
          () => ({ reason: 'Tenancy check', recordHash: confirmA.recordHash }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/referee-sign',
        200,
        send(
          'post',
          () => `/scoring/fixtures/${refereeA.id}/referee-sign`,
          () => ({ name: 'T Moyo', recordHash: refereeA.recordHash }),
        ),
      ],
      ['GET /v1/orgs/:orgId/officials', 200, get(() => '/officials')],
      [
        'POST /v1/orgs/:orgId/officials',
        201,
        send(
          'post',
          () => '/officials',
          () => ({ fullName: 'Tenancy' }),
        ),
      ],
      [
        'PATCH /v1/orgs/:orgId/officials/:officialId',
        200,
        send(
          'patch',
          () => `/officials/${officialA}`,
          () => ({ fullName: 'Tenancy' }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/fixtures/:fixtureId/officials',
        200,
        get(() => `/fixtures/${fixtureA}/officials`),
      ],
      [
        'PUT /v1/orgs/:orgId/fixtures/:fixtureId/officials',
        200,
        send(
          'put',
          () => `/fixtures/${fixtureA}/officials`,
          () => [{ role: 'REFEREE', officialId: officialA }],
        ),
      ],
      [
        'PATCH /v1/orgs/:orgId/competitions/:competitionId',
        200,
        send(
          'patch',
          () => `/competitions/${competitionA}`,
          () => ({ refereeMustSign: false }),
        ),
      ],
      [
        'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/codes',
        201,
        send(
          'post',
          () => `/scoring/fixtures/${fixtureA}/codes`,
          () => ({ teamId: footballTeamsA[0] }),
        ),
      ],
      [
        'GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId/codes',
        200,
        get(() => `/scoring/fixtures/${fixtureA}/codes`),
      ],
      [
        'DELETE /v1/orgs/:orgId/scoring/fixtures/:fixtureId/codes/:teamId',
        204,
        (orgId, token) =>
          http()
            .delete(
              `/v1/orgs/${orgId}/scoring/fixtures/${fixtureA}/codes/${footballTeamsA[0] ?? ''}`,
            )
            .set(...bearer(token)),
      ],
      ['GET /v1/orgs/:orgId/scoring/waiting', 200, get(() => '/scoring/waiting')],
      [
        'PATCH /v1/orgs/:orgId/fixtures/:fixtureId',
        200,
        send(
          'patch',
          () => `/fixtures/${fixtureA}`,
          () => ({ status: 'POSTPONED' }),
        ),
      ],
      [
        'DELETE /v1/orgs/:orgId/divisions/:divisionId/fixtures',
        200,
        (orgId, token) =>
          http()
            .delete(`/v1/orgs/${orgId}/divisions/${generateDivisionA}/fixtures`)
            .set(...bearer(token)),
      ],
    ];
  }

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), 'ss-media-tenancy-'));
    png = await solid(8, 8).png().toBuffer();
    app = await createApp(loadConfig({ ...process.env, MEDIA_DIR: mediaDir }));
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    ownerA = await registerUser(app);
    ownerB = await registerUser(app);
    orgA = await newOrg(ownerA);
    orgB = await newOrg(ownerB);
    const post = async (path: string, body: object): Promise<string> =>
      (
        (
          await http()
            .post(`/v1/orgs/${orgA}/${path}`)
            .set(...bearer(ownerA.accessToken))
            .send(body)
            .expect(201)
        ).body as { id: string }
      ).id;
    venueA = await post('venues', { name: 'Fixture ground' });
    venueToDeleteA = await post('venues', { name: 'Doomed ground' });
    teamA = await post('teams', { name: 'Fixture team', sport: 'netball', gender: 'WOMEN' });
    playerA = await post('players', { firstName: 'Fix', lastName: 'Ture', gender: 'FEMALE' });
    postA = await post('news', { title: 'Fixture news', body: 'Body' });
    memberA = (await registerUser(app)).user.id;
    await db.membership.create({
      data: { userId: memberA, organisationId: orgA, role: 'TEAM_SCORER' },
    });
    postToDeleteA = await post('news', { title: 'Doomed news', body: 'Body' });
    const put = async (path: string, body: object): Promise<void> => {
      await http()
        .put(`/v1/orgs/${orgA}/${path}`)
        .set(...bearer(ownerA.accessToken))
        .send(body)
        .expect(200);
    };
    squadPlayerA = await post('players', { firstName: 'Squad', lastName: 'Man', gender: 'MALE' });
    footballTeamsA = [
      await post('teams', { name: 'Fixture FC one', sport: 'football', gender: 'MEN' }),
      await post('teams', { name: 'Fixture FC two', sport: 'football', gender: 'MEN' }),
    ];
    competitionA = await post('competitions', { name: 'Fixture cup', sport: 'football' });
    seasonA = await post(`competitions/${competitionA}/seasons`, {
      name: 'Fixture season',
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    divisionA = await post(`seasons/${seasonA}/divisions`, { name: 'Fixture division' });
    generateDivisionA = await post(`seasons/${seasonA}/divisions`, { name: 'Generate division' });
    await put(`divisions/${divisionA}/teams`, { teamIds: footballTeamsA });
    await put(`divisions/${generateDivisionA}/teams`, { teamIds: footballTeamsA });
    const generated = await http()
      .post(`/v1/orgs/${orgA}/divisions/${divisionA}/fixtures/generate`)
      .set(...bearer(ownerA.accessToken))
      .send({
        doubleRound: false,
        firstRoundDate: '2027-03-06',
        daysBetweenRounds: 7,
        kickoffTime: '15:00',
        useHomeVenues: false,
      })
      .expect(201);
    fixtureA = (generated.body as { id: string }[])[0]?.id ?? '';
    // The void route needs an event; the events route logs more later.
    const logged = await http()
      .post(`/v1/orgs/${orgA}/fixtures/${fixtureA}/events`)
      .set(...bearer(ownerA.accessToken))
      .send({ type: 'goal', teamId: footballTeamsA[0], playerId: squadPlayerA, clockMs: 500 })
      .expect(201);
    eventA = (logged.body as { id: string }).id;
    const flag = await db.matchFlag.create({
      data: { organisationId: orgA, fixtureId: fixtureA, opId: 'flag', bySide: 'home' },
    });
    flagA = flag.id;
    const [home = '', away = ''] = footballTeamsA;
    // An owner signs only for a team of their own: a link and a role for it.
    await db.membership.create({
      data: { organisationId: orgA, userId: ownerA.user.id, role: 'TEAM_MANAGER' },
    });
    await db.teamAssignment.create({
      data: { organisationId: orgA, teamId: home, userId: ownerA.user.id },
    });
    const signable = async () => {
      const { id } = await db.fixture.create({
        data: {
          organisationId: orgA,
          divisionId: divisionA,
          round: 9,
          homeTeamId: home,
          awayTeamId: away,
          kickoffAt: new Date(),
          status: 'COMPLETED',
          homeResult: { score: 0 },
          awayResult: { score: 0 },
          resultSource: 'EVENTS',
          verification: 'provisional',
        },
      });
      const scored = { organisationId: orgA, fixtureId: id };
      await db.matchState.create({ data: { ...scored, twoTeam: true } });
      await db.matchSeat.createMany({
        data: (['home', 'away'] as const).map((side) => ({
          ...{ ...scored, side, deviceId: side, kind: 'team' as const, doneAt: new Date() },
        })),
      });
      const res = await http()
        .get(`/v1/orgs/${orgA}/scoring/fixtures/${id}/state`)
        .set(...bearer(ownerA.accessToken))
        .expect(200);
      const { state } = res.body as { state: { recordHash: string } };
      return { id, recordHash: state.recordHash };
    };
    signA = await signable();
    confirmA = await signable();
    refereeA = await signable();
    officialA = await post('officials', { fullName: 'Tenancy' });
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
    await rm(mediaDir, { recursive: true, force: true });
  });

  describe.each(routes)('%s', (_name, successStatus, call) => {
    it("returns 404 orgs.notFound for another tenant's org", async () => {
      const res = await call(orgB, ownerA.accessToken).expect(404);
      expect(res.body).toEqual({ message: 'orgs.notFound' });
    });

    it('returns the identical 404 for a nonexistent org id', async () => {
      const foreign = await call(orgB, ownerA.accessToken).expect(404);
      for (const id of ['clnotarealorgid000000000', 'x', encodeURIComponent("' OR 1=1 --")]) {
        const missing = await call(id, ownerA.accessToken).expect(404);
        expect(missing.body).toEqual(foreign.body);
      }
    });

    it('requires authentication (401, before any tenancy check)', async () => {
      const res = await call(orgA, 'not-a-token');
      expect(res.status).toBe(401);
    });

    it('lets the owner through', async () => {
      const res = await call(orgA, ownerA.accessToken);
      expect(res.status).toBe(successStatus);
    });
  });

  describe('somebody who joined a match with a code', () => {
    /** All that `MatchAccessGuard` opens. */
    const OPEN = [
      'GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId',
      'GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId/state',
      'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/sync',
      'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/sign',
      'POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/referee-sign',
    ];
    let standIn: RegisteredUser;

    beforeAll(async () => {
      standIn = await registerUser(app);
      const userId = standIn.user.id;
      await db.matchGrant.createMany({
        data: [fixtureA, signA.id, refereeA.id, confirmA.id].map((fixtureId) => ({
          ...{ organisationId: orgA, fixtureId, teamId: footballTeamsA[0] ?? '', userId },
        })),
      });
      await db.fixture.update({ where: { id: fixtureA }, data: { kickoffAt: new Date() } });
    });

    it.each(routes)('%s: only what recording that match needs', async (name, _status, call) => {
      const res = await call(orgA, standIn.accessToken);
      if (OPEN.includes(name)) {
        expect(res.status).not.toBe(404);
      } else {
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: 'orgs.notFound' });
      }
      // The match is not in this one.
      const elsewhere = await call(orgB, standIn.accessToken).expect(404);
      expect(elsewhere.body).toEqual({ message: 'orgs.notFound' });
    });

    // Those that somebody forgot to add to `routes` as well.
    it('no other route of the API takes a code for a membership', async () => {
      const ids: Record<string, string> = {
        ...{ orgId: orgA, fixtureId: fixtureA, teamId: footballTeamsA[0] ?? '' },
        ...{ divisionId: divisionA, seasonId: seasonA, competitionId: competitionA },
      };
      const ofOrgs = listRoutes(app).filter(({ path }) => path.startsWith('/v1/orgs/:orgId'));
      expect(ofOrgs.length).toBeGreaterThanOrEqual(routes.length);
      for (const { method, path } of ofOrgs) {
        if (OPEN.includes(`${method} ${path}`)) continue;
        const url = path.replace(/:(\w+)/g, (_all, param: string) => ids[param] ?? 'x');
        const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        const agent = http();
        const res = await agent[verb](url).set(...bearer(standIn.accessToken));
        expect([`${method} ${path}`, res.status, res.body]).toEqual([
          `${method} ${path}`,
          404,
          { message: 'orgs.notFound' },
        ]);
      }
    });
  });

  it('gives a non-member 404 (not 403) even on a role-restricted route', async () => {
    const outsider = await registerUser(app);
    await http()
      .post(`/v1/orgs/${orgA}/invitations`)
      .set(...bearer(outsider.accessToken))
      .send({ email: uniqueEmail(), role: 'FAN' })
      .expect(404);
  });

  it.each<Role>(['TEAM_MANAGER', 'TEAM_SCORER', 'SCORER', 'REFEREE', 'PLAYER', 'FAN'])(
    'lets a %s member read the org but not invite (403)',
    async (role) => {
      const member = await registerUser(app);
      await db.membership.create({ data: { userId: member.user.id, organisationId: orgA, role } });
      await http()
        .get(`/v1/orgs/${orgA}`)
        .set(...bearer(member.accessToken))
        .expect(200);
      await http()
        .post(`/v1/orgs/${orgA}/invitations`)
        .set(...bearer(member.accessToken))
        .send({ email: uniqueEmail(), role: 'FAN' })
        .expect(403);
    },
  );

  it('loses access once the membership is removed', async () => {
    const member = await registerUser(app);
    const m = await db.membership.create({
      data: { userId: member.user.id, organisationId: orgA, role: 'FAN' },
    });
    await http()
      .get(`/v1/orgs/${orgA}`)
      .set(...bearer(member.accessToken))
      .expect(200);
    await db.membership.delete({ where: { id: m.id } });
    await http()
      .get(`/v1/orgs/${orgA}`)
      .set(...bearer(member.accessToken))
      .expect(404);
  });

  it("does not list another tenant's org", async () => {
    const res = await http()
      .get('/v1/orgs')
      .set(...bearer(ownerA.accessToken))
      .expect(200);
    const ids = (res.body as { id: string }[]).map((o) => o.id);
    expect(ids).toContain(orgA);
    expect(ids).not.toContain(orgB);
  });

  it('pins invitations created through the guard to the guarded org', async () => {
    const res = await http()
      .post(`/v1/orgs/${orgA}/invitations`)
      .set(...bearer(ownerA.accessToken))
      .send({ email: uniqueEmail('pin'), role: 'FAN' })
      .expect(201);
    const row = await db.invitation.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.organisationId).toBe(orgA);
  });
});
