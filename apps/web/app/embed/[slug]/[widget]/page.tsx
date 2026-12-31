import { createTranslator, DEFAULT_LOCALE, type Translator } from '@ss/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { NextMatch } from '@/components/embed/NextMatch';
import { SiteLink } from '@/components/embed/SiteLink';
import { FixtureList } from '@/components/site/FixtureList';
import { StandingsTable } from '@/components/site/StandingsTable';
import { loadWidget, type WidgetData } from '@/lib/embed-data';
import { siteUrl } from '@/lib/env';
import { siteText } from '@/lib/i18n';
import { withQuery, type SearchParams } from '@/lib/site-query';
import { teamLabels } from '@/lib/team-names';

interface Props {
  params: Promise<{ slug: string; widget: string }>;
  searchParams: SearchParams;
}

/** null also when the API fails now, just after it answered middleware. */
async function widgetData({ params, searchParams }: Props): Promise<WidgetData | null> {
  const { slug, widget } = await params;
  const { division, team } = await searchParams;
  try {
    return await loadWidget(slug, widget, { division, team });
  } catch (err) {
    console.error(`[embed] ${slug}: the API did not answer`, err);
    return null;
  }
}

function heading(data: WidgetData, t: Translator): string {
  if (data.widget !== 'scoreboard') return t(`embed.${data.widget}`);
  if (data.live) return t('embed.live');
  return t(data.fixtures.length > 0 ? 'embed.latestResult' : 'embed.scoreboard');
}

/** What the widget is limited to; for a table always which one it is. */
function subject(data: WidgetData, t: Translator): string {
  const { division, team, teams } = data;
  if (data.widget === 'table') {
    const table = data.standings?.division;
    return table ? [table.competitionName, table.seasonName, table.name].join(' · ') : '';
  }
  return [
    team && teamLabels(teams, t).get(team.id),
    division && `${division.competition.name} · ${division.division.name}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The page of the site that has more of the same. */
function more(data: WidgetData): { path: string; label: string } {
  const filter = { divisionId: data.division?.division.id, teamId: data.team?.id };
  switch (data.widget) {
    case 'table':
      return {
        path: withQuery('/tables', { divisionId: data.standings?.division.id }),
        label: 'public.allTables',
      };
    case 'fixtures':
    case 'countdown':
      return { path: withQuery('/fixtures', filter), label: 'public.allFixtures' };
    case 'results':
    case 'scoreboard':
      return { path: withQuery('/results', filter), label: 'public.allResults' };
  }
}

function content(data: WidgetData): ReactNode {
  const { slug, timezone } = data.site;
  const { locale, t } = siteText(data.site);
  const empty = (key: string) => <p className="text-sm text-slate-700">{t(key)}</p>;
  if (data.widget === 'table') {
    const { standings } = data;
    if (!standings) return empty('public.noTables');
    // Every column where there is room for them, else the most important ones.
    return (
      <>
        <div className="min-[36rem]:hidden">
          <StandingsTable standings={standings} view="overall" compact t={t} />
        </div>
        <div className="hidden flex-col gap-3 min-[36rem]:flex">
          <StandingsTable standings={standings} view="overall" t={t} />
        </div>
      </>
    );
  }
  const hint = <p className="text-xs text-slate-600">{t('fixtures.timezoneHint', { timezone })}</p>;
  if (data.widget === 'countdown') {
    if (!data.next) return empty('public.noUpcoming');
    return (
      <>
        <NextMatch fixture={data.next} slug={slug} timezone={timezone} locale={locale} t={t} />
        {hint}
      </>
    );
  }
  if (data.fixtures.length === 0) {
    return empty(data.widget === 'fixtures' ? 'public.noUpcoming' : 'public.noResults');
  }
  return (
    <>
      <FixtureList
        fixtures={data.fixtures}
        timezone={timezone}
        locale={locale}
        site={siteUrl(slug, '')}
        detailed={data.widget === 'scoreboard'}
        t={t}
      />
      {hint}
    </>
  );
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const data = await widgetData(props);
  if (!data) return {};
  return { title: `${heading(data, siteText(data.site).t)} | ${data.site.name}` };
}

export default async function EmbedPage(props: Props) {
  const data = await widgetData(props);
  if (!data) {
    return <p className="text-sm">{createTranslator(DEFAULT_LOCALE)('embed.unavailable')}</p>;
  }
  const { t } = siteText(data.site);
  const about = subject(data, t);
  const { path, label } = more(data);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-base font-bold">{heading(data, t)}</h1>
        {about && <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">{about}</p>}
      </div>
      {content(data)}
      <p className="text-sm">
        <SiteLink
          slug={data.site.slug}
          path={path}
          className="font-medium underline underline-offset-4"
          t={t}
        >
          {t(label)}
        </SiteLink>
      </p>
    </div>
  );
}
