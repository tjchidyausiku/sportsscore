import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type FixtureStatus, type Prisma } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** Kickoffs are relative to now: the feed starts 90 days back. */
const inDays = (days: number): Date => new Date(Math.floor(Date.now() / HOUR) * HOUR + days * DAY);
const stamp = (date: Date): string => date.toISOString().replace(/[-:]|\.\d{3}/g, '');

type Event = Record<string, string>;

/** The events of a feed, unfolded, by property name. */
function events(ics: string): Event[] {
  return ics
    .replace(/\r\n /g, '')
    .split('BEGIN:VEVENT\r\n')
    .slice(1)
    .map((block) =>
      Object.fromEntries(
        (block.split('\r\nEND:VEVENT\r\n')[0] ?? '')
          .split('\r\n')
          .filter(Boolean)
          .map((line) => {
            const at = line.indexOf(':');
            return [line.slice(0, at), line.slice(at + 1)];
          }),
      ),
    );
}

describe('Public calendar feeds', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let orgId: string;
  let slug: string;
  let home: string;
  let away: string;
  let other: string;
  let league: { competitionId: string; divisionId: string };

  const http = () => request(app.getHttpServer());
  const url = (query = '') => `/v1/public/sites/${slug}/calendar.ics${query}`;
  const read = async (query = ''): Promise<string> =>
    (await http().get(url(query)).expect(200)).text;
  const uids = async (query = ''): Promise<(string | undefined)[]> =>
    events(await read(query)).map((e) => e.UID);
  const uid = (id: string): string => `fixture-${id}@sportsscore`;

  async function send(method: 'post' | 'put' | 'patch', path: string, body: object) {
    const call = http()[method](`/v1/orgs${path}`);
    const res = await call.set(...bearer(owner.accessToken)).send(body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
    return res.body as { id: string };
  }
  const post = async (path: string, body: object) => (await send('post', path, body)).id;
  const patchSite = (body: object) => send('patch', `/${orgId}/site`, body);

  const addTeam = (name: string, extra: object = {}) =>
    post(`/${orgId}/teams`, { name, sport: 'football', gender: 'MEN', ...extra });

  async function addCompetition(name: string, teamIds: string[], sport = 'football') {
    const year = new Date().getUTCFullYear();
    const competitionId = await post(`/${orgId}/competitions`, { name, sport });
    const seasonId = await post(`/${orgId}/competitions/${competitionId}/seasons`, {
      name: 'Season',
      startsOn: `${year}-01-01`,
      endsOn: `${year}-12-31`,
    });
    const divisionId = await post(`/${orgId}/seasons/${seasonId}/divisions`, { name: 'Division' });
    await send('put', `/${orgId}/divisions/${divisionId}/teams`, { teamIds });
    return { competitionId, divisionId };
  }

  const addFixture = async (
    kickoffAt: Date,
    over: Partial<Prisma.FixtureUncheckedCreateInput> = {},
  ): Promise<string> =>
    (
      await db.fixture.create({
        data: {
          organisationId: orgId,
          divisionId: league.divisionId,
          round: 1,
          homeTeamId: home,
          awayTeamId: away,
          kickoffAt,
          ...over,
        },
      })
    ).id;

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
  });

  beforeEach(async () => {
    slug = uniqueSlug('cal');
    orgId = await post('', { type: 'LEAGUE', name: 'Calendar League', slug, countryCode: 'ZW' });
    await patchSite({ published: true });
    home = await addTeam('Home FC');
    away = await addTeam('Away FC');
    other = await addTeam('Other FC');
    league = await addCompetition('League', [home, away, other]);
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  it('is a calendar file, cached like the rest of the public API', async () => {
    const venueId = await post(`/${orgId}/venues`, { name: 'Rufaro', address: '1 Main Rd, Mbare' });
    const kickoff = inDays(7);
    const id = await addFixture(kickoff, { venueId });
    const res = await http().get(url()).expect(200);

    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('inline; filename="calendar.ics"');
    expect(res.headers['cache-control']).toBe('public, max-age=1');
    expect(res.text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(res.text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(res.text).toContain('\r\nX-WR-CALNAME:Calendar League\r\nNAME:Calendar League\r\n');

    const { updatedAt } = await db.fixture.findUniqueOrThrow({ where: { id } });
    expect(events(res.text)).toEqual([
      {
        UID: uid(id),
        DTSTAMP: stamp(updatedAt),
        'LAST-MODIFIED': stamp(updatedAt),
        DTSTART: stamp(kickoff),
        DTEND: stamp(new Date(kickoff.getTime() + 2 * HOUR)),
        SUMMARY: 'Home FC v Away FC',
        LOCATION: 'Rufaro\\, 1 Main Rd\\, Mbare',
        STATUS: 'CONFIRMED',
      },
    ]);
  });

  it('a site without matches has an empty calendar, and a match may have no venue', async () => {
    expect(events(await read())).toEqual([]);
    await addFixture(inDays(1));
    expect(events(await read())[0]).not.toHaveProperty('LOCATION');
  });

  it('the length follows the sport, and an unknown sport gets two hours', async () => {
    const kickoff = inDays(3);
    const minutes = async (): Promise<number> => {
      const [event] = events(await read());
      const at = (s = '') =>
        Date.parse(s.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      return (at(event?.DTEND) - at(event?.DTSTART)) / 60_000;
    };
    await addFixture(kickoff);
    for (const [sport, length] of [
      ['football', 120],
      ['rugby', 110],
      ['netball', 90],
      ['basketball', 70],
      ['no-longer-registered', 120],
    ] as const) {
      await db.competition.update({ where: { id: league.competitionId }, data: { sport } });
      expect([sport, await minutes()]).toEqual([sport, length]);
    }
  });

  it('shows the score once completed, and each status', async () => {
    const add = (days: number, status: FixtureStatus, extra: object = {}) =>
      addFixture(inDays(days), { status, ...extra });
    const result = { homeResult: { score: 2 }, awayResult: { score: 1 } };
    await add(1, 'SCHEDULED');
    await add(2, 'LIVE', result);
    await add(3, 'COMPLETED', result);
    await add(4, 'COMPLETED');
    await add(5, 'POSTPONED');
    await add(6, 'CANCELLED');
    await add(7, 'ABANDONED');
    await add(8, 'COMPLETED', { ...result, verification: 'provisional' });
    await add(9, 'COMPLETED', { ...result, verification: 'league' });
    expect(events(await read()).map((e) => [e.SUMMARY, e.STATUS])).toEqual([
      ['Home FC v Away FC', 'CONFIRMED'],
      ['Home FC v Away FC', 'CONFIRMED'],
      ['Home FC 2–1 Away FC', 'CONFIRMED'],
      ['Home FC v Away FC', 'CONFIRMED'],
      ['Postponed: Home FC v Away FC', 'TENTATIVE'],
      ['Home FC v Away FC', 'CANCELLED'],
      ['Home FC v Away FC', 'CANCELLED'],
      ['Home FC 2–1 Away FC (provisional)', 'CONFIRMED'],
      ['Home FC 2–1 Away FC', 'CONFIRMED'],
    ]);
  });

  it('a team feed holds only its matches', async () => {
    const asHome = await addFixture(inDays(1));
    const asAway = await addFixture(inDays(2), { homeTeamId: other, awayTeamId: home });
    await addFixture(inDays(3), { homeTeamId: away, awayTeamId: other });
    expect(await uids(`?teamId=${home}`)).toEqual([uid(asHome), uid(asAway)]);
  });

  it('a division feed holds only its matches, and both filters must match', async () => {
    const cup = await addCompetition('Cup', [home, away, other]);
    const inLeague = await addFixture(inDays(1));
    const inCup = await addFixture(inDays(2), { divisionId: cup.divisionId });
    const others = await addFixture(inDays(3), {
      divisionId: cup.divisionId,
      homeTeamId: away,
      awayTeamId: other,
    });
    expect(await uids()).toEqual([uid(inLeague), uid(inCup), uid(others)]);
    expect(await uids(`?divisionId=${cup.divisionId}`)).toEqual([uid(inCup), uid(others)]);
    expect(await uids(`?divisionId=${cup.divisionId}&teamId=${home}`)).toEqual([uid(inCup)]);
  });

  it('moving a match keeps its UID and changes its time', async () => {
    const id = await addFixture(inDays(5));
    const [before] = events(await read());
    const moved = inDays(12);
    await db.fixture.update({ where: { id }, data: { kickoffAt: moved } });
    const [after] = events(await read());
    expect(after?.UID).toBe(before?.UID);
    expect(after?.DTSTART).toBe(stamp(moved));
    expect(after?.DTSTART).not.toBe(before?.DTSTART);
  });

  it('starts 90 days ago and leaves out archived competitions', async () => {
    const old = await addCompetition('Old', [home, away]);
    await addFixture(inDays(-91));
    const recent = await addFixture(inDays(-89));
    await addFixture(inDays(1), { divisionId: old.divisionId });
    await db.competition.update({
      where: { id: old.competitionId },
      data: { archivedAt: new Date() },
    });
    expect(await uids()).toEqual([uid(recent)]);
  });

  it('holds the earliest 1000 matches, by kickoff then id', async () => {
    // Created latest first, so neither creation nor id order gives the answer.
    const kickoffs = Array.from({ length: 1002 }, (_, i) => inDays(1001 - i));
    // Two share the last place.
    kickoffs[1] = kickoffs[2] as Date;
    await db.fixture.createMany({
      data: kickoffs.map((kickoffAt, i) => ({
        id: `${slug}-${String(i).padStart(4, '0')}`,
        organisationId: orgId,
        divisionId: league.divisionId,
        round: 1,
        homeTeamId: home,
        awayTeamId: away,
        kickoffAt,
      })),
    });
    const all = await uids();
    expect(all).toHaveLength(1000);
    expect(all[0]).toBe(uid(`${slug}-1001`));
    // Indexes 1 and 2 kick off together after all the others: the lower id is kept.
    expect(all.slice(-2)).toEqual([uid(`${slug}-0003`), uid(`${slug}-0001`)]);
  });

  it('is named after its team or division', async () => {
    const name = async (query: string) => /^X-WR-CALNAME:(.*)\r$/m.exec(await read(query))?.[1];
    const { divisionId } = league;
    expect(await name(`?teamId=${home}`)).toBe('Home FC · Calendar League');
    expect(await name(`?divisionId=${divisionId}`)).toBe('Division · Calendar League');
    expect(await name(`?divisionId=${divisionId}&teamId=${home}`)).toBe(
      'Home FC · Division · Calendar League',
    );
  });

  it('names no player', async () => {
    await patchSite({ showPlayers: true });
    const playerId = await post(`/${orgId}/players`, {
      firstName: 'Zqfirst',
      lastName: 'Zqlast',
      gender: 'MALE',
      dateOfBirth: '1990-01-01',
    });
    const id = await addFixture(inDays(-1), { status: 'LIVE' });
    await send('put', `/${orgId}/fixtures/${id}/lineups/${home}`, {
      entries: [{ playerId, starter: true }],
    });
    await post(`/${orgId}/fixtures/${id}/events`, {
      type: 'goal',
      teamId: home,
      playerId,
      clockMs: 1000,
    });
    const ics = (await read()).toLowerCase();
    expect(ics).toContain(uid(id).toLowerCase());
    expect(ics).not.toMatch(/zqfirst|zqlast/);
  });

  it('hostile text in names stays inside its property', async () => {
    const commas = await addTeam('Smith, Jones; Co \\ Sons');
    // The API refuses newlines in names; a row written some other way must be harmless too.
    const { id: newlines } = await db.team.create({
      data: {
        organisationId: orgId,
        name: 'Bad\r\nEND:VEVENT\rBEGIN:VEVENT\nATTENDEE:x',
        sport: 'football',
        gender: 'MEN',
      },
    });
    await db.divisionEntry.createMany({
      data: [commas, newlines].map((teamId) => ({
        organisationId: orgId,
        divisionId: league.divisionId,
        teamId,
      })),
    });
    await db.organisation.update({
      where: { id: orgId },
      data: { name: 'League\r\nX-EVIL:1;,\\' },
    });
    await addFixture(inDays(1), { homeTeamId: commas, awayTeamId: newlines });

    const ics = await read();
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const lines = ics.replace(/\r\n /g, '').split('\r\n');
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.filter((l) => l === 'END:VEVENT')).toHaveLength(1);
    expect(lines.filter((l) => /^(ATTENDEE|X-EVIL)/.test(l))).toEqual([]);
    expect(lines).toContain('X-WR-CALNAME:League\\nX-EVIL:1\\;\\,\\\\');
    expect(events(ics)[0]?.SUMMARY).toBe(
      'Smith\\, Jones\\; Co \\\\ Sons v Bad\\nEND:VEVENT\\nBEGIN:VEVENT\\nATTENDEE:x',
    );
  });

  describe('404s', () => {
    const missing = async (query: string): Promise<unknown> => {
      const res = await http().get(url(query)).expect(404);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['content-disposition']).toBeUndefined();
      expect(res.headers['cache-control']).toBe('no-store');
      return res.body;
    };
    const TEAM_404 = { message: 'teams.notFound' };
    const DIVISION_404 = { message: 'divisions.notFound' };

    it('an unknown team is 404, as is a foreign, archived or malformed one', async () => {
      const unentered = await addTeam('Unentered');
      await db.team.update({ where: { id: other }, data: { archivedAt: new Date() } });
      for (const q of ['nope', '', '%00', 'a'.repeat(200), unentered, other]) {
        expect(await missing(`?teamId=${q}`)).toEqual(TEAM_404);
      }
      expect(await missing(`?teamId=${home}&teamId=${away}`)).toEqual(TEAM_404);
      expect(await missing(`?teamId[a]=${home}`)).toEqual(TEAM_404);
      // A good filter does not save a bad one.
      expect(await missing(`?divisionId=${league.divisionId}&teamId=nope`)).toEqual(TEAM_404);
      expect(await missing(`?divisionId=nope&teamId=${home}`)).toEqual(DIVISION_404);
    });

    it('an unknown, foreign, archived or malformed division is 404', async () => {
      const old = await addCompetition('Old', [home, away]);
      await db.competition.update({
        where: { id: old.competitionId },
        data: { archivedAt: new Date() },
      });
      for (const q of ['nope', '', '%00', 'a'.repeat(200), old.divisionId]) {
        expect(await missing(`?divisionId=${q}`)).toEqual(DIVISION_404);
      }
      const theirs = { team: home, division: league.divisionId };
      slug = uniqueSlug('cal');
      orgId = await post('', { type: 'LEAGUE', name: 'Other', slug, countryCode: 'ZW' });
      await patchSite({ published: true });
      expect(await missing(`?divisionId=${theirs.division}`)).toEqual(DIVISION_404);
      expect(await missing(`?teamId=${theirs.team}`)).toEqual(TEAM_404);
    });

    it('an unpublished site has no feed', async () => {
      await read(`?teamId=${home}`);
      await patchSite({ published: false });
      for (const q of ['', `?teamId=${home}`, `?divisionId=${league.divisionId}`, '?teamId=nope']) {
        expect(await missing(q)).toEqual({ message: 'sites.notFound' });
      }
    });
  });
});
