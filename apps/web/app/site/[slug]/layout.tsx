import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { CSSProperties, ReactNode } from 'react';
import { SiteHeader } from '@/components/site/SiteHeader';
import { siteText } from '@/lib/i18n';
import { findSite } from '@/lib/public-api';
import { SITE_PATH_HEADER } from '@/lib/site-routing';
import { themeVars } from '@/lib/theme';
import '../../globals.css';

/**
 * Never prerendered or stored by Next, or a site could outlive being unpublished.
 * lib/public-api.ts holds the only cache.
 */
export const dynamic = 'force-dynamic';

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await findSite((await params).slug);
  if (!site) return {};
  return {
    title: { default: site.name, template: `%s | ${site.name}` },
    icons: site.logoUrl ? { icon: site.logoUrl } : undefined,
  };
}

/**
 * `findSite`, not `loadSite`: a layout can't show its own not-found page, so
 * without a site it leaves that to the page inside it. Middleware has normally
 * answered before that.
 */
export default async function SiteLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Params;
}) {
  const site = await findSite((await params).slug);
  const { locale, t } = siteText(site ?? { defaultLocale: '' });
  const path = (await headers()).get(SITE_PATH_HEADER) ?? '';
  return (
    <html lang={locale}>
      <body
        className="flex min-h-screen flex-col bg-slate-50 text-slate-900 antialiased"
        style={themeVars(site?.primaryColor ?? null) as CSSProperties}
      >
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-slate-900"
        >
          {t('public.skip')}
        </a>
        {site && <SiteHeader site={site} path={path} t={t} />}
        <main id="content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">
          {children}
        </main>
        {site && (
          <footer className="border-t border-slate-200 bg-white">
            <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-5 text-sm text-slate-600">
              <span className="min-w-0 [overflow-wrap:anywhere]">{site.name}</span>
              <span>{t('public.poweredBy', { app: t('app.name') })}</span>
            </div>
          </footer>
        )}
      </body>
    </html>
  );
}
