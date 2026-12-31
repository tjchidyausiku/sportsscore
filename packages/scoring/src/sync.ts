import { ApiError, type ApiClient, type ScoringOp, type SyncResult } from '@ss/sdk';
import { behind } from './held';
import type { RequestTimes, ScoringStore, SyncOutcome } from './types';

/** The most operations the API takes at once. */
const MAX_BATCH = 100;

export interface SyncMatchInput {
  store: ScoringStore;
  /** The signed-in user's client. It must be `userId`'s. */
  api: { scoring: Pick<ApiClient['scoring'], 'sync'> };
  deviceId: string;
  fixtureId: string;
  userId: string;
  /** Take the match from another phone. Only for a run that the scorer asked for this in. */
  takeOver?: boolean;
  /** The phone's time, from the same clock as the store's. */
  now: () => number;
}

interface Run {
  userId: string;
  promise: Promise<SyncOutcome>;
  /** The next request takes the match over. */
  takeOver: boolean;
  /**
   * What the server held in this run, and the kinds that wait for it. The match may be
   * reinstated between two requests, and what was logged later must not arrive first. So they
   * are left alone until the next run, which begins with the oldest again.
   */
  held: Set<string>;
  behind: Set<ScoringOp['kind']>;
}

/** The runs going on, by match. */
const running = new WeakMap<ScoringStore, Map<string, Run>>();

/**
 * Sends what this user logged for the match, in order, until nothing waits, or only what the
 * server holds until an admin reinstates the match. Safe to call at any time: there is one run at a time per match, and a call during a run joins it.
 *
 * It only sends, and makes no request when nothing waits. For the latest state of a match,
 * fetch its pack and save that.
 *
 * Rejects only when the phone's own database fails. Nothing is lost then either.
 */
export function syncMatch(input: SyncMatchInput): Promise<SyncOutcome> {
  const { store, fixtureId, userId, takeOver = false } = input;
  const runs = running.get(store) ?? new Map<string, Run>();
  running.set(store, runs);
  const current = runs.get(fixtureId);
  if (current && current.userId !== userId) {
    // That run sends only the other user's operations. This user's come after it.
    const next = () => syncMatch(input);
    return current.promise.then(next, next);
  }
  if (current) {
    current.takeOver ||= takeOver;
    return current.promise;
  }
  const run: Run = {
    userId,
    takeOver,
    held: new Set(),
    behind: new Set(),
    promise: Promise.resolve('synced'),
  };
  runs.set(fixtureId, run);
  // `send` removes the run itself, as soon as it finds nothing waiting. Any later, and a call
  // could join a run that no longer looks for new operations. No operation falls in between:
  // the store answers in turn, so one that this last look missed is not saved until after it.
  run.promise = send(input, run, () => runs.delete(fixtureId));
  return run.promise;
}

async function send(input: SyncMatchInput, run: Run, end: () => void): Promise<SyncOutcome> {
  const { store, fixtureId, userId } = input;
  /** Operations still to be sent one by one, because one of them is malformed. */
  let single = 0;
  try {
    for (;;) {
      const pending = await store.pending(fixtureId, userId);
      if (pending.length === 0) return 'synced';
      const waiting = pending.filter((op) => !run.held.has(op.opId) && !run.behind.has(op.kind));
      if (waiting.length === 0) return 'held';
      const batch = waiting.slice(0, single > 0 ? 1 : MAX_BATCH);
      const answer = await request(input, run, batch);
      if (answer === 'malformed') {
        single = batch.length;
        continue;
      }
      if (answer === 'again') continue;
      if (answer !== 'settled') return answer;
      single = Math.max(0, single - 1);
    }
  } finally {
    end();
  }
}

/**
 * One request and what follows from it. `settled`: at least one operation was answered, or held.
 * `malformed`: the server refused to read the batch, so nothing in it was applied.
 */
async function request(
  input: SyncMatchInput,
  run: Run,
  ops: ScoringOp[],
): Promise<SyncOutcome | 'settled' | 'malformed' | 'again'> {
  const { store, api, deviceId, fixtureId, now } = input;
  const pack = await store.pack(fixtureId);
  if (!pack) throw new Error(`syncMatch: match ${fixtureId} is not saved here`);
  // Used up by this request, whatever becomes of it: if its answer is lost, someone else may
  // take the match in the meantime, and repeating this would silently take it back.
  const { takeOver } = run;
  run.takeOver = false;

  const sentAt = Math.floor(now());
  const times = (): RequestTimes => ({ sentAt, receivedAt: Math.floor(now()) });
  let result: SyncResult;
  try {
    result = await api.scoring.sync(pack.orgId, fixtureId, {
      deviceId,
      ...(takeOver ? { take: ['home', 'away', 'clock'] } : {}),
      sentAt,
      ops,
    });
  } catch (err) {
    const failure = failureOf(err);
    if (typeof failure === 'object' && 'refused' in failure) {
      // The server reads a body before it does anything, so nobody was taken over either.
      run.takeOver ||= takeOver;
      if (ops.length > 1) return 'malformed';
      const answers = ops.map(({ opId }) => ({
        opId,
        outcome: 'rejected' as const,
        error: failure.refused,
      }));
      await store.settle(fixtureId, answers, null, times());
      return 'settled';
    }
    // The scorer chose to take over while this request was on its way.
    if (typeof failure === 'object' && run.takeOver) return 'again';
    return failure;
  }

  const answeredAt = times();
  if (!answersSome(result, ops)) return 'offline';
  await store.settle(fixtureId, result.results, result.state, answeredAt);
  const held = new Set(result.results.flatMap((r) => (r.outcome === 'held' ? [r.opId] : [])));
  for (const { opId, kind } of ops) {
    if (!held.has(opId)) continue;
    run.held.add(opId);
    for (const later of behind(kind)) run.behind.add(later);
  }
  return 'settled';
}

/** A text that came with a keyed error; empty when it did not. */
function detail(err: ApiError, field: 'path' | 'holderName'): string {
  const value = (err.details as Record<string, unknown> | undefined)?.[field];
  return typeof value === 'string' ? value : '';
}

/** What a failed request means. `refused` is the server's key for an operation it cannot read. */
function failureOf(err: unknown): SyncOutcome | { refused: string } {
  if (!(err instanceof ApiError)) return 'offline';
  switch (err.status) {
    case 400:
      // Only the API's complaint about an operation is that operation's fault. Any other 400
      // comes from something on the way to the API, or is about the phone's own fields.
      return err.message === 'scoring.invalid' && detail(err, 'path').startsWith('ops')
        ? { refused: err.message }
        : 'offline';
    case 401:
      return 'signedOut';
    case 403:
    case 404:
      return 'forbidden';
    case 409:
      return err.message === 'scoring.takenOver'
        ? { takenOverBy: detail(err, 'holderName') }
        : 'offline';
    default:
      return 'offline';
  }
}

/**
 * Whether this is the server's answer to these operations. The sign-in page of a public
 * network also arrives as a success; and sending the same batch again at once, because
 * nothing in it was answered, would never end.
 */
function answersSome(result: SyncResult | undefined, ops: ScoringOp[]): boolean {
  if (!Array.isArray(result?.results) || !result.state) return false;
  const sent = new Set(ops.map((op) => op.opId));
  return result.results.some(
    (r) => sent.has(r.opId) && ['applied', 'duplicate', 'rejected', 'held'].includes(r.outcome),
  );
}
