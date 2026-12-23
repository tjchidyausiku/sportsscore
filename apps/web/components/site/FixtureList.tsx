import type { Locale, Translator } from '@ss/i18n';
import type { PublicFixture } from '@ss/sdk';
import { teamLabels } from '@/lib/team-names';
import { TeamName } from './TeamName';

/** What to say about a match besides its date and score; null when those say it all. */
function note(fixture: PublicFixture, t: Translator): { text: string; className: string } | null {
  const { status } = fixture;
  if (status === 'COMPLETED') return null;
  if (status === 'SCHEDULED') {
    if (Date.parse(fixture.kickoffAt) > Date.now()) return null;
    return { text: t('public.awaitingResult'), className: 'bg-slate-200 text-slate-800' };
  }
  const className = {
    LIVE: 'bg-red-700 text-white',
    POSTPONED: 'bg-amber-100 text-amber-900',
    CANCELLED: 'bg-red-100 text-red-900',
    ABANDONED: 'bg-red-100 text-red-900',
  }[status];
  return { text: t(`fixtures.status.${status}`), className };
}

/** Matches in the order given, each with its teams, score or status, division and venue. */
export function FixtureList({
  fixtures,
  timezone,
  locale,
  t,
}: {
  fixtures: PublicFixture[];
  timezone: string;
  locale: Locale;
  t: Translator;
}) {
  const names = teamLabels(
    fixtures.flatMap((f) => [f.home, f.away]),
    t,
  );
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  return (
    <ul className="divide-y divide-slate-200">
      {fixtures.map((fixture) => {
        const { home, away, homeResult, awayResult } = fixture;
        const kickoff = new Date(fixture.kickoffAt);
        const badge = note(fixture, t);
        const scored = homeResult !== null && awayResult !== null;
        const side = (team: typeof home, own?: number, other?: number) => {
          const lost = own !== undefined && other !== undefined && own < other;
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
          <li key={fixture.id} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-slate-700">
              <time dateTime={fixture.kickoffAt}>
                {date.format(kickoff)} · {time.format(kickoff)}
              </time>
              {badge && (
                <span className={`rounded px-2 py-0.5 text-xs font-semibold ${badge.className}`}>
                  {badge.text}
                </span>
              )}
            </div>
            {side(home, ...(scored ? [homeResult.score, awayResult.score] : []))}
            {side(away, ...(scored ? [awayResult.score, homeResult.score] : []))}
            <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">
              {[fixture.competitionName, fixture.divisionName, fixture.venue?.name]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
