import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';

export default async function TeamsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<{ archived?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const archived = (await searchParams).archived === '1';
  const manage = canManage(org.roles);
  const base = `/${locale}/orgs/${org.id}/teams`;

  const api = await serverApi();
  const [teams, venues, sports] = await orLogin(locale, () =>
    Promise.all([
      api.teams.list(org.id, { includeArchived: archived }),
      api.venues.list(org.id),
      api.sports.list(),
    ]),
  );
  const venueName = new Map(venues.map((v) => [v.id, v.name]));
  const sportName = (key: string) => {
    const sport = sports.find((s) => s.key === key);
    return sport ? t(sport.nameKey) : key;
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id="teams-heading" className="text-lg font-semibold">
          {t('teams.title')}
        </h2>
        <div className="flex items-center gap-3">
          <Link
            className="text-sm text-emerald-800 underline"
            href={archived ? base : `${base}?archived=1`}
          >
            {archived ? t('common.hideArchived') : t('common.showArchived')}
          </Link>
          {manage && (
            <Link className="btn" href={`${base}/new`}>
              {t('teams.new')}
            </Link>
          )}
        </div>
      </div>
      {teams.length === 0 ? (
        <p className="text-slate-600">{t('teams.empty')}</p>
      ) : (
        <ul
          aria-labelledby="teams-heading"
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {teams.map((team) => (
            <li key={team.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="flex flex-col">
                <Link
                  className="font-medium text-emerald-800 underline"
                  href={`${base}/${team.id}`}
                >
                  {team.name}
                </Link>
                <span className="text-sm text-slate-500">
                  {[
                    sportName(team.sport),
                    t(`teams.gender.${team.gender}`),
                    team.ageGroup,
                    team.homeVenueId ? venueName.get(team.homeVenueId) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              {team.archivedAt && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                  {t('common.archived')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
