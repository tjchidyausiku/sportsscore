import { formatInZone } from '@ss/core';
import type { FixtureView } from '@ss/sdk';
import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { serverApi } from '@/lib/api';
import { allFixtures, loadDivision } from '@/lib/competitions';
import { localeParams } from '@/lib/i18n';
import { loadOrg } from '@/lib/workspace';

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
}: {
  params: Promise<{ locale: string; orgId: string; divisionId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, divisionId } = await params;
  const org = await loadOrg(locale, orgId);
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { division, season, competition } = await loadDivision(api, locale, org.id, divisionId);
  const rounds = byRound(await allFixtures(api, locale, org.id, division.id));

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
      <h2 className="text-lg font-semibold">{t('fixtures.title')}</h2>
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
                        {t('fixtures.versus', { home: fixture.home.name, away: fixture.away.name })}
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
