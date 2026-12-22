import { z } from 'zod';
import { compileEquation, EquationError } from './equation';
import type { CompiledEquation } from './equation';
import type { Outcome, SideResult, SortKey, TableColumn, TableConfig } from './types';

export interface CompletedMatch {
  id: string;
  homeTeamId: string;
  awayTeamId: string;
  /** ISO UTC timestamp. */
  kickoffAt: string;
  home: SideResult;
  away: SideResult;
}

export interface StandingsRow {
  position: number;
  teamId: string;
  teamName: string;
  values: Record<string, number>;
  /** Last 5 outcomes, newest first. */
  form: Outcome[];
  /** Current run, e.g. 'W3'; '' when no matches. */
  streak: string;
}

export interface StandingsTables {
  overall: StandingsRow[];
  home: StandingsRow[];
  away: StandingsRow[];
}

export interface StandingsAdjustment {
  teamId: string;
  column: string;
  delta: number;
}

export interface StandingsInput {
  config: TableConfig;
  variables: (side: SideResult, opp: SideResult) => Record<string, number>;
  teams: { id: string; name: string }[];
  matches: CompletedMatch[];
  adjustments?: StandingsAdjustment[];
}

/** The variable names every sport's table equations can use. */
export const BASE_VARIABLES: readonly string[] = ['P', 'W', 'D', 'L', 'F', 'A'];

/** Plain text only: no control characters (Postgres rejects NUL) and no unpaired surrogates (Prisma rejects them). */
const PLAIN_TEXT = /^[^\p{Cc}\p{Cs}]*$/u;
const MAX_COLUMNS = 30;
const MAX_SORT_KEYS = 10;
const MAX_LABEL = 100;
const FORM_LENGTH = 5;

const columnSchema = z
  .object({
    key: z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/),
    labelKey: z.string().min(1).max(MAX_LABEL).regex(PLAIN_TEXT),
    kind: z.enum(['sum', 'derived', 'gamesBack']),
    expr: z.string().optional(),
    format: z.enum(['int', 'dec1', 'dec3']),
  })
  .strict();

const sortKeySchema = z.union([
  z.object({ column: z.string(), dir: z.enum(['asc', 'desc']) }).strict(),
  z.object({ tieBreaker: z.enum(['h2h', 'name']) }).strict(),
]);

export const tableConfigSchema = z
  .object({
    columns: z.array(columnSchema).min(1).max(MAX_COLUMNS),
    sort: z.array(sortKeySchema).min(1).max(MAX_SORT_KEYS),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    const byKey = new Map<string, TableColumn>();
    cfg.columns.forEach((c, i) => {
      if (byKey.has(c.key)) {
        ctx.addIssue({ code: 'custom', path: ['columns', i, 'key'], message: 'duplicate column key' });
      }
      byKey.set(c.key, c as TableColumn);
      if (c.kind === 'gamesBack' && c.expr !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['columns', i, 'expr'], message: 'gamesBack takes no expr' });
      }
      if (c.kind !== 'gamesBack' && c.expr === undefined) {
        ctx.addIssue({ code: 'custom', path: ['columns', i, 'expr'], message: 'expr is required' });
      }
    });
    const pts = byKey.get('PTS');
    if (!pts || pts.kind === 'gamesBack') {
      ctx.addIssue({ code: 'custom', path: ['columns'], message: 'a PTS sum or derived column is required' });
    }
    cfg.sort.forEach((s, i) => {
      if (!('column' in s)) return;
      const c = byKey.get(s.column);
      if (!c || c.kind === 'gamesBack') {
        ctx.addIssue({ code: 'custom', path: ['sort', i, 'column'], message: 'unknown or non-sortable column' });
      }
    });
  });

interface CompiledColumn {
  col: TableColumn;
  eq: CompiledEquation | null;
}

function compileColumns(config: TableConfig, variableNames: readonly string[]): CompiledColumn[] {
  const parsed = tableConfigSchema.parse(config) as TableConfig;
  const names = new Set(variableNames);
  const earlier = new Set<string>();
  return parsed.columns.map((col) => {
    if (col.kind === 'gamesBack') return { col, eq: null };
    try {
      const eq = compileEquation(col.expr as string, col.kind === 'sum' ? names : new Set(earlier));
      earlier.add(col.key);
      return { col, eq };
    } catch (e) {
      if (e instanceof EquationError) e.column = col.key;
      throw e;
    }
  });
}

export function validateTableConfig(config: TableConfig, variableNames: string[]): void {
  compileColumns(config, variableNames);
}

interface Entry {
  teamId: string;
  oppId: string;
  matchId: string;
  kickoffAt: string;
  outcome: Outcome;
  f: number;
  a: number;
  vars: Map<string, number>;
}

interface Totals {
  columns: Map<string, number>;
  f: number;
  a: number;
  w: number;
  l: number;
}

const outcomeOf = (s: number, o: number): Outcome => (s > o ? 'W' : s < o ? 'L' : 'D');

function entryVars(
  side: SideResult,
  opp: SideResult,
  outcome: Outcome,
  sport: Record<string, number>,
): Map<string, number> {
  const v = new Map<string, number>([
    ['P', 1],
    ['W', outcome === 'W' ? 1 : 0],
    ['D', outcome === 'D' ? 1 : 0],
    ['L', outcome === 'L' ? 1 : 0],
    ['F', side.score],
    ['A', opp.score],
  ]);
  for (const k of Object.keys(sport)) v.set(k, sport[k] as number);
  return v;
}

function totalsFor(
  teamId: string,
  entries: readonly Entry[],
  compiled: readonly CompiledColumn[],
  adjustments: ReadonlyMap<string, number> | undefined,
): Totals {
  const sums = new Map<string, number>();
  let f = 0;
  let a = 0;
  let w = 0;
  let l = 0;
  for (const e of entries) {
    if (e.teamId !== teamId) continue;
    f += e.f;
    a += e.a;
    if (e.outcome === 'W') w++;
    if (e.outcome === 'L') l++;
    for (const { col, eq } of compiled) {
      if (col.kind === 'sum' && eq) sums.set(col.key, (sums.get(col.key) ?? 0) + eq.evaluate(e.vars));
    }
  }
  const columns = new Map<string, number>();
  for (const { col, eq } of compiled) {
    if (col.kind === 'sum') {
      columns.set(col.key, norm((sums.get(col.key) ?? 0) + (adjustments?.get(col.key) ?? 0)));
    } else if (col.kind === 'derived' && eq) {
      columns.set(col.key, norm(eq.evaluate(columns)));
    } else {
      columns.set(col.key, 0);
    }
  }
  return { columns, f: norm(f), a: norm(a), w, l };
}

const SCALE = 1e9;

/** Round to 9 decimal places so float noise cannot decide ranking; -0 becomes 0. */
function norm(v: number): number {
  const scaled = v * SCALE;
  if (!Number.isFinite(v) || !Number.isFinite(scaled)) return v;
  const r = Math.round(scaled) / SCALE;
  return r === 0 ? 0 : r;
}

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Team {
  id: string;
  name: string;
}

function partition<T>(items: readonly T[], cmp: (a: T, b: T) => number): T[][] {
  const sorted = [...items].sort(cmp);
  const groups: T[][] = [];
  for (const it of sorted) {
    const g = groups[groups.length - 1];
    if (g && cmp(g[0] as T, it) === 0) g.push(it);
    else groups.push([it]);
  }
  return groups;
}

function buildTable(
  teams: readonly Team[],
  entries: readonly Entry[],
  config: TableConfig,
  compiled: readonly CompiledColumn[],
  adjustments: ReadonlyMap<string, ReadonlyMap<string, number>> | undefined,
): StandingsRow[] {
  const totals = new Map<string, Totals>();
  for (const t of teams) totals.set(t.id, totalsFor(t.id, entries, compiled, adjustments?.get(t.id)));
  const get = (id: string): Totals => totals.get(id) as Totals;
  const sortKeys: readonly SortKey[] = config.sort;

  const finalOrder = (a: Team, b: Team): number =>
    a.name.localeCompare(b.name, 'en') || cmpStr(a.name, b.name) || cmpStr(a.id, b.id);

  const rank = (group: Team[], keyIdx: number): Team[] => {
    if (group.length <= 1) return group;
    const key = sortKeys[keyIdx];
    if (!key) return [...group].sort(finalOrder);
    let parts: Team[][];
    if ('column' in key) {
      const sign = key.dir === 'asc' ? 1 : -1;
      const val = (t: Team): number => get(t.id).columns.get(key.column) ?? 0;
      parts = partition(group, (a, b) => sign * (val(a) - val(b)));
    } else if (key.tieBreaker === 'name') {
      parts = partition(group, (a, b) => a.name.localeCompare(b.name, 'en'));
    } else {
      const ids = new Set(group.map((t) => t.id));
      const mini = entries.filter((e) => ids.has(e.teamId) && ids.has(e.oppId));
      const stat = new Map<string, number[]>();
      for (const t of group) {
        const tt = totalsFor(t.id, mini, compiled, undefined);
        stat.set(t.id, [tt.columns.get('PTS') ?? 0, norm(tt.f - tt.a), tt.f]);
      }
      parts = partition(group, (a, b) => {
        const sa = stat.get(a.id) as number[];
        const sb = stat.get(b.id) as number[];
        for (let i = 0; i < sa.length; i++) {
          const d = (sb[i] as number) - (sa[i] as number);
          if (d !== 0) return d;
        }
        return 0;
      });
    }
    return parts.flatMap((p) => rank(p, keyIdx + 1));
  };

  const ordered = rank([...teams], 0);
  const leader = ordered[0] ? get(ordered[0].id) : undefined;
  return ordered.map((t, i) => {
    const tot = get(t.id);
    const mine = entries.filter((e) => e.teamId === t.id);
    const newest = mine.reverse();
    const outcomes = newest.map((e) => e.outcome);
    const first = outcomes[0];
    let run = 0;
    while (first !== undefined && outcomes[run] === first) run++;
    const cols = new Map(tot.columns);
    for (const { col } of compiled) {
      if (col.kind === 'gamesBack' && leader) {
        cols.set(col.key, ((leader.w - tot.w) + (tot.l - leader.l)) / 2);
      }
    }
    return {
      position: i + 1,
      teamId: t.id,
      teamName: t.name,
      values: Object.fromEntries(cols),
      form: outcomes.slice(0, FORM_LENGTH),
      streak: first === undefined ? '' : `${first}${run}`,
    };
  });
}

export function computeStandings(input: StandingsInput): StandingsTables {
  const { config, variables, teams, matches } = input;
  const known = new Set(teams.map((t) => t.id));
  for (const m of matches) {
    for (const id of [m.homeTeamId, m.awayTeamId]) {
      if (!known.has(id)) throw new Error(`match ${m.id} references unknown team ${id}`);
    }
  }

  const stamped = matches.map((m) => {
    const at = Date.parse(m.kickoffAt);
    if (!Number.isFinite(at)) throw new Error(`match ${m.id} has an unparseable kickoffAt`);
    return { m, at };
  });
  // Canonical order (kickoff instant, then id) so sums never depend on input order.
  stamped.sort((x, y) => x.at - y.at || cmpStr(x.m.id, y.m.id));

  const probe = stamped[0]?.m;
  const probed = probe
    ? variables(probe.home, probe.away)
    : variables({ score: 0 } as SideResult, { score: 0 } as SideResult);
  const probedKeys = Object.keys(probed).sort().join('\u0000');
  const sportVars = (side: SideResult, opp: SideResult, matchId: string): Record<string, number> => {
    const v = variables(side, opp);
    if (Object.keys(v).sort().join('\u0000') !== probedKeys) {
      throw new Error(`variables returned an inconsistent key set for match ${matchId}`);
    }
    return v;
  };
  const names = [...new Set([...BASE_VARIABLES, ...Object.keys(probed)])];
  const compiled = compileColumns(config, names);

  const overall: Entry[] = [];
  const homeEntries: Entry[] = [];
  const awayEntries: Entry[] = [];
  for (const { m } of stamped) {
    const mk = (teamId: string, oppId: string, side: SideResult, opp: SideResult): Entry => {
      const outcome = outcomeOf(side.score, opp.score);
      return {
        teamId,
        oppId,
        matchId: m.id,
        kickoffAt: m.kickoffAt,
        outcome,
        f: side.score,
        a: opp.score,
        vars: entryVars(side, opp, outcome, sportVars(side, opp, m.id)),
      };
    };
    const h = mk(m.homeTeamId, m.awayTeamId, m.home, m.away);
    const a = mk(m.awayTeamId, m.homeTeamId, m.away, m.home);
    overall.push(h, a);
    homeEntries.push(h);
    awayEntries.push(a);
  }

  const adj = new Map<string, Map<string, number>>();
  const sumKeys = new Set(compiled.filter((c) => c.col.kind === 'sum').map((c) => c.col.key));
  for (const a of input.adjustments ?? []) {
    if (!known.has(a.teamId) || !sumKeys.has(a.column)) continue;
    const per = adj.get(a.teamId) ?? new Map<string, number>();
    per.set(a.column, (per.get(a.column) ?? 0) + a.delta);
    adj.set(a.teamId, per);
  }

  return {
    overall: buildTable(teams, overall, config, compiled, adj),
    home: buildTable(teams, homeEntries, config, compiled, undefined),
    away: buildTable(teams, awayEntries, config, compiled, undefined),
  };
}
