'use server';

import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { attempt, invalid, langOf, readForm, type EntriesState, type FormState } from '@/lib/forms';

/** Replaces the division's teams with the ticked ones. */
export async function saveEntries(
  locale: string,
  orgId: string,
  divisionId: string,
  _prev: EntriesState,
  form: FormData,
): Promise<EntriesState> {
  const lang = langOf(locale);
  const teamIds = form.getAll('teamId').filter((id): id is string => typeof id === 'string');
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).competitions.setEntries(orgId, divisionId, teamIds),
  );
  if (failed) return { error: failed.error, teamIds };
  redirect(`/${lang}/orgs/${orgId}/divisions/${divisionId}?saved=1`);
}

/**
 * The date and time go to the API as typed: it reads them in the org's time
 * zone, the same one the fixtures page shows them in.
 */
export async function generateFixtures(
  locale: string,
  orgId: string,
  divisionId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const daysBetweenRounds = Number(values.daysBetweenRounds);
  if (!values.daysBetweenRounds || !Number.isInteger(daysBetweenRounds)) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).fixtures.generate(orgId, divisionId, {
      doubleRound: 'doubleRound' in values,
      firstRoundDate: values.firstRoundDate ?? '',
      daysBetweenRounds,
      kickoffTime: values.kickoffTime ?? '',
      useHomeVenues: 'useHomeVenues' in values,
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/divisions/${divisionId}/fixtures`);
}

/** Deletes the division's whole fixture list. The API refuses once anything was recorded. */
export async function deleteFixtures(
  locale: string,
  orgId: string,
  divisionId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).fixtures.removeAll(orgId, divisionId),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/divisions/${divisionId}`);
}

/** A manual correction of one total column. The API checks the team and the column. */
export async function addAdjustment(
  locale: string,
  orgId: string,
  divisionId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const delta = Number(values.delta);
  if (!values.delta || !Number.isInteger(delta) || delta === 0) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).standings.addAdjustment(orgId, divisionId, {
      teamId: values.teamId ?? '',
      column: values.column ?? '',
      delta,
      reason: values.reason ?? '',
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/divisions/${divisionId}/standings`);
}
