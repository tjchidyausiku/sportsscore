import type { EventRef, MatchPart, ScoringOp, ScoringPack, Seat, SideKey } from '@ss/sdk';
import type { ThisPhone } from './types';

/**
 * Which side of the match an operation belongs to, and which operations hang together. The
 * store, the sending and the projection all ask here, so that they never differ.
 */

export const SIDES = ['home', 'away'] as const satisfies readonly SideKey[];

type Match = Pick<ScoringPack, 'fixture' | 'state'>;
/** With what the signed-in user may record of it. */
type OwnMatch = Match & Pick<ScoringPack, 'mySides' | 'teamSides' | 'everyTeam'>;

/**
 * Whether the user may act for every team, as admins and neutral scorers may. Whoever is linked
 * to both teams records both as well, and yet may not. A match that an earlier version kept
 * says only which sides are theirs.
 */
export const actsForAll = ({
  mySides,
  everyTeam,
}: Pick<ScoringPack, 'mySides' | 'everyTeam'>): boolean =>
  everyTeam && mySides.length === SIDES.length;

/** The sides of these, once each, home first. */
export const inOrder = (sides: Iterable<SideKey>): SideKey[] => {
  const all = new Set(sides);
  return SIDES.filter((side) => all.has(side));
};

const sideOfTeam = ({ fixture }: Match, teamId: string): SideKey | null =>
  SIDES.find((side) => fixture[side].id === teamId) ?? null;

/** The event that an operation removes or disagrees with, or is logged in place of. */
function refOf(op: ScoringOp): EventRef | undefined {
  if (op.kind === 'void') return op;
  return op.kind === 'event' ? op.replaces : op.kind === 'flag' ? op.about : undefined;
}

/** The operation that this one is about, if that is one of a phone. */
const aboutOp = (op: ScoringOp): string | undefined =>
  op.kind === 'withdrawFlag' ? op.flagOpId : refOf(op)?.eventOpId;

function sideOfRef(match: Match, ref: EventRef, ops: readonly ScoringOp[]): SideKey | null {
  const { eventId, eventOpId } = ref;
  const known = match.state.events.find((e) =>
    eventId === undefined ? e.clientId === eventOpId : e.id === eventId,
  );
  if (known) return sideOfTeam(match, known.teamId);
  if (eventOpId === undefined) return null;
  const logged = ops.find((op) => op.opId === eventOpId);
  return logged?.kind === 'event' ? sideOfTeam(match, logged.teamId) : null;
}

/**
 * The sides that an operation writes for, its own team's first: two when a correction moves an
 * event to the other team. A flag belongs to the side that flags. `ops`: what else this phone
 * knows, to find what it is about.
 */
export function sidesOfOp(match: Match, op: ScoringOp, ops: readonly ScoringOp[]): SideKey[] {
  // The entry that it is about is the other team's, and stays as it is.
  if (op.kind === 'flag' || op.kind === 'done') return [op.side];
  if (op.kind === 'withdrawFlag') {
    const { flagOpId } = op;
    const known = match.state.flags.find((f) => f.opId === flagOpId);
    const raised = ops.find((o) => o.opId === flagOpId);
    const side = known?.bySide ?? (raised?.kind === 'flag' ? raised.side : undefined);
    return side ? [side] : [];
  }
  const own = op.kind === 'lineup' || op.kind === 'event' ? sideOfTeam(match, op.teamId) : null;
  const ref = refOf(op);
  const about = ref ? sideOfRef(match, ref, ops) : null;
  return [...new Set([own, about])].filter((side) => side !== null);
}

/**
 * The side that an operation belongs to. Null for the clock, the end of the match and a
 * sign-off, and when nobody here knows the event. `events`: the operations on this phone.
 */
export const sideOfOp = (
  pack: Match,
  op: ScoringOp,
  events: readonly ScoringOp[],
): SideKey | null => sidesOfOp(pack, op, events)[0] ?? null;

const keyOf = ({ eventId, eventOpId }: EventRef): string =>
  eventId === undefined ? `op ${eventOpId}` : `id ${eventId}`;

/**
 * The ids of `chosen` and of all that cannot go without them, directly or through others: what
 * is about one of these events or flags, and a correction whose void is among them. `ops` in the
 * order of logging, in which nothing is about something later.
 */
export function withDependents(
  ops: readonly ScoringOp[],
  chosen: (op: ScoringOp) => boolean,
): Set<string> {
  const found = new Set<string>();
  const voids = new Set<string>();
  for (const op of ops) {
    const ref = refOf(op);
    const about = aboutOp(op);
    const depends =
      (about !== undefined && found.has(about)) ||
      (op.kind === 'event' && ref !== undefined && voids.has(keyOf(ref)));
    if (!depends && !chosen(op)) continue;
    found.add(op.opId);
    if (op.kind === 'void') voids.add(keyOf(op));
  }
  return found;
}

/** Whose entries are not complete without this. Nobody here may know what it is about. */
const sidesLeft = (op: ScoringOp, sides: readonly SideKey[]): readonly SideKey[] =>
  sides.length > 0 || needsClock(op) || op.kind === 'signOff' ? sides : SIDES;

/**
 * The next request: the oldest of `own` that may go now. The server knows what an operation is
 * about only from the same request or once it has it. So one about an event or a flag that still
 * waits on this phone (`waiting`, whoever logged it) goes only behind that one. And a void goes
 * along with its correction: between two requests another phone could take the side, and the
 * event would be gone with nothing in its place.
 *
 * `done` says that all of its side has arrived: it goes only when nothing of that side that was
 * logged before it stays here. `sidesOf`: see `sidesOfOp`.
 */
export function nextBatch(
  own: readonly ScoringOp[],
  waiting: ReadonlySet<string>,
  aside: ReadonlySet<string>,
  limit: number,
  sidesOf: (op: ScoringOp) => readonly SideKey[],
): ScoringOp[] {
  const batch: ScoringOp[] = [];
  const left = new Set<SideKey>();
  const going = new Set<string>();
  for (const op of own) {
    if (batch.length === limit) break;
    const about = aboutOp(op);
    const early = about !== undefined && waiting.has(about) && !going.has(about);
    const isEarly = early || (op.kind === 'done' && left.has(op.side));
    if (isEarly || aside.has(op.opId)) {
      for (const side of sidesLeft(op, sidesOf(op))) left.add(side);
      continue;
    }
    batch.push(op);
    going.add(op.opId);
  }
  const last = batch.at(-1);
  const next = last && own[own.indexOf(last) + 1];
  const isSplit =
    last?.kind === 'void' &&
    next?.kind === 'event' &&
    next.replaces !== undefined &&
    keyOf(next.replaces) === keyOf(last);
  // A malformed operation is looked for one by one: then they cannot go together.
  if (isSplit && batch.length > 1) batch.pop();
  return batch;
}

const seatOf = ({ state }: Match, side: SideKey): Seat | undefined =>
  state.seats.find((seat) => seat.side === side);

/** What only the phone that runs the clock may send. */
export const needsClock = ({ kind }: Pick<ScoringOp, 'kind'>): boolean =>
  kind === 'clock' || kind === 'finish';

/**
 * Whether the server would take this kind of operation for the side from this phone's user. One
 * that is free and that they chose to cover comes with the operation.
 */
function takes(match: OwnMatch, phone: ThisPhone, side: SideKey, kind: ScoringOp['kind']): boolean {
  const seat = seatOf(match, side);
  const isHere = seat?.deviceId === phone.deviceId;
  const isCovered = seat?.kind === 'covering';
  if (!match.mySides.includes(side)) {
    return seat ? isHere && isCovered : (phone.sides ?? []).includes(side);
  }
  // A lineup needs no seat, and a team gets its side back unasked from whoever covers for it.
  return !seat || isHere || kind === 'lineup' || (isCovered && match.teamSides.includes(side));
}

/**
 * The same for another user of this phone. What they may do is not known here, and their goal
 * must not disappear because someone else signed in. So only a seat that no team gets back
 * unasked stands in its way.
 */
function takesFromOther(
  match: Match,
  { deviceId }: ThisPhone,
  side: SideKey,
  kind: ScoringOp['kind'],
): boolean {
  const seat = seatOf(match, side);
  return !seat || seat.deviceId === deviceId || kind === 'lineup' || seat.kind === 'covering';
}

/**
 * What changes the match, or says that it should be. `done` may bring a seat, and with it make
 * the match one of two teams. As in apps/api/src/scoring/sync.service.ts.
 */
const CHANGING: readonly ScoringOp['kind'][] = [
  ...(['lineup', 'event', 'void', 'flag', 'finish', 'done'] as const),
];

/** The operations that the server would not take from this phone as things are, by id. */
export function withoutEffect(
  match: OwnMatch,
  phone: ThisPhone,
  pending: readonly ScoringOp[],
  known: readonly ScoringOp[],
): Set<string> {
  const { clockPhone } = match.state;
  const otherClock = clockPhone !== null && clockPhone.deviceId !== phone.deviceId;
  const own = new Set(phone.own.map((op) => op.opId));
  // Once an admin has confirmed the result, only admins and neutral scorers change the match.
  const isSettled = match.state.verification === 'league' && !actsForAll(match);
  return withDependents(pending, (op) => {
    if (isSettled && own.has(op.opId) && CHANGING.includes(op.kind)) return true;
    if (needsClock(op)) return otherClock;
    const mayGo = own.has(op.opId) ? takes : takesFromOther;
    return sidesOfOp(match, op, known).some((side) => !mayGo(match, phone, side, op.kind));
  });
}

/** The kind of seat that the user gets with an operation for this side. */
export function claimKind(match: OwnMatch, side: SideKey): Seat['kind'] {
  if (match.teamSides.includes(side)) return 'team';
  return match.mySides.includes(side) ? 'neutral' : 'covering';
}

/** Whether this phone records the side now. */
export function recordsHere(match: OwnMatch, phone: ThisPhone, side: SideKey): boolean {
  const seat = seatOf(match, side);
  if (seat && seat.deviceId !== phone.deviceId) return false;
  return (phone.sides ?? match.mySides).includes(side);
}

export type Refusals = Map<MatchPart, 'taken' | 'forbidden'>;

/** Whether an operation waits because its side was refused. A lineup needs no seat. */
export const isRefused = (refusals: Refusals, op: ScoringOp, sides: readonly SideKey[]): boolean =>
  sides.some((side) => {
    const refusal = refusals.get(side);
    return refusal === 'forbidden' || (refusal === 'taken' && op.kind !== 'lineup');
  });
