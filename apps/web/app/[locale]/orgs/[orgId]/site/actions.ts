'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  attemptFields,
  changedCheckbox,
  changedOrNull,
  langOf,
  readForm,
  type FormState,
} from '@/lib/forms';
import { readLogo } from '@/lib/logo';
import { SITE_TEXT_FIELD_NAMES } from '@/lib/site-fields';

const sitePath = (locale: string, orgId: string) => `/${langOf(locale)}/orgs/${orgId}/site`;

/**
 * Sends only what was changed, so that an old page leaves another admin's changes
 * alone. Never sends `published`: publishing has its own actions.
 */
export async function updateSite(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const values = readForm(form);
  const texts = Object.fromEntries(
    SITE_TEXT_FIELD_NAMES.map((name) => [name, changedOrNull(values, name)]),
  );
  const failed = await attemptFields(langOf(locale), values, SITE_TEXT_FIELD_NAMES, async () =>
    (await serverApi({ canSetCookies: true })).site.update(orgId, {
      ...texts,
      showPlayers: changedCheckbox(values, 'showPlayers'),
    }),
  );
  if (failed) return failed;
  revalidatePath(sitePath(locale, orgId));
  return { saved: true };
}

async function setPublished(
  locale: string,
  orgId: string,
  published: boolean,
): Promise<FormState | null> {
  return attempt(langOf(locale), {}, async () =>
    (await serverApi({ canSetCookies: true })).site.update(orgId, { published }),
  );
}

export async function publishSite(locale: string, orgId: string): Promise<FormState> {
  const failed = await setPublished(locale, orgId, true);
  if (failed) return failed;
  revalidatePath(sitePath(locale, orgId));
  return {};
}

/** Redirects, to leave the confirmation. */
export async function unpublishSite(locale: string, orgId: string): Promise<FormState> {
  const failed = await setPublished(locale, orgId, false);
  if (failed) return failed;
  redirect(sitePath(locale, orgId));
}

export async function setSiteLogo(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const logo = await readLogo(form);
  if ('failed' in logo) return logo.failed;
  const failed = await attempt(langOf(locale), {}, async () =>
    (await serverApi({ canSetCookies: true })).site.setLogo(orgId, logo.bytes, logo.contentType),
  );
  if (failed) return failed;
  revalidatePath(sitePath(locale, orgId));
  return { saved: true };
}

export async function removeSiteLogo(locale: string, orgId: string): Promise<FormState> {
  const failed = await attempt(langOf(locale), {}, async () =>
    (await serverApi({ canSetCookies: true })).site.removeLogo(orgId),
  );
  if (failed) return failed;
  revalidatePath(sitePath(locale, orgId));
  return {};
}
