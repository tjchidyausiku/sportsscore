import type { Metadata } from 'next';
import Link from 'next/link';
import { JoinLink } from '@/components/JoinLink';
import { localeParams } from '@/lib/i18n';

type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { t } = await localeParams(params);
  return {
    title: `${t('matchCode.joinTitle')} · ${t('app.name')}`,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/**
 * Behind the QR code of a match code (`/join#ABCD2345`; middleware adds the locale), for phones
 * whose camera opened it in a browser. The code is behind the `#`, so this server never gets it.
 */
export default async function JoinPage({ params }: Params) {
  const { locale, t } = await localeParams(params);
  return (
    <section className="mx-auto flex max-w-md flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-2xl font-semibold">{t('matchCode.joinTitle')}</h1>
      <p>{t('matchCode.joinIntro')}</p>
      <JoinLink locale={locale} />
      <noscript>
        <p className="alert">{t('matchCode.noScript')}</p>
      </noscript>
      <h2 className="font-medium">{t('matchCode.noApp')}</h2>
      <p>{t('matchCode.noAppText')}</p>
      <h2 className="font-medium">{t('matchCode.noAccount')}</h2>
      <p>
        {t('matchCode.noAccountText')}{' '}
        <Link
          className="font-medium text-emerald-800 underline"
          href={`/${locale}/register`}
          prefetch={false}
        >
          {t('auth.register')}
        </Link>
      </p>
    </section>
  );
}
