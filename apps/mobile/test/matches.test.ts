import { groupMatches } from '@/scoring/matches';
import { fixture, org } from './server';

const HARARE = org('o1', 'Harare League', ['SCORER']);
const at = (iso: string) => Date.parse(iso);
/** Titles of the days and the ids under them. */
const shape = (sections: ReturnType<typeof groupMatches>) =>
  sections.map((s) => [s.when, s.date, ...s.data.map((m) => m.fixture.id)]);

it('puts today first, then what is coming, then past days with the latest first', () => {
  const match = (id: string, kickoff: string) => ({
    org: HARARE,
    fixture: fixture(id, 'A', 'B', kickoff),
  });
  const sections = groupMatches(
    [
      match('last-week', '2026-12-17T13:00:00Z'),
      match('yesterday', '2026-12-22T13:00:00Z'),
      match('evening', '2026-12-23T17:00:00Z'),
      match('morning', '2026-12-23T08:00:00Z'),
      match('tomorrow', '2026-12-24T13:00:00Z'),
      match('sunday', '2026-12-27T13:00:00Z'),
    ],
    at('2026-12-23T12:00:00Z'),
  );
  expect(shape(sections)).toEqual([
    ['today', '2026-12-23', 'morning', 'evening'],
    ['tomorrow', '2026-12-24', 'tomorrow'],
    ['date', '2026-12-27', 'sunday'],
    ['yesterday', '2026-12-22', 'yesterday'],
    ['date', '2026-12-17', 'last-week'],
  ]);
});

it("takes the day from the organisation's timezone, not from the phone's", () => {
  // Half past midnight in Harare is still the day before in UTC.
  const match = { org: HARARE, fixture: fixture('f', 'A', 'B', '2026-12-23T22:30:00Z') };
  expect(shape(groupMatches([match], at('2026-12-23T12:00:00Z')))).toEqual([
    ['tomorrow', '2026-12-24', 'f'],
  ]);
  expect(shape(groupMatches([match], at('2026-12-23T22:05:00Z')))).toEqual([
    ['today', '2026-12-24', 'f'],
  ]);
});
