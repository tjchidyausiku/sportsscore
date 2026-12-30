import type { LocalEvent, LocalMatch, NewOp, Problem, StoredPack } from '@ss/scoring';
import type { ScoringOp } from '@ss/sdk';
import type { SportDefinition } from '@ss/sport-engine';
import { createContext, useContext } from 'react';
import type { OpenMatch } from './openMatch';
import type { Closure } from './rules';

/** How sending goes. Nothing in it stops the scoring. */
export interface SyncView {
  /** Actions of the signed-in user that are saved only on this phone. */
  waiting: number;
  /** The same of other users of this phone. Only they can send them. */
  others: number;
  /** What the server refused, until it is dismissed. */
  problems: readonly Problem[];
  /**
   * Why what waits is not sent, once that is worth saying: `offline` when the phone has no
   * connection, `unreachable` when it has one and the server still gives no usable answer.
   */
  trouble: 'offline' | 'unreachable' | 'forbidden' | 'signedOut' | null;
  /**
   * An admin called the match off, so that some of what waits is kept until it is reinstated.
   * It is no trouble, and takes the place of "no signal": a signal alone would not help.
   */
  held: 'POSTPONED' | 'CANCELLED' | 'ABANDONED' | null;
  /** Who scores the match on another phone, if someone does. The name may be empty. */
  takenOverBy: string | null;
  /** Only in answer to the scorer's tap. Resolves after one attempt. */
  takeOver(): Promise<void>;
  dismiss(opId: string): Promise<void>;
}

export interface MatchView {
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
