import type { Translator } from '@ss/i18n';

/** "Rudo is scoring this match on a phone." A name is '' when it is not known. */
export function scorerText(names: readonly string[], t: Translator): string {
  const known = [...new Set(names.filter(Boolean))];
  if (known.length > 1) return t('fixtures.scoringSeveral', { names: known.join(', ') });
  return known[0] ? t('fixtures.scoring', { name: known[0] }) : t('fixtures.scoringUnnamed');
}
