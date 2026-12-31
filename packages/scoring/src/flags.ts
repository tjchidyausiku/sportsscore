import type { FlagOps, MatchFlag, SideKey } from '@ss/sdk';
import type { LocalFlag } from './types';

/**
 * What becomes of the flags of a match, by the rules of apps/api/src/scoring/flags.service.ts.
 * Whether a flag may be raised at all is asked in `project`.
 */

/** A flag on its way through a projection. */
export interface Flag extends LocalFlag {
  /** The operations that raised it again while it was open. */
  also: readonly string[];
}

/** An entry, as far as a flag is about it. */
export interface Entry {
  opId: string | null;
  eventId: string | null;
  voided: boolean;
}

type RaiseOp = Extract<FlagOps, { kind: 'flag' }> & { opId: string };

const MAX_NOTE = 200;
/**
 * No control characters and no half of a surrogate pair. Written without `\p{…}`, which not
 * every version of Hermes can read.
 */
// eslint-disable-next-line no-control-regex
export const NO_CONTROL_CHARS = /^[^\u0000-\u001f\u007f-\u009f\ud800-\udfff]*$/u;

/** Whether the server takes this note with a flag. Spaces around it don't count. */
export function isNote(note: string): boolean {
  const text = note.trim();
  return text.length <= MAX_NOTE && NO_CONTROL_CHARS.test(text);
}

const isAbout = (flag: Flag, { opId, eventId }: Entry): boolean =>
  flag.about !== null &&
  (eventId === null ? flag.about.opId === opId : flag.about.eventId === eventId);

/** The flags as the server gave them. `entries`: those of the same state. */
export const fromServer = (flags: readonly MatchFlag[], entries: readonly Entry[]): Flag[] =>
  flags.map(({ id, opId, bySide, about, missing, note, outcome, decidedBy }) => ({
    opId,
    flagId: id,
    bySide,
    about:
      about === null
        ? null
        : refTo(
            entries.find((e) => e.eventId === about),
            about,
          ),
    missing,
    note,
    outcome,
    decidedBy,
    sent: true,
    also: [],
  }));

const refTo = (entry: Entry | undefined, eventId: string) => ({
  opId: entry?.opId ?? null,
  eventId,
});

/** Null when the server would refuse it. `entry` is what the operation is about. */
export function raise(flags: readonly Flag[], op: RaiseOp, entry: Entry | null): Flag[] | null {
  const own = flags.filter((f) => entry && f.bySide === op.side && isAbout(f, entry));
  if (entry && !entry.voided) {
    const open = own.find((f) => f.outcome === 'open');
    if (open) return flags.map((f) => (f === open ? { ...f, also: [...f.also, op.opId] } : f));
    if (own.some((f) => f.outcome === 'dismissed')) return null;
  }
  return [
    ...flags,
    {
      opId: op.opId,
      flagId: null,
      bySide: op.side,
      about: entry && { opId: entry.opId, eventId: entry.eventId },
      missing: op.missing ?? null,
      note: op.note?.trim() || null,
      outcome: entry?.voided ? 'corrected' : 'open',
      decidedBy: null,
      sent: false,
      also: [],
    },
  ];
}

const close = (
  flags: readonly Flag[],
  outcome: LocalFlag['outcome'],
  ends: (flag: Flag) => boolean,
): Flag[] => flags.map((f) => (f.outcome === 'open' && ends(f) ? { ...f, outcome } : f));

/** Null when there is no such flag. One that has ended stays as it is. */
export function withdraw(flags: readonly Flag[], flagOpId: string): Flag[] | null {
  const flag = flags.find((f) => f.opId === flagOpId || f.also.includes(flagOpId));
  return flag ? close(flags, 'withdrawn', (f) => f === flag) : null;
}

/** The entry is removed: nobody has to disagree with it any more. */
export const settleAbout = (flags: readonly Flag[], entry: Entry): Flag[] =>
  close(flags, 'corrected', (f) => isAbout(f, entry));

/** The team of `side` has added what was missing. */
export const settleAnswered = (flags: readonly Flag[], flagId: string, side: SideKey): Flag[] =>
  close(flags, 'corrected', (f) => f.flagId === flagId && !f.about && f.bySide !== side);
