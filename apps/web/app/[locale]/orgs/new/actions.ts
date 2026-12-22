'use server';

import { ORG_TYPES } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { attempt, invalid, langOf, oneOf, readForm, type FormState } from '@/lib/forms';

/**
 * Server Action. Next checks the Origin header against Host for every Server
 * Action POST, which (with SameSite=Lax cookies) covers CSRF here.
 */
export async function createOrg(
  locale: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const type = oneOf(values.type, ORG_TYPES);
  if (!type) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).orgs.create({
      type,
      name: values.name ?? '',
      slug: values.slug ?? '',
      countryCode: values.countryCode ?? '',
      ...(values.parentId ? { parentId: values.parentId } : {}),
    }),
  );
  if (failed) return failed;
  redirect(`/${lang}/dashboard`);
}
