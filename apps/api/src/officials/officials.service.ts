import { Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import { audit, fieldNames, isId, notFound, prismaCode, type ClubCtx } from '../club/common';
import type { CreateOfficialDto, UpdateOfficialDto } from './dto';

export const OFFICIAL_NOT_FOUND = 'officials.notFound';

/** With contact details, so only for `ADMIN_ROLES`, and only on the routes of the register. */
export interface OfficialView {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  archivedAt: Date | null;
}

const VIEW = {
  id: true,
  fullName: true,
  phone: true,
  email: true,
  archivedAt: true,
} as const satisfies Prisma.OfficialSelect;

/**
 * The league's referees and other match officials. Audit rows hold ids and field names only:
 * never a name, a phone number or an address.
 */
@Injectable()
export class OfficialsService {
  /** By name, those who are archived last. */
  async list(ctx: ClubCtx, includeArchived = false): Promise<OfficialView[]> {
    const rows = await ctx.db.official.findMany({
      where: includeArchived ? {} : { archivedAt: null },
      select: VIEW,
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
    return [...rows.filter((o) => !o.archivedAt), ...rows.filter((o) => o.archivedAt)];
  }

  create(ctx: ClubCtx, dto: CreateOfficialDto): Promise<OfficialView> {
    return ctx.db.$transaction(async (tx) => {
      const created = await tx.official.create({
        data: {
          organisationId: ctx.orgId,
          fullName: dto.fullName,
          phone: dto.phone ?? null,
          email: dto.email ?? null,
        },
        select: VIEW,
      });
      await audit(tx, ctx, 'official.create', 'Official', created.id);
      return created;
    });
  }

  async update(ctx: ClubCtx, id: string, dto: UpdateOfficialDto): Promise<OfficialView> {
    if (!isId(id)) throw notFound(OFFICIAL_NOT_FOUND);
    const { fullName, phone, email, archived } = dto;
    const data: Prisma.OfficialUncheckedUpdateInput = {
      ...(fullName === undefined ? {} : { fullName }),
      ...(phone === undefined ? {} : { phone }),
      ...(email === undefined ? {} : { email }),
    };
    try {
      return await ctx.db.$transaction(async (tx) => {
        if (archived !== undefined) {
          // Archiving twice keeps the first time.
          const { count } = await tx.official.updateMany({
            where: { id, archivedAt: archived ? null : { not: null } },
            data: { archivedAt: archived ? new Date() : null },
          });
          if (count > 0) {
            await audit(
              tx,
              ctx,
              archived ? 'official.archive' : 'official.restore',
              'Official',
              id,
            );
          }
        }
        if (Object.keys(data).length > 0) {
          await tx.official.update({ where: { id }, data });
          await audit(tx, ctx, 'official.update', 'Official', id, { fields: fieldNames(data) });
        }
        const official = await tx.official.findUnique({ where: { id }, select: VIEW });
        if (!official) throw notFound(OFFICIAL_NOT_FOUND);
        return official;
      });
    } catch (err) {
      if (prismaCode(err) === 'P2025') throw notFound(OFFICIAL_NOT_FOUND);
      throw err;
    }
  }
}
