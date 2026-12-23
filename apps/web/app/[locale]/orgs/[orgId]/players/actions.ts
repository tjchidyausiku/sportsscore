'use server';

import { PLAYER_GENDERS } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  blankToNull,
  changedCheckbox,
  changedOrNull,
  changedValue,
  invalid,
  langOf,
  oneOf,
  readForm,
  type FormState,
} from '@/lib/forms';

export async function createPlayer(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const gender = oneOf(values.gender, PLAYER_GENDERS);
  if (!gender) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).players.create(orgId, {
      firstName: values.firstName ?? '',
      lastName: values.lastName ?? '',
      displayName: blankToNull(values.displayName),
      dateOfBirth: blankToNull(values.dateOfBirth),
      gender,
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/players`);
}

/** Sends only what was changed, so that an old page leaves another admin's changes alone. */
export async function updatePlayer(
  locale: string,
  orgId: string,
  playerId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const newGender = changedValue(values, 'gender');
  const gender = newGender === undefined ? undefined : oneOf(newGender, PLAYER_GENDERS);
  if (gender === null) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).players.update(orgId, playerId, {
      firstName: changedValue(values, 'firstName'),
      lastName: changedValue(values, 'lastName'),
      displayName: changedOrNull(values, 'displayName'),
      dateOfBirth: changedOrNull(values, 'dateOfBirth'),
      gender,
      hiddenFromPublic: changedCheckbox(values, 'hiddenFromPublic'),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/players`);
}

export async function archivePlayer(
  locale: string,
  orgId: string,
  playerId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).players.archive(orgId, playerId),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/players`);
}
