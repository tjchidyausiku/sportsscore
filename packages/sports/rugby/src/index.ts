import type { ActionType, SportDefinition, TableColumn } from '@ss/sport-engine';

const k = 'rugby';
const FWD = new Set(['PROP', 'HOOKER', 'LOCK', 'FLANKER', 'NUMBER8']);
const pos = (key: string) => ({
  key,
  labelKey: `sports.${k}.position.${key}`,
  group: FWD.has(key) ? 'FWD' : 'BACK',
});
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
const kick = (key: string, score: number, stat: string): ActionType =>
  act(key, { requiresPlayer: true, secondary: null, effects: { score, player: { [stat]: 1 } } });

export const rugby: SportDefinition = {
  key: k,
  version: 2,
  nameKey: `sports.${k}`,
  periods: { count: 2, minutes: 40, overtimeMinutes: 10 },
  clock: 'up',
  notify: 'everyScore',
  leaders: [leader('tries')],
  positions: [
    'PROP',
    'HOOKER',
    'LOCK',
    'FLANKER',
    'NUMBER8',
    'SCRUMHALF',
    'FLYHALF',
    'CENTRE',
    'WING',
    'FULLBACK',
  ].map(pos),
  actions: [
    act('try', {
      requiresPlayer: true,
      secondary: null,
      effects: { score: 5, side: { tries: 1 }, player: { tries: 1 } },
    }),
    act('penaltyTry', {
      requiresPlayer: false,
      secondary: null,
      effects: { score: 7, side: { tries: 1 } },
    }),
    kick('conversion', 2, 'conversions'),
    kick('penaltyGoal', 3, 'penaltyGoals'),
    kick('dropGoal', 3, 'dropGoals'),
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
    act('substitution', { requiresPlayer: true, secondary: 'subOn', substitution: true, effects: {} }),
  ],
  sideFields: ['tries'],
  allowsDraw: true,
  matchVariables: (side, opp) => ({ TF: side.tries ?? 0, TA: opp.tries ?? 0 }),
  table: {
    columns: [
      col('P', 'sum', 'P'),
      col('W', 'sum', 'W'),
      col('D', 'sum', 'D'),
      col('L', 'sum', 'L'),
      col('PF', 'sum', 'F'),
      col('PA', 'sum', 'A'),
      col('PD', 'derived', 'PF - PA'),
      col('TF', 'sum', 'TF'),
      col('TB', 'sum', 'if(TF >= 4, 1, 0)'),
      col('LB', 'sum', 'if(L and A - F <= 7, 1, 0)'),
      col('PTS', 'sum', 'W*4 + D*2 + if(TF >= 4, 1, 0) + if(L and A - F <= 7, 1, 0)'),
    ],
    sort: [
      { column: 'PTS', dir: 'desc' },
      { column: 'W', dir: 'desc' },
      { column: 'PD', dir: 'desc' },
      { column: 'TF', dir: 'desc' },
      { tieBreaker: 'h2h' },
      { tieBreaker: 'name' },
    ],
  },
  fantasy: {
    pointsFor(line) {
      const min = line.minutesPlayed;
      if (!(min > 0)) return 0;
      const s = line.stats;
      const n = (key: string): number => (Object.prototype.hasOwnProperty.call(s, key) ? (s[key] as number) : 0);
      return (
        (min >= 40 ? 2 : 1) +
        n('tries') * 10 +
        n('conversions') * 2 +
        n('penaltyGoals') * 3 +
        n('dropGoals') * 3 -
        n('yellowCards') * 2 -
        n('redCards') * 5
      );
    },
  },
};
