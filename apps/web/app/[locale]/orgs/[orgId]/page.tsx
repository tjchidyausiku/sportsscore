import Link from 'next/link';
import { localeParams } from '@/lib/i18n';
import { loadOrg } from '@/lib/workspace';

const SECTIONS = ['teams', 'players', 'venues', 'competitions'] as const;

export default async function OrgOverviewPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const base = `/${locale}/orgs/${org.id}`;

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="details-heading" className="flex flex-col gap-3">
        <h2 id="details-heading" className="text-lg font-semibold">
          {t('workspace.details')}
        </h2>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-slate-500">{t('orgs.country')}</dt>
          <dd>{t(`countries.${org.countryCode}`)}</dd>
          <dt className="text-slate-500">{t('workspace.timezone')}</dt>
          <dd>{org.timezone}</dd>
          <dt className="text-slate-500">{t('orgs.yourRoles')}</dt>
          <dd className="flex flex-wrap gap-2">
            {org.roles.map((role) => (
              <span
                key={role}
                className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
              >
                {t(`roles.${role}`)}
              </span>
            ))}
          </dd>
        </dl>
      </section>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {SECTIONS.map((key) => (
          <li key={key} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <Link className="font-semibold text-emerald-800 underline" href={`${base}/${key}`}>
              {t(`workspace.nav.${key}`)}
            </Link>
            <p className="mt-1 text-sm text-slate-600">{t(`workspace.overview.${key}`)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
