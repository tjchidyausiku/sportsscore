import { localParts } from '@ss/core';
import type { PublicSeason } from '@ss/sdk';
import type { Metadata } from 'next';
import { FilterLinks } from '@/components/site/FilterLinks';
import { Notice } from '@/components/site/Notice';
import { Section } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';
import { siteDates } from '@/lib/site-dates';
import { allDivisions, currentDivisions } from '@/lib/site-divisions';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';
import { one, withQuery, type SearchParams } from '@/lib/site-query';

type Params = Promise<{ slug: string }>;

const VIEWS = ['overall', 'home', 'away'] as const;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await loadSite((await params).slug);
  const { t } = siteText(site);
  return pageMetadata(site, {
    title: t('public.tables'),
    description: t('public.description.tables', { name: site.name }),
    path: '/tables',
  });
}

/**
 * One division's table. Every choice on the page leads to a division, so only that
 * and the view are in the address; without a valid one it is the first current
 * division, as on the home page.
 */
export default async function TablesPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { slug } = await params;
  const query = await searchParams;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const api = siteApi(slug);
  const parts = pageParts(slug, 'tables');
  const heading = <h1 className="text-2xl font-bold sm:text-3xl">{t('public.tables')}</h1>;

  const competitions = await parts.load('divisions', api.competitions());
  const all = allDivisions(competitions ?? []);
  const chosen =
    all.find((d) => d.division.id === one(query.divisionId)) ??
    currentDivisions(competitions ?? [])[0] ??
    all[0];
  if (!chosen) {
    return (
      <div className="flex flex-col gap-6">
        {heading}
        <Notice>{t(competitions ? 'public.noTables' : 'public.incomplete')}</Notice>
      </div>
    );
  }
  const { division, season, competition } = chosen;
  const view = VIEWS.find((v) => v === one(query.view)) ?? 'overall';
  const [standings, teams] = await Promise.all([
    parts.load('table', api.standings(division.id)),
    parts.load('team links', api.teams()),
  ]);

  const link = (divisionId: string, to: string = view) =>
    withQuery('/tables', { divisionId, view: to === 'overall' ? undefined : to });
  /** The division of a season like the chosen one: of the same name, else its first. */
  const like = (other: PublicSeason) =>
    other.divisions.find((d) => d.name === division.name) ?? other.divisions[0];

  const competitionLinks = (competitions ?? []).flatMap((other) => {
    const seasons = other.seasons.filter((s) => s.divisions.length > 0);
    const target = (seasons.find((s) => s.current) ?? seasons[0])?.divisions[0];
    const current = other.id === competition.id;
    return target ? [{ href: link(target.id), label: other.name, current }] : [];
  });
  const seasonLinks = competition.seasons.flatMap((other) => {
    const target = like(other);
    const current = other.id === season.id;
    return target ? [{ href: link(target.id), label: other.name, current }] : [];
  });

  const dates = siteDates(locale, site.timezone);
  const { date: today } = localParts(new Date(), site.timezone);
  const period =
    season.endsOn < today
      ? t('public.seasonEnded', { date: dates.calendarDay(season.endsOn) })
      : season.startsOn > today
        ? t('public.seasonStarts', { date: dates.calendarDay(season.startsOn) })
        : null;
  const more = 'font-medium underline underline-offset-4';

  return (
    <div className="flex flex-col gap-6">
      {heading}
      <div className="flex flex-col gap-4">
        <FilterLinks label={t('public.competition')} options={competitionLinks} />
        <FilterLinks label={t('public.season')} options={seasonLinks} />
        <FilterLinks
          label={t('public.division')}
          options={season.divisions.map((d) => ({
            href: link(d.id),
            label: d.name,
            current: d.id === division.id,
          }))}
        />
        <FilterLinks
          label={t('public.matchesCounted')}
          options={VIEWS.map((v) => ({
            href: link(division.id, v),
            label: t(`standings.${v}`),
            current: v === view,
          }))}
        />
      </div>
      <Section id="table" title={`${competition.name} · ${division.name}`}>
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
          {[season.name, period].filter(Boolean).join(' · ')}
        </p>
        {standings ? (
          <StandingsTable
            standings={standings}
            view={view}
            linked={new Set(teams?.map((team) => team.id))}
            t={t}
          />
        ) : (
          <p className="text-slate-700">{t('public.incomplete')}</p>
        )}
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <li>
            <a href={withQuery('/fixtures', { divisionId: division.id })} className={more}>
              {t('public.divisionFixtures')}
            </a>
          </li>
          <li>
            <a href={withQuery('/results', { divisionId: division.id })} className={more}>
              {t('public.divisionResults')}
            </a>
          </li>
        </ul>
      </Section>
    </div>
  );
}
