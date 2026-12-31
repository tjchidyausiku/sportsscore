import type { Prisma } from '@ss/db';
import type { TenantTx } from '../club/common';

/** How long after the kickoff a match code works, and what it gave. */
const OPEN_MS = 24 * 60 * 60 * 1000;

/** Never stored: a match that is moved takes its codes along. */
export const closesAt = (kickoffAt: Date): Date => new Date(kickoffAt.getTime() + OPEN_MS);

/** The matches whose codes still work. */
export const stillOpen = (): Prisma.FixtureWhereInput => ({
  kickoffAt: { gt: new Date(Date.now() - OPEN_MS) },
});

/**
 * The team that somebody joined this match for with a code; null without one, and once it has
 * run out. Only `rightsOf` and `MatchAccessGuard` ask: it counts nowhere else.
 */
export async function grantedTeam(
  db: TenantTx,
  userId: string,
  fixtureId: string,
): Promise<string | null> {
  const grant = await db.matchGrant.findFirst({
    where: { fixtureId, userId, fixture: stillOpen() },
    select: { teamId: true },
  });
  return grant?.teamId ?? null;
}
