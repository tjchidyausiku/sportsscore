import { describe, expect, it } from 'vitest';
import { MatchError, computeStandings, reduceMatch } from '@ss/sport-engine';
import type { CompletedMatch, FantasyContext, PlayerLine } from '@ss/sport-engine';
import { netball } from '../src';

const m = (id: string, day: number, h: string, hs: number, a: string, as: number): CompletedMatch => ({
  id,
  homeTeamId: h,
  awayTeamId: a,
  kickoffAt: `2026-01-${String(day).padStart(2, '0')}T15:00:00Z`,
  home: { score: hs },
  away: { score: as },
});

describe('netball golden table', () => {
  const t = computeStandings({
    config: netball.table,
    variables: netball.matchVariables,
    teams: ['N1', 'N2', 'N3'].map((id) => ({ id, name: id })),
    matches: [m('1', 1, 'N1', 45, 'N2', 40), m('2', 2, 'N2', 38, 'N3', 38), m('3', 3, 'N3', 30, 'N1', 50)],
  });
  const row = (id: string) => t.overall.find((r) => r.teamId === id)!.values;

  it('computes PTS and GD', () => {
    expect(row('N1')).toMatchObject({ PTS: 4, GD: 25 });
    expect(row('N2')).toMatchObject({ PTS: 1, GD: -5 });
    expect(row('N3')).toMatchObject({ PTS: 1, GD: -20 });
  });
  it('orders N1, N2, N3', () => {
    expect(t.overall.map((r) => r.teamId)).toEqual(['N1', 'N2', 'N3']);
  });
});

describe('netball scoring positions', () => {
  const run = (position: string) =>
    reduceMatch(netball, {
      lineups: { home: [{ playerId: 'p', starter: true, position }], away: [] },
      events: [{ id: 'e', seq: 1, type: 'goal', side: 'home', playerId: 'p', clockMs: 1000 }],
    });
  it('GS and GA may score', () => {
    expect(run('GS').home.score).toBe(1);
    expect(run('GA').home.score).toBe(1);
  });
  it('a goal by a WA throws results.positionCannotScore', () => {
    expect(() => run('WA')).toThrow(MatchError);
    expect(() => run('WA')).toThrow('results.positionCannotScore');
  });
});

describe('netball fantasy', () => {
  const line = (over: Partial<PlayerLine>): PlayerLine => ({
    playerId: 'p',
    side: 'home',
    minutesPlayed: 0,
    sentOff: false,
    stats: {},
    ...over,
  });
  const ctx: FantasyContext = { group: 'GS', sideConceded: 0, outcome: 'W' };
  it('GS, 60 min, 30 goals, 5 missed shots = 56', () => {
    expect(netball.fantasy.pointsFor(line({ minutesPlayed: 60, stats: { goals: 30, missedShots: 5 } }), ctx)).toBe(56);
  });
  it('0 minutes earns nothing; intercepts and rebounds count', () => {
    expect(netball.fantasy.pointsFor(line({}), ctx)).toBe(0);
    expect(netball.fantasy.pointsFor(line({ minutesPlayed: 10, stats: { intercepts: 2, rebounds: 1 } }), ctx)).toBe(1 + 10 + 3);
  });
});
