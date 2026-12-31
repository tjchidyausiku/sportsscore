/** Name of the BullMQ queue the standings worker listens on. */
export const STANDINGS_QUEUE = 'standings';

/** Recompute one division's table from its results at `version` (Division.resultsVersion). */
export type StandingsJob = { organisationId: string; divisionId: string; version: number };

/**
 * Job id of a standings job: one job per division and version, so repeated
 * requests for the same version collapse into one. BullMQ forbids ":" in
 * custom job ids, hence the dashes.
 */
export function standingsJobId(j: StandingsJob): string {
  return `standings-${j.divisionId}-${j.version}`;
}

/** The options every standings job is added with, whoever adds it. */
export function standingsJobOptions(job: StandingsJob): {
  jobId: string;
  removeOnComplete: true;
  removeOnFail: true;
  attempts: 3;
  backoff: { type: 'exponential'; delay: 1000 };
} {
  return {
    jobId: standingsJobId(job),
    removeOnComplete: true,
    removeOnFail: true,
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
  };
}

export * from './notifications';
