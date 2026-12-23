import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import { audit, fieldNames, isId, notFound, prismaCode, type ClubCtx } from './common';
import type { CreateVenueDto, UpdateVenueDto } from './dto';

export interface VenueView {
  id: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  capacity: number | null;
  createdAt: Date;
  updatedAt: Date;
}

const NOT_FOUND = 'venues.notFound';

type VenueRow = Prisma.VenueGetPayload<object>;

function toView(v: VenueRow): VenueView {
  return {
    id: v.id,
    name: v.name,
    address: v.address,
    latitude: v.latitude === null ? null : Number(v.latitude),
    longitude: v.longitude === null ? null : Number(v.longitude),
    capacity: v.capacity,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

/**
 * Latitude and longitude come together or not at all. Returns the pair to
 * write, `null` to clear both, or `undefined` for "not mentioned".
 */
function coordinates(dto: {
  latitude?: number | null;
  longitude?: number | null;
}): { latitude: number; longitude: number } | null | undefined {
  const { latitude, longitude } = dto;
  if (latitude === undefined && longitude === undefined) return undefined;
  if (typeof latitude === 'number' && typeof longitude === 'number') return { latitude, longitude };
  if (latitude === null && longitude === null) return null;
  throw new BadRequestException({ message: 'venues.invalidCoordinates' });
}

@Injectable()
export class VenuesService {
  async list(ctx: ClubCtx): Promise<VenueView[]> {
    const rows = await ctx.db.venue.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    return rows.map(toView);
  }

  async create(ctx: ClubCtx, dto: CreateVenueDto): Promise<VenueView> {
    const coords = coordinates(dto);
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.venue.create({
        data: {
          organisationId: ctx.orgId,
          name: dto.name,
          address: dto.address ?? null,
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          capacity: dto.capacity ?? null,
        },
      });
      await audit(tx, ctx, 'venue.create', 'Venue', created.id, { name: created.name });
      return created;
    });
    return toView(row);
  }

  async update(ctx: ClubCtx, id: string, dto: UpdateVenueDto): Promise<VenueView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const coords = coordinates(dto);
    const data: Prisma.VenueUncheckedUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.capacity !== undefined) data.capacity = dto.capacity;
    if (coords !== undefined) {
      data.latitude = coords === null ? null : coords.latitude;
      data.longitude = coords === null ? null : coords.longitude;
    }
    if (Object.keys(data).length === 0) {
      const current = await ctx.db.venue.findUnique({ where: { id } });
      if (!current) throw notFound(NOT_FOUND);
      return toView(current);
    }
    try {
      const row = await ctx.db.$transaction(async (tx) => {
        const updated = await tx.venue.update({ where: { id }, data });
        await audit(tx, ctx, 'venue.update', 'Venue', id, { fields: fieldNames(data) });
        return updated;
      });
      return toView(row);
    } catch (err) {
      if (prismaCode(err) === 'P2025') throw notFound(NOT_FOUND);
      throw err;
    }
  }

  /**
   * Composite foreign keys cannot SET NULL, so a venue that a team or fixture
   * uses cannot be deleted. A concurrent insert can still slip in after the
   * check; the database then raises P2003, which is the same 409.
   */
  async remove(ctx: ClubCtx, id: string): Promise<void> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const [teams, fixtures] = await Promise.all([
      ctx.db.team.count({ where: { homeVenueId: id } }),
      ctx.db.fixture.count({ where: { venueId: id } }),
    ]);
    if (teams > 0 || fixtures > 0) throw inUse();
    try {
      await ctx.db.$transaction(async (tx) => {
        await tx.venue.delete({ where: { id } });
        await audit(tx, ctx, 'venue.delete', 'Venue', id);
      });
    } catch (err) {
      const code = prismaCode(err);
      if (code === 'P2003') throw inUse();
      if (code === 'P2025') throw notFound(NOT_FOUND);
      throw err;
    }
  }
}

function inUse(): ConflictException {
  return new ConflictException({ message: 'venues.inUse' });
}
