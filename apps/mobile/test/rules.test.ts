import type { SportDefinition } from '@ss/sport-engine';
import { football, netball } from '@ss/sports';
import { problemOf, type DraftPlayer } from '@/scoring/lineup';
import { clockOfMinute, nextPeriod } from '@/scoring/rules';

const MINUTE = 60_000;

describe('nextPeriod', () => {
  it('gives extra time only to a sport that has it', () => {
    const { count, minutes } = football.periods;
    const without: SportDefinition = { ...football, periods: { count, minutes } };
    expect([0, 1, 2, 3, 12].map((p) => nextPeriod(football, p))).toEqual([1, 2, 3, 4, null]);
    expect([0, 1, 2].map((p) => nextPeriod(without, p))).toEqual([1, 2, null]);
  });
});

describe('clockOfMinute', () => {
  it.each([
    [1, 0, { period: 1, clockMs: 0 }],
    [45, 0, { period: 1, clockMs: 44 * MINUTE }],
    [45, 3, { period: 1, clockMs: 47 * MINUTE }],
    [46, 0, { period: 2, clockMs: 45 * MINUTE }],
    [90, 1, { period: 2, clockMs: 90 * MINUTE }],
    [91, 0, null],
    [44, 1, null],
    [0, 0, null],
  ])('football %d+%d', (minute, added, expected) => {
    expect(clockOfMinute(football, minute, added, 2)).toEqual(expected);
  });

  it('knows extra time once it was played', () => {
    expect(clockOfMinute(football, 91, 0, 3)).toEqual({ period: 3, clockMs: 90 * MINUTE });
    expect(clockOfMinute(netball, 16, 0, 4)).toEqual({ period: 2, clockMs: 15 * MINUTE });
  });
});

it('a player of both squads can only be in the lineup of one', () => {
  const player: DraftPlayer = {
    playerId: 'p1',
    name: 'Banda',
    part: 'starting',
    shirt: '9',
    position: null,
  };
  const match = { timeline: [] };
  const draft = { home: [player], away: [{ ...player, part: 'bench' as const }] };
  expect(problemOf(football, match, draft, 'home')).toEqual({ kind: 'otherTeam', player });
  const alone = { ...draft, away: [{ ...player, part: 'out' as const }] };
  expect(problemOf(football, match, alone, 'home')).toBeNull();
});
