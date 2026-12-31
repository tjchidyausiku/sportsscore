import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SignOffMethod } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src';

const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

function statements(): string[] {
  const dir = readdirSync(MIGRATIONS).find((d) => d.endsWith('_two_team_sign_offs'));
  if (!dir) throw new Error('migration not found');
  return readFileSync(resolve(MIGRATIONS, dir, 'migration.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

class RollBack extends Error {}

afterAll(() => prisma.$disconnect());

describe('the migration that removes the typed names of matches of two teams', () => {
  it('leaves signatures by account, and all of one phone', async () => {
    let left: string[] = [];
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
      const match = async (twoTeam: boolean, signed: [string, SignOffMethod][]) => {
        const { id: fixtureId } = await tx.fixture.create({
          data: {
            ...{ organisationId, divisionId, homeTeamId, awayTeamId, round: 1 },
            ...{ kickoffAt: new Date('2026-02-01T13:00:00Z'), status: 'COMPLETED' },
          },
        });
        await tx.matchState.create({ data: { organisationId, fixtureId, twoTeam } });
        for (const [name, method] of signed) {
          await tx.matchSignOff.create({
            data: {
              ...{ organisationId, fixtureId, name, method, signedAt: new Date() },
              role: method === 'account' ? 'HOME_TEAM' : 'REFEREE',
            },
          });
        }
      };
      await match(true, [
        ['two teams, typed', 'typed'],
        ['two teams, account', 'account'],
      ]);
      await match(false, [['one phone, typed', 'typed']]);

      for (const sql of statements()) await tx.$executeRawUnsafe(sql);

      const rows = await tx.matchSignOff.findMany({ where: { organisationId } });
      left = rows.map((r) => r.name).sort();
      throw new RollBack();
    });
    await expect(run).rejects.toBeInstanceOf(RollBack);
    expect(left).toEqual(['one phone, typed', 'two teams, account']);
  });
});
