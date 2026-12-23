import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatInZone, localDateTimeToUtc, localParts } from '../src/index';

describe('formatInZone', () => {
  it('shows Harare local time on a 24-hour clock', () => {
    expect(formatInZone(new Date('2026-12-21T13:00:00Z'), 'Africa/Harare', 'en-ZW')).toContain('15:00');
  });
  it('is zone-aware', () => {
    expect(formatInZone(new Date('2026-12-21T13:00:00Z'), 'UTC', 'en')).toContain('13:00');
  });
});

describe('localDateTimeToUtc', () => {
  it('converts Harare local time (UTC+2)', () => {
    expect(localDateTimeToUtc('2027-03-06', '15:00', 'Africa/Harare').toISOString()).toBe('2027-03-06T13:00:00.000Z');
  });
  it('handles UTC', () => {
    expect(localDateTimeToUtc('2027-03-06', '00:00', 'UTC').toISOString()).toBe('2027-03-06T00:00:00.000Z');
  });
  it('moves a skipped DST local time forward by the gap', () => {
    expect(localDateTimeToUtc('2027-03-14', '02:30', 'America/New_York').toISOString()).toBe('2027-03-14T07:30:00.000Z');
  });
  it('takes the first occurrence of a repeated local time', () => {
    expect(localDateTimeToUtc('2027-11-07', '01:30', 'America/New_York').toISOString()).toBe('2027-11-07T05:30:00.000Z');
  });
  it('handles ordinary DST-zone times on both sides', () => {
    expect(localDateTimeToUtc('2027-07-01', '12:00', 'America/New_York').toISOString()).toBe('2027-07-01T16:00:00.000Z');
    expect(localDateTimeToUtc('2027-12-01', '12:00', 'America/New_York').toISOString()).toBe('2027-12-01T17:00:00.000Z');
  });
  it('accepts 23:59 and leap day', () => {
    expect(localDateTimeToUtc('2028-02-29', '23:59', 'UTC').toISOString()).toBe('2028-02-29T23:59:00.000Z');
  });
  it.each([
    ['2027-02-30', '15:00', 'UTC'],
    ['2027-02-29', '15:00', 'UTC'],
    ['2027-13-01', '15:00', 'UTC'],
    ['2027-1-01', '15:00', 'UTC'],
    ['2027-03-06', '24:00', 'UTC'],
    ['2027-03-06', '9:00', 'UTC'],
    ['2027-03-06', '12:60', 'UTC'],
    ['2027-03-06', '12:00:00', 'UTC'],
    ['2027-03-06', '15:00', 'Mars/Phobos'],
    ['2027-03-06', '15:00', ''],
  ])('rejects %s %s %s with RangeError', (d, t, z) => {
    expect(() => localDateTimeToUtc(d, t, z)).toThrow(RangeError);
  });
});

describe('localParts', () => {
  it('shows the date and time as seen in the zone', () => {
    expect(localParts(new Date('2027-03-06T13:00:00.000Z'), 'Africa/Harare')).toEqual({
      date: '2027-03-06',
      time: '15:00',
    });
    // Crosses midnight in the zone.
    expect(localParts(new Date('2027-03-06T23:30:00.000Z'), 'Africa/Harare')).toEqual({
      date: '2027-03-07',
      time: '01:30',
    });
  });

  it('shows midnight as 00:00 (24-hour clock)', () => {
    expect(localParts(new Date('2027-03-05T22:00:00.000Z'), 'Africa/Harare')).toEqual({
      date: '2027-03-06',
      time: '00:00',
    });
  });
});

describe('on an engine that ignores hourCycle', () => {
  const Real = Intl.DateTimeFormat;
  afterEach(() => vi.unstubAllGlobals());

  /** The functions as they are where `options` win over the hour cycle that was asked for. */
  async function withClock(options: Intl.DateTimeFormatOptions) {
    vi.stubGlobal('Intl', {
      ...Intl,
      DateTimeFormat: function (locale: string, asked: Intl.DateTimeFormatOptions) {
        return new Real(locale, { ...asked, hourCycle: undefined, ...options });
      },
    });
    vi.resetModules();
    return import('../src/time');
  }

  it.each([
    ['a 12-hour clock', { hour12: true }],
    ['a clock that writes midnight as 24', { hourCycle: 'h24' }],
  ] as const)('is right with %s', async (_, options) => {
    const time = await withClock(options);
    const at = (iso: string) => time.localParts(new Date(iso), 'Africa/Harare');
    expect(at('2027-03-06T13:00:00Z')).toEqual({ date: '2027-03-06', time: '15:00' });
    expect(at('2027-03-06T01:05:00Z')).toEqual({ date: '2027-03-06', time: '03:05' });
    expect(at('2027-03-06T10:30:00Z')).toEqual({ date: '2027-03-06', time: '12:30' });
    expect(at('2027-03-05T22:00:00Z')).toEqual({ date: '2027-03-06', time: '00:00' });
    const utc = (clock: string) =>
      time.localDateTimeToUtc('2027-03-06', clock, 'Africa/Harare').toISOString();
    expect(utc('15:00')).toBe('2027-03-06T13:00:00.000Z');
    expect(utc('00:00')).toBe('2027-03-05T22:00:00.000Z');
    expect(utc('12:00')).toBe('2027-03-06T10:00:00.000Z');
  });
});

it('makes one formatter for each timezone, as they are slow to make', async () => {
  const Real = Intl.DateTimeFormat;
  const made = vi.fn();
  vi.stubGlobal('Intl', {
    ...Intl,
    DateTimeFormat: function (...args: ConstructorParameters<typeof Real>) {
      made();
      return new Real(...args);
    },
  });
  vi.resetModules();
  const time = await import('../src/time');
  for (let hour = 10; hour < 20; hour++) {
    time.localParts(new Date(`2027-03-06T${hour}:00:00Z`), 'Africa/Harare');
    time.localParts(new Date(`2027-03-06T${hour}:00:00Z`), 'UTC');
  }
  expect(made).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});
