import {
  isHeld,
  project,
  type ClockState,
  type LocalEvent,
  type LocalMatch,
  type NewOp,
  type Problem,
  type ScoringStore,
  type StoredPack,
  type ThisPhone,
} from '@ss/scoring';
import { ApiError, type MatchPart, type ScoringOp } from '@ss/sdk';
import type { SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import { impactAsync, ImpactFeedbackStyle } from 'expo-haptics';
import { AppState } from 'react-native';
import { createFollower } from './follow';
import { createParts, mayFinish, type Parts } from './parts';
import {
  CannotFinish,
  correctionOf,
  findEvent,
  isFinished,
  SIDES,
  type Correction,
  type Side,
} from './rules';
import { seatOf, standpointOf, strandedOf, type Stranded } from './seating';
import { createSigning, type Signing } from './signing';
import type { ScoringSync } from './sync';

/** How often sending is tried while something waits. */
export const RETRY_MS = 15_000;
/** The same while the server waits for an admin: that may take days, or a minute. */
export const HELD_MS = 60_000;
/** What the server said so recently about the user's rights still holds. */
const FRESH_MS = 10_000;

export interface OpenMatchState {
  /** Null until the match was read or received. `mySides`: without those that were refused. */
  pack: StoredPack | null;
  /** Null for a sport that this version of the app does not have. */
  def: SportDefinition | null;
  match: LocalMatch | null;
  /** The same without what others have unsent on this phone: what the server will have. */
  own: LocalMatch | null;
  /** This phone in the match; its `sides` are what it records, or null while nobody chose. */
  phone: ThisPhone | null;
  /** What the user chose to record, as it is saved. */
  chosen: readonly Side[] | null;
  /** The clock that only this phone has, whether it is shown or not. */
  localClock: ClockState | null;
  /** The scorer asked for the clock while nobody had it, and the page with it is still open. */
  clockWanted: boolean;
  /** Something that they did to the clock was dropped, and they were not told yet. */
  clockLost: boolean;
  /** The unsent operations of the signed-in user. */
  mine: readonly ScoringOp[];
  /** Those of them that do not count, because of who records the side or may sign. */
  stranded: readonly Stranded[];
  /** When the server last said how the match stands, by the phone's clock. */
  heardAt: number;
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
  /** The server said that the user may give no typed sign-off. */
  signOffsRefused: boolean;
  /** The sides for which the server refused something since the match was fetched. */
  forbidden: readonly Side[];
  /** What the last undo took away, until the next action. */
  undone: LocalEvent | null;
}

const NOTHING: OpenMatchState = {
  pack: null,
  def: null,
  match: null,
  own: null,
  phone: null,
  chosen: null,
  localClock: null,
  clockWanted: false,
  clockLost: false,
  mine: [],
  stranded: [],
  heardAt: 0,
  others: 0,
  problems: [],
  failure: null,
  broken: false,
  unsaved: false,
  unanswered: 0,
  blocked: null,
  signOffsRefused: false,
  forbidden: [],
  undone: null,
};

/**
 * One match that is open on the phone: what it looks like, and the only thing that saves and
 * sends its actions. It works while somebody subscribes to it, and sends nothing by itself
 * while the app is in the background.
 */
export interface OpenMatch extends Parts, Signing {
  subscribe(listener: () => void): () => void;
  state(): OpenMatchState;
  /** Fetches the match again. */
  load(): Promise<void>;
  /**
   * Saves operations that belong together, all or none, then shows them, then sends. Resolves
   * with them as they were saved. Rejects when the phone could not save them; `unsaved` says
   * so too.
   *
   * What changes a finished match that one phone recorded brings a new finish with it, as the
   * official result follows only then. Rejects with `CannotFinish`, and saves nothing, when that
   * is not possible. The result of two teams follows their entries by itself.
   */
  act(...ops: NewOp[]): Promise<readonly ScoringOp[]>;
  /**
   * Changes an event that was logged, or with null removes it. False, and nothing is saved,
   * when the event was voided meanwhile, as logging it again would bring it back, or when
   * another phone records its team. Rejects as `act` does.
   */
  correct(event: Pick<LocalEvent, 'opId' | 'eventId'>, change: Correction | null): Promise<boolean>;
  /** Voids the action logged last. Two calls void two. Rejects as `act` does. */
  undo(): Promise<void>;
  /**
   * The page with the buttons is open, until the returned function is called: the sides that
   * this phone records and nobody has are got now, so that others see who records them.
   */
  record(): () => void;
  dismiss(opId: string): Promise<void>;
  /** Whether the phone has a connection. */
  connection(online: boolean): void;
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

/** The server lets the user do nothing in this match (any more). */
export const isDenied = ({ failure, blocked }: Pick<OpenMatchState, 'failure' | 'blocked'>) =>
  failure === 'forbidden' || blocked === 'forbidden';

/** The unsent operations that the server would take now, or drop. */
export const countsOf = ({ mine, stranded }: Pick<OpenMatchState, 'mine' | 'stranded'>) => {
  const without = new Set(stranded.flatMap(({ opIds }) => opIds));
  return mine.filter(({ opId }) => !without.has(opId));
};

/** What Undo would take away: the latest of what this phone records and this user can void. */
export function lastAction(match: LocalMatch, mine: readonly ScoringOp[]): LocalEvent | null {
  return match.timeline
    .filter((e) => e.mine && isOurs(e, mine))
    .reduce<LocalEvent | null>((last, e) => (last && last.seq > e.seq ? last : e), null);
}

/** Whether the match has come as far as the clock that this phone kept for itself, or is over. */
const hasCaughtUp = ({ state }: StoredPack, local: ClockState): boolean =>
  (state.period ?? 0) >= local.period || (state.status !== 'SCHEDULED' && state.status !== 'LIVE');

/** Whether the signed-in user can void it. */
export const isOurs = (event: LocalEvent, mine: readonly ScoringOp[]): boolean =>
  event.sent || mine.some((op) => op.opId === event.opId);

function createOpenMatch(deps: {
  store: ScoringStore;
  scoring: ScoringSync;
  userId: string;
  orgId: string;
  fixtureId: string;
  onStart: (match: OpenMatch) => void;
  onStop: () => void;
  /** Something was saved when nobody had the match open any more. */
  onLate: () => void;
}): OpenMatch {
  const { store, scoring, userId, orgId, fixtureId } = deps;
  const { deviceId } = scoring;
  const listeners = new Set<() => void>();
  let state = NOTHING;
  const set = (change: Partial<OpenMatchState>): void => {
    state = { ...state, ...change };
    for (const tell of listeners) tell();
  };

  let foreground = true;
  let connected = true;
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

  function show(stored: StoredPack, change: Partial<OpenMatchState>): void {
    const def = SPORTS.get(stored.fixture.sport) ?? null;
    const next = { ...state, ...change };
    const denied = isDenied(next);
    const { pack, phone } = standpointOf(stored, { ...next, deviceId, own: next.mine, denied });
    const theirs = pending.filter((op) => !next.mine.some((own) => own.opId === op.opId));
    const known = [...pending, ...refused.map(({ op }) => op)];
    const stranded = strandedOf({ pack, phone }, known, next.signOffsRefused);
    // A name that the server does not take must not look signed.
    const unsigned = stranded.find(({ of }) => of === 'signOffs')?.opIds ?? [];
    const counts = (op: ScoringOp) => !unsigned.includes(op.opId);
    // Nothing of a user who may do nothing counts, not even the clock.
    const mine = denied ? [] : next.mine.filter(counts);
    const all = denied ? theirs : pending.filter(counts);
    const match = def && project(def, pack, all, refused, phone);
    const own = theirs.length === 0 ? match : def && project(def, pack, mine, refused, phone);
    /** When this state was given. */
    const givenAt = Date.parse(pack.state.serverNow) - pack.serverAheadMs;
    const heardAt = Math.max(next.heardAt, givenAt);
    // Another phone has it now, so asking for it is over.
    const clockWanted = next.clockWanted && recording > 0 && pack.state.clockPhone === null;
    if (pack.state.revision !== state.pack?.state.revision) follower.changed();
    set({
      ...change,
      ...{ pack, def, match, own, phone, stranded, heardAt, clockWanted },
      others: theirs.length,
    });
    schedule();
    completeSquads(pack);
  }

  /** The sides that this phone covers, as last shown. */
  const covered = new Set<Side>();
  /** Players whom the match names and the squads do not: each is asked for once. */
  const nameless = new Set<string>();
  /**
   * The server gives the squad of another team only to who covers for it, and otherwise only the
   * players whom the match names. News of the match has no names: fetches it when some are new.
   */
  function completeSquads({ state: { seats, lineups, events }, squads }: StoredPack): void {
    let isNew = false;
    const learn = <T>(known: Set<T>, one: T): void => {
      if (known.has(one)) return;
      known.add(one);
      isNew = true;
    };
    for (const { side, kind, deviceId: by } of seats) {
      if (kind !== 'covering' || by !== deviceId) covered.delete(side);
      else learn(covered, side);
    }
    const named = new Set(SIDES.flatMap((side) => squads[side].map((p) => p.playerId)));
    const inMatch = [
      ...SIDES.flatMap((side) => lineups[side].map((p) => p.playerId)),
      ...events.flatMap((e) => (e.voided ? [] : [e.playerId, e.secondaryPlayerId])),
    ];
    for (const id of inMatch) if (id && !named.has(id)) learn(nameless, id);
    if (!isNew) return;
    needs += 1;
    // Before the first one, `load` is under way. If that began too early, `follow` sees to it.
    if (packs > 0) void fetchPack();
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
      const chosen = await store.sides(userId, fixtureId);
      let localClock = await store.localClock(fixtureId);
      if (localClock && pack && hasCaughtUp(pack, localClock)) {
        await store.setLocalClock(fixtureId, null);
        localClock = null;
      }
      const clockLost = scoring.clockLost.has(fixtureId);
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
      show(pack, { mine, problems, chosen, localClock, clockLost, broken: false, ...change });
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
      await savePack();
      // While something waits, the answer to that says it.
      const allowed = state.mine.length > 0 ? {} : { blocked: null };
      await refresh({ failure: null, forbidden: [], ...allowed, heardAt: Date.now() });
      join();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      const failure =
        status === null ? 'storage' : status === 403 || status === 404 ? 'forbidden' : 'offline';
      if (known) await refresh({ failure });
      else set({ failure });
    }
    follower.plan();
  }

  /** How often the match was fetched, and when last. */
  let packs = 0;
  let packedAt = 0;
  /** How often something made it necessary to fetch it again, and up to which of them it was. */
  let needs = 0;
  let served = 0;
  let fetching = 0;
  async function savePack(): Promise<void> {
    const serves = needs;
    fetching += 1;
    try {
      await scoring.savePack(orgId, fixtureId);
    } finally {
      fetching -= 1;
    }
    served = Math.max(served, serves);
    known = true;
    packs += 1;
    packedAt = Date.now();
  }
  /**
   * The match again, because something in it depends on who asks (`needs`). Nothing stops without
   * it: `follow` tries again.
   */
  async function fetchPack(): Promise<void> {
    try {
      await savePack();
      await refresh({ heardAt: Date.now() });
    } catch (err) {
      // It is not theirs to see, and asking again would not change that.
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) served = needs;
    }
  }

  // --- Sending ---------------------------------------------------------------

  let sending: Promise<void> | null = null;
  /** Something changed since the attempt under way began. */
  let again = false;
  let take: readonly MatchPart[] = [];
  let joining: readonly Side[] = [];
  /** The server answered the last attempt that was to take something. */
  let answered = false;
  /** Pages with the buttons that are open. */
  let recording = 0;
  /** Free sides were to be got, and no answer came. */
  let unjoined = false;

  /** Waits for the attempt under way, if any, and then makes one that has everything. */
  function send(): Promise<void> {
    again = true;
    unschedule();
    sending ??= attempts().finally(() => {
      sending = null;
      schedule();
      follower.plan();
    });
    return sending;
  }

  async function attempts(): Promise<void> {
    while (again) {
      again = false;
      // Too many requests: `schedule` plans the next one.
      if (take.length === 0 && scoring.pause() > 0) return;
      // For this attempt only: if its answer is lost, someone else may have it by then.
      const options = {
        ...(take.length > 0 ? { take } : {}),
        ...(joining.length > 0 ? { join: joining } : {}),
      };
      const asks = take.length + joining.length > 0;
      take = [];
      joining = [];
      if (state.mine.length === 0 && !asks) return;
      try {
        const outcome = await scoring.sync(fixtureId, options);
        if (options.take) answered = outcome !== 'offline' && outcome !== 'signedOut';
        let change: Partial<OpenMatchState>;
        let forbidden: readonly Side[] = [];
        let notAllowed = false;
        if (outcome === 'offline') {
          if (options.join) unjoined = true;
          change = { unanswered: state.unanswered + 1, blocked: null };
        } else if (outcome === 'signedOut' || outcome === 'forbidden') {
          change = { unanswered: 0, blocked: outcome };
        } else {
          if (typeof outcome === 'object') forbidden = outcome.forbidden;
          // The answer had the latest state too, with the names of who took what.
          const heardAt = Date.now();
          change = { unanswered: 0, blocked: null, failure: null, forbidden, heardAt };
          // Something else may wait as well.
          notAllowed =
            outcome === 'notAllowed' ||
            (typeof outcome === 'object' && outcome.signOffs === 'notAllowed');
          if (outcome === 'synced') change.signOffsRefused = false;
          if (notAllowed) change.signOffsRefused = true;
        }
        await refresh(change);
        // Only a fetched match says what the user may still record.
        if (forbidden.length === 0 && !notAllowed) continue;
        needs += 1;
        void fetchPack();
      } catch {
        set({ broken: true });
      }
    }
  }

  /** When the timer goes off. */
  let dueAt = Infinity;
  function unschedule(): void {
    clearTimeout(timer);
    dueAt = Infinity;
  }
  /** The next attempt, while something waits and somebody looks. News does not put it off. */
  function schedule(): void {
    const planned = dueAt;
    unschedule();
    if (sending || !foreground || listeners.size === 0) return;
    if (state.mine.length + joining.length === 0) return;
    const pause = scoring.pause();
    // The server does not take them from this phone. Only a change can help: an action,
    // "Take back", the connection, coming back to the app, or news of who records the side.
    // Without an answer to the last attempt that may be out of date, and during a pause
    // something may be new.
    const refused = countsOf(state).length === 0 || state.blocked === 'forbidden';
    if (refused && state.unanswered === 0 && pause === 0) return;
    const wait = heldBy(state) === null ? RETRY_MS : HELD_MS;
    dueAt = Math.min(Date.now() + Math.max(wait, pause), Math.max(planned, Date.now()));
    timer = setTimeout(() => void send(), dueAt - Date.now());
  }

  /** Gets the free sides that this phone records. Right after the match was fetched only. */
  function join(): void {
    const { pack, phone } = state;
    if (recording === 0 || !pack || !phone?.sides || isDenied(state)) return;
    if (pack.state.status !== 'SCHEDULED' && pack.state.status !== 'LIVE') return;
    const free = phone.sides.filter((side) => !seatOf(pack, side));
    if (free.length === 0) return;
    joining = free;
    void send();
  }

  // --- Following the other phone -------------------------------------------------

  const follower = createFollower({
    may: () =>
      foreground &&
      connected &&
      listeners.size > 0 &&
      sending === null &&
      state.pack !== null &&
      !isDenied(state),
    calm: () => {
      const { status, twoTeam, verification } = state.pack?.state ?? {};
      if (status === 'SCHEDULED' || status === 'LIVE') return false;
      // Two teams still settle, enter and sign.
      return !(status === 'COMPLETED' && twoTeam && verification === 'provisional');
    },
    pause: scoring.pause,
    ask: follow,
  });

  async function follow(): Promise<void> {
    if (!state.pack) return;
    const answer = await scoring.follow(orgId, fixtureId, state.pack.state.revision);
    if (listeners.size === 0 || answer === 'unanswered') return;
    if (answer === 'forbidden') {
      await refresh({ failure: 'forbidden' });
      return;
    }
    await refresh({ heardAt: Date.now() });
    // The server is there again: what was not fetched or got without it can be now.
    if (state.failure === 'offline' || unjoined) {
      unjoined = false;
      void load();
    } else if (served < needs && fetching === 0) void fetchPack();
  }

  // --- Actions -----------------------------------------------------------------

  /** The operations, with a new finish when they change a match that has its result. */
  function complete(ops: NewOp[]): NewOp[] {
    const { pack, def, match, own, phone } = state;
    if (!pack || !def || !match || !own || !phone) return ops;
    const finishes = ops.some((op) => op.kind === 'finish');
    const changes = ops.some(({ kind }) => ['event', 'void', 'lineup'].includes(kind));
    if (!finishes && !(changes && isFinished(match))) return ops;
    if (!mayFinish(state, deviceId)) return ops;
    const at = Date.now();
    const drafts = ops.map((op, i) => ({ at, ...op, opId: `draft${i}` }) as ScoringOp);
    // Once there is a result, only what the server will have counts for the next one.
    const [now, before] = isFinished(match) ? [own, state.mine] : [match, pending];
    const { problem, twoTeam } = project(def, pack, [...before, ...drafts], refused, {
      ...phone,
      own: [...state.mine, ...drafts],
    });
    if (twoTeam && !finishes) return ops;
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
    // Of a team that another phone records now, only that one corrects anything.
    if (!pack || !current?.mine) return false;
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
    connected = true;
    const subscription = AppState.addEventListener('change', (status) => {
      // `inactive` is a call or the notifications in front of the app: it is still in use.
      if (status === 'background') {
        foreground = false;
        unschedule();
        follower.plan();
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
    unschedule();
    follower.plan();
    stopListening();
    deps.onStop();
  }

  const parts = createParts({
    ...{ store, scoring, userId, fixtureId, refresh, load },
    state: () => state,
    async take(asked) {
      take = asked;
      answered = false;
      await send();
      return answered;
    },
    save: (ops) => save(ops, null),
  });

  const self: OpenMatch = {
    ...parts,
    ...createSigning({ userId, scoring, orgId, fixtureId, state: () => state, refresh, load }),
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
    record() {
      recording += 1;
      // What the user may record was just fetched, or is fetched again first.
      if (Date.now() - packedAt < FRESH_MS) join();
      else if (packs > 0) void load();
      return () => {
        recording -= 1;
        if (recording === 0 && state.clockWanted) set({ clockWanted: false });
      };
    },
    async dismiss(opId) {
      try {
        await store.dismissProblem(opId);
        await refresh();
      } catch {
        set({ broken: true });
      }
    },
    connection(online) {
      if (online === connected) return;
      connected = online;
      if (!online) return follower.plan();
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
