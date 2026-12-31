import { actsForAll, type LocalMatch, type Problem } from '@ss/scoring';
import { liveScore, type PlayerLine, type SportDefinition } from '@ss/sport-engine';
import { engineEvents, isTyped, type Side } from './rules';
import type { MatchView } from './useMatch';

/** What the report says about a match, without a screen. */

/** The score of each period that was played, from its actions. */
export function scoreByPeriod(
  def: SportDefinition,
  { clock, status, timeline }: LocalMatch,
): { period: number; home: number; away: number }[] {
  // A match that was scored on the web has no clock.
  const played = clock.period || (status === 'COMPLETED' ? def.periods.count : 0);
  const last = timeline.reduce((max, e) => Math.max(max, e.period), played);
  return Array.from({ length: last }, (_, i) => {
    const period = i + 1;
    const events = timeline.filter((e) => e.period === period);
    return { period, ...liveScore(def, engineEvents(events)) };
  });
}

/**
 * When each side scored, as `write` puts it. Empty for a sport with too many scores to name:
 * the same in which followers are told the score of a period only.
 */
export function scoringTimes(
  def: SportDefinition,
  { timeline }: LocalMatch,
  write: (at: { minute: number; added: number }) => string,
): Record<Side, string[]> {
  const times: Record<Side, string[]> = { home: [], away: [] };
  if (def.notify !== 'everyScore') return times;
  for (const event of timeline) {
    const { home, away } = liveScore(def, engineEvents([event]));
    if (home > 0) times.home.push(write(event));
    if (away > 0) times.away.push(write(event));
  }
  return times;
}

/** Every stat that the sport counts for a player, in the order of its actions. */
export const statsOf = (def: SportDefinition): string[] => [
  ...new Set(
    def.actions.flatMap(({ effects }) => [
      ...Object.keys(effects.player ?? {}),
      ...Object.keys(effects.secondaryPlayer ?? {}),
    ]),
  ),
];

export interface ReportPlayer {
  playerId: string;
  starter: boolean;
  position: string | null;
  /** Minutes and stats. Null until the match is finished, and for a typed result. */
  line: PlayerLine | null;
}

export const reportPlayers = ({ lineups, summary }: LocalMatch, side: Side): ReportPlayer[] =>
  lineups[side].map(({ playerId, starter, position }) => ({
    playerId,
    starter,
    position: position ?? null,
    line: summary?.players.find((p) => p.side === side && p.playerId === playerId) ?? null,
  }));

/** How far the result is the official one. */
export type Standing =
  | { kind: 'official' }
  /** Of two teams. How far they, or the league, agree to it. */
  | { kind: 'provisional' | 'confirmed' | 'league' }
  /** Of one phone: the referee must sign it, and has not. */
  | { kind: 'referee' }
  /** Of two teams: the server is still to make it from what arrived last. */
  | { kind: 'updating' }
  /** An admin's result counts. */
  | { kind: 'typed'; refused: boolean }
  | { kind: 'abandoned' }
  | { kind: 'notFinished' }
  /** The server refused the finish. */
  | { kind: 'refused'; problem: Problem }
  /** So many actions of the user that count are only on this phone. */
  | { kind: 'waiting'; count: number }
  /** Something of someone else is only on this phone. `score` is that of the official result. */
  | { kind: 'others'; score: Score | null }
  /** Corrected since, and it cannot be finished again as it is. `key` says why. */
  | { kind: 'changed'; key: string }
  /** The official result is another one: actions arrived after it. */
  | { kind: 'outdated'; score: Score };

type Score = NonNullable<LocalMatch['official']>;

const isScore = (official: Score | null, { score }: LocalMatch): boolean =>
  official?.home === score.home && official.away === score.away;

export function standingOf({ match, own, mine, sync, seat }: MatchView): Standing {
  const { official } = own;
  const problem = sync.problems.find(({ op }) => op.kind === 'finish');
  if (isTyped(match)) return { kind: 'typed', refused: problem !== undefined };
  // It no longer matters once the match was finished with this score, or is about to be.
  if (problem && !isScore(official, own)) return { kind: 'refused', problem };
  if (match.status === 'ABANDONED') return { kind: 'abandoned' };
  if (match.status !== 'COMPLETED') return { kind: 'notFinished' };
  // The result is official before it is signed.
  const signing = mine.filter((op) => op.kind === 'signOff').length - seat.strandedOf('signOffs');
  const count = seat.denied ? 0 : sync.waiting - signing;
  if (count > 0) return { kind: 'waiting', count };
  // What is wrong on the server comes before what others have not sent.
  if (own.status === 'COMPLETED') {
    if (own.problem !== null) return { kind: 'changed', key: own.problem };
    if (own.twoTeam && own.record.stale) return { kind: 'updating' };
    if (official && !isScore(official, own)) return { kind: 'outdated', score: official };
  }
  if (sync.others > 0) return { kind: 'others', score: official };
  if (official === null) return { kind: 'notFinished' };
  return { kind: agreementOf(own) };
}

/** What a result is that comes from the entries. */
function agreementOf({ record, twoTeam }: LocalMatch) {
  const { verification } = record;
  if (verification === 'confirmed' || verification === 'league') return verification;
  if (twoTeam) return 'provisional';
  // That of one phone is official before anybody signs it, unless the referee must.
  return verification === 'provisional' ? 'referee' : 'official';
}

/** Whether the score on screen is that of the official result now. */
export const isOfficial = (standing: Standing, { match, own }: MatchView): boolean =>
  ['official', 'confirmed', 'league', 'typed'].includes(standing.kind) ||
  (standing.kind === 'others' &&
    isScore(standing.score, match) &&
    !['provisional', 'referee'].includes(agreementOf(own)));

/** What a picture of the result says about it; null for the official one. */
export type ShareNote = 'provisional' | 'notOfficial' | null;

export function shareNoteOf(standing: Standing, view: MatchView): ShareNote {
  if (isOfficial(standing, view)) return null;
  const { kind } = standing;
  const isResult = kind === 'others' && isScore(standing.score, view.match);
  return kind === 'provisional' || kind === 'referee' || isResult ? 'provisional' : 'notOfficial';
}

/** Whether the user may type the names of who signs, unless the server said otherwise. */
export const maySign = ({ pack, seat }: MatchView): boolean =>
  actsForAll(pack) && seat.strandedOf('signOffs') === 0;

/**
 * Whether the score on screen can be signed with typed names: only as the official one, or what
 * will be. Two teams sign with their accounts: see `ReviewPage`.
 */
export function canSign(standing: Standing, view: MatchView): boolean {
  const { match, own } = view;
  return (
    !match.twoTeam &&
    match.status === 'COMPLETED' &&
    maySign(view) &&
    !['refused', 'changed', 'outdated'].includes(standing.kind) &&
    isScore(own.official, match)
  );
}

/** Whether a new finish is what makes the result right, and the user may give one: whoever runs the clock. */
export const needsFinish = (standing: Standing, { closure, seat, match }: MatchView): boolean =>
  !(match.twoTeam && closure === 'finished') &&
  seat.clockHolder === null &&
  (closure === null || closure === 'finished') &&
  ['refused', 'changed', 'outdated'].includes(standing.kind);
