import type { FixtureStatus, ScoringState } from '@ss/sdk';
import type { LocalRecord } from './types';

/**
 * What a change on this phone does to the result of a finished match and to the agreement of
 * the teams, by the rules of apps/api/src/matches/verification.ts.
 */

/** The part of a match on its way through a projection that this is about. */
export interface Agreement {
  status: FixtureStatus;
  resultSource: ScoringState['resultSource'];
  official: ScoringState['officialScore'];
  /** Someone records a side for its team, or covers for it. */
  twoTeam: boolean;
  signOffs: ScoringState['signOffs'];
  refereeMustSign: boolean;
  /** That both teams or an admin agreed is known only from the server. */
  agreed: 'confirmed' | 'league' | null;
  hash: string | null;
  /** The entries have changed here, and no finish came after that. */
  isChanged: boolean;
  /** As the server last said. */
  stale: boolean;
  resultProblem: string | null;
}

export const NOTHING_NEW = { isChanged: false, stale: false, resultProblem: null } as const;

/** An entry or a lineup has changed, or who records the match: nobody has agreed to that. */
export const changed = <M extends Agreement>(m: M): M => ({
  ...m,
  signOffs: [],
  agreed: null,
  hash: null,
  isChanged: true,
});

/** The result comes from the entries. */
export const isMade = ({ status, resultSource }: Agreement): boolean =>
  status === 'COMPLETED' && resultSource === 'EVENTS';

/**
 * The result of a match of two teams follows its entries without another finish. When they make
 * no valid one, the old one stays.
 */
export function renewed<M extends Agreement>(
  m: M,
  make: () => { home: number; away: number } | { error: string },
): M {
  if (!m.twoTeam || !m.isChanged || !isMade(m)) return m;
  const result = make();
  return 'error' in result
    ? { ...m, stale: true, resultProblem: result.error }
    : { ...m, official: result, ...NOTHING_NEW };
}

export function recordOf(m: Agreement): LocalRecord {
  const { hash, stale, resultProblem: problem } = m;
  const waits =
    m.twoTeam || (m.refereeMustSign && !m.signOffs.some(({ role }) => role === 'REFEREE'));
  const typed = m.signOffs.length > 0 ? ('onePhone' as const) : null;
  const agreed = m.agreed ?? (waits ? ('provisional' as const) : typed);
  return { hash, verification: isMade(m) ? agreed : null, stale, problem };
}
