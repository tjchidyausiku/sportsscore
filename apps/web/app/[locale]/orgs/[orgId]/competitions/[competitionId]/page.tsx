import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { FieldsForm } from '@/components/FieldsForm';
import { serverApi } from '@/lib/api';
import { orLogin, orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { refereeField } from '@/lib/referee-field';
import { canManage, loadOrg } from '@/lib/workspace';
import { createSeason, updateCompetition } from '../actions';

export default async function CompetitionPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string; competitionId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, competitionId } = await params;
  const org = await loadOrg(locale, orgId);
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const competition = await orMissing(locale, () => api.competitions.get(org.id, competitionId));
  const [seasons, sports] = await orLogin(locale, () =>
    Promise.all([api.competitions.seasons(org.id, competition.id), api.sports.list()]),
  );
  const sport = sports.find((s) => s.key === competition.sport);

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name },
        ]}
      />
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{competition.name}</h2>
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
          {sport ? t(sport.nameKey) : competition.sport}
        </span>
      </div>

      <div className="flex flex-col gap-3">
        <h3 id="seasons-heading" className="font-medium">
          {t('competitions.seasons')}
        </h3>
        {seasons.length === 0 ? (
          <p className="text-slate-600">{t('competitions.noSeasons')}</p>
        ) : (
          <ul
            aria-labelledby="seasons-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {seasons.map((season) => (
              <li key={season.id} className="flex flex-col px-4 py-3">
                <Link
                  className="font-medium text-emerald-800 underline"
                  href={`${base}/seasons/${season.id}`}
                >
                  {season.name}
                </Link>
                <span className="text-sm text-slate-500">
                  {t('seasons.dates', { from: season.startsOn, to: season.endsOn })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canManage(org.roles) && (
        <div className="max-w-md">
          <h3 className="mb-3 font-medium">{t('seasons.new')}</h3>
          <FieldsForm
            locale={locale}
            action={createSeason.bind(null, locale, org.id, competition.id)}
            label={t('seasons.new')}
            submitLabel={t('seasons.create')}
            fields={[
              { kind: 'text', name: 'name', label: t('seasons.name'), maxLength: 120 },
              { kind: 'date', name: 'startsOn', label: t('seasons.startsOn') },
              { kind: 'date', name: 'endsOn', label: t('seasons.endsOn') },
            ]}
          />
        </div>
      )}
      {canManage(org.roles) && (
        <div className="max-w-md">
          <h3 className="mb-3 font-medium">{t('competitions.signatures')}</h3>
          <FieldsForm
            locale={locale}
            action={updateCompetition.bind(null, locale, org.id, competition.id)}
            label={t('competitions.signatures')}
            submitLabel={t('common.save')}
            hint={t('competitions.signaturesHint')}
            fields={[refereeField(t, competition.refereeMustSign)]}
          />
        </div>
      )}
    </section>
  );
}
