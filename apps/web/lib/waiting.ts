import 'server-only';
import type { Translator } from '@ss/i18n';
import type { ScoringState, SideKey, WaitingMatch } from '@ss/sdk';

/** What stands between a provisional result and its confirmation. */
export type Waiting = Pick<WaitingMatch, 'openFlags' | 'notDone' | 'notSigned' | 'resultProblem'>;

const SIDES: readonly SideKey[] = ['home', 'away'];
const TEAM_ROLE = { home: 'HOME_TEAM', away: 'AWAY_TEAM' } as const;

/** The signature of a team by its account. */
export const signatureOf = ({ signOffs }: Pick<ScoringState, 'signOffs'>, side: SideKey) =>
  signOffs.find(({ role }) => role === TEAM_ROLE[side]);

/** The same as in the waiting list, from the state of one match. */
export const waitingOf = (state: ScoringState): Waiting => ({
  openFlags: state.flags.filter(({ outcome }) => outcome === 'open').length,
  notDone: SIDES.filter((side) => !state.seats.some((s) => s.side === side && s.doneAt !== null)),
  notSigned: SIDES.filter((side) => !signatureOf(state, side)),
  resultProblem: state.resultProblem,
});

/** In words, in the order in which it is settled. */
export function waitsFor(
  { openFlags, notDone, notSigned, resultProblem }: Waiting,
  teams: Record<SideKey, string>,
  t: Translator,
): string[] {
  const flags = openFlags === 1 ? 'fixtures.waits.flags.one' : 'fixtures.waits.flags.many';
  return [
    ...(resultProblem ? [t('fixtures.waits.impossible', { reason: t(resultProblem) })] : []),
    ...(openFlags > 0 ? [t(flags, { count: openFlags })] : []),
    ...notDone.map((side) => t('fixtures.waits.notDone', { team: teams[side] })),
    ...notSigned.map((side) => t('fixtures.waits.notSigned', { team: teams[side] })),
  ];
}
