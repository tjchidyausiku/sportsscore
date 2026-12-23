'use server';

import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  blankToNull,
  invalid,
  langOf,
  numberOrNull,
  readForm,
  type FormState,
} from '@/lib/forms';

function venueInput(v: Record<string, string>) {
  const latitude = numberOrNull(v.latitude);
  const longitude = numberOrNull(v.longitude);
  const capacity = numberOrNull(v.capacity);
  if ([latitude, longitude, capacity].some((n) => n !== null && !Number.isFinite(n))) return null;
  return { name: v.name ?? '', address: blankToNull(v.address), latitude, longitude, capacity };
}

export async function createVenue(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const input = venueInput(values);
  if (!input) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).venues.create(orgId, input),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/venues`);
}

export async function updateVenue(
  locale: string,
  orgId: string,
  venueId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const input = venueInput(values);
  if (!input) return invalid(values);
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).venues.update(orgId, venueId, input),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/venues`);
}

export async function deleteVenue(
  locale: string,
  orgId: string,
  venueId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).venues.remove(orgId, venueId),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/venues`);
}
