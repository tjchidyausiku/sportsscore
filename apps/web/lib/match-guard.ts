import 'server-only';
import { createHash } from 'node:crypto';
import {
  ApiError,
  type ApiClient,
  type ExpectedMatch,
  type ScoringPack,
  type ScoringState,
} from '@ss/sdk';
import type { MatchLosses, MatchQuestion } from './forms';
import { seenResult } from './seen-result';
import { refereeOf } from './waiting';

/** What somebody wants to do to a match that a phone may be scoring. */
export type MatchChange = 'save' | 'clear' | 'abandon';

/** Tries again after a change in between, before the person is told to. */
const TRIES = 3;

/** A user on a phone. */
type Recorder = NonNullable<ScoringState['clockPhone']>;

/** Who records the match now: for each side and the clock, but every phone once. */
export function recordersOf(
  change: MatchChange,
  { status, seats, clockPhone }: ScoringState,
): Recorder[] {
  // The sides keep their phones when a match is over, so then they say nothing. A phone that
  // runs the clock of a finished match has come back to it, and clearing takes it away again.
  const sides = status === 'LIVE' ? seats : [];
  const clock = clockPhone && (status === 'LIVE' || change === 'clear') ? [clockPhone] : [];
  const all = [...sides, ...clock].map(({ deviceId, name }) => ({ deviceId, name }));
  return all.filter(
    (one, i) => all.findIndex((o) => o.deviceId === one.deviceId && o.name === one.name) === i,
  );
}

/**
 * Stands for the scorers on their phones, or nobody, and for all that saving would remove, without
 * giving the phones' ids or the names of who signed to the browser.
 */
const markOf = (recorders: readonly Recorder[], lost: readonly unknown[]): string =>
  createHash('sha256')
    .update(JSON.stringify([recorders.map((r) => [r.deviceId, r.name]).sort(), lost]))
    .digest('hex');

function agreementOf({ signOffs }: ScoringState): MatchLosses['agreement'] {
  if (signOffs.some(({ method }) => method === 'league')) return 'league';
  return signOffs.some(({ method }) => method === 'account') ? 'signed' : null;
}

function lossesOf(change: MatchChange, state: ScoringState): MatchLosses {
  const agreement = agreementOf(state);
  const referee = refereeOf(state) !== undefined;
  // Clearing says what else it removes each time, and abandoning removes nothing else.
  if (change !== 'save')
    return { events: false, stats: false, signOffs: false, referee, agreement };
  const events = state.resultSource === 'EVENTS';
  const { home, away } = state.lineups;
  return {
    events,
    stats: events && home.length + away.length > 0,
    // The referee's has a sentence of its own.
    signOffs: state.signOffs.some((s) => s.method === 'typed' && s.role !== 'REFEREE'),
    referee,
    agreement,
  };
}

/**
 * What the person must be asked first; null when they know all that the change would undo.
 * `confirm` and `seen` are the hidden fields of the form. A missing one was never seen.
 */
function questionOf(
  change: MatchChange,
  { fixture, state }: ScoringPack,
  { confirm, seen }: Record<string, string>,
): MatchQuestion | null {
  const recorders = recordersOf(change, state);
  const loses = lossesOf(change, state);
  const signed = state.signOffs.map(({ role, name, signedAt }) => [role, name, signedAt]);
  const open = state.flags.flatMap(({ id, outcome }) => (outcome === 'open' ? [id] : []));
  const isLoss = loses.events || loses.signOffs || loses.referee || loses.agreement !== null;
  const lost = [...(isLoss ? [loses, signed] : []), ...open];
  const mark = markOf(recorders, lost);
  const nothing = recorders.length === 0 && lost.length === 0;
  const agreed = confirm === mark || (change !== 'clear' && nothing);
  const current = seenResult(fixture);
  const changed = change !== 'abandon' && seen !== current;
  if (agreed && !changed) return null;
  return {
    scorers: agreed ? [] : recorders.map((r) => r.name),
    confirm: mark,
    changed,
    seen: current,
    home: fixture.homeResult,
    away: fixture.awayResult,
    loses,
    openFlags: open.length,
  };
}

/**
 * Makes a change of a match, unless something stands in the way that the person has not agreed
 * to: then it changes nothing and gives the question. The API refuses the change if anything
 * happened since the match was read here; it is then read again, and asked about again.
 */
export async function changeMatch(
  api: ApiClient,
  [orgId, fixtureId]: readonly [string, string],
  change: MatchChange,
  values: Record<string, string>,
  make: (expected: ExpectedMatch) => Promise<unknown>,
): Promise<MatchQuestion | null> {
  for (let tries = 1; ; tries++) {
    const pack = await api.scoring.pack(orgId, fixtureId);
    const question = questionOf(change, pack, values);
    if (question) return question;
    try {
      await make({ revision: pack.state.revision });
      return null;
    } catch (err) {
      const raced = err instanceof ApiError && err.message === 'fixtures.changed';
      if (!raced || tries === TRIES) throw err;
    }
  }
}
