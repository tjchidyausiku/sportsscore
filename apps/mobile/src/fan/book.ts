import { clockAt, type ClockState } from '@ss/scoring';
import type { PublicFixture } from '@ss/sdk';
import { periodWindow, type SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import { plainFixture } from './shapes';
import { steadyNow } from './steady';

/** A match as last known, whichever answer or message told it. */
export interface Known {
  fixture: PublicFixture;
  /** When it was asked for, or arrived by itself: see `data.ts`. */
  order: number;
  /** Counts in the time of `steadyNow`. Null when nobody keeps it or the app cannot read it. */
  clock: ClockState | null;
}

/** The sport of a match; undefined for one that this version of the app does not know. */
export const sportOf = (key: string): SportDefinition | undefined =>
  SPORTS.list().find((sport) => sport.key === key);

/**
 * The clock that counts on from an answer that arrived just now. One that was `kept` on the
 * phone is as old as the server's time says, but never made to run past the end of its period:
 * the phone's own time may be wrong, and the period over.
 */
function clockOf({ live, sport }: PublicFixture, kept: boolean): ClockState | null {
  const def = sportOf(sport);
  if (!live || !def || live.period < 1) return null;
  let { elapsedMs } = live;
  try {
    const { lengthMs } = periodWindow(def, live.period);
    if (kept && live.running) {
      const age = Math.max(0, Date.now() - Date.parse(live.asOf)) || 0;
      elapsedMs = Math.min(elapsedMs + age, Math.max(elapsedMs, lengthMs));
    }
  } catch {
    // The sport has no such period.
    return null;
  }
  const { period, running, periodEnded } = live;
  return { period, running, periodEnded, elapsedMs, anchorAt: steadyNow() };
}

/** What the clock shows now: up or down, as the sport does. */
export const labelOf = (def: SportDefinition, clock: ClockState): string =>
  clockAt(def, clock, steadyNow()).label;

/** Of two answers about one match, whether the second counts. */
export const isNewer = (
  old: { revision: number; order: number },
  { revision, order }: { revision: number; order: number },
): boolean => revision > old.revision || (revision === old.revision && order >= old.order);

/** The latest of every match that the app has seen. */
export function createBook() {
  const all = new Map<string, Known & { slug: string }>();
  return {
    get: (id: string): Known | undefined => all.get(id),
    /** False when something newer is known already. */
    take(slug: string, told: PublicFixture, order: number, kept: boolean): boolean {
      const fixture = plainFixture(told);
      const old = all.get(fixture.id);
      const { revision, live } = fixture;
      if (
        old &&
        !isNewer({ revision: old.fixture.revision, order: old.order }, { revision, order })
      ) {
        return false;
      }
      const before = old?.fixture.revision === revision ? old.fixture.live : null;
      if (old && before && live && !(Date.parse(live.asOf) > Date.parse(before.asOf))) {
        // A copy from between here and the server: the clock has gone on since.
        const same = { ...fixture, live: before };
        all.set(fixture.id, { slug, fixture: same, order, clock: old.clock });
      } else {
        all.set(fixture.id, { slug, fixture, order, clock: clockOf(fixture, kept) });
      }
      return true;
    },
    forget(slug: string): void {
      for (const [id, known] of all) if (known.slug === slug) all.delete(id);
    },
    clear: (): void => all.clear(),
  };
}
