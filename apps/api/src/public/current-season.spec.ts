import { currentSeason } from './current-season';

const s = (startsOn: string, endsOn: string) => ({ startsOn, endsOn });

describe('currentSeason', () => {
  const y25 = s('2025-03-01', '2025-11-30');
  const y26 = s('2026-03-01', '2026-11-30');
  const y27 = s('2027-03-01', '2027-11-30');
  const all = [y27, y26, y25];

  it.each([
    ['in the middle', '2026-07-01', y26],
    ['on the first day', '2026-03-01', y26],
    ['on the last day', '2026-11-30', y26],
    ['between seasons: the next to start', '2026-12-01', y27],
    ['the day before a season', '2026-02-28', y26],
    ['before every season: the first to start', '2020-01-01', y25],
    ['after every season: the last to end', '2030-01-01', y27],
  ])('%s', (_label, today, expected) => {
    expect(currentSeason(all, today)).toBe(expected);
    expect(currentSeason([...all].reverse(), today)).toBe(expected);
  });

  it('has none without seasons', () => {
    expect(currentSeason([], '2026-07-01')).toBeNull();
  });

  it('takes the latest to start when seasons overlap', () => {
    const late = s('2026-06-01', '2026-08-31');
    expect(currentSeason([y26, late], '2026-07-01')).toBe(late);
    expect(currentSeason([late, y26], '2026-07-01')).toBe(late);
  });

  it('after every season, takes the last to end, not the last to start', () => {
    const long = s('2024-01-01', '2028-12-31');
    expect(currentSeason([y27, long], '2030-01-01')).toBe(long);
  });
});
