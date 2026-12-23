import {
  ApiError,
  type ApiClient,
  type ScoringOp,
  type ScoringPack,
  type SyncResult,
} from '@ss/sdk';
import type { ScoringStore, SyncOutcome } from './types';

/** The most operations the API takes at once. */
const MAX_BATCH = 100;

export interface SyncMatchInput {
  store: ScoringStore;
  /** The signed-in user's client. It must be `userId`'s. */
  api: { scoring: Pick<ApiClient['scoring'], 'sync' | 'pack'> };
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
}

/** The runs going on, by match. */
const running = new WeakMap<ScoringStore, Map<string, Run>>();

/**
 * Sends what this user logged for the match, in order, until nothing waits. Safe to call at
 * any time: there is one run at a time per match, and a call during a run joins it.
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
  const run: Run = { userId, takeOver, promise: Promise.resolve('synced') };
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
      const waiting = await store.pending(fixtureId, userId);
      if (waiting.length === 0) return 'synced';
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
 * One request and what follows from it. `settled`: at least one operation was answered.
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

  let result: SyncResult;
  try {
    result = await api.scoring.sync(pack.orgId, fixtureId, {
      deviceId,
      ...(takeOver ? { takeOver } : {}),
      sentAt: Math.floor(now()),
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
      await store.settle(fixtureId, answers, null);
      return 'settled';
    }
    // The scorer chose to take over while this request was on its way.
    if (typeof failure === 'object' && run.takeOver) return 'again';
    return failure;
  }

  if (!answersSome(result, ops)) return 'offline';
  await store.settle(fixtureId, result.results, result.state);
  if (result.state.resultSource === 'MANUAL') await fetchTypedResult(input, pack.orgId);
  return 'settled';
}

/** What a failed request means. `refused` is the server's key for a body it could not read. */
function failureOf(err: unknown): SyncOutcome | { refused: string } {
  if (!(err instanceof ApiError)) return 'offline';
  switch (err.status) {
    case 400:
      // Without a key it is not our server that answered, but something on the way to it.
      return err.message === 'errors.unknown' ? 'offline' : { refused: err.message };
    case 401:
      return 'signedOut';
    case 403:
    case 404:
      return 'forbidden';
    case 409: {
      if (err.message !== 'scoring.takenOver') return 'offline';
      const name = (err.details as { holderName?: unknown } | undefined)?.holderName;
      return { takenOverBy: typeof name === 'string' ? name : '' };
    }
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
    (r) => sent.has(r.opId) && ['applied', 'duplicate', 'rejected'].includes(r.outcome),
  );
}

/** The state says that an admin typed a result, but only the pack holds it. */
async function fetchTypedResult(input: SyncMatchInput, orgId: string): Promise<void> {
  const { store, api, fixtureId, userId } = input;
  let pack: ScoringPack;
  try {
    pack = await api.scoring.pack(orgId, fixtureId);
  } catch {
    // Everything was sent; the app shows the typed score when it next fetches the match.
    return;
  }
  if (pack?.state) await store.savePack(userId, orgId, pack);
}
