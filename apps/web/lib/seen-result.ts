import type { FixtureView, SideResult } from '@ss/sdk';

/** A result in one spelling, whatever the order of its fields, to compare it with another. */
export function seenResult({
  homeResult,
  awayResult,
}: Pick<FixtureView, 'homeResult' | 'awayResult'>): string {
  const side = (result: SideResult | null) =>
    result && Object.entries(result).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([side(homeResult), side(awayResult)]);
}
