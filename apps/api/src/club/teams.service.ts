import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import type { SportRegistry } from '@ss/sport-engine';
import { bumpDivisions, enqueueBumped } from '../matches/results-version';
import { StandingsQueueService } from '../matches/standings-queue.service';
import { requireSport, SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { isAgeGroup, lockTeamAgeGroup, markLinkedPlayers } from './age-group';
import { audit, fieldNames, isId, notFound, prismaCode, type ClubCtx } from './common';
import type { CreateTeamDto, ListTeamsQuery, UpdateTeamDto } from './dto';

export interface TeamView {
  id: string;
  name: string;
  shortName: string | null;
  sport: string;
  gender: string;
  /** null when the team has no age group (stored as ''). */
  ageGroup: string | null;
  homeVenueId: string | null;
  logoUrl: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const NOT_FOUND = 'teams.notFound';
const VENUE_NOT_FOUND = 'venues.notFound';

type TeamRow = Prisma.TeamGetPayload<object>;

export function toTeamView(t: TeamRow): TeamView {
  return {
    id: t.id,
    name: t.name,
    shortName: t.shortName,
    sport: t.sport,
    gender: t.gender,
    ageGroup: t.ageGroup === '' ? null : t.ageGroup,
    homeVenueId: t.homeVenueId,
    logoUrl: t.logoUrl,
    archivedAt: t.archivedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

@Injectable()
export class TeamsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly queue: StandingsQueueService,
  ) {}

  /** Relation writes are refused by the scoped client, so check the scalar id by hand. */
  private async requireVenue(ctx: ClubCtx, venueId: string): Promise<void> {
    if (!isId(venueId)) throw notFound(VENUE_NOT_FOUND);
    const venue = await ctx.db.venue.findUnique({ where: { id: venueId }, select: { id: true } });
    if (!venue) throw notFound(VENUE_NOT_FOUND);
  }

  /** P2002 -> duplicate, P2003 (venue deleted meanwhile) -> venue not found. */
  private mapWriteError(err: unknown): unknown {
    const code = prismaCode(err);
    if (code === 'P2002') return new ConflictException({ message: 'teams.duplicate' });
    if (code === 'P2003') return notFound(VENUE_NOT_FOUND);
    if (code === 'P2025') return notFound(NOT_FOUND);
    return err;
  }

  async list(ctx: ClubCtx, query: ListTeamsQuery): Promise<TeamView[]> {
    if (query.sport !== undefined) requireSport(this.registry, query.sport);
    const rows = await ctx.db.team.findMany({
      where: {
        ...(query.sport === undefined ? {} : { sport: query.sport }),
        ...(query.includeArchived === true ? {} : { archivedAt: null }),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toTeamView);
  }

  async get(ctx: ClubCtx, id: string): Promise<TeamView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const row = await ctx.db.team.findUnique({ where: { id } });
    if (!row) throw notFound(NOT_FOUND);
    return toTeamView(row);
  }

  async create(ctx: ClubCtx, dto: CreateTeamDto): Promise<TeamView> {
    const sport = requireSport(this.registry, dto.sport);
    if (dto.homeVenueId) await this.requireVenue(ctx, dto.homeVenueId);
    try {
      const row = await ctx.db.$transaction(async (tx) => {
        const created = await tx.team.create({
          data: {
            organisationId: ctx.orgId,
            name: dto.name,
            shortName: dto.shortName ?? null,
            sport: sport.key,
            gender: dto.gender,
            ageGroup: dto.ageGroup ?? '',
            homeVenueId: dto.homeVenueId ?? null,
          },
        });
        await audit(tx, ctx, 'team.create', 'Team', created.id, {
          name: created.name,
          sport: created.sport,
        });
        return created;
      });
      return toTeamView(row);
    } catch (err) {
      throw this.mapWriteError(err);
    }
  }

  async update(ctx: ClubCtx, id: string, dto: UpdateTeamDto): Promise<TeamView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const data: Prisma.TeamUncheckedUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.shortName !== undefined) data.shortName = dto.shortName;
    if (dto.gender !== undefined) data.gender = dto.gender;
    if (dto.ageGroup !== undefined) data.ageGroup = dto.ageGroup ?? '';
    if (dto.homeVenueId !== undefined) {
      if (dto.homeVenueId !== null) await this.requireVenue(ctx, dto.homeVenueId);
      data.homeVenueId = dto.homeVenueId;
    }
    if (Object.keys(data).length === 0) return this.get(ctx, id);
    try {
      const { row, bumped } = await ctx.db.$transaction(async (tx) => {
        // Tables show team names: a rename recomputes every division the team is in.
        // Division locks (by id) come before the team row is written.
        let raised: Awaited<ReturnType<typeof bumpDivisions>> = [];
        if (dto.name !== undefined) {
          const entries = await tx.divisionEntry.findMany({
            where: { teamId: id },
            select: { divisionId: true },
          });
          raised = await bumpDivisions(
            tx,
            entries.map((e) => e.divisionId),
          );
        }
        const before = dto.ageGroup === undefined ? null : await lockTeamAgeGroup(tx, id);
        const updated = await tx.team.update({ where: { id }, data });
        // Whoever is linked to a team that has, or just had, an age group stays marked.
        if (before !== null && (isAgeGroup(before) || isAgeGroup(updated.ageGroup))) {
          await markLinkedPlayers(tx, id);
        }
        await audit(tx, ctx, 'team.update', 'Team', id, { fields: fieldNames(data) });
        return { row: updated, bumped: raised };
      });
      await enqueueBumped(this.queue, ctx.orgId, bumped);
      return toTeamView(row);
    } catch (err) {
      throw this.mapWriteError(err);
    }
  }

  /** Idempotent: the first archivedAt is kept and only the first call is audited. */
  async archive(ctx: ClubCtx, id: string): Promise<TeamView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const row = await ctx.db.$transaction(async (tx) => {
      const claimed = await tx.team.updateMany({
        where: { id, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      const current = await tx.team.findUnique({ where: { id } });
      if (!current) throw notFound(NOT_FOUND);
      if (claimed.count === 1) await audit(tx, ctx, 'team.archive', 'Team', id);
      return current;
    });
    return toTeamView(row);
  }
}
