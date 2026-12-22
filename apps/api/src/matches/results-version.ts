import { prismaCode, notFound, type TenantTx } from '../club/common';
import { compareText, DIVISION_NOT_FOUND } from '../competitions/common';
import type { StandingsQueueService } from './standings-queue.service';

/** A division whose `resultsVersion` a transaction raised, and the version it raised it to. */
export interface BumpedDivision {
  divisionId: string;
  version: number;
}

/**
 * Raises `Division.resultsVersion` by one for each division, inside the caller's
 * transaction, and returns the new versions. Divisions are locked in id order
 * (the first rule of the lock order: Division rows sorted by id, then the Fixture
 * row, then writes), and the lock is held until the transaction ends, so versions
 * are distinct and consecutive per division. 404 when a division is missing.
 *
 * Call `enqueueBumped` with the result only after the transaction has committed.
 */
export async function bumpDivisions(
  tx: TenantTx,
  divisionIds: readonly string[],
): Promise<BumpedDivision[]> {
  const bumped: BumpedDivision[] = [];
  for (const divisionId of [...new Set(divisionIds)].sort(compareText)) {
    try {
      const row = await tx.division.update({
        where: { id: divisionId },
        data: { resultsVersion: { increment: 1 } },
        select: { resultsVersion: true },
      });
      bumped.push({ divisionId, version: row.resultsVersion });
    } catch (err) {
      if (prismaCode(err) === 'P2025') throw notFound(DIVISION_NOT_FOUND);
      throw err;
    }
  }
  return bumped;
}

/** Queues a standings job for each bumped division. Never throws (see StandingsQueueService). */
export async function enqueueBumped(
  queue: StandingsQueueService,
  organisationId: string,
  bumped: readonly BumpedDivision[],
): Promise<void> {
  await Promise.all(
    bumped.map((b) =>
      queue.enqueue({ organisationId, divisionId: b.divisionId, version: b.version }),
    ),
  );
}
