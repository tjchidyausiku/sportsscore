import { describe, expect, it } from 'vitest';
import { computeStandings, createSportRegistry, reduceMatch } from '@ss/sport-engine';
import type { SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '../src';

const tugofwar: SportDefinition = {
  key: 'tugofwar',
  version: 1,
  nameKey: 'sports.tugofwar',
  clock: 'up',
  notify: 'everyScore',
  leaders: [{ stat: 'pulls', labelKey: 'sports.tugofwar.leader.pulls' }],
  periods: { count: 1, minutes: 10 },
  positions: [{ key: 'anchor', labelKey: 'sports.tugofwar.position.anchor', group: 'anchor' }],
  actions: [
    {
      key: 'pull',
      labelKey: 'sports.tugofwar.action.pull',
      requiresPlayer: true,
      secondary: null,
      effects: { score: 1, player: { pulls: 1 } },
    },
  ],
  sideFields: [],
  allowsDraw: true,
  matchVariables: () => ({}),
  table: {
    columns: [
      ...['P', 'W', 'D', 'L', 'F', 'A'].map((key) => ({
        key,
        labelKey: `sports.tugofwar.column.${key}`,
        kind: 'sum' as const,
        expr: key,
        format: 'int' as const,
      })),
      {
        key: 'PTS',
        labelKey: 'sports.tugofwar.column.PTS',
        kind: 'sum' as const,
        expr: 'W*2',
        format: 'int' as const,
      },
    ],
    sort: [{ column: 'PTS', dir: 'desc' }, { tieBreaker: 'name' }],
  },
  fantasy: { pointsFor: (line) => line.stats['pulls'] ?? 0 },
};

describe('extensibility: a new sport needs no other code changes', () => {
  const registry = createSportRegistry([...SPORTS.list(), tugofwar]);

  it('registers alongside the real sports', () => {
    expect(registry.list().map((s) => s.key)).toEqual([
      'basketball',
      'football',
      'netball',
      'rugby',
      'tugofwar',
    ]);
  });

  it('reduces a match, computes a table and scores fantasy', () => {
    const def = registry.get('tugofwar')!;
    const events = [1, 2, 3].map((n) => ({
      id: `e${n}`,
      seq: n,
      type: 'pull',
      side: 'home' as const,
      playerId: 'h1',
      clockMs: n * 1000,
    }));
    const summary = reduceMatch(def, {
      lineups: {
        home: [{ playerId: 'h1', starter: true, position: 'anchor' }],
        away: [{ playerId: 'a1', starter: true, position: 'anchor' }],
      },
      events,
    });
    expect(summary.home.score).toBe(3);

    const table = computeStandings({
      config: def.table,
      variables: def.matchVariables,
      teams: [
        { id: 'H', name: 'H' },
        { id: 'A', name: 'A' },
      ],
      matches: [
        {
          id: 'm1',
          homeTeamId: 'H',
          awayTeamId: 'A',
          kickoffAt: '2026-01-01T10:00:00Z',
          home: summary.home,
          away: summary.away,
        },
      ],
    });
    expect(table.overall.map((r) => [r.teamId, r.values['PTS']])).toEqual([
      ['H', 2],
      ['A', 0],
    ]);

    const h1 = summary.players.find((p) => p.playerId === 'h1')!;
    expect(def.fantasy.pointsFor(h1, { group: 'anchor', sideConceded: 0, outcome: 'W' })).toBe(3);
  });
});
