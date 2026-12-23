import { z } from 'zod';
import { MS_PER_MINUTE, periodOf, periodWindow } from './clock';
import { MatchError } from './errors';
import type {
  ActionType,
  LineupInput,
  MatchEventInput,
  MatchSummary,
  PlayerLine,
  SideResult,
  SportDefinition,
} from './types';

type Side = 'home' | 'away';
const SIDES = ['home', 'away'] as const;
type Lineups = Record<Side, LineupInput[]>;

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
  period: number;
}

const inMatchOrder = (a: Resolved, b: Resolved): number =>
  a.period - b.period || a.ev.clockMs - b.ev.clockMs || a.ev.seq - b.ev.seq;

const isClock = (ms: number): boolean => Number.isInteger(ms) && ms >= 0;

const isPosition = (def: SportDefinition, key: string | undefined): key is string =>
  def.positions.some((p) => p.key === key);

/** One player's state as the match goes on. */
interface Slot {
  side: Side;
  playerId: string;
  on: boolean;
  sentOff: boolean;
  position: string | undefined;
}

function kickOff(lineups: Partial<Lineups> | undefined): Record<Side, Map<string, Slot>> {
  const pitch = { home: new Map<string, Slot>(), away: new Map<string, Slot>() };
  for (const side of SIDES) {
    for (const p of lineups?.[side] ?? []) {
      pitch[side].set(p.playerId, {
        side,
        playerId: p.playerId,
        on: p.starter,
        sentOff: false,
        position: p.position,
      });
    }
  }
  return pitch;
}

/** Applies one event to the pitch and says who left it and who came on. */
function apply(
  def: SportDefinition,
  pitch: Record<Side, Map<string, Slot>>,
  { ev, action }: Resolved,
): { left: Slot[]; came?: Slot } {
  const acting = pitch[ev.side].get(ev.playerId ?? '');
  const left: Slot[] = [];
  let came: Slot | undefined;
  const leave = (slot: Slot): void => {
    if (slot.on) left.push(slot);
    slot.on = false;
  };
  const incoming = pitch[ev.side].get(ev.secondaryPlayerId ?? '');
  if (action.substitution && acting && incoming) {
    const wasOn = acting.on;
    leave(acting);
    if (!incoming.sentOff && !incoming.on) {
      incoming.on = true;
      came = incoming;
      // The substitute fills the place (netball's bib) of the player going off.
      if (wasOn && acting.position !== undefined) incoming.position = acting.position;
    }
  }
  if (action.sendOff && acting) {
    leave(acting);
    acting.sentOff = true;
  }
  if (action.setsPosition && acting && isPosition(def, ev.position)) acting.position = ev.position;
  return came ? { left, came } : { left };
}

/** The score as it stands. Needs no lineups, and skips events it cannot read. */
export function liveScore(
  def: SportDefinition,
  events: MatchEventInput[],
): { home: number; away: number } {
  const actions = new Map<string, ActionType>(def.actions.map((a) => [a.key, a]));
  const score = { home: 0, away: 0 };
  for (const ev of events) {
    const action = actions.get(ev.type);
    if (ev.voided || !action || !SIDES.includes(ev.side)) continue;
    score[ev.side] += action.effects.score ?? 0;
    score[ev.side === 'home' ? 'away' : 'home'] += action.effects.opponentScore ?? 0;
  }
  return score;
}

/**
 * Who is on now, who was sent off and where each one plays. Unlike `reduceMatch` it never
 * throws: it is for a match still being scored, so it skips what it cannot apply.
 */
export function onField(
  def: SportDefinition,
  input: { lineups: Lineups; events: MatchEventInput[] },
): Record<Side, { playerId: string; on: boolean; sentOff: boolean; position?: string }[]> {
  const actions = new Map<string, ActionType>(def.actions.map((a) => [a.key, a]));
  const timeline: Resolved[] = [];
  for (const ev of input.events) {
    const action = actions.get(ev.type);
    if (ev.voided || !action || !SIDES.includes(ev.side) || !isClock(ev.clockMs)) continue;
    const given = ev.period ?? 0;
    const period = Number.isInteger(given) && given >= 1 ? given : periodOf(def, ev.clockMs);
    timeline.push({ ev, action, period });
  }
  const pitch = kickOff(input.lineups);
  for (const r of timeline.sort(inMatchOrder)) apply(def, pitch, r);

  const view = (side: Side) =>
    [...pitch[side].values()].map(({ playerId, on, sentOff, position }) => ({
      playerId,
      on,
      sentOff,
      ...(position === undefined ? {} : { position }),
    }));
  return { home: view('home'), away: view('away') };
}

export function reduceMatch(
  def: SportDefinition,
  input: {
    lineups: Lineups;
    events: MatchEventInput[];
    /** How many periods were played, when known: extra time may pass without any event. */
    periodsPlayed?: number;
  },
): MatchSummary {
  const actions = new Map<string, ActionType>(def.actions.map((a) => [a.key, a]));
  const members: Record<Side, Set<string>> = {
    home: new Set(input.lineups.home.map((p) => p.playerId)),
    away: new Set(input.lineups.away.map((p) => p.playerId)),
  };

  const seen = new Set<string>();
  for (const side of SIDES) {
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
  for (const side of SIDES) {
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
    if (!isClock(ev.clockMs)) throw new MatchError('results.invalidClock');
    const period = ev.period ?? periodOf(def, ev.clockMs);
    periodWindow(def, period); // throws for a period this sport cannot have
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
    if (action.setsPosition && !isPosition(def, ev.position)) {
      throw new MatchError('results.positionRequired');
    }
    const other: Side = ev.side === 'home' ? 'away' : 'home';
    const fx = action.effects;
    results[ev.side].score += fx.score ?? 0;
    results[other].score += fx.opponentScore ?? 0;
    add(results[ev.side], fx.side);
    if (ev.playerId) add(statsFor(ev.side, ev.playerId), fx.player);
    if (ev.secondaryPlayerId) add(statsFor(ev.side, ev.secondaryPlayerId), fx.secondaryPlayer);
    resolved.push({ ev, action, period });
  }

  // Match length: every period played, whether an event shows it or the caller says so.
  const lastPeriod = resolved.reduce(
    (m, r) => Math.max(m, r.period),
    Math.max(def.periods.count, input.periodsPlayed ?? 0),
  );
  const last = periodWindow(def, lastPeriod);
  const lengthMs = last.startMs + last.lengthMs;

  // Positions and minutes depend on order, so walk the events as they happened.
  const pitch = kickOff(input.lineups);
  const players: PlayerLine[] = [];
  const onSince = new Map<string, number>();
  const onMs = new Map<string, number>();
  const kk = (side: Side, id: string): string => `${side}:${id}`;

  for (const side of SIDES) {
    for (const p of input.lineups[side]) {
      if (p.starter) onSince.set(kk(side, p.playerId), 0);
    }
  }
  const off = (k: string, at: number): void => {
    const since = onSince.get(k);
    if (since === undefined) return;
    onMs.set(k, (onMs.get(k) ?? 0) + Math.max(0, at - since));
    onSince.delete(k);
  };
  for (const r of [...resolved].sort(inMatchOrder)) {
    const { ev, action } = r;
    if (action.allowedPositions) {
      const pos = pitch[ev.side].get(ev.playerId ?? '')?.position;
      if (pos === undefined || !action.allowedPositions.includes(pos)) {
        throw new MatchError('results.positionCannotScore');
      }
    }
    // Stoppage time does not add to minutes played: keep the clock inside its own period.
    const { startMs, lengthMs: periodMs } = periodWindow(def, r.period);
    const at = Math.min(Math.max(ev.clockMs, startMs), startMs + periodMs);
    const { left, came } = apply(def, pitch, r);
    for (const slot of left) off(kk(slot.side, slot.playerId), at);
    if (came) onSince.set(kk(came.side, came.playerId), at);
  }
  for (const k of [...onSince.keys()]) off(k, lengthMs);

  const lengthMin = lengthMs / MS_PER_MINUTE;
  for (const side of SIDES) {
    for (const p of input.lineups[side]) {
      const k = kk(side, p.playerId);
      const line: PlayerLine = {
        playerId: p.playerId,
        side,
        minutesPlayed: Math.min(Math.floor((onMs.get(k) ?? 0) / MS_PER_MINUTE), lengthMin),
        sentOff: pitch[side].get(p.playerId)?.sentOff === true,
        stats: { ...(stats.get(k) ?? {}) },
      };
      if (p.position !== undefined) line.position = p.position;
      players.push(line);
    }
  }
  return { home: results.home, away: results.away, players };
}
