import type { Translator } from '@ss/i18n';

export function SiteNotFound({ t }: { t: Translator }) {
  return (
    <section className="mx-auto flex max-w-md flex-col gap-3 py-10 text-center">
      <h1 className="text-2xl font-bold">{t('public.notFound')}</h1>
      <p className="text-slate-600">{t('public.notFoundBody')}</p>
      <p>
        <a href="/" className="font-semibold underline underline-offset-4">
          {t('public.home')}
        </a>
      </p>
    </section>
  );
}
