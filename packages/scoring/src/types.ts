import type {
  FixtureStatus,
  LineupEntryInput,
  MatchFlag,
  MatchPart,
  ScoringOp,
  ScoringPack,
  ScoringState,
  SideKey,
  SyncOpResult,
} from '@ss/sdk';
import type { MatchSummary, onField } from '@ss/sport-engine';

type WithoutId<Op> = Op extends unknown ? Omit<Op, 'opId' | 'at'> : never;

/**
 * Something the scorer does. The store adds its `opId`, and its `at` unless it is given: the
 * phone's time when the scorer began it, for what takes more than one tap.
 */
export type NewOp = WithoutId<ScoringOp> & { at?: number };

export type SqlValue = string | number | null;

/** The part of expo-sqlite's async database that the store uses. */
export interface SqlDb {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: SqlValue[]): Promise<unknown>;
  getFirstAsync<T>(source: string, params: SqlValue[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: SqlValue[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

/**
 * A pack as the phone keeps it, with the latest state the server gave. The squads and the sides
 * are those of the user it was read for.
 */
export interface StoredPack extends ScoringPack {
  orgId: string;
  /**
   * How far the server's clock is ahead of the phone's, as far as the store knows now. It
   * turns the server's times into the phone's, so that a phone whose clock is wrong still
   * shows the right match clock.
   */
  serverAheadMs: number;
}

/**
 * When a request was made and when its answer arrived, by the phone's clock (the store's
 * `now`). Take the first right before the call and the second right after it:
 *
 *   const sentAt = Date.now();
 *   const pack = await api.scoring.pack(orgId, fixtureId);
 *   await store.savePack(userId, orgId, pack, { sentAt, receivedAt: Date.now() });
 *
 * The server's `serverNow` lies between the two, which is how the store learns the
 * difference between the clocks. An answer that is handled late does no harm.
 */
export interface RequestTimes {
  sentAt: number;
  receivedAt: number;
}

/** An operation that the server refused for good, for the scorer to see. */
export interface Problem {
  opId: string;
  userId: string;
  orgId: string;
  fixtureId: string;
  op: ScoringOp;
  /** Why: an i18n key. */
  error: string;
  /** The phone's time. */
  rejectedAt: number;
}

export interface ScoringStore {
  /** Keeps the match for this user. Pending operations stay, and so does a newer state. */
  savePack(userId: string, orgId: string, pack: ScoringPack, times: RequestTimes): Promise<void>;
  /**
   * The match, with what this user may record of it. Of a user whose rights the phone never
   * heard: both sides, as the server decides.
   */
  pack(fixtureId: string, userId: string): Promise<StoredPack | null>;
  /** The matches kept for this user, by kick-off. */
  packs(userId: string): Promise<StoredPack[]>;
  /** Resolves once the operation is safe in the database. The match must have been saved. */
  add(userId: string, fixtureId: string, op: NewOp): Promise<ScoringOp>;
  /** `add` for operations that belong together: all of them are saved, in order, or none. */
  addAll(userId: string, fixtureId: string, ops: readonly NewOp[]): Promise<ScoringOp[]>;
  /**
   * What the server has not answered yet, in order: everybody's, which is what `project`
   * needs, or one user's, which is what may be sent as that user.
   *
   * To show a match, read this before `pack`: an operation that is settled in between is then
   * in both, which `project` handles. The other way round it would be in neither for a moment.
   */
  pending(fixtureId: string, userId?: string): Promise<ScoringOp[]>;
  /**
   * Takes in the server's answer, all of it or nothing: answered operations leave the queue,
   * rejected ones become problems, an accepted finish takes the place of those refused before
   * it, and the state is kept unless a newer one is there already. Operations that are held,
   * that another phone or a missing right stands in the way of, or that have an outcome that
   * this version does not know, stay. Only what a phone that does not run the clock (any more)
   * did to the clock and the end of the match goes, as another phone decides them.
   * `state` is null when the server refused the request itself and gave none.
   */
  settle(
    fixtureId: string,
    results: readonly SyncOpResult[],
    state: ScoringState | null,
    times: RequestTimes,
  ): Promise<void>;
  problems(fixtureId: string): Promise<Problem[]>;
  dismissProblem(opId: string): Promise<void>;
  unsentCount(userId: string): Promise<number>;
  /**
   * Deletes all that this user logged and the server has not answered, in every match. Only
   * for a scorer who confirmed it: it cannot be undone. Problems stay.
   *
   * A request that is under way is not stopped. What it carries may still count on the
   * server, and then shows in the state it answers with; its rejections are dropped.
   */
  discardUnsent(userId: string): Promise<void>;
  /**
   * The same for one side of one match: the user's actions and lineups for it, and what is
   * about them.
   */
  discardSide(userId: string, fixtureId: string, side: SideKey): Promise<void>;
  /** The same for the names that the user typed as sign-offs of one match. */
  discardSignOffs(userId: string, fixtureId: string): Promise<void>;
  /** The same for all of one match, the clock and its end included. */
  discardMatch(userId: string, fixtureId: string): Promise<void>;
  /** The sides that the user chose to record in this match. Null: they have not chosen. */
  sides(userId: string, fixtureId: string): Promise<SideKey[] | null>;
  setSides(userId: string, fixtureId: string, sides: readonly SideKey[]): Promise<void>;
  /** The clock that this phone keeps for itself while it has not heard of the match's own. */
  localClock(fixtureId: string): Promise<ClockState | null>;
  setLocalClock(fixtureId: string, clock: ClockState | null): Promise<void>;
  /**
   * Forgets this user's matches that nothing has touched for longer than this, except those
   * with an unsent operation or a problem of any user. Null: the matches of every user.
   */
  purge(userId: string | null, olderThanDays: number): Promise<void>;
}

export interface ClockState {
  /** 0 until the match starts. */
  period: number;
  running: boolean;
  periodEnded: boolean;
  /** Time played in the period up to `anchorAt`; a running clock adds the time since then. */
  elapsedMs: number;
  /** In the phone's own time. */
  anchorAt: number;
}

/** What `project` must know of this phone to tell what the server would take from it. */
export interface ThisPhone {
  deviceId: string;
  /** What its user chose to record: `store.sides`. */
  sides: readonly SideKey[] | null;
  /** `store.localClock`. */
  localClock: ClockState | null;
  /** What its user has waiting: `store.pending(fixtureId, userId)`. The rest is of others. */
  own: readonly ScoringOp[];
}

export interface LocalEvent {
  /** The id a phone gave it; null for one logged on the web. */
  opId: string | null;
  /** The server's id; null until the phone knows it. */
  eventId: string | null;
  /** The order of logging, which need not be that of the match. */
  seq: number;
  type: string;
  side: SideKey;
  playerId: string | null;
  secondaryPlayerId: string | null;
  /** The new position, for an action that changes it. */
  position: string | null;
  period: number;
  clockMs: number;
  /** `{ minute: 45, added: 3 }` reads 45+3. */
  minute: number;
  added: number;
  /** False while the server has not said that it has it. */
  sent: boolean;
  /** This phone records its side now. */
  mine: boolean;
}

/** One team disagrees with the other: see `MatchFlag`. */
export interface LocalFlag extends Pick<
  MatchFlag,
  'opId' | 'bySide' | 'missing' | 'note' | 'outcome' | 'decidedBy'
> {
  /** The server's id; null until the phone knows it. */
  flagId: string | null;
  /** The entry that is wrong, by both ids of a `LocalEvent`; null when one is `missing`. */
  about: Pick<LocalEvent, 'opId' | 'eventId'> | null;
  /** False while the server has not said that it has it. */
  sent: boolean;
}

/** What both teams sign, and how far that is. */
export interface LocalRecord {
  /** The server's. Null while something that waits here changes the match, or nothing is to sign. */
  hash: ScoringState['recordHash'];
  /** `confirmed` and `league` only as the server said, and only while nothing here changes that. */
  verification: ScoringState['verification'];
  /** The result is not yet the one that the entries make. */
  stale: boolean;
  /** Why the entries make no valid result: an i18n key. */
  problem: string | null;
}

/** The match as the scorer should see it. */
export interface LocalMatch {
  status: FixtureStatus;
  clock: ClockState;
  /** The result an admin typed, if there is one; otherwise what the events make. */
  score: { home: number; away: number };
  /**
   * The score of the official result, once everything passed to `project` has arrived; null
   * while there is none. It differs from `score` when actions came after the finish of a match
   * that one phone recorded, or when the entries make no valid result.
   */
  official: ScoringState['officialScore'];
  lineups: { home: LineupEntryInput[]; away: LineupEntryInput[] };
  onField: ReturnType<typeof onField>;
  /** Without voided events, by period, clock and order of logging. */
  timeline: LocalEvent[];
  /** Of a match that finished from its events, corrections since then included. */
  summary: MatchSummary | null;
  /** The i18n key of what would stop a finish now; null when nothing would. */
  problem: string | null;
  /** `signedAt` is in the server's time. */
  signOffs: ScoringState['signOffs'];
  /** Someone records a side for its team, or covers for it. */
  twoTeam: boolean;
  /** The sides that have entered everything, as far as they said so. */
  done: SideKey[];
  record: LocalRecord;
  /** Settled ones included, in the order in which they arrived. */
  flags: LocalFlag[];
  /**
   * The side that this phone may disagree for. Null when it records both or none, or when the
   * match is not one of two teams.
   */
  flagsFor: SideKey | null;
  /** Which phone records which side, and which one runs the clock, as the server last said. */
  seats: ScoringState['seats'];
  clockPhone: ScoringState['clockPhone'];
}

/**
 * - `synced`: nothing of this user's waits any more. Some of it may have become problems.
 * - `held`: the rest waits until an admin reinstates the match, or until another user of this
 *   phone has sent what it is about. Try again later, but calmly.
 * - `notAllowed`: typed sign-offs are left, which the user may not give (any more). They are
 *   kept, but trying again helps only once the user has the right to it. Something else may be
 *   held as well.
 * - `offline`: no usable answer; try again later.
 * - `signedOut`: the user must sign in again.
 * - `forbidden`: the user has no access to the match (any more).
 * - `{ taken, forbidden }`: another phone has the parts in `taken`, and the user may not act for
 *   the sides in `forbidden`. Actions for these sides are kept; what the user did to a clock
 *   that another phone runs is not, so that nothing need be waiting. All else was sent, but for typed
 *   sign-offs that the user may not give: `signOffs` is there when some are left.
 *
 * Everything else but `synced` keeps what was not answered.
 */
export type SyncOutcome =
  | 'synced'
  | 'held'
  | 'notAllowed'
  | 'offline'
  | 'signedOut'
  | 'forbidden'
  | { taken: MatchPart[]; forbidden: SideKey[]; signOffs?: 'notAllowed' };
