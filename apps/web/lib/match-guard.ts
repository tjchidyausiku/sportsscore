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

/** What somebody wants to do to a match that a phone may be scoring. */
export type MatchChange = 'save' | 'clear' | 'abandon';

/** Tries again after a change in between, before the person is told to. */
const TRIES = 3;

/**
 * Stands for one scorer on one phone, or nobody, and for all that saving would remove, without
 * giving the phone's id or the names of who signed to the browser.
 */
const markOf = (holder: ScoringState['holder'], lost: readonly unknown[]): string =>
  createHash('sha256')
    .update(JSON.stringify([holder && [holder.deviceId, holder.name], lost]))
    .digest('hex');

function lossesOf(change: MatchChange, state: ScoringState): MatchLosses {
  // Clearing says what it removes each time, and abandoning removes nothing.
  if (change !== 'save') return { events: false, stats: false, signOffs: false };
  const events = state.resultSource === 'EVENTS';
  const { home, away } = state.lineups;
  return {
    events,
    stats: events && home.length + away.length > 0,
    signOffs: state.signOffs.length > 0,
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
  // Clearing also takes a finished match from a phone that has come back to it.
  const holder = change === 'clear' || state.status === 'LIVE' ? state.holder : null;
  const loses = lossesOf(change, state);
  const signed = state.signOffs.map(({ role, name, signedAt }) => [role, name, signedAt]);
  const mark = markOf(holder, loses.events || loses.signOffs ? [loses, signed] : []);
  const nothing = holder === null && !loses.events && !loses.signOffs;
  const agreed = confirm === mark || (change !== 'clear' && nothing);
  const current = seenResult(fixture);
  const changed = change !== 'abandon' && seen !== current;
  if (agreed && !changed) return null;
  return {
    scorer: agreed ? null : (holder?.name ?? null),
    confirm: mark,
    changed,
    seen: current,
    home: fixture.homeResult,
    away: fixture.awayResult,
    loses,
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
      const { revision, holder } = pack.state;
      await make({ revision, holder: holder?.deviceId ?? null });
      return null;
    } catch (err) {
      const raced = err instanceof ApiError && err.message === 'fixtures.changed';
      if (!raced || tries === TRIES) throw err;
    }
  }
}
