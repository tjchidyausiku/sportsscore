import type { LocalEvent, LocalMatch, NewOp, Problem, StoredPack } from '@ss/scoring';
import type { ScoringOp } from '@ss/sdk';
import type { SportDefinition } from '@ss/sport-engine';
import { createContext, useContext } from 'react';
import type { OpenMatch } from './openMatch';
import type { Parts } from './parts';
import type { Closure, Side } from './rules';

/** How sending goes. Nothing in it stops the scoring. */
export interface SyncView {
  /** The phone has a connection. */
  online: boolean;
  /** Actions of the signed-in user that count and are saved only on this phone. */
  waiting: number;
  /** The same of other users of this phone. Only they can send them. */
  others: number;
  /** What the server refused, until it is dismissed. */
  problems: readonly Problem[];
  /**
   * Why what waits is not sent, once that is worth saying: `offline` when the phone has no
   * connection, `unreachable` when it has one and the server still gives no usable answer.
   */
  trouble: 'offline' | 'unreachable' | 'signedOut' | null;
  /**
   * An admin called the match off, so that some of what waits is kept until it is reinstated.
   * It is no trouble, and takes the place of "no signal": a signal alone would not help.
   */
  held: 'POSTPONED' | 'CANCELLED' | 'ABANDONED' | null;
  dismiss(opId: string): Promise<void>;
}

/** Who records what, seen from this phone. */
export interface SeatView {
  deviceId: string;
  /** The sides that the user records here; null until they chose. */
  sides: readonly Side[] | null;
  /** They chose them, rather than that nothing else was possible. */
  chosen: boolean;
  /** Whether something can be logged and corrected here for the side now. */
  records(side: Side): boolean;
  /** Whether its lineup can be changed here. That needs the right to it, and no more. */
  setsLineup(side: Side): boolean;
  /** The buttons of the clock are on this phone. */
  clock: boolean;
  /** Who runs it on another phone. The name may be empty. */
  clockHolder: string | null;
  /** The clock on screen is only on this phone. */
  alone: boolean;
  /** Something that the user did to the clock does not count, and they were not told yet. */
  clockLost: boolean;
  /**
   * The user's unsent entries for a side that do not count, because of who records it, or the
   * typed sign-offs that they may not give.
   */
  strandedOf(what: Side | 'signOffs'): number;
  /** Whether another phone records the team of this action now, so that it cannot be changed. */
  isTheirs(event: Pick<LocalEvent, 'opId' | 'eventId'>): boolean;
  /** The server lets the user do nothing in this match any more. */
  denied: boolean;
  /** When the server last said how the match stands, by the phone's clock. */
  heardAt: number;
}

export interface MatchView extends Parts, Pick<OpenMatch, 'record' | 'sign' | 'refereeSign'> {
  /** The signed-in user. */
  userId: string;
  match: LocalMatch;
  /** The same without what others have unsent on this phone: what the server will have. */
  own: LocalMatch;
  pack: StoredPack;
  def: SportDefinition;
  /** Why the match takes less than everything; null when it is open. */
  closure: Closure;
  /**
   * Saves operations that belong together, all or none. They are on screen when it resolves
   * with them. Rejects when the phone could not save them; `unsaved` says so too.
   */
  act(...ops: NewOp[]): Promise<readonly ScoringOp[]>;
  /**
   * Changes an event that was logged, or with null removes it. False, and nothing is saved,
   * when it was voided meanwhile. Rejects as `act` does.
   */
  correct: OpenMatch['correct'];
  /** Voids `last`. Rejects as `act` does. */
  undo(): Promise<void>;
  /** What `undo` would take away now. */
  last: LocalEvent | null;
  /** What the last undo took away, until the next action. */
  undone: LocalEvent | null;
  /** The last action could not be saved: it is not in the match. */
  unsaved: boolean;
  /** Something else could not be read or saved. */
  broken: boolean;
  /** The signed-in user's unsent operations. */
  mine: readonly ScoringOp[];
  sync: SyncView;
  seat: SeatView;
  /** Why the server did not give its latest state; null when it did. */
  old: 'offline' | 'forbidden' | null;
  /** Asks the server for the match again. */
  reload(): void;
}

export const MatchContext = createContext<MatchView | null>(null);

/** The match that a `MatchGate` around the screen has opened. */
export function useMatch(fixtureId: string): MatchView {
  const view = useContext(MatchContext);
  if (view?.pack.fixture.id !== fixtureId) {
    throw new Error(`useMatch: no MatchGate has opened match ${fixtureId}`);
  }
  return view;
}
