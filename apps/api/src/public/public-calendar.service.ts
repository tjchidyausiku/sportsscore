import { Inject, Injectable } from '@nestjs/common';
import { buildCalendar, type CalendarEvent } from '@ss/core';
import { PUBLIC_ENTRY, PUBLIC_FIXTURE, type Prisma } from '@ss/db';
import { createTranslator, DEFAULT_LOCALE, isLocale, type Translator } from '@ss/i18n';
import type { SportRegistry } from '@ss/sport-engine';
import { isId, notFound } from '../club/common';
import { DIVISION_NOT_FOUND, TEAM_NOT_FOUND } from '../competitions/common';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { PublicMatchesService } from './public-matches.service';
import { siteNotFound, type PublicSiteCtx } from './public-site.guard';
import { PUBLIC_CALENDAR_SELECT, type PublicFixture } from './views';

/** A feed starts this far back, and holds no more matches than this. */
const PAST_DAYS = 90;
const MAX_EVENTS = 1000;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Breaks and stoppages, on top of the sport's playing time. Overtime is not planned for. */
const EXTRA_MINUTES = 30;
/** The whole event for a sport that is no longer registered. */
const UNKNOWN_SPORT_MINUTES = 120;

const EVENT_STATUS = {
  SCHEDULED: 'CONFIRMED',
  LIVE: 'CONFIRMED',
  COMPLETED: 'CONFIRMED',
  POSTPONED: 'TENTATIVE',
  CANCELLED: 'CANCELLED',
  ABANDONED: 'CANCELLED',
} as const satisfies Record<PublicFixture['status'], CalendarEvent['status']>;

interface Named {
  id: string;
  name: string;
}

/** `Home v Away`, or with the score once completed, and whether that is still provisional. */
function summary(fixture: PublicFixture, t: Translator): string {
  const { home, away, status, homeResult, awayResult, verification } = fixture;
  const scored =
    status === 'COMPLETED' && homeResult?.score !== undefined && awayResult?.score !== undefined;
  const match = scored
    ? `${home.name} ${homeResult.score}–${awayResult.score} ${away.name}`
    : `${home.name} v ${away.name}`;
  if (scored && verification === 'provisional') return t('calendar.provisional', { match });
  return status === 'POSTPONED' ? `${t('calendar.postponed')}${match}` : match;
}

/** Calendar feeds: matches only, never a player. */
@Injectable()
export class PublicCalendarService {
  constructor(
    private readonly matches: PublicMatchesService,
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
  ) {}

  /**
   * The calendar file of a site, or of one team or division of it, or of a team
   * within a division. A filter that names nothing public is the 404 of the
   * team or division route, so that no app subscribes to a feed of nothing.
   */
  async feed(site: PublicSiteCtx, query: Record<string, unknown>): Promise<string> {
    const and: Prisma.FixtureWhereInput[] = [
      PUBLIC_FIXTURE,
      { kickoffAt: { gte: new Date(Date.now() - PAST_DAYS * DAY_MS) } },
    ];
    // What the feed is limited to, first in its name: calendar apps cut long names short.
    const names: string[] = [];
    if (query.divisionId !== undefined) {
      const { id, name } = await this.requireDivision(site, query.divisionId);
      and.push({ divisionId: id });
      names.unshift(name);
    }
    if (query.teamId !== undefined) {
      const { id, name } = await this.requireTeam(site, query.teamId);
      and.push({ OR: [{ homeTeamId: id }, { awayTeamId: id }] });
      names.unshift(name);
    }

    const [org, rows] = await Promise.all([
      // Organisation is not tenant-scoped: only ever the guarded site's own id.
      site.db.organisation.findUnique({
        where: { id: site.orgId },
        select: { name: true, defaultLocale: true },
      }),
      site.db.fixture.findMany({
        where: { AND: and },
        select: PUBLIC_CALENDAR_SELECT,
        orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
        take: MAX_EVENTS,
      }),
    ]);
    // Deleted since the guard looked.
    if (!org) throw siteNotFound();
    const t = createTranslator(isLocale(org.defaultLocale) ? org.defaultLocale : DEFAULT_LOCALE);

    const updatedAt = new Map(rows.map((r) => [r.id, r.updatedAt]));
    const fixtures = await this.matches.toFixtures(site, rows);
    return buildCalendar({
      name: [...names, org.name].join(' · '),
      events: fixtures.map((f) => this.event(f, updatedAt.get(f.id) as Date, t)),
    });
  }

  private event(fixture: PublicFixture, updatedAt: Date, t: Translator): CalendarEvent {
    const start = new Date(fixture.kickoffAt);
    const { venue } = fixture;
    return {
      uid: `fixture-${fixture.id}@sportsscore`,
      start,
      end: new Date(start.getTime() + this.minutes(fixture.sport) * MINUTE_MS),
      updatedAt,
      summary: summary(fixture, t),
      location: venue ? [venue.name, venue.address].filter(Boolean).join(', ') : undefined,
      status: EVENT_STATUS[fixture.status],
    };
  }

  /** Always above zero: the registry refuses a sport without timed periods. */
  private minutes(sport: string): number {
    const periods = this.registry.get(sport)?.periods;
    return periods ? periods.count * periods.minutes + EXTRA_MINUTES : UNKNOWN_SPORT_MINUTES;
  }

  /** The division that the id names, when the public can see it. */
  private async requireDivision(site: PublicSiteCtx, id: unknown): Promise<Named> {
    if (!isId(id)) throw notFound(DIVISION_NOT_FOUND);
    const division = await site.db.division.findFirst({
      where: { id, season: { competition: { archivedAt: null } } },
      select: { id: true, name: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    return division;
  }

  /** The same for a team. */
  private async requireTeam(site: PublicSiteCtx, id: unknown): Promise<Named> {
    if (!isId(id)) throw notFound(TEAM_NOT_FOUND);
    const entry = await site.db.divisionEntry.findFirst({
      where: { ...PUBLIC_ENTRY, teamId: id },
      select: { team: { select: { id: true, name: true } } },
    });
    if (!entry) throw notFound(TEAM_NOT_FOUND);
    return entry.team;
  }
}
