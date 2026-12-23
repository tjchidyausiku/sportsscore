import type { LocalMatch, Problem } from '@ss/scoring';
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
  /** An admin's result counts. `unknown`: the phone has not received it. */
  | { kind: 'typed'; unknown: boolean; refused: boolean }
  | { kind: 'abandoned' }
  | { kind: 'notFinished' }
  /** The server refused the finish. */
  | { kind: 'refused'; problem: Problem }
  /** So many actions that count are only on this phone. */
  | { kind: 'waiting'; count: number }
  /** Corrected since, and it cannot be finished again as it is. `key` says why. */
  | { kind: 'changed'; key: string };

export function standingOf({ match, pack, mine, sync }: MatchView): Standing {
  const problem = sync.problems.find(({ op }) => op.kind === 'finish');
  if (isTyped(match)) {
    const unknown = pack.fixture.resultSource !== 'MANUAL';
    return { kind: 'typed', unknown, refused: problem !== undefined };
  }
  if (problem) return { kind: 'refused', problem };
  if (match.status === 'ABANDONED') return { kind: 'abandoned' };
  if (match.status !== 'COMPLETED') return { kind: 'notFinished' };
  // The result is official before it is signed.
  const count = mine.filter((op) => op.kind !== 'signOff').length + sync.others;
  if (count > 0) return { kind: 'waiting', count };
  if (match.problem !== null) return { kind: 'changed', key: match.problem };
  return { kind: 'official' };
}
