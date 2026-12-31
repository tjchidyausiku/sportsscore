'use server';

import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  blankToNull,
  changedOrNull,
  changedValue,
  langOf,
  readForm,
  type FormState,
} from '@/lib/forms';

export async function createOfficial(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).officials.create(orgId, {
      fullName: values.fullName ?? '',
      phone: blankToNull(values.phone),
      email: blankToNull(values.email),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/officials`);
}

/** Saves only what was changed on the page, which another admin may have changed as well. */
export async function updateOfficial(
  locale: string,
  orgId: string,
  officialId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).officials.update(orgId, officialId, {
      fullName: changedValue(values, 'fullName'),
      phone: changedOrNull(values, 'phone'),
      email: changedOrNull(values, 'email'),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/officials`);
}

/** Archives an official, or brings one back. */
export async function setArchived(
  locale: string,
  orgId: string,
  officialId: string,
  archived: boolean,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).officials.update(orgId, officialId, { archived }),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/officials`);
}
