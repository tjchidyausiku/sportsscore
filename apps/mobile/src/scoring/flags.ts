import type { Translator } from '@ss/i18n';
import type { LocalEvent, LocalFlag, LocalMatch } from '@ss/scoring';
import { takesActions, type Side } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** What the teams of a match disagree about, for the screen. */

export const openFlags = ({ flags }: Pick<LocalMatch, 'flags'>): LocalFlag[] =>
  flags.filter((flag) => flag.outcome === 'open');

/** Also whether an admin added the entry for a flag that something is missing. */
export const isAbout = ({ about }: LocalFlag, { opId, eventId }: LocalEvent): boolean =>
  about !== null && (eventId === null ? about.opId === opId : about.eventId === eventId);

/** The side that may flag from this phone now, or null. */
export const flagsNow = ({ match, closure, seat }: MatchView): Side | null =>
  takesActions(closure) && match.flagsFor !== null && seat.records(match.flagsFor)
    ? match.flagsFor
    : null;

/** What a team has to say about an entry. At most one flag of a side is open about it. */
export function flagsOn(match: Pick<LocalMatch, 'flags'>, event: LocalEvent) {
  const flags = match.flags.filter((flag) => isAbout(flag, event));
  return {
    open: flags.find((flag) => flag.outcome === 'open') ?? null,
    /** An admin decided about it, so it cannot be flagged again. */
    stands: flags.some((flag) => flag.outcome === 'dismissed'),
  };
}

/** "CAPS says this is wrong: it was offside" */
export function tellFlag(
  t: Translator,
  words: Words,
  flag: LocalFlag,
  /** The side of the reader. */
  own: Side | null,
): string {
  const missing = flag.missing !== null;
  const said =
    flag.bySide === own
      ? t(missing ? 'mobile.flag.missingMine' : 'mobile.flag.mine')
      : t(missing ? 'mobile.flag.missingTheirs' : 'mobile.flag.theirs', {
          team: words.team(flag.bySide),
        });
  return flag.note === null ? said : t('mobile.flag.withNote', { flag: said, note: flag.note });
}

/** The open flags that somebody else raised, in words to be read out, by the id of each. */
export function newsOf(t: Translator, words: Words, view: MatchView): Map<string, string> {
  const { match, seat } = view;
  const theirs = openFlags(match).filter((flag) => !seat.records(flag.bySide));
  return new Map(
    theirs.map((flag) => {
      const event = match.timeline.find((e) => isAbout(flag, e));
      const what = flag.missing ? words.missing(flag.missing) : event && words.event(event);
      return [flag.opId, [tellFlag(t, words, flag, null), what].filter(Boolean).join('. ')];
    }),
  );
}
