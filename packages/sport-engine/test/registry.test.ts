import { describe, expect, it } from 'vitest';
import {
  EquationError,
  MatchError,
  createSportRegistry,
  reduceMatch,
  validateDefinition,
} from '../src';
import type { SportDefinition } from '../src';

const col = (key: string, kind: 'sum' | 'derived', expr: string) => ({
  key,
  labelKey: `t.${key}`,
  kind,
  expr,
  format: 'int' as const,
});

function inline(over: Partial<SportDefinition> = {}): SportDefinition {
  return {
    key: 'inline',
    version: 1,
    nameKey: 'sports.inline',
    clock: 'up',
    notify: 'everyScore',
    leaders: [],
    periods: { count: 2, minutes: 10 },
    positions: [
      { key: 'FWD', labelKey: 'p.fwd', group: 'FWD' },
      { key: 'GK', labelKey: 'p.gk', group: 'GK' },
    ],
    actions: [
      {
        key: 'goal',
        labelKey: 'a.goal',
        requiresPlayer: true,
        secondary: null,
        allowedPositions: ['FWD'],
        effects: { score: 1, side: { shots: 1 }, player: { goals: 1 } },
      },
    ],
    sideFields: ['shots'],
    allowsDraw: true,
    matchVariables: (side) => ({ SH: side.shots ?? 0 }),
    table: {
      columns: [
        col('P', 'sum', 'P'),
        col('SH', 'sum', 'SH'),
        col('PTS', 'sum', 'W*2 + D'),
      ],
      sort: [{ column: 'PTS', dir: 'desc' }, { tieBreaker: 'name' }],
    },
    fantasy: { pointsFor: () => 0 },
    ...over,
  };
}

const bad = (over: Partial<SportDefinition>) => () => validateDefinition(inline(over));

describe('createSportRegistry', () => {
  it('gets and lists sorted by key', () => {
    const reg = createSportRegistry([inline({ key: 'zeta' }), inline({ key: 'alpha' })]);
    expect(reg.list().map((s) => s.key)).toEqual(['alpha', 'zeta']);
    expect(reg.get('alpha')?.key).toBe('alpha');
    expect(reg.get('nope')).toBeUndefined();
  });

  it('get with an untrusted key returns undefined', () => {
    const reg = createSportRegistry([inline()]);
    for (const k of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(reg.get(k)).toBeUndefined();
    }
  });

  it('rejects a duplicate key', () => {
    expect(() => createSportRegistry([inline(), inline()])).toThrow(/duplicate/i);
  });

  it('accepts a valid definition', () => {
    expect(() => validateDefinition(inline())).not.toThrow();
  });
});

describe('validateDefinition', () => {
  it('rejects a bad sport key', () => {
    expect(bad({ key: 'Foot_ball' })).toThrow();
    expect(bad({ key: '' })).toThrow();
    expect(bad({ key: '__proto__' })).toThrow();
  });

  it('rejects duplicate actions and positions', () => {
    const a = inline().actions[0]!;
    expect(bad({ actions: [a, a] })).toThrow(/duplicate/i);
    const p = inline().positions[0]!;
    expect(bad({ positions: [p, p] })).toThrow(/duplicate/i);
  });

  it('rejects a table without PTS', () => {
    const t = inline().table;
    expect(
      bad({ table: { ...t, columns: t.columns.filter((c) => c.key !== 'PTS'), sort: [{ tieBreaker: 'name' }] } }),
    ).toThrow();
  });

  it('rejects a table referencing an unknown variable with EquationError', () => {
    const t = inline().table;
    const columns = [...t.columns.slice(0, 2), col('PTS', 'sum', 'W*2 + NOPE')];
    expect(bad({ table: { ...t, columns } })).toThrow(EquationError);
  });

  it('allows variables from matchVariables', () => {
    const t = inline().table;
    const columns = [...t.columns.slice(0, 2), col('PTS', 'sum', 'W*2 + SH')];
    expect(bad({ table: { ...t, columns } })).not.toThrow();
  });

  it('rejects reserved keys wherever a key becomes a property', () => {
    for (const k of ['__proto__', 'constructor', 'prototype']) {
      const a = inline().actions[0]!;
      expect(bad({ actions: [{ ...a, key: k }] })).toThrow();
      expect(bad({ positions: [{ key: k, labelKey: 'x', group: 'g' }] })).toThrow();
      expect(bad({ sideFields: [k] })).toThrow();
      const fx = Object.defineProperty({}, k, { value: 1, enumerable: true });
      expect(bad({ actions: [{ ...a, effects: { player: fx } }] })).toThrow();
      expect(bad({ actions: [{ ...a, effects: { secondaryPlayer: fx } }] })).toThrow();
      const t = inline().table;
      expect(bad({ table: { ...t, columns: [...t.columns, col(k, 'sum', 'P')] } })).toThrow();
      expect(bad({ matchVariables: () => Object.defineProperty({}, k, { value: 1, enumerable: true }) })).toThrow();
    }
  });

  it('rejects effects.side keys that are not side fields', () => {
    const a = inline().actions[0]!;
    expect(bad({ actions: [{ ...a, effects: { side: { other: 1 } } }] })).toThrow();
  });

  it('rejects allowedPositions naming an unknown position', () => {
    const a = inline().actions[0]!;
    expect(bad({ actions: [{ ...a, allowedPositions: ['NOPE'] }] })).toThrow();
  });

  it('rejects a leaders stat that no action produces', () => {
    expect(bad({ leaders: [{ stat: 'goals', labelKey: 'l.goals' }] })).not.toThrow();
    expect(bad({ leaders: [{ stat: 'shots', labelKey: 'l.shots' }] })).toThrow(/leaders/);
    const a = inline().actions[0]!;
    const assist = { ...a, effects: { secondaryPlayer: { assists: 1 } } };
    expect(
      bad({ actions: [assist], leaders: [{ stat: 'assists', labelKey: 'l.assists' }] }),
    ).not.toThrow();
  });

  it('rejects non-positive periods', () => {
    expect(bad({ periods: { count: 0, minutes: 10 } })).toThrow();
    expect(bad({ periods: { count: 2, minutes: 0 } })).toThrow();
    expect(bad({ periods: { count: 2, minutes: 10, overtimeMinutes: -1 } })).toThrow();
  });
});

describe('reduceMatch allowedPositions', () => {
  const def = inline();
  const run = (position: string | undefined) =>
    reduceMatch(def, {
      lineups: {
        home: [{ playerId: 'p1', starter: true, ...(position ? { position } : {}) }],
        away: [],
      },
      events: [{ id: 'e1', seq: 1, type: 'goal', side: 'home', playerId: 'p1', clockMs: 1000 }],
    });

  it('allows a listed position', () => {
    expect(run('FWD').home.score).toBe(1);
  });
  it('refuses an unlisted position', () => {
    expect(() => run('GK')).toThrow(MatchError);
    expect(() => run('GK')).toThrow('results.positionCannotScore');
  });
  it('refuses a missing position', () => {
    expect(() => run(undefined)).toThrow('results.positionCannotScore');
  });
});
