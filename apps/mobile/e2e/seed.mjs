// The leagues that the flows play in, made through the API with names of this run only, and what
// the script itself does and asks there: log a goal, and look at how a scored match ended.
import { localParts } from '@ss/core';
import { createApiClient, createPublicClient } from '@ss/sdk';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { openPhone } from './away-phone.mjs';

// Not a secret: accounts in the local database, made for one run.
const PASSWORD = 'correct-horse-battery';
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DAY = 24 * 60 * 60_000;
/** Catches the API's e-mails on this computer. An invitation is nowhere else. */
const MAILPIT = 'http://localhost:8025';

/** Invented. The flows name them too. */
const TEAMS = [
  { name: 'Msasa Rovers', players: ['Tariro Example', 'Farai Sample', 'Simba Trial'] },
  { name: 'Kopje United', players: ['Rudo Example', 'Tendai Sample', 'Tapiwa Trial'] },
];
const SHIRTS = [
  { shirtNumber: 9, position: 'FWD' },
  { shirtNumber: 1, position: 'GK' },
  { shirtNumber: 14, position: 'MID' },
];

async function account(baseUrl, tag, displayName) {
  const email = `e2e-mobile-${tag}-${run}@example.com`;
  const guest = createApiClient({ baseUrl, getAccessToken: () => null });
  let { accessToken } = await guest.auth.register({ displayName, email, password: PASSWORD });
  const api = createApiClient({
    baseUrl,
    getAccessToken: () => accessToken,
    // The flows before this one may have taken longer than a token lasts.
    async onRefresh() {
      ({ accessToken } = await guest.auth.login({ email, password: PASSWORD }));
      return accessToken;
    },
  });
  return { api, email };
}

/** A published league with one football match, today, and somebody who may score it. */
async function league(baseUrl, tag, rules = {}) {
  const { api, email } = await account(baseUrl, tag, 'E2E Scorer');
  const org = await api.orgs.create({
    type: 'LEAGUE',
    name: `E2E ${tag} ${run}`,
    slug: `e2e-mobile-${tag}-${run}`,
    countryCode: 'ZW',
  });
  await api.site.update(org.id, { published: true });

  const at = (days) => localParts(new Date(Date.now() + days * DAY), org.timezone);
  const competition = await api.competitions.create(org.id, {
    name: 'Premier Division',
    sport: 'football',
    ...rules,
  });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    name: 'This season',
    startsOn: at(-100).date,
    endsOn: at(100).date,
  });
  const division = await api.competitions.createDivision(org.id, season.id, {
    name: 'Division One',
  });
  const teams = [];
  for (const { name, players } of TEAMS) {
    const team = await api.teams.create(org.id, { name, sport: 'football', gender: 'MEN' });
    teams.push({ ...team, players: [], names: players });
  }
  await api.competitions.setEntries(
    org.id,
    division.id,
    teams.map(({ id }) => id),
  );
  for (const team of teams) {
    for (const name of team.names) {
      const [firstName, lastName] = name.split(' ');
      const player = await api.players.create(org.id, {
        firstName,
        lastName,
        gender: 'MALE',
        dateOfBirth: '1998-05-04',
      });
      team.players.push({ playerId: player.id, ...SHIRTS[team.players.length] });
    }
    await api.competitions.setSquad(org.id, season.id, team.id, team.players);
  }
  const { date, time } = at(0);
  const fixture = await api.fixtures.create(org.id, division.id, {
    round: 1,
    homeTeamId: teams[0].id,
    awayTeamId: teams[1].id,
    kickoffDate: date,
    kickoffTime: time.slice(0, 5),
  });
  return { api, org, division, teams, fixture, email, password: PASSWORD };
}

/** For `score-offline`: a match that nobody has touched, scored in the app. */
export async function matchToScore(baseUrl) {
  const { api, org, division, teams, fixture, email, password } = await league(baseUrl, 'score');
  return {
    email,
    password,
    /** What the match and the table have to be once the phone has sent everything. */
    async check() {
      const { state } = await api.scoring.pack(org.id, fixture.id);
      assert.equal(state.status, 'COMPLETED');
      assert.equal(state.resultSource, 'EVENTS');
      assert.deepEqual(state.officialScore, { home: 2, away: 0 });
      assert.deepEqual([state.homeScore, state.awayScore], [2, 0]);

      const { status, homeResult, awayResult } = await api.fixtures.get(org.id, fixture.id);
      assert.deepEqual([status, homeResult?.score, awayResult?.score], ['COMPLETED', 2, 0]);

      const row = pick(await tableOf(api, org.id, division.id));
      assert.deepEqual(row(teams[0]), { P: 1, W: 1, L: 0, F: 2, A: 0, PTS: 3 });
      assert.deepEqual(row(teams[1]), { P: 1, W: 0, L: 1, F: 0, A: 2, PTS: 0 });

      // Last, so that anything sent twice has had time to arrive: the goal before the signal
      // went, the one that was undone, and the one after it.
      const events = await api.fixtures.events(org.id, fixture.id);
      assert.deepEqual(
        events.map(({ type, teamId, playerId, voided }) => ({ type, teamId, playerId, voided })),
        [false, true, false].map((voided) => ({
          type: 'goal',
          teamId: teams[0].id,
          playerId: teams[0].players[0].playerId,
          voided,
        })),
      );
      assert.equal(new Set(events.map(({ clientId }) => clientId)).size, 3);
      assert.ok(events.every(({ clientId }) => clientId !== null));
    },
  };
}

/** The table once the worker has counted every result. */
async function tableOf(api, orgId, divisionId) {
  const until = Date.now() + 30_000;
  for (;;) {
    const { tables, stale } = await api.standings.get(orgId, divisionId);
    if (tables && !stale) return tables.overall;
    if (Date.now() > until) throw new Error('the worker did not update the table in 30 s');
    await sleep(500);
  }
}

/** The columns that the flows check, by team. */
const pick = (table) => (team) => {
  const { values } = table.find(({ teamId }) => teamId === team.id);
  return Object.fromEntries(['P', 'W', 'L', 'F', 'A', 'PTS'].map((k) => [k, values[k]]));
};

/** For `fan-live`: a match that is being played, 0-0, scored from "another phone". */
export async function matchToWatch(baseUrl) {
  const { api, org, teams, fixture } = await league(baseUrl, 'fan');
  const deviceId = randomUUID();
  const send = async (...ops) => {
    const at = Date.now();
    const { results } = await api.scoring.sync(org.id, fixture.id, {
      deviceId,
      sentAt: at,
      ops: ops.map((op) => ({ opId: randomUUID(), at, ...op })),
    });
    assert.deepEqual(
      results.map(({ outcome, error }) => error ?? outcome),
      ops.map(() => 'applied'),
    );
  };
  await send(
    ...teams.map(({ id, players }) => ({
      kind: 'lineup',
      teamId: id,
      entries: players.map((player) => ({ ...player, starter: true })),
    })),
    { kind: 'clock', period: 1, running: true, periodEnded: false, elapsedMs: 0 },
  );
  return {
    league: org.name,
    /** Resolves once the API has accepted it. */
    goal: () =>
      send({
        kind: 'event',
        type: 'goal',
        teamId: teams[0].id,
        playerId: teams[0].players[0].playerId,
        period: 1,
        clockMs: 60_000,
      }),
  };
}

/** Somebody who may record for one team only, invited as an admin does it on the website. */
async function teamScorer(baseUrl, { api, org }, team, side) {
  const scorer = await account(
    baseUrl,
    `two-${side}`,
    `${side === 'home' ? 'Home' : 'Away'} Scorer`,
  );
  const { email } = scorer;
  await api.orgs.invite(org.id, { email, role: 'TEAM_SCORER', teamIds: [team.id] });
  const mail = async (path) => (await fetch(`${MAILPIT}/api/v1/${path}`)).json();
  const query = encodeURIComponent(`to:"${email}"`);
  const until = Date.now() + 20_000;
  for (;;) {
    const [found] = (await mail(`search?query=${query}`)).messages;
    if (found) {
      const { Text } = await mail(`message/${found.ID}`);
      const token = /\/invite\/([A-Za-z0-9_-]{43})/.exec(Text)?.[1];
      assert.ok(token, 'there is no link in the invitation');
      await scorer.api.orgs.acceptInvite(token);
      return scorer;
    }
    if (Date.now() > until) throw new Error(`no invitation in Mailpit (${MAILPIT}) in 20 s`);
    await sleep(250);
  }
}

/** Invented, as the teams are. The flow finds it filled in. */
export const REFEREE = 'T. Moyo Example';

/**
 * For `two-teams`: the home team is recorded in the app, the away team by a phone of ours, and
 * the referee has to sign. `actions` are what the flow asks for, in this order.
 */
export async function matchForTwoTeams(baseUrl) {
  const made = await league(baseUrl, 'two', { refereeMustSign: true });
  const { api, org, division, teams, fixture } = made;
  const official = await api.officials.create(org.id, { fullName: REFEREE });
  await api.officials.appoint(org.id, fixture.id, [{ role: 'REFEREE', officialId: official.id }]);
  const home = await teamScorer(baseUrl, made, teams[0], 'home');
  const visitor = await teamScorer(baseUrl, made, teams[1], 'away');
  const [striker, keeper, bench] = teams[1].players;

  const at = { orgId: org.id, fixtureId: fixture.id };
  let phone = null;
  const away = () =>
    phone ?? assert.fail('the away phone has not joined: `away-joins` comes first');
  /** What the away phone logged, by the id that it gave. */
  const logged = [];
  const site = createPublicClient({ baseUrl }).site(org.slug);
  const stored = async () => (await api.scoring.pack(org.id, fixture.id)).state;

  /** Waits until the public answer says so: it may be a second old, and the page has the same. */
  async function inPublic(verification, score) {
    const wanted = { status: 'COMPLETED', verification, score };
    const until = Date.now() + 15_000;
    for (;;) {
      const match = await site.fixture(fixture.id);
      const seen = {
        status: match.status,
        verification: match.verification,
        score: [match.homeResult?.score, match.awayResult?.score],
      };
      if (JSON.stringify(seen) === JSON.stringify(wanted)) return match;
      if (Date.now() > until) assert.deepEqual(seen, wanted);
      await sleep(500);
    }
  }

  return {
    ...at,
    email: home.email,
    password: PASSWORD,
    homeApi: home.api,
    /** How the match stands for the server and for the away phone, for a step that fails. */
    async describe() {
      const { homeScore, awayScore, status, period, verification, flags } = await stored();
      return [
        `server: ${status}, period ${period}, ${homeScore}-${awayScore}, ${verification}`,
        `server's flags: ${flags.map(({ outcome }) => outcome).join(', ') || 'none'}`,
        `away phone: ${phone ? await phone.describe() : 'not joined'}`,
      ].join('\n');
    },
    close: () => phone?.close(),
    actions: {
      /** Only now, so that the app learns of the other team while the match is open there. */
      async 'away-joins'() {
        phone = await openPhone({ ...at, api: visitor.api, side: 'away' });
        await phone.act({
          kind: 'lineup',
          teamId: teams[1].id,
          entries: [striker, keeper, bench].map((p) => ({ ...p, starter: p !== bench })),
        });
        await phone.join();
      },
      async 'away-scores'() {
        await away().until('the first half', ({ clock }) => clock.period === 1 && clock.running);
        logged.push(await away().log('goal', striker.playerId));
      },
      async 'away-loses-signal'() {
        await away().until('half time', ({ clock }) => clock.period === 1 && clock.periodEnded);
        away().loseSignal();
      },
      /** On its own clock, as nobody tells it that the second half has begun. */
      async 'away-plays-alone'() {
        await away().startAlone();
        logged.push(await away().log('goal', striker.playerId));
        logged.push(await away().log('yellowCard', keeper.playerId));
        const { match, pending } = await away().look();
        assert.deepEqual(match.score, { home: 1, away: 2 });
        assert.equal(pending.length, 2);
        assert.equal((await stored()).awayScore, 1);
      },
      /** Full time at the home side, while the away side has two entries that nobody knows of. */
      async 'check-provisional'() {
        await inPublic('provisional', [2, 1]);
        assert.equal((await away().look()).pending.length, 2);
      },
      async 'away-finds-signal'() {
        await away().findSignal();
        const over = ({ status, score }) =>
          status === 'COMPLETED' && score.home === 2 && score.away === 2;
        const { pending } = await away().until('2-2 at full time', over);
        assert.equal(pending.length, 0);
        await inPublic('provisional', [2, 2]);
      },
      /** The home goal of the second half is wrong. */
      async 'away-flags'() {
        const { match } = await away().look();
        const goals = match.timeline.filter((e) => e.side === 'home' && e.type === 'goal');
        assert.deepEqual(
          goals.map(({ period }) => period),
          [1, 2],
        );
        await away().act({
          ...{ kind: 'flag', side: 'away', about: { eventOpId: goals[1].opId } },
          note: 'The whistle had gone',
        });
      },
      async 'away-done'() {
        const settled = ({ flags, score }) =>
          flags.length === 1 && flags[0].outcome === 'corrected' && score.home === 1;
        await away().until('the home side to remove the goal', settled);
        await away().act({ kind: 'done', side: 'away' });
      },
      async 'away-signs'() {
        const isSigned = ({ signOffs, record }) =>
          record.hash !== null &&
          ['REFEREE', 'HOME_TEAM'].every((role) => signOffs.some((s) => s.role === role));
        await away().until('the referee and the home side to sign', isSigned);
        await away().sign();
      },
      async 'check-result'() {
        const shown = await inPublic('confirmed', [1, 2]);

        const state = await stored();
        assert.equal(state.verification, 'confirmed');
        assert.equal(state.resultSource, 'EVENTS');
        assert.deepEqual(state.officialScore, { home: 1, away: 2 });
        assert.deepEqual(
          state.flags.map(({ outcome, bySide }) => [outcome, bySide]),
          [['corrected', 'away']],
        );
        const signed = Object.fromEntries(state.signOffs.map((s) => [s.role, s]));
        assert.deepEqual(Object.keys(signed).sort(), ['AWAY_TEAM', 'HOME_TEAM', 'REFEREE']);
        const { name, appointedName, side, method } = signed.REFEREE;
        assert.deepEqual([name, appointedName, side, method], [REFEREE, REFEREE, 'home', 'typed']);
        assert.deepEqual(
          [signed.HOME_TEAM.method, signed.AWAY_TEAM.method],
          ['account', 'account'],
        );

        // The minutes as the phones logged them: the second half begins with the 46th.
        const { match } = await away().until('both signatures', (m) => m.signOffs.length === 3);
        const told = ({ type, side, minute, added }) => ({ type, side, minute, added });
        assert.deepEqual(shown.timeline.map(told), match.timeline.map(told));
        assert.deepEqual(
          match.timeline.map(({ side, type, period }) => `${side} ${type} ${period}`).sort(),
          ['away goal 1', 'away goal 2', 'away yellowCard 2', 'home goal 1'],
        );
        for (const { period, minute } of match.timeline) {
          assert.ok(period === 1 ? minute <= 45 : minute >= 46, `${minute}' in half ${period}`);
        }

        const rows = pick(await tableOf(api, org.id, division.id));
        assert.deepEqual(rows(teams[0]), { P: 1, W: 0, L: 1, F: 1, A: 2, PTS: 0 });
        assert.deepEqual(rows(teams[1]), { P: 1, W: 1, L: 0, F: 2, A: 1, PTS: 3 });

        // Whoever started played 90 minutes, however late the entries came.
        const of = ({ players }, i) => players[i].playerId;
        assert.deepEqual(await statsOf(org.id, fixture.id), {
          [of(teams[0], 0)]: { minutes: 90, goals: 1 },
          [of(teams[0], 1)]: { minutes: 90 },
          [of(teams[0], 2)]: { minutes: 0 },
          [of(teams[1], 0)]: { minutes: 90, goals: 2 },
          [of(teams[1], 1)]: { minutes: 90, yellowCards: 1 },
          [of(teams[1], 2)]: { minutes: 0 },
        });

        // Last, so that anything sent twice has had time to arrive.
        const events = await api.fixtures.events(org.id, fixture.id);
        const ids = events.map(({ clientId }) => clientId);
        assert.equal(events.length, 5);
        assert.equal(new Set(ids).size, 5);
        assert.deepEqual(
          events.filter((e) => e.teamId === teams[1].id).map((e) => e.clientId),
          logged,
        );
        assert.deepEqual(
          events.filter((e) => e.voided).map(({ teamId, type }) => [teamId, type]),
          [[teams[0].id, 'goal']],
        );
      },
    },
  };
}

/** What the match counts for each player. No page has the minutes, so this looks in the database. */
async function statsOf(orgId, fixtureId) {
  // Not a dependency of the app: the API's.
  const { prisma, tenantPrisma } = createRequire(
    new URL('../../api/package.json', import.meta.url),
  )('@ss/db');
  try {
    const rows = await tenantPrisma(orgId).playerMatchStat.findMany({ where: { fixtureId } });
    return Object.fromEntries(
      rows.map((row) => [row.playerId, { minutes: row.minutesPlayed, ...row.stats }]),
    );
  } finally {
    await prisma.$disconnect();
  }
}
