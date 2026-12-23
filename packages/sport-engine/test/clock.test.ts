import { describe, expect, it } from 'vitest';
import { MatchError, matchMinute, periodOf, periodWindow } from '../src';
import { footballLike } from './fixtures/football-like';
import { miniSport } from './fixtures/mini-sport';

const MIN = 60000;
const at = (minutes: number, seconds = 0): number => minutes * MIN + seconds * 1000;

describe('periodWindow', () => {
  it('gives the nominal start and length of regulation and extra-time periods', () => {
    expect(periodWindow(footballLike, 1)).toEqual({ startMs: 0, lengthMs: at(45) });
    expect(periodWindow(footballLike, 2)).toEqual({ startMs: at(45), lengthMs: at(45) });
    expect(periodWindow(footballLike, 3)).toEqual({ startMs: at(90), lengthMs: at(15) });
    expect(periodWindow(footballLike, 4)).toEqual({ startMs: at(105), lengthMs: at(15) });
  });

  it('throws results.invalidPeriod below 1, between periods, or without extra time', () => {
    for (const [def, period] of [
      [footballLike, 0],
      [footballLike, -1],
      [footballLike, 1.5],
      [footballLike, Number.NaN],
      [miniSport, 3],
    ] as const) {
      expect(() => periodWindow(def, period)).toThrow(MatchError);
      expect(() => periodWindow(def, period)).toThrow('results.invalidPeriod');
    }
  });
});

describe('periodOf', () => {
  it('a clock on a boundary belongs to the period that is ending', () => {
    expect(periodOf(footballLike, 0)).toBe(1);
    expect(periodOf(footballLike, at(45))).toBe(1);
    expect(periodOf(footballLike, at(45) + 1)).toBe(2);
    expect(periodOf(footballLike, at(90))).toBe(2);
    expect(periodOf(footballLike, at(90) + 1)).toBe(3);
    expect(periodOf(footballLike, at(105) + 1)).toBe(4);
  });

  it('stays in the last period when the sport has no extra time', () => {
    expect(periodOf(miniSport, at(100))).toBe(2);
  });
});

describe('matchMinute', () => {
  it.each([
    [1, at(44, 30), 45, 0],
    [1, at(47, 10), 45, 3],
    [2, at(45), 46, 0],
    [2, at(93), 90, 4],
    [undefined, at(93), 94, 0],
    [null, at(93), 94, 0],
    [2, at(44), 46, 0],
  ])('period %s at %i ms', (period, clockMs, minute, added) => {
    expect(matchMinute(footballLike, { period, clockMs })).toEqual({ minute, added });
  });
});
