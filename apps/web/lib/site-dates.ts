import type { Locale } from '@ss/i18n';

const DAY = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' } as const;

/**
 * How public pages write dates and times. English is day first, "Wed 23 Dec 2026",
 * as in Southern Africa; every other language follows its own locale. Instants are
 * shown in the site's timezone.
 */
export function siteDates(locale: Locale, timeZone: string) {
  const tag = locale === 'en' ? 'en-GB' : locale;
  const write = (date: Date, zone: string): string => {
    const format = new Intl.DateTimeFormat(tag, { ...DAY, timeZone: zone });
    if (locale !== 'en') return format.format(date);
    // Without the comma that en-GB puts after the weekday.
    return format
      .formatToParts(date)
      .map((part) => (part.type === 'literal' ? ' ' : part.value))
      .join('');
  };
  const time = new Intl.DateTimeFormat(tag, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return {
    /** The day of a UTC instant (ISO). */
    day: (instant: string) => write(new Date(instant), timeZone),
    /** The time of a UTC instant (ISO), on the 24-hour clock. */
    time: (instant: string) => time.format(new Date(instant)),
    /** A calendar date (YYYY-MM-DD), which belongs to no timezone. */
    calendarDay: (date: string) => write(new Date(`${date}T12:00:00Z`), 'UTC'),
  };
}
