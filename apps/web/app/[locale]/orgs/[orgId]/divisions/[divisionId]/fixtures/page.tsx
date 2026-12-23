import { formatInZone } from '@ss/core';
import type { FixtureView } from '@ss/sdk';
import Link from 'next/link';
import { ActionButton } from '@/components/ActionButton';
import { Breadcrumb } from '@/components/Breadcrumb';
import { serverApi } from '@/lib/api';
import { allFixtures, loadDivision } from '@/lib/competitions';
import { localeParams } from '@/lib/i18n';
import { orLogin } from '@/lib/guard';
import { teamLabels } from '@/lib/team-names';
import { canManage, loadOrg } from '@/lib/workspace';
import { deleteFixtures } from '../../actions';

/** Fixtures by round, in the order the API listed them (by kickoff). */
function byRound(fixtures: FixtureView[]): [number, FixtureView[]][] {
  const rounds = new Map<number, FixtureView[]>();
  for (const fixture of fixtures) {
    const list = rounds.get(fixture.round) ?? [];
    list.push(fixture);
    rounds.set(fixture.round, list);
  }
  return [...rounds].sort(([a], [b]) => a - b);
}

export default async function FixturesPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; divisionId: string }>;
  searchParams: Promise<{ delete?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, divisionId } = await params;
  const org = await loadOrg(locale, orgId);
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { division, season, competition } = await loadDivision(api, locale, org.id, divisionId);
  // A team with fixtures can't leave the division, so its entries name every side.
  const [all, entries] = await Promise.all([
    allFixtures(api, locale, org.id, division.id),
    orLogin(locale, () => api.competitions.entries(org.id, division.id)),
  ]);
  const teamName = teamLabels(entries, t);
  const rounds = byRound(all);
  const canDelete = canManage(org.roles) && all.length > 0;
  const confirming = canDelete && (await searchParams).delete === '1';
  const here = `${base}/divisions/${division.id}/fixtures`;

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: division.name, href: `${base}/divisions/${division.id}` },
          { label: t('fixtures.title') },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">{t('fixtures.title')}</h2>
        {canDelete && !confirming && (
          <Link className="btn-secondary" href={`${here}?delete=1`}>
            {t('fixtures.deleteAll')}
          </Link>
        )}
      </div>
      {confirming && (
        <section
          aria-labelledby="delete-heading"
          className="flex max-w-2xl flex-col gap-3 rounded-lg border border-red-200 bg-white p-4"
        >
          <h3 id="delete-heading" className="font-medium">
            {t('fixtures.deleteAllTitle')}
          </h3>
          <p className="text-sm text-slate-600">
            {t('fixtures.deleteAllWarning', { count: all.length })}
          </p>
          <div className="flex flex-wrap items-start gap-3">
            <ActionButton
              locale={locale}
              action={deleteFixtures.bind(null, locale, org.id, division.id)}
              label={t('fixtures.deleteAllConfirm')}
            />
            <Link className="btn-secondary" href={here}>
              {t('common.cancel')}
            </Link>
          </div>
        </section>
      )}
      {rounds.length === 0 ? (
        <p className="text-slate-600">{t('fixtures.empty')}</p>
      ) : (
        rounds.map(([round, fixtures]) => {
          const name = t('fixtures.round', { number: round });
          return (
            <div key={round} className="flex flex-col gap-2">
              <h3 id={`round-${round}`} className="font-medium">
                {name}
              </h3>
              <ul
                aria-labelledby={`round-${round}`}
                className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
              >
                {fixtures.map((fixture) => (
                  <li
                    key={fixture.id}
                    className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3"
                  >
                    <div className="flex flex-col">
                      <Link
                        className="font-medium text-emerald-800 underline"
                        href={`${base}/fixtures/${fixture.id}`}
                      >
                        {t('fixtures.versus', {
                          home: teamName.get(fixture.home.id) ?? fixture.home.name,
                          away: teamName.get(fixture.away.id) ?? fixture.away.name,
                        })}
                      </Link>
                      <span className="text-sm text-slate-500">
                        {[
                          formatInZone(new Date(fixture.kickoffAt), org.timezone),
                          fixture.venue?.name,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      {fixture.status === 'COMPLETED' &&
                        fixture.homeResult &&
                        fixture.awayResult && (
                          <span className="font-semibold">
                            {t('fixtures.score', {
                              home: fixture.homeResult.score,
                              away: fixture.awayResult.score,
                            })}
                          </span>
                        )}
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {t(`fixtures.status.${fixture.status}`)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
