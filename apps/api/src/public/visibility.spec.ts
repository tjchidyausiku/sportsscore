import { isPubliclyNamed } from './visibility';

const TODAY = '2026-12-23';
const day = (date: string | null) => (date === null ? null : new Date(`${date}T00:00:00.000Z`));

function named(
  showPlayers: boolean,
  hiddenFromPublic: boolean,
  dateOfBirth: string | null,
  inAgeGroupTeam: boolean,
  today = TODAY,
  wasInAgeGroupTeam = false,
): boolean {
  return isPubliclyNamed(
    { dateOfBirth: day(dateOfBirth), hiddenFromPublic, wasInAgeGroupTeam },
    { showPlayers, inAgeGroupTeam, today },
  );
}

describe('isPubliclyNamed', () => {
  it.each([
    // showPlayers, hidden, date of birth, in an age-group team, named
    [false, false, '1990-01-01', false, false],
    [true, false, '1990-01-01', true, true],
    [true, true, '1990-01-01', false, false],
    [true, false, '2008-12-23', false, true],
    [true, false, '2008-12-24', false, false],
    [true, false, null, false, true],
    [true, false, null, true, false],
    [false, false, null, false, false],
    [true, true, null, false, false],
  ])('shown %s, hidden %s, born %s, age group %s -> %s', (shown, hidden, born, group, expected) => {
    expect(named(shown, hidden, born, group)).toBe(expected);
  });

  it.each([
    [null, false],
    ['1990-01-01', true],
    ['2014-01-01', false],
  ])('marked as once in an age-group team, born %s -> %s', (born, expected) => {
    expect(named(true, false, born, false, TODAY, true)).toBe(expected);
  });

  it.each([
    ['2026-02-28', false],
    ['2026-03-01', true],
    ['2028-02-28', true],
  ])('someone born on 29 February 2008, on %s -> %s', (today, expected) => {
    expect(named(true, false, '2008-02-29', false, today)).toBe(expected);
  });

  it('never names someone whose date of birth makes no sense', () => {
    expect(named(true, false, '2030-01-01', false)).toBe(false);
    for (const dateOfBirth of [new Date(NaN), new Date('+010000-01-01T00:00:00.000Z')]) {
      expect(
        isPubliclyNamed(
          { dateOfBirth, hiddenFromPublic: false, wasInAgeGroupTeam: false },
          { showPlayers: true, inAgeGroupTeam: false, today: TODAY },
        ),
      ).toBe(false);
    }
  });
});
