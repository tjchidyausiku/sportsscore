import type { Locale, Translator } from '@ss/i18n';
import type { PublicFixture } from '@ss/sdk';
import { NEW_TAB } from '@/lib/embed';
import { scoreOf } from '@/lib/match-score';
import { siteDates } from '@/lib/site-dates';
import { teamLabels } from '@/lib/team-names';
import { MatchStatus } from './MatchStatus';
import { TeamName } from './TeamName';

/** Matches in the order given, each with its teams, score or status, division, venue and page. */
export function FixtureList({
  fixtures,
  timezone,
  locale,
  site,
  detailed,
  t,
}: {
  fixtures: PublicFixture[];
  timezone: string;
  locale: Locale;
  /** In a widget: the site's address without a final slash. Matches then open there, in a new tab. */
  site?: string;
  /** It is the whole widget for one match: see `MatchStatus`. */
  detailed?: boolean;
  t: Translator;
}) {
  const names = teamLabels(
    fixtures.flatMap((f) => [f.home, f.away]),
    t,
  );
  const dates = siteDates(locale, timezone);

  return (
    <ul className="divide-y divide-slate-200">
      {fixtures.map((fixture) => {
        const { home, away } = fixture;
        const score = scoreOf(fixture);
        const side = (team: typeof home, own?: number, other?: number) => {
          const lost = score?.final && own !== undefined && other !== undefined && own < other;
          return (
            <div className="flex items-center justify-between gap-3">
              <span className={lost ? 'min-w-0 text-slate-600' : 'min-w-0 font-semibold'}>
                <TeamName team={team} label={names.get(team.id)} />
              </span>
              {own !== undefined && (
                <span className={`text-xl tabular-nums ${lost ? 'text-slate-600' : 'font-bold'}`}>
                  {own}
                </span>
              )}
            </div>
          );
        };
        return (
          <li key={fixture.id} className="relative flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-slate-700">
              <time dateTime={fixture.kickoffAt}>
                {dates.day(fixture.kickoffAt)} · {dates.time(fixture.kickoffAt)}
              </time>
              <MatchStatus fixture={fixture} detailed={detailed} t={t} />
            </div>
            {side(home, score?.home, score?.away)}
            {side(away, score?.away, score?.home)}
            <div className="flex items-end justify-between gap-3 text-xs">
              <p className="min-w-0 text-slate-600 [overflow-wrap:anywhere]">
                {[fixture.competitionName, fixture.divisionName, fixture.venue?.name]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {/* Covers the whole match, so that all of it can be tapped. */}
              <a
                href={`${site ?? ''}/matches/${encodeURIComponent(fixture.id)}`}
                {...(site !== undefined && NEW_TAB)}
                className="shrink-0 font-medium underline underline-offset-4 after:absolute after:inset-0"
              >
                {t('public.matchDetails')}{' '}
                <span className="sr-only">
                  {t('fixtures.versus', {
                    home: names.get(home.id) ?? home.name,
                    away: names.get(away.id) ?? away.name,
                  })}
                  {site !== undefined && ` ${t('embed.newTab')}`}
                </span>
              </a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
