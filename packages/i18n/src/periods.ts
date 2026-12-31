import type { Translator } from './index';

/** What the words need to know of a sport: a period after the `count`th is extra time. */
export interface PeriodRules {
  periods: { count: number };
}

/** "2nd half", "Quarter 3", "Extra time". Periods count from 1. */
export function periodName(
  t: Translator,
  { periods: { count } }: PeriodRules,
  period: number,
): string {
  if (period > count) {
    return period === count + 1
      ? t('mobile.period.extra')
      : t('mobile.period.extraMore', { number: period - count });
  }
  if (count === 2) return t(period === 1 ? 'mobile.period.half1' : 'mobile.period.half2');
  return t(count === 4 ? 'mobile.period.quarter' : 'mobile.period.other', { number: period });
}

/** "1st half", "1st half, paused" or "1st half ended" */
export function clockWords(
  t: Translator,
  sport: PeriodRules,
  {
    period: number,
    periodEnded,
    running,
  }: { period: number; periodEnded: boolean; running: boolean },
): string {
  if (number === 0) return t('mobile.clock.notStarted');
  const period = periodName(t, sport, number);
  if (periodEnded) return t('mobile.clock.ended', { period });
  return running ? period : t('mobile.clock.paused', { period });
}
