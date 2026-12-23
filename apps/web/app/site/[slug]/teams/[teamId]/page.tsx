import type { Metadata } from 'next';
import { CalendarLinks } from '@/components/site/CalendarLinks';
import { Crest } from '@/components/site/Crest';
import { FixtureList } from '@/components/site/FixtureList';
import { Notice } from '@/components/site/Notice';
import { Section } from '@/components/site/Section';
import { siteText } from '@/lib/i18n';
import { loadItem, loadSite, siteApi } from '@/lib/public-api';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';
import { withQuery } from '@/lib/site-query';
import { positionName, sportName } from '@/lib/sport-text';
import { fullTeamName, teamDetail } from '@/lib/team-names';

type Params = Promise<{ slug: string; teamId: string }>;

const MATCHES = 5;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug, teamId } = await params;
  const site = await loadSite(slug);
  const { t } = siteText(site);
  const team = await loadItem(siteApi(slug).team(teamId));
  const name = fullTeamName(team, t);
  return pageMetadata(site, {
    title: name,
    description: t('public.description.team', { team: name, name: site.name }),
    path: `/teams/${team.id}`,
  });
}

export default async function TeamPage({ params }: { params: Params }) {
  const { slug, teamId } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const { timezone } = site;
  const api = siteApi(slug);
  const team = await loadItem(api.team(teamId));
  const parts = pageParts(slug, 'team');
  const [upcoming, results] = await Promise.all([
    parts.load('next matches', api.fixtures({ view: 'upcoming', teamId, limit: MATCHES })),
    parts.load('latest results', api.fixtures({ view: 'results', teamId, limit: MATCHES })),
  ]);
  const next = upcoming?.items ?? [];
  const latest = results?.items ?? [];
  const { homeVenue, squad } = team;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <Crest name={team.name} logoUrl={team.logoUrl} className="h-16 w-16 text-xl" />
        <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
          <h1 className="text-2xl leading-tight font-bold sm:text-3xl">{team.name}</h1>
          <p className="text-slate-600">
            {[sportName(team.sport, t), teamDetail(team, t)].filter(Boolean).join(' · ')}
          </p>
          {homeVenue && (
            <p className="text-sm text-slate-600">
              {t('teams.homeVenue')}:{' '}
              {[homeVenue.name, homeVenue.address].filter(Boolean).join(', ')}
            </p>
          )}
        </div>
      </div>

      {parts.failed() && <Notice>{t('public.incomplete')}</Notice>}
      {!parts.failed() && next.length === 0 && latest.length === 0 && (
        <Notice>{t('public.noFixtures')}</Notice>
      )}
      {(next.length > 0 || latest.length > 0) && (
        <>
          <div
            className={`grid items-start gap-6 ${next.length > 0 && latest.length > 0 ? 'md:grid-cols-2' : ''}`}
          >
            {next.length > 0 && (
              <Section
                id="next-matches"
                title={t('public.nextMatches')}
                more={{
                  href: withQuery('/fixtures', { teamId: team.id }),
                  label: t('public.allFixtures'),
                }}
              >
                <FixtureList fixtures={next} timezone={timezone} locale={locale} t={t} />
              </Section>
            )}
            {latest.length > 0 && (
              <Section
                id="latest-results"
                title={t('public.latestResults')}
                more={{
                  href: withQuery('/results', { teamId: team.id }),
                  label: t('public.allResults'),
                }}
              >
                <FixtureList fixtures={latest} timezone={timezone} locale={locale} t={t} />
              </Section>
            )}
          </div>
          <p className="text-sm text-slate-600">{t('fixtures.timezoneHint', { timezone })}</p>
        </>
      )}

      {/* Nothing is said about a squad that is not shown. */}
      {squad && squad.length > 0 && (
        <Section id="squad" title={t('squads.form')}>
          <ul className="grid gap-x-8 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {squad.map(({ player, shirtNumber, position }) => (
              <li
                key={player.id}
                className="flex items-baseline gap-3 border-b border-slate-200 py-2"
              >
                <span className="w-7 shrink-0 text-right font-semibold tabular-nums">
                  {shirtNumber !== null && (
                    <>
                      <span className="sr-only">{t('public.shirt')} </span>
                      {shirtNumber}
                    </>
                  )}
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{player.name}</span>
                {position && (
                  <span className="shrink-0 text-xs text-slate-600">
                    {positionName(team.sport, position, t)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Section id="competitions" title={t('public.competitions')}>
          <ul className="flex flex-col gap-3 text-sm">
            {team.divisions.map((division) => (
              <li key={division.id} className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                <a
                  href={withQuery('/tables', { divisionId: division.id })}
                  className="font-medium underline underline-offset-4"
                >
                  {division.competitionName} · {division.name}
                </a>
                <span className="text-slate-600">{division.seasonName}</span>
              </li>
            ))}
          </ul>
        </Section>
        <CalendarLinks slug={slug} teamId={team.id} t={t} />
      </div>
    </div>
  );
}
