import { basketball, football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import { clockAt, type ClockState } from '../src';
import { HOUR, MINUTE } from './fixtures';

const T = 1_800_000_000_000;
const state = (fields: Partial<ClockState> = {}): ClockState => ({
  period: 1,
  running: true,
  periodEnded: false,
  elapsedMs: 0,
  anchorAt: T,
  ...fields,
});

describe('clockAt', () => {
  it('the clock is right after 20 minutes closed', () => {
    expect(clockAt(football, state(), T + 20 * MINUTE)).toEqual({
      period: 1,
      elapsedMs: 20 * MINUTE,
      clockMs: 20 * MINUTE,
      label: '20:00',
    });
  });

  it('counts up through stoppage time, and starts the second half at 45:00', () => {
    const at = T + 47 * MINUTE + 10_999;
    expect(clockAt(football, state(), at).label).toBe('47:10');
    expect(clockAt(football, state({ period: 2 }), at)).toMatchObject({
      period: 2,
      clockMs: 92 * MINUTE + 10_999,
      label: '92:10',
    });
    expect(clockAt(football, state({ period: 4 }), T + MINUTE).label).toBe('106:00');
  });

  it('counts down to 00:00 and stays there in stoppage time', () => {
    const label = (elapsedMs: number) =>
      clockAt(basketball, state({ running: false, elapsedMs }), T).label;
    expect(label(0)).toBe('10:00');
    expect(label(1)).toBe('10:00');
    expect(label(1_000)).toBe('09:59');
    // Only a period that is over shows 00:00.
    expect(label(10 * MINUTE - 1)).toBe('00:01');
    expect(label(10 * MINUTE)).toBe('00:00');
    expect(label(12 * MINUTE)).toBe('00:00');
    expect(clockAt(basketball, state({ period: 5 }), T).label).toBe('05:00');
  });

  it("shows a period's starting label before it starts", () => {
    const stopped = { running: false };
    expect(clockAt(football, state({ ...stopped, period: 0 }), T)).toEqual({
      period: 0,
      elapsedMs: 0,
      clockMs: 0,
      label: '00:00',
    });
    expect(clockAt(basketball, state({ ...stopped, period: 0 }), T).label).toBe('10:00');
    expect(clockAt(football, state({ ...stopped, period: 2 }), T + HOUR).label).toBe('45:00');
  });

  it('a paused clock stands still', () => {
    const paused = state({ running: false, elapsedMs: 19 * MINUTE });
    expect(clockAt(football, paused, T + HOUR).label).toBe('19:00');
  });

  it("never goes negative when the phone's clock jumps back", () => {
    expect(clockAt(football, state(), T - 2 * HOUR).elapsedMs).toBe(0);
    expect(clockAt(football, state({ elapsedMs: 5 * MINUTE }), T - HOUR).label).toBe('05:00');
  });

  it('a clock forgotten for days has run for 3 hours, as on the server', () => {
    const later = clockAt(football, state({ elapsedMs: MINUTE }), T + 72 * HOUR);
    expect(later.elapsedMs).toBe(3 * HOUR + MINUTE);
  });
});
