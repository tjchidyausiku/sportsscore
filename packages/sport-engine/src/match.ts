import { z } from 'zod';
import type {
  ActionType,
  LineupInput,
  MatchEventInput,
  MatchSummary,
  PlayerLine,
  SideResult,
  SportDefinition,
} from './types';

const MS_PER_MINUTE = 60000;
type Side = 'home' | 'away';

export class MatchError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(key);
    this.name = 'MatchError';
    this.key = key;
  }
}

export function sideResultSchema(def: SportDefinition): z.ZodType<SideResult> {
  const shape: Record<string, z.ZodNumber> = { score: z.number().int().min(0) };
  for (const f of def.sideFields) shape[f] = z.number().int().min(0);
  return z.object(shape).strict() as unknown as z.ZodType<SideResult>;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Own-property safe numeric accumulate; keeps the result an ordinary object. */
const put = (target: Record<string, number>, k: string, v: number): void => {
  Object.defineProperty(target, k, {
    value: v,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const add = (target: Record<string, number>, delta: Record<string, number> | undefined): void => {
  if (!delta) return;
  for (const [k, v] of Object.entries(delta)) {
    put(target, k, (own(target, k) ? (target[k] as number) : 0) + v);
  }
};

interface Resolved {
  ev: MatchEventInput;
  action: ActionType;
}

export function reduceMatch(
  def: SportDefinition,
  input: {
    lineups: { home: LineupInput[]; away: LineupInput[] };
    events: MatchEventInput[];
  },
): MatchSummary {
  const actions = new Map<string, ActionType>(def.actions.map((a) => [a.key, a]));
  const members: Record<Side, Set<string>> = {
    home: new Set(input.lineups.home.map((p) => p.playerId)),
    away: new Set(input.lineups.away.map((p) => p.playerId)),
  };

  const positions: Record<Side, Map<string, string | undefined>> = {
    home: new Map(input.lineups.home.map((p) => [p.playerId, p.position])),
    away: new Map(input.lineups.away.map((p) => [p.playerId, p.position])),
  };

  const seen = new Set<string>();
  for (const side of ['home', 'away'] as const) {
    for (const p of input.lineups[side]) {
      if (seen.has(p.playerId)) throw new MatchError('results.duplicatePlayer');
      seen.add(p.playerId);
    }
  }

  const bySeq = input.events.filter((e) => !e.voided).sort((a, b) => a.seq - b.seq);

  const results: Record<Side, SideResult> = {
    home: { score: 0 },
    away: { score: 0 },
  };
  for (const side of ['home', 'away'] as const) {
    for (const f of def.sideFields) put(results[side], f, 0);
  }
  const stats = new Map<string, Record<string, number>>();
  const statsFor = (side: Side, id: string): Record<string, number> => {
    const k = `${side}:${id}`;
    let s = stats.get(k);
    if (!s) {
      s = {};
      stats.set(k, s);
    }
    return s;
  };

  const resolved: Resolved[] = [];
  for (const ev of bySeq) {
    if (!Number.isInteger(ev.clockMs) || ev.clockMs < 0) {
      throw new MatchError('results.invalidClock');
    }
    const action = actions.get(ev.type);
    if (!action) throw new MatchError('results.unknownAction');
    if (action.requiresPlayer && !ev.playerId) throw new MatchError('results.playerRequired');
    if (action.substitution && (!ev.playerId || !ev.secondaryPlayerId)) {
      throw new MatchError('results.playerRequired');
    }
    for (const id of [ev.playerId, ev.secondaryPlayerId]) {
      if (id !== undefined && !members[ev.side].has(id)) {
        throw new MatchError('results.playerNotInLineup');
      }
    }
    if (action.allowedPositions) {
      const pos = positions[ev.side].get(ev.playerId ?? '');
      if (pos === undefined || !action.allowedPositions.includes(pos)) {
        throw new MatchError('results.positionCannotScore');
      }
    }
    const other: Side = ev.side === 'home' ? 'away' : 'home';
    const fx = action.effects;
    results[ev.side].score += fx.score ?? 0;
    results[other].score += fx.opponentScore ?? 0;
    add(results[ev.side], fx.side);
    if (ev.playerId) add(statsFor(ev.side, ev.playerId), fx.player);
    if (ev.secondaryPlayerId) add(statsFor(ev.side, ev.secondaryPlayerId), fx.secondaryPlayer);
    resolved.push({ ev, action });
  }

  // Match length: regulation, extended in overtime blocks when an event runs past it.
  const regulationMs = def.periods.count * def.periods.minutes * MS_PER_MINUTE;
  const otMs = (def.periods.overtimeMinutes ?? 0) * MS_PER_MINUTE;
  let lengthMs = regulationMs;
  if (otMs > 0) {
    const last = resolved.reduce((m, r) => Math.max(m, r.ev.clockMs), 0);
    if (last > regulationMs)
      lengthMs = regulationMs + Math.ceil((last - regulationMs) / otMs) * otMs;
  }
  const clamp = (ms: number): number => Math.min(Math.max(ms, 0), lengthMs);

  // Minutes depend on order: resolve on/off in clock order, ties by seq.
  const timeline = [...resolved].sort((a, b) => a.ev.clockMs - b.ev.clockMs || a.ev.seq - b.ev.seq);
  const players: PlayerLine[] = [];
  const onSince = new Map<string, number>();
  const onMs = new Map<string, number>();
  const sentOff = new Set<string>();
  const kk = (side: Side, id: string): string => `${side}:${id}`;

  for (const side of ['home', 'away'] as const) {
    for (const p of input.lineups[side]) {
      const k = kk(side, p.playerId);
      if (!onMs.has(k)) onMs.set(k, 0);
      if (p.starter) onSince.set(k, 0);
    }
  }
  const off = (k: string, at: number): void => {
    const since = onSince.get(k);
    if (since === undefined) return;
    onMs.set(k, (onMs.get(k) ?? 0) + Math.max(0, clamp(at) - since));
    onSince.delete(k);
  };
  for (const { ev, action } of timeline) {
    if (action.substitution && ev.playerId && ev.secondaryPlayerId) {
      off(kk(ev.side, ev.playerId), ev.clockMs);
      const onK = kk(ev.side, ev.secondaryPlayerId);
      if (!sentOff.has(onK) && !onSince.has(onK)) onSince.set(onK, clamp(ev.clockMs));
    }
    if (action.sendOff && ev.playerId) {
      const k = kk(ev.side, ev.playerId);
      off(k, ev.clockMs);
      sentOff.add(k);
    }
  }
  for (const k of [...onSince.keys()]) off(k, lengthMs);

  const lengthMin = lengthMs / MS_PER_MINUTE;
  for (const side of ['home', 'away'] as const) {
    for (const p of input.lineups[side]) {
      const k = kk(side, p.playerId);
      const line: PlayerLine = {
        playerId: p.playerId,
        side,
        minutesPlayed: Math.min(Math.floor((onMs.get(k) ?? 0) / MS_PER_MINUTE), lengthMin),
        sentOff: sentOff.has(k),
        stats: { ...(stats.get(k) ?? {}) },
      };
      if (p.position !== undefined) line.position = p.position;
      players.push(line);
    }
  }
  return { home: results.home, away: results.away, players };
}
