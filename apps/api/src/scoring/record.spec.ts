import { recordHash, type MatchRecord, type RecordEntry, type RecordLineupEntry } from './record';

const goal: RecordEntry = {
  ...{ side: 'home', type: 'goal', playerId: 'p1', secondaryPlayerId: null },
  ...{ position: null, period: 1, clockMs: 60_000 },
};
const card: RecordEntry = { ...goal, side: 'away', type: 'yellow', playerId: 'q1' };
const p1: RecordLineupEntry = {
  side: 'home',
  playerId: 'p1',
  starter: true,
  shirtNumber: 9,
  position: 'FWD',
};
const q1: RecordLineupEntry = {
  ...p1,
  side: 'away',
  playerId: 'q1',
  shirtNumber: null,
  position: null,
};

const RECORD: MatchRecord = {
  teams: { home: 'h', away: 'a' },
  result: { home: { score: 1, tries: 0 }, away: { score: 0, tries: 0 } },
  lineups: [p1, q1],
  entries: [goal, card],
  periods: 2,
  referee: null,
};
const REFEREE = { name: 'R Moyo', appointed: 'R Moyo', team: 'home' } as const;
const of = (change: Partial<MatchRecord>) => recordHash({ ...RECORD, ...change });
const HASH = recordHash(RECORD);

describe('recordHash', () => {
  it('is a SHA-256 that stays what it was: signatures are kept with it', () => {
    expect(HASH).toBe('ac52d454cca5172fd7cd6ef647876bcc8b98f8886e102c301d18e313eb823653');
  });

  it('does not depend on the order of arrival, nor on that of the fields', () => {
    expect(of({ entries: [card, goal], lineups: [q1, p1] })).toBe(HASH);
    expect(of({ result: { away: { tries: 0, score: 0 }, home: { tries: 0, score: 1 } } })).toBe(
      HASH,
    );
    const { type, side, ...rest } = goal;
    expect(of({ entries: [{ ...rest, side, type }, card] })).toBe(HASH);
  });

  it.each<[string, Partial<MatchRecord>]>([
    ['the score', { result: { ...RECORD.result, home: { score: 2, tries: 0 } } }],
    ['what else a side has', { result: { ...RECORD.result, home: { score: 1, tries: 1 } } }],
    ['the sides changed over', { result: { home: RECORD.result.away, away: RECORD.result.home } }],
    ['a team', { teams: { home: 'h', away: 'b' } }],
    ['one entry less', { entries: [goal] }],
    ['the same entry twice', { entries: [goal, goal, card] }],
    ['the minute', { entries: [{ ...goal, clockMs: 60_001 }, card] }],
    ['the period', { entries: [{ ...goal, period: 2 }, card] }],
    ['the action', { entries: [{ ...goal, type: 'ownGoal' }, card] }],
    ['the side of an entry', { entries: [{ ...goal, side: 'away' }, card] }],
    ['the player', { entries: [{ ...goal, playerId: 'p2' }, card] }],
    ['the second player', { entries: [{ ...goal, secondaryPlayerId: 'p2' }, card] }],
    ['the position of an entry', { entries: [{ ...goal, position: 'GK' }, card] }],
    ['one player less', { lineups: [p1] }],
    ['a starter', { lineups: [{ ...p1, starter: false }, q1] }],
    ['a shirt number', { lineups: [{ ...p1, shirtNumber: 10 }, q1] }],
    ['a position', { lineups: [{ ...p1, position: 'GK' }, q1] }],
    ['the periods played', { periods: 3 }],
    ['the referee', { referee: REFEREE }],
  ])('changes with %s', (_, change) => {
    expect(of(change)).not.toBe(HASH);
  });
  it.each<[string, Partial<NonNullable<MatchRecord['referee']>>]>([
    ['another name', { name: 'S Dube' }],
    ['who was appointed', { appointed: null }],
    ['the team on whose phone it was typed', { team: 'away' }],
    ['a league scorer’s phone', { team: null }],
  ])('of the referee it holds %s', (_, change) => {
    expect(of({ referee: { ...REFEREE, ...change } })).not.toBe(of({ referee: REFEREE }));
  });
});
