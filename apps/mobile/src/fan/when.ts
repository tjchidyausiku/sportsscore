import { localParts } from '@ss/core';
import { useMemo } from 'react';
import { useI18n, writeDate } from '@/i18n';
import { daysAfter, wordFor } from '@/scoring/matches';

/** A timezone that this phone does not know, as its list can be older, counts as UTC. */
const zones = new Map<string, string>();
function zoneOf(timezone: string): string {
  let zone = zones.get(timezone);
  if (zone === undefined) {
    try {
      localParts(new Date(0), timezone);
      zone = timezone;
    } catch {
      zone = 'UTC';
    }
    zones.set(timezone, zone);
  }
  return zone;
}

const two = (n: number): string => String(n).padStart(2, '0');
/** What the phone's own clock shows at that moment. */
const onPhone = (at: Date): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;

export interface When {
  /** YYYY-MM-DD there. */
  date: string;
  /** How many days from today, there. */
  days: number;
  /** "Today", or "Sun 27 Dec" */
  day: string;
  /** "Today, 15:00" */
  text: string;
  /** "Harare time", when the phone's own clock shows something else. */
  zone: string | null;
}

/** Writes a moment in the time of an organisation. */
export function useWhen(): (instant: string, timezone: string, now: number) => When {
  const { t, locale } = useI18n();
  return useMemo(
    () => (instant, timezone, now) => {
      const at = new Date(instant);
      const zone = zoneOf(timezone);
      const { date, time } = localParts(at, zone);
      const days = daysAfter(date, localParts(new Date(now), zone).date);
      const word = wordFor(days);
      const year = date.slice(0, 4);
      const written = writeDate(locale, date);
      // A match of last season needs its year.
      const dated = Number(year) === new Date(now).getFullYear() ? written : `${written} ${year}`;
      const day = word === 'date' ? dated : t(`mobile.matches.${word}`);
      const place = (zone.split('/').at(-1) ?? zone).replace(/_/g, ' ');
      return {
        date,
        days,
        day,
        text: t('mobile.fan.when', { day, time }),
        zone: onPhone(at) === `${date} ${time}` ? null : t('mobile.fan.zone', { place }),
      };
    },
    [t, locale],
  );
}
