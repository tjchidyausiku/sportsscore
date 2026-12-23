import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@ss/db';

export const run = randomUUID().slice(0, 8);
let counter = 0;
const next = (): number => ++counter;

export interface Seeded {
  orgId: string;
  seasonId: string;
  divisionId: string;
  /** team name -> id */
  teams: Record<string, string>;
}

export interface SeedOptions {
  sport?: string;
  /** Names of the teams entered into the division. */
  teams?: string[];
  /** Team names created and entered, but archived. */
  archived?: string[];
  tableConfig?: Prisma.InputJsonValue;
  version?: number;
}

/** A new organisation with one competition > season > division and entered teams. */
export async function seedDivision(base: PrismaClient, opts: SeedOptions = {}): Promise<Seeded> {
  const tag = `${run}-${next()}`;
  const sport = opts.sport ?? 'football';
  const org = await base.organisation.create({
    data: { type: 'LEAGUE', name: `Worker ${tag}`, slug: `worker-${tag}`, countryCode: 'ZW' },
  });
  const competition = await base.competition.create({
    data: { organisationId: org.id, name: `League ${tag}`, sport },
  });
  const season = await base.season.create({
    data: {
      organisationId: org.id,
      competitionId: competition.id,
      name: '2027',
      startsOn: new Date('2027-01-01'),
      endsOn: new Date('2027-12-01'),
      ...(opts.tableConfig === undefined ? {} : { tableConfig: opts.tableConfig }),
    },
  });
  const division = await base.division.create({
    data: {
      organisationId: org.id,
      seasonId: season.id,
      name: 'Premier',
      resultsVersion: opts.version ?? 0,
    },
  });
  const teams: Record<string, string> = {};
  const make = async (name: string, archived: boolean): Promise<void> => {
    const team = await base.team.create({
      data: {
        organisationId: org.id,
        name,
        sport,
        gender: 'MEN',
        ...(archived ? { archivedAt: new Date() } : {}),
      },
    });
    teams[name] = team.id;
    await base.divisionEntry.create({
      data: { organisationId: org.id, divisionId: division.id, teamId: team.id },
    });
  };
  for (const name of opts.teams ?? []) await make(name, false);
  for (const name of opts.archived ?? []) await make(name, true);
  return { orgId: org.id, seasonId: season.id, divisionId: division.id, teams };
}

let round = 0;

/** A fixture between two named teams; `score` stores the result unless it is null. */
export async function addFixture(
  base: PrismaClient,
  s: Seeded,
  home: string,
  away: string,
  score: [number, number] | null,
  status: 'COMPLETED' | 'POSTPONED' | 'SCHEDULED' = 'COMPLETED',
  stored?: { home: Prisma.InputJsonValue; away: Prisma.InputJsonValue },
): Promise<string> {
  round += 1;
  const row = await base.fixture.create({
    data: {
      organisationId: s.orgId,
      divisionId: s.divisionId,
      round,
      homeTeamId: s.teams[home] as string,
      awayTeamId: s.teams[away] as string,
      kickoffAt: new Date(Date.UTC(2027, 4, 1, 12, round)),
      status,
      ...(stored
        ? { homeResult: stored.home, awayResult: stored.away }
        : score
          ? { homeResult: { score: score[0] }, awayResult: { score: score[1] } }
          : {}),
    },
  });
  return row.id;
}

/** The Task 5 golden football results: the table order is A, B, C, D. */
export async function addGoldenFootball(base: PrismaClient, s: Seeded): Promise<void> {
  await addFixture(base, s, 'A', 'B', [2, 0]);
  await addFixture(base, s, 'C', 'D', [1, 1]);
  await addFixture(base, s, 'A', 'C', [1, 1]);
  await addFixture(base, s, 'B', 'D', [3, 1]);
  await addFixture(base, s, 'D', 'A', [0, 2]);
  await addFixture(base, s, 'B', 'C', [2, 2]);
}

export async function dropOrgs(base: PrismaClient, orgIds: readonly string[]): Promise<void> {
  if (orgIds.length > 0) await base.organisation.deleteMany({ where: { id: { in: [...orgIds] } } });
}
