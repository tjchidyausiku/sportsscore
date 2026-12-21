import { OrgForm } from '@/components/OrgForm';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { attachableParents } from '@/lib/parents';
import { createOrg } from './actions';

/** Only ZW is seeded for launch; more countries come with regional expansion. */
const COUNTRY_CODES = ['ZW'] as const;

export default async function NewOrgPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await localeParams(params);
  const api = await serverApi();
  const orgs = await orLogin(locale, () => api.orgs.list());

  return (
    <section className="mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="mb-6 text-2xl font-semibold">{t('orgs.create')}</h1>
      <OrgForm
        locale={locale}
        action={createOrg.bind(null, locale)}
        parents={attachableParents(orgs).map((o) => ({
          id: o.id,
          type: o.type,
          name: `${o.name} (${t(`orgs.type.${o.type}`)})`,
        }))}
        countries={COUNTRY_CODES.map((code) => ({ code, name: t(`countries.${code}`) }))}
      />
    </section>
  );
}
