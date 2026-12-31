import { createTranslator, DEFAULT_LOCALE, isLocale, type Translator } from '@ss/i18n';
import type { NotifyKind } from '@ss/jobs';

/**
 * What a message may say about a match. It has no players: notifications name none,
 * whatever the site shows, because they are read on lock screens and players may be
 * children.
 */
export interface MessageMatch {
  home: string;
  away: string;
  score: { home: number; away: number };
  period: number;
  /** How many periods the sport has without extra time. */
  periodCount: number;
  /** Its result still has to be confirmed. */
  provisional: boolean;
  /** The last action that scored: the i18n key of its name, and when it was. */
  scored: { labelKey: string; minute: { minute: number; added: number } } | null;
}

function periodEndTitle(t: Translator, { period, periodCount }: MessageMatch): string {
  if (period > periodCount) {
    return t('notifications.extraTimeEnd', { number: period - periodCount });
  }
  if (periodCount === 2) {
    return t(period === 1 ? 'notifications.halfTime' : 'notifications.normalTime');
  }
  const key = periodCount === 4 ? 'notifications.quarterEnd' : 'notifications.periodEnd';
  return t(key, { number: period });
}

/** Short enough for a lock screen. `locale` is the phone's; one we do not have means English. */
export function buildMessage(
  kind: NotifyKind,
  match: MessageMatch,
  locale: string,
): { title: string; body: string } {
  const t = createTranslator(isLocale(locale) ? locale : DEFAULT_LOCALE);
  const { home, away, score, scored } = match;
  const result = { home, away, homeScore: score.home, awayScore: score.away };
  switch (kind) {
    case 'lineups':
    case 'kickoff':
      return { title: t(`notifications.${kind}`), body: t('fixtures.versus', { home, away }) };
    case 'score': {
      if (!scored) {
        return { title: t('notifications.scoreChanged'), body: t('notifications.result', result) };
      }
      const { minute, added } = scored.minute;
      return {
        title: t('notifications.score', { action: t(scored.labelKey) }),
        body: t('notifications.resultAt', {
          ...result,
          minute: added > 0 ? `${minute}+${added}` : minute,
        }),
      };
    }
    case 'periodEnd':
      return { title: periodEndTitle(t, match), body: t('notifications.result', result) };
    case 'fullTime': {
      const title = t(`notifications.${match.provisional ? 'fullTimeProvisional' : 'fullTime'}`);
      return { title, body: t('notifications.result', result) };
    }
  }
}
