/** Formats a UTC instant in the given IANA time zone, 24-hour clock. */
export function formatInZone(utc: Date, timeZone: string, locale = 'en'): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(utc);
}
