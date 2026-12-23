import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

/**
 * A player of unknown age who was ever linked to an age-group team is never named,
 * whatever happens to the rows that linked them. Every change here goes through the
 * admin API, as in normal use; names are read from the public API.
 */
describe('Who was in an age-group team stays unnamed', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let orgId: string;
  let slug: string;
  let seasonId: string;
  let divisionId: string;
  let senior: string;
  let rivals: string;
  let juniors: string;
  /** The match whose page is read: senior against rivals. */
  let shownMatch: string;
  let unknown: string;
  let adult: string;

  async function send<T = { id: string }>(
    method: 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body: object = {},
  ): Promise<T> {
    const call = request(app.getHttpServer())[method](`/v1/orgs${path}`);
    const res = await call.set(...bearer(owner.accessToken)).send(body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
    return res.body as T;
  }
  const add = async (path: string, body: object) => (await send('post', path, body)).id;
  const addTeam = (name: string, ageGroup: string | null = null) =>
    add(`/${orgId}/teams`, { name, sport: 'football', gender: 'MEN', ageGroup });
  const setAgeGroup = (teamId: string, ageGroup: string | null) =>
    send('patch', `/${orgId}/teams/${teamId}`, { ageGroup });
  const setSquad = (teamId: string, playerIds: string[]) =>
    send('put', `/${orgId}/seasons/${seasonId}/teams/${teamId}/squad`, {
      members: playerIds.map((playerId) => ({ playerId })),
    });
  const setLineup = (fixtureId: string, teamId: string, playerIds: string[]) =>
    send('put', `/${orgId}/fixtures/${fixtureId}/lineups/${teamId}`, {
      entries: playerIds.map((playerId) => ({ playerId, starter: true })),
    });
  const addMatch = (homeTeamId: string, awayTeamId: string, division = divisionId) =>
    add(`/${orgId}/divisions/${division}/fixtures`, {
      round: 1,
      homeTeamId,
      awayTeamId,
      kickoffDate: '2026-05-01',
      kickoffTime: '15:00',
    });
  const addDivision = async (name: string, teamIds: string[]) => {
    const id = await add(`/${orgId}/seasons/${seasonId}/divisions`, { name });
    await send('put', `/${orgId}/divisions/${id}/teams`, { teamIds });
    return id;
  };

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
  });
  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  beforeEach(async () => {
    slug = uniqueSlug('naming');
    orgId = await add('', { type: 'LEAGUE', name: 'Naming', slug, countryCode: 'ZW' });
    await send('patch', `/${orgId}/site`, { published: true, showPlayers: true });
    const competition = await add(`/${orgId}/competitions`, { name: 'Cup', sport: 'football' });
    seasonId = await add(`/${orgId}/competitions/${competition}/seasons`, {
      name: '2026',
      startsOn: '2026-01-01',
      endsOn: '2026-12-31',
    });
    senior = await addTeam('Senior');
    rivals = await addTeam('Rivals');
    juniors = await addTeam('Juniors', 'U15');
    divisionId = await addDivision('Premier', [senior, rivals, juniors]);

    const player = { lastName: 'Moyo', gender: 'UNDISCLOSED' };
    unknown = await add(`/${orgId}/players`, { ...player, firstName: 'Unknown' });
    adult = await add(`/${orgId}/players`, {
      ...player,
      firstName: 'Adult',
      dateOfBirth: '1990-01-01',
    });
    // Both play for the senior team, in every place that could name them.
    await setSquad(senior, [unknown, adult]);
    shownMatch = await addMatch(senior, rivals);
    await setLineup(shownMatch, senior, [unknown, adult]);
    for (const [playerId, secondaryPlayerId] of [
      [unknown, adult],
      [adult, unknown],
    ]) {
      await add(`/${orgId}/fixtures/${shownMatch}/events`, {
        type: 'goal',
        teamId: senior,
        playerId,
        secondaryPlayerId,
        clockMs: 0,
      });
    }
  });

  /** Everyone named on the squad, the lineup and the timeline. */
  async function named(): Promise<{ squad: string[]; lineup: string[]; timeline: string[] }> {
    type Named = { name: string } | null;
    const get = async (path: string) =>
      (await request(app.getHttpServer()).get(`/v1/public/sites/${slug}${path}`).expect(200)).body;
    const team = (await get(`/teams/${senior}`)) as { squad: { player: Named }[] };
    const match = (await get(`/fixtures/${shownMatch}`)) as {
      lineups: { home: { player: Named }[] };
      timeline: { player: Named; secondaryPlayer: Named }[];
    };
    const names = (list: Named[]) => list.flatMap((p) => (p ? [p.name] : [])).sort();
    return {
      squad: names(team.squad.map((m) => m.player)),
      lineup: names(match.lineups.home.map((e) => e.player)),
      timeline: names(match.timeline.flatMap((e) => [e.player, e.secondaryPlayer])),
    };
  }
  const ADULT = 'Adult Moyo';
  const UNKNOWN = 'Unknown Moyo';
  const ONLY_ADULT = { squad: [ADULT], lineup: [ADULT], timeline: [ADULT, ADULT] };
  const BOTH = {
    squad: [ADULT, UNKNOWN],
    lineup: [ADULT, UNKNOWN],
    timeline: [ADULT, ADULT, UNKNOWN, UNKNOWN],
  };

  /** Asserts that no row links the player to an age-group team any more. */
  async function expectNoTrace(): Promise<void> {
    const forAgeGroup = { organisationId: orgId, team: { ageGroup: { not: '' } } };
    expect([
      await db.squadMember.count({ where: forAgeGroup }),
      await db.lineupEntry.count({ where: forAgeGroup }),
      await db.matchEvent.count({ where: forAgeGroup }),
    ]).toEqual([0, 0, 0]);
  }

  it('names both while neither was ever in an age-group team', async () => {
    expect(await named()).toEqual(BOTH);
    await setAgeGroup(rivals, 'U17');
    await setAgeGroup(rivals, null);
    expect(await named()).toEqual(BOTH);
  });

  it('after leaving the age-group squad', async () => {
    await setSquad(juniors, [unknown, adult]);
    await setSquad(juniors, []);
    await expectNoTrace();
    expect(await named()).toEqual(ONLY_ADULT);
  });

  it('after the age-group lineup is replaced', async () => {
    const match = await addMatch(juniors, rivals);
    await setLineup(match, juniors, [unknown, adult]);
    await setLineup(match, juniors, []);
    await expectNoTrace();
    expect(await named()).toEqual(ONLY_ADULT);
  });

  it('after the fixtures with the age-group lineup are deleted', async () => {
    const division = await addDivision('Youth', [juniors, rivals]);
    await setLineup(await addMatch(juniors, rivals, division), juniors, [unknown, adult]);
    await send('delete', `/${orgId}/divisions/${division}/fixtures`);
    await expectNoTrace();
    expect(await named()).toEqual(ONLY_ADULT);
  });

  it.each(['playerId', 'secondaryPlayerId'])(
    'after an age-group event as %s, voided, and its fixture gone',
    async (role) => {
      const match = await addMatch(juniors, rivals);
      const event = await add(`/${orgId}/fixtures/${match}/events`, {
        type: 'goal',
        teamId: juniors,
        playerId: adult,
        clockMs: 0,
        [role]: unknown,
      });
      await send('post', `/${orgId}/fixtures/${match}/events/${event}/void`);
      // No route deletes a fixture with events: the row goes with a cascade.
      await db.fixture.delete({ where: { id: match } });
      await expectNoTrace();
      expect(await named()).toEqual(ONLY_ADULT);
    },
  );

  // Rows as they were before the flag existed: only the team edit can leave a trace.
  describe.each(['squad', 'lineup', 'player of an event', 'second player of an event'])(
    'linked by a %s',
    (link) => {
      async function linkTo(teamId: string): Promise<void> {
        const base = { organisationId: orgId, teamId };
        if (link === 'squad') {
          await db.squadMember.create({ data: { ...base, seasonId, playerId: unknown } });
          return;
        }
        const fixtureId = await addMatch(teamId, rivals);
        if (link === 'lineup') {
          await db.lineupEntry.create({
            data: { ...base, fixtureId, playerId: unknown, starter: true },
          });
          return;
        }
        const role = link.startsWith('second') ? 'secondaryPlayerId' : 'playerId';
        await db.matchEvent.create({
          data: { ...base, fixtureId, seq: 1, type: 'goal', clockMs: 0, [role]: unknown },
        });
      }

      it("after the team's age group is blanked", async () => {
        await linkTo(juniors);
        await setAgeGroup(juniors, null);
        await expectNoTrace();
        expect(await named()).toEqual(ONLY_ADULT);
      });

      it('after a team gains an age group and the rows go', async () => {
        const plain = await addTeam('Plain');
        await send('put', `/${orgId}/divisions/${divisionId}/teams`, {
          teamIds: [senior, rivals, juniors, plain],
        });
        await linkTo(plain);
        expect(await named()).toEqual(BOTH);
        await setAgeGroup(plain, 'U13');
        await db.squadMember.deleteMany({ where: { teamId: plain } });
        await db.fixture.deleteMany({ where: { homeTeamId: plain } });
        await expectNoTrace();
        expect(await named()).toEqual(ONLY_ADULT);
      });
    },
  );

  it('a date of birth decides by itself, and removing it does not name them again', async () => {
    await setSquad(juniors, [unknown]);
    await setSquad(juniors, []);
    const setBorn = (dateOfBirth: string | null) =>
      send('patch', `/${orgId}/players/${unknown}`, { dateOfBirth });
    await setBorn('1990-01-01');
    expect(await named()).toEqual(BOTH);
    await setBorn(null);
    expect(await named()).toEqual(ONLY_ADULT);
  });

  it('the mark is private: the admin API does not show it either', async () => {
    await setSquad(juniors, [unknown]);
    const res = await request(app.getHttpServer())
      .get(`/v1/orgs/${orgId}/players/${unknown}`)
      .set(...bearer(owner.accessToken))
      .expect(200);
    expect(res.body).not.toHaveProperty('wasInAgeGroupTeam');
  });

  describe('a squad change that meets an age-group edit', () => {
    /** Runs `change` while `held` is open in another transaction, then commits that one. */
    async function meet(
      held: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>,
      change: () => Promise<unknown>,
    ): Promise<void> {
      let settled = false;
      let running: Promise<unknown> = Promise.resolve();
      await db.$transaction(async (tx) => {
        await held(tx as never);
        running = change().finally(() => (settled = true));
        running.catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
        // It has to wait, or it decided on what it could not see yet.
        expect(settled).toBe(false);
      });
      await running;
    }
    let plain: string;
    beforeEach(async () => {
      plain = await addTeam('Plain');
    });
    const flagged = async () =>
      (await db.player.findUniqueOrThrow({ where: { id: unknown } })).wasInAgeGroupTeam;

    it('sees the age group the edit gives the team', async () => {
      await meet(
        (tx) => tx.team.update({ where: { id: plain }, data: { ageGroup: 'U15' } }),
        () => setSquad(plain, [unknown]),
      );
      expect(await flagged()).toBe(true);
    });

    it('is seen by the edit', async () => {
      await meet(
        (tx) =>
          tx.squadMember.create({
            data: { organisationId: orgId, seasonId, teamId: plain, playerId: unknown },
          }),
        () => setAgeGroup(plain, 'U15'),
      );
      expect(await flagged()).toBe(true);
    });

    it('leaves nobody out when both run at once', async () => {
      for (let i = 0; i < 10; i++) {
        const team = await addTeam(`Race ${i}`);
        await db.player.update({ where: { id: unknown }, data: { wasInAgeGroupTeam: false } });
        await Promise.all([setSquad(team, [unknown]), setAgeGroup(team, 'U15')]);
        expect(await flagged()).toBe(true);
      }
    });
  });
});
