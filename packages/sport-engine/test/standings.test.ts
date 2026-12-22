import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { BASE_VARIABLES, EquationError, computeStandings, tableConfigSchema, validateTableConfig } from '../src';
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

describe('standings robustness', () => {
  const mk = (id: string, home: string, hs: number, as: number, away: string, at: string): CompletedMatch => ({
    id,
    homeTeamId: home,
    awayTeamId: away,
    kickoffAt: at,
    home: { score: hs },
    away: { score: as },
  });
  const day = (i: number): string => `2026-06-${String(i).padStart(2, '0')}T12:00:00Z`;
  const named = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
  const h2hSort = (first: string): TableConfig => {
    const cfg = baseConfig();
    cfg.sort = [{ column: first, dir: 'desc' }, { tieBreaker: 'h2h' }, { tieBreaker: 'name' }];
    return cfg;
  };

  it('is not decided by float accumulation order', () => {
    const cfg: TableConfig = {
      columns: [col('PTS', 'sum', 'F*0.1')],
      sort: [{ column: 'PTS', dir: 'desc' }, { tieBreaker: 'name' }],
    };
    const forward = [
      mk('1', 'A', 1, 0, 'X', day(1)), mk('2', 'A', 2, 0, 'X', day(2)), mk('3', 'A', 3, 0, 'X', day(3)),
      mk('4', 'B', 3, 0, 'Y', day(1)), mk('5', 'B', 2, 0, 'Y', day(2)), mk('6', 'B', 1, 0, 'Y', day(3)),
    ];
    const ts = named('B', 'A', 'X', 'Y');
    const t1 = computeStandings({ config: cfg, variables: vars, teams: ts, matches: forward });
    const t2 = computeStandings({ config: cfg, variables: vars, teams: ts, matches: [...forward].reverse() });
    expect(t1).toEqual(t2);
    expect(val(t1.overall, 'A', 'PTS')).toBe(val(t1.overall, 'B', 'PTS'));
    expect(order(t1.overall).slice(0, 2)).toEqual(['A', 'B']);
  });

  it('normalises derived values so a derived tie reaches the next sort key', () => {
    const cfg: TableConfig = {
      columns: [col('P', 'sum', 'P'), col('W', 'sum', 'W'), col('D', 'sum', 'D'), col('PCT', 'derived', 'W/P + D/(2*P)'), col('PTS', 'sum', 'W*3 + D')],
      sort: [{ column: 'PCT', dir: 'desc' }, { tieBreaker: 'name' }],
    };
    const ms: CompletedMatch[] = [];
    // A: 3 wins + 2 losses -> 3/5. B: 1 win + 4 draws -> 1/5 + 4/10.
    [1, 1, 1, 0, 0].forEach((g, i) => ms.push(mk(`a${i}`, 'A', g, 1 - g, 'X', day(i + 1))));
    [1, 0, 0, 0, 0].forEach((g, i) => ms.push(mk(`b${i}`, 'B', g, 0, 'Y', day(i + 1))));
    const t = computeStandings({ config: cfg, variables: vars, teams: named('B', 'A', 'X', 'Y'), matches: ms });
    expect(val(t.overall, 'A', 'PCT')).toBe(val(t.overall, 'B', 'PCT'));
    expect(order(t.overall).slice(0, 2)).toEqual(['A', 'B']);
  });

  it('turns -0 into 0', () => {
    const cfg: TableConfig = {
      columns: [col('PTS', 'sum', 'W*3 + D'), col('NEG', 'sum', 'F')],
      sort: [{ column: 'PTS', dir: 'desc' }],
    };
    const t = computeStandings({
      config: cfg, variables: vars, teams: named('X'), matches: [],
      adjustments: [{ teamId: 'X', column: 'NEG', delta: -0 }],
    });
    expect(Object.is(val(t.overall, 'X', 'NEG'), 0)).toBe(true);
  });

  it('h2h uses only matches among the tied teams', () => {
    // a,b tie on P=3 and sit above c,d. a beat b; elsewhere b did far better. Zed/Amy names favour b.
    const ms = [
      mk('1', 'a', 1, 0, 'b', day(1)), mk('2', 'c', 1, 0, 'a', day(2)), mk('3', 'd', 1, 0, 'a', day(3)),
      mk('4', 'b', 1, 0, 'c', day(4)), mk('5', 'b', 1, 0, 'd', day(5)),
    ];
    const ts = [{ id: 'a', name: 'Zed' }, { id: 'b', name: 'Amy' }, { id: 'c', name: 'Cat' }, { id: 'd', name: 'Dog' }];
    const t = computeStandings({ config: h2hSort('P'), variables: vars, teams: ts, matches: ms });
    expect(order(t.overall)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('h2h ignores adjustments', () => {
    // a beat b and z (6 PTS); b lost to a and drew z (1 PTS) but carries +5. Overall tie 6-6; h2h without
    // adjustments puts a first. Applying adjustments inside h2h would give b 5 vs a 3 and flip them.
    const t = computeStandings({
      config: baseConfig(),
      variables: vars,
      teams: [{ id: 'a', name: 'Zed' }, { id: 'b', name: 'Amy' }, { id: 'z', name: 'Zzz' }],
      matches: [mk('1', 'a', 1, 0, 'b', day(1)), mk('2', 'a', 1, 0, 'z', day(2)), mk('3', 'b', 0, 0, 'z', day(3))],
      adjustments: [{ teamId: 'b', column: 'PTS', delta: 5 }],
    });
    expect(val(t.overall, 'a', 'PTS')).toBe(6);
    expect(val(t.overall, 'b', 'PTS')).toBe(6);
    expect(order(t.overall)).toEqual(['a', 'b', 'z']);
  });

  it('does not restart from the first key after h2h splits a group', () => {
    // Triangle a 3-0 b, b 2-0 c, c 2-1 a: all 3 PTS. h2h table: a +2 on top; b and c level (PTS, F-A, F),
    // though b beat c directly. Restarting would re-run h2h on {b,c} and put b first; the next key is name.
    const ms = [mk('1', 'a', 3, 0, 'b', day(1)), mk('2', 'b', 2, 0, 'c', day(2)), mk('3', 'c', 2, 1, 'a', day(3))];
    const ts = [{ id: 'a', name: 'Mid' }, { id: 'b', name: 'Zed' }, { id: 'c', name: 'Amy' }];
    const t = computeStandings({ config: h2hSort('PTS'), variables: vars, teams: ts, matches: ms });
    expect(order(t.overall)).toEqual(['a', 'c', 'b']);
  });

  it('home h2h uses only the home split matches', () => {
    // Home entries: a 3-0 b, b 1-0 c, c 1-0 a. Each team has one home match (P=1). In the home table a leads on
    // h2h and b,c are level (names: b before c). Using overall entries instead would rank c above b.
    const ms = [mk('1', 'a', 3, 0, 'b', day(1)), mk('2', 'b', 1, 0, 'c', day(2)), mk('3', 'c', 1, 0, 'a', day(3))];
    const ts = [{ id: 'a', name: 'Mid' }, { id: 'b', name: 'Amy' }, { id: 'c', name: 'Zed' }];
    const t = computeStandings({ config: h2hSort('P'), variables: vars, teams: ts, matches: ms });
    expect(order(t.home)).toEqual(['a', 'b', 'c']);
  });

  it('away h2h uses only the away split matches', () => {
    // Away entries: b lost 0-3 at a... mirror of the home fixture from the visitors' side.
    const ms = [mk('1', 'b', 0, 3, 'a', day(1)), mk('2', 'c', 0, 1, 'b', day(2)), mk('3', 'a', 0, 1, 'c', day(3))];
    const ts = [{ id: 'a', name: 'Mid' }, { id: 'b', name: 'Amy' }, { id: 'c', name: 'Zed' }];
    const t = computeStandings({ config: h2hSort('P'), variables: vars, teams: ts, matches: ms });
    expect(order(t.away)).toEqual(['a', 'b', 'c']);
  });

  it('throws on an unparseable kickoffAt', () => {
    expect(() =>
      computeStandings({
        config: baseConfig(), variables: vars, teams: named('X', 'Y'),
        matches: [mk('1', 'X', 1, 0, 'Y', 'not a date')],
      }),
    ).toThrow(Error);
  });

  it('orders kickoffs by instant across mixed ISO formats', () => {
    const ms = [
      mk('m1', 'X', 1, 0, 'Y', '2026-01-01T10:00:00.500Z'), // W
      mk('m2', 'X', 0, 1, 'Y', '2026-01-01T10:00:00Z'), // L
      mk('m3', 'X', 0, 0, 'Y', '2026-01-01T11:30:00+02:00'), // D, 09:30Z
    ];
    const t = computeStandings({ config: baseConfig(), variables: vars, teams: named('X', 'Y'), matches: ms });
    expect(t.overall.find((r) => r.teamId === 'X')?.form).toEqual(['W', 'L', 'D']);
  });

  it('throws when variables returns a different key set than the probed one', () => {
    const ms = [mk('1', 'X', 1, 0, 'Y', day(1)), mk('2', 'X', 0, 0, 'Y', day(2))];
    expect(() =>
      computeStandings({
        config: baseConfig(),
        variables: (s: SideResult): Record<string, number> => (s.score > 0 ? { B: 1 } : {}),
        teams: named('X', 'Y'),
        matches: ms,
      }),
    ).toThrow(Error);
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
    ['labelKey with a NUL character', mut((c) => { (c.columns[0] as TableColumn).labelKey = 'a\u0000b'; })],
    ['labelKey with a control character', mut((c) => { (c.columns[0] as TableColumn).labelKey = 'a\nb'; })],
    ['labelKey with a lone high surrogate', mut((c) => { (c.columns[0] as TableColumn).labelKey = 'a\ud800b'; })],
    ['labelKey with a lone low surrogate', mut((c) => { (c.columns[0] as TableColumn).labelKey = 'a\udc00b'; })],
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

  it('still accepts plain-text labels, including astral characters', () => {
    const cfg = mut((c) => { (c.columns[0] as TableColumn).labelKey = 'Pts \u00e9 \u{1F600}'; });
    expect(tableConfigSchema.safeParse(cfg).success).toBe(true);
  });

  it('exports the base variable names', () => {
    expect([...BASE_VARIABLES]).toEqual(['P', 'W', 'D', 'L', 'F', 'A']);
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
