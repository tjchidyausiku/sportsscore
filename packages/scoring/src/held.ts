import type { FixtureStatus, ScoringOp } from '@ss/sdk';

type Kind = ScoringOp['kind'];

/** What an abandoned match does not take: its clock and its end. Actions still count. */
const ENDING: readonly Kind[] = ['clock', 'finish', 'signOff', 'done'];
/** What a postponed or cancelled match does not take: everything but lineups. */
const SCORING: readonly Kind[] = [...ENDING, 'event', 'void', 'flag', 'withdrawFlag'];

/** The kinds that the server does not take until an admin reinstates the match. */
const heldIn = (status: FixtureStatus): readonly Kind[] =>
  status === 'POSTPONED' || status === 'CANCELLED' ? SCORING : status === 'ABANDONED' ? ENDING : [];

/** Whether some of these operations wait on the phone until an admin reinstates the match. */
export const isHeld = (status: FixtureStatus, ops: readonly ScoringOp[]): boolean =>
  ops.some((op) => heldIn(status).includes(op.kind));

/**
 * The kinds that must not be sent after one of this kind was held, until that one is. An action
 * may be about one before it, and the end of the match is about all of them.
 */
export const behind = (held: Kind): readonly Kind[] =>
  held === 'lineup' ? [] : ENDING.includes(held) ? ENDING : SCORING;
