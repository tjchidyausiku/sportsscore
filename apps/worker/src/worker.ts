import type { PrismaClient } from '@ss/db';
import { STANDINGS_QUEUE, type StandingsJob } from '@ss/jobs';
import type { SportRegistry } from '@ss/sport-engine';
import { Worker } from 'bullmq';
import type Redis from 'ioredis';
import { recomputeStandings, RecomputeError } from './recompute';

export interface StandingsWorkerOptions {
  /** An ioredis connection with `maxRetriesPerRequest: null`. */
  connection: Redis;
  prefix: string;
  prisma: PrismaClient;
  registry: SportRegistry;
  concurrency?: number;
  log?: (line: string) => void;
}

/** What is safe to log about a failure: ids-only messages of our own, else just the error's name and code. */
export function describeFailure(err: unknown): string {
  if (err instanceof RecomputeError) return err.message;
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? `${err.name} ${code}` : err.name;
  }
  return 'unknown error';
}

/**
 * The BullMQ worker for the standings queue. Failures are logged with the job's
 * ids and the safe description above; never with player data (Prisma's own
 * messages can echo query arguments, so they are not logged).
 */
export function createStandingsWorker(
  opts: StandingsWorkerOptions,
): Worker<StandingsJob, 'written' | 'skipped'> {
  const log = opts.log ?? ((line: string): void => console.log(line));
  const worker = new Worker<StandingsJob, 'written' | 'skipped'>(
    STANDINGS_QUEUE,
    (job) => recomputeStandings(opts.prisma, opts.registry, job.data),
    {
      connection: opts.connection,
      prefix: opts.prefix,
      concurrency: opts.concurrency ?? 4,
    },
  );
  worker.on('completed', (job, result) => {
    log(`standings job ${job.id ?? '?'} division ${job.data.divisionId} ${result}`);
  });
  worker.on('failed', (job, err) => {
    const attempts = job?.attemptsMade ?? 0;
    log(
      `standings job ${job?.id ?? '?'} division ${job?.data.divisionId ?? '?'} org ${job?.data.organisationId ?? '?'} failed (attempt ${attempts}): ${describeFailure(err)}`,
    );
  });
  worker.on('error', (err) => {
    log(`standings worker error: ${describeFailure(err)}`);
  });
  return worker;
}
