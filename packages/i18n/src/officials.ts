import type { Translator } from './index';

/** The role of an official: "Assistant referee 1". */
export const officialRole = (t: Translator, role: string): string => t(`officials.role.${role}`);

/**
 * Who signed as the referee, and where: "Referee: T. Moyo, typed on Dynamos' phone". `team`: on
 * whose phone; null for that of a league scorer. Undefined: on the one phone of the match.
 */
export function refereeSigned(
  t: Translator,
  { name, team }: { name: string; team?: string | null },
): string {
  if (team === undefined) return t('officials.signed.name', { name });
  if (team === null) return t('officials.signed.league', { name });
  return t(/s$/i.test(team) ? 'officials.signed.teamS' : 'officials.signed.team', { name, team });
}
