import {
  ApiError,
  type ApiClient,
  type FixtureStatus,
  type MatchPart,
  type ScoringOp,
  type SideKey,
  type SyncOpResult,
  type SyncResult,
} from '@ss/sdk';
import { behind, isHeld } from './held';
import {
  isRefused,
  needsClock,
  nextBatch,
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
   * Parts to take from another phone. Only for a run that the scorer asked for this in: it goes
   * with one request, also when nothing waits. What the server did not give is in the state that
   * it answers with. A free side needs none of this: see `toCover`.
   */
  take?: readonly MatchPart[];
  /**
   * Sides to get now if nobody has them, also when nothing waits: another phone then sees who
   * records them, and the squad of a covered one can be fetched. Never moves a side from another
   * phone. Name one of the user's own only when their rights were just fetched, or somebody who
   * lost them would stand in for that team without having chosen to.
   */
  join?: readonly SideKey[];
  /** The phone's time, from the same clock as the store's. */
  now: () => number;
}

interface Run {
  userId: string;
  promise: Promise<SyncOutcome>;
  /** The next request takes these. */
  take: Set<MatchPart>;
  /** And these, as far as they are free. */
  join: Set<SideKey>;
  /**
   * What the server did not take in this run. Things may change between two requests, and what
   * was logged later must not arrive first. So all of it is left alone until the next run,
   * which begins with the oldest again.
   *
   * By operation: the part that it was refused for, `held`, `notAllowed` for want of a right, or
   * null for no answer that this version knows.
   */
  aside: Map<string, MatchPart | 'held' | 'notAllowed' | null>;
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
 * It only sends, and makes no request when nothing waits and no part is asked for. For the
 * latest state of a match, fetch its pack and save that.
 *
 * Rejects only when the phone's own database fails. Nothing is lost then either.
 */
export function syncMatch(input: SyncMatchInput): Promise<SyncOutcome> {
  const { store, fixtureId, userId, take = [], join = [] } = input;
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
    for (const side of join) current.join.add(side);
    return current.promise;
  }
  const run: Run = {
    userId,
    take: new Set(take),
    join: new Set(join),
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
      const join = [...run.join];
      const asks = take.length + join.length > 0;
      if (own.length === 0 && !asks) return outcomeOf(run, own);
      if (!pack) throw new Error(`syncMatch: match ${fixtureId} is not saved here`);

      run.take.clear();
      run.join.clear();
      const known = [...all, ...problems.map((p) => p.op)];
      const sidesOf = (op: ScoringOp) => sidesOfOp(pack, op, known);
      bringBack(run, take);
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
      for (const { opId } of pack.state.flags) waiting.delete(opId);
      const ops = nextBatch(own, waiting, aside, single > 0 ? 1 : MAX_BATCH, sidesOf);
      if (ops.length === 0 && !asks) return outcomeOf(run, own);

      const covered = toCover(run, pack, chosen, ops.flatMap(sidesOf));
      const cover = SIDES.filter((side) => join.includes(side) || covered.includes(side));
      const answer = await request(input, run, pack, { take, join, cover, ops });
      if (answer === 'malformed') {
        single = ops.length;
        continue;
      }
      // Taking a part was asked for while this request was on its way.
      if (answer !== 'settled' && run.take.size + run.join.size === 0) return answer;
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
 * The sides of another team that go with a request, of those that its operations are for: the
 * ones that this user chose, perhaps without a signal. The server gives such a side before the
 * operations, if nobody has it, and never takes it from another phone. So this needs no look at
 * who has it, which may be old, and nothing in the request arrives before what belongs to it.
 *
 * Not a side that was refused in this run. It may be free by now, but what was logged for it
 * waits for the next run, and must not find that something later came first.
 */
const toCover = (
  run: Run,
  pack: StoredPack,
  chosen: readonly SideKey[] | null,
  sides: readonly SideKey[],
): SideKey[] =>
  SIDES.filter(
    (side) =>
      sides.includes(side) &&
      chosen?.includes(side) &&
      !pack.mySides.includes(side) &&
      !run.refusals.has(side),
  );

/** What to say at the end of a run that got its answers. `own`: what still waits. */
function outcomeOf(run: Run, own: readonly ScoringOp[]): SyncOutcome {
  const refused = (why: 'taken' | 'forbidden') =>
    [...SIDES, 'clock' as const].filter((part) => run.refusals.get(part) === why);
  const taken = refused('taken');
  const forbidden = SIDES.filter((side) => run.refusals.get(side) === 'forbidden');
  const reasons = own.map((op) => run.aside.get(op.opId));
  if (taken.length + forbidden.length > 0) {
    const isRefused = reasons.includes('notAllowed');
    return { taken, forbidden, ...(isRefused ? { signOffs: 'notAllowed' as const } : {}) };
  }
  if (own.length === 0) return 'synced';
  if (reasons.includes(null)) return 'offline';
  return reasons.includes('notAllowed') ? 'notAllowed' : 'held';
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
  asked: { take: MatchPart[]; join: SideKey[]; cover: SideKey[]; ops: ScoringOp[] },
): Promise<SyncOutcome | 'settled' | 'malformed'> {
  const { store, api, deviceId, fixtureId, now } = input;
  const { take, join, cover, ops } = asked;
  const sentAt = Math.floor(now());
  const times = (): RequestTimes => ({ sentAt, receivedAt: Math.floor(now()) });
  let result: SyncResult;
  try {
    result = await api.scoring.sync(pack.orgId, fixtureId, {
      deviceId,
      ...(take.length > 0 ? { take } : {}),
      ...(cover.length > 0 ? { cover } : {}),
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
    for (const side of join) run.join.add(side);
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
    setAside(run, op, answer, sidesOfOp(pack, op, ops)[0], result.state.status);
  }
  return 'settled';
}

/** Leaves an operation that was not answered for good alone for the rest of the run. */
function setAside(
  run: Run,
  op: ScoringOp,
  answer: SyncOpResult | undefined,
  side: SideKey | undefined,
  status: FixtureStatus,
): void {
  switch (answer?.outcome) {
    case 'applied':
    case 'duplicate':
    case 'rejected':
      return;
    case 'held':
      // For want of a right, and not of a match: nothing else has to wait for that.
      if (op.kind === 'signOff' && !isHeld(status, [op])) {
        run.aside.set(op.opId, 'notAllowed');
        return;
      }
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
