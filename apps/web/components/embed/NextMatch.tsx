import type { Locale, Translator } from '@ss/i18n';
import type { PublicFixture, PublicTeamRef } from '@ss/sdk';
import { Crest } from '@/components/site/Crest';
import { siteDates } from '@/lib/site-dates';
import { teamLabels } from '@/lib/team-names';
import { Countdown } from './Countdown';
import { SiteLink } from './SiteLink';

/** One match to come: its teams, when and where, and the time left. */
export function NextMatch({
  fixture,
  slug,
  timezone,
  locale,
  t,
}: {
  fixture: PublicFixture;
  slug: string;
  timezone: string;
  locale: Locale;
  t: Translator;
}) {
  const { home, away, kickoffAt } = fixture;
  const names = teamLabels([home, away], t);
  const dates = siteDates(locale, timezone);
  const side = (team: PublicTeamRef) => (
    <span className="flex min-w-0 flex-col items-center gap-2 font-semibold">
      <Crest name={team.name} logoUrl={team.logoUrl} className="h-12 w-12 text-base" />
      <span className="max-w-full [overflow-wrap:anywhere]">{names.get(team.id)}</span>
    </span>
  );
  return (
    <div className="flex flex-col gap-4 text-center">
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-3">
        {side(home)}
        <span className="pt-3 text-sm text-slate-600">{t('embed.versus')}</span>
        {side(away)}
      </div>
      <div className="flex flex-col gap-1">
        <time dateTime={kickoffAt} className="font-semibold">
          {dates.day(kickoffAt)} · {dates.time(kickoffAt)}
        </time>
        <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">
          {[fixture.competitionName, fixture.divisionName, fixture.venue?.name]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <Countdown
        target={kickoffAt}
        labels={{
          days: t('embed.days'),
          hours: t('embed.hours'),
          minutes: t('embed.minutes'),
          seconds: t('embed.seconds'),
        }}
        started={t('embed.started')}
      />
      <SiteLink
        slug={slug}
        path={`/matches/${encodeURIComponent(fixture.id)}`}
        className="text-xs font-medium underline underline-offset-4"
        t={t}
      >
        {t('public.matchDetails')}
      </SiteLink>
    </div>
  );
}
