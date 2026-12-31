/** Name of the BullMQ queue on which the API reports what happened in a match being scored. */
export const NOTIFICATIONS_QUEUE = 'notifications';

export type NotifyKind = 'lineups' | 'kickoff' | 'score' | 'periodEnd' | 'fullTime';

/** Something that may be news to the followers of a match. The worker decides when it runs. */
export type NotifyJob = {
  organisationId: string;
  fixtureId: string;
  kind: NotifyKind;
  /**
   * What tells it apart from others of its kind: for a score `EventOrigin.seq` of the event
   * behind it, for a period end the period, else `once`.
   */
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
 * The options every notification job is added with. While a job waits, the same news is not
 * queued a second time. Once it has run its id is free, since things come again: a match is
 * finished by mistake, played on and finished again. That nothing is announced twice is up
 * to the worker, which remembers what it sent.
 */
export function notifyJobOptions(job: NotifyJob): {
  jobId: string;
  delay: number;
  removeOnComplete: true;
  removeOnFail: true;
  attempts: 3;
  backoff: { type: 'exponential'; delay: 1000 };
} {
  return {
    jobId: notifyJobId(job),
    delay: NOTIFY_DELAY_MS,
    removeOnComplete: true,
    removeOnFail: true,
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
  };
}

/**
 * The first logging of an event, kept as `origin` in `MatchEvent.data`. A correction logs the
 * event again, with a new seq, but takes the origin over: it is still the same goal.
 */
export type EventOrigin = {
  seq: number;
  /** When it happened, by the server's clock (ISO); null when no phone scored it live. */
  at: string | null;
};

type LoggedEvent = { seq: number; data: unknown };

export function originOf({ seq, data }: LoggedEvent): EventOrigin {
  const origin = (data as { origin?: Partial<EventOrigin> | null } | null)?.origin;
  return typeof origin?.seq === 'number' && (typeof origin.at === 'string' || origin.at === null)
    ? { seq: origin.seq, at: origin.at }
    : { seq, at: null };
}

/**
 * The event that made the score what it is: of the scoring events that count, which the
 * caller gives, the one that came last. Null when there are none.
 */
export function eventBehindScore<T extends LoggedEvent>(
  events: readonly T[],
): { event: T; origin: EventOrigin } | null {
  let last: { event: T; origin: EventOrigin } | null = null;
  for (const event of events) {
    const origin = originOf(event);
    if (!last || origin.seq > last.origin.seq) last = { event, origin };
  }
  return last;
}
