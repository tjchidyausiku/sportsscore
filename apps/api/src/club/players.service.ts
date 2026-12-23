import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import { LINEUP_ROLES } from '../orgs/role-grants';
import { audit, fieldNames, isId, notFound, prismaCode, type ClubCtx } from './common';
import type { CreatePlayerDto, ListPlayersQuery, UpdatePlayerDto } from './dto';

export interface PlayerView {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  /** YYYY-MM-DD; null unless the caller holds a LINEUP_ROLES role. */
  dateOfBirth: string | null;
  gender: string;
  photoUrl: string | null;
  hiddenFromPublic: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlayerPage {
  items: PlayerView[];
  nextCursor: string | null;
}

const NOT_FOUND = 'players.notFound';
const DEFAULT_LIMIT = 50;

type PlayerRow = Prisma.PlayerGetPayload<object>;

/** Players may be children: only lineup-capable roles see a date of birth. */
export function canSeeDateOfBirth(ctx: ClubCtx): boolean {
  return ctx.roles.some((r) => (LINEUP_ROLES as readonly string[]).includes(r));
}

function toView(p: PlayerRow, withDob: boolean): PlayerView {
  return {
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    displayName: p.displayName,
    dateOfBirth: withDob && p.dateOfBirth ? p.dateOfBirth.toISOString().slice(0, 10) : null,
    gender: p.gender,
    photoUrl: p.photoUrl,
    hiddenFromPublic: p.hiddenFromPublic,
    archivedAt: p.archivedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/** Prisma passes `contains` through to LIKE unescaped: make %, _ and \ literal. */
function escapeLike(word: string): string {
  return word.replace(/[\\%_]/g, '\\$&');
}

const DOB_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const EARLIEST_YEAR = 1900;

/** `YYYY-MM-DD`, a real calendar date, from 1900 up to today (UTC). */
export function parseDateOfBirth(value: string, now: Date = new Date()): Date {
  const m = DOB_PATTERN.exec(value);
  const invalid = new BadRequestException({ message: 'players.invalidDateOfBirth' });
  if (!m) throw invalid;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  const real =
    date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (!real || y < EARLIEST_YEAR || date.getTime() > today) throw invalid;
  return date;
}

@Injectable()
export class PlayersService {
  async list(ctx: ClubCtx, query: ListPlayersQuery): Promise<PlayerPage> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const and: Prisma.PlayerWhereInput[] = [];
    if (query.includeArchived !== true) and.push({ archivedAt: null });
    for (const word of (query.q ?? '').split(/\s+/).filter((w) => w.length > 0)) {
      const like = escapeLike(word);
      and.push({
        OR: [
          { firstName: { contains: like, mode: 'insensitive' } },
          { lastName: { contains: like, mode: 'insensitive' } },
          { displayName: { contains: like, mode: 'insensitive' } },
        ],
      });
    }
    if (query.cursor !== undefined) {
      const anchor = isId(query.cursor)
        ? await ctx.db.player.findUnique({
            where: { id: query.cursor },
            select: { id: true, lastName: true, firstName: true },
          })
        : null;
      if (!anchor) throw new BadRequestException({ message: 'players.invalidCursor' });
      // Keyset paging on (lastName, firstName, id): immune to rows changing between pages.
      and.push({
        OR: [
          { lastName: { gt: anchor.lastName } },
          { lastName: anchor.lastName, firstName: { gt: anchor.firstName } },
          { lastName: anchor.lastName, firstName: anchor.firstName, id: { gt: anchor.id } },
        ],
      });
    }
    const rows = await ctx.db.player.findMany({
      where: { AND: and },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit);
    const withDob = canSeeDateOfBirth(ctx);
    return {
      items: items.map((p) => toView(p, withDob)),
      nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null,
    };
  }

  async get(ctx: ClubCtx, id: string): Promise<PlayerView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const row = await ctx.db.player.findUnique({ where: { id } });
    if (!row) throw notFound(NOT_FOUND);
    return toView(row, canSeeDateOfBirth(ctx));
  }

  async create(ctx: ClubCtx, dto: CreatePlayerDto): Promise<PlayerView> {
    // '' is not "no value": it fails parsing, as on PATCH.
    const dateOfBirth =
      dto.dateOfBirth === undefined || dto.dateOfBirth === null
        ? null
        : parseDateOfBirth(dto.dateOfBirth);
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.player.create({
        data: {
          organisationId: ctx.orgId,
          firstName: dto.firstName,
          lastName: dto.lastName,
          displayName: dto.displayName ?? null,
          dateOfBirth,
          gender: dto.gender,
        },
      });
      // Audit data never includes a date of birth.
      await audit(tx, ctx, 'player.create', 'Player', created.id);
      return created;
    });
    return toView(row, canSeeDateOfBirth(ctx));
  }

  async update(ctx: ClubCtx, id: string, dto: UpdatePlayerDto): Promise<PlayerView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const data: Prisma.PlayerUncheckedUpdateInput = {};
    if (dto.firstName !== undefined) data.firstName = dto.firstName;
    if (dto.lastName !== undefined) data.lastName = dto.lastName;
    if (dto.displayName !== undefined) data.displayName = dto.displayName;
    if (dto.gender !== undefined) data.gender = dto.gender;
    if (dto.hiddenFromPublic !== undefined) data.hiddenFromPublic = dto.hiddenFromPublic;
    if (dto.dateOfBirth !== undefined) {
      data.dateOfBirth = dto.dateOfBirth === null ? null : parseDateOfBirth(dto.dateOfBirth);
    }
    if (Object.keys(data).length === 0) return this.get(ctx, id);
    try {
      const row = await ctx.db.$transaction(async (tx) => {
        const updated = await tx.player.update({ where: { id }, data });
        // Field names only: values (above all dateOfBirth) stay out of the audit log.
        await audit(tx, ctx, 'player.update', 'Player', id, { fields: fieldNames(data) });
        return updated;
      });
      return toView(row, canSeeDateOfBirth(ctx));
    } catch (err) {
      if (prismaCode(err) === 'P2025') throw notFound(NOT_FOUND);
      throw err;
    }
  }

  /** Idempotent: the first archivedAt is kept and only the first call is audited. */
  async archive(ctx: ClubCtx, id: string): Promise<PlayerView> {
    if (!isId(id)) throw notFound(NOT_FOUND);
    const row = await ctx.db.$transaction(async (tx) => {
      const claimed = await tx.player.updateMany({
        where: { id, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      const current = await tx.player.findUnique({ where: { id } });
      if (!current) throw notFound(NOT_FOUND);
      if (claimed.count === 1) await audit(tx, ctx, 'player.archive', 'Player', id);
      return current;
    });
    return toView(row, canSeeDateOfBirth(ctx));
  }
}
