import type { Translator } from '@ss/i18n';
import { siteUrl } from '@/lib/env';
import { withQuery } from '@/lib/site-query';
import { Section } from './Section';

/** How to follow matches in a calendar app: all of the site's, or those of a team or division. */
export function CalendarLinks({
  slug,
  teamId,
  divisionId,
  t,
}: {
  slug: string;
  teamId?: string;
  divisionId?: string;
  t: Translator;
}) {
  const feed = siteUrl(slug, withQuery('/calendar.ics', { teamId, divisionId }));
  const link = 'font-medium underline underline-offset-4';
  return (
    <Section id="calendar" title={t('public.calendar')}>
      <p className="text-sm text-slate-700">{t('public.calendarHint')}</p>
      <ul className="flex flex-col gap-2 text-sm">
        <li>
          <a href={feed.replace(/^https?:/, 'webcal:')} className={link}>
            {t('public.calendarSubscribe')}
          </a>
        </li>
        <li>
          <a href={feed} className={link}>
            {t('public.calendarFile')}
          </a>
        </li>
      </ul>
    </Section>
  );
}
