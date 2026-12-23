'use server';

import { isLocale } from '@ss/i18n';
import { ApiError } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { loginUrl } from '@/lib/next-path';
import { isInviteToken } from './token';

export interface AcceptInviteState {
  error?: string;
}

/** API answers for an invitation that can't be accepted; their keys are translated. */
const INVITE_ERRORS = new Set([403, 404, 410]);

/**
 * Server Action (POST only): accepting never happens on a GET, so link
 * prefetchers and mail scanners that open the URL can't consume the invite.
 * Next checks Origin against Host for Server Actions (CSRF).
 */
export async function acceptInvite(
  locale: string,
  token: string,
  _prev: AcceptInviteState,
  _form: FormData,
): Promise<AcceptInviteState> {
  const lang = isLocale(locale) ? locale : 'en';
  if (!isInviteToken(token)) return { error: 'invitations.notFound' };

  const api = await serverApi({ canSetCookies: true });
  try {
    await api.orgs.acceptInvite(token);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect(loginUrl(lang, `/${lang}/invite/${token}`));
      if (INVITE_ERRORS.has(err.status)) return { error: err.message };
      return { error: err.status === 0 ? 'errors.network' : 'errors.unknown' };
    }
    throw err;
  }
  redirect(`/${lang}/dashboard`);
}
