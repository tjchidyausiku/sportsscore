import { ApiError } from '@ss/sdk';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { InviteAcceptForm } from '@/components/InviteAcceptForm';
import { serverApi } from '@/lib/api';
import { localeParams } from '@/lib/i18n';
import { loginUrl } from '@/lib/next-path';
import { ACCESS_COOKIE, secondsUntilExpiry } from '@/lib/session';
import { acceptInvite } from './actions';
import { isInviteToken } from './token';

/**
 * Landing page for the invitation email link (`/invite/<token>`; middleware
 * adds the locale). Viewing it never accepts: acceptance is a POST (Server
 * Action) from the button, so prefetchers and link scanners can't use it up.
 */
export default async function InvitePage({
  params,
}: {
  params: Promise<{ locale: string; token: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { token } = await params;
  const valid = isInviteToken(token);
  const here = `/${locale}/invite/${token}`;

  // Middleware has already refreshed an expiring access token.
  const access = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (valid && secondsUntilExpiry(access) <= 0) redirect(loginUrl(locale, here));

  let email: string | null = null;
  if (valid) {
    try {
      email = (await (await serverApi()).auth.me()).email;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) redirect(loginUrl(locale, here));
      throw err;
    }
  }

  return (
    <section className="mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="mb-4 text-2xl font-semibold">{t('invitations.title')}</h1>
      {valid ? (
        <>
          <p className="mb-2 text-slate-700">{t('invitations.intro')}</p>
          <p className="mb-6 text-sm text-slate-500">
            {t('invitations.signedInAs', { email: email ?? '' })}
          </p>
          <InviteAcceptForm locale={locale} action={acceptInvite.bind(null, locale, token)} />
        </>
      ) : (
        <p role="alert" className="alert">
          {t('invitations.notFound')}
        </p>
      )}
    </section>
  );
}
