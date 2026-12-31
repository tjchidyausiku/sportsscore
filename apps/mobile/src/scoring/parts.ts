import { clockAt, sideOfOp, type ClockState, type NewOp, type ScoringStore } from '@ss/scoring';
import type { MatchPart, ScoringOp } from '@ss/sdk';
import type { OpenMatchState } from './openMatch';
import { nextPeriod, SIDES, type Side } from './rules';
import { hasPart, otherClockPhone, seatOf } from './seating';
import type { ScoringSync } from './sync';

/**
 * What became of asking for a part of the match: `offline` without an answer, `refused` when the
 * server did not give it, `unsaved` when the phone could not save the choice, `changed` when
 * another phone has the clock than the one that the scorer was told about: nothing is done then.
 */
export type Asked = 'done' | 'offline' | 'refused' | 'unsaved' | 'changed';

/** Who records which side and who runs the clock, as the scorer decides it on this phone. */
export interface Parts {
  /**
   * Records these sides from now on. `take`: what to take from other phones for it, and only
   * what the scorer agreed to. With `kept`, nothing changed: the covered side that is given up
   * has entries that are still to be sent, and would then count no more.
   */
  choose(sides: readonly Side[], take: readonly MatchPart[]): Promise<Asked | { kept: Side }>;
  /**
   * Runs the clock here. `from`: the phone that the scorer agreed to take it from; null when they
   * were told that nobody has it. A free clock is not taken: the first use of it gets it.
   */
  runClock(from: string | null): Promise<Asked>;
  /** Goes on with a clock that only this phone shows: with the next period, or with its end. */
  goAlone(to: 'start' | 'end'): Promise<boolean>;
  /**
   * Deletes the user's unsent entries for a side, their typed sign-offs, or with null all that
   * they have unsent in the match. False: it failed.
   */
  discard(what: Side | 'signOffs' | null): Promise<boolean>;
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
  /** Resolves with whether the server answered to this. */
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
      const { pack, phone, mine, stranded, chosen } = state();
      const isStranded = ({ opId }: ScoringOp) =>
        stranded.some(({ opIds }) => opIds.includes(opId));
      if (!pack || !phone) return 'unsaved';
      const kept = SIDES.find(
        (side) =>
          chosen?.includes(side) &&
          !sides.includes(side) &&
          !pack.mySides.includes(side) &&
          mine.some((op) => !isStranded(op) && sideOfOp(pack, op, mine) === side),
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

    async runClock(from) {
      const { pack: asked } = state();
      if (!asked) return 'unsaved';
      const holder = otherClockPhone(asked, deviceId);
      if (holder && holder.deviceId !== from) return 'changed';
      if (holder) {
        const became = await take(['clock']);
        if (became !== 'done') return became;
      }
      scoring.clockLost.delete(fixtureId);
      await refresh({ clockWanted: true });
      // As the match is now: the answer may have brought a later clock than this phone knew.
      const { def, pack, localClock } = state();
      if (!def || !pack || !localClock) return 'done';
      if (localClock.period <= (pack.state.period ?? 0)) return 'done';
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

    async discard(what) {
      try {
        if (what === null) await store.discardMatch(userId, fixtureId);
        else if (what === 'signOffs') await store.discardSignOffs(userId, fixtureId);
        else await store.discardSide(userId, fixtureId, what);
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
  pack !== null && otherClockPhone(pack, deviceId) === null;
