import { standingsJobOptions, type StandingsJob } from '@ss/jobs';
import type { Queue } from 'bullmq';
import { within } from './deadline';
import { describeFailure } from './worker';

/** How long one sweep waits for Redis to take a job. */
const ENQUEUE_DEADLINE_MS = 1500;

/**
 * The sweep's way into the standings queue. The connection waits for Redis
 * forever (BullMQ needs `maxRetriesPerRequest: null`), so each add has a
 * deadline. A failure is logged with ids only and thrown, so the sweep does not
 * count the job as queued.
 */
export function createSweepEnqueue(
  queue: Pick<Queue<StandingsJob>, 'add'>,
  log: (line: string) => void,
  deadlineMs: number = ENQUEUE_DEADLINE_MS,
): (job: StandingsJob) => Promise<void> {
  return async (job) => {
    try {
      await within(queue.add('compute', job, standingsJobOptions(job)), deadlineMs);
    } catch (err) {
      log(
        `standings sweep could not queue division ${job.divisionId} org ${job.organisationId}: ${describeFailure(err)}`,
      );
      throw err;
    }
  };
}
