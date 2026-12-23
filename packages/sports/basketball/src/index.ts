import type { ActionType, SportDefinition, TableColumn } from '@ss/sport-engine';

const k = 'basketball';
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
const stat = (key: string, name: string): ActionType =>
  act(key, { requiresPlayer: true, secondary: null, effects: { player: { [name]: 1 } } });

export const basketball: SportDefinition = {
  key: k,
  version: 2,
  nameKey: `sports.${k}`,
  periods: { count: 4, minutes: 10, overtimeMinutes: 5 },
  clock: 'down',
  notify: 'periodEnd',
  leaders: [leader('points'), leader('rebounds'), leader('assists')],
  positions: ['PG', 'SG', 'SF', 'PF', 'C'].map(pos),
  actions: [
    act('twoPointer', {
      requiresPlayer: true,
      secondary: 'assist',
      effects: {
        score: 2,
        player: { points: 2, fieldGoals: 1 },
        secondaryPlayer: { assists: 1 },
      },
    }),
    act('threePointer', {
      requiresPlayer: true,
      secondary: 'assist',
      effects: {
        score: 3,
        player: { points: 3, fieldGoals: 1, threePointers: 1 },
        secondaryPlayer: { assists: 1 },
      },
    }),
    act('freeThrow', {
      requiresPlayer: true,
      secondary: null,
      effects: { score: 1, player: { points: 1 } },
    }),
    stat('rebound', 'rebounds'),
    stat('steal', 'steals'),
    stat('block', 'blocks'),
    stat('turnover', 'turnovers'),
    { ...stat('foul', 'fouls'), fromBench: true },
    act('substitution', { requiresPlayer: true, secondary: 'subOn', substitution: true, effects: {} }),
  ],
  sideFields: [],
  allowsDraw: false,
  matchVariables: () => ({}),
  table: {
    columns: [
      col('P', 'sum', 'P'),
      col('W', 'sum', 'W'),
      col('L', 'sum', 'L'),
      col('PF', 'sum', 'F'),
      col('PA', 'sum', 'A'),
      col('PD', 'derived', 'PF - PA'),
      col('PCT', 'derived', 'W / P', 'dec3'),
      { key: 'GB', labelKey: `sports.${k}.column.GB`, kind: 'gamesBack', format: 'dec1' },
      col('PTS', 'sum', 'W*2 + L'),
    ],
    sort: [
      { column: 'PTS', dir: 'desc' },
      { tieBreaker: 'h2h' },
      { column: 'PD', dir: 'desc' },
      { column: 'PF', dir: 'desc' },
      { tieBreaker: 'name' },
    ],
  },
  fantasy: {
    pointsFor(line) {
      const s = line.stats;
      const n = (key: string): number => (Object.prototype.hasOwnProperty.call(s, key) ? (s[key] as number) : 0);
      return (
        n('points') +
        n('rebounds') +
        n('assists') * 2 +
        n('steals') * 3 +
        n('blocks') * 3 -
        n('turnovers')
      );
    },
  },
};
