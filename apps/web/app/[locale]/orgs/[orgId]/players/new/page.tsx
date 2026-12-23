import { redirect } from 'next/navigation';
import { PlayerForm } from '@/components/PlayerForm';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { createPlayer } from '../actions';

export default async function NewPlayerPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  if (!canManage(org.roles)) redirect(`/${locale}/orgs/${org.id}/players`);

  return (
    <section className="max-w-md">
      <h2 className="mb-4 text-lg font-semibold">{t('players.new')}</h2>
      <PlayerForm
        locale={locale}
        action={createPlayer.bind(null, locale, org.id)}
        label={t('players.new')}
        submitLabel={t('players.create')}
      />
    </section>
  );
}
