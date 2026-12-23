import { describe, expect, it } from 'vitest';
import { computeStandings, reduceMatch } from '@ss/sport-engine';
import type { CompletedMatch, FantasyContext, PlayerLine } from '@ss/sport-engine';
import { basketball } from '../src';

const m = (id: string, day: number, h: string, hs: number, a: string, as: number): CompletedMatch => ({
  id,
  homeTeamId: h,
  awayTeamId: a,
  kickoffAt: `2026-01-${String(day).padStart(2, '0')}T15:00:00Z`,
  home: { score: hs },
  away: { score: as },
});

describe('basketball golden table', () => {
  const t = computeStandings({
    config: basketball.table,
    variables: basketball.matchVariables,
    teams: ['B1', 'B2', 'B3'].map((id) => ({ id, name: id })),
    matches: [m('1', 1, 'B1', 80, 'B2', 75), m('2', 2, 'B2', 90, 'B3', 70), m('3', 3, 'B3', 66, 'B1', 64)],
  });
  it('every team has PTS 3, PCT 0.5, GB 0', () => {
    for (const r of t.overall) expect(r.values).toMatchObject({ PTS: 3, PCT: 0.5, GB: 0 });
  });
  it('orders B2, B1, B3 by h2h score difference', () => {
    expect(t.overall.map((r) => r.teamId)).toEqual(['B2', 'B1', 'B3']);
  });
  it('does not allow draws', () => {
    expect(basketball.allowsDraw).toBe(false);
  });
});

describe('basketball fantasy', () => {
  const line = (over: Partial<PlayerLine>): PlayerLine => ({
    playerId: 'p',
    side: 'home',
    minutesPlayed: 20,
    sentOff: false,
    stats: {},
    ...over,
  });
  const ctx: FantasyContext = { group: 'PG', sideConceded: 0, outcome: 'W' };
  it('20 points, 5 rebounds, 3 assists = 31', () => {
    expect(basketball.fantasy.pointsFor(line({ stats: { points: 20, rebounds: 5, assists: 3 } }), ctx)).toBe(31);
  });
  it('steals, blocks and turnovers; missing stats are 0', () => {
    expect(basketball.fantasy.pointsFor(line({ stats: { steals: 2, blocks: 1, turnovers: 3 } }), ctx)).toBe(6 + 3 - 3);
    expect(basketball.fantasy.pointsFor(line({}), ctx)).toBe(0);
  });
});

describe('basketball match reduction', () => {
  it('a three-pointer scores 3 and credits points, field goal and three-pointer', () => {
    const r = reduceMatch(basketball, {
      lineups: { home: [{ playerId: 'p', starter: true }], away: [] },
      events: [{ id: 'e', seq: 1, type: 'threePointer', side: 'home', playerId: 'p', clockMs: 1000 }],
    });
    expect(r.home.score).toBe(3);
    expect(r.players[0]?.stats).toMatchObject({ points: 3, fieldGoals: 1, threePointers: 1 });
  });
});
