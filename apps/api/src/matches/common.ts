import { ConflictException } from '@nestjs/common';
import type { FixtureStatus } from '@ss/db';
import type { SportDefinition, SportRegistry } from '@ss/sport-engine';
import { isId, notFound, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, sportOfDivision } from '../competitions/common';
import { requireSport } from '../sports/sport-registry.provider';

export const NOT_PLAYABLE = 'fixtures.notPlayable';
export const TEAM_NOT_IN_FIXTURE = 'fixtures.teamNotInFixture';
export const EVENT_NOT_FOUND = 'results.eventNotFound';

/** Postponed and cancelled fixtures take no results, events or voids. */
export function assertPlayable(status: FixtureStatus): void {
  if (status === 'POSTPONED' || status === 'CANCELLED') {
    throw new ConflictException({ message: NOT_PLAYABLE });
  }
}

/** The division of a fixture (it never changes), read without a lock; 404 when missing. */
export async function divisionOfFixture(db: TenantTx, fixtureId: string): Promise<string> {
  if (!isId(fixtureId)) throw notFound(FIXTURE_NOT_FOUND);
  const row = await db.fixture.findUnique({
    where: { id: fixtureId },
    select: { divisionId: true },
  });
  if (!row) throw notFound(FIXTURE_NOT_FOUND);
  return row.divisionId;
}

/** The sport definition of a division's competition. */
export async function sportDefinitionOfDivision(
  db: TenantTx,
  registry: SportRegistry,
  divisionId: string,
): Promise<SportDefinition> {
  return requireSport(registry, await sportOfDivision(db, divisionId));
}
