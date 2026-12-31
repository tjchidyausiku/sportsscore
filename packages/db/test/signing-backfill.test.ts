import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src';

const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

/** What the migration does to the rows that are there: its last statements. */
function updates(): string[] {
  const dir = readdirSync(MIGRATIONS).find((d) => d.endsWith('_signing'));
  if (!dir) throw new Error('migration not found');
  return readFileSync(resolve(MIGRATIONS, dir, 'migration.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('UPDATE'));
}

class RollBack extends Error {}

afterAll(() => prisma.$disconnect());

describe('the migration that adds Fixture.verification', () => {
  it('says of each finished match how far it is agreed to', async () => {
    let found: Record<string, [string | null, boolean]> = {};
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
          organisationId,
          competitionId,
          name: '2026',
          startsOn: new Date('2026-01-01'),
          endsOn: new Date('2026-12-31'),
        },
      });
      const { id: divisionId } = await tx.division.create({
        data: { organisationId, seasonId, name: 'Premier' },
      });
      const names = new Map<string, string>();
      const match = async (
        name: string,
        resultSource: 'EVENTS' | 'MANUAL' | null,
        { twoTeam = false, signed = false } = {},
      ) => {
        const result: Prisma.InputJsonObject = { score: 1 };
        const { id: fixtureId } = await tx.fixture.create({
          data: {
            ...{ organisationId, divisionId, homeTeamId, awayTeamId, round: 1 },
            kickoffAt: new Date('2026-02-01T13:00:00Z'),
            ...(resultSource
              ? { status: 'COMPLETED', homeResult: result, awayResult: result, resultSource }
              : { status: 'LIVE' }),
          },
        });
        names.set(fixtureId, name);
        await tx.matchState.create({ data: { organisationId, fixtureId, twoTeam } });
        if (!signed) return;
        await tx.matchSignOff.create({
          data: {
            ...{ organisationId, fixtureId, role: 'REFEREE', name: 'R Moyo' },
            signedAt: new Date(),
          },
        });
      };
      await match('two teams', 'EVENTS', { twoTeam: true });
      await match('two teams, typed names', 'EVENTS', { twoTeam: true, signed: true });
      await match('two teams, typed result', 'MANUAL', { twoTeam: true });
      await match('two teams, playing', null, { twoTeam: true });
      await match('one phone, signed', 'EVENTS', { signed: true });
      await match('one phone', 'EVENTS');
      await match('typed result, signed', 'MANUAL', { signed: true });

      for (const sql of updates()) await tx.$executeRawUnsafe(sql);

      const rows = await tx.fixture.findMany({
        where: { organisationId },
        select: { id: true, verification: true, matchState: { select: { resultStale: true } } },
      });
      found = Object.fromEntries(
        rows.map((r) => [
          names.get(r.id) ?? '',
          [r.verification, r.matchState?.resultStale ?? false],
        ]),
      );
      throw new RollBack();
    });
    await expect(run).rejects.toBeInstanceOf(RollBack);
    expect(found).toEqual({
      'two teams': ['provisional', true],
      'two teams, typed names': ['provisional', true],
      'two teams, typed result': [null, false],
      'two teams, playing': [null, false],
      'one phone, signed': ['onePhone', false],
      'one phone': [null, false],
      'typed result, signed': [null, false],
    });
  });
});
