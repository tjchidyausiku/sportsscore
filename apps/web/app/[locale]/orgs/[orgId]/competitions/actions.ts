'use server';

import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { attemptWith, langOf, readForm, type FormState } from '@/lib/forms';

export async function createCompetition(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const outcome = await attemptWith(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).competitions.create(orgId, {
      name: values.name ?? '',
      sport: values.sport ?? '',
    }),
  );
  if ('failed' in outcome) return outcome.failed;
  redirect(`/${lang}/orgs/${orgId}/competitions/${outcome.result.id}`);
}

export async function createSeason(
  locale: string,
  orgId: string,
  competitionId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const outcome = await attemptWith(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).competitions.createSeason(orgId, competitionId, {
      name: values.name ?? '',
      startsOn: values.startsOn ?? '',
      endsOn: values.endsOn ?? '',
    }),
  );
  if ('failed' in outcome) return outcome.failed;
  redirect(`/${lang}/orgs/${orgId}/seasons/${outcome.result.id}`);
}
