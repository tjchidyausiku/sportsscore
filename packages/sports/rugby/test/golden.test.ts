import { describe, expect, it } from 'vitest';
import { computeStandings, reduceMatch } from '@ss/sport-engine';
import type { CompletedMatch, FantasyContext, MatchEventInput, PlayerLine } from '@ss/sport-engine';
import { rugby } from '../src';

const m = (
  id: string,
  day: number,
  h: string,
  hs: number,
  ht: number,
  a: string,
  as: number,
  at: number,
): CompletedMatch => ({
  id,
  homeTeamId: h,
  awayTeamId: a,
  kickoffAt: `2026-01-${String(day).padStart(2, '0')}T15:00:00Z`,
  home: { score: hs, tries: ht },
  away: { score: as, tries: at },
});

describe('rugby golden table', () => {
  const t = computeStandings({
    config: rugby.table,
    variables: rugby.matchVariables,
    teams: ['R1', 'R2', 'R3'].map((id) => ({ id, name: id })),
    matches: [m('1', 1, 'R1', 31, 5, 'R2', 24, 4), m('2', 2, 'R2', 20, 2, 'R3', 20, 2), m('3', 3, 'R3', 10, 1, 'R1', 25, 3)],
  });
  const row = (id: string) => t.overall.find((r) => r.teamId === id)!.values;

  it('computes the hand-calculated rows', () => {
    expect(row('R1')).toMatchObject({ P: 2, W: 2, PF: 56, PA: 34, PD: 22, TF: 8, TB: 1, LB: 0, PTS: 9 });
    expect(row('R2')).toMatchObject({ P: 2, D: 1, L: 1, PF: 44, PA: 51, PD: -7, TF: 6, TB: 1, LB: 1, PTS: 4 });
    expect(row('R3')).toMatchObject({ P: 2, D: 1, L: 1, PF: 30, PA: 45, PD: -15, TF: 3, TB: 0, LB: 0, PTS: 2 });
  });
  it('orders R1, R2, R3', () => {
    expect(t.overall.map((r) => r.teamId)).toEqual(['R1', 'R2', 'R3']);
  });
});

describe('rugby match reduction', () => {
  it('5 tries + 3 conversions = 31 points, 5 tries', () => {
    const events: MatchEventInput[] = [];
    let seq = 1;
    for (let i = 0; i < 5; i++) {
      events.push({ id: `t${i}`, seq: seq++, type: 'try', side: 'home', playerId: 'h1', clockMs: seq * 1000 });
    }
    for (let i = 0; i < 3; i++) {
      events.push({ id: `c${i}`, seq: seq++, type: 'conversion', side: 'home', playerId: 'h2', clockMs: seq * 1000 });
    }
    const r = reduceMatch(rugby, {
      lineups: {
        home: [
          { playerId: 'h1', starter: true, position: 'WING' },
          { playerId: 'h2', starter: true, position: 'FLYHALF' },
        ],
        away: [],
      },
      events,
    });
    expect(r.home).toEqual({ score: 31, tries: 5 });
    expect(r.away).toEqual({ score: 0, tries: 0 });
  });

  it('a penalty try needs no player and counts 7 and one try', () => {
    const r = reduceMatch(rugby, {
      lineups: { home: [], away: [] },
      events: [{ id: 'e', seq: 1, type: 'penaltyTry', side: 'away', clockMs: 1000 }],
    });
    expect(r.away).toEqual({ score: 7, tries: 1 });
  });
});

describe('rugby fantasy', () => {
  const line = (over: Partial<PlayerLine>): PlayerLine => ({
    playerId: 'p',
    side: 'home',
    minutesPlayed: 0,
    sentOff: false,
    stats: {},
    ...over,
  });
  const ctx: FantasyContext = { group: 'BACK', sideConceded: 0, outcome: 'W' };
  it('BACK, 80 min, 2 tries, 1 conversion = 24', () => {
    expect(rugby.fantasy.pointsFor(line({ minutesPlayed: 80, stats: { tries: 2, conversions: 1 } }), ctx)).toBe(24);
  });
  it('0 minutes earns nothing; under 40 gets 1', () => {
    expect(rugby.fantasy.pointsFor(line({}), ctx)).toBe(0);
    expect(rugby.fantasy.pointsFor(line({ minutesPlayed: 20 }), ctx)).toBe(1);
  });
  it('kicks and cards', () => {
    const stats = { penaltyGoals: 2, dropGoals: 1, yellowCards: 1, redCards: 1 };
    expect(rugby.fantasy.pointsFor(line({ minutesPlayed: 40, stats }), ctx)).toBe(2 + 6 + 3 - 2 - 5);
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
    const r = reduceMatch(rugby, { lineups, events: [red, sub] });
    const b = r.players.find((p) => p.playerId === 'b');
    expect(b).toMatchObject({ sentOff: true, minutesPlayed: 0, stats: { redCards: 1 } });
  });
});
