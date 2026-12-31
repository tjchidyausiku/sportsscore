import { PrismaClient } from '@ss/db';
import type { StandingsTables, TableConfig } from '@ss/sport-engine';
import { football, SPORTS } from '@ss/sports';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recomputeStandings } from '../src/recompute';
import { addFixture, addGoldenFootball, dropOrgs, seedDivision, type Seeded } from './seed';

const NAMES = ['A', 'B', 'C', 'D'];

describe('recomputeStandings', () => {
  const base = new PrismaClient();
  const orgs: string[] = [];

  beforeAll(async () => {
    await base.$connect();
  });
  afterAll(async () => {
    await dropOrgs(base, orgs);
    await base.$disconnect();
  });

  async function seed(opts: Parameters<typeof seedDivision>[1] = {}): Promise<Seeded> {
    const s = await seedDivision(base, { teams: NAMES, ...opts });
    orgs.push(s.orgId);
    return s;
  }

  const job = (s: Seeded, version: number) => ({
    organisationId: s.orgId,
    divisionId: s.divisionId,
    version,
  });
  const snapshot = (s: Seeded) =>
    base.standingsSnapshot.findUnique({ where: { divisionId: s.divisionId } });
  const tablesOf = async (s: Seeded): Promise<StandingsTables> =>
    (await snapshot(s))?.tables as unknown as StandingsTables;
  const bump = (s: Seeded, version: number) =>
    base.division.update({ where: { id: s.divisionId }, data: { resultsVersion: version } });
  const order = (t: StandingsTables): string[] => t.overall.map((r) => r.teamName);
  const row = (t: StandingsTables, name: string) => {
    const r = t.overall.find((x) => x.teamName === name);
    if (!r) throw new Error(`no row for ${name}`);
    return r;
  };

  it('writes the golden football table at the division version', async () => {
    const s = await seed({ version: 7 });
    await addGoldenFootball(base, s);
    expect(await recomputeStandings(base, SPORTS, job(s, 7))).toBe('written');
    const snap = await snapshot(s);
    expect(snap?.sourceVersion).toBe(7);
    const t = snap?.tables as unknown as StandingsTables;
    expect(order(t)).toEqual(['A', 'B', 'C', 'D']);
    expect(row(t, 'A').values).toMatchObject({ P: 3, W: 2, D: 1, F: 5, A: 1, GD: 4, PTS: 7 });
    expect(row(t, 'D').values).toMatchObject({ GD: -4, PTS: 1 });
    expect(snap?.organisationId).toBe(s.orgId);
  });

  it('skips a version that is already stored and leaves the snapshot unchanged', async () => {
    const s = await seed({ version: 3 });
    await addGoldenFootball(base, s);
    expect(await recomputeStandings(base, SPORTS, job(s, 3))).toBe('written');
    const first = await snapshot(s);
    expect(await recomputeStandings(base, SPORTS, job(s, 3))).toBe('skipped');
    expect(await snapshot(s)).toEqual(first);
  });

  it('recomputes at the current version when the job is stale, then skips the old job again', async () => {
    const s = await seed({ version: 3 });
    await addGoldenFootball(base, s);
    await recomputeStandings(base, SPORTS, job(s, 3));
    await addFixture(base, s, 'D', 'C', [9, 0]);
    await bump(s, 4);
    expect(await recomputeStandings(base, SPORTS, job(s, 3))).toBe('written');
    const after = await snapshot(s);
    expect(after?.sourceVersion).toBe(4);
    expect(await recomputeStandings(base, SPORTS, job(s, 3))).toBe('skipped');
    expect(await snapshot(s)).toEqual(after);
  });

  it('never overwrites a snapshot with a higher sourceVersion', async () => {
    const s = await seed({ version: 2 });
    await addGoldenFootball(base, s);
    await base.standingsSnapshot.create({
      data: {
        organisationId: s.orgId,
        divisionId: s.divisionId,
        sourceVersion: 99,
        tables: { marker: 'newer' },
        computedAt: new Date('2027-01-01T00:00:00Z'),
      },
    });
    expect(await recomputeStandings(base, SPORTS, job(s, 2))).toBe('skipped');
    const snap = await snapshot(s);
    expect(snap?.sourceVersion).toBe(99);
    expect(snap?.tables).toEqual({ marker: 'newer' });
  });

  it('does not count a postponed fixture that has a stored result', async () => {
    const s = await seed({ version: 1 });
    await addGoldenFootball(base, s);
    await addFixture(base, s, 'D', 'A', [7, 0], 'POSTPONED');
    await addFixture(base, s, 'D', 'B', null, 'SCHEDULED');
    await recomputeStandings(base, SPORTS, job(s, 1));
    const t = await tablesOf(s);
    expect(order(t)).toEqual(['A', 'B', 'C', 'D']);
    expect(row(t, 'D').values).toMatchObject({ P: 3, PTS: 1 });
  });

  it('a provisional result counts in the table', async () => {
    const s = await seed({ version: 1 });
    await addFixture(base, s, 'A', 'B', [2, 0]);
    await base.fixture.updateMany({
      where: { divisionId: s.divisionId },
      data: { verification: 'provisional' },
    });
    await recomputeStandings(base, SPORTS, job(s, 1));
    expect(row(await tablesOf(s), 'A').values).toMatchObject({ P: 1, W: 1, PTS: 3 });
  });

  it('applies a -4 PTS adjustment: A on 3 points, order B, A, C, D', async () => {
    const s = await seed({ version: 1 });
    await addGoldenFootball(base, s);
    await base.standingAdjustment.create({
      data: {
        organisationId: s.orgId,
        divisionId: s.divisionId,
        teamId: s.teams.A as string,
        column: 'PTS',
        delta: -4,
        reason: 'Ineligible player',
      },
    });
    await recomputeStandings(base, SPORTS, job(s, 1));
    const t = await tablesOf(s);
    expect(row(t, 'A').values).toMatchObject({ PTS: 3 });
    expect(order(t)).toEqual(['B', 'A', 'C', 'D']);
  });

  it('gives every entered team a row of zeros when there are no matches', async () => {
    const s = await seed({ version: 1 });
    expect(await recomputeStandings(base, SPORTS, job(s, 1))).toBe('written');
    const t = await tablesOf(s);
    expect(t.overall).toHaveLength(4);
    for (const r of t.overall) {
      expect(r.values).toMatchObject({ P: 0, W: 0, D: 0, L: 0, F: 0, A: 0, GD: 0, PTS: 0 });
      expect(r.form).toEqual([]);
    }
  });

  it('includes archived teams that are entries, and no other team', async () => {
    const s = await seed({ version: 1, teams: ['A', 'B'], archived: ['Z'] });
    await base.team.create({
      data: { organisationId: s.orgId, name: 'Outsider', sport: 'football', gender: 'MEN' },
    });
    await recomputeStandings(base, SPORTS, job(s, 1));
    expect(order(await tablesOf(s)).sort()).toEqual(['A', 'B', 'Z']);
  });

  it('uses the season tableConfig over the sport default', async () => {
    const config: TableConfig = {
      columns: football.table.columns.map((c) => (c.key === 'PTS' ? { ...c, expr: 'W*5 + D' } : c)),
      sort: football.table.sort,
    };
    const s = await seed({ version: 1, tableConfig: JSON.parse(JSON.stringify(config)) });
    await addGoldenFootball(base, s);
    await recomputeStandings(base, SPORTS, job(s, 1));
    expect(row(await tablesOf(s), 'A').values).toMatchObject({ PTS: 11 });
  });

  it('keeps two concurrent recomputes of one division to a single snapshot', async () => {
    const s = await seed({ version: 1 });
    await addGoldenFootball(base, s);
    const results = await Promise.all([
      recomputeStandings(base, SPORTS, job(s, 1)),
      recomputeStandings(base, SPORTS, job(s, 1)),
    ]);
    expect([...results].sort()).toEqual(['skipped', 'written']);
    expect(await base.standingsSnapshot.count({ where: { divisionId: s.divisionId } })).toBe(1);
  });

  it('ends on the highest version when versions race', async () => {
    const s = await seed({ version: 1 });
    await addGoldenFootball(base, s);
    const second = async () => {
      await bump(s, 2);
      return recomputeStandings(base, SPORTS, job(s, 2));
    };
    await Promise.all([recomputeStandings(base, SPORTS, job(s, 1)), second()]);
    expect(await base.standingsSnapshot.count({ where: { divisionId: s.divisionId } })).toBe(1);
    expect((await snapshot(s))?.sourceVersion).toBe(2);
  });

  it('retries the guarded update when an older snapshot appears between the update and the check', async () => {
    const s = await seed({ version: 5 });
    await addGoldenFootball(base, s);
    let injected = false;
    // After the first (empty) guarded update, a slower worker creates the row at version 3.
    const racing = base.$extends({
      query: {
        standingsSnapshot: {
          async updateMany({ args, query }) {
            const result = await query(args);
            if (!injected) {
              injected = true;
              await base.standingsSnapshot.create({
                data: {
                  organisationId: s.orgId,
                  divisionId: s.divisionId,
                  sourceVersion: 3,
                  tables: { marker: 'older' },
                  computedAt: new Date('2027-01-01T00:00:00Z'),
                },
              });
            }
            return result;
          },
        },
      },
    }) as unknown as PrismaClient;
    expect(await recomputeStandings(racing, SPORTS, job(s, 5))).toBe('written');
    expect(injected).toBe(true);
    const snap = await snapshot(s);
    expect(snap?.sourceVersion).toBe(5);
    expect(order(snap?.tables as unknown as StandingsTables)).toEqual(['A', 'B', 'C', 'D']);
  });

  it("skips another organisation's division and writes nothing", async () => {
    const mine = await seed({ version: 1 });
    const theirs = await seed({ version: 1 });
    await addGoldenFootball(base, theirs);
    const foreign = { organisationId: mine.orgId, divisionId: theirs.divisionId, version: 1 };
    expect(await recomputeStandings(base, SPORTS, foreign)).toBe('skipped');
    expect(await snapshot(theirs)).toBeNull();
    expect(await snapshot(mine)).toBeNull();
  });

  it('skips a division that no longer exists', async () => {
    const s = await seed({ version: 1 });
    await base.division.delete({ where: { id: s.divisionId } });
    expect(await recomputeStandings(base, SPORTS, job(s, 1))).toBe('skipped');
  });

  it('throws for an unknown sport, an invalid table config and an invalid stored result', async () => {
    const unknown = await seed({ version: 1, sport: 'quidditch' });
    await expect(recomputeStandings(base, SPORTS, job(unknown, 1))).rejects.toThrow(
      /unknown sport/,
    );

    const badConfig = await seed({ version: 1, tableConfig: { columns: [], sort: [] } });
    await expect(recomputeStandings(base, SPORTS, job(badConfig, 1))).rejects.toThrow(
      /table config/,
    );

    const badResult = await seed({ version: 1 });
    await addFixture(base, badResult, 'A', 'B', null, 'COMPLETED', {
      home: { score: -1 },
      away: { score: 'Tendai Moyo' },
    });
    const err = await recomputeStandings(base, SPORTS, job(badResult, 1)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/invalid stored result/);
    expect((err as Error).message).not.toMatch(/Tendai/);

    for (const s of [unknown, badConfig, badResult]) expect(await snapshot(s)).toBeNull();
  });

  it('is repeatable: the same data gives the same tables', async () => {
    const s = await seed({ version: 1 });
    await addGoldenFootball(base, s);
    await recomputeStandings(base, SPORTS, job(s, 1));
    const first = await tablesOf(s);
    await base.standingsSnapshot.deleteMany({ where: { divisionId: s.divisionId } });
    await recomputeStandings(base, SPORTS, job(s, 1));
    expect(await tablesOf(s)).toEqual(first);
  });
});
