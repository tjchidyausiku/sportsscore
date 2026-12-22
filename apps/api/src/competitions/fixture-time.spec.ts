import { addDays, isRealDate, localParts, roundKickoff } from './fixture-time';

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
