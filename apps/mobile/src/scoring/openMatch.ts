import {
  isHeld,
  project,
  type LocalEvent,
  type LocalMatch,
  type NewOp,
  type Problem,
  type ScoringStore,
  type StoredPack,
} from '@ss/scoring';
import { ApiError, RESULT_ROLES, type MatchPart, type OrgWithRoles, type ScoringOp } from '@ss/sdk';
import type { SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import { impactAsync, ImpactFeedbackStyle } from 'expo-haptics';
import { AppState } from 'react-native';
import { CannotFinish, correctionOf, findEvent, isFinished, type Correction } from './rules';
import type { ScoringSync } from './sync';

/** How often sending is tried while something waits. */
export const RETRY_MS = 15_000;
/** The same while the server waits for an admin: that may take days, or a minute. */
export const HELD_MS = 60_000;

export interface OpenMatchState {
  /** Null until the match was read or received. */
  pack: StoredPack | null;
  /** Null for a sport that this version of the app does not have. */
  def: SportDefinition | null;
  match: LocalMatch | null;
  /** The same without what others have unsent on this phone: what the server will have. */
  own: LocalMatch | null;
  /** The unsent operations of the signed-in user. */
  mine: readonly ScoringOp[];
  /** How many operations of other users of this phone are unsent. */
  others: number;
  /** What the server refused of the signed-in user's. */
  problems: readonly Problem[];
  /** Why the latest state of the match could not be fetched. */
  failure: 'offline' | 'forbidden' | 'storage' | null;
  /** Something could not be read or written, other than an action. */
  broken: boolean;
  /** The last action could not be saved: it is not in the match. */
  unsaved: boolean;
  /** Attempts to send in a row that got no usable answer. */
  unanswered: number;
  /** What else stands in the way of sending. */
  blocked: 'signedOut' | 'forbidden' | null;
  /** What another phone had of the match when something was last sent. */
  taken: readonly MatchPart[];
  /** What the last undo took away, until the next action. */
  undone: LocalEvent | null;
}

const NOTHING: OpenMatchState = {
  pack: null,
  def: null,
  match: null,
  own: null,
  mine: [],
  others: 0,
  problems: [],
  failure: null,
  broken: false,
  unsaved: false,
  unanswered: 0,
  blocked: null,
  taken: [],
  undone: null,
};

/**
 * One match that is open on the phone: what it looks like, and the only thing that saves and
 * sends its actions. It works while somebody subscribes to it, and sends nothing by itself
 * while the app is in the background.
 */
export interface OpenMatch {
  subscribe(listener: () => void): () => void;
  state(): OpenMatchState;
  /** Fetches the match again. */
  load(): Promise<void>;
  /**
   * Saves operations that belong together, all or none, then shows them, then sends. Resolves
   * with them as they were saved. Rejects when the phone could not save them; `unsaved` says
   * so too.
   *
   * What changes a finished match brings a new finish with it, as the official result follows
   * only then. Rejects with `CannotFinish`, and saves nothing, when that is not possible.
   */
  act(...ops: NewOp[]): Promise<readonly ScoringOp[]>;
  /**
   * Changes an event that was logged, or with null removes it. False, and nothing is saved,
   * when the event was voided meanwhile: logging it again would bring it back. Rejects as
   * `act` does.
   */
  correct(event: Pick<LocalEvent, 'opId' | 'eventId'>, change: Correction | null): Promise<boolean>;
  /** Voids the action logged last. Two calls void two. Rejects as `act` does. */
  undo(): Promise<void>;
  /** Sends once, and takes what another phone has. */
  take(): Promise<void>;
  dismiss(opId: string): Promise<void>;
  /** The phone's connection came back. */
  online(): void;
}

/**
 * What an admin made of the match, when that is why unsent operations of the user wait. As the
 * phone last heard it: the server sends the match with every answer.
 */
export function heldBy({
  pack,
  mine,
}: Pick<OpenMatchState, 'pack' | 'mine'>): 'POSTPONED' | 'CANCELLED' | 'ABANDONED' | null {
  const status = pack?.state.status;
  if (status !== 'POSTPONED' && status !== 'CANCELLED' && status !== 'ABANDONED') return null;
  return isHeld(status, mine) ? status : null;
}

/**
 * Who has on another phone the side that unsent actions are for, as the server last said. A
 * clock that another phone runs is no reason: nothing waits for it.
 */
export function holderOf({ pack, taken }: Pick<OpenMatchState, 'pack' | 'taken'>): string | null {
  const side = taken.find((part) => part !== 'clock');
  if (side === undefined) return null;
  return pack?.state.seats.find((seat) => seat.side === side)?.name ?? '';
}

/** What Undo would take away. Another user's unsent action is theirs: only they can send it. */
export function lastAction(match: LocalMatch, mine: readonly ScoringOp[]): LocalEvent | null {
  return match.timeline
    .filter((e) => isOurs(e, mine))
    .reduce<LocalEvent | null>((last, e) => (last && last.seq > e.seq ? last : e), null);
}

/** Whether someone with these organisations may do more in this one than set lineups. */
export const mayScoreIn = (orgs: readonly OrgWithRoles[], orgId: string): boolean =>
  (orgs.find((org) => org.id === orgId)?.roles ?? []).some((role) =>
    (RESULT_ROLES as readonly string[]).includes(role),
  );

/** Whether the signed-in user can void it. */
export const isOurs = (event: LocalEvent, mine: readonly ScoringOp[]): boolean =>
  event.sent || mine.some((op) => op.opId === event.opId);

function createOpenMatch(deps: {
  store: ScoringStore;
  scoring: ScoringSync;
  userId: string;
  orgId: string;
  fixtureId: string;
  mayScore: (orgId: string) => boolean;
  onStart: (match: OpenMatch) => void;
  onStop: () => void;
  /** Something was saved when nobody had the match open any more. */
  onLate: () => void;
}): OpenMatch {
  const { store, scoring, userId, orgId, fixtureId, mayScore } = deps;
  const listeners = new Set<() => void>();
  let state = NOTHING;
  const set = (change: Partial<OpenMatchState>): void => {
    state = { ...state, ...change };
    for (const tell of listeners) tell();
  };

  let foreground = true;
  let stopListening = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The user has this match. Another user of the phone may have it too. */
  let known = false;
  let reads = 0;
  /** The read that began last. */
  let latest: Promise<boolean> = Promise.resolve(true);
  /** What the next finished read shows with the match. */
  let news: Partial<OpenMatchState> = {};
  /** Everybody's unsent operations, as last read. */
  let pending: readonly ScoringOp[] = [];
  /** What the server refused of everybody's, as last read. */
  let refused: readonly Problem[] = [];

  function show(pack: StoredPack, change: Partial<OpenMatchState>): void {
    const def = SPORTS.get(pack.fixture.sport) ?? null;
    const match = def && project(def, pack, pending, refused);
    const next = { ...state, ...change };
    const others = pending.filter((op) => !next.mine.some((own) => own.opId === op.opId)).length;
    const own = others === 0 ? match : def && project(def, pack, next.mine, refused);
    set({ ...change, pack, def, match, own, others });
    schedule();
  }

  /**
   * Reads the match from the phone, and shows it together with `change`. When it resolves,
   * `state` is what was read last, also when another read began in the meantime. False when
   * that failed; what is shown stays then.
   */
  async function refresh(change: Partial<OpenMatchState> = {}): Promise<boolean> {
    if (!known) return true;
    news = { ...news, ...change };
    latest = read(++reads);
    return latest;
  }

  async function read(turn: number): Promise<boolean> {
    try {
      // The operations before the pack: see `ScoringStore.pending`.
      const all = await store.pending(fixtureId);
      const mine = await store.pending(fixtureId, userId);
      const pack = await store.pack(fixtureId, userId);
      const allProblems = await store.problems(fixtureId);
      const problems = allProblems.filter((p) => p.userId === userId);
      // A later read knows more.
      if (turn !== reads) return latest;
      const change = news;
      news = {};
      if (!pack) {
        set(change);
        return true;
      }
      pending = all;
      refused = allProblems;
      show(pack, { mine, problems, broken: false, ...change });
      return true;
    } catch {
      if (turn !== reads) return latest;
      news = {};
      set({ broken: true });
      return false;
    }
  }

  async function load(): Promise<void> {
    // The failure of a match that is on screen stays there until there is something newer.
    if (!state.pack) set({ failure: null });
    try {
      if (!known) {
        known = (await store.packs(userId)).some((p) => p.fixture.id === fixtureId);
        await refresh();
      }
      void send();
      await scoring.savePack(orgId, fixtureId);
      known = true;
      await refresh({ failure: null });
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      set({
        failure:
          status === null ? 'storage' : status === 403 || status === 404 ? 'forbidden' : 'offline',
      });
    }
  }

  // --- Sending ---------------------------------------------------------------

  let sending: Promise<void> | null = null;
  /** Something changed since the attempt under way began. */
  let again = false;
  let take: readonly MatchPart[] = [];

  /** Waits for the attempt under way, if any, and then makes one that has everything. */
  function send(): Promise<void> {
    again = true;
    clearTimeout(timer);
    sending ??= attempts().finally(() => {
      sending = null;
      schedule();
    });
    return sending;
  }

  async function attempts(): Promise<void> {
    while (again) {
      again = false;
      // Too many requests: `schedule` plans the next one.
      if (take.length === 0 && scoring.pause() > 0) return;
      // For this attempt only: if its answer is lost, someone else may have it by then.
      const options = take.length > 0 ? { take } : {};
      take = [];
      if (state.mine.length === 0) return;
      try {
        const outcome = await scoring.sync(fixtureId, options);
        let change: Partial<OpenMatchState> = {};
        if (outcome === 'offline') set({ unanswered: state.unanswered + 1, blocked: null });
        else if (outcome === 'synced' || outcome === 'held') {
          // The answer had the latest state too.
          set({ unanswered: 0, blocked: null, taken: [], failure: null });
        } else if (typeof outcome === 'string') set({ unanswered: 0, blocked: outcome });
        else {
          const { taken, forbidden } = outcome;
          const isTaken = taken.some((part) => part !== 'clock');
          const blocked = forbidden.length > 0 && !isTaken ? 'forbidden' : null;
          // Together with the state, which has the name of who took it.
          change = { unanswered: 0, blocked, taken, failure: null };
        }
        await refresh(change);
      } catch {
        set({ broken: true });
      }
    }
  }

  /** The next attempt, while something waits and somebody looks. */
  function schedule(): void {
    clearTimeout(timer);
    if (sending || !foreground || listeners.size === 0 || state.mine.length === 0) return;
    const pause = scoring.pause();
    // The server does not take them from this phone. Only a change can help: an action,
    // "Take over", the connection, coming back to the app. Without an answer to the last
    // attempt that may be out of date, and during a pause something may be new.
    const refused = holderOf(state) !== null || state.blocked === 'forbidden';
    if (refused && state.unanswered === 0 && pause === 0) return;
    const wait = heldBy(state) === null ? RETRY_MS : HELD_MS;
    timer = setTimeout(() => void send(), Math.max(wait, pause));
  }

  // --- Actions -----------------------------------------------------------------

  /** The operations, with a new finish when they change a match that has its result. */
  function complete(ops: NewOp[]): NewOp[] {
    const { pack, def, match, own } = state;
    if (!pack || !def || !match || !own) return ops;
    const finishes = ops.some((op) => op.kind === 'finish');
    const changes = ops.some(({ kind }) => ['event', 'void', 'lineup'].includes(kind));
    if (!finishes && !(changes && isFinished(match))) return ops;
    if (!mayScore(orgId)) throw new CannotFinish('orgs.forbidden');
    const at = Date.now();
    const drafts = ops.map((op, i) => ({ at, ...op, opId: `draft${i}` }) as ScoringOp);
    // Once there is a result, only what the server will have counts for the next one.
    const [now, before] = isFinished(match) ? [own, state.mine] : [match, pending];
    const { problem } = project(def, pack, [...before, ...drafts], refused);
    if (problem === null) return finishes ? ops : [...ops, { kind: 'finish' }];
    // With two mistakes the first correction cannot be enough. Its finish follows with the last.
    if (!finishes && now.problem !== null) return ops;
    throw new CannotFinish(problem);
  }

  /** A new finish takes the place of those that the server refused. */
  async function forgetFinishes(): Promise<void> {
    try {
      for (const { opId, op } of state.problems) {
        if (op.kind === 'finish') await store.dismissProblem(opId);
      }
    } catch {
      set({ broken: true });
    }
  }

  async function save(given: NewOp[], undone: LocalEvent | null): Promise<ScoringOp[]> {
    const ops = complete(given);
    let added: ScoringOp[];
    try {
      added = await store.addAll(userId, fixtureId, ops);
    } catch (err) {
      set({ unsaved: true });
      throw err;
    }
    if (ops.some((op) => op.kind === 'finish')) await forgetFinishes();
    const change = { unsaved: false, undone };
    if (!(await refresh(change)) && state.pack) {
      // It is saved. If the scorer did not see it, they would log it again.
      pending = [...pending, ...added];
      show(state.pack, { mine: [...state.mine, ...added], ...change });
    }
    // Not every phone has it, and nothing depends on it.
    impactAsync(ImpactFeedbackStyle.Light).catch(() => {});
    // The match may have been closed meanwhile, and then nothing here would try again.
    if (listeners.size === 0) deps.onLate();
    else void send();
    return added;
  }

  async function correct(
    event: Pick<LocalEvent, 'opId' | 'eventId'>,
    change: Correction | null,
  ): Promise<boolean> {
    // The phone may have learned more since the screen was drawn.
    await refresh();
    const { pack, match } = state;
    const current = match && findEvent(match, event);
    if (!pack || !current) return false;
    await save(correctionOf(pack, current, change), null);
    return true;
  }

  let undoing: Promise<unknown> = Promise.resolve();
  function undo(): Promise<void> {
    const done = undoing.then(async () => {
      const { pack, match, mine } = state;
      const last = match && lastAction(match, mine);
      if (!pack || !last) return;
      await save(correctionOf(pack, last, null), last);
    });
    undoing = done.catch(() => {});
    return done;
  }

  // --- Life ----------------------------------------------------------------------

  function start(): void {
    foreground = AppState.currentState !== 'background';
    const subscription = AppState.addEventListener('change', (status) => {
      // `inactive` is a call or the notifications in front of the app: it is still in use.
      if (status === 'background') {
        foreground = false;
        clearTimeout(timer);
      } else if (status === 'active' && !foreground) {
        foreground = true;
        void load();
      }
    });
    stopListening = () => subscription.remove();
    deps.onStart(self);
    void load();
  }
  function stop(): void {
    clearTimeout(timer);
    stopListening();
    deps.onStop();
  }

  const self: OpenMatch = {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    state: () => state,
    load,
    act: (...ops) => save(ops, null),
    correct,
    undo,
    take() {
      take = state.taken;
      return send();
    },
    async dismiss(opId) {
      try {
        await store.dismissProblem(opId);
        await refresh();
      } catch {
        set({ broken: true });
      }
    },
    online() {
      set({ unanswered: 0 });
      void load();
    },
  };
  return self;
}

/** Gives every screen of a match the same `OpenMatch`, so that only one sends it. */
export interface OpenMatches {
  get(userId: string, orgId: string, fixtureId: string): OpenMatch;
  /** Whether it is on screen, or below what is. Then it sends its own actions. */
  isOpen(userId: string, fixtureId: string): boolean;
  /** Tells when a match that is not open may have something to send. */
  onLeft(listener: () => void): () => void;
}

export function createOpenMatches(deps: {
  store: ScoringStore;
  scoring: ScoringSync;
  /** Whether the signed-in user may finish matches of this organisation. */
  mayScore: (orgId: string) => boolean;
}): OpenMatches {
  const open = new Map<string, OpenMatch>();
  const leaving = new Set<() => void>();
  const tellLeft = () => leaving.forEach((tell) => tell());
  const keyOf = (...ids: string[]) => JSON.stringify(ids);
  /** User and match of those in `open`. */
  const active = new Set<string>();
  return {
    get(userId, orgId, fixtureId) {
      const key = keyOf(userId, orgId, fixtureId);
      return (
        open.get(key) ??
        createOpenMatch({
          ...deps,
          userId,
          orgId,
          fixtureId,
          onStart: (match) => {
            open.set(key, match);
            active.add(keyOf(userId, fixtureId));
          },
          onStop: () => {
            open.delete(key);
            active.delete(keyOf(userId, fixtureId));
            tellLeft();
          },
          onLate: () => {
            // It may be open again, and has read the phone before this was saved.
            const now = open.get(key);
            if (now) void now.load();
            else tellLeft();
          },
        })
      );
    },
    isOpen: (userId, fixtureId) => active.has(keyOf(userId, fixtureId)),
    onLeft(listener) {
      leaving.add(listener);
      return () => leaving.delete(listener);
    },
  };
}
