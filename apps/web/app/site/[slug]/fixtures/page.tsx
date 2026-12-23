import type { Metadata } from 'next';
import { MatchesPage } from '@/components/site/MatchesPage';
import { siteText } from '@/lib/i18n';
import { loadSite } from '@/lib/public-api';
import { pageMetadata } from '@/lib/site-metadata';
import type { SearchParams } from '@/lib/site-query';

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await loadSite((await params).slug);
  const { t } = siteText(site);
  return pageMetadata(site, {
    title: t('public.fixtures'),
    description: t('public.description.fixtures', { name: site.name }),
    path: '/fixtures',
  });
}

export default async function FixturesPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return <MatchesPage slug={(await params).slug} page="fixtures" searchParams={searchParams} />;
}
