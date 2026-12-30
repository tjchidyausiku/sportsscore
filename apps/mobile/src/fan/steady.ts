/**
 * A clock that only goes forward at the speed of time, for counting on from a live clock: the
 * phone's own time can be wrong by hours, and be set while the app runs.
 */

/** Nothing here is counted on for longer. */
const MAX_AWAY_MS = 3 * 60 * 60_000;

/** `performance.now()` stands still while the phone sleeps. */
let slept = 0;
let left: { steady: number; wall: number } | null = null;

export const steadyNow = (): number => performance.now() + slept;

/** The app goes to the back, where the phone may fall asleep. */
export function wentToBack(): void {
  left ??= { steady: performance.now(), wall: Date.now() };
}

/** Adds what the phone slept. Only for this the phone's own time is trusted. */
export function cameToFront(): void {
  if (!left) return;
  const missed = Date.now() - left.wall - (performance.now() - left.steady);
  if (missed > 0) slept += Math.min(missed, MAX_AWAY_MS);
  left = null;
}
