import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src';

const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

/** The statements of the migration, as `prisma migrate` runs them. */
function statements(): string[] {
  const dir = readdirSync(MIGRATIONS).find((d) => d.endsWith('_player_was_in_age_group_team'));
  if (!dir) throw new Error('migration not found');
  return readFileSync(resolve(MIGRATIONS, dir, 'migration.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

class RollBack extends Error {}

afterAll(() => prisma.$disconnect());

describe('the migration that adds Player.wasInAgeGroupTeam', () => {
  it('marks exactly the players already linked to an age-group team', async () => {
    let marked: string[] = [];
    // The database is taken back to before the migration, inside a transaction that
    // is rolled back at the end.
    const run = prisma.$transaction(async (tx) => {
      const { id: organisationId } = await tx.organisation.create({
        data: { type: 'LEAGUE', name: 'Old', slug: `old-${randomUUID()}`, countryCode: 'ZW' },
      });
      const team = async (name: string, ageGroup: string) =>
        (
          await tx.team.create({
            data: { organisationId, name, ageGroup, sport: 'football', gender: 'MEN' },
          })
        ).id;
      const juniors = await team('Juniors', 'U15');
      const senior = await team('Senior', '');
      const blank = await team('Blank', '  ');
      const { id: competitionId } = await tx.competition.create({
        data: { organisationId, name: 'Cup', sport: 'football', archivedAt: new Date() },
      });
      const { id: seasonId } = await tx.season.create({
        data: {
          organisationId,
          competitionId,
          name: '2020',
          startsOn: new Date('2020-01-01'),
          endsOn: new Date('2020-12-31'),
        },
      });
      const { id: divisionId } = await tx.division.create({
        data: { organisationId, seasonId, name: 'Premier' },
      });
      const { id: fixtureId } = await tx.fixture.create({
        data: {
          organisationId,
          divisionId,
          round: 1,
          homeTeamId: juniors,
          awayTeamId: senior,
          kickoffAt: new Date('2020-02-01T13:00:00Z'),
        },
      });
      const players: Record<string, string> = {};
      for (const firstName of [
        'squad',
        'lineup',
        'event',
        'voided',
        'secondary',
        'seniorOnly',
        'blankOnly',
        'nowhere',
      ]) {
        const player = await tx.player.create({
          data: { organisationId, firstName, lastName: 'X', gender: 'OTHER' },
        });
        players[firstName] = player.id;
      }
      const id = (name: string) => players[name] as string;
      const squad = (teamId: string, playerId: string) =>
        tx.squadMember.create({ data: { organisationId, seasonId, teamId, playerId } });
      const lineup = (teamId: string, playerId: string) =>
        tx.lineupEntry.create({
          data: { organisationId, fixtureId, teamId, playerId, starter: true },
        });
      let seq = 0;
      const event = (teamId: string, more: object) =>
        tx.matchEvent.create({
          data: {
            organisationId,
            fixtureId,
            teamId,
            seq: ++seq,
            type: 'goal',
            clockMs: 0,
            ...more,
          },
        });
      await squad(juniors, id('squad'));
      await squad(senior, id('seniorOnly'));
      await squad(blank, id('blankOnly'));
      await lineup(juniors, id('lineup'));
      await lineup(senior, id('seniorOnly'));
      await event(juniors, { playerId: id('event') });
      await event(juniors, { playerId: id('voided'), voidedAt: new Date() });
      await event(juniors, { secondaryPlayerId: id('secondary') });
      await event(senior, { playerId: id('seniorOnly'), secondaryPlayerId: id('seniorOnly') });

      await tx.$executeRawUnsafe('ALTER TABLE "Player" DROP COLUMN "wasInAgeGroupTeam"');
      for (const sql of statements()) await tx.$executeRawUnsafe(sql);

      const rows = await tx.$queryRaw<{ firstName: string }[]>`
        SELECT "firstName" FROM "Player"
        WHERE "organisationId" = ${organisationId} AND "wasInAgeGroupTeam"`;
      marked = rows.map((r) => r.firstName).sort();
      throw new RollBack();
    });
    await expect(run).rejects.toBeInstanceOf(RollBack);
    expect(marked).toEqual(['event', 'lineup', 'secondary', 'squad', 'voided']);
  });
});
