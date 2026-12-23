import { createParamDecorator, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { Prisma, type Role, type TenantPrismaClient } from '@ss/db';
import type { OrgRequest } from '../orgs/org-access.guard';

/** What a club service needs to know about the caller and the guarded org. */
export interface ClubCtx {
  db: TenantPrismaClient;
  orgId: string;
  userId: string;
  roles: readonly Role[];
}

/** The caller, guarded org, scoped client and roles. Only on OrgAccessGuard routes. */
export const Ctx = createParamDecorator((_data: unknown, ec: ExecutionContext): ClubCtx => {
  const req = ec.switchToHttp().getRequest<OrgRequest>();
  if (!req.user || !req.org || !req.db) throw new Error('@Ctx() used on a route without guards');
  return { db: req.db, orgId: req.org.id, userId: req.user.id, roles: req.org.roles };
});

export type TenantTx = Parameters<Parameters<TenantPrismaClient['$transaction']>[0]>[0];

/**
 * No C0/C1 control characters (Postgres rejects NUL in text) and no unpaired
 * surrogates (Prisma rejects them): text that cannot be stored is refused.
 */
export const NO_CONTROL_CHARS = /^[^\p{Cc}\p{Cs}]*$/u;

/** cuid-like ids; anything else cannot exist, so it is "not found" without a query. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function notFound(key: string): NotFoundException {
  return new NotFoundException({ message: key });
}

/** The Prisma error code of `err`, if it is a known request error. */
export function prismaCode(err: unknown): string | undefined {
  return err instanceof Prisma.PrismaClientKnownRequestError ? err.code : undefined;
}

export async function audit(
  tx: TenantTx,
  ctx: ClubCtx,
  action: string,
  entity: string,
  entityId: string,
  data: Prisma.InputJsonObject = {},
): Promise<void> {
  await tx.auditLog.create({
    data: { organisationId: ctx.orgId, actorUserId: ctx.userId, action, entity, entityId, data },
  });
}

/** Trim strings (class-transformer, request -> DTO only). */
export const Trim = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value), {
    toClassOnly: true,
  });

/** Trim, and turn a blank string into null ("no value"). */
export const TrimOrNull = (): PropertyDecorator =>
  Transform(
    ({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const t = value.trim();
      return t === '' ? null : t;
    },
    { toClassOnly: true },
  );

/** 'true' / 'false' query strings to booleans; anything else is left to fail validation. */
export const QueryBool = (): PropertyDecorator =>
  Transform(
    ({ value }: { value: unknown }) =>
      value === 'true' ? true : value === 'false' ? false : value,
    { toClassOnly: true },
  );

/** Digit-only query strings to numbers; anything else is left to fail validation. */
export const QueryInt = (): PropertyDecorator =>
  Transform(
    ({ value }: { value: unknown }) =>
      typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : value,
    { toClassOnly: true },
  );

export function fieldNames(data: object): string[] {
  return Object.keys(data).sort();
}
