import type { Translator } from '@ss/i18n';
import { actsForAll, type LocalEvent, type LocalMatch } from '@ss/scoring';
import type { ScoringState, SignOff } from '@ss/sdk';
import { isAbout, openFlags } from './flags';
import type { OpenMatchState } from './openMatch';
import { SIDES, type Side } from './rules';
import { hasPart } from './seating';
import type { ScoringSync, Signed } from './sync';
import type { MatchView } from './useMatch';
import { sentence, type Words } from './words';

/** How two teams agree to a match, without a screen. */

const TEAM_ROLE = { home: 'HOME_TEAM', away: 'AWAY_TEAM' } as const;

/** Of the team, by the account of somebody linked to it. */
export const signatureOf = (
  { signOffs }: Pick<LocalMatch, 'signOffs'>,
  side: Side,
): SignOff | undefined => signOffs.find(({ role }) => role === TEAM_ROLE[side]);

/** Of the referee, by the name that was typed. */
export const refereeOf = ({ signOffs }: Pick<LocalMatch, 'signOffs'>): SignOff | undefined =>
  signOffs.find(({ role }) => role === 'REFEREE');

/** Nothing more happens in the match but what is still to be entered. */
export const isPlayed = ({ match, def }: Pick<MatchView, 'match' | 'def'>): boolean =>
  match.status === 'COMPLETED' ||
  (match.status === 'LIVE' && match.clock.periodEnded && match.clock.period >= def.periods.count);

/** Whether there is something for two teams to check. */
export const canReview = (view: MatchView): boolean =>
  view.match.twoTeam && view.closure !== 'typed' && isPlayed(view);

/** Whether the match has a result that somebody is still to sign. */
export const isToSign = ({ match }: MatchView): boolean =>
  match.twoTeam && match.record.verification === 'provisional';

/**
 * Whether the user has a signature to give that is still missing, now or once the rest is
 * settled. Nobody signs for both teams.
 */
export function owesSignature(view: MatchView): boolean {
  const { match, pack, seat, userId } = view;
  if (match.status !== 'COMPLETED' || !isToSign(view) || seat.denied) return false;
  const hasSigned = match.signOffs.some((s) => s.method === 'account' && s.userId === userId);
  return !hasSigned && pack.teamSides.some((side) => !signatureOf(match, side));
}

/**
 * Whether the referee can sign on this phone, as far as it knows: it records the match, or
 * belongs to somebody who may act for every team.
 */
export const isRefereeHere = ({ pack, seat }: MatchView): boolean =>
  !seat.denied &&
  (actsForAll(pack) ||
    (pack.teamSides.length > 0 && SIDES.some((side) => hasPart(pack, seat.deviceId, side))));

/**
 * The first thing in the way of any signature, in words; null when there is none. The server
 * checks the same: see signing.service.ts of the API.
 */
export function whyNotYet(t: Translator, words: Words, view: MatchView): string | null {
  const { match, sync, mine, old } = view;
  const { problem, stale, hash } = match.record;
  if (!sync.online || old !== null) return t('mobile.review.why.offline');
  if (mine.length > 0) return t('mobile.review.why.unsent');
  if (sync.others > 0) return t('mobile.review.why.others');
  if (problem !== null) {
    return t('mobile.review.why.impossible', { reason: sentence(words.reason(problem)) });
  }
  if (stale || hash === null) return t('mobile.review.why.updating');
  if (openFlags(match).length > 0) return words.reason('scoring.flagsOpen');
  const notDone = SIDES.find((s) => !match.done.includes(s));
  return notDone ? t('mobile.review.why.notDone', { team: words.team(notDone) }) : null;
}

/** The same for this team. */
export function whyNotSign(t: Translator, words: Words, view: MatchView, side: Side) {
  const { match, pack, userId } = view;
  const why = whyNotYet(t, words, view);
  if (why !== null) return why;
  if (signatureOf(match, side)) return t('mobile.review.why.signed', { team: words.team(side) });
  const isOwn = match.signOffs.some((s) => s.method === 'account' && s.userId === userId);
  if (isOwn) return words.reason('scoring.sameSigner');
  const isFirst = pack.state.refereeMustSign && !refereeOf(match);
  return isFirst ? words.reason('scoring.refereeFirst') : null;
}

/**
 * The entries by the minute. Those of one team with the same action in the same minute stand
 * together. `isDouble`: one of these was added by an admin, because the other team missed it,
 * and the team's own entry of the same thing may be the one next to it.
 */
export function entriesOf({ timeline, flags }: Pick<LocalMatch, 'timeline' | 'flags'>) {
  const upheld = flags.filter((flag) => flag.missing !== null && flag.outcome === 'upheld');
  const isAdded = (event: LocalEvent) => upheld.some((flag) => isAbout(flag, event));
  const groups = new Map<string, LocalEvent[]>();
  for (const event of timeline) {
    const { side, type, period, minute, added } = event;
    const key = [side, type, period, minute, added].join(' ');
    groups.set(key, [...(groups.get(key) ?? []), event]);
  }
  return [...groups.values()].flatMap((group) => {
    const isDouble = group.some(isAdded) && !group.every(isAdded);
    return group.map((event) => ({ event, isDouble }));
  });
}

/**
 * What became of a signature. `lost`: the server does not have it. `unknown`: it did not answer.
 * `refused`: the i18n key of the reason.
 */
export type SignAnswer = 'signed' | 'lost' | 'unknown' | { refused: string };

export interface Signing {
  /**
   * Signs for the team the record with this hash, that of the page that the person saw. It is
   * neither kept nor sent again: without an answer it asks how the match stands. Never rejects.
   */
  sign(side: Side, recordHash: string): Promise<SignAnswer>;
  /** The same with the name of the referee, whoever signed as one before. */
  refereeSign(name: string, recordHash: string): Promise<SignAnswer>;
}

export function createSigning(deps: {
  /** The signed-in user. */
  userId: string;
  scoring: ScoringSync;
  orgId: string;
  fixtureId: string;
  state: () => OpenMatchState;
  refresh: (change?: Partial<OpenMatchState>) => Promise<boolean>;
  load: () => Promise<void>;
}): Signing {
  const { userId, scoring, orgId, fixtureId, state, refresh, load } = deps;
  async function send(
    request: () => Promise<Signed>,
    /** Whether the signature is there. */
    isThere: (state: ScoringState) => boolean,
  ): Promise<SignAnswer> {
    const answer = await request();
    if (answer === 'signed') {
      await refresh({ heardAt: Date.now() });
      return answer;
    }
    const revision = state().pack?.state.revision ?? 0;
    const asked = await scoring.follow(orgId, fixtureId, revision);
    if (asked === 'heard') await refresh({ heardAt: Date.now() });
    if (answer !== 'unanswered') {
      // The rights of the user may have changed.
      if (answer.refused === 'scoring.teamForbidden') void load();
      return answer;
    }
    const { pack } = state();
    if (asked !== 'heard' || !pack) return 'unknown';
    return isThere(pack.state) ? 'signed' : 'lost';
  }
  return {
    sign: (side, recordHash) =>
      send(
        () => scoring.sign(orgId, fixtureId, { side, recordHash }),
        (now) => signatureOf(now, side) !== undefined,
      ),
    refereeSign: (name, recordHash) =>
      send(
        () => scoring.refereeSign(orgId, fixtureId, { name, recordHash }),
        // The same name typed by somebody else names another phone. What was signed for another
        // record is gone, so an earlier signature of this user is as good.
        (now) => {
          const signed = refereeOf(now);
          return signed?.name === name && signed.userId === userId;
        },
      ),
  };
}
