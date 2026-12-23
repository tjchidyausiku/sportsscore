import type { Metadata } from 'next';
import { NewsItem } from '@/components/site/NewsItem';
import { Notice } from '@/components/site/Notice';
import { Pager } from '@/components/site/Pager';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';
import { siteDates } from '@/lib/site-dates';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';
import { one, pageAt, withQuery, type SearchParams } from '@/lib/site-query';

type Params = Promise<{ slug: string }>;

const PER_PAGE = 10;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await loadSite((await params).slug);
  const { t } = siteText(site);
  return pageMetadata(site, {
    title: t('public.news'),
    description: t('public.description.news', { name: site.name }),
    path: '/news',
  });
}

export default async function NewsPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { slug } = await params;
  const { cursor: asked } = await searchParams;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const dates = siteDates(locale, site.timezone);
  const news = await pageParts(slug, 'news').load(
    'news',
    pageAt((cursor) => siteApi(slug).news({ cursor, limit: PER_PAGE }), one(asked)),
  );

  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-bold sm:text-3xl">{t('public.news')}</h1>
      {!news && <Notice>{t('public.incomplete')}</Notice>}
      {news?.items.length === 0 && <Notice>{t('public.noNews')}</Notice>}
      {news && news.items.length > 0 && (
        <ul className="flex flex-col divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-4 shadow-sm sm:px-5">
          {news.items.map((post) => (
            <li key={post.slug} className="py-5">
              <NewsItem post={post} day={dates.day(post.publishedAt)} heading="h2" />
            </li>
          ))}
        </ul>
      )}
      {news && (
        <Pager
          firstHref={news.first ? null : '/news'}
          nextHref={news.nextCursor && withQuery('/news', { cursor: news.nextCursor })}
          t={t}
        />
      )}
    </div>
  );
}
