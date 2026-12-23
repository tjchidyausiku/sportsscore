import { one, pageAt, withQuery, type SearchParams } from '@/lib/site-query';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';
import { allDivisions, currentDivisions, type DivisionChoice } from '@/lib/site-divisions';
import { pageParts } from '@/lib/site-parts';
import { teamLabels } from '@/lib/team-names';
import { CalendarLinks } from './CalendarLinks';
import { FilterLinks } from './FilterLinks';
import { FixtureList } from './FixtureList';
import { Notice } from './Notice';
import { Pager } from './Pager';

const PER_PAGE = 20;

/**
 * The fixtures and the results page: matches in pages, all of them or those of one
 * division or team. A filter that names nothing on the site is ignored, and the
 * page shows that all matches are chosen. A bad cursor gives the first page.
 */
export async function MatchesPage({
  slug,
  page,
  searchParams,
}: {
  slug: string;
  page: 'fixtures' | 'results';
  searchParams: SearchParams;
}) {
  const query = await searchParams;
  const site = await loadSite(slug);
  const { timezone } = site;
  const { locale, t } = siteText(site);
  const api = siteApi(slug);
  const parts = pageParts(slug, page);

  const askedDivision = one(query.divisionId);
  const askedTeam = one(query.teamId);
  const [competitions, teams] = await Promise.all([
    parts.load('divisions', api.competitions()),
    askedTeam === undefined ? null : parts.load('teams', api.teams()),
  ]);
  const chosen =
    competitions && allDivisions(competitions).find((d) => d.division.id === askedDivision);
  const team = teams?.find((candidate) => candidate.id === askedTeam);
  // Without the lists a filter can't be checked; the API then finds no match for a wrong one.
  const divisionId = competitions ? chosen?.division.id : askedDivision;
  const teamId = teams ? team?.id : askedTeam;
  const unchecked =
    (askedDivision !== undefined && !competitions) || (askedTeam !== undefined && !teams);
  const view = page === 'results' ? 'results' : one(query.view) === 'all' ? 'all' : 'upcoming';

  const matches = await parts.load(
    'matches',
    pageAt(
      (cursor) => api.fixtures({ view, divisionId, teamId, cursor, limit: PER_PAGE }),
      one(query.cursor),
    ),
  );

  const path = `/${page}`;
  const kept = { view: view === 'all' ? view : undefined, divisionId, teamId };
  const link = (change: Record<string, string | undefined>) =>
    withQuery(path, { ...kept, ...change });

  // The current seasons' divisions, and a chosen one of an older season.
  const divisions = currentDivisions(competitions ?? []);
  if (chosen && !chosen.season.current) divisions.push(chosen);
  const divisionLabel = ({ division, season, competition }: DivisionChoice) =>
    [
      (competitions?.length ?? 0) > 1 && competition.name,
      division.name,
      !season.current && season.name,
    ]
      .filter(Boolean)
      .join(' · ');
  const empty = { upcoming: 'noUpcoming', all: 'noFixtures', results: 'noResults' }[view];

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold sm:text-3xl">{t(`public.${page}`)}</h1>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr]">
        <div className="flex min-w-0 flex-col gap-5 empty:hidden lg:col-start-2">
          {page === 'fixtures' && (
            <FilterLinks
              label={t('public.show')}
              options={(['upcoming', 'all'] as const).map((name) => ({
                href: link({ view: name === 'all' ? name : undefined }),
                label: t(`public.view.${name}`),
                current: view === name,
              }))}
            />
          )}
          {(divisions.length > 1 || chosen) && (
            <FilterLinks
              label={t('public.division')}
              options={[
                {
                  href: link({ divisionId: undefined }),
                  label: t('public.allDivisions'),
                  current: !divisionId,
                },
                ...divisions.map((choice) => ({
                  href: link({ divisionId: choice.division.id }),
                  label: divisionLabel(choice),
                  current: choice.division.id === divisionId,
                })),
              ]}
            />
          )}
          {team && (
            <FilterLinks
              label={t('standings.team')}
              options={[
                { href: link({ teamId: undefined }), label: t('public.allTeams'), current: false },
                {
                  href: link({}),
                  label: teamLabels(teams ?? [], t).get(team.id) ?? team.name,
                  current: true,
                },
              ]}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          {(!matches || unchecked) && <Notice>{t('public.incomplete')}</Notice>}
          {matches?.items.length === 0 && !unchecked && <Notice>{t(`public.${empty}`)}</Notice>}
          {matches && matches.items.length > 0 && (
            <>
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                <FixtureList fixtures={matches.items} timezone={timezone} locale={locale} t={t} />
              </div>
              <p className="text-sm text-slate-600">{t('fixtures.timezoneHint', { timezone })}</p>
            </>
          )}
          {matches && (
            <Pager
              firstHref={matches.first ? null : link({})}
              nextHref={matches.nextCursor && link({ cursor: matches.nextCursor })}
              t={t}
            />
          )}
        </div>
        {page === 'fixtures' && (
          <div className="min-w-0 lg:col-start-2">
            <CalendarLinks slug={slug} teamId={teamId} divisionId={divisionId} t={t} />
          </div>
        )}
      </div>
    </div>
  );
}
