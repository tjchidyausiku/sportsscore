import { randomUUID } from 'node:crypto';
import type { FixtureView, Org, SideKey } from '@ss/sdk';
import {
  client,
  clock,
  inviteAndReadLink,
  leagueWithOwner,
  PASSWORD,
  scoreOnPhone,
  uniqueEmail,
  type TestUser,
} from './helpers';

/** Somebody who records for one team. */
async function teamScorer(owner: TestUser, org: Org, teamId: string, tag: string) {
  const email = uniqueEmail('flags', 'scorer');
  const { accessToken } = await client().auth.register({
    displayName: tag,
    email,
    password: PASSWORD,
  });
  const link = await inviteAndReadLink(owner.api, org.id, email, 'TEAM_SCORER', [teamId]);
  const api = client(accessToken);
  await api.orgs.acceptInvite(link.split('/').at(-1)!);
  return { email, api };
}

/** A football match that both teams record, with a player each, 20 minutes in. */
export async function twoTeams(tag: string) {
  const { owner, org } = await leagueWithOwner('flags', tag);
  const { api } = owner;
  const teams = await Promise.all(
    ['Dynamos FC', 'CAPS United'].map((name) =>
      api.teams.create(org.id, { name, sport: 'football', gender: 'MEN' }),
    ),
  );
  const competition = await api.competitions.create(org.id, { name: 'Cup', sport: 'football' });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    name: '2027',
    startsOn: '2027-03-01',
    endsOn: '2027-11-30',
  });
  const division = await api.competitions.createDivision(org.id, season.id, { name: 'Main' });
  await api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((team) => team.id),
  );
  await api.fixtures.generate(org.id, division.id, {
    doubleRound: false,
    firstRoundDate: '2027-03-06',
    daysBetweenRounds: 7,
    kickoffTime: '15:00',
    useHomeVenues: false,
  });
  const [fixture] = (await api.fixtures.list(org.id, division.id, { limit: 10 })).items as [
    FixtureView,
  ];
  const home = await teamScorer(owner, org, fixture.home.id, 'Home Scorer');
  const away = await teamScorer(owner, org, fixture.away.id, 'Away Scorer');
  const send = (side: SideKey, ops: Parameters<typeof scoreOnPhone>[4]) =>
    scoreOnPhone(side === 'home' ? home : away, org, fixture.id, `phone-${side}`, ops);
  const player = async (firstName: string, side: SideKey) => {
    const { id } = await api.players.create(org.id, {
      firstName,
      lastName: 'Moyo',
      gender: 'MALE',
    });
    await api.fixtures.setLineup(org.id, fixture.id, fixture[side].id, [
      { playerId: id, starter: true, position: 'FWD' },
    ]);
    return id;
  };
  const players = { home: await player('Tendai', 'home'), away: await player('Farai', 'away') };
  await send('home', [clock(1, 20)]);
  /** A goal of the away team, and its id. */
  const awayGoal = async (): Promise<string> => {
    const opId = randomUUID();
    const goal = { kind: 'event' as const, type: 'goal', period: 1, clockMs: 5 * 60_000 };
    await send('away', [{ ...goal, opId, teamId: fixture.away.id, playerId: players.away }]);
    return opId;
  };
  const page = `/en/orgs/${org.id}/fixtures/${fixture.id}`;
  const state = async () => (await api.scoring.pack(org.id, fixture.id)).state;
  return { owner, org, competition, fixture, home, away, send, players, awayGoal, page, state };
}
