import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FixtureStatus, ResultSource } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src';

const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

/** What the migration does to the rows that are there: its last statements. */
function updates(): string[] {
  const dir = readdirSync(MIGRATIONS).find((d) => d.endsWith('_officials'));
  if (!dir) throw new Error('migration not found');
  return readFileSync(resolve(MIGRATIONS, dir, 'migration.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('UPDATE'));
}

class RollBack extends Error {}

afterAll(() => prisma.$disconnect());

describe('the migration that adds Fixture.refereeMustSign', () => {
  it('lets no match that has a result wait for a referee', async () => {
    let found: Record<string, boolean | null> = {};
    const run = prisma.$transaction(async (tx) => {
      const { id: organisationId } = await tx.organisation.create({
        data: { type: 'LEAGUE', name: 'Old', slug: `old-${randomUUID()}`, countryCode: 'ZW' },
      });
      const team = async (name: string) =>
        (
          await tx.team.create({
            data: { organisationId, name, sport: 'football', gender: 'MEN' },
          })
        ).id;
      const [homeTeamId, awayTeamId] = [await team('Home'), await team('Away')];
      const { id: competitionId } = await tx.competition.create({
        data: { organisationId, name: 'Cup', sport: 'football' },
      });
      const { id: seasonId } = await tx.season.create({
        data: {
          ...{ organisationId, competitionId, name: '2026' },
          startsOn: new Date('2026-01-01'),
          endsOn: new Date('2026-12-31'),
        },
      });
      const { id: divisionId } = await tx.division.create({
        data: { organisationId, seasonId, name: 'Premier' },
      });
      const names = new Map<string, string>();
      const match = async (name: string, status: FixtureStatus, source: ResultSource | null) => {
        const score = { score: 1 };
        const { id } = await tx.fixture.create({
          data: {
            ...{ organisationId, divisionId, homeTeamId, awayTeamId, round: 1, status },
            kickoffAt: new Date('2026-02-01T13:00:00Z'),
            ...(source ? { homeResult: score, awayResult: score, resultSource: source } : {}),
          },
        });
        names.set(id, name);
      };
      await match('from its entries', 'COMPLETED', 'EVENTS');
      await match('typed', 'COMPLETED', 'MANUAL');
      await match('playing', 'LIVE', null);
      await match('to come', 'SCHEDULED', null);

      for (const sql of updates()) await tx.$executeRawUnsafe(sql);

      const rows = await tx.fixture.findMany({ where: { organisationId } });
      found = Object.fromEntries(rows.map((r) => [names.get(r.id) ?? '', r.refereeMustSign]));
      throw new RollBack();
    });
    await expect(run).rejects.toBeInstanceOf(RollBack);
    expect(found).toEqual({
      ...{ 'from its entries': false, typed: false },
      ...{ playing: null, 'to come': null },
    });
  });
});
