/**
 * The nominal match clock. A period's clock starts where regulation says it does, however long
 * the period before it ran: in football the second half starts at 45:00, and 47:00 in period 1
 * is two minutes of stoppage time.
 */
import { MatchError } from './errors';
import type { SportDefinition } from './types';

export const MS_PER_MINUTE = 60000;

/** Where a period starts on the match clock and how long it is. Periods count from 1. */
export function periodWindow(
  def: SportDefinition,
  period: number,
): { startMs: number; lengthMs: number } {
  const { count, minutes, overtimeMinutes } = def.periods;
  const extra = period > count;
  if (!Number.isInteger(period) || period < 1 || (extra && overtimeMinutes === undefined)) {
    throw new MatchError('results.invalidPeriod');
  }
  if (!extra) {
    return { startMs: (period - 1) * minutes * MS_PER_MINUTE, lengthMs: minutes * MS_PER_MINUTE };
  }
  const otMs = (overtimeMinutes as number) * MS_PER_MINUTE;
  return {
    startMs: count * minutes * MS_PER_MINUTE + (period - count - 1) * otMs,
    lengthMs: otMs,
  };
}

/**
 * The period of an event that was recorded without one. Such a clock has no stoppage time, so
 * running past a period means the next one; a clock on the boundary ends the earlier period.
 */
export function periodOf(def: SportDefinition, clockMs: number): number {
  const { count, minutes, overtimeMinutes } = def.periods;
  const periodMs = minutes * MS_PER_MINUTE;
  if (clockMs <= count * periodMs) return Math.max(1, Math.ceil(clockMs / periodMs));
  if (overtimeMinutes === undefined) return count;
  return count + Math.ceil((clockMs - count * periodMs) / (overtimeMinutes * MS_PER_MINUTE));
}

/** The minute to show, counting from 1: `{ minute: 45, added: 3 }` reads 45+3. */
export function matchMinute(
  def: SportDefinition,
  at: { period?: number | null; clockMs: number },
): { minute: number; added: number } {
  const { startMs, lengthMs } = periodWindow(def, at.period ?? periodOf(def, at.clockMs));
  const endMs = startMs + lengthMs;
  if (at.clockMs >= endMs) {
    return {
      minute: endMs / MS_PER_MINUTE,
      added: Math.floor((at.clockMs - endMs) / MS_PER_MINUTE) + 1,
    };
  }
  return { minute: Math.floor(Math.max(at.clockMs, startMs) / MS_PER_MINUTE) + 1, added: 0 };
}

/**
 * Where a minute, as `matchMinute` shows it, starts on the clock. Null when it is not one of the
 * period.
 */
export function clockOfMinuteIn(
  def: SportDefinition,
  period: number,
  minute: number,
  added: number,
): number | null {
  const { startMs, lengthMs } = periodWindow(def, period);
  const clockMs =
    added > 0 ? startMs + lengthMs + (added - 1) * MS_PER_MINUTE : (minute - 1) * MS_PER_MINUTE;
  if (!(clockMs >= startMs)) return null;
  const shown = matchMinute(def, { period, clockMs });
  return shown.minute === minute && shown.added === added ? clockMs : null;
}
