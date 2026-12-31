import { clockAt, sideOfOp, type ClockState, type NewOp, type ScoringStore } from '@ss/scoring';
import type { MatchPart } from '@ss/sdk';
import type { OpenMatchState } from './openMatch';
import { nextPeriod, SIDES, type Side } from './rules';
import { hasPart, isClockElsewhere, seatOf } from './seating';
import type { ScoringSync } from './sync';

/**
 * What became of asking for a part of the match: `offline` without an answer, `refused` when the
 * server did not give it, `unsaved` when the phone could not save the choice.
 */
export type Asked = 'done' | 'offline' | 'refused' | 'unsaved';

/** Who records which side and who runs the clock, as the scorer decides it on this phone. */
export interface Parts {
  /**
   * Records these sides from now on. `take`: what to take from other phones for it, and only
   * what the scorer agreed to. With `kept`, nothing changed: the covered side that is given up
   * has unsent entries, which would then count no more.
   */
  choose(sides: readonly Side[], take: readonly MatchPart[]): Promise<Asked | { kept: Side }>;
  /** Runs the clock here. `online`: whether the phone has a connection. */
  runClock(online: boolean): Promise<Asked>;
  /** Goes on with a clock that only this phone shows: with the next period, or with its end. */
  goAlone(to: 'start' | 'end'): Promise<boolean>;
  /** Deletes the user's unsent entries for a side, or for the whole match. False: it failed. */
  discard(side: Side | null): Promise<boolean>;
  /** The scorer knows that what they did to the clock does not count. */
  clockLostSeen(): void;
}

export function createParts(deps: {
  store: ScoringStore;
  scoring: ScoringSync;
  userId: string;
  fixtureId: string;
  state: () => OpenMatchState;
  refresh: (change?: Partial<OpenMatchState>) => Promise<boolean>;
  /** Resolves with whether the server answered. */
  take: (parts: readonly MatchPart[]) => Promise<boolean>;
  load: () => Promise<void>;
  save: (ops: NewOp[]) => Promise<unknown>;
}): Parts {
  const { store, scoring, userId, fixtureId, state, refresh, load } = deps;
  const { deviceId } = scoring;

  async function take(parts: readonly MatchPart[]): Promise<Asked> {
    const answered = await deps.take(parts);
    const { pack } = state();
    if (pack && parts.every((part) => hasPart(pack, deviceId, part))) return 'done';
    return answered ? 'refused' : 'offline';
  }

  return {
    async choose(sides, wanted) {
      const { pack, phone, mine, chosen } = state();
      if (!pack || !phone) return 'unsaved';
      const kept = SIDES.find(
        (side) =>
          chosen?.includes(side) &&
          !sides.includes(side) &&
          !pack.mySides.includes(side) &&
          mine.some((op) => sideOfOp(pack, op, mine) === side),
      );
      if (kept) return { kept };
      if (wanted.length > 0) {
        const asked = await take(wanted);
        if (asked !== 'done') return asked;
      }
      // Another user covers it on this very phone. The server gives the squad only to whoever
      // covers, so it has to hear of the change. Entries go without that too.
      const inherited = sides.filter(
        (side) =>
          !pack.mySides.includes(side) &&
          !chosen?.includes(side) &&
          seatOf(pack, side)?.deviceId === deviceId,
      );
      if (inherited.length > 0) await take(inherited);
      try {
        await store.setSides(
          userId,
          fixtureId,
          SIDES.filter((side) => sides.includes(side)),
        );
      } catch {
        return 'unsaved';
      }
      await refresh();
      if (inherited.length > 0) void load();
      return 'done';
    },

    async runClock(online) {
      const before = state();
      if (!before.pack) return 'unsaved';
      const isFree = before.pack.state.clockPhone === null;
      const asked = !online && isFree ? 'offline' : await take(['clock']);
      if (asked !== 'done' && !(asked === 'offline' && isFree)) return asked;
      scoring.clockLost.delete(fixtureId);
      await refresh({ clockWanted: true });
      const { def, match, localClock } = before;
      if (!def || !match || !localClock || match.clock !== localClock) return 'done';
      // The match goes on from where this phone is.
      const at = Date.now();
      const { period, running, periodEnded } = localClock;
      const { elapsedMs } = clockAt(def, localClock, at);
      try {
        await deps.save([{ kind: 'clock', period, running, periodEnded, elapsedMs, at }]);
        await store.setLocalClock(fixtureId, null);
      } catch {
        return 'unsaved';
      }
      await refresh();
      return 'done';
    },

    async goAlone(to) {
      const { def, match, pack } = state();
      if (!def || !match || !pack || hasPart(pack, deviceId, 'clock')) return false;
      const now = Date.now();
      const { clock } = match;
      const period = to === 'start' ? nextPeriod(def, clock.period) : clock.period;
      if (period === null) return false;
      const local: ClockState =
        to === 'start'
          ? { period, running: true, periodEnded: false, elapsedMs: 0, anchorAt: now }
          : {
              period,
              running: false,
              periodEnded: true,
              elapsedMs: clockAt(def, clock, now).elapsedMs,
              anchorAt: now,
            };
      try {
        await store.setLocalClock(fixtureId, local);
      } catch {
        return false;
      }
      return refresh();
    },

    async discard(side) {
      try {
        if (side === null) await store.discardMatch(userId, fixtureId);
        else await store.discardSide(userId, fixtureId, side);
      } catch {
        return false;
      }
      return refresh();
    },

    clockLostSeen() {
      scoring.clockLost.delete(fixtureId);
      void refresh();
    },
  };
}

/** Whether a correction may end the match again: only the phone that runs the clock ends it. */
export const mayFinish = ({ pack }: Pick<OpenMatchState, 'pack'>, deviceId: string): boolean =>
  pack !== null && !isClockElsewhere(pack, deviceId);
