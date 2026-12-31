import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import { mkdtemp, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { io } from '../../../packages/sdk/test/raw-socket';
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
 * Review Focus #1: no public route may give away anything private. One published
 * organisation, with players shown, is filled with recognisable private values;
 * every public route is then read as raw text and searched for them.
 *
 * A new public route: add it to PUBLIC_ROUTES (the suite fails until you do).
 * New private data: store it in `beforeAll` and add it to SENTINELS.
 */

const YEAR = new Date().getUTCFullYear();

/** What must never appear. Plain letters and digits, so no encoding hides one. */
const SENTINELS = {
  'an adult’s date of birth': '1987-06-05',
  'a child’s date of birth': `${YEAR - 12}-03-04`,
  'a hidden player’s first name': 'Zqhiddenfirst',
  'a hidden player’s last name': 'Zqhiddenlast',
  'a hidden player’s display name': 'Zqhiddenshown',
  'a child’s first name': 'Zqchildfirst',
  'a child’s last name': 'Zqchildlast',
  'a player of unknown age in an age-group team': 'Zqunknownage',
  'a player’s gender': 'UNDISCLOSED',
  'an adjustment reason': 'Zqreason',
  'a draft news title': 'Zqdrafttitle',
  'a draft news body': 'Zqdraftbody',
  'an archived competition': 'Zqarchivedcup',
  'an archived competition’s season': 'Zqarchivedseason',
  'an archived competition’s division': 'Zqarchiveddivision',
  'a member’s email': uniqueEmail('zqmember'),
  'a member’s name': 'Zqmembername',
  'another organisation’s team': 'Zqforeignteam',
  'a scoring phone’s id for an event': 'Zqclientid',
  'a scoring phone': 'Zqdeviceid',
  'a scorer’s id': 'Zqscorerid',
  'a sign-off name': 'Zqsignoffname',
  'the note of a flag': 'Zqflagnote',
  'why a result was confirmed': 'Zqconfirmedas',
  'the hash of a record': 'Zqrecordhash',
  'an official': 'Zqofficialname',
  'the phone number of an official': '0775550188',
  'the email of an official': uniqueEmail('zqofficial'),
  'the referee who was appointed': 'Zqappointedname',
  'who signed for a team': 'Zqteamsigner',
  'the hash of a match code': 'Zqcodehash',
};

/** The title of the published post: news routes must give it, or they were read empty. */
const PUBLISHED_NEWS = 'Zqpublishednews';

/** The full name of a visible adult: it must appear, or the sweep would prove nothing. */
const ADULT_NAME = 'Zqopenfirst Zqopenlast';

/** Field names that are never public, whatever they hold. */
const PRIVATE_FIELDS = [
  'officials',
  'refereeMustSign',
  'appointedName',
  'signOffs',
  'recordHash',
  'resultStale',
  'resultProblem',
  'dateOfBirth',
  'photoUrl',
  'hiddenFromPublic',
  'wasInAgeGroupTeam',
  'createdAt',
  'updatedAt',
  'archivedAt',
  'publishedAt',
  'organisationId',
  'userId',
  'createdById',
  'clientId',
  'deviceId',
  'scorerUserId',
  'seats',
  'seatKind',
  'flags',
  'note',
  'joinCodes',
  'codeHash',
  'grants',
  'clockPhone',
  'twoTeam',
  'passwordHash',
  'email',
  'reason',
];

/** Dates may also be written without separators (calendars). */
const spellings = (value: string): string[] =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? [value, value.replace(/-/g, '')] : [value];

/**
 * The names of the sentinels and private fields in a raw response. News alone
 * gives `publishedAt`: when a post was published is part of the post.
 */
function leaks(raw: string, allowed: string[] = []): string[] {
  // A calendar folds long lines: join them, or a fold could hide a value.
  const text = raw.replace(/\r?\n[ \t]/g, '').toLowerCase();
  const values = Object.entries(SENTINELS)
    .filter(([, value]) => spellings(value).some((s) => text.includes(s.toLowerCase())))
    .map(([name]) => name);
  const fields = PRIVATE_FIELDS.filter(
    (f) => !allowed.includes(f) && text.includes(`"${f.toLowerCase()}"`),
  );
  return [...values, ...fields];
}

describe('Privacy sweep of the public API', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let mediaDir: string;
  let owner: RegisteredUser;
  let orgId: string;
  let foreignOrgId: string;
  let mediaKey: string;
  let divisionId: string;
  let teamId: string;
  let fixtureId: string;
  let postSlug: string;
  /** Ids of the players who may not be named: not even those are public. */
  let unnamedIds: string[];
  /** Ids of the accounts behind the match: who signed, recorded, flagged or joined with a code. */
  let accountIds: string[];
  const slug = uniqueSlug('sweep');

  /** Every public route as registered, with a request for the seeded organisation. */
  const PUBLIC_ROUTES: Record<string, (siteSlug: string) => string> = {
    // Not of one site: asked for this organisation by name.
    '/v1/public/directory': () => '/v1/public/directory?q=Sweep+League',
    '/v1/public/sites/:slug': (s) => `/v1/public/sites/${s}`,
    '/v1/public/sites/:slug/competitions': (s) => `/v1/public/sites/${s}/competitions`,
    '/v1/public/sites/:slug/fixtures': (s) => `/v1/public/sites/${s}/fixtures`,
    '/v1/public/sites/:slug/fixtures/:id': (s) => `/v1/public/sites/${s}/fixtures/${fixtureId}`,
    '/v1/public/sites/:slug/divisions/:id/standings': (s) =>
      `/v1/public/sites/${s}/divisions/${divisionId}/standings`,
    '/v1/public/sites/:slug/divisions/:id/leaders': (s) =>
      `/v1/public/sites/${s}/divisions/${divisionId}/leaders`,
    '/v1/public/sites/:slug/teams': (s) => `/v1/public/sites/${s}/teams`,
    '/v1/public/sites/:slug/teams/:id': (s) => `/v1/public/sites/${s}/teams/${teamId}`,
    '/v1/public/sites/:slug/calendar.ics': (s) => `/v1/public/sites/${s}/calendar.ics`,
    '/v1/public/sites/:slug/news': (s) => `/v1/public/sites/${s}/news`,
    '/v1/public/sites/:slug/news/:postSlug': (s) => `/v1/public/sites/${s}/news/${postSlug}`,
    '/v1/public/media/:key': () => `/v1/public/media/${mediaKey}`,
  };

  /** The same routes read with filters, which the router does not list. */
  const FILTERED: Record<string, (siteSlug: string) => string> = {
    '/v1/public/sites/:slug/calendar.ics?teamId': (s) =>
      `/v1/public/sites/${s}/calendar.ics?teamId=${teamId}`,
    '/v1/public/sites/:slug/calendar.ics?divisionId': (s) =>
      `/v1/public/sites/${s}/calendar.ics?divisionId=${divisionId}`,
    '/v1/public/sites/:slug/calendar.ics?teamId&divisionId': (s) =>
      `/v1/public/sites/${s}/calendar.ics?teamId=${teamId}&divisionId=${divisionId}`,
  };
  const READS = Object.entries({ ...PUBLIC_ROUTES, ...FILTERED });

  const http = () => request(app.getHttpServer());

  /** Status, headers and the untouched body, as one text. */
  async function raw(path: string, token?: string) {
    const req = http().get(path);
    if (token) req.set(...bearer(token));
    const res = await req.buffer(true).parse((stream, done) => {
      const chunks: Buffer[] = [];
      const incoming = stream as unknown as IncomingMessage;
      incoming.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      incoming.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')));
    });
    const body = res.body as string;
    return { status: res.status, headers: res.headers, body, text: rawText(res.headers, body) };
  }
  const rawText = (headers: object, body: string) => `${JSON.stringify(headers)}\n${body}`;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), 'ss-media-sweep-'));
    app = await createApp(loadConfig({ ...process.env, MEDIA_DIR: mediaDir }));
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app, SENTINELS['a member’s email'], SENTINELS['a member’s name']);

    const send = async (method: 'post' | 'put' | 'patch', path: string, body: object) => {
      const call = http()[method](`/v1/orgs${path}`);
      const res = await call.set(...bearer(owner.accessToken)).send(body);
      if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
      return res.body as { id: string };
    };
    const add = async (path: string, body: object) => (await send('post', path, body)).id;

    const org = { type: 'LEAGUE', countryCode: 'ZW' };
    orgId = await add('', { ...org, name: 'Sweep League', slug });
    foreignOrgId = await add('', { ...org, name: 'Other League', slug: uniqueSlug('other') });
    const team = { sport: 'football', gender: 'MEN' };
    await add(`/${foreignOrgId}/teams`, {
      ...team,
      name: SENTINELS['another organisation’s team'],
    });

    // Players are shown, the setting under which a mistake would do most harm.
    await send('patch', `/${orgId}/site`, { published: true, showPlayers: true });
    const logo = await http()
      .put(`/v1/orgs/${orgId}/site/logo`)
      .set(...bearer(owner.accessToken))
      .set('Content-Type', 'image/png')
      .send(await solid(8, 8).png().toBuffer())
      .expect(200);
    mediaKey = (logo.body as { logoUrl: string }).logoUrl.replace('/media/', '');

    const gender = SENTINELS['a player’s gender'];
    const adult = await add(`/${orgId}/players`, {
      firstName: ADULT_NAME.split(' ')[0],
      lastName: ADULT_NAME.split(' ')[1],
      gender,
      dateOfBirth: SENTINELS['an adult’s date of birth'],
    });
    const hidden = await add(`/${orgId}/players`, {
      firstName: SENTINELS['a hidden player’s first name'],
      lastName: SENTINELS['a hidden player’s last name'],
      displayName: SENTINELS['a hidden player’s display name'],
      gender,
      dateOfBirth: SENTINELS['an adult’s date of birth'],
    });
    await send('patch', `/${orgId}/players/${hidden}`, { hiddenFromPublic: true });
    const child = await add(`/${orgId}/players`, {
      firstName: SENTINELS['a child’s first name'],
      lastName: SENTINELS['a child’s last name'],
      gender,
      dateOfBirth: SENTINELS['a child’s date of birth'],
    });

    const unknownAge = await add(`/${orgId}/players`, {
      firstName: SENTINELS['a player of unknown age in an age-group team'],
      lastName: 'Player',
      gender,
    });
    unnamedIds = [hidden, child, unknownAge];

    const home = await add(`/${orgId}/teams`, { ...team, name: 'Sweep Home' });
    teamId = home;
    const juniors = await add(`/${orgId}/teams`, { ...team, name: 'Juniors', ageGroup: 'U15' });
    const away = await add(`/${orgId}/teams`, { ...team, name: 'Sweep Away' });
    const competition = async (name: string, season: string, division: string) => {
      const id = await add(`/${orgId}/competitions`, { name, sport: 'football' });
      const seasonId = await add(`/${orgId}/competitions/${id}/seasons`, {
        name: season,
        startsOn: `${YEAR}-01-01`,
        endsOn: `${YEAR}-12-31`,
      });
      const division_ = await add(`/${orgId}/seasons/${seasonId}/divisions`, { name: division });
      await send('put', `/${orgId}/divisions/${division_}/teams`, {
        teamIds: [home, away, juniors],
      });
      return { id, seasonId, divisionId: division_ };
    };
    const played = async (division: string, kickoffDate: string) => {
      const id = await add(`/${orgId}/divisions/${division}/fixtures`, {
        round: 1,
        homeTeamId: home,
        awayTeamId: away,
        kickoffDate,
        kickoffTime: '15:00',
      });
      await send('put', `/${orgId}/fixtures/${id}/result`, {
        home: { score: 1 },
        away: { score: 0 },
      });
      return id;
    };
    const shown = await competition('Sweep Cup', 'Sweep Season', 'Sweep Division');
    divisionId = shown.divisionId;
    const archived = await competition(
      SENTINELS['an archived competition'],
      SENTINELS['an archived competition’s season'],
      SENTINELS['an archived competition’s division'],
    );
    // Earlier matches between the same teams: one is a past meeting, one is archived.
    await played(divisionId, `${YEAR}-01-03`);
    await played(archived.divisionId, `${YEAR}-01-04`);
    // No API archives a competition yet.
    await db.competition.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });

    // A played match with all four players in the squad, the lineup and the events.
    const players = [adult, ...unnamedIds];
    await send('put', `/${orgId}/seasons/${shown.seasonId}/teams/${juniors}/squad`, {
      members: [{ playerId: unknownAge }],
    });
    await send('put', `/${orgId}/seasons/${shown.seasonId}/teams/${home}/squad`, {
      members: players.map((playerId, i) => ({ playerId, shirtNumber: i + 1 })),
    });
    fixtureId = await add(`/${orgId}/divisions/${divisionId}/fixtures`, {
      round: 1,
      homeTeamId: home,
      awayTeamId: away,
      kickoffDate: `${YEAR}-01-10`,
      kickoffTime: '15:00',
    });
    await send('put', `/${orgId}/fixtures/${fixtureId}/lineups/${home}`, {
      entries: players.map((playerId) => ({ playerId, starter: true })),
    });
    for (const playerId of players) {
      await add(`/${orgId}/fixtures/${fixtureId}/events`, {
        type: 'goal',
        teamId: home,
        playerId,
        // Everyone who may not be named is also somebody's assist.
        secondaryPlayerId: players[(players.indexOf(playerId) + 1) % players.length],
        clockMs: 1000,
      });
    }
    await send('post', `/${orgId}/fixtures/${fixtureId}/result/from-events`, {});
    // What only the scoring side knows. No route writes these yet.
    const scored = { organisationId: orgId, fixtureId };
    const first = await db.matchEvent.findFirstOrThrow({ where: scored, orderBy: { seq: 'asc' } });
    await db.matchEvent.update({
      where: { id: first.id },
      data: { clientId: SENTINELS['a scoring phone’s id for an event'] },
    });
    await db.matchState.update({
      where: { fixtureId },
      data: {
        deviceId: SENTINELS['a scoring phone'],
        scorerUserId: SENTINELS['a scorer’s id'],
      },
    });
    await db.matchSeat.create({
      data: {
        ...scored,
        side: 'home',
        deviceId: SENTINELS['a scoring phone'],
        userId: owner.user.id,
        kind: 'team',
      },
    });
    await db.matchFlag.create({
      data: {
        ...scored,
        opId: 'flag',
        bySide: 'away',
        aboutId: first.id,
        note: SENTINELS['the note of a flag'],
        raisedById: owner.user.id,
      },
    });
    await db.matchSignOff.create({
      data: {
        ...scored,
        role: 'REFEREE',
        name: SENTINELS['a sign-off name'],
        appointedName: SENTINELS['the referee who was appointed'],
        side: 'home',
        deviceId: SENTINELS['a scoring phone'],
        signedAt: new Date(),
      },
    });
    const guest = await registerUser(app, undefined, SENTINELS['who signed for a team']);
    accountIds = [owner.user.id, guest.user.id];
    for (const [i, role] of (['HOME_TEAM', 'AWAY_TEAM'] as const).entries()) {
      await db.matchSignOff.create({
        data: {
          ...scored,
          role,
          method: 'account',
          userId: accountIds[i],
          name: SENTINELS['who signed for a team'],
          recordHash: SENTINELS['the hash of a record'],
          signedAt: new Date(),
        },
      });
    }
    await db.matchJoinCode.create({
      data: {
        ...scored,
        teamId: away,
        codeHash: SENTINELS['the hash of a match code'],
        createdById: owner.user.id,
      },
    });
    await db.matchGrant.create({ data: { ...scored, teamId: away, userId: guest.user.id } });
    await db.matchSignOff.create({
      data: {
        ...scored,
        role: 'LEAGUE',
        method: 'league',
        userId: owner.user.id,
        name: SENTINELS['a sign-off name'],
        reason: SENTINELS['why a result was confirmed'],
        recordHash: SENTINELS['the hash of a record'],
        signedAt: new Date(),
      },
    });
    await db.matchState.update({
      where: { fixtureId },
      data: { twoTeam: true, resultStale: true, resultProblem: 'results.drawNotAllowed' },
    });
    await db.fixture.update({ where: { id: fixtureId }, data: { verification: 'league' } });
    const officialId = await add(`/${orgId}/officials`, {
      fullName: SENTINELS['an official'],
      phone: SENTINELS['the phone number of an official'],
      email: SENTINELS['the email of an official'],
    });
    await send('put', `/${orgId}/fixtures/${fixtureId}/officials`, [
      { role: 'REFEREE', officialId },
    ]);
    await add(`/${orgId}/divisions/${divisionId}/adjustments`, {
      teamId: away,
      column: 'PTS',
      delta: -1,
      reason: SENTINELS['an adjustment reason'],
    });

    // Calendars start 90 days back, so give them matches that are always recent
    // enough, one of them in the archived competition.
    await db.fixture.createMany({
      data: [divisionId, archived.divisionId].map((id) => ({
        organisationId: orgId,
        divisionId: id,
        round: 2,
        homeTeamId: home,
        awayTeamId: away,
        kickoffAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      })),
    });

    await add(`/${orgId}/news`, {
      title: SENTINELS['a draft news title'],
      body: SENTINELS['a draft news body'],
    });
    const post = (await send('post', `/${orgId}/news`, {
      title: PUBLISHED_NEWS,
      body: 'For everyone.',
    })) as { id: string; slug: string };
    postSlug = post.slug;
    await send('patch', `/${orgId}/news/${post.id}`, { published: true });
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
    await rm(mediaDir, { recursive: true, force: true });
  });

  it('covers every public route', () => {
    const served = listRoutes(app)
      .map((r) => r.path)
      .filter((path) => /^\/v1\/public(\/|$)/i.test(path));
    expect(Object.keys(PUBLIC_ROUTES).sort()).toEqual([...new Set(served)].sort());
  });

  // Without this, a value that was never stored, or a search that finds nothing, would pass.
  it('would find every private value where it is allowed to be', async () => {
    const paths = [
      '/v1/me',
      `/v1/orgs/${orgId}/players`,
      `/v1/orgs/${orgId}/competitions`,
      `/v1/orgs/${orgId}/divisions/${divisionId}/adjustments`,
      `/v1/orgs/${foreignOrgId}/teams`,
      `/v1/orgs/${orgId}/news`,
      `/v1/orgs/${orgId}/officials`,
    ];
    const pages = await Promise.all(paths.map((p) => raw(p, owner.accessToken)));
    expect(pages.map((p) => p.status)).toEqual(paths.map(() => 200));
    const inOrg = { where: { organisationId: orgId }, select: { name: true } };
    const all = { where: { organisationId: orgId } };
    const stored = [
      await db.season.findMany(inOrg),
      await db.division.findMany(inOrg),
      await db.matchEvent.findMany(all),
      await db.matchState.findMany(all),
      await db.matchSignOff.findMany(all),
      await db.matchFlag.findMany(all),
      await db.matchJoinCode.findMany(all),
      await db.matchGrant.findMany(all),
      await db.matchSeat.findMany(all),
    ];
    const found = leaks(pages.map((p) => p.text).join('\n') + JSON.stringify(stored));
    expect(found).toEqual(expect.arrayContaining(Object.keys(SENTINELS)));
    for (const id of accountIds) expect(JSON.stringify(stored)).toContain(id);
    const roles = await db.matchSignOff.findMany({ where: { fixtureId }, select: { role: true } });
    expect(roles).toHaveLength(4);
    expect(leaks(rawText({ 'x-name': 'zqchildfirst' }, ''))).toEqual(['a child’s first name']);
    expect(leaks('SUMMARY:Zqchild\r\n first')).toEqual(['a child’s first name']);
  });

  describe.each(READS)('%s', (route, path) => {
    it('gives nothing private away', async () => {
      const res = await raw(path(slug));
      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      expect(leaks(res.text, route.includes('/news') ? ['publishedAt'] : [])).toEqual([]);
      expect([...unnamedIds, ...accountIds].filter((id) => res.text.includes(id))).toEqual([]);
      expect(res.headers['cache-control']).toMatch(/^public, max-age=\d+/);
      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });

  it('a live message gives nothing private away', async () => {
    const server = app.getHttpServer() as { address(): AddressInfo; listen(port: number): void };
    if (!server.address()) await app.listen(0, '127.0.0.1');
    const socket = io(`http://127.0.0.1:${server.address().port}`, {
      path: '/v1/live',
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      // The raw frames, before the client reads anything out of them.
      const frames: string[] = [];
      socket.io.on('open', () =>
        socket.io.engine.on('packet', (packet) => frames.push(JSON.stringify(packet))),
      );
      const message = new Promise((resolve) => socket.once('match', resolve));
      const answer: unknown = await socket.emitWithAck('watch', { slug, fixtureIds: [fixtureId] });
      expect(answer).toEqual({ ok: true });
      const match = (await message) as {
        fixture: { id: string };
        lineups: { home: { player: { name: string } | null }[] };
        timeline: { player: { name: string } | null }[];
      };
      const text = `${frames.join('\n')}\n${JSON.stringify(match)}`;
      expect(frames.join()).toContain('timeline');
      expect(leaks(text)).toEqual([]);
      expect([...unnamedIds, ...accountIds].filter((id) => text.includes(id))).toEqual([]);
      // It is the full match, with the one player who may be named.
      expect(match.fixture.id).toBe(fixtureId);
      expect(match.lineups.home.map((e) => e.player?.name ?? null).sort()).toEqual(
        [ADULT_NAME, null, null, null].sort(),
      );
      expect(match.timeline.map((e) => e.player?.name ?? null)).toEqual([
        ADULT_NAME,
        null,
        null,
        null,
      ]);
    } finally {
      socket.disconnect();
    }
  });

  it.each(READS.filter(([route]) => route.includes('/news')))(
    '%s holds the published post',
    async (_route, path) => {
      expect((await raw(path(slug))).body).toContain(PUBLISHED_NEWS);
    },
  );

  // An empty calendar would give nothing away whatever the feed did.
  it.each(READS.filter(([route]) => route.includes('calendar.ics')))(
    '%s holds the shown match, not the archived one',
    async (_route, path) => {
      const res = await raw(path(slug));
      expect(res.body.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    },
  );

  // The other half of the proof: names do get out here, so the ones above were held back.
  it('names the visible adult in the squad, the lineup and the timeline', async () => {
    const team = JSON.parse((await raw(`/v1/public/sites/${slug}/teams/${teamId}`)).body) as {
      squad: { player: { name: string } }[];
    };
    expect(team.squad.map((m) => m.player.name)).toEqual([ADULT_NAME]);
    const match = JSON.parse(
      (await raw(`/v1/public/sites/${slug}/fixtures/${fixtureId}`)).body,
    ) as {
      lineups: { home: { player: { name: string } | null }[] };
      timeline: {
        player: { name: string } | null;
        secondaryPlayer: { name: string } | null;
      }[];
      pastMeetings: unknown[];
      verification: string | null;
    };
    // The word, and not that it was the league that confirmed it.
    expect(match.verification).toBe('confirmed');
    const names = (list: ({ name: string } | null)[]) => list.map((p) => p?.name ?? null);
    expect(names(match.lineups.home.map((e) => e.player)).sort()).toEqual(
      [ADULT_NAME, null, null, null].sort(),
    );
    expect(names(match.timeline.map((e) => e.player))).toEqual([ADULT_NAME, null, null, null]);
    expect(names(match.timeline.map((e) => e.secondaryPlayer))).toEqual([
      null,
      null,
      null,
      ADULT_NAME,
    ]);
    expect(match.pastMeetings).toHaveLength(1);
  });

  it('names only the visible adult among the leaders, first', async () => {
    const { boards } = JSON.parse(
      (await raw(`/v1/public/sites/${slug}/divisions/${divisionId}/leaders`)).body,
    ) as { boards: { rows: { rank: number; player: { name: string } }[] }[] };
    const named = boards.map((b) => b.rows.map((r) => [r.rank, r.player.name]));
    expect(named).toEqual([[[1, ADULT_NAME]], [[1, ADULT_NAME]]]);
  });

  it('the directory holds the published organisation, not the unpublished one', async () => {
    const read = async (q: string) => (await raw(`/v1/public/directory?q=${q}`)).body;
    expect(await read('Sweep+League')).toContain(slug);
    expect(await read('Other+League')).toBe('{"items":[],"nextCursor":null}');
  });

  it.each(READS.filter(([route]) => route.includes(':slug')))(
    '%s is the same 404 for a site that is not published',
    async (_route, path) => {
      const { slug: unpublished } = await db.organisation.findUniqueOrThrow({
        where: { id: foreignOrgId },
      });
      const res = await http().get(path(unpublished)).expect(404);
      expect(res.body).toEqual({ message: 'sites.notFound' });
      expect(res.headers['cache-control']).toBe('no-store');
    },
  );
});
