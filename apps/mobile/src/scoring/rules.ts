import type { ClockState, LocalEvent, LocalMatch, NewOp, StoredPack } from '@ss/scoring';
import type { EventRef } from '@ss/sdk';
import { clockAt, MAX_EXTRA_PERIODS } from '@ss/scoring';
import {
  clockOfMinuteIn,
  MatchError,
  onField,
  reduceMatch,
  type ActionType,
  type LineupInput,
  type MatchEventInput,
  type SportDefinition,
} from '@ss/sport-engine';

/** What follows from the sport and the match, without a screen. */

export type Side = 'home' | 'away';
export const SIDES: readonly Side[] = ['home', 'away'];
export const otherSide = (side: Side): Side => (side === 'home' ? 'away' : 'home');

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
    const clockMs = clockOfMinuteIn(def, period, minute, added);
    if (clockMs !== null) return { period, clockMs };
  }
  return null;
}

/** The same for a minute that somebody typed; null when it was not played. */
export function clockOfPlayed(
  def: SportDefinition,
  clock: ClockState,
  minute: string,
  added: string,
): { period: number; clockMs: number } | null {
  // A match that was scored on the web has no clock to compare with.
  const last = clock.period || def.periods.count;
  const at = clockOfMinute(def, Number(minute), Number(added), last);
  if (!at || at.period < clock.period || clock.period === 0) return at;
  return at.clockMs <= clockAt(def, clock, Date.now()).clockMs ? at : null;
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

/**
 * Who can do this: on the field, and in a position that may. For a card also the bench, after
 * those on the field.
 */
export function eligible(action: ActionType, players: readonly Player[]): Player[] {
  const { allowedPositions } = action;
  const field = players.filter(
    ({ on, position }) =>
      on && (!allowedPositions || (position !== null && allowedPositions.includes(position))),
  );
  return action.fromBench ? [...field, ...onTheBench(players)] : field;
}

/** Who can come on. Somebody who went off earlier can, as many leagues allow it. */
export const onTheBench = (players: readonly Player[]): Player[] =>
  players.filter(({ on, sentOff }) => !on && !sentOff);

/** Who can be the second player of this: who comes on, or who gave the assist. */
export const partners = (
  action: ActionType,
  players: readonly Player[],
  playerId: string | null,
): Player[] =>
  action.substitution
    ? onTheBench(players)
    : players.filter((p) => p.on && p.playerId !== playerId);

export const needsPlayer = (action: ActionType): boolean =>
  action.requiresPlayer || action.substitution === true;

/** The lineups and events of the match for the sport engine. */
const engineLineups = (match: LocalMatch): Record<Side, LineupInput[]> => {
  const lineup = (side: Side): LineupInput[] =>
    match.lineups[side].map(({ playerId, starter, position }) => ({
      playerId,
      starter,
      position: position ?? undefined,
    }));
  return { home: lineup('home'), away: lineup('away') };
};
export const engineEvents = (events: readonly LocalEvent[]): MatchEventInput[] =>
  events.map((e) => ({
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

/** Who was on, and where, at a moment of the match. `except`: without this event. */
export function fieldAt(
  def: SportDefinition,
  match: LocalMatch,
  at: { period: number; clockMs: number },
  except?: LocalEvent,
): LocalMatch['onField'] {
  const before = match.timeline.filter(
    (e) =>
      e.seq !== except?.seq &&
      (e.period < at.period || (e.period === at.period && e.clockMs <= at.clockMs)),
  );
  return onField(def, { lineups: engineLineups(match), events: engineEvents(before) });
}

/**
 * The first action, in the order of play, with which the match cannot be finished. Null when
 * it is none of them.
 */
export function eventInTheWay(def: SportDefinition, match: LocalMatch): LocalEvent | null {
  const lineups = engineLineups(match);
  const fails = (events: readonly LocalEvent[]): boolean => {
    try {
      reduceMatch(def, { lineups, events: engineEvents(events) });
      return false;
    } catch (err) {
      if (err instanceof MatchError) return true;
      throw err;
    }
  };
  if (fails([])) return null;
  return match.timeline.find((_, i, all) => fails(all.slice(0, i + 1))) ?? null;
}

export const refOf = ({ opId, eventId }: LocalEvent): EventRef =>
  opId !== null ? { eventOpId: opId } : { eventId: eventId ?? undefined };

const voidOf = (event: LocalEvent): NewOp => ({ kind: 'void', ...refOf(event) });

/** The same event in the match as it is now; null when it was voided. */
export const findEvent = (
  match: LocalMatch,
  { opId, eventId }: Pick<LocalEvent, 'opId' | 'eventId'>,
): LocalEvent | null =>
  match.timeline.find((e) => (opId !== null ? e.opId === opId : e.eventId === eventId)) ?? null;

/** What a correction can change. */
export type Correction = Partial<
  Pick<LocalEvent, 'type' | 'playerId' | 'secondaryPlayerId' | 'position' | 'period' | 'clockMs'>
>;

/**
 * Corrects an event that was logged, or with null only removes it. The server keeps what was
 * logged for good, so the event is voided and logged again: both must be saved together.
 */
export function correctionOf(
  pack: StoredPack,
  event: LocalEvent,
  change: Correction | null,
): NewOp[] {
  if (!change) return [voidOf(event)];
  const { type, playerId, secondaryPlayerId, position, period, clockMs } = { ...event, ...change };
  const again: NewOp = {
    kind: 'event',
    type,
    teamId: pack.fixture[event.side].id,
    playerId: playerId ?? undefined,
    secondaryPlayerId: secondaryPlayerId ?? undefined,
    position: position ?? undefined,
    period,
    clockMs,
    // The server refuses it when someone else had removed the event already.
    replaces: refOf(event),
  };
  return [voidOf(event), again];
}

/** An admin typed the result. */
export const isTyped = (match: LocalMatch): boolean => match.problem === 'scoring.resultEntered';

/** It has a result that comes from its actions. */
export const isFinished = (match: LocalMatch): boolean =>
  match.status === 'COMPLETED' && !isTyped(match);

/** The match cannot be finished as it is, or not with this change; nothing was saved. */
export class CannotFinish extends Error {
  /** `key`: the i18n key of the reason. */
  constructor(readonly key: string) {
    super(`The match cannot be finished: ${key}`);
  }
}

/**
 * Why the match takes less than everything; null when it is open. `role`: no side is theirs.
 * `settled`: an admin has confirmed the result, and the user acts for one team only.
 */
export type Closure =
  'role' | 'settled' | 'notPlayable' | 'abandoned' | 'typed' | 'finished' | null;

/** Only admins and neutral scorers (`all`) change what the league has confirmed. */
export const isSettled = ({ record }: LocalMatch, all: boolean): boolean =>
  record.verification === 'league' && !all;

export function closureOf(match: LocalMatch, mayRecord: boolean, all: boolean): Closure {
  if (!mayRecord) return 'role';
  if (isSettled(match, all)) return 'settled';
  if (match.status === 'POSTPONED' || match.status === 'CANCELLED') return 'notPlayable';
  if (match.status === 'ABANDONED') return 'abandoned';
  if (isTyped(match)) return 'typed';
  return isFinished(match) ? 'finished' : null;
}

/** The server still takes corrections of a match that is over, but no clock. */
export const takesActions = (closure: Closure): boolean =>
  closure !== 'role' && closure !== 'settled' && closure !== 'notPlayable';
