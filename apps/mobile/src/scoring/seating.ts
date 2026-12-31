import {
  needsClock,
  recordsHere,
  sidesOfOp,
  withoutEffect,
  type ClockState,
  type StoredPack,
  type ThisPhone,
} from '@ss/scoring';
import type { MatchPart, ScoringOp } from '@ss/sdk';
import { SIDES, type Side } from './rules';

/** Which phone does what in a match, from what the server last said. Without a screen. */

export const seatOf = (pack: StoredPack, side: Side) =>
  pack.state.seats.find((seat) => seat.side === side);

/**
 * The sides that this phone records for its user: what they chose; else those that this phone
 * has already, so that a match under way goes on without a question; else the only one that is
 * theirs. Null: they have to choose.
 */
export function sidesHere(
  pack: StoredPack,
  chosen: readonly Side[] | null,
  deviceId: string,
): Side[] | null {
  if (chosen && chosen.length > 0) return SIDES.filter((side) => chosen.includes(side));
  const { mySides } = pack;
  const has = mySides.filter((side) => seatOf(pack, side)?.deviceId === deviceId);
  if (has.length > 0) return has;
  return mySides.length === 1 ? [...mySides] : null;
}

/** The match and this phone, as far as the server lets the user record. */
export interface Standpoint {
  pack: StoredPack;
  phone: ThisPhone;
}

/**
 * `denied`: the server lets the user do nothing in this match. `forbidden`: the sides for which
 * it refused something since the match was fetched.
 */
export function standpointOf(
  stored: StoredPack,
  on: {
    deviceId: string;
    chosen: readonly Side[] | null;
    localClock: ClockState | null;
    own: readonly ScoringOp[];
    denied: boolean;
    forbidden: readonly Side[];
  },
): Standpoint {
  const { deviceId, chosen, localClock, own, denied, forbidden } = on;
  const may = (side: Side) => !denied && !forbidden.includes(side);
  const pack = { ...stored, mySides: stored.mySides.filter(may) };
  const sides = denied ? [] : sidesHere(pack, chosen && chosen.filter(may), deviceId);
  return { pack, phone: { deviceId, sides, localClock, own } };
}

/**
 * What of the user's the server does not take from this phone: unsent entries for a side, or
 * the names that they typed as sign-offs.
 */
export interface Stranded {
  of: Side | 'signOffs';
  opIds: readonly string[];
}

/**
 * `known`: every operation on this phone, to find what one is about. `signOffsRefused`: the
 * server said that the user may give none.
 */
export function strandedOf(
  { pack, phone }: Standpoint,
  known: readonly ScoringOp[],
  signOffsRefused: boolean,
): Stranded[] {
  const without = withoutEffect(pack, phone, phone.own, known);
  // What was done to a clock that another phone runs is no entry, and goes by itself.
  const ops = phone.own.filter((op) => without.has(op.opId) && !needsClock(op));
  const entries = SIDES.map((side) => ({
    of: side,
    opIds: ops.filter((op) => sidesOfOp(pack, op, known)[0] === side).map((op) => op.opId),
  }));
  const typed = maySignFor(pack) && !signOffsRefused ? [] : phone.own.filter(isSignOff);
  const signOffs = { of: 'signOffs' as const, opIds: typed.map((op) => op.opId) };
  return [...entries, signOffs].filter(({ opIds }) => opIds.length > 0);
}

const isSignOff = ({ kind }: ScoringOp): boolean => kind === 'signOff';

/**
 * Whether the user may type the names of who signs, as far as the match says. Two teams sign
 * with their accounts, and there the server answers for good.
 */
const maySignFor = ({ mySides, state }: StoredPack): boolean =>
  state.twoTeam || mySides.length === SIDES.length;

/** Who has a side on another phone. The name may be empty. Null: nobody. */
export const holderOf = (pack: StoredPack, deviceId: string, side: Side): string | null =>
  otherPhoneOf(pack, deviceId, side)?.name ?? null;

/** Whether to offer taking a side that another phone has. The server decides. */
export const mayTake = (pack: StoredPack, side: Side): boolean =>
  pack.mySides.includes(side) || seatOf(pack, side)?.kind === 'covering';

/**
 * What to take from other phones in order to record these sides. The clock comes along with the
 * home team when the same phone has both, as it did when one phone recorded everything.
 */
export function partsToTake(
  pack: StoredPack,
  deviceId: string,
  sides: readonly Side[],
): MatchPart[] {
  const held = sides.filter((side) => holderOf(pack, deviceId, side) !== null);
  const { clockPhone } = pack.state;
  const withClock =
    held.includes('home') &&
    clockPhone !== null &&
    clockPhone.deviceId === seatOf(pack, 'home')?.deviceId;
  return withClock ? [...held, 'clock'] : held;
}

/** Whether this phone has the part, as the server last said. */
export function hasPart(pack: StoredPack, deviceId: string, part: MatchPart): boolean {
  const holder = part === 'clock' ? pack.state.clockPhone : seatOf(pack, part);
  return holder?.deviceId === deviceId;
}

/** The other phone that runs the clock. Then this one neither changes it nor ends the match. */
export const otherClockPhone = ({ state: { clockPhone } }: StoredPack, deviceId: string) =>
  clockPhone && clockPhone.deviceId !== deviceId ? clockPhone : null;

/** The phone that has the part, other than this one: names alone can be the same, or empty. */
export const otherPhoneOf = (pack: StoredPack, deviceId: string, part: MatchPart) => {
  if (part === 'clock') return otherClockPhone(pack, deviceId);
  const seat = seatOf(pack, part);
  return seat && seat.deviceId !== deviceId ? seat : null;
};

/**
 * Whether the buttons of the clock are here. While nobody has it: on the phone of the home team,
 * and where the scorer asked for it or used it already (`wanted`).
 */
export function isClockHere({ pack, phone }: Standpoint, wanted: boolean): boolean {
  if (pack.state.clockPhone) return hasPart(pack, phone.deviceId, 'clock');
  return wanted || phone.own.some(needsClock) || recordsHere(pack, phone, 'home');
}
