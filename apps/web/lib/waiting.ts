import 'server-only';
import type { Translator } from '@ss/i18n';
import type { ScoringState, SideKey, WaitingMatch } from '@ss/sdk';

/** What stands between a provisional result and its confirmation. */
export type Waiting = Pick<
  WaitingMatch,
  'openFlags' | 'refereeMissing' | 'notDone' | 'notSigned' | 'resultProblem'
>;

const SIDES: readonly SideKey[] = ['home', 'away'];
const TEAM_ROLE = { home: 'HOME_TEAM', away: 'AWAY_TEAM' } as const;

/** The signature of a team by its account. */
export const signatureOf = ({ signOffs }: Pick<ScoringState, 'signOffs'>, side: SideKey) =>
  signOffs.find(({ role }) => role === TEAM_ROLE[side]);

/** Of the referee, by the name that was typed. */
export const refereeOf = ({ signOffs }: Pick<ScoringState, 'signOffs'>) =>
  signOffs.find(({ role }) => role === 'REFEREE');

/** The same as in the waiting list, from the state of one match. */
export function waitingOf(state: ScoringState): Waiting {
  // On one phone nobody signs for a team.
  const sides = state.twoTeam ? SIDES : [];
  return {
    openFlags: state.flags.filter(({ outcome }) => outcome === 'open').length,
    refereeMissing: state.refereeMustSign && !refereeOf(state),
    notDone: sides.filter((side) => !state.seats.some((s) => s.side === side && s.doneAt !== null)),
    notSigned: sides.filter((side) => !signatureOf(state, side)),
    resultProblem: state.resultProblem,
  };
}

/** In words, in the order in which it is settled. */
export function waitsFor(
  { openFlags, refereeMissing, notDone, notSigned, resultProblem }: Waiting,
  teams: Record<SideKey, string>,
  t: Translator,
): string[] {
  const flags = openFlags === 1 ? 'fixtures.waits.flags.one' : 'fixtures.waits.flags.many';
  return [
    ...(resultProblem ? [t('fixtures.waits.impossible', { reason: t(resultProblem) })] : []),
    ...(openFlags > 0 ? [t(flags, { count: openFlags })] : []),
    ...notDone.map((side) => t('fixtures.waits.notDone', { team: teams[side] })),
    ...(refereeMissing ? [t('fixtures.waits.referee')] : []),
    ...notSigned.map((side) => t('fixtures.waits.notSigned', { team: teams[side] })),
  ];
}
