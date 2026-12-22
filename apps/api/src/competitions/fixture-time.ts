import { localDateTimeToUtc } from '@ss/core';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Local dates outside this range are refused, so adding rounds can never leave 4-digit years. */
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

/** `YYYY-MM-DD` naming a real calendar date. */
export function isRealDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** A real date whose year lies within MIN_YEAR..MAX_YEAR. */
export function isSupportedDate(value: string): boolean {
  if (!isRealDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

/**
 * Adds calendar days to a `YYYY-MM-DD` date. The arithmetic is on the calendar
 * (UTC midnight to UTC midnight), so it never depends on a time zone or DST.
 */
export function addDays(date: string, days: number): string {
  const m = DATE.exec(date);
  if (!m) throw new RangeError(`Invalid date: ${date}`);
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * The UTC kickoff of `round` (1-based): the first round's local date plus
 * `(round - 1) * daysBetween` calendar days, at the same wall-clock `time` in `timeZone`.
 */
export function roundKickoff(
  firstRoundDate: string,
  daysBetween: number,
  round: number,
  time: string,
  timeZone: string,
): Date {
  return localDateTimeToUtc(addDays(firstRoundDate, (round - 1) * daysBetween), time, timeZone);
}

/** The local date (`YYYY-MM-DD`) and time (`HH:mm`, 24-hour) of a UTC instant in `timeZone`. */
export function localParts(utc: Date, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(utc);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
}
