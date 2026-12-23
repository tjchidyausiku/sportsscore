import { createTranslator, DEFAULT_LOCALE } from '@ss/i18n';
import type { Metadata } from 'next';
import { SiteNotFound } from '@/components/site/SiteNotFound';
import { siteText } from '@/lib/i18n';
import { findSite } from '@/lib/public-api';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const site = await findSite((await params).slug);
  return { title: siteText(site ?? { defaultLocale: '' }).t('public.notFound') };
}

/**
 * For `notFound()` in a page, such as an unknown team. In English: Next gives the
 * component (unlike its metadata) no params to find the site's language with.
 */
export default function NotFound() {
  return <SiteNotFound t={createTranslator(DEFAULT_LOCALE)} />;
}
