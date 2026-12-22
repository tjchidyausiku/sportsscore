'use client';

import { createTranslator, DEFAULT_LOCALE, isLocale } from '@ss/i18n';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * Shown for `notFound()` anywhere under /[locale]: an unknown org, team or
 * player, or one that belongs to someone else (the API answers both alike).
 * Not-found pages get no route params, so the locale is read from the path.
 */
export default function NotFound() {
  const first = usePathname().split('/')[1] ?? '';
  const locale = isLocale(first) ? first : DEFAULT_LOCALE;
  const t = createTranslator(locale);
  return (
    <section className="mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="mb-2 text-2xl font-semibold">{t('errors.notFound')}</h1>
      <p className="mb-6 text-slate-600">{t('errors.notFoundBody')}</p>
      <Link className="btn" href={`/${locale}/dashboard`}>
        {t('dashboard.title')}
      </Link>
    </section>
  );
}
