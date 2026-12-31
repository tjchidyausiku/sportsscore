import type { SportDefinition } from '../../src';

/** Test-only sport definition used by the match reducer tests. */
export const miniSport: SportDefinition = {
  key: 'mini',
  version: 1,
  nameKey: 'sports.mini',
  clock: 'up',
  notify: 'everyScore',
  leaders: [{ stat: 'goals', labelKey: 'leaders.goals' }],
  periods: { count: 2, minutes: 45 },
  positions: [{ key: 'any', labelKey: 'positions.any', group: 'all' }],
  actions: [
    {
      key: 'goal',
      labelKey: 'actions.goal',
      requiresPlayer: true,
      secondary: 'assist',
      effects: { score: 1, player: { goals: 1 }, secondaryPlayer: { assists: 1 } },
    },
    {
      key: 'own-goal',
      labelKey: 'actions.ownGoal',
      requiresPlayer: true,
      secondary: null,
      effects: { opponentScore: 1, player: { ownGoals: 1 } },
    },
    {
      key: 'sub',
      labelKey: 'actions.sub',
      requiresPlayer: true,
      secondary: 'subOn',
      substitution: true,
      effects: {},
    },
    {
      key: 'red',
      labelKey: 'actions.red',
      requiresPlayer: true,
      secondary: null,
      sendOff: true,
      effects: { player: { reds: 1 } },
    },
    {
      key: 'foul',
      labelKey: 'actions.foul',
      requiresPlayer: false,
      secondary: null,
      effects: { side: { fouls: 1 } },
    },
  ],
  sideFields: ['fouls'],
  allowsDraw: true,
  matchVariables: (side, opp) => ({ F: side.score, A: opp.score }),
  table: { columns: [], sort: [] },
  fantasy: { pointsFor: () => 0 },
};
