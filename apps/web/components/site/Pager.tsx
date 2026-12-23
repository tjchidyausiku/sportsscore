import type { Translator } from '@ss/i18n';

/** Links to the first and the next page of a list; nothing when it fits on one. */
export function Pager({
  firstHref,
  nextHref,
  t,
}: {
  /** null on the first page. */
  firstHref: string | null;
  /** null on the last page. */
  nextHref: string | null;
  t: Translator;
}) {
  if (!firstHref && !nextHref) return null;
  const link =
    'rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold hover:border-slate-500';
  return (
    <nav aria-label={t('public.pages')} className="flex flex-wrap justify-between gap-3">
      {firstHref && (
        <a href={firstHref} className={link}>
          {t('public.firstPage')}
        </a>
      )}
      {nextHref && (
        <a href={nextHref} rel="next" className={`ml-auto ${link}`}>
          {t('public.nextPage')}
        </a>
      )}
    </nav>
  );
}
