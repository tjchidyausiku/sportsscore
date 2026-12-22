import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { EquationError, computeStandings, tableConfigSchema, validateTableConfig } from '../src';
import type { CompletedMatch, SideResult, TableColumn, TableConfig } from '../src';

const col = (key: string, kind: TableColumn['kind'], expr?: string): TableColumn => ({
  key,
  labelKey: `cols.${key}`,
  kind,
  ...(expr === undefined ? {} : { expr }),
  format: 'int',
});

const baseConfig = (): TableConfig => ({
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
    { tieBreaker: 'h2h' },
    { column: 'GD', dir: 'desc' },
    { tieBreaker: 'name' },
  ],
});

const vars = (): Record<string, number> => ({});
let n = 0;
const m = (home: string, hs: number, as: number, away: string, at?: string): CompletedMatch => {
  n++;
  return {
    id: `m${String(n).padStart(3, '0')}`,
    homeTeamId: home,
    awayTeamId: away,
    kickoffAt: at ?? `2026-01-${String(n).padStart(2, '0')}T15:00:00Z`,
    home: { score: hs },
    away: { score: as },
  };
};
const teams = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
const order = (rows: { teamId: string }[]) => rows.map((r) => r.teamId);
const val = (rows: { teamId: string; values: Record<string, number> }[], id: string, k: string) =>
  rows.find((r) => r.teamId === id)?.values[k];

const cycle = (): CompletedMatch[] => {
  n = 0;
  return [m('X', 2, 0, 'Y'), m('Y', 1, 0, 'Z'), m('Z', 3, 1, 'X'), m('X', 1, 0, 'W'), m('Y', 1, 0, 'W'), m('Z', 1, 0, 'W')];
};

describe('computeStandings', () => {
  it('breaks a three-way PTS tie with h2h then GD', () => {
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
    });
    expect(order(t.overall)).toEqual(['Z', 'X', 'Y', 'W']);
    expect(t.overall.map((r) => r.values.PTS)).toEqual([6, 6, 6, 0]);
    expect(t.overall.map((r) => r.position)).toEqual([1, 2, 3, 4]);
  });

  it('lists unplayed teams alphabetically with zeroes', () => {
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: [
        { id: 'b', name: 'Bravo' },
        { id: 'a', name: 'Alpha' },
      ],
      matches: [],
    });
    expect(t.overall.map((r) => r.teamName)).toEqual(['Alpha', 'Bravo']);
    for (const r of t.overall) {
      expect(Object.values(r.values).every((v) => v === 0)).toBe(true);
      expect(r.form).toEqual([]);
      expect(r.streak).toBe('');
    }
  });

  it('computes form newest first and streak by kickoff order', () => {
    n = 0;
    const ms = [
      m('X', 0, 1, 'Y', '2026-03-03T15:00:00Z'),
      m('X', 2, 0, 'Y', '2026-03-01T15:00:00Z'),
      m('Y', 0, 1, 'X', '2026-03-05T15:00:00Z'),
    ];
    const t = computeStandings({ config: baseConfig(), variables: vars, teams: teams('X', 'Y'), matches: ms });
    const x = t.overall.find((r) => r.teamId === 'X');
    expect(x?.form).toEqual(['W', 'L', 'W']);
    expect(x?.streak).toBe('W1');
  });

  it('limits form to the last five and counts streak length', () => {
    n = 0;
    const ms = Array.from({ length: 7 }, (_, i) => m('X', i < 2 ? 0 : 1, 0, 'Y', `2026-04-0${i + 1}T10:00:00Z`));
    const t = computeStandings({ config: baseConfig(), variables: vars, teams: teams('X', 'Y'), matches: ms });
    const x = t.overall.find((r) => r.teamId === 'X');
    expect(x?.form).toEqual(['W', 'W', 'W', 'W', 'W']);
    expect(x?.streak).toBe('W5');
    expect(t.overall.find((r) => r.teamId === 'Y')?.streak).toBe('L5');
  });

  it('orders equal kickoffs by match id', () => {
    const a = { ...m('X', 1, 0, 'Y', '2026-05-01T10:00:00Z'), id: 'b' };
    const b = { ...m('X', 0, 1, 'Y', '2026-05-01T10:00:00Z'), id: 'a' };
    const t = computeStandings({ config: baseConfig(), variables: vars, teams: teams('X', 'Y'), matches: [a, b] });
    expect(t.overall.find((r) => r.teamId === 'X')?.form).toEqual(['W', 'L']);
  });

  it('applies sum adjustments to the overall table only', () => {
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
      adjustments: [{ teamId: 'Y', column: 'PTS', delta: -3 }],
    });
    expect(val(t.overall, 'Y', 'PTS')).toBe(3);
    expect(order(t.overall)).toEqual(['Z', 'X', 'Y', 'W']);
    expect(val(t.home, 'Y', 'PTS')).toBe(6);
    expect(val(t.away, 'Y', 'PTS')).toBe(0);
  });

  it('ignores adjustments on missing, derived or unknown-team targets', () => {
    const adj = [
      { teamId: 'X', column: 'NOPE', delta: 5 },
      { teamId: 'X', column: 'GD', delta: 5 },
      { teamId: 'ghost', column: 'PTS', delta: 5 },
    ];
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
      adjustments: adj,
    });
    expect(val(t.overall, 'X', 'GD')).toBe(1);
    expect(val(t.overall, 'X', 'PTS')).toBe(6);
    expect(Object.keys(t.overall[0]?.values ?? {})).toEqual(baseConfig().columns.map((c) => c.key));
  });

  it('adjusts a sum column before derived columns evaluate', () => {
    const cfg = baseConfig();
    const t = computeStandings({
      config: cfg,
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
      adjustments: [{ teamId: 'X', column: 'F', delta: 10 }],
    });
    expect(val(t.overall, 'X', 'GD')).toBe(11);
  });

  it('home table counts only home matches and away only away', () => {
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
    });
    expect(val(t.home, 'X', 'P')).toBe(2);
    expect(val(t.away, 'X', 'P')).toBe(1);
    expect(val(t.home, 'W', 'P')).toBe(0);
    expect(val(t.away, 'W', 'P')).toBe(3);
    expect(t.home.map((r) => r.position)).toEqual([1, 2, 3, 4]);
  });

  it('computes gamesBack from W and L outcome counts against the leader', () => {
    n = 0;
    const ms: CompletedMatch[] = [];
    const rep = (id: string, wins: number, losses: number) => {
      for (let i = 0; i < wins; i++) ms.push(m(id, 1, 0, 'H'));
      for (let i = 0; i < losses; i++) ms.push(m(id, 0, 1, 'H'));
    };
    rep('T1', 10, 2);
    rep('T2', 8, 4);
    const cfg: TableConfig = {
      columns: [col('PTS', 'sum', 'W*3 + D'), col('GB', 'gamesBack')],
      sort: [{ column: 'PTS', dir: 'desc' }],
    };
    const t = computeStandings({ config: cfg, variables: vars, teams: teams('T1', 'T2', 'H'), matches: ms });
    expect(order(t.overall)).toEqual(['T1', 'T2', 'H']);
    expect(val(t.overall, 'T1', 'GB')).toBe(0);
    expect(val(t.overall, 'T2', 'GB')).toBe(2);
    expect(val(t.overall, 'H', 'GB')).toBe(((10 - 6) + (18 - 2)) / 2);
  });

  it('lets sport variables win over base variables and adds sport columns', () => {
    n = 0;
    const cfg: TableConfig = {
      columns: [col('P', 'sum', 'P'), col('BP', 'sum', 'B'), col('PTS', 'sum', 'W*3 + B')],
      sort: [{ column: 'PTS', dir: 'desc' }],
    };
    const t = computeStandings({
      config: cfg,
      variables: (s: SideResult) => ({ B: s.score >= 3 ? 1 : 0, P: 2 }),
      teams: teams('X', 'Y'),
      matches: [m('X', 3, 0, 'Y')],
    });
    expect(val(t.overall, 'X', 'P')).toBe(2);
    expect(val(t.overall, 'X', 'BP')).toBe(1);
    expect(val(t.overall, 'X', 'PTS')).toBe(4);
  });

  it('uses h2h to split one team from two that stay level, then continues to the next key', () => {
    n = 0;
    // A beats B and C; B and C draw. Adjustments level overall PTS (h2h ignores them).
    const ms = [m('A', 2, 0, 'B'), m('A', 1, 0, 'C'), m('B', 0, 0, 'C')];
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: [
        { id: 'B', name: 'Aardvark' },
        { id: 'C', name: 'Zebra' },
        { id: 'A', name: 'Middle' },
      ],
      matches: ms,
      adjustments: [
        { teamId: 'B', column: 'PTS', delta: 5 },
        { teamId: 'C', column: 'PTS', delta: 5 },
      ],
    });
    // overall PTS: A 6, B 6, C 6. h2h: A first; B,C level -> GD: C -1 beats B -2 (name would put B first).
    expect(order(t.overall)).toEqual(['A', 'C', 'B']);
  });

  const h2hCfg = (): TableConfig => {
    const cfg = baseConfig();
    cfg.sort = [{ column: 'P', dir: 'desc' }, { tieBreaker: 'h2h' }, { tieBreaker: 'name' }];
    return cfg;
  };

  it('h2h compares PTS first, overriding name order', () => {
    n = 0;
    const t = computeStandings({
      config: h2hCfg(),
      variables: vars,
      teams: [{ id: 'a', name: 'Aaa' }, { id: 'b', name: 'Bbb' }, { id: 'c', name: 'Ccc' }],
      matches: [m('b', 1, 0, 'a'), m('a', 5, 0, 'c'), m('b', 0, 0, 'c')],
    });
    expect(order(t.overall)).toEqual(['b', 'a', 'c']);
  });

  it('h2h compares F-A when PTS are level', () => {
    n = 0;
    const t = computeStandings({
      config: h2hCfg(),
      variables: vars,
      teams: [{ id: 'a', name: 'Aaa' }, { id: 'b', name: 'Bbb' }],
      matches: [m('a', 1, 0, 'b'), m('b', 3, 0, 'a')],
    });
    expect(order(t.overall)).toEqual(['b', 'a']);
  });

  it('h2h compares F when PTS and F-A are level', () => {
    n = 0;
    // a,b,c each win once in the triangle: PTS 3, F-A 0; F is a 2, b 2, c 1. Name alone would put c first.
    const t = computeStandings({
      config: h2hCfg(),
      variables: vars,
      teams: [{ id: 'a', name: 'Bbb' }, { id: 'b', name: 'Ccc' }, { id: 'c', name: 'Aaa' }],
      matches: [m('a', 2, 1, 'b'), m('b', 1, 0, 'c'), m('c', 1, 0, 'a')],
    });
    expect(order(t.overall)).toEqual(['a', 'b', 'c']);
  });

  it('is independent of input order', () => {
    const cfg = baseConfig();
    const base = { config: cfg, variables: vars };
    const ts = teams('W', 'X', 'Y', 'Z');
    const ref = computeStandings({ ...base, teams: ts, matches: cycle(), adjustments: [{ teamId: 'W', column: 'PTS', delta: 6 }] });
    const ms = cycle().reverse();
    const out = computeStandings({
      ...base,
      teams: [...ts].reverse(),
      matches: [ms[2], ms[0], ms[5], ms[1], ms[4], ms[3]] as CompletedMatch[],
      adjustments: [{ teamId: 'W', column: 'PTS', delta: 6 }],
    });
    expect(out).toEqual(ref);
  });

  it('falls back to name then teamId when every key ties', () => {
    const cfg: TableConfig = { columns: [col('PTS', 'sum', 'W*3 + D')], sort: [{ column: 'PTS', dir: 'desc' }] };
    const ts = [
      { id: 'z9', name: 'Same' },
      { id: 'a1', name: 'Same' },
      { id: 'm5', name: 'Alpha' },
    ];
    const a = computeStandings({ config: cfg, variables: vars, teams: ts, matches: [] });
    const b = computeStandings({ config: cfg, variables: vars, teams: [...ts].reverse(), matches: [] });
    expect(order(a.overall)).toEqual(['m5', 'a1', 'z9']);
    expect(b).toEqual(a);
  });

  it('supports asc sorting', () => {
    const cfg: TableConfig = { columns: [col('PTS', 'sum', 'W*3 + D'), col('L', 'sum', 'L')], sort: [{ column: 'L', dir: 'asc' }] };
    n = 0;
    const t = computeStandings({ config: cfg, variables: vars, teams: teams('X', 'Y'), matches: [m('X', 0, 1, 'Y')] });
    expect(order(t.overall)).toEqual(['Y', 'X']);
  });

  it('is safe with column keys like constructor', () => {
    const cfg = baseConfig();
    cfg.columns.push(col('constructor', 'sum', 'W'), col('toString', 'derived', 'constructor + 1'));
    const t = computeStandings({
      config: cfg,
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
    });
    expect(val(t.overall, 'X', 'constructor')).toBe(2);
    expect(val(t.overall, 'X', 'toString')).toBe(3);
    expect(Object.keys(t.overall[0]?.values ?? {})).toContain('constructor');
  });

  it('throws on a match naming an unknown team', () => {
    n = 0;
    expect(() =>
      computeStandings({ config: baseConfig(), variables: vars, teams: teams('X'), matches: [m('X', 1, 0, 'Ghost')] }),
    ).toThrow(Error);
  });

  it('does not mutate its inputs', () => {
    const input = {
      config: baseConfig(),
      variables: vars,
      teams: teams('W', 'X', 'Y', 'Z'),
      matches: cycle(),
      adjustments: [{ teamId: 'Y', column: 'PTS', delta: -3 }],
    };
    const deepFreeze = (o: unknown): void => {
      if (o && typeof o === 'object' && !Object.isFrozen(o)) {
        Object.freeze(o);
        Object.values(o).forEach(deepFreeze);
      }
    };
    deepFreeze(input);
    expect(() => computeStandings(input)).not.toThrow();
  });

  it('throws EquationError unknownVariable for a derived column referencing a later column', () => {
    const cfg: TableConfig = {
      columns: [col('D1', 'derived', 'LATER + 1'), col('LATER', 'sum', 'W'), col('PTS', 'sum', 'W')],
      sort: [{ column: 'PTS', dir: 'desc' }],
    };
    let err: unknown;
    try {
      computeStandings({ config: cfg, variables: vars, teams: teams('X'), matches: [] });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EquationError);
    expect((err as EquationError).code).toBe('unknownVariable');
    expect((err as EquationError).column).toBe('D1');
  });
});

describe('validateTableConfig and tableConfigSchema', () => {
  const names = ['P', 'W', 'D', 'L', 'F', 'A'];
  const mut = (f: (c: TableConfig) => void): TableConfig => {
    const c = structuredClone(baseConfig());
    f(c);
    return c;
  };

  it('accepts a valid config', () => {
    expect(() => validateTableConfig(baseConfig(), names)).not.toThrow();
    expect(tableConfigSchema.safeParse(baseConfig()).success).toBe(true);
  });

  const bad: [string, TableConfig][] = [
    ['empty columns', mut((c) => { c.columns = []; })],
    ['31 columns', mut((c) => { c.columns = Array.from({ length: 31 }, (_, i) => col(i === 0 ? 'PTS' : `C${i}`, 'sum', 'W')); })],
    ['duplicate keys', mut((c) => { c.columns.push(col('W', 'sum', 'W')); })],
    ['key with underscore', mut((c) => { c.columns.push(col('__proto__', 'sum', 'W')); })],
    ['key starting with digit', mut((c) => { c.columns.push(col('1x', 'sum', 'W')); })],
    ['empty labelKey', mut((c) => { (c.columns[0] as TableColumn).labelKey = ''; })],
    ['long labelKey', mut((c) => { (c.columns[0] as TableColumn).labelKey = 'x'.repeat(101); })],
    ['sum without expr', mut((c) => { c.columns[0] = { key: 'P', labelKey: 'p', kind: 'sum', format: 'int' }; })],
    ['gamesBack with expr', mut((c) => { c.columns.push(col('GB', 'gamesBack', 'W')); })],
    ['no PTS', mut((c) => { c.columns = c.columns.filter((x) => x.key !== 'PTS'); c.sort = [{ column: 'P', dir: 'desc' }]; })],
    ['PTS gamesBack', mut((c) => { c.columns = c.columns.map((x) => (x.key === 'PTS' ? col('PTS', 'gamesBack') : x)); c.sort = [{ column: 'P', dir: 'desc' }]; })],
    ['sort unknown column', mut((c) => { c.sort = [{ column: 'NOPE', dir: 'desc' }]; })],
    ['sort gamesBack column', mut((c) => { c.columns.push(col('GB', 'gamesBack')); c.sort = [{ column: 'GB', dir: 'asc' }]; })],
    ['empty sort', mut((c) => { c.sort = []; })],
    ['11 sort keys', mut((c) => { c.sort = Array.from({ length: 11 }, () => ({ column: 'PTS', dir: 'desc' as const })); })],
  ];
  it.each(bad)('rejects %s with a ZodError', (_name, cfg) => {
    expect(() => validateTableConfig(cfg, names)).toThrow(ZodError);
  });

  it('rejects unknown properties (strict)', () => {
    const cfg = { ...baseConfig(), extra: 1 };
    expect(tableConfigSchema.safeParse(cfg).success).toBe(false);
    const cfg2 = baseConfig();
    (cfg2.columns[0] as unknown as Record<string, unknown>).extra = 1;
    expect(tableConfigSchema.safeParse(cfg2).success).toBe(false);
  });

  it('surfaces expression problems as EquationError with the failing column', () => {
    const cfg = mut((c) => { c.columns.push(col('BAD', 'sum', 'W +')); });
    let err: unknown;
    try {
      validateTableConfig(cfg, names);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EquationError);
    expect((err as EquationError).column).toBe('BAD');
  });

  it('rejects sum expressions using unknown variables and derived using gamesBack columns', () => {
    expect(() => validateTableConfig(mut((c) => { c.columns.push(col('Q', 'sum', 'nope')); }), names)).toThrow(EquationError);
    const cfg = mut((c) => {
      c.columns.push(col('GB', 'gamesBack'), col('Z', 'derived', 'GB + 1'));
    });
    expect(() => validateTableConfig(cfg, names)).toThrow(EquationError);
  });
});
