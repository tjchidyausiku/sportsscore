import type { SportDefinition } from '../../src';
import { miniSport } from './mini-sport';

/** Test-only: two 45-minute halves with 15-minute extra time, and positions that change. */
export const footballLike: SportDefinition = {
  ...miniSport,
  key: 'footballlike',
  periods: { count: 2, minutes: 45, overtimeMinutes: 15 },
  positions: ['GS', 'WA'].map((key) => ({ key, labelKey: `positions.${key}`, group: key })),
  actions: [
    ...miniSport.actions,
    {
      key: 'shot',
      labelKey: 'actions.shot',
      requiresPlayer: true,
      secondary: null,
      allowedPositions: ['GS'],
      effects: { score: 1, player: { goals: 1 } },
    },
    {
      key: 'move',
      labelKey: 'actions.move',
      requiresPlayer: true,
      secondary: null,
      setsPosition: true,
      effects: {},
    },
  ],
};
