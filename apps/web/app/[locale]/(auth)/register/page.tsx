import Link from 'next/link';
import { AuthForm } from '@/components/AuthForm';
import { localeParams } from '@/lib/i18n';
import { loginUrl, safeNextPath } from '@/lib/next-path';

export default async function RegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  // Only a same-origin `/<locale>/...` path survives; anything else is dropped.
  const next = safeNextPath((await searchParams).next);
  const forInvite = next?.startsWith(`/${locale}/invite/`) ?? false;
  return (
    <section className="mx-auto max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="mb-6 text-2xl font-semibold">{t('auth.register')}</h1>
      {forInvite && <p className="mb-4 text-slate-700">{t('invitations.loginToAccept')}</p>}
      <AuthForm locale={locale} mode="register" next={next} />
      <p className="mt-6 text-sm text-slate-600">
        {t('auth.haveAccount')}{' '}
        <Link
          className="font-medium text-emerald-800 underline"
          href={loginUrl(locale, next, 'login')}
        >
          {t('auth.login')}
        </Link>
      </p>
    </section>
  );
}
