import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { localDateTimeToUtc, localParts } from '@ss/core';
import { FixtureStatus, Prisma, type ResultSource } from '@ss/db';
import { roundRobin } from '@ss/sport-engine';
import {
  audit,
  fieldNames,
  isId,
  notFound,
  prismaCode,
  type ClubCtx,
  type TenantTx,
} from '../club/common';
import {
  compareText,
  DIVISION_NOT_FOUND,
  FIXTURE_NOT_FOUND,
  invalid,
  lockDivision,
  lockFixture,
  orgTimezone,
  requireVenue,
  TEAM_NOT_FOUND,
  VENUE_NOT_FOUND,
} from './common';
import type {
  CreateFixtureDto,
  GenerateFixturesDto,
  ListFixturesQuery,
  UpdateFixtureDto,
} from './dto';
import { isSupportedDate, roundKickoff } from './fixture-time';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from '../matches/results-version';
import { assertExpected, type ExpectedMatch } from '../matches/expected';
import { StandingsQueueService } from '../matches/standings-queue.service';
import { LivePublisher } from '../live/live-publisher.service';
import { MatchStateService } from '../matches/match-state.service';
import { refreshVerification } from '../matches/verification';
import { lockMembers } from '../orgs/members.service';

export interface FixtureView {
  id: string;
  divisionId: string;
  round: number;
  home: { id: string; name: string };
  away: { id: string; name: string };
  venue: { id: string; name: string } | null;
  kickoffAt: Date;
  status: FixtureStatus;
  homeResult: Prisma.JsonValue | null;
  awayResult: Prisma.JsonValue | null;
  resultSource: ResultSource | null;
  /** The sport of the fixture's teams, which always equals its competition's. */
  sport: string;
}

export interface FixturePage {
  items: FixtureView[];
  nextCursor: string | null;
}

const DEFAULT_LIMIT = 50;

const WITH_NAMES = {
  homeTeam: { select: { id: true, name: true, sport: true } },
  awayTeam: { select: { id: true, name: true } },
  venue: { select: { id: true, name: true } },
} as const satisfies Prisma.FixtureInclude;

type FixtureRow = Prisma.FixtureGetPayload<{ include: typeof WITH_NAMES }>;

function toView(f: FixtureRow): FixtureView {
  return {
    id: f.id,
    divisionId: f.divisionId,
    round: f.round,
    home: { id: f.homeTeam.id, name: f.homeTeam.name },
    away: { id: f.awayTeam.id, name: f.awayTeam.name },
    venue: f.venue ? { id: f.venue.id, name: f.venue.name } : null,
    kickoffAt: f.kickoffAt,
    status: f.status,
    homeResult: f.homeResult,
    awayResult: f.awayResult,
    resultSource: f.resultSource,
    // Teams enter a division only when their sport equals the competition's.
    sport: f.homeTeam.sport,
  };
}

/** Status changes an admin may make with PATCH; results move fixtures to and from COMPLETED. */
const STATUS_MOVES: Record<FixtureStatus, readonly FixtureStatus[]> = {
  SCHEDULED: ['POSTPONED', 'CANCELLED', 'ABANDONED'],
  POSTPONED: ['SCHEDULED', 'CANCELLED'],
  CANCELLED: ['SCHEDULED'],
  LIVE: ['ABANDONED'],
  COMPLETED: [],
  // Abandoning the wrong match can be undone.
  ABANDONED: ['SCHEDULED'],
};

function checkStatusMove(from: FixtureStatus, to: FixtureStatus): void {
  if (from === 'COMPLETED' || to === 'COMPLETED') throw invalid('fixtures.useResultEndpoint');
  if (!STATUS_MOVES[from].includes(to)) throw invalid('fixtures.invalidStatus');
}

/** UTC instant of a local date and time in the org's zone, or 400 fixtures.invalidDate. */
function kickoff(date: string, time: string, timeZone: string): Date {
  if (!isSupportedDate(date)) throw invalid('fixtures.invalidDate');
  try {
    return localDateTimeToUtc(date, time, timeZone);
  } catch (err) {
    if (err instanceof RangeError) throw invalid('fixtures.invalidDate');
    throw err;
  }
}

/**
 * A foreign key that fails because a referenced row vanished after it was checked.
 * Prisma names the constraint (`Fixture_organisationId_venueId_fkey`), which tells venue from team.
 */
function mapForeignKey(err: unknown): unknown {
  if (prismaCode(err) !== 'P2003') return err;
  const field = (err as Prisma.PrismaClientKnownRequestError).meta?.field_name;
  return notFound(
    typeof field === 'string' && field.includes('venueId') ? VENUE_NOT_FOUND : TEAM_NOT_FOUND,
  );
}

/**
 * Opaque page cursor: the (kickoffAt, id) position after the last row of a page.
 * It holds no org data, and every query it feeds is scoped to the org and division.
 * Because it is a position and not a row reference, moving or deleting that row
 * between pages cannot make the next page skip or repeat anything.
 */
export function encodeCursor(row: { kickoffAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ k: row.kickoffAt.toISOString(), i: row.id })).toString(
    'base64url',
  );
}

/** Four-digit years only: extended years (+275760-..., -000001-...) are not storable. */
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function decodeCursor(cursor: string): { kickoffAt: Date; id: string } {
  const bad = new BadRequestException({ message: 'fixtures.invalidCursor' });
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(cursor)) throw bad;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw bad;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw bad;
  const { k, i } = parsed as { k?: unknown; i?: unknown };
  if (typeof k !== 'string' || !CURSOR_TIME.test(k) || !isId(i)) throw bad;
  const kickoffAt = new Date(k);
  if (Number.isNaN(kickoffAt.getTime()) || kickoffAt.toISOString() !== k) throw bad;
  return { kickoffAt, id: i };
}

/** One fixture as the API shows it, or 404 fixtures.notFound. */
export async function readFixtureView(db: TenantTx, id: string): Promise<FixtureView> {
  const row = await db.fixture.findUnique({ where: { id }, include: WITH_NAMES });
  if (!row) throw notFound(FIXTURE_NOT_FOUND);
  return toView(row);
}

/** The matching fixtures as the API shows them, in kickoff order. */
export async function readFixtureViews(
  db: TenantTx,
  where: Prisma.FixtureWhereInput,
): Promise<FixtureView[]> {
  const rows = await db.fixture.findMany({
    where,
    include: WITH_NAMES,
    orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(toView);
}

/** What an edit did, once it has committed. */
interface FixtureUpdate {
  view: FixtureView;
  changed: boolean;
  bumped: BumpedDivision[];
}

@Injectable()
export class FixturesService {
  constructor(
    private readonly queue: StandingsQueueService,
    private readonly states: MatchStateService,
    private readonly live: LivePublisher,
  ) {}

  private readOne(db: TenantTx, id: string): Promise<FixtureView> {
    return readFixtureView(db, id);
  }

  async get(ctx: ClubCtx, id: string): Promise<FixtureView> {
    if (!isId(id)) throw notFound(FIXTURE_NOT_FOUND);
    return this.readOne(ctx.db, id);
  }

  async list(ctx: ClubCtx, divisionId: string, query: ListFixturesQuery): Promise<FixturePage> {
    if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
    const division = await ctx.db.division.findUnique({
      where: { id: divisionId },
      select: { id: true },
    });
    if (!division) throw notFound(DIVISION_NOT_FOUND);
    const limit = query.limit ?? DEFAULT_LIMIT;
    const and: Prisma.FixtureWhereInput[] = [{ divisionId }];
    if (query.round !== undefined) and.push({ round: query.round });
    if (query.cursor !== undefined) {
      const after = decodeCursor(query.cursor);
      and.push({
        OR: [
          { kickoffAt: { gt: after.kickoffAt } },
          { kickoffAt: after.kickoffAt, id: { gt: after.id } },
        ],
      });
    }
    const rows = await ctx.db.fixture.findMany({
      where: { AND: and },
      include: WITH_NAMES,
      orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit);
    return {
      items: items.map(toView),
      nextCursor:
        rows.length > limit && items.length > 0
          ? encodeCursor(items[items.length - 1] as { kickoffAt: Date; id: string })
          : null,
    };
  }

  /** Round-robin over the entries, sorted by name then id. Runs under the division's row lock. */
  async generate(
    ctx: ClubCtx,
    divisionId: string,
    dto: GenerateFixturesDto,
  ): Promise<FixtureView[]> {
    const timeZone = await orgTimezone(ctx);
    try {
      return await this.generateIn(ctx, divisionId, dto, timeZone);
    } catch (err) {
      throw mapForeignKey(err);
    }
  }

  private generateIn(
    ctx: ClubCtx,
    divisionId: string,
    dto: GenerateFixturesDto,
    timeZone: string,
  ): Promise<FixtureView[]> {
    return ctx.db.$transaction(async (tx) => {
      await lockDivision(tx, divisionId);
      if (!isSupportedDate(dto.firstRoundDate)) throw invalid('fixtures.invalidDate');
      const entries = await tx.divisionEntry.findMany({
        where: { divisionId },
        include: { team: { select: { id: true, name: true, homeVenueId: true } } },
      });
      if (entries.length < 2) throw invalid('fixtures.notEnoughTeams');
      if ((await tx.fixture.count({ where: { divisionId } })) > 0) {
        throw new ConflictException({ message: 'fixtures.alreadyGenerated' });
      }
      const teams = entries
        .map((e) => e.team)
        .sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
      const homeVenue = new Map(teams.map((t) => [t.id, t.homeVenueId]));
      const pairs = roundRobin(
        teams.map((t) => t.id),
        { doubleRound: dto.doubleRound },
      );
      await tx.fixture.createMany({
        data: pairs.map((p) => ({
          organisationId: ctx.orgId,
          divisionId,
          round: p.round,
          homeTeamId: p.homeTeamId,
          awayTeamId: p.awayTeamId,
          venueId: dto.useHomeVenues ? (homeVenue.get(p.homeTeamId) ?? null) : null,
          kickoffAt: roundKickoff(
            dto.firstRoundDate,
            dto.daysBetweenRounds,
            p.round,
            dto.kickoffTime,
            timeZone,
          ),
        })),
      });
      await audit(tx, ctx, 'fixture.generate', 'Division', divisionId, {
        count: pairs.length,
        doubleRound: dto.doubleRound,
        useHomeVenues: dto.useHomeVenues,
      });
      const rows = await tx.fixture.findMany({
        where: { divisionId },
        include: WITH_NAMES,
        orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map(toView);
    });
  }

  /**
   * Deletes every fixture of a division (a wrongly generated list) with their
   * lineups, which the database cascades. Refused once anything was recorded: a
   * result, or a match event, voided or not; and while a match is on, when a phone may
   * have only started its clock. Lock order: the organisation, because match codes go
   * too (`lockMembers`), the division, then all its fixtures, because events and lineups
   * are saved under the fixture's lock alone.
   */
  async removeAll(ctx: ClubCtx, divisionId: string): Promise<{ deleted: number }> {
    const outcome = await ctx.db.$transaction(async (tx) => {
      await lockMembers(tx, ctx.orgId);
      await lockDivision(tx, divisionId);
      const { count } = await tx.fixture.updateMany({
        where: { divisionId },
        data: { updatedAt: new Date() },
      });
      if (count === 0) return { deleted: 0, bumped: [] };
      const fixtureIds = (
        await tx.fixture.findMany({ where: { divisionId }, select: { id: true } })
      ).map((f) => f.id);
      const withResult = await tx.fixture.count({
        where: {
          divisionId,
          OR: [
            { homeResult: { not: Prisma.DbNull } },
            { awayResult: { not: Prisma.DbNull } },
            { status: 'COMPLETED' },
          ],
        },
      });
      const events = await tx.matchEvent.count({ where: { fixtureId: { in: fixtureIds } } });
      if (withResult > 0 || events > 0) {
        throw new ConflictException({ message: 'fixtures.haveResults' });
      }
      if ((await tx.fixture.count({ where: { divisionId, status: 'LIVE' } })) > 0) {
        throw new ConflictException({ message: 'fixtures.beingPlayed' });
      }
      await tx.fixture.deleteMany({ where: { divisionId } });
      await audit(tx, ctx, 'fixture.deleteAll', 'Division', divisionId, { count });
      return { deleted: count, bumped: await bumpDivisions(tx, [divisionId]) };
    });
    await enqueueBumped(this.queue, ctx.orgId, outcome.bumped);
    return { deleted: outcome.deleted };
  }

  async create(ctx: ClubCtx, divisionId: string, dto: CreateFixtureDto): Promise<FixtureView> {
    const timeZone = await orgTimezone(ctx);
    try {
      return await ctx.db.$transaction(async (tx) => {
        await lockDivision(tx, divisionId);
        if (dto.homeTeamId === dto.awayTeamId) throw invalid('fixtures.sameTeam');
        const kickoffAt = kickoff(dto.kickoffDate, dto.kickoffTime, timeZone);
        const teamIds = [dto.homeTeamId, dto.awayTeamId];
        if (!teamIds.every(isId)) throw notFound(TEAM_NOT_FOUND);
        const teams = await tx.team.findMany({
          where: { id: { in: teamIds } },
          select: { id: true },
        });
        if (teams.length !== 2) throw notFound(TEAM_NOT_FOUND);
        const entries = await tx.divisionEntry.count({
          where: { divisionId, teamId: { in: teamIds } },
        });
        if (entries !== 2) throw invalid('fixtures.teamNotInDivision');
        if (dto.venueId != null) await requireVenue(tx, dto.venueId);
        const created = await tx.fixture.create({
          data: {
            organisationId: ctx.orgId,
            divisionId,
            round: dto.round,
            homeTeamId: dto.homeTeamId,
            awayTeamId: dto.awayTeamId,
            venueId: dto.venueId ?? null,
            kickoffAt,
          },
        });
        await audit(tx, ctx, 'fixture.create', 'Fixture', created.id, {
          divisionId,
          round: dto.round,
        });
        return this.readOne(tx, created.id);
      });
    } catch (err) {
      throw mapForeignKey(err);
    }
  }

  async update(
    ctx: ClubCtx,
    id: string,
    dto: UpdateFixtureDto,
    expected: ExpectedMatch = {},
  ): Promise<FixtureView> {
    if (!isId(id)) throw notFound(FIXTURE_NOT_FOUND);
    const timeZone =
      dto.kickoffDate !== undefined || dto.kickoffTime !== undefined
        ? await orgTimezone(ctx)
        : null;
    let outcome: FixtureUpdate;
    try {
      outcome = await this.updateIn(ctx, id, dto, timeZone, expected);
    } catch (err) {
      throw mapForeignKey(err);
    }
    if (outcome.changed) this.live.changed(ctx.orgId, id);
    await enqueueBumped(this.queue, ctx.orgId, outcome.bumped);
    return outcome.view;
  }

  private updateIn(
    ctx: ClubCtx,
    id: string,
    dto: UpdateFixtureDto,
    timeZone: string | null,
    expected: ExpectedMatch,
  ): Promise<FixtureUpdate> {
    return ctx.db.$transaction(async (tx) => {
      if (timeZone !== null) {
        // A date-only and a time-only edit each read the other half from the row, so
        // they must not overlap: take the fixture's row lock before reading it. A
        // completed fixture's kickoff feeds the table, so lock order is the same as
        // for results: the division first, then the fixture.
        const where = await tx.fixture.findUnique({ where: { id }, select: { divisionId: true } });
        if (!where) throw notFound(FIXTURE_NOT_FOUND);
        await lockDivision(tx, where.divisionId);
        await lockFixture(tx, id);
      } else if (Object.keys(expected).length > 0) {
        await lockFixture(tx, id);
      }
      await assertExpected(tx, id, expected);
      const current = await tx.fixture.findUnique({
        where: { id },
        select: { status: true, kickoffAt: true, divisionId: true, venueId: true },
      });
      if (!current) throw notFound(FIXTURE_NOT_FOUND);
      // Only what differs from the row. A save that changes nothing audits nothing and
      // bumps no table; the lock above still moves the fixture's updatedAt.
      const data: Prisma.FixtureUncheckedUpdateManyInput = {};
      let kickoffChanged = false;

      if (timeZone !== null) {
        // A missing part stays as it is shown in the org's zone.
        const shown = localParts(current.kickoffAt, timeZone);
        const date = dto.kickoffDate ?? shown.date;
        const time = dto.kickoffTime ?? shown.time;
        // As shown, it is the stored instant, which the date and time alone may not
        // give back: it may have seconds, or be the second of a repeated local hour.
        if (date !== shown.date || time !== shown.time) {
          const next = kickoff(date, time, timeZone);
          kickoffChanged = next.getTime() !== current.kickoffAt.getTime();
          if (kickoffChanged) data.kickoffAt = next;
        }
      }
      if (dto.venueId !== undefined && dto.venueId !== current.venueId) {
        if (dto.venueId !== null) await requireVenue(tx, dto.venueId);
        data.venueId = dto.venueId;
      }
      if (dto.status !== undefined && dto.status !== current.status) {
        checkStatusMove(current.status, dto.status);
        data.status = dto.status;
      }
      if (Object.keys(data).length === 0) {
        return { view: await this.readOne(tx, id), changed: false, bumped: [] };
      }

      if (data.status !== undefined) {
        // Only if nobody changed the status since it was read.
        const changed = await tx.fixture.updateMany({
          where: { id, status: current.status },
          data,
        });
        if (changed.count === 0) {
          throw new ConflictException({ message: 'fixtures.statusChanged' });
        }
        // The update holds the fixture's row lock. No status an admin can set is one
        // of a match in play.
        await this.states.touchState(tx, ctx, id);
        await this.states.stopClock(tx, id);
        if (data.status === 'SCHEDULED') {
          await this.states.goesOn(tx, id);
          await this.states.resetClockIfNoEvents(tx, id);
        }
        await refreshVerification(tx, id);
      } else {
        await tx.fixture.update({ where: { id }, data });
      }
      // A completed fixture's kickoff orders the table's form and head-to-head columns.
      const bumped =
        kickoffChanged && current.status === 'COMPLETED'
          ? await bumpDivisions(tx, [current.divisionId])
          : [];
      await audit(tx, ctx, 'fixture.update', 'Fixture', id, {
        fields: fieldNames(data),
        ...(data.status === undefined ? {} : { statusFrom: current.status, statusTo: dto.status }),
      } as Prisma.InputJsonObject);
      return { view: await this.readOne(tx, id), changed: true, bumped };
    });
  }
}
