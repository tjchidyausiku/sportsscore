'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  attemptFields,
  changedValue,
  langOf,
  readForm,
  type FormState,
} from '@/lib/forms';

const FIELDS = ['title', 'body'] as const;
const newsPath = (locale: string, orgId: string) => `/${langOf(locale)}/orgs/${orgId}/site/news`;

export async function createPost(
  locale: string,
  orgId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const values = readForm(form);
  let id = '';
  const failed = await attemptFields(langOf(locale), values, FIELDS, async () => {
    const api = await serverApi({ canSetCookies: true });
    ({ id } = await api.news.create(orgId, {
      title: values.title ?? '',
      body: values.body ?? '',
    }));
  });
  if (failed) return failed;
  redirect(`${newsPath(locale, orgId)}/${id}?saved=1`);
}

/**
 * Saves the fields that were changed, so that an old page leaves another admin's
 * changes alone; the publish and unpublish buttons send the same fields with
 * their `intent`, so nothing typed is left behind.
 */
export async function updatePost(
  locale: string,
  orgId: string,
  postId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const values = readForm(form);
  const { intent } = values;
  const published = intent === 'publish' ? true : intent === 'unpublish' ? false : undefined;
  const failed = await attemptFields(langOf(locale), values, FIELDS, async () =>
    (await serverApi({ canSetCookies: true })).news.update(orgId, postId, {
      title: changedValue(values, 'title'),
      body: changedValue(values, 'body'),
      published,
    }),
  );
  if (failed) return failed;
  revalidatePath(`${newsPath(locale, orgId)}/${postId}`);
  return { saved: true };
}

export async function deletePost(
  locale: string,
  orgId: string,
  postId: string,
): Promise<FormState> {
  const failed = await attempt(langOf(locale), {}, async () =>
    (await serverApi({ canSetCookies: true })).news.remove(orgId, postId),
  );
  if (failed) return failed;
  redirect(newsPath(locale, orgId));
}
