/** Name of the BullMQ queue on which the API reports what happened in a match being scored. */
export const NOTIFICATIONS_QUEUE = 'notifications';

export type NotifyKind = 'lineups' | 'kickoff' | 'score' | 'periodEnd' | 'fullTime';

/** Something that may be news to the followers of a match. The worker decides when it runs. */
export type NotifyJob = {
  organisationId: string;
  fixtureId: string;
  kind: NotifyKind;
  /** `<home>-<away>` for a score, the period for a period end, else `once`. */
  marker: string;
  /** When it happened, by the server's clock: an ISO date. */
  at: string;
};

/** Long enough for a scorer to undo a mistake before anyone hears of it. */
export const NOTIFY_DELAY_MS = 20_000;

const MINUTE = 60_000;
const NEWS_MS = 10 * MINUTE;
const FULL_TIME_NEWS_MS = 12 * 60 * MINUTE;

/** The time (ms) from which it is too late to announce it. */
export function newsUntil({ kind, at }: Pick<NotifyJob, 'kind' | 'at'>): number {
  return Date.parse(at) + (kind === 'fullTime' ? FULL_TIME_NEWS_MS : NEWS_MS);
}

/** BullMQ forbids ":" in custom job ids, hence the dashes. */
export function notifyJobId(j: Pick<NotifyJob, 'fixtureId' | 'kind' | 'marker'>): string {
  return `notify-${j.fixtureId}-${j.kind}-${j.marker}`;
}

/**
 * The options every notification job is added with. The id of a finished job is kept
 * for an hour, so that nothing is announced twice. Not that of a full time: a match
 * may be finished by mistake, played on and finished again. The worker remembers
 * which final score it announced instead.
 */
export function notifyJobOptions(job: NotifyJob): {
  jobId: string;
  delay: number;
  removeOnComplete: true | { age: number };
  removeOnFail: true;
  attempts: 3;
  backoff: { type: 'exponential'; delay: 1000 };
} {
  return {
    jobId: notifyJobId(job),
    delay: NOTIFY_DELAY_MS,
    removeOnComplete: job.kind === 'fullTime' ? true : { age: 60 * 60 },
    removeOnFail: true,
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
  };
}
