/** Formats a UTC instant in the given IANA time zone, 24-hour clock. */
export function formatInZone(utc: Date, timeZone: string, locale = 'en'): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(utc);
}

/** By time zone: making a formatter is slow, and a list needs many times in few zones. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The digits of a clock on the wall in `timeZone`; the hour is 00 to 23. */
function wallClock(utc: Date, timeZone: string): (type: Intl.DateTimeFormatPartTypes) => string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(utc);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  // Not every engine keeps to `hourCycle`: it may write midnight as 24, or use AM and PM.
  const half = get('dayPeriod').toLowerCase();
  let hour = Number(get('hour'));
  if (half) hour = (hour % 12) + (half.startsWith('p') ? 12 : 0);
  const hh = String(hour % 24).padStart(2, '0');
  return (type) => (type === 'hour' ? hh : get(type));
}

/** The local date (`YYYY-MM-DD`) and time (`HH:mm`, 24-hour) of a UTC instant in `timeZone`. */
export function localParts(utc: Date, timeZone: string): { date: string; time: string } {
  const get = wallClock(utc, timeZone);
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Offset (ms) of `timeZone` from UTC at the UTC instant `utcMs`. */
function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const digits = wallClock(new Date(utcMs), timeZone);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(digits(type));
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Converts a wall-clock date and time in an IANA zone to the UTC instant.
 * A local time skipped by a DST change moves forward by the gap length;
 * a repeated local time resolves to its first occurrence.
 * Throws RangeError on malformed input, impossible dates or unknown zones.
 */
export function localDateTimeToUtc(date: string, time: string, timeZone: string): Date {
  const d = DATE_RE.exec(date);
  const t = TIME_RE.exec(time);
  if (!d || !t) throw new RangeError(`Invalid local date/time: ${date} ${time}`);
  const [year, month, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [hour, minute] = [Number(t[1]), Number(t[2])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid date: ${date}`);
  }
  if (!timeZone) throw new RangeError('Invalid time zone');
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const DAY = 24 * 60 * 60 * 1000;
  // Throws RangeError for an unknown zone.
  const before = zoneOffsetMs(wall - DAY, timeZone);
  const after = zoneOffsetMs(wall + DAY, timeZone);
  const valid = [before, after]
    .map((o) => wall - o)
    .filter((u, idx, arr) => arr.indexOf(u) === idx)
    .filter((u) => zoneOffsetMs(u, timeZone) === wall - u);
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Skipped local time: apply the pre-gap offset, which moves it forward by the gap.
  return new Date(wall - before);
}
