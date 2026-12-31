import type { Translator } from '@ss/i18n';
import { verificationOf, type PublicMatch, type PublicTeamRef } from '@ss/sdk';
import type { Metadata } from 'next';
import { Crest } from '@/components/site/Crest';
import { FixtureList } from '@/components/site/FixtureList';
import { Lineups } from '@/components/site/Lineups';
import { MatchStatus } from '@/components/site/MatchStatus';
import { Section } from '@/components/site/Section';
import { Timeline } from '@/components/site/Timeline';
import { siteUrl } from '@/lib/env';
import { siteText } from '@/lib/i18n';
import { jsonLd, matchJsonLd } from '@/lib/json-ld';
import { mapHref } from '@/lib/map-link';
import { scoreOf } from '@/lib/match-score';
import { loadItem, loadSite, siteApi } from '@/lib/public-api';
import { siteDates } from '@/lib/site-dates';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';
import { withQuery } from '@/lib/site-query';
import { sideFieldName } from '@/lib/sport-text';
import { teamLabels } from '@/lib/team-names';

type Params = Promise<{ slug: string; fixtureId: string }>;

function sideNames(match: PublicMatch, t: Translator): { home: string; away: string } {
  const labels = teamLabels([match.home, match.away], t);
  return {
    home: labels.get(match.home.id) ?? match.home.name,
    away: labels.get(match.away.id) ?? match.away.name,
  };
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug, fixtureId } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const match = await loadItem(siteApi(slug).fixture(fixtureId));
  const dates = siteDates(locale, site.timezone);
  const versus = t('fixtures.versus', sideNames(match, t));
  const when = `${dates.day(match.kickoffAt)}, ${dates.time(match.kickoffAt)}`;
  return pageMetadata(site, {
    title: versus,
    description: [versus, when, match.venue?.name, match.competitionName, match.divisionName]
      .filter(Boolean)
      .join(' · '),
    path: `/matches/${match.id}`,
  });
}

export default async function MatchPage({ params }: { params: Params }) {
  const { slug, fixtureId } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const { timezone } = site;
  const api = siteApi(slug);
  const match = await loadItem(api.fixture(fixtureId));
  const teams = await pageParts(slug, 'match').load('team links', api.teams());

  const dates = siteDates(locale, timezone);
  const names = sideNames(match, t);
  const { homeResult, awayResult, venue, lineups, timeline, pastMeetings } = match;
  const score = scoreOf(match);
  // What the sport counts besides the score, such as tries in rugby.
  const details =
    homeResult && awayResult
      ? Object.keys(homeResult).flatMap((field) => {
          const label = field === 'score' ? null : sideFieldName(match.sport, field, t);
          const [home, away] = [homeResult[field], awayResult[field]];
          return label && home !== undefined && away !== undefined
            ? [{ field, label, home, away }]
            : [];
        })
      : [];

  const side = (team: PublicTeamRef, name: string) => (
    <span className="flex min-w-0 flex-col items-center gap-2 self-start text-center">
      <Crest
        name={team.name}
        logoUrl={team.logoUrl}
        className="h-14 w-14 text-lg sm:h-20 sm:w-20 sm:text-2xl"
      />
      <span className="max-w-full font-bold [overflow-wrap:anywhere] sm:text-xl">
        {teams?.some((other) => other.id === team.id) ? (
          <a
            href={`/teams/${encodeURIComponent(team.id)}`}
            className="underline decoration-slate-300 underline-offset-4 hover:decoration-current"
          >
            {name}
          </a>
        ) : (
          name
        )}
      </span>
    </span>
  );

  return (
    <div className="flex flex-col gap-6">
      <script
        type="application/ld+json"
        // The one place that writes markup from data: jsonLd escapes all that could end the tag.
        dangerouslySetInnerHTML={{
          __html: jsonLd(matchJsonLd(match, site, siteUrl(slug, `/matches/${match.id}`))),
        }}
      />
      <section className="flex flex-col gap-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <h1 className="sr-only">{t('fixtures.versus', names)}</h1>
        <div className="flex flex-col items-center gap-2 text-center text-sm text-slate-700">
          <p className="max-w-full [overflow-wrap:anywhere]">
            <a
              href={withQuery('/tables', { divisionId: match.divisionId })}
              className="font-medium underline underline-offset-4"
            >
              {match.competitionName} · {match.divisionName}
            </a>
            {' · '}
            {t('fixtures.round', { number: match.round })}
          </p>
          <MatchStatus fixture={match} detailed t={t} />
          {verificationOf(match) === 'provisional' && <p>{t('public.provisionalHint')}</p>}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-8">
          {side(match.home, names.home)}
          {score ? (
            <span className="text-3xl font-bold whitespace-nowrap tabular-nums sm:text-5xl">
              <span aria-hidden="true">
                {t('fixtures.score', { home: score.home, away: score.away })}
              </span>
              <span className="sr-only">
                {t('mobile.live.score', {
                  home: names.home,
                  homeScore: score.home,
                  away: names.away,
                  awayScore: score.away,
                })}
              </span>
            </span>
          ) : (
            <span className="text-2xl font-bold tabular-nums sm:text-4xl">
              {dates.time(match.kickoffAt)}
            </span>
          )}
          {side(match.away, names.away)}
        </div>
        {details.length > 0 && (
          <dl className="mx-auto flex flex-col gap-1 text-sm">
            {details.map(({ field, label, home, away }) => (
              <div key={field} className="flex justify-between gap-6">
                <dt className="text-slate-600">{label}</dt>
                <dd className="font-semibold tabular-nums">
                  {t('fixtures.score', { home, away })}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <dl className="flex flex-wrap justify-center gap-x-10 gap-y-3 border-t border-slate-200 pt-4 text-center text-sm">
          <div>
            <dt className="text-slate-600">{t('public.kickoff')}</dt>
            <dd className="font-medium">
              <time dateTime={match.kickoffAt}>
                {dates.day(match.kickoffAt)} · {dates.time(match.kickoffAt)}
              </time>
            </dd>
          </div>
          {venue && (
            <div className="max-w-full min-w-0 [overflow-wrap:anywhere]">
              <dt className="text-slate-600">{t('fixtures.venue')}</dt>
              <dd className="font-medium">{venue.name}</dd>
              {venue.address && <dd>{venue.address}</dd>}
              <dd>
                <a
                  href={mapHref(venue)}
                  rel="noopener noreferrer"
                  className="font-medium underline underline-offset-4"
                >
                  {t('public.map')}
                </a>
              </dd>
            </div>
          )}
        </dl>
        <p className="text-center text-xs text-slate-600">
          {t('fixtures.timezoneHint', { timezone })}
        </p>
      </section>

      {timeline.length > 0 && (
        <Section id="timeline" title={t('public.timeline')}>
          <Timeline events={timeline} {...names} t={t} />
        </Section>
      )}
      {lineups && (
        <Section id="lineups" title={t('public.lineups')}>
          <Lineups lineups={lineups} {...names} sport={match.sport} t={t} />
        </Section>
      )}
      {pastMeetings.length > 0 && (
        <Section id="past-meetings" title={t('public.pastMeetings')}>
          <FixtureList fixtures={pastMeetings} timezone={timezone} locale={locale} t={t} />
        </Section>
      )}
    </div>
  );
}
