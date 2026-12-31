import { redirect } from 'next/navigation';
import { FieldsForm } from '@/components/FieldsForm';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { refereeField } from '@/lib/referee-field';
import { canManage, loadOrg } from '@/lib/workspace';
import { createCompetition } from '../actions';

export default async function NewCompetitionPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  if (!canManage(org.roles)) redirect(`/${locale}/orgs/${org.id}/competitions`);

  const api = await serverApi();
  const sports = await orLogin(locale, () => api.sports.list());

  return (
    <section className="max-w-md">
      <h2 className="mb-4 text-lg font-semibold">{t('competitions.new')}</h2>
      <FieldsForm
        locale={locale}
        action={createCompetition.bind(null, locale, org.id)}
        label={t('competitions.new')}
        submitLabel={t('competitions.create')}
        fields={[
          { kind: 'text', name: 'name', label: t('competitions.name'), maxLength: 120 },
          {
            kind: 'select',
            name: 'sport',
            label: t('competitions.sport'),
            options: sports.map((s) => ({ value: s.key, label: t(s.nameKey) })),
          },
          refereeField(t),
        ]}
      />
    </section>
  );
}
