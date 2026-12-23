import { addDays, isRealDate, roundKickoff, startOfDay } from './fixture-time';

describe('addDays (calendar days)', () => {
  it('adds across month, year and leap-day boundaries', () => {
    expect(addDays('2027-03-06', 7)).toBe('2027-03-13');
    expect(addDays('2027-12-30', 3)).toBe('2028-01-02');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2027-03-06', 0)).toBe('2027-03-06');
  });
});

describe('isRealDate', () => {
  it.each([
    ['2027-03-06', true],
    ['2028-02-29', true],
    ['2027-02-29', false],
    ['2027-02-30', false],
    ['2027-13-01', false],
    ['2027-3-6', false],
    ['not a date', false],
  ])('%s -> %s', (value, expected) => {
    expect(isRealDate(value)).toBe(expected);
  });
});

describe('roundKickoff', () => {
  it('uses the zone offset (Harare is UTC+2, no DST)', () => {
    expect(roundKickoff('2027-03-06', 7, 1, '15:00', 'Africa/Harare').toISOString()).toBe(
      '2027-03-06T13:00:00.000Z',
    );
    expect(roundKickoff('2027-03-06', 7, 2, '15:00', 'Africa/Harare').toISOString()).toBe(
      '2027-03-13T13:00:00.000Z',
    );
  });

  it('adds calendar days, not milliseconds, across a DST change', () => {
    // London: GMT until 2027-03-28, BST after. 15:00 local stays 15:00 local.
    const tz = 'Europe/London';
    expect(roundKickoff('2027-03-20', 7, 1, '15:00', tz).toISOString()).toBe(
      '2027-03-20T15:00:00.000Z',
    );
    expect(roundKickoff('2027-03-20', 7, 2, '15:00', tz).toISOString()).toBe(
      '2027-03-27T15:00:00.000Z',
    );
    // 14 days later the clocks have gone forward: 15:00 BST = 14:00Z (not 15:00Z).
    expect(roundKickoff('2027-03-20', 7, 3, '15:00', tz).toISOString()).toBe(
      '2027-04-03T14:00:00.000Z',
    );
  });
});

describe('startOfDay', () => {
  it.each([
    // 23:30 UTC is already the next day in Harare (UTC+2, no DST).
    ['Africa/Harare', '2026-07-01T21:59:59.999Z', '2026-06-30T22:00:00.000Z'],
    ['Africa/Harare', '2026-07-01T22:00:00.000Z', '2026-07-01T22:00:00.000Z'],
    // London puts its clocks forward at 01:00 on 29 March: midnight is still GMT,
    // while the next day starts in BST.
    ['Europe/London', '2026-03-29T15:00:00.000Z', '2026-03-29T00:00:00.000Z'],
    ['Europe/London', '2026-03-30T15:00:00.000Z', '2026-03-29T23:00:00.000Z'],
    // And back at 02:00 on 25 October: the day started in BST.
    ['Europe/London', '2026-10-25T15:00:00.000Z', '2026-10-24T23:00:00.000Z'],
    // Cairo goes from 00:00 to 01:00 on 24 April: the day starts at 01:00.
    ['Africa/Cairo', '2026-04-24T12:00:00.000Z', '2026-04-23T22:00:00.000Z'],
  ])('%s at %s -> %s', (zone, now, expected) => {
    expect(startOfDay(new Date(now), zone).toISOString()).toBe(expected);
  });
});
