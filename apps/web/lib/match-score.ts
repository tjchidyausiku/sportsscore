import type { PublicFixture } from '@ss/sdk';

/** The score to show: as it stands in a live match, else the result's. Null before there is one. */
export function scoreOf({
  live,
  homeResult,
  awayResult,
}: Pick<PublicFixture, 'live' | 'homeResult' | 'awayResult'>): {
  home: number;
  away: number;
  /** False while the match is on: nobody has won or lost yet. */
  final: boolean;
} | null {
  if (live) return { home: live.home, away: live.away, final: false };
  if (!homeResult || !awayResult) return null;
  return { home: homeResult.score, away: awayResult.score, final: true };
}
