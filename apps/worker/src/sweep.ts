import type { PrismaClient } from '@ss/db';
import type { StandingsJob } from '@ss/jobs';
import { describeFailure } from './worker';

/**
 * Queues a recompute for every division whose table is missing or behind its
 * results, so that a lost job is repaired without anyone opening the table.
 * Returns how many were queued; a job that fails to queue is left for the next
 * sweep and does not stop the rest.
 *
 * Trusted system work: it reads across all organisations, so it deliberately
 * uses the unscoped client. It selects ids and versions only, and each job is
 * computed through the tenant-scoped client.
 */
export async function sweepStaleStandings(
  prisma: PrismaClient,
  enqueue: (job: StandingsJob) => Promise<void>,
  pageSize = 500,
): Promise<number> {
  let queued = 0;
  let after = '';
  for (;;) {
    // Raw SQL because Prisma cannot compare columns of two tables.
    const page = await prisma.$queryRaw<StandingsJob[]>`
      SELECT d."organisationId", d."id" AS "divisionId", d."resultsVersion" AS "version"
      FROM "Division" d
      LEFT JOIN "StandingsSnapshot" s ON s."divisionId" = d."id"
      WHERE d."id" > ${after}
        AND (s."id" IS NULL OR s."sourceVersion" < d."resultsVersion")
      ORDER BY d."id"
      LIMIT ${pageSize}
    `;
    for (const job of page) {
      try {
        await enqueue(job);
        queued += 1;
      } catch {
        // `enqueue` reports its own failures.
      }
    }
    const last = page[page.length - 1];
    if (!last || page.length < pageSize) return queued;
    after = last.divisionId;
  }
}

/**
 * Runs `run` now and then every `everyMs`, skipping a turn while the previous
 * run is still going. `stop` ends the schedule and waits for a running sweep.
 */
export function startSweep(
  run: () => Promise<number>,
  everyMs: number,
  log: (line: string) => void,
): { stop(): Promise<void> } {
  let running: Promise<void> | undefined;
  const tick = (): void => {
    if (running) return;
    running = run()
      .then(
        (queued) => {
          if (queued > 0) log(`standings sweep queued ${queued} job(s)`);
        },
        (err: unknown) => log(`standings sweep failed: ${describeFailure(err)}`),
      )
      .finally(() => {
        running = undefined;
      });
  };
  tick();
  const timer = setInterval(tick, everyMs);
  return {
    async stop(): Promise<void> {
      clearInterval(timer);
      await running;
    },
  };
}
