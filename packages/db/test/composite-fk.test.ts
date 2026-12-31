import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, prisma, TENANT_MODELS } from '../src';

const run = randomUUID().slice(0, 8);

const NEW_MODELS = [
  'Venue',
  'Team',
  'Player',
  'Competition',
  'Season',
  'Division',
  'DivisionEntry',
  'SquadMember',
  'Fixture',
  'LineupEntry',
  'MatchEvent',
  'PlayerMatchStat',
  'StandingsSnapshot',
  'StandingAdjustment',
  'MatchState',
  'MatchSeat',
  'MatchFlag',
  'ScoringOp',
  'MatchSignOff',
  'Official',
  'MatchOfficial',
  'TeamAssignment',
];

function code(err: unknown): string | undefined {
  return err instanceof Prisma.PrismaClientKnownRequestError ? err.code : undefined;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected the promise to reject');
}

interface Graph {
  orgId: string;
  venueId: string;
  teamAId: string;
  teamBId: string;
  playerId: string;
  competitionId: string;
  seasonId: string;
  divisionId: string;
  fixtureId: string;
}

async function makeOrg(tag: string): Promise<string> {
  const o = await prisma.organisation.create({
    data: { type: 'LEAGUE', name: `Org ${tag}`, slug: `${tag}-${run}`, countryCode: 'ZW' },
  });
  return o.id;
}

/** A minimal same-org graph: venue, two teams, player, competition > season > division, fixture. */
async function makeBase(orgId: string, tag: string): Promise<Graph> {
  const venue = await prisma.venue.create({
    data: {
      organisationId: orgId,
      name: `Venue ${tag}`,
      latitude: '-17.8292',
      longitude: '31.0522',
    },
  });
  const teamA = await prisma.team.create({
    data: {
      organisationId: orgId,
      name: `Alpha ${tag}`,
      sport: 'football',
      gender: 'MEN',
      homeVenueId: venue.id,
    },
  });
  const teamB = await prisma.team.create({
    data: { organisationId: orgId, name: `Beta ${tag}`, sport: 'football', gender: 'MEN' },
  });
  const player = await prisma.player.create({
    data: { organisationId: orgId, firstName: 'Tendai', lastName: 'Moyo', gender: 'MALE' },
  });
  const competition = await prisma.competition.create({
    data: { organisationId: orgId, name: `League ${tag}`, sport: 'football' },
  });
  const season = await prisma.season.create({
    data: {
      organisationId: orgId,
      competitionId: competition.id,
      name: '2027',
      startsOn: new Date('2027-01-01'),
      endsOn: new Date('2027-12-01'),
    },
  });
  const division = await prisma.division.create({
    data: { organisationId: orgId, seasonId: season.id, name: 'Premier' },
  });
  const fixture = await prisma.fixture.create({
    data: {
      organisationId: orgId,
      divisionId: division.id,
      round: 1,
      homeTeamId: teamA.id,
      awayTeamId: teamB.id,
      kickoffAt: new Date('2027-02-01T13:00:00Z'),
    },
  });
  return {
    orgId,
    venueId: venue.id,
    teamAId: teamA.id,
    teamBId: teamB.id,
    playerId: player.id,
    competitionId: competition.id,
    seasonId: season.id,
    divisionId: division.id,
    fixtureId: fixture.id,
  };
}

let o1: Graph;
let o2: Graph;
const orgIds: string[] = [];

beforeAll(async () => {
  const a = await makeOrg('o1');
  const b = await makeOrg('o2');
  orgIds.push(a, b);
  o1 = await makeBase(a, 'o1');
  o2 = await makeBase(b, 'o2');
});

afterAll(async () => {
  await prisma.organisation.deleteMany({ where: { id: { in: orgIds } } });
  await prisma.$disconnect();
});

describe('TENANT_MODELS', () => {
  it('includes every competition model', () => {
    for (const m of NEW_MODELS) expect(TENANT_MODELS).toContain(m);
  });
});

describe('same-tenant composite foreign keys', () => {
  it('accepts O1 -> O1 references', async () => {
    const entry = await prisma.divisionEntry.create({
      data: { organisationId: o1.orgId, divisionId: o1.divisionId, teamId: o1.teamAId },
    });
    expect(entry.teamId).toBe(o1.teamAId);
    const squad = await prisma.squadMember.create({
      data: {
        organisationId: o1.orgId,
        seasonId: o1.seasonId,
        teamId: o1.teamAId,
        playerId: o1.playerId,
        shirtNumber: 9,
      },
    });
    expect(squad.shirtNumber).toBe(9);
  });

  it('rejects a DivisionEntry in O1 that uses O2 team (P2003)', async () => {
    const err = await rejection(
      prisma.divisionEntry.create({
        data: { organisationId: o1.orgId, divisionId: o1.divisionId, teamId: o2.teamAId },
      }),
    );
    expect(code(err)).toBe('P2003');
  });

  it('links a user to a team of the same org once, until the team is deleted', async () => {
    const user = await prisma.user.create({
      data: { email: `link-${run}@example.com`, passwordHash: 'x', displayName: 'Link' },
    });
    const team = await prisma.team.create({
      data: { organisationId: o1.orgId, name: 'Linked', sport: 'football', gender: 'MEN' },
    });
    const link = { userId: user.id, teamId: team.id };
    const foreign = prisma.teamAssignment.create({ data: { ...link, organisationId: o2.orgId } });
    expect(code(await rejection(foreign))).toBe('P2003');
    await prisma.teamAssignment.create({ data: { ...link, organisationId: o1.orgId } });
    const again = prisma.teamAssignment.create({ data: { ...link, organisationId: o1.orgId } });
    expect(code(await rejection(again))).toBe('P2002');
    await prisma.team.delete({ where: { id: team.id } });
    expect(await prisma.teamAssignment.count({ where: { userId: user.id } })).toBe(0);
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('rejects a Fixture that uses another org venue (P2003)', async () => {
    const err = await rejection(
      prisma.fixture.create({
        data: {
          organisationId: o1.orgId,
          divisionId: o1.divisionId,
          round: 2,
          homeTeamId: o1.teamAId,
          awayTeamId: o1.teamBId,
          venueId: o2.venueId,
          kickoffAt: new Date('2027-02-08T13:00:00Z'),
        },
      }),
    );
    expect(code(err)).toBe('P2003');
  });

  it('rejects a Fixture that uses another org division (P2003)', async () => {
    const err = await rejection(
      prisma.fixture.create({
        data: {
          organisationId: o1.orgId,
          divisionId: o2.divisionId,
          round: 2,
          homeTeamId: o1.teamAId,
          awayTeamId: o1.teamBId,
          kickoffAt: new Date('2027-02-08T13:00:00Z'),
        },
      }),
    );
    expect(code(err)).toBe('P2003');
  });

  it('rejects a match state, seat, flag, scoring op or sign-off on another org fixture (P2003)', async () => {
    const ref = { organisationId: o1.orgId, fixtureId: o2.fixtureId };
    for (const create of [
      prisma.matchState.create({ data: ref }),
      prisma.matchSeat.create({ data: { ...ref, side: 'home', deviceId: 'p', kind: 'team' } }),
      prisma.matchFlag.create({ data: { ...ref, opId: 'flag-1', bySide: 'home' } }),
      prisma.scoringOp.create({ data: { ...ref, opId: 'op-1', kind: 'event' } }),
      prisma.matchSignOff.create({
        data: { ...ref, role: 'REFEREE', name: 'R', signedAt: new Date() },
      }),
    ]) {
      expect(code(await rejection(create))).toBe('P2003');
    }
  });

  it('appoints an official of the same org, one per role and in one role, and keeps them', async () => {
    const mk = (organisationId: string, fullName: string) =>
      prisma.official.create({ data: { organisationId, fullName } });
    const [ours, second, foreign] = [
      await mk(o1.orgId, 'T Moyo'),
      await mk(o1.orgId, 'T Moyo'),
      await mk(o2.orgId, 'S Dube'),
    ];
    const at = { organisationId: o1.orgId, fixtureId: o1.fixtureId };
    const appoint = (officialId: string, role: 'REFEREE' | 'FOURTH', data = at) =>
      prisma.matchOfficial.create({ data: { ...data, officialId, role } });
    expect(code(await rejection(appoint(foreign.id, 'REFEREE')))).toBe('P2003');
    const elsewhere = { ...at, fixtureId: o2.fixtureId };
    expect(code(await rejection(appoint(ours.id, 'REFEREE', elsewhere)))).toBe('P2003');
    await appoint(ours.id, 'REFEREE');
    expect(code(await rejection(appoint(second.id, 'REFEREE')))).toBe('P2002');
    expect(code(await rejection(appoint(ours.id, 'FOURTH')))).toBe('P2002');
    // Past matches name them: they are archived, never deleted.
    const gone = prisma.official.delete({ where: { id: ours.id } });
    expect(code(await rejection(gone))).toBe('P2003');
  });

  it('gives each side of a match one seat (P2002)', async () => {
    const seat = {
      organisationId: o1.orgId,
      fixtureId: o1.fixtureId,
      deviceId: 'phone',
      kind: 'neutral',
    } as const;
    await prisma.matchSeat.create({ data: { ...seat, side: 'home' } });
    await prisma.matchSeat.create({ data: { ...seat, side: 'away' } });
    const again = prisma.matchSeat.create({ data: { ...seat, side: 'away', deviceId: 'other' } });
    expect(code(await rejection(again))).toBe('P2002');
  });

  it('keeps one open flag of a side about an entry (P2002), and any number of others', async () => {
    const scored = { organisationId: o1.orgId, fixtureId: o1.fixtureId };
    const mkEvent = (seq: number) =>
      prisma.matchEvent.create({
        data: { ...scored, seq, type: 'goal', teamId: o1.teamBId, clockMs: 1 },
      });
    const [first, second] = [await mkEvent(901), await mkEvent(902)];
    const flag = (opId: string, aboutId: string | null, extra: object = {}) =>
      prisma.matchFlag.create({ data: { ...scored, opId, bySide: 'home', aboutId, ...extra } });
    await flag('f-1', first.id, { outcome: 'withdrawn' });
    await flag('f-2', first.id);
    expect(code(await rejection(flag('f-3', first.id)))).toBe('P2002');
    await flag('f-4', first.id, { bySide: 'away' });
    await flag('f-5', first.id, { outcome: 'dismissed' });
    await flag('f-6', second.id);
    await flag('f-7', null);
    await flag('f-8', null);
    expect(code(await rejection(flag('f-8', null)))).toBe('P2002');
    // Not about an entry of another organisation either.
    const foreign = prisma.matchFlag.create({
      data: {
        organisationId: o2.orgId,
        fixtureId: o2.fixtureId,
        opId: 'f-9',
        bySide: 'home',
        aboutId: first.id,
        outcome: 'withdrawn',
      },
    });
    expect(code(await rejection(foreign))).toBe('P2003');
  });

  it('rejects a Fixture whose home and away team are the same (check constraint)', async () => {
    const err = await rejection(
      prisma.fixture.create({
        data: {
          organisationId: o1.orgId,
          divisionId: o1.divisionId,
          round: 3,
          homeTeamId: o1.teamAId,
          awayTeamId: o1.teamAId,
          kickoffAt: new Date('2027-02-15T13:00:00Z'),
        },
      }),
    );
    expect(String(err)).toMatch(/fixture_distinct_teams|check constraint/i);
  });

  it('rejects deleting a Team that a fixture uses (P2003)', async () => {
    const err = await rejection(prisma.team.delete({ where: { id: o1.teamBId } }));
    expect(code(err)).toBe('P2003');
  });
});

describe('Team uniqueness', () => {
  it('rejects the same name, sport, gender and empty age group in one org (P2002)', async () => {
    const data = {
      organisationId: o1.orgId,
      name: 'Dup FC',
      sport: 'football',
      gender: 'WOMEN' as const,
    };
    await prisma.team.create({ data });
    const err = await rejection(prisma.team.create({ data }));
    expect(code(err)).toBe('P2002');
  });

  it('allows the same name in another org', async () => {
    const data = { name: 'Same Name FC', sport: 'football', gender: 'WOMEN' as const };
    await prisma.team.create({ data: { organisationId: o1.orgId, ...data } });
    const t = await prisma.team.create({ data: { organisationId: o2.orgId, ...data } });
    expect(t.ageGroup).toBe('');
  });
});

describe('deleting an organisation', () => {
  it('removes a full graph and leaves no rows', async () => {
    const orgId = await makeOrg('full');
    const g = await makeBase(orgId, 'full');
    await prisma.divisionEntry.create({
      data: { organisationId: orgId, divisionId: g.divisionId, teamId: g.teamAId },
    });
    await prisma.squadMember.create({
      data: {
        organisationId: orgId,
        seasonId: g.seasonId,
        teamId: g.teamAId,
        playerId: g.playerId,
      },
    });
    await prisma.fixture.update({ where: { id: g.fixtureId }, data: { venueId: g.venueId } });
    await prisma.lineupEntry.create({
      data: {
        organisationId: orgId,
        fixtureId: g.fixtureId,
        teamId: g.teamAId,
        playerId: g.playerId,
        starter: true,
      },
    });
    await prisma.matchEvent.create({
      data: {
        organisationId: orgId,
        fixtureId: g.fixtureId,
        seq: 1,
        type: 'goal',
        teamId: g.teamAId,
        playerId: g.playerId,
        secondaryPlayerId: g.playerId,
        clockMs: 60000,
      },
    });
    const scored = { organisationId: orgId, fixtureId: g.fixtureId };
    await prisma.matchState.create({ data: scored });
    await prisma.matchSeat.create({
      data: { ...scored, side: 'home', deviceId: 'phone', kind: 'team' },
    });
    await prisma.matchFlag.create({ data: { ...scored, opId: 'flag-1', bySide: 'home' } });
    await prisma.scoringOp.create({ data: { ...scored, opId: 'op-1', kind: 'event' } });
    await prisma.matchSignOff.create({
      data: { ...scored, role: 'HOME_CAPTAIN', name: 'C', signedAt: new Date() },
    });
    const official = await prisma.official.create({
      data: { organisationId: orgId, fullName: 'T Moyo' },
    });
    await prisma.matchOfficial.create({
      data: { ...scored, officialId: official.id, role: 'REFEREE' },
    });
    await prisma.playerMatchStat.create({
      data: {
        organisationId: orgId,
        fixtureId: g.fixtureId,
        playerId: g.playerId,
        teamId: g.teamAId,
        minutesPlayed: 90,
        stats: { goals: 1 },
      },
    });
    await prisma.standingsSnapshot.create({
      data: {
        organisationId: orgId,
        divisionId: g.divisionId,
        sourceVersion: 1,
        tables: {},
        computedAt: new Date(),
      },
    });
    await prisma.standingAdjustment.create({
      data: {
        organisationId: orgId,
        divisionId: g.divisionId,
        teamId: g.teamAId,
        column: 'points',
        delta: -3,
        reason: 'test',
      },
    });

    await prisma.organisation.delete({ where: { id: orgId } });

    const where = { organisationId: orgId };
    const counts = await Promise.all([
      prisma.venue.count({ where }),
      prisma.team.count({ where }),
      prisma.player.count({ where }),
      prisma.competition.count({ where }),
      prisma.season.count({ where }),
      prisma.division.count({ where }),
      prisma.divisionEntry.count({ where }),
      prisma.squadMember.count({ where }),
      prisma.fixture.count({ where }),
      prisma.lineupEntry.count({ where }),
      prisma.matchEvent.count({ where }),
      prisma.playerMatchStat.count({ where }),
      prisma.standingsSnapshot.count({ where }),
      prisma.standingAdjustment.count({ where }),
      prisma.matchState.count({ where }),
      prisma.matchSeat.count({ where }),
      prisma.matchFlag.count({ where }),
      prisma.scoringOp.count({ where }),
      prisma.matchSignOff.count({ where }),
      prisma.official.count({ where }),
      prisma.matchOfficial.count({ where }),
    ]);
    expect(counts).toEqual(Array(21).fill(0));
  });
});
