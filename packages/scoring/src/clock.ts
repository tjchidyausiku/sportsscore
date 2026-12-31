import type { FixtureStatus, ScoringState } from '@ss/sdk';
import { periodWindow, type SportDefinition } from '@ss/sport-engine';
import type { ClockState, ThisPhone } from './types';

/** The server counts a clock that nobody touched for this long as stopped, and so does the phone. */
const MAX_RUN_MS = 3 * 60 * 60 * 1000;

/**
 * Time played in the period at `at`, in the phone's time. A phone's clock may jump, so the
 * time since the anchor can come out negative; time played never goes back.
 */
export function elapsedAt(clock: ClockState, at: number): number {
  if (!clock.running) return clock.elapsedMs;
  return clock.elapsedMs + Math.min(Math.max(0, Math.floor(at - clock.anchorAt)), MAX_RUN_MS);
}

function minutesAndSeconds(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`;
}

/**
 * The match clock at `now`, in the phone's time. `clockMs` is what an event logged now gets.
 * The label counts up, or down to 00:00, as the sport does. Before the match (period 0) it is
 * where the first period starts.
 */
export function clockAt(
  def: SportDefinition,
  clock: ClockState,
  now: number,
): { period: number; elapsedMs: number; clockMs: number; label: string } {
  const elapsedMs = elapsedAt(clock, now);
  const { startMs, lengthMs } = periodWindow(def, Math.max(1, clock.period));
  const clockMs = startMs + elapsedMs;
  const seconds =
    def.clock === 'down'
      ? // Rounded up, so that 00:00 means the period is over.
        Math.ceil(Math.max(0, lengthMs - elapsedMs) / 1000)
      : Math.floor(clockMs / 1000);
  return { period: clock.period, elapsedMs, clockMs, label: minutesAndSeconds(seconds) };
}

/**
 * The clock to show, and with it the status: this phone's own one while it is in a later period
 * than the match's. A phone without a signal goes on with its own, and the clock of the match
 * takes its place as soon as that has come as far. The phone that runs the clock needs none.
 */
export function shownClock(
  match: { status: FixtureStatus; clock: ClockState },
  clockPhone: ScoringState['clockPhone'],
  phone: ThisPhone | undefined,
): { status: FixtureStatus; clock: ClockState } {
  const { status, clock } = match;
  const own = phone?.localClock;
  const isOpen = status === 'SCHEDULED' || status === 'LIVE';
  if (!own || !isOpen || clockPhone?.deviceId === phone.deviceId || own.period <= clock.period) {
    return { status, clock };
  }
  return { status: 'LIVE', clock: own };
}
