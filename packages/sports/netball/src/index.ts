import type { ActionType, SportDefinition, TableColumn } from '@ss/sport-engine';

const k = 'netball';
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
const stat = (key: string, stat: string): ActionType =>
  act(key, { requiresPlayer: true, secondary: null, effects: { player: { [stat]: 1 } } });

export const netball: SportDefinition = {
  key: k,
  version: 2,
  nameKey: `sports.${k}`,
  periods: { count: 4, minutes: 15, overtimeMinutes: 7 },
  clock: 'down',
  notify: 'periodEnd',
  leaders: [leader('goals'), leader('intercepts')],
  positions: ['GS', 'GA', 'WA', 'C', 'WD', 'GD', 'GK'].map(pos),
  actions: [
    act('goal', {
      requiresPlayer: true,
      secondary: null,
      allowedPositions: ['GS', 'GA'],
      effects: { score: 1, player: { goals: 1 } },
    }),
    stat('missedShot', 'missedShots'),
    stat('intercept', 'intercepts'),
    stat('rebound', 'rebounds'),
    act('positionChange', { requiresPlayer: true, secondary: null, setsPosition: true, effects: {} }),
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
      col('GF', 'sum', 'F'),
      col('GA', 'sum', 'A'),
      col('GD', 'derived', 'GF - GA'),
      col('PTS', 'sum', 'W*2 + D'),
    ],
    sort: [
      { column: 'PTS', dir: 'desc' },
      { column: 'GD', dir: 'desc' },
      { column: 'GF', dir: 'desc' },
      { tieBreaker: 'h2h' },
      { tieBreaker: 'name' },
    ],
  },
  fantasy: {
    pointsFor(line) {
      if (!(line.minutesPlayed > 0)) return 0;
      const s = line.stats;
      const n = (key: string): number => (Object.prototype.hasOwnProperty.call(s, key) ? (s[key] as number) : 0);
      return 1 + n('goals') * 2 - n('missedShots') + n('intercepts') * 5 + n('rebounds') * 3;
    },
  },
};
