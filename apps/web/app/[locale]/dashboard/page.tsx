import Link from 'next/link';
import { LogoutButton } from '@/components/LogoutButton';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';

export default async function DashboardPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await localeParams(params);
  const api = await serverApi();
  const [me, orgs] = await orLogin(locale, () => Promise.all([api.auth.me(), api.orgs.list()]));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">
          {t('dashboard.welcome', { name: me.displayName })}
        </h1>
        <LogoutButton locale={locale} />
      </div>

      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 id="orgs-heading" className="text-lg font-semibold">
            {t('orgs.yours')}
          </h2>
          <Link className="btn" href={`/${locale}/orgs/new`}>
            {t('orgs.create')}
          </Link>
        </div>
        {orgs.length === 0 ? (
          <p className="text-slate-600">{t('orgs.empty')}</p>
        ) : (
          <ul
            aria-labelledby="orgs-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {orgs.map((org) => (
              <li key={org.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="flex flex-col">
                  <Link
                    className="font-medium text-emerald-800 underline"
                    href={`/${locale}/orgs/${org.id}`}
                  >
                    {org.name}
                  </Link>
                  <span className="text-sm text-slate-500">{org.slug}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="sr-only">{t('orgs.yourRoles')}:</span>
                  {org.roles.map((role) => (
                    <span
                      key={role}
                      className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                    >
                      {t(`roles.${role}`)}
                    </span>
                  ))}
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
                    {t(`orgs.type.${org.type}`)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
