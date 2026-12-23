import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { FieldsForm } from '@/components/FieldsForm';
import { serverApi } from '@/lib/api';
import { loadSeason } from '@/lib/competitions';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { teamLabels } from '@/lib/team-names';
import { canManage, loadOrg } from '@/lib/workspace';
import { createDivision } from '../actions';

export default async function SeasonPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string; seasonId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, seasonId } = await params;
  const org = await loadOrg(locale, orgId);
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { season, competition } = await loadSeason(api, locale, org.id, seasonId);
  const divisions = await orLogin(locale, () => api.competitions.divisions(org.id, season.id));
  // Squads are per team and season: the teams are those entered in one of its divisions.
  const entered = await orLogin(locale, () =>
    Promise.all(divisions.map((d) => api.competitions.entries(org.id, d.id))),
  );
  const teams = [...new Map(entered.flat().map((team) => [team.id, team])).values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const teamName = teamLabels(teams, t);

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{season.name}</h2>
          <span className="text-sm text-slate-500">
            {t('seasons.dates', { from: season.startsOn, to: season.endsOn })}
          </span>
        </div>
        {canManage(org.roles) && (
          <Link className="btn-secondary" href={`${base}/seasons/${season.id}/table`}>
            {t('tableSettings.title')}
          </Link>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <h3 id="divisions-heading" className="font-medium">
          {t('seasons.divisions')}
        </h3>
        {divisions.length === 0 ? (
          <p className="text-slate-600">{t('seasons.noDivisions')}</p>
        ) : (
          <ul
            aria-labelledby="divisions-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {divisions.map((division) => (
              <li key={division.id} className="px-4 py-3">
                <Link
                  className="font-medium text-emerald-800 underline"
                  href={`${base}/divisions/${division.id}`}
                >
                  {division.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canManage(org.roles) && (
        <div className="max-w-md">
          <h3 className="mb-3 font-medium">{t('divisions.new')}</h3>
          <FieldsForm
            locale={locale}
            action={createDivision.bind(null, locale, org.id, season.id)}
            label={t('divisions.new')}
            submitLabel={t('divisions.create')}
            fields={[{ kind: 'text', name: 'name', label: t('divisions.name'), maxLength: 120 }]}
          />
        </div>
      )}

      <div className="flex flex-col gap-3">
        <h3 id="squads-heading" className="font-medium">
          {t('seasons.squads')}
        </h3>
        <p className="text-sm text-slate-600">{t('seasons.squadsHint')}</p>
        {teams.length === 0 ? (
          <p className="text-slate-600">{t('seasons.noSquads')}</p>
        ) : (
          <ul
            aria-labelledby="squads-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {teams.map((team) => (
              <li key={team.id} className="px-4 py-3">
                <Link
                  className="font-medium text-emerald-800 underline"
                  href={`${base}/seasons/${season.id}/teams/${team.id}`}
                >
                  {teamName.get(team.id)}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
