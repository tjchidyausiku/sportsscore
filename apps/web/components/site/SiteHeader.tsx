import type { Translator } from '@ss/i18n';
import type { PublicSite } from '@ss/sdk';
import { Crest } from './Crest';

const PAGES = ['fixtures', 'results', 'tables', 'teams', 'news'] as const;

/**
 * The top of every page of a site, in its colour. Links are plain anchors: each
 * page is a fresh answer, and none is fetched before it is wanted.
 */
export function SiteHeader({
  site,
  path,
  t,
}: {
  site: PublicSite;
  /** The visitor's path, to mark its section; empty for a page that is missing. */
  path: string;
  t: Translator;
}) {
  return (
    <header className="bg-(--brand) text-(--brand-text)">
      <div className="mx-auto max-w-6xl px-4">
        <a href="/" className="flex items-center gap-4 py-5 sm:py-7">
          <span className={`shrink-0 ${site.logoUrl ? 'rounded-lg bg-white p-1.5' : ''}`}>
            <Crest
              name={site.name}
              logoUrl={site.logoUrl}
              className="h-12 w-12 text-lg sm:h-16 sm:w-16 sm:text-2xl"
            />
          </span>
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-xl leading-tight font-bold [overflow-wrap:anywhere] sm:text-3xl">
              {site.name}
            </span>
            {site.tagline && (
              <span className="text-sm [overflow-wrap:anywhere] sm:text-base">{site.tagline}</span>
            )}
          </span>
        </a>
        <nav aria-label={t('public.nav')} className="border-t border-current/30">
          <ul className="flex flex-wrap gap-x-4 sm:gap-x-7">
            {PAGES.map((page) => {
              const exact = path === `/${page}`;
              const inside = exact || path.startsWith(`/${page}/`);
              return (
                <li key={page}>
                  <a
                    href={`/${page}`}
                    aria-current={exact ? 'page' : inside ? 'true' : undefined}
                    className={`inline-block border-b-4 pt-3 pb-2 text-sm sm:text-base ${
                      inside
                        ? 'border-current font-bold'
                        : 'border-transparent font-semibold underline-offset-8 hover:underline'
                    }`}
                  >
                    {t(`public.${page}`)}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </header>
  );
}
