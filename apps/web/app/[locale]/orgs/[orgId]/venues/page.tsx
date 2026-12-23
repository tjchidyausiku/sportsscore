import Link from 'next/link';
import { ActionButton } from '@/components/ActionButton';
import { VenueForm } from '@/components/VenueForm';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { createVenue, deleteVenue, updateVenue } from './actions';

export default async function VenuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<{ edit?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const manage = canManage(org.roles);
  const editing = (await searchParams).edit;
  const base = `/${locale}/orgs/${org.id}/venues`;

  const api = await serverApi();
  const venues = await orLogin(locale, () => api.venues.list(org.id));
  const numbers = new Intl.NumberFormat(locale);

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 id="venues-heading" className="text-lg font-semibold">
          {t('venues.title')}
        </h2>
        {venues.length === 0 ? (
          <p className="text-slate-600">{t('venues.empty')}</p>
        ) : (
          <ul
            aria-labelledby="venues-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {venues.map((venue) => (
              <li key={venue.id} className="flex flex-col gap-3 px-4 py-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex flex-col">
                    <span className="font-medium">{venue.name}</span>
                    {venue.address && (
                      <span className="text-sm text-slate-500">{venue.address}</span>
                    )}
                    {venue.capacity !== null && (
                      <span className="text-sm text-slate-500">
                        {t('venues.capacityValue', { count: numbers.format(venue.capacity) })}
                      </span>
                    )}
                  </div>
                  {manage && editing !== venue.id && (
                    <div className="flex items-start gap-2">
                      <Link className="btn-secondary" href={`${base}?edit=${venue.id}`}>
                        {t('common.edit')}
                      </Link>
                      <ActionButton
                        locale={locale}
                        action={deleteVenue.bind(null, locale, org.id, venue.id)}
                        label={t('venues.delete')}
                      />
                    </div>
                  )}
                </div>
                {manage && editing === venue.id && (
                  <div className="flex flex-col gap-3">
                    <VenueForm
                      locale={locale}
                      action={updateVenue.bind(null, locale, org.id, venue.id)}
                      label={t('venues.edit')}
                      submitLabel={t('common.save')}
                      initial={venue}
                    />
                    <Link className="text-sm text-emerald-800 underline" href={base}>
                      {t('common.cancel')}
                    </Link>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {manage && (
        <section className="flex max-w-md flex-col gap-4">
          <h2 className="text-lg font-semibold">{t('venues.new')}</h2>
          <VenueForm
            locale={locale}
            action={createVenue.bind(null, locale, org.id)}
            label={t('venues.new')}
            submitLabel={t('venues.create')}
          />
        </section>
      )}
    </div>
  );
}
