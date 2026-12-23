import type { Metadata } from 'next';
import { siteText } from '@/lib/i18n';
import { loadItem, loadSite, siteApi } from '@/lib/public-api';
import { siteDates } from '@/lib/site-dates';
import { pageMetadata } from '@/lib/site-metadata';

type Params = Promise<{ slug: string; postSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug, postSlug } = await params;
  const site = await loadSite(slug);
  const post = await loadItem(siteApi(slug).newsPost(postSlug));
  return pageMetadata(site, {
    title: post.title,
    description: post.body,
    path: `/news/${post.slug}`,
  });
}

export default async function NewsPostPage({ params }: { params: Params }) {
  const { slug, postSlug } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const post = await loadItem(siteApi(slug).newsPost(postSlug));

  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <article className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm [overflow-wrap:anywhere] sm:p-8">
        <header className="flex flex-col gap-2 border-b-4 border-(--brand) pb-4">
          <h1 className="text-2xl leading-tight font-bold sm:text-3xl">{post.title}</h1>
          <time dateTime={post.publishedAt} className="text-sm text-slate-600">
            {siteDates(locale, site.timezone).day(post.publishedAt)}
          </time>
        </header>
        <p className="leading-relaxed whitespace-pre-line text-slate-800">{post.body}</p>
      </article>
      <p>
        <a href="/news" className="font-medium underline underline-offset-4">
          {t('public.allNews')}
        </a>
      </p>
    </div>
  );
}
