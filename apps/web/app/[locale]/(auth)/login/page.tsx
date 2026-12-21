import Link from 'next/link';
import { AuthForm } from '@/components/AuthForm';
import { localeParams } from '@/lib/i18n';

export default async function LoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await localeParams(params);
  return (
    <section className="mx-auto max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="mb-6 text-2xl font-semibold">{t('auth.login')}</h1>
      <AuthForm locale={locale} mode="login" />
      <p className="mt-6 text-sm text-slate-600">
        {t('auth.noAccount')}{' '}
        <Link className="font-medium text-emerald-800 underline" href={`/${locale}/register`}>
          {t('auth.register')}
        </Link>
      </p>
    </section>
  );
}
