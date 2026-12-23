import type { Translator } from '@ss/i18n';

/** A sport's own word, or null when the sport no longer has it. */
function word(key: string, t: Translator): string | null {
  const text = t(key);
  return text === key ? null : text;
}

export function sportName(sport: string, t: Translator): string | null {
  return word(`sports.${sport}`, t);
}

/** "Goalkeeper" for `GK`; the key itself when the sport has dropped it. */
export function positionName(sport: string, position: string, t: Translator): string {
  return word(`sports.${sport}.position.${position}`, t) ?? position;
}

/** What a field of a side's result is called, such as "Tries" for `tries`. */
export function sideFieldName(sport: string, field: string, t: Translator): string | null {
  return word(`sports.${sport}.side.${field}`, t);
}
