import {
  ApiError,
  type ApiClient,
  type MatchPart,
  type ScoringOp,
  type SideKey,
  type SyncOpResult,
  type SyncResult,
} from '@ss/sdk';
import { behind } from './held';
import {
  isRefused,
  needsClock,
  nextBatch,
  seatOf,
  SIDES,
  sidesOfOp,
  withDependents,
  type Refusals,
} from './sides';
import type { RequestTimes, ScoringStore, StoredPack, SyncOutcome } from './types';

/** The most operations the API takes at once. */
const MAX_BATCH = 100;

export interface SyncMatchInput {
  store: ScoringStore;
  /** The signed-in user's client. It must be `userId`'s. */
  api: { scoring: Pick<ApiClient['scoring'], 'sync'> };
  deviceId: string;
  fixtureId: string;
  userId: string;
  /**
   * Parts to take from another phone, or sides to cover for another team. Only for a run that
   * the scorer asked for this in: it goes with one request, also when nothing waits. What the
   * server did not give is in the state that it answers with.
   */
  take?: readonly MatchPart[];
  /** The phone's time, from the same clock as the store's. */
  now: () => number;
}

interface Run {
  userId: string;
  promise: Promise<SyncOutcome>;
  /** The next request takes these. */
  take: Set<MatchPart>;
  /** Sides that this run has asked to cover: once each. */
  covered: Set<SideKey>;
  /**
   * What the server did not take in this run. Things may change between two requests, and what
   * was logged later must not arrive first. So all of it is left alone until the next run,
   * which begins with the oldest again.
   *
   * By operation: the part that it was refused for, `held`, or null for no answer that this
   * version knows.
   */
  aside: Map<string, MatchPart | 'held' | null>;
  /** The kinds that wait for what is held. */
  behind: Set<ScoringOp['kind']>;
  /** Why which parts were refused: what else belongs to such a side waits too. */
  refusals: Refusals;
}

/** The runs going on, by match. */
const running = new WeakMap<ScoringStore, Map<string, Run>>();

/**
 * Sends what this user logged for the match, in order, until nothing waits, or only what the
 * server does not take now: what it holds until an admin reinstates the match, what is for a
 * side that another phone has or that the user may not record, and what is about these. Safe
 * to call at any time: there is one run at a time per match, and a call during a run joins it.
 *
 * It only sends, and makes no request when nothing waits and nothing is to be taken. For the
 * latest state of a match, fetch its pack and save that.
 *
 * Rejects only when the phone's own database fails. Nothing is lost then either.
 */
export function syncMatch(input: SyncMatchInput): Promise<SyncOutcome> {
  const { store, fixtureId, userId, take = [] } = input;
  const runs = running.get(store) ?? new Map<string, Run>();
  running.set(store, runs);
  const current = runs.get(fixtureId);
  if (current && current.userId !== userId) {
    // That run sends only the other user's operations. This user's come after it.
    const next = () => syncMatch(input);
    return current.promise.then(next, next);
  }
  if (current) {
    for (const part of take) current.take.add(part);
    return current.promise;
  }
  const run: Run = {
    userId,
    take: new Set(take),
    covered: new Set(),
    aside: new Map(),
    behind: new Set(),
    refusals: new Map(),
    promise: Promise.resolve('synced'),
  };
  runs.set(fixtureId, run);
  // `send` removes the run itself, as soon as it finds nothing to send. Any later, and a call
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
      const pack = await store.pack(fixtureId, userId);
      const chosen = await store.sides(userId, fixtureId);
      const problems = await store.problems(fixtureId);
      const all = await store.pending(fixtureId);
      // Last: see `syncMatch`. Nothing may come between this look and the end of the run.
      const own = await store.pending(fixtureId, userId);
      const take = [...run.take];
      if (own.length === 0 && take.length === 0) return outcomeOf(run, own);
      if (!pack) throw new Error(`syncMatch: match ${fixtureId} is not saved here`);

      run.take.clear();
      const known = [...all, ...problems.map((p) => p.op)];
      const sidesOf = (op: ScoringOp) => sidesOfOp(pack, op, known);
      const waitingFor = own.flatMap(sidesOf);
      const cover = toCover(run, pack, chosen).filter((side) => waitingFor.includes(side));
      bringBack(run, [...take, ...cover]);
      const aside = withDependents(
        own,
        (op) =>
          run.aside.has(op.opId) ||
          run.behind.has(op.kind) ||
          isRefused(run.refusals, op, sidesOf(op)),
      );
      const waiting = new Set([...all, ...own].map((op) => op.opId));
      // The server has these, although its answer never came.
      for (const { clientId } of pack.state.events) if (clientId !== null) waiting.delete(clientId);
      const ops = nextBatch(own, waiting, aside, single > 0 ? 1 : MAX_BATCH);
      if (ops.length === 0 && take.length === 0) return outcomeOf(run, own);

      const answer = await request(input, run, pack, { take, cover, ops });
      if (answer === 'malformed') {
        single = ops.length;
        continue;
      }
      // Taking a part was asked for while this request was on its way.
      if (answer !== 'settled' && run.take.size === 0) return answer;
      single = Math.max(0, single - 1);
    }
  } finally {
    end();
  }
}

/** Parts that this phone now takes: what was set aside for them is tried again. */
function bringBack(run: Run, parts: readonly MatchPart[]): void {
  for (const part of parts) {
    run.refusals.delete(part);
    for (const [opId, reason] of run.aside) {
      if (reason === part) run.aside.delete(opId);
    }
  }
}

/**
 * The sides to cover for another team in the next request: those that the server just refused
 * this user, that they chose, perhaps without a signal, and that nobody has. It gives them only
 * when they are named.
 *
 * Never before it refused them. What the phone knows of seats and rights may be old, and whoever
 * has a right to a side, or covers it from another phone, gets it from anybody by naming it.
 * That is for the person to decide. A seat of someone who covers may be this user's own on
 * another phone, which the state does not tell, so that is left alone too.
 */
function toCover(run: Run, pack: StoredPack, chosen: readonly SideKey[] | null): SideKey[] {
  const sides = (chosen ?? []).filter(
    (side) =>
      run.refusals.get(side) === 'forbidden' && !run.covered.has(side) && !seatOf(pack, side),
  );
  for (const side of sides) run.covered.add(side);
  return sides;
}

/** What to say at the end of a run that got its answers. `own`: what still waits. */
function outcomeOf(run: Run, own: readonly ScoringOp[]): SyncOutcome {
  const refused = (why: 'taken' | 'forbidden') =>
    [...SIDES, 'clock' as const].filter((part) => run.refusals.get(part) === why);
  const taken = refused('taken');
  const forbidden = SIDES.filter((side) => run.refusals.get(side) === 'forbidden');
  if (taken.length + forbidden.length > 0) return { taken, forbidden };
  if (own.length === 0) return 'synced';
  return own.some((op) => run.aside.get(op.opId) === null) ? 'offline' : 'held';
}

/**
 * One request and what follows from it. `settled`: the server answered, and each operation has
 * left the queue or is set aside. `malformed`: it refused to read the batch, so nothing in it
 * was applied.
 */
async function request(
  input: SyncMatchInput,
  run: Run,
  pack: StoredPack,
  { take, cover, ops }: { take: MatchPart[]; cover: SideKey[]; ops: ScoringOp[] },
): Promise<SyncOutcome | 'settled' | 'malformed'> {
  const { store, api, deviceId, fixtureId, now } = input;
  const parts = [...new Set([...take, ...cover])];
  const sentAt = Math.floor(now());
  const times = (): RequestTimes => ({ sentAt, receivedAt: Math.floor(now()) });
  let result: SyncResult;
  try {
    result = await api.scoring.sync(pack.orgId, fixtureId, {
      deviceId,
      ...(parts.length > 0 ? { take: parts } : {}),
      sentAt,
      ops,
    });
  } catch (err) {
    const failure = failureOf(err);
    // `take` is used up, whatever became of it: if its answer was lost, someone else may have
    // the part by the next request, and repeating this would silently take it back.
    if (typeof failure !== 'object' || !('refused' in failure)) return failure;
    if (ops.length === 0) return 'offline';
    // But the server reads a body before it does anything, so nothing was taken.
    for (const part of take) run.take.add(part);
    for (const side of cover) {
      run.covered.delete(side);
      run.refusals.set(side, 'forbidden');
    }
    if (ops.length > 1) return 'malformed';
    const answers = ops.map(({ opId }) => ({
      opId,
      outcome: 'rejected' as const,
      error: failure.refused,
    }));
    await store.settle(fixtureId, answers, null, times());
    return 'settled';
  }

  const answeredAt = times();
  if (!isAnswer(result, ops)) return 'offline';
  await store.settle(fixtureId, result.results, result.state, answeredAt);
  for (const op of ops) {
    const answer = result.results.find((r) => r.opId === op.opId);
    setAside(run, op, answer, sidesOfOp(pack, op, ops)[0]);
  }
  return 'settled';
}

/** Leaves an operation that was not answered for good alone for the rest of the run. */
function setAside(
  run: Run,
  op: ScoringOp,
  answer: SyncOpResult | undefined,
  side: SideKey | undefined,
): void {
  switch (answer?.outcome) {
    case 'applied':
    case 'duplicate':
    case 'rejected':
      return;
    case 'held':
      run.aside.set(op.opId, 'held');
      for (const later of behind(op.kind)) run.behind.add(later);
      return;
    case 'taken':
    case 'forbidden': {
      const part = needsClock(op) ? 'clock' : (answer.part ?? side ?? null);
      run.aside.set(op.opId, part);
      if (part !== null && run.refusals.get(part) !== 'forbidden') {
        run.refusals.set(part, answer.outcome);
      }
      return;
    }
    default:
      run.aside.set(op.opId, null);
  }
}

/** The part of the request that the server complained about; empty when it did not say. */
function pathOf(err: ApiError): string {
  const path = (err.details as Record<string, unknown> | undefined)?.path;
  return typeof path === 'string' ? path : '';
}

/** What a failed request means. `refused` is the server's key for an operation it cannot read. */
function failureOf(err: unknown): Extract<SyncOutcome, string> | { refused: string } {
  if (!(err instanceof ApiError)) return 'offline';
  switch (err.status) {
    case 400:
      // Only the API's complaint about an operation is that operation's fault. Any other 400
      // comes from something on the way to the API, or is about the phone's own fields.
      return err.message === 'scoring.invalid' && pathOf(err).startsWith('ops')
        ? { refused: err.message }
        : 'offline';
    case 401:
      return 'signedOut';
    case 403:
    case 404:
      return 'forbidden';
    default:
      return 'offline';
  }
}

/**
 * Whether this is the server's answer to these operations. The sign-in page of a public
 * network also arrives as a success.
 */
function isAnswer(result: SyncResult | undefined, ops: readonly ScoringOp[]): boolean {
  if (!Array.isArray(result?.results) || !result.state) return false;
  return ops.length === 0 || result.results.some((r) => ops.some((op) => op.opId === r.opId));
}
