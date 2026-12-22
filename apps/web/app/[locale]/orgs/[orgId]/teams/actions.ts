'use server';

import { TEAM_GENDERS } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  blankToNull,
  invalid,
  langOf,
  oneOf,
  readForm,
  type FormState,
} from '@/lib/forms';

export async function createTeam(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const gender = oneOf(values.gender, TEAM_GENDERS);
  if (!gender) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).teams.create(orgId, {
      name: values.name ?? '',
      shortName: blankToNull(values.shortName),
      sport: values.sport ?? '',
      gender,
      ageGroup: blankToNull(values.ageGroup),
      homeVenueId: blankToNull(values.homeVenueId),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/teams`);
}

/** The sport is never sent: it can't change once the team exists. */
export async function updateTeam(
  locale: string,
  orgId: string,
  teamId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const gender = oneOf(values.gender, TEAM_GENDERS);
  if (!gender) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).teams.update(orgId, teamId, {
      name: values.name ?? '',
      shortName: blankToNull(values.shortName),
      gender,
      ageGroup: blankToNull(values.ageGroup),
      homeVenueId: blankToNull(values.homeVenueId),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/teams`);
}

export async function archiveTeam(
  locale: string,
  orgId: string,
  teamId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).teams.archive(orgId, teamId),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/teams`);
}
