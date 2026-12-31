import { AppState } from 'react-native';
import type { Session } from '@/session/session';
import { HELD_MS, RETRY_MS, type OpenMatches } from './openMatch';
import { spread, type ScoringSync } from './sync';

/** The longest pause between two attempts. */
const MAX_PAUSE_MS = 60_000;

/**
 * Sends what waits on this phone while the app is in front, whatever page is on screen. An open
 * match sends its own (see `openMatch.ts`), so this leaves it alone until it is closed. With
 * nothing to send it sets no timer and asks for nothing.
 */
export interface Sender {
  /** Until the returned function is called. */
  start(): () => void;
  front(): void;
  /** What is on its way still goes on, as long as the phone lets it. */
  back(): void;
  /** The phone's connection came back. */
  connected(): void;
  /** Stops, also what is on its way, until the returned function is called. */
  hold(): () => void;
}

export function createSender(deps: {
  session: Session;
  scoring: ScoringSync;
  openMatches: OpenMatches;
}): Sender {
  const { session, scoring, openMatches } = deps;
  const userId = () => session.state().user?.id ?? null;
  let started = false;
  let foreground = true;
  let holds = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let round: AbortController | null = null;
  /** Something changed since the round under way began. */
  let again = false;
  /** Rounds in a row that left something without an answer. */
  let failures = 0;
  /**
   * Matches that the server will not take from this phone: taken over, or no access. Trying
   * them over and over is no use. They wait until something changes.
   */
  const stuck = new Set<string>();

  function plan(delay: number): void {
    clearTimeout(timer);
    if (!started || !foreground || holds > 0 || userId() === null) return;
    timer = setTimeout(() => void run(), Math.max(delay, scoring.pause()));
  }

  /** Something changed, so everything is worth an attempt. */
  function wake(delay = 0): void {
    failures = 0;
    stuck.clear();
    again = round !== null;
    if (!round) plan(delay);
  }

  async function run(): Promise<void> {
    const own = (round = new AbortController());
    const user = userId();
    let left: 'unanswered' | 'held' | null = 'unanswered';
    try {
      left = await scoring.syncWaiting({
        signal: own.signal,
        skip: (id) => stuck.has(id) || (user !== null && openMatches.isOpen(user, id)),
        onStuck: (id) => stuck.add(id),
      });
    } catch {
      // The phone's database failed. Nothing is lost, and the next attempt may do better.
    }
    round = null;
    if (again) {
      again = false;
      wake();
    } else if (left === 'unanswered') {
      const pause = Math.min(RETRY_MS * 2 ** failures, MAX_PAUSE_MS);
      failures += 1;
      plan(pause + spread());
    } else {
      failures = 0;
      // Only an admin can help, and nothing tells the phone when one did.
      if (left === 'held') plan(HELD_MS + spread());
    }
  }

  return {
    start() {
      started = true;
      foreground = AppState.currentState !== 'background';
      let user = userId();
      const stops = [
        session.subscribe(() => {
          if (userId() === user) return;
          user = userId();
          wake();
        }),
        // What it could not send, or saves only now, is this one's.
        openMatches.onLeft(() => wake()),
      ];
      wake();
      return () => {
        started = false;
        clearTimeout(timer);
        for (const stop of stops) stop();
      };
    },
    front() {
      if (foreground) return;
      foreground = true;
      wake(spread());
    },
    back() {
      foreground = false;
      clearTimeout(timer);
    },
    connected: () => wake(spread()),
    hold() {
      holds += 1;
      clearTimeout(timer);
      round?.abort();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holds -= 1;
        wake();
      };
    },
  };
}
