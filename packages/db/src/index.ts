import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

const globalForPrisma = globalThis as unknown as { __ssPrisma?: PrismaClient };

/** Unscoped client. Use only for non-tenant data or trusted system work. */
export const prisma: PrismaClient = globalForPrisma.__ssPrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.__ssPrisma = prisma;

/**
 * Models whose rows belong to exactly one organisation. tenantPrisma() scopes
 * every query on these by `organisationId`.
 *
 * Every tenant-owned model added in later phases MUST be appended here.
 * Organisation itself is not tenant-scoped.
 */
export const TENANT_MODELS = ['Membership', 'Invitation', 'AuditLog'] as const;
export type TenantModel = (typeof TENANT_MODELS)[number];

const tenantModelSet: ReadonlySet<string> = new Set(TENANT_MODELS);

export function isTenantModel(model: string | undefined): model is TenantModel {
  return model !== undefined && tenantModelSet.has(model);
}

type Args = Record<string, unknown>;
type Data = Record<string, unknown>;

/** AND the tenant filter onto `where`; a caller-supplied organisationId is overridden. */
function scopeWhere(where: unknown, organisationId: string): Args {
  return { ...((where as Args | undefined) ?? {}), organisationId };
}

/** Pin a create payload to the tenant, dropping any relation-style `organisation` connect. */
function scopeCreateData(data: unknown, organisationId: string): Data {
  const rest: Data = { ...((data as Data | undefined) ?? {}) };
  delete rest.organisation;
  return { ...rest, organisationId };
}

/** Stop an update from moving a row to another tenant. */
function scopeUpdateData(data: unknown, organisationId: string): Data {
  const rest: Data = { ...((data as Data | undefined) ?? {}) };
  const touchesTenant = 'organisationId' in rest || 'organisation' in rest;
  delete rest.organisation;
  if (touchesTenant) {
    return { ...rest, organisationId };
  }
  return rest;
}

/**
 * Rewrite the arguments of a tenant-model operation so it can only see or
 * change rows of `organisationId`. Unknown operations are refused (fail closed).
 */
export function scopeTenantArgs(operation: string, args: unknown, organisationId: string): Args {
  const a: Args = { ...((args as Args | undefined) ?? {}) };
  switch (operation) {
    case 'findUnique':
    case 'findUniqueOrThrow':
    case 'findFirst':
    case 'findFirstOrThrow':
    case 'findMany':
    case 'count':
    case 'aggregate':
    case 'groupBy':
    case 'delete':
    case 'deleteMany':
      // Unique lookups keep their unique field and gain organisationId
      // (extendedWhereUnique), so a foreign id is simply not found.
      a.where = scopeWhere(a.where, organisationId);
      return a;
    case 'update':
    case 'updateMany':
      a.where = scopeWhere(a.where, organisationId);
      a.data = scopeUpdateData(a.data, organisationId);
      return a;
    case 'upsert':
      a.where = scopeWhere(a.where, organisationId);
      a.create = scopeCreateData(a.create, organisationId);
      a.update = scopeUpdateData(a.update, organisationId);
      return a;
    case 'create':
      a.data = scopeCreateData(a.data, organisationId);
      return a;
    case 'createMany':
    case 'createManyAndReturn':
      a.data = Array.isArray(a.data)
        ? a.data.map((d: unknown) => scopeCreateData(d, organisationId))
        : scopeCreateData(a.data, organisationId);
      return a;
    default:
      throw new Error(`tenantPrisma: operation "${operation}" is not supported on tenant models`);
  }
}

/**
 * A client whose queries on TENANT_MODELS are confined to one organisation:
 * reads and deletes are filtered, foreign ids are not found (update/delete
 * throw P2025, findUnique returns null), and writes are pinned to the org.
 *
 * Not covered: nested reads/writes through relations of non-tenant models
 * (e.g. `organisation.findUnique({ include: { memberships: true } })`) and raw SQL.
 */
export function tenantPrisma(organisationId: string) {
  if (!organisationId) throw new Error('tenantPrisma: organisationId is required');
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (!isTenantModel(model)) return query(args);
          return query(scopeTenantArgs(operation, args, organisationId) as typeof args);
        },
      },
    },
  });
}

export type TenantPrismaClient = ReturnType<typeof tenantPrisma>;
