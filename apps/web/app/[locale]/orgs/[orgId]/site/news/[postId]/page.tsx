import Link from 'next/link';
import { ActionButton } from '@/components/ActionButton';
import { Breadcrumb } from '@/components/Breadcrumb';
import { NewsForm } from '@/components/NewsForm';
import { serverApi } from '@/lib/api';
import { orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { postState } from '@/lib/news';
import { canManage, loadOrg } from '@/lib/workspace';
import { deletePost, updatePost } from '../actions';

export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; postId: string }>;
  searchParams: Promise<{ saved?: string | string[]; delete?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, postId } = await params;
  const org = await loadOrg(locale, orgId);
  const manage = canManage(org.roles);
  const api = await serverApi();
  const post = await orMissing(locale, () => api.news.get(org.id, postId));
  const query = await searchParams;
  const site = `/${locale}/orgs/${org.id}/site`;
  const here = `${site}/news/${post.id}`;
  const confirming = manage && query.delete === '1';

  return (
    <section className="flex max-w-xl flex-col gap-4 [overflow-wrap:anywhere]">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('site.title'), href: site },
          { label: t('news.title'), href: `${site}/news` },
          { label: post.title },
        ]}
      />
      <h2 className="text-lg font-semibold">{post.title}</h2>
      <p className="text-sm text-slate-500">{postState(post, org.timezone, locale, t)}</p>
      {manage ? (
        <>
          <NewsForm
            locale={locale}
            action={updatePost.bind(null, locale, org.id, post.id)}
            post={post}
            created={query.saved === '1'}
          />
          <div className="border-t border-slate-200 pt-4">
            {confirming ? (
              <section
                aria-labelledby="delete-heading"
                className="flex flex-col gap-3 rounded-lg border border-red-200 bg-white p-4"
              >
                <h3 id="delete-heading" className="font-medium">
                  {t('news.deleteTitle')}
                </h3>
                <p className="text-sm text-slate-600">{t('news.deleteWarning')}</p>
                <div className="flex flex-wrap items-start gap-3">
                  <ActionButton
                    locale={locale}
                    action={deletePost.bind(null, locale, org.id, post.id)}
                    label={t('news.deleteConfirm')}
                  />
                  <Link className="btn-secondary" href={here}>
                    {t('common.cancel')}
                  </Link>
                </div>
              </section>
            ) : (
              <Link className="btn-secondary" href={`${here}?delete=1`}>
                {t('news.delete')}
              </Link>
            )}
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap">{post.body}</p>
      )}
    </section>
  );
}
