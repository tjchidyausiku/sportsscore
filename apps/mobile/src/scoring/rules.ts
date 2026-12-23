import type { ClockState, LocalEvent, LocalMatch, NewOp, StoredPack } from '@ss/scoring';
import { clockAt } from '@ss/scoring';
import {
  matchMinute,
  onField,
  periodWindow,
  type ActionType,
  type LineupInput,
  type SportDefinition,
} from '@ss/sport-engine';

/** What follows from the sport and the match, without a screen. */

export type Side = 'home' | 'away';
export const SIDES: readonly Side[] = ['home', 'away'];
export const otherSide = (side: Side): Side => (side === 'home' ? 'away' : 'home');

/** The server knows no more periods of extra time. */
const MAX_EXTRA_PERIODS = 10;

/** A moment of the match, as it was when the scorer tapped. */
export interface Moment {
  period: number;
  clockMs: number;
  /** The phone's time. */
  at: number;
}

export function momentOf(def: SportDefinition, clock: ClockState, at: number): Moment {
  const { period, clockMs } = clockAt(def, clock, at);
  return { period, clockMs, at };
}

/** The period that can start after this one (0: the match has not started); null for none. */
export function nextPeriod(def: SportDefinition, period: number): number | null {
  const { count, overtimeMinutes } = def.periods;
  if (period < count) return period + 1;
  if (overtimeMinutes === undefined || period >= count + MAX_EXTRA_PERIODS) return null;
  return period + 1;
}

/**
 * Where a minute, as the timeline shows it, starts on the clock. Null when no period up to
 * `lastPeriod` has it: 46+1 exists in no sport, and 91 only in extra time.
 */
export function clockOfMinute(
  def: SportDefinition,
  minute: number,
  added: number,
  lastPeriod: number,
): { period: number; clockMs: number } | null {
  for (let period = 1; period <= lastPeriod; period++) {
    const { startMs, lengthMs } = periodWindow(def, period);
    const clockMs = added > 0 ? startMs + lengthMs + (added - 1) * 60_000 : (minute - 1) * 60_000;
    if (clockMs < startMs) continue;
    const shown = matchMinute(def, { period, clockMs });
    if (shown.minute === minute && shown.added === added) return { period, clockMs };
  }
  return null;
}

export interface Player {
  playerId: string;
  /** Empty when the phone does not know it. */
  name: string;
  shirtNumber: number | null;
  /** Where they play now, or at the time asked about. */
  position: string | null;
  on: boolean;
  sentOff: boolean;
}

/** The lineup of a team, with who is on: now, or at `field`. */
export function playersOf(
  pack: StoredPack,
  match: LocalMatch,
  side: Side,
  field: LocalMatch['onField'] = match.onField,
): Player[] {
  const names = new Map(pack.squads[side].map((p) => [p.playerId, p.name]));
  const shirts = new Map(match.lineups[side].map((e) => [e.playerId, e.shirtNumber ?? null]));
  return field[side]
    .map(({ playerId, on, sentOff, position }) => ({
      playerId,
      name: names.get(playerId) ?? '',
      shirtNumber: shirts.get(playerId) ?? null,
      position: position ?? null,
      on,
      sentOff,
    }))
    .sort((a, b) => (a.shirtNumber ?? Infinity) - (b.shirtNumber ?? Infinity) || 0);
}

/** Who can do this: on the field, and in a position that may. */
export const eligible = (action: ActionType, players: readonly Player[]): Player[] =>
  players.filter(
    ({ on, position }) =>
      on &&
      (!action.allowedPositions ||
        (position !== null && action.allowedPositions.includes(position))),
  );

/** Who can come on. Somebody who went off earlier can, as many leagues allow it. */
export const onTheBench = (players: readonly Player[]): Player[] =>
  players.filter(({ on, sentOff }) => !on && !sentOff);

export const needsPlayer = (action: ActionType): boolean =>
  action.requiresPlayer || action.substitution === true;

/** Who was on, and where, at a moment of the match, leaving out one event. */
export function fieldAt(
  def: SportDefinition,
  match: LocalMatch,
  at: { period: number; clockMs: number },
  except: LocalEvent,
): LocalMatch['onField'] {
  const lineup = (side: Side): LineupInput[] =>
    match.lineups[side].map(({ playerId, starter, position }) => ({
      playerId,
      starter,
      position: position ?? undefined,
    }));
  const events = match.timeline
    .filter(
      (e) =>
        e.seq !== except.seq &&
        (e.period < at.period || (e.period === at.period && e.clockMs <= at.clockMs)),
    )
    .map((e) => ({
      id: String(e.seq),
      seq: e.seq,
      type: e.type,
      side: e.side,
      playerId: e.playerId ?? undefined,
      secondaryPlayerId: e.secondaryPlayerId ?? undefined,
      position: e.position ?? undefined,
      period: e.period,
      clockMs: e.clockMs,
    }));
  return onField(def, { lineups: { home: lineup('home'), away: lineup('away') }, events });
}

export function voidOf({ opId, eventId }: LocalEvent): NewOp {
  return opId !== null
    ? { kind: 'void', eventOpId: opId }
    : { kind: 'void', eventId: eventId ?? undefined };
}

/** Why the match takes less than everything; null when it is open. */
export type Closure = 'role' | 'notPlayable' | 'abandoned' | 'typed' | 'finished' | null;

export function closureOf(match: LocalMatch, mayScore: boolean): Closure {
  if (!mayScore) return 'role';
  if (match.status === 'POSTPONED' || match.status === 'CANCELLED') return 'notPlayable';
  if (match.status === 'ABANDONED') return 'abandoned';
  if (match.problem === 'scoring.resultEntered') return 'typed';
  return match.status === 'COMPLETED' ? 'finished' : null;
}

/** The server still takes corrections of a match that is over, but no clock. */
export const takesActions = (closure: Closure): boolean =>
  closure !== 'role' && closure !== 'notPlayable';
