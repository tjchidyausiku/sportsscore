'use server';

import { TEAM_GENDERS } from '@ss/sdk';
import { revalidatePath } from 'next/cache';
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
import { readLogo } from '@/lib/logo';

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

export async function setTeamCrest(
  locale: string,
  orgId: string,
  teamId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const logo = await readLogo(form);
  if ('failed' in logo) return logo.failed;
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).teams.setLogo(
      orgId,
      teamId,
      logo.bytes,
      logo.contentType,
    ),
  );
  if (failed) return failed;
  revalidatePath(`/${lang}/orgs/${orgId}/teams/${teamId}`);
  return { saved: true };
}

export async function removeTeamCrest(
  locale: string,
  orgId: string,
  teamId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).teams.removeLogo(orgId, teamId),
  );
  if (failed) return failed;
  revalidatePath(`/${lang}/orgs/${orgId}/teams/${teamId}`);
  return {};
}
