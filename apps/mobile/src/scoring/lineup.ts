import { MAX_LINEUP, type LocalMatch, type StoredPack } from '@ss/scoring';
import type { LineupEntryInput } from '@ss/sdk';
import type { SportDefinition } from '@ss/sport-engine';
import { otherSide, SIDES, type Side } from './rules';

const SHIRT = /^\d{1,3}$/;

export type Part = 'starting' | 'bench' | 'out';

/** A player while the lineup is being chosen. */
export interface DraftPlayer {
  playerId: string;
  name: string;
  part: Part;
  /** As typed. */
  shirt: string;
  position: string | null;
}
export type Draft = Record<Side, DraftPlayer[]>;

/** What a tap on a player does. */
export const nextPart: Record<Part, Part> = { starting: 'bench', bench: 'out', out: 'starting' };

/**
 * The lineup as last saved, and then the rest of the squad. Without one nobody is in it yet:
 * the scorer taps those who play, and a hasty Save cannot put the whole squad on the field.
 */
export function draftOf(pack: StoredPack, match: LocalMatch, side: Side): DraftPlayer[] {
  const squad = new Map(pack.squads[side].map((p) => [p.playerId, p]));
  const chosen = match.lineups[side].map((e): DraftPlayer => ({
    playerId: e.playerId,
    name: squad.get(e.playerId)?.name ?? '',
    part: e.starter ? 'starting' : 'bench',
    shirt: String(e.shirtNumber ?? ''),
    position: e.position ?? null,
  }));
  const known = new Set(chosen.map((p) => p.playerId));
  const rest = pack.squads[side]
    .filter((p) => !known.has(p.playerId))
    .map((p): DraftPlayer => ({
      playerId: p.playerId,
      name: p.name,
      part: 'out',
      shirt: String(p.shirtNumber ?? ''),
      position: p.position,
    }));
  return [...chosen, ...rest];
}

export const entriesOf = (players: readonly DraftPlayer[]): LineupEntryInput[] =>
  players
    .filter((p) => p.part !== 'out')
    .map((p) => ({
      playerId: p.playerId,
      starter: p.part === 'starting',
      shirtNumber: p.shirt === '' ? null : Number(p.shirt),
      position: p.position,
    }));

export const isSame = (a: readonly DraftPlayer[], b: readonly DraftPlayer[]): boolean =>
  JSON.stringify(entriesOf(a)) === JSON.stringify(entriesOf(b));

/**
 * Whether everybody on the field has a place of their own, as a netball player has a bib.
 * Those are the sports that log a change of position.
 */
export const hasBibs = (def: SportDefinition): boolean => def.actions.some((a) => a.setsPosition);

export type LineupProblem =
  | { kind: 'shirt'; player: DraftPlayer }
  | { kind: 'shirtTwice'; players: [DraftPlayer, DraftPlayer]; shirt: number }
  | { kind: 'tooMany'; most: number }
  | { kind: 'otherTeam'; player: DraftPlayer }
  | { kind: 'inMatch'; player: DraftPlayer }
  | { kind: 'noBib'; player: DraftPlayer }
  | { kind: 'bibTwice'; players: [DraftPlayer, DraftPlayer]; position: string };

/** The first two that share a value; players without one share nothing. */
function pairBy<T>(
  players: readonly DraftPlayer[],
  valueOf: (p: DraftPlayer) => T | null,
): { players: [DraftPlayer, DraftPlayer]; value: T } | null {
  const seen = new Map<T, DraftPlayer>();
  for (const player of players) {
    const value = valueOf(player);
    if (value === null) continue;
    const first = seen.get(value);
    if (first) return { players: [first, player], value };
    seen.set(value, player);
  }
  return null;
}

/** The first thing that stops the lineup of a team from being saved. */
export function problemOf(
  def: SportDefinition,
  match: Pick<LocalMatch, 'timeline'>,
  draft: Draft,
  side: Side,
): LineupProblem | null {
  const chosen = draft[side].filter((p) => p.part !== 'out');
  if (chosen.length > MAX_LINEUP) return { kind: 'tooMany', most: MAX_LINEUP };
  const odd = chosen.find((p) => p.shirt !== '' && !SHIRT.test(p.shirt));
  if (odd) return { kind: 'shirt', player: odd };
  const shared = pairBy(chosen, (p) => (p.shirt === '' ? null : Number(p.shirt)));
  if (shared) return { kind: 'shirtTwice', players: shared.players, shirt: shared.value };

  const others = new Set(
    draft[otherSide(side)].filter((p) => p.part !== 'out').map((p) => p.playerId),
  );
  const both = chosen.find((p) => others.has(p.playerId));
  if (both) return { kind: 'otherTeam', player: both };

  // The match could not be finished: every action needs a player of the lineup.
  const active = new Set(
    match.timeline.filter((e) => e.side === side).flatMap((e) => [e.playerId, e.secondaryPlayerId]),
  );
  const missing = draft[side].find((p) => p.part === 'out' && active.has(p.playerId));
  if (missing) return { kind: 'inMatch', player: missing };

  if (!hasBibs(def)) return null;
  const starting = chosen.filter((p) => p.part === 'starting');
  const bare = starting.find((p) => p.position === null);
  if (bare) return { kind: 'noBib', player: bare };
  const bib = pairBy(starting, (p) => p.position);
  return bib && { kind: 'bibTwice', players: bib.players, position: bib.value };
}

/** Bibs that nobody starts in. A team may play short, so this only asks. */
export function emptyBibs(def: SportDefinition, players: readonly DraftPlayer[]): string[] {
  const starting = players.filter((p) => p.part === 'starting');
  if (!hasBibs(def) || starting.length === 0) return [];
  return def.positions
    .map(({ key }) => key)
    .filter((key) => !starting.some((p) => p.position === key));
}

export const changedSides = (from: Draft, to: Draft): Side[] =>
  SIDES.filter((side) => !isSame(from[side], to[side]));

/**
 * The lineups to send, in order. The server takes them one at a time and refuses a player who
 * is in the other team at that moment, so the team that gives a player up goes first. When both
 * do, the home team first goes without the players it gets.
 */
export function lineupSteps(from: Draft, to: Draft): { side: Side; entries: LineupEntryInput[] }[] {
  const step = (side: Side) => ({ side, entries: entriesOf(to[side]) });
  const chosen = (players: readonly DraftPlayer[]) =>
    new Set(entriesOf(players).map((e) => e.playerId));
  const gets = (side: Side) => {
    const others = chosen(from[otherSide(side)]);
    return step(side).entries.some((e) => others.has(e.playerId));
  };
  const sides = changedSides(from, to);
  if (sides.length < 2 || !gets('home')) return sides.map(step);
  if (!gets('away')) return [step('away'), step('home')];
  const others = chosen(from.away);
  const without = step('home').entries.filter((e) => !others.has(e.playerId));
  return [{ side: 'home', entries: without }, step('away'), step('home')];
}
