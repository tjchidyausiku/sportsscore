import { redirect } from 'next/navigation';
import { TeamForm } from '@/components/TeamForm';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { createTeam } from '../actions';

export default async function NewTeamPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  if (!canManage(org.roles)) redirect(`/${locale}/orgs/${org.id}/teams`);

  const api = await serverApi();
  const [venues, sports] = await orLogin(locale, () =>
    Promise.all([api.venues.list(org.id), api.sports.list()]),
  );

  return (
    <section className="max-w-md">
      <h2 className="mb-4 text-lg font-semibold">{t('teams.new')}</h2>
      <TeamForm
        locale={locale}
        mode="create"
        action={createTeam.bind(null, locale, org.id)}
        label={t('teams.new')}
        submitLabel={t('teams.create')}
        venues={venues}
        sports={sports.map((s) => ({ key: s.key, name: t(s.nameKey) }))}
      />
    </section>
  );
}
