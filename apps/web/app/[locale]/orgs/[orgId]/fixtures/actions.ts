'use server';

import { createHash } from 'node:crypto';
import { FIXTURE_STATUSES, type ScoringState, type SideResult } from '@ss/sdk';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  attemptWith,
  changedOrNull,
  changedValue,
  invalid,
  langOf,
  oneOf,
  readForm,
  type FormState,
} from '@/lib/forms';

/**
 * One side of the result form: its `<side>:<field>` inputs as whole numbers. Null
 * when one is not a whole number or the score is missing. Which fields a sport
 * takes, and the range, are the API's to say (400 `results.invalid`).
 */
function sideOf(values: Record<string, string>, side: 'home' | 'away'): SideResult | null {
  const prefix = `${side}:`;
  const fields = Object.entries(values)
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, value]) => [name.slice(prefix.length), value] as const);
  if (fields.some(([, value]) => !/^\d{1,9}$/.test(value))) return null;
  const result = Object.fromEntries(fields.map(([field, value]) => [field, Number(value)]));
  return typeof result.score === 'number' ? (result as SideResult) : null;
}

/** Stands for one scorer on one phone, without giving the phone's id to the browser. */
const scorerMark = ({ deviceId, name }: NonNullable<ScoringState['holder']>): string =>
  createHash('sha256')
    .update(JSON.stringify([deviceId, name]))
    .digest('hex');

/**
 * What stands between a typed result and saving it, or null. While a phone scores the match,
 * the person must have agreed to end that, for this very scorer. Whoever agreed, and then
 * finds the match finished, has not yet seen the result that they would replace.
 */
function objection({ status, holder }: ScoringState, confirmed: string): FormState | null {
  if (status === 'LIVE' && holder) {
    const confirm = scorerMark(holder);
    return confirm === confirmed ? null : { scorer: { name: holder.name, confirm } };
  }
  return confirmed && status === 'COMPLETED' ? { error: 'fixtures.finishedMeanwhile' } : null;
}

export async function saveResult(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const home = sideOf(values, 'home');
  const away = sideOf(values, 'away');
  if (!home || !away) return invalid(values);
  const outcome = await attemptWith(lang, values, async () => {
    const api = await serverApi({ canSetCookies: true });
    const { state } = await api.scoring.pack(orgId, fixtureId);
    const stopped = objection(state, values.confirmScorer ?? '');
    if (!stopped) await api.fixtures.setResult(orgId, fixtureId, { home, away });
    return stopped;
  });
  if ('failed' in outcome) return outcome.failed;
  if (outcome.result) return { ...outcome.result, values };
  redirect(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}?saved=1`);
}

export async function clearResult(
  locale: string,
  orgId: string,
  fixtureId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).fixtures.clearResult(orgId, fixtureId),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
}

export async function changeStatus(
  locale: string,
  orgId: string,
  fixtureId: string,
  to: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const status = oneOf(to, FIXTURE_STATUSES);
  if (!status) return invalid({});
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).fixtures.update(orgId, fixtureId, { status }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
}

/**
 * Moves a match to another date, time or venue. Only what was changed from how the form
 * was filled is sent, so that an old page leaves another admin's changes alone. The date
 * and time go to the API as typed: it reads them in the org's time zone, and keeps a part
 * that is not sent. A postponed match that gets a new kickoff goes back to scheduled in
 * the same request; a new venue alone leaves it postponed.
 */
export async function rescheduleFixture(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const failed = await attempt(lang, values, async () => {
    const api = await serverApi({ canSetCookies: true });
    const kickoffDate = changedValue(values, 'kickoffDate');
    const kickoffTime = changedValue(values, 'kickoffTime');
    const moved = kickoffDate !== undefined || kickoffTime !== undefined;
    const postponed = moved && (await api.fixtures.get(orgId, fixtureId)).status === 'POSTPONED';
    return api.fixtures.update(orgId, fixtureId, {
      kickoffDate,
      kickoffTime,
      venueId: changedOrNull(values, 'venueId'),
      ...(postponed ? { status: 'SCHEDULED' as const } : {}),
    });
  });
  if (failed) return failed;
  revalidatePath(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
  return { saved: true };
}
