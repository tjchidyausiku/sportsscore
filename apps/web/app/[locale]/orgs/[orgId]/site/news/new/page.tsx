import { redirect } from 'next/navigation';
import { Breadcrumb } from '@/components/Breadcrumb';
import { NewsForm } from '@/components/NewsForm';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { createPost } from '../actions';

export default async function NewPostPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const site = `/${locale}/orgs/${org.id}/site`;
  if (!canManage(org.roles)) redirect(`${site}/news`);

  return (
    <section className="flex max-w-xl flex-col gap-4">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('site.title'), href: site },
          { label: t('news.title'), href: `${site}/news` },
          { label: t('news.new') },
        ]}
      />
      <h2 className="text-lg font-semibold">{t('news.new')}</h2>
      <NewsForm locale={locale} action={createPost.bind(null, locale, org.id)} />
    </section>
  );
}
