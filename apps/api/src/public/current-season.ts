/**
 * The season to show first. `today` is a date in the organisation's timezone;
 * all dates are YYYY-MM-DD, so they compare as text. Both the first and the last
 * day belong to a season. In order: the season that contains today (the latest
 * to start, if they overlap), else the next to start, else the last to end.
 */
export function currentSeason<T extends { startsOn: string; endsOn: string }>(
  seasons: readonly T[],
  today: string,
): T | null {
  const best = (from: readonly T[], better: (a: T, b: T) => boolean): T | null =>
    from.reduce<T | null>((top, s) => (top === null || better(s, top) ? s : top), null);
  return (
    best(
      seasons.filter((s) => s.startsOn <= today && today <= s.endsOn),
      (a, b) => a.startsOn > b.startsOn,
    ) ??
    best(
      seasons.filter((s) => s.startsOn > today),
      (a, b) => a.startsOn < b.startsOn,
    ) ??
    best(seasons, (a, b) => a.endsOn > b.endsOn)
  );
}
