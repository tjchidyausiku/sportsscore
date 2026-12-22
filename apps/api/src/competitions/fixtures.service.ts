import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { localDateTimeToUtc } from '@ss/core';
import { FixtureStatus, type Prisma } from '@ss/db';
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
  orgTimezone,
  requireVenue,
  TEAM_NOT_FOUND,
} from './common';
import type {
  CreateFixtureDto,
  GenerateFixturesDto,
  ListFixturesQuery,
  UpdateFixtureDto,
} from './dto';
import { isSupportedDate, localParts, roundKickoff } from './fixture-time';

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
  resultSource: string | null;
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
  ABANDONED: [],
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

@Injectable()
export class FixturesService {
  private async readOne(db: TenantTx, id: string): Promise<FixtureView> {
    const row = await db.fixture.findUnique({ where: { id }, include: WITH_NAMES });
    if (!row) throw notFound(FIXTURE_NOT_FOUND);
    return toView(row);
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
      const anchor = isId(query.cursor)
        ? await ctx.db.fixture.findFirst({
            where: { id: query.cursor, divisionId },
            select: { id: true, kickoffAt: true },
          })
        : null;
      if (!anchor) throw new BadRequestException({ message: 'fixtures.invalidCursor' });
      // Keyset paging on (kickoffAt, id): rows changing between pages cannot skip or repeat.
      and.push({
        OR: [
          { kickoffAt: { gt: anchor.kickoffAt } },
          { kickoffAt: anchor.kickoffAt, id: { gt: anchor.id } },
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
      nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null,
    };
  }

  /** Round-robin over the entries, sorted by name then id. Runs under the division's row lock. */
  async generate(
    ctx: ClubCtx,
    divisionId: string,
    dto: GenerateFixturesDto,
  ): Promise<FixtureView[]> {
    const timeZone = await orgTimezone(ctx);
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
      const code = prismaCode(err);
      if (code === 'P2003') throw notFound(TEAM_NOT_FOUND);
      throw err;
    }
  }

  async update(ctx: ClubCtx, id: string, dto: UpdateFixtureDto): Promise<FixtureView> {
    if (!isId(id)) throw notFound(FIXTURE_NOT_FOUND);
    const timeZone =
      dto.kickoffDate !== undefined || dto.kickoffTime !== undefined
        ? await orgTimezone(ctx)
        : null;
    return ctx.db.$transaction(async (tx) => {
      const current = await tx.fixture.findUnique({
        where: { id },
        select: { status: true, kickoffAt: true },
      });
      if (!current) throw notFound(FIXTURE_NOT_FOUND);
      const data: Prisma.FixtureUncheckedUpdateManyInput = {};

      if (timeZone !== null) {
        // A missing part stays as it is shown in the org's zone.
        const shown = localParts(current.kickoffAt, timeZone);
        data.kickoffAt = kickoff(
          dto.kickoffDate ?? shown.date,
          dto.kickoffTime ?? shown.time,
          timeZone,
        );
      }
      if (dto.venueId !== undefined) {
        if (dto.venueId !== null) await requireVenue(tx, dto.venueId);
        data.venueId = dto.venueId;
      }
      if (dto.status !== undefined && dto.status !== current.status) {
        checkStatusMove(current.status, dto.status);
        data.status = dto.status;
      }
      if (Object.keys(data).length === 0) return this.readOne(tx, id);

      if (data.status !== undefined) {
        // Only if nobody changed the status since it was read.
        const changed = await tx.fixture.updateMany({
          where: { id, status: current.status },
          data,
        });
        if (changed.count === 0) {
          throw new ConflictException({ message: 'fixtures.statusChanged' });
        }
      } else {
        await tx.fixture.update({ where: { id }, data });
      }
      await audit(tx, ctx, 'fixture.update', 'Fixture', id, {
        fields: fieldNames(data),
        ...(data.status === undefined ? {} : { statusFrom: current.status, statusTo: dto.status }),
      } as Prisma.InputJsonObject);
      return this.readOne(tx, id);
    });
  }
}
