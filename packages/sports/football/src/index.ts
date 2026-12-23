import type { ActionType, SportDefinition, TableColumn } from '@ss/sport-engine';

const k = 'football';
const pos = (key: string) => ({ key, labelKey: `sports.${k}.position.${key}`, group: key });
const leader = (stat: string) => ({ stat, labelKey: `sports.${k}.leader.${stat}` });
const act = (key: string, rest: Omit<ActionType, 'key' | 'labelKey'>): ActionType => ({
  key,
  labelKey: `sports.${k}.action.${key}`,
  ...rest,
});
const col = (
  key: string,
  kind: TableColumn['kind'],
  expr?: string,
  format: TableColumn['format'] = 'int',
): TableColumn => ({
  key,
  labelKey: `sports.${k}.column.${key}`,
  kind,
  ...(expr === undefined ? {} : { expr }),
  format,
});

export const football: SportDefinition = {
  key: k,
  version: 2,
  nameKey: `sports.${k}`,
  periods: { count: 2, minutes: 45, overtimeMinutes: 15 },
  clock: 'up',
  notify: 'everyScore',
  leaders: [leader('goals'), leader('assists')],
  positions: ['GK', 'DEF', 'MID', 'FWD'].map(pos),
  actions: [
    act('goal', {
      requiresPlayer: true,
      secondary: 'assist',
      effects: { score: 1, player: { goals: 1 }, secondaryPlayer: { assists: 1 } },
    }),
    act('ownGoal', {
      requiresPlayer: true,
      secondary: null,
      effects: { opponentScore: 1, player: { ownGoals: 1 } },
    }),
    act('penaltyMiss', {
      requiresPlayer: true,
      secondary: null,
      effects: { player: { penaltyMisses: 1 } },
    }),
    act('yellowCard', {
      requiresPlayer: true,
      secondary: null,
      fromBench: true,
      effects: { player: { yellowCards: 1 } },
    }),
    act('redCard', {
      requiresPlayer: true,
      secondary: null,
      fromBench: true,
      sendOff: true,
      effects: { player: { redCards: 1 } },
    }),
    act('save', { requiresPlayer: true, secondary: null, effects: { player: { saves: 1 } } }),
    act('substitution', { requiresPlayer: true, secondary: 'subOn', substitution: true, effects: {} }),
  ],
  sideFields: [],
  allowsDraw: true,
  matchVariables: () => ({}),
  table: {
    columns: [
      col('P', 'sum', 'P'),
      col('W', 'sum', 'W'),
      col('D', 'sum', 'D'),
      col('L', 'sum', 'L'),
      col('F', 'sum', 'F'),
      col('A', 'sum', 'A'),
      col('GD', 'derived', 'F - A'),
      col('PTS', 'sum', 'W*3 + D'),
    ],
    sort: [
      { column: 'PTS', dir: 'desc' },
      { column: 'GD', dir: 'desc' },
      { column: 'F', dir: 'desc' },
      { tieBreaker: 'h2h' },
      { tieBreaker: 'name' },
    ],
  },
  fantasy: {
    pointsFor(line, ctx) {
      const min = line.minutesPlayed;
      if (!(min > 0)) return 0;
      const s = line.stats;
      const n = (key: string): number => (Object.prototype.hasOwnProperty.call(s, key) ? (s[key] as number) : 0);
      const g = ctx.group;
      let pts = min >= 60 ? 2 : 1;
      const goalPts = g === 'GK' || g === 'DEF' ? 6 : g === 'MID' ? 5 : 4;
      pts += n('goals') * goalPts + n('assists') * 3;
      if (min >= 60 && ctx.sideConceded === 0) {
        pts += g === 'GK' || g === 'DEF' ? 4 : g === 'MID' ? 1 : 0;
      }
      pts += Math.floor(n('saves') / 3);
      pts -= n('penaltyMisses') * 2 + n('yellowCards') + n('redCards') * 3 + n('ownGoals') * 2;
      return pts;
    },
  },
};
