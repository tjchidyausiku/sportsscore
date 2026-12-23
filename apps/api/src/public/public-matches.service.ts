import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import {
  periodOf,
  type SportDefinition,
  type SportRegistry,
  type TableConfig,
} from '@ss/sport-engine';
import { isId, notFound } from '../club/common';
import { DIVISION_NOT_FOUND, FIXTURE_NOT_FOUND, invalid } from '../competitions/common';
import { startOfDay } from '../competitions/fixture-time';
import { decodeCursor, encodeCursor } from '../competitions/fixtures.service';
import { parseLimit } from './paging';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import type { PublicSiteCtx } from './public-site.guard';
import {
  PUBLIC_EVENT_SELECT,
  PUBLIC_FIXTURE_SELECT,
  PUBLIC_LINEUP_SELECT,
  PUBLIC_TEAM_SELECT,
  toPublicColumn,
  toPublicFixture,
  toPublicLineupEntry,
  toPublicTables,
  toPublicTeamRef,
  toPublicTimelineEvent,
  type PublicFixture,
  type PublicFixturePage,
  type PublicFixtureRow,
  type PublicMatch,
  type PublicStandings,
} from './views';
import { loadPublicPlayers } from './visibility';

const VIEWS = ['upcoming', 'results', 'all'] as const;
type View = (typeof VIEWS)[number];

const PAST_MEETINGS = 5;
const INVALID_LIMIT = 'fixtures.invalidLimit';

/** Fixtures whose competition is not archived: ANDed onto every fixture query here. */
export const NOT_ARCHIVED = {
  division: { season: { competition: { archivedAt: null } } },
} as const satisfies Prisma.FixtureWhereInput;

/** The query string as it came: anything may be missing, repeated or nested. */
export type RawFixturesQuery = Record<string, unknown>;

function parseView(value: unknown): View {
  if (value === undefined) return 'all';
  const view = VIEWS.find((v) => v === value);
  if (!view) throw invalid('fixtures.invalidView');
  return view;
}

function parseCursor(value: unknown): { kickoffAt: Date; id: string } | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw invalid('fixtures.invalidCursor');
  return decodeCursor(value);
}

/**
 * By period, then clock, then seq: stoppage time of one half comes before the next
 * half's first minutes. `events` arrive by clock and seq, which the sort keeps.
 */
function inPlayOrder<T extends { period: number | null; clockMs: number }>(
  events: T[],
  sport: SportDefinition | undefined,
): T[] {
  if (!sport) return events;
  const period = (e: T): number => e.period ?? periodOf(sport, e.clockMs);
  return [...events].sort((a, b) => period(a) - period(b));
}

@Injectable()
export class PublicMatchesService {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

  async list(site: PublicSiteCtx, query: RawFixturesQuery): Promise<PublicFixturePage> {
    const view = parseView(query.view);
    const limit = parseLimit(query.limit, INVALID_LIMIT);
    const after = parseCursor(query.cursor);
    const { divisionId, teamId } = query;

    const and: Prisma.FixtureWhereInput[] = [NOT_ARCHIVED];
    // Whatever cannot be found, for whatever reason, has no fixtures.
    if (divisionId !== undefined) {
      if (!isId(divisionId)) return { items: [], nextCursor: null };
      and.push({ divisionId });
    }
    if (teamId !== undefined) {
      if (!isId(teamId)) return { items: [], nextCursor: null };
      and.push({ OR: [{ homeTeamId: teamId }, { awayTeamId: teamId }] });
    }
    if (view === 'results') and.push({ status: 'COMPLETED' });
    if (view === 'upcoming') {
      and.push({
        // With cancelled and abandoned ones: a match that just vanished would tell nobody.
        status: { not: 'COMPLETED' },
        kickoffAt: { gte: startOfDay(new Date(), site.timezone) },
      });
    }
    const newestFirst = view === 'results';
    if (after) {
      const { kickoffAt, id } = after;
      // Equal kickoffs are in id order in every view, as in orderBy below.
      and.push({
        OR: [
          { kickoffAt: newestFirst ? { lt: kickoffAt } : { gt: kickoffAt } },
          { kickoffAt, id: { gt: id } },
        ],
      });
    }
    const rows = await site.db.fixture.findMany({
      where: { AND: and },
      select: PUBLIC_FIXTURE_SELECT,
      orderBy: [{ kickoffAt: newestFirst ? 'desc' : 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.toFixtures(site, page),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    };
  }

  async get(site: PublicSiteCtx, id: string): Promise<PublicMatch> {
    if (!isId(id)) throw notFound(FIXTURE_NOT_FOUND);
    const row = await site.db.fixture.findFirst({
      where: { AND: [{ id }, NOT_ARCHIVED] },
      select: PUBLIC_FIXTURE_SELECT,
    });
    if (!row) throw notFound(FIXTURE_NOT_FOUND);
    const [homeTeamId, awayTeamId] = [row.homeTeam.id, row.awayTeam.id];

    const [entries, events, meetings] = await Promise.all([
      site.db.lineupEntry.findMany({
        where: { fixtureId: id },
        select: PUBLIC_LINEUP_SELECT,
        orderBy: [{ starter: 'desc' }, { shirtNumber: 'asc' }, { id: 'asc' }],
      }),
      site.db.matchEvent.findMany({
        where: { fixtureId: id, voidedAt: null },
        select: PUBLIC_EVENT_SELECT,
        orderBy: [{ clockMs: 'asc' }, { seq: 'asc' }],
      }),
      site.db.fixture.findMany({
        where: {
          AND: [
            NOT_ARCHIVED,
            { status: 'COMPLETED', kickoffAt: { lt: row.kickoffAt } },
            {
              OR: [
                { homeTeamId, awayTeamId },
                { homeTeamId: awayTeamId, awayTeamId: homeTeamId },
              ],
            },
          ],
        },
        select: PUBLIC_FIXTURE_SELECT,
        orderBy: [{ kickoffAt: 'desc' }, { id: 'asc' }],
        take: PAST_MEETINGS,
      }),
    ]);
    const [fixtures, pastMeetings, namePlayer] = await Promise.all([
      this.toFixtures(site, [row]),
      this.toFixtures(site, meetings),
      loadPublicPlayers(site, [
        ...entries.map((e) => e.playerId),
        ...events.flatMap((e) => [e.playerId, e.secondaryPlayerId]),
      ]),
    ]);
    const fixture = fixtures[0];
    // Archived since it was read.
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);

    const sport = this.sport(fixture.sport);
    const lineup = (teamId: string) =>
      entries.filter((e) => e.teamId === teamId).map((e) => toPublicLineupEntry(e, namePlayer));
    return {
      ...fixture,
      lineups: entries.length === 0 ? null : { home: lineup(homeTeamId), away: lineup(awayTeamId) },
      timeline: inPlayOrder(events, sport).map((e) =>
        toPublicTimelineEvent(e, homeTeamId, sport, namePlayer),
      ),
      pastMeetings,
    };
  }

  /** Only reads: a missing or outdated table is repaired by the worker's sweep. */
  async standings(site: PublicSiteCtx, divisionId: string): Promise<PublicStandings> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    const division = await site.db.division.findFirst({
      where: { id: divisionId, season: { competition: { archivedAt: null } } },
      select: { id: true, name: true, seasonId: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const [season, snapshot, entries, adjustments] = await Promise.all([
      site.db.season.findUnique({
        where: { id: division.seasonId },
        select: {
          name: true,
          tableConfig: true,
          competition: { select: { name: true, sport: true } },
        },
      }),
      site.db.standingsSnapshot.findUnique({
        where: { divisionId },
        select: { tables: true, computedAt: true },
      }),
      site.db.divisionEntry.findMany({
        where: { divisionId },
        select: { team: { select: PUBLIC_TEAM_SELECT } },
        orderBy: [{ team: { name: 'asc' } }, { teamId: 'asc' }],
      }),
      site.db.standingAdjustment.findMany({
        where: { divisionId },
        select: { teamId: true, column: true, delta: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    if (!season) throw notFound(DIVISION_NOT_FOUND);

    const { competition } = season;
    // The season's own columns, else the sport's.
    const config =
      (season.tableConfig as unknown as TableConfig | null) ?? this.sport(competition.sport)?.table;
    return {
      division: {
        id: division.id,
        name: division.name,
        seasonName: season.name,
        competitionName: competition.name,
        sport: competition.sport,
      },
      columns: (config?.columns ?? []).map(toPublicColumn),
      tables: snapshot && toPublicTables(snapshot.tables),
      computedAt: snapshot && snapshot.computedAt.toISOString(),
      teams: entries.map((e) => toPublicTeamRef(e.team)),
      // Like the engine, skip what no longer applies: a team that left, a dropped column.
      adjustments: adjustments
        .filter(
          (a) =>
            entries.some((e) => e.team.id === a.teamId) &&
            config?.columns.some((c) => c.key === a.column && c.kind === 'sum'),
        )
        .map((a) => ({ teamId: a.teamId, column: a.column, delta: a.delta })),
    };
  }

  /** `undefined` for a sport that is no longer registered: its matches stay readable. */
  private sport(key: string): SportDefinition | undefined {
    return this.registry.list().find((s) => s.key === key);
  }

  /** Adds the competitions, in one query for all rows. A row archived meanwhile is left out. */
  async toFixtures(
    site: PublicSiteCtx,
    rows: readonly PublicFixtureRow[],
  ): Promise<PublicFixture[]> {
    if (rows.length === 0) return [];
    const seasons = await site.db.season.findMany({
      where: {
        id: { in: [...new Set(rows.map((r) => r.division.seasonId))] },
        competition: { archivedAt: null },
      },
      select: { id: true, competition: { select: { name: true, sport: true } } },
    });
    const competitions = new Map(seasons.map((s) => [s.id, s.competition]));
    return rows.flatMap((row) => {
      const competition = competitions.get(row.division.seasonId);
      return competition ? [toPublicFixture(row, competition)] : [];
    });
  }
}
