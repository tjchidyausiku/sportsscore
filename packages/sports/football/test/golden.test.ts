import { describe, expect, it } from 'vitest';
import { computeStandings, reduceMatch } from '@ss/sport-engine';
import type { CompletedMatch, FantasyContext, PlayerLine } from '@ss/sport-engine';
import { football } from '../src';

const m = (id: string, day: number, h: string, hs: number, a: string, as: number): CompletedMatch => ({
  id,
  homeTeamId: h,
  awayTeamId: a,
  kickoffAt: `2026-01-${String(day).padStart(2, '0')}T15:00:00Z`,
  home: { score: hs },
  away: { score: as },
});

describe('football golden table', () => {
  const t = computeStandings({
    config: football.table,
    variables: football.matchVariables,
    teams: ['A', 'B', 'C', 'D'].map((id) => ({ id, name: id })),
    matches: [
      m('1', 1, 'A', 2, 'B', 0),
      m('2', 2, 'C', 1, 'D', 1),
      m('3', 3, 'A', 1, 'C', 1),
      m('4', 4, 'B', 3, 'D', 1),
      m('5', 5, 'D', 0, 'A', 2),
      m('6', 6, 'B', 2, 'C', 2),
    ],
  });
  const row = (id: string) => t.overall.find((r) => r.teamId === id)!.values;

  it('computes the hand-calculated rows', () => {
    expect(row('A')).toMatchObject({ P: 3, W: 2, D: 1, L: 0, F: 5, A: 1, GD: 4, PTS: 7 });
    expect(row('B')).toMatchObject({ P: 3, W: 1, D: 1, L: 1, F: 5, A: 5, GD: 0, PTS: 4 });
    expect(row('C')).toMatchObject({ P: 3, W: 0, D: 3, L: 0, F: 4, A: 4, GD: 0, PTS: 3 });
    expect(row('D')).toMatchObject({ P: 3, W: 0, D: 1, L: 2, F: 2, A: 6, GD: -4, PTS: 1 });
  });
  it('orders A, B, C, D', () => {
    expect(t.overall.map((r) => r.teamId)).toEqual(['A', 'B', 'C', 'D']);
  });
});

const line = (over: Partial<PlayerLine>): PlayerLine => ({
  playerId: 'p',
  side: 'home',
  minutesPlayed: 0,
  sentOff: false,
  stats: {},
  ...over,
});
const ctx = (over: Partial<FantasyContext> = {}): FantasyContext => ({
  group: 'DEF',
  sideConceded: 0,
  outcome: 'W',
  ...over,
});

describe('football fantasy', () => {
  const pts = (l: PlayerLine, c: FantasyContext) => football.fantasy.pointsFor(l, c);
  it('DEF, 90 min, 1 goal, clean sheet = 12', () => {
    expect(pts(line({ minutesPlayed: 90, stats: { goals: 1 } }), ctx())).toBe(12);
  });
  it('0 minutes earns nothing, even with a clean sheet', () => {
    expect(pts(line({ minutesPlayed: 0 }), ctx())).toBe(0);
  });
  it('under 60 minutes: 1 appearance point, no clean sheet', () => {
    expect(pts(line({ minutesPlayed: 30 }), ctx())).toBe(1);
  });
  it('every 3 saves is 1 point (floor)', () => {
    expect(pts(line({ minutesPlayed: 90, stats: { saves: 8 } }), ctx({ group: 'GK', sideConceded: 1 }))).toBe(2 + 2);
  });
  it('MID goal 5, FWD goal 4, assist 3, MID clean sheet 1, FWD none', () => {
    expect(pts(line({ minutesPlayed: 90, stats: { goals: 1, assists: 1 } }), ctx({ group: 'MID' }))).toBe(2 + 5 + 3 + 1);
    expect(pts(line({ minutesPlayed: 90, stats: { goals: 1 } }), ctx({ group: 'FWD' }))).toBe(2 + 4);
  });
  it('penalties for misses, cards and own goals', () => {
    const stats = { penaltyMisses: 1, yellowCards: 1, redCards: 1, ownGoals: 1 };
    expect(pts(line({ minutesPlayed: 90, stats }), ctx({ group: 'FWD', sideConceded: 1 }))).toBe(2 - 2 - 1 - 3 - 2);
  });
});

describe('football match reduction', () => {
  const lineups = {
    home: [{ playerId: 'h', starter: true, position: 'DEF' }],
    away: [{ playerId: 'a', starter: true, position: 'FWD' }],
  };
  it('an own goal gives the opponent the goal', () => {
    const r = reduceMatch(football, {
      lineups,
      events: [{ id: 'e', seq: 1, type: 'ownGoal', side: 'home', playerId: 'h', clockMs: 600000 }],
    });
    expect(r.home.score).toBe(0);
    expect(r.away.score).toBe(1);
    expect(r.players.find((p) => p.playerId === 'h')?.stats).toMatchObject({ ownGoals: 1 });
  });
  it('a red card sets sentOff and stops minutes', () => {
    const r = reduceMatch(football, {
      lineups,
      events: [{ id: 'e', seq: 1, type: 'redCard', side: 'home', playerId: 'h', clockMs: 30 * 60000 }],
    });
    const h = r.players.find((p) => p.playerId === 'h');
    expect(h?.sentOff).toBe(true);
    expect(h?.minutesPlayed).toBe(30);
    expect(r.players.find((p) => p.playerId === 'a')?.minutesPlayed).toBe(90);
  });
});

describe('a red card for somebody on the bench', () => {
  const lineups = {
    home: [
      { playerId: 'h', starter: true },
      { playerId: 'b', starter: false },
    ],
    away: [{ playerId: 'a', starter: true }],
  };
  const red = { id: 'r', seq: 1, type: 'redCard', side: 'home' as const, playerId: 'b', clockMs: 60000 };
  it('is accepted, and keeps them from coming on', () => {
    const sub = { ...red, id: 's', seq: 2, type: 'substitution', playerId: 'h', secondaryPlayerId: 'b' };
    const r = reduceMatch(football, { lineups, events: [red, sub] });
    const b = r.players.find((p) => p.playerId === 'b');
    expect(b).toMatchObject({ sentOff: true, minutesPlayed: 0, stats: { redCards: 1 } });
  });
});
