import { Injectable } from '@nestjs/common';
import { OfficialRole } from '@ss/db';
import { audit, isId, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture } from '../competitions/common';
import type { AppointmentDto } from './dto';
import { OFFICIAL_NOT_FOUND } from './officials.service';

const DUPLICATE_ROLE = 'officials.duplicateRole';

/** Who has which role in a match, with the name as it is now. Never a contact detail. */
export interface Appointment {
  role: OfficialRole;
  officialId: string;
  name: string;
}

const ROLES = Object.values(OfficialRole);

/** The officials of a match, the referee first. */
export async function readAppointments(db: TenantTx, fixtureId: string): Promise<Appointment[]> {
  const rows = await db.matchOfficial.findMany({
    where: { fixtureId },
    select: { role: true, officialId: true, official: { select: { fullName: true } } },
  });
  return rows
    .map(({ role, officialId, official }) => ({ role, officialId, name: official.fullName }))
    .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
}

/** The name of the appointed referee; null when there is none. */
export async function appointedReferee(db: TenantTx, fixtureId: string): Promise<string | null> {
  const referee = (await readAppointments(db, fixtureId)).find((a) => a.role === 'REFEREE');
  return referee?.name ?? null;
}

/**
 * Who officiates a match. It is no part of what is signed, and cancels no signature, so it may
 * change in every status of the match: it says who was there.
 */
@Injectable()
export class AppointmentsService {
  /** For every member: whoever sees the match in the workspace reads the names. */
  async list(ctx: ClubCtx, fixtureId: string): Promise<Appointment[]> {
    const fixture = isId(fixtureId)
      ? await ctx.db.fixture.findUnique({ where: { id: fixtureId }, select: { id: true } })
      : null;
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    return readAppointments(ctx.db, fixtureId);
  }

  /** Replaces all of them. An archived official may only stay where they are appointed already. */
  replace(
    ctx: ClubCtx,
    fixtureId: string,
    appointments: readonly AppointmentDto[],
  ): Promise<Appointment[]> {
    const ids = appointments.map((a) => a.officialId);
    const roles = appointments.map((a) => a.role);
    if (new Set(roles).size < roles.length || new Set(ids).size < ids.length) {
      throw invalid(DUPLICATE_ROLE);
    }
    return ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      if (!ids.every(isId)) throw notFound(OFFICIAL_NOT_FOUND);
      const before = await readAppointments(tx, fixtureId);
      // So that none is archived before this is written. In one order: two requests with the same
      // officials then wait for each other instead of blocking each other.
      for (const id of [...ids].sort()) {
        await tx.official.updateMany({ where: { id }, data: { updatedAt: new Date() } });
      }
      const known = await tx.official.findMany({
        where: {
          id: { in: ids },
          OR: [{ archivedAt: null }, { id: { in: before.map((a) => a.officialId) } }],
        },
        select: { id: true },
      });
      if (known.length < ids.length) throw notFound(OFFICIAL_NOT_FOUND);
      const plain = (list: readonly AppointmentDto[]) =>
        ROLES.flatMap((role) =>
          list.filter((a) => a.role === role).map(({ officialId }) => ({ role, officialId })),
        );
      const officials = plain(appointments);
      if (JSON.stringify(officials) === JSON.stringify(plain(before))) return before;
      await tx.matchOfficial.deleteMany({ where: { fixtureId } });
      await tx.matchOfficial.createMany({
        data: officials.map((a) => ({ ...a, organisationId: ctx.orgId, fixtureId })),
      });
      await audit(tx, ctx, 'fixture.officials', 'Fixture', fixtureId, { officials });
      return readAppointments(tx, fixtureId);
    });
  }
}
