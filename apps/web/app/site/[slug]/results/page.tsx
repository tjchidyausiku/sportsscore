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
    title: t('public.results'),
    description: t('public.description.results', { name: site.name }),
    path: '/results',
  });
}

export default async function ResultsPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return <MatchesPage slug={(await params).slug} page="results" searchParams={searchParams} />;
}
