'use server';

import {
  FIXTURE_STATUSES,
  OFFICIAL_ROLES,
  type ApiClient,
  type ExpectedMatch,
  type LogEventInput,
  type SideResult,
} from '@ss/sdk';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { CodeState } from '@/components/MatchCode';
import { serverApi } from '@/lib/api';
import {
  attempt,
  attemptWith,
  blankToNull,
  changedOrNull,
  changedValue,
  invalid,
  langOf,
  oneOf,
  readForm,
  type FormState,
} from '@/lib/forms';
import { changeMatch, type MatchChange } from '@/lib/match-guard';
import { missingEntry } from '@/lib/missing-entry';
import { joinQr } from '@/lib/match-code';
import { sportOf } from '@/lib/sports';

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

/** What the API's reasons mean to an admin who confirms a result. */
const CONFIRM_ERRORS: Record<string, string> = {
  'scoring.recordChanged': 'fixtures.confirmChanged',
  'errors.validation': 'fixtures.confirmInvalid',
};

/** Changes a match, or asks first (`changeMatch`), then shows its page again. */
async function changeAndShow(
  [locale, orgId, fixtureId]: readonly [string, string, string],
  change: MatchChange,
  values: Record<string, string>,
  make: (api: ApiClient, expected: ExpectedMatch) => Promise<unknown>,
): Promise<FormState> {
  const lang = langOf(locale);
  const outcome = await attemptWith(lang, values, async () => {
    const api = await serverApi({ canSetCookies: true });
    return changeMatch(api, [orgId, fixtureId], change, values, (expected) => make(api, expected));
  });
  if ('failed' in outcome) return outcome.failed;
  if (outcome.result) return { question: outcome.result, values };
  redirect(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}${change === 'save' ? '?saved=1' : ''}`);
}

export async function saveResult(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const values = readForm(form);
  const home = sideOf(values, 'home');
  const away = sideOf(values, 'away');
  if (!home || !away) return invalid(values);
  return changeAndShow([locale, orgId, fixtureId], 'save', values, (api, expected) =>
    api.fixtures.setResult(orgId, fixtureId, { home, away }, expected),
  );
}

export async function clearResult(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  return changeAndShow([locale, orgId, fixtureId], 'clear', readForm(form), (api, expected) =>
    api.fixtures.clearResult(orgId, fixtureId, expected),
  );
}

export async function abandonMatch(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  return changeAndShow([locale, orgId, fixtureId], 'abandon', readForm(form), (api, expected) =>
    api.fixtures.update(orgId, fixtureId, { status: 'ABANDONED' }, expected),
  );
}

/**
 * Settles what two teams disagree about. What was missing is added for the team that was flagged,
 * whatever the form says.
 */
export async function decideFlag(
  locale: string,
  orgId: string,
  fixtureId: string,
  flagId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const outcome = oneOf(values.outcome, ['upheld', 'dismissed'] as const);
  if (!outcome) return invalid(values);
  const decided = await attemptWith(lang, values, async () => {
    const api = await serverApi({ canSetCookies: true });
    const { fixture, state } = await api.scoring.pack(orgId, fixtureId);
    const flag = state.flags.find(({ id }) => id === flagId);
    const sport = sportOf(fixture.sport);
    let event: LogEventInput | undefined;
    if (outcome === 'upheld' && flag?.missing && sport) {
      const entry = missingEntry(sport, flag.missing, values);
      if (!entry) return { error: 'fixtures.flagMinute', values };
      event = {
        ...entry,
        teamId: fixture[flag.bySide === 'home' ? 'away' : 'home'].id,
        playerId: blankToNull(values.playerId),
        secondaryPlayerId: blankToNull(values.secondaryPlayerId),
        position: blankToNull(values.position),
      };
    }
    await api.scoring.decideFlag(orgId, fixtureId, flagId, { outcome, ...(event && { event }) });
    return null;
  });
  if ('failed' in decided) return decided.failed;
  if (decided.result) return decided.result;
  redirect(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
}

/**
 * Confirms the result in place of the teams, with a reason, as the page showed the match. When
 * it has changed since, the page shows it as it is now and asks again.
 */
export async function confirmResult(
  locale: string,
  orgId: string,
  fixtureId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const { reason = '', recordHash = '' } = values;
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).scoring.confirm(orgId, fixtureId, {
      reason,
      recordHash,
    }),
  );
  const page = `/${lang}/orgs/${orgId}/fixtures/${fixtureId}`;
  if (!failed) redirect(page);
  // Whatever stands in the way now, the page is to show it.
  revalidatePath(page);
  const error = CONFIRM_ERRORS[failed.error ?? ''] ?? failed.error;
  return { ...failed, error };
}

/**
 * Appoints officials. Only the roles that were changed from how the form was filled change, so
 * that an old page leaves another admin's appointments alone.
 */
export async function appointOfficials(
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
    const now = await api.officials.ofFixture(orgId, fixtureId);
    const appointments = OFFICIAL_ROLES.flatMap((role) => {
      const officialId =
        changedValue(values, role) ?? now.find((one) => one.role === role)?.officialId;
      return officialId ? [{ role, officialId }] : [];
    });
    return api.officials.appoint(orgId, fixtureId, appointments);
  });
  if (failed) return failed;
  revalidatePath(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
  return { saved: true };
}

/**
 * Makes a match code for a team, or ends the one there is with every access it gave. The code
 * goes to who asked, in this answer only, with its QR code.
 */
export async function changeMatchCode(
  locale: string,
  orgId: string,
  fixtureId: string,
  teamId: string,
  change: 'new' | 'cancel',
): Promise<CodeState> {
  const lang = langOf(locale);
  const outcome = await attemptWith(lang, {}, async (): Promise<CodeState> => {
    const { scoring } = await serverApi({ canSetCookies: true });
    if (change === 'cancel') {
      await scoring.cancelCode(orgId, fixtureId, teamId);
      return {};
    }
    const { code } = await scoring.createCode(orgId, fixtureId, teamId);
    return { made: { code, qr: joinQr(code) } };
  });
  revalidatePath(`/${lang}/orgs/${orgId}/fixtures/${fixtureId}`);
  return 'failed' in outcome ? { error: outcome.failed.error } : outcome.result;
}

/** Every other status move. Abandoning ends a match that a phone may be scoring: `abandonMatch`. */
export async function changeStatus(
  locale: string,
  orgId: string,
  fixtureId: string,
  to: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const status = oneOf(to, FIXTURE_STATUSES);
  if (!status || status === 'ABANDONED') return invalid({});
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
