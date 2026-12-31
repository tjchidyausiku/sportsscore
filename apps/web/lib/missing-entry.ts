import type { MissingEntry } from '@ss/sdk';
import { clockOfMinuteIn, matchMinute, type SportDefinition } from '@ss/sport-engine';

/**
 * The action and the time that an admin entered for what a flag says is missing. A time that was
 * left alone stays exactly that of the flag. Null for a minute that the period does not have.
 */
export function missingEntry(
  sport: SportDefinition,
  flagged: MissingEntry,
  values: Record<string, string>,
): MissingEntry | null {
  const { type = '', period = '', minute = '', added = '' } = values;
  if (![period, minute, added || '0'].every((value) => /^\d{1,3}$/.test(value))) return null;
  const at = { period: Number(period), minute: Number(minute), added: Number(added) };
  const shown = matchMinute(sport, flagged);
  if (at.period === flagged.period && at.minute === shown.minute && at.added === shown.added) {
    return { ...flagged, type };
  }
  const { count, overtimeMinutes } = sport.periods;
  if (at.period < 1 || (at.period > count && overtimeMinutes === undefined)) return null;
  const clockMs = clockOfMinuteIn(sport, at.period, at.minute, at.added);
  return clockMs === null ? null : { type, period: at.period, clockMs };
}
