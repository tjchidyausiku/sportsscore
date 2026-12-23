import type { Metadata } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { HeightReporter } from '@/components/embed/HeightReporter';
import { SiteLink } from '@/components/embed/SiteLink';
import { Crest } from '@/components/site/Crest';
import { siteText } from '@/lib/i18n';
import { findSite } from '@/lib/public-api';
import { themeVars } from '@/lib/theme';
import '../../globals.css';

/** As for public sites: never stored by Next, or a widget could outlive its site. */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { robots: { index: false } };

/** The box around every widget. Middleware sends the headers that let others frame it. */
export default async function EmbedLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  // Unpublished since middleware looked: the page inside then says it is unavailable.
  const site = await findSite((await params).slug);
  const { locale, t } = siteText(site ?? { defaultLocale: '' });
  return (
    <html lang={locale}>
      {/* No height of its own: HeightReporter measures it. */}
      <body
        className="text-slate-900 antialiased"
        style={themeVars(site?.primaryColor ?? null) as CSSProperties}
      >
        <div className="relative overflow-hidden rounded-lg border border-slate-300 bg-white">
          {site && (
            <header className="bg-(--brand) px-3 py-2 text-(--brand-text)">
              <SiteLink
                slug={site.slug}
                path="/"
                className="flex items-center gap-2 text-sm font-semibold hover:underline"
                t={t}
              >
                <span className={`shrink-0 ${site.logoUrl ? 'rounded bg-white p-0.5' : ''}`}>
                  <Crest
                    name={site.name}
                    logoUrl={site.logoUrl}
                    className="h-6 w-6 text-[0.6rem]"
                  />
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{site.name}</span>
              </SiteLink>
            </header>
          )}
          <main className="p-3">{children}</main>
          {site && (
            <footer className="border-t border-slate-200 px-3 py-2 text-right text-xs text-slate-600">
              {t('public.poweredBy', { app: t('app.name') })}
            </footer>
          )}
        </div>
        <HeightReporter />
      </body>
    </html>
  );
}
