import type { FixtureStatus, PublicMatch, PublicSite } from '@ss/sdk';
import { siteUrl } from './env';
import { siteText } from './i18n';
import { teamLabels } from './team-names';

const ESCAPES: Record<string, string> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

/** JSON that can stand inside a script tag: nothing in it can end the tag. */
export function jsonLd(value: object): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) => ESCAPES[char] as string);
}

/** schema.org has no status for a match being played or finished: it took place as scheduled. */
const EVENT_STATUS = {
  SCHEDULED: 'EventScheduled',
  LIVE: 'EventScheduled',
  COMPLETED: 'EventScheduled',
  POSTPONED: 'EventPostponed',
  CANCELLED: 'EventCancelled',
  // As in the calendar feed.
  ABANDONED: 'EventCancelled',
} as const satisfies Record<FixtureStatus, string>;

/** A match as a schema.org SportsEvent, from what its page shows. Never a player. */
export function matchJsonLd(match: PublicMatch, site: PublicSite, url: string): object {
  const { t } = siteText(site);
  const { venue } = match;
  const names = teamLabels([match.home, match.away], t);
  const [home, away] = [match.home, match.away].map((team) => names.get(team.id) ?? team.name) as [
    string,
    string,
  ];
  return {
    '@context': 'https://schema.org',
    '@type': 'SportsEvent',
    name: t('fixtures.versus', { home, away }),
    url,
    startDate: match.kickoffAt,
    eventStatus: `https://schema.org/${EVENT_STATUS[match.status]}`,
    homeTeam: { '@type': 'SportsTeam', name: home },
    awayTeam: { '@type': 'SportsTeam', name: away },
    ...(venue && {
      location: {
        '@type': 'Place',
        name: venue.name,
        ...(venue.address && { address: venue.address }),
      },
    }),
    organizer: { '@type': 'Organization', name: site.name, url: siteUrl(site.slug) },
  };
}
