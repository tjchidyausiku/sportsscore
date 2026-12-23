import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { postState } from '@/lib/news';
import { canManage, loadOrg } from '@/lib/workspace';

/** The API's list is not paged: it holds this many newest posts. */
const LIST_LIMIT = 100;

export default async function NewsPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const api = await serverApi();
  const posts = await orLogin(locale, () => api.news.list(org.id));
  const site = `/${locale}/orgs/${org.id}/site`;

  return (
    <section className="flex flex-col gap-4">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[{ label: t('site.title'), href: site }, { label: t('news.title') }]}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="news-heading" className="text-lg font-semibold">
          {t('news.title')}
        </h2>
        {canManage(org.roles) && (
          <Link className="btn" href={`${site}/news/new`}>
            {t('news.new')}
          </Link>
        )}
      </div>
      {posts.length === 0 ? (
        <p className="text-slate-600">{t('news.empty')}</p>
      ) : (
        <ul
          aria-labelledby="news-heading"
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {posts.map((post) => (
            <li key={post.id} className="flex flex-col px-4 py-3 [overflow-wrap:anywhere]">
              <Link
                className="font-medium text-emerald-800 underline"
                href={`${site}/news/${post.id}`}
              >
                {post.title}
              </Link>
              <span className="text-sm text-slate-500">
                {postState(post, org.timezone, locale, t)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {posts.length >= LIST_LIMIT && (
        <p className="text-sm text-slate-600">{t('news.newestOnly', { count: LIST_LIMIT })}</p>
      )}
    </section>
  );
}
