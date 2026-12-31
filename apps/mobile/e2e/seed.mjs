// The leagues that the flows play in, made through the API with names of this run only, and what
// the script itself does and asks there: log a goal, and look at how a scored match ended.
import { localParts } from '@ss/core';
import { createApiClient } from '@ss/sdk';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// Not a secret: accounts in the local database, made for one run.
const PASSWORD = 'correct-horse-battery';
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DAY = 24 * 60 * 60_000;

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

/** A published league with one football match, today, and somebody who may score it. */
async function league(baseUrl, tag) {
  const client = (token) => createApiClient({ baseUrl, getAccessToken: () => token });
  const email = `e2e-mobile-${tag}-${run}@example.com`;
  const { accessToken } = await client(null).auth.register({
    displayName: 'E2E Scorer',
    email,
    password: PASSWORD,
  });
  const api = client(accessToken);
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

      const table = await tableOf(api, org.id, division.id);
      const row = ({ id }) => {
        const { values } = table.find(({ teamId }) => teamId === id);
        return Object.fromEntries(['P', 'W', 'L', 'F', 'A', 'PTS'].map((k) => [k, values[k]]));
      };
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
