import type { Translator } from '@ss/i18n';

/** "Rudo is scoring this match on a phone." The name is '' when it is not known. */
export const scorerText = (name: string, t: Translator): string =>
  name ? t('fixtures.scoring', { name }) : t('fixtures.scoringUnnamed');
