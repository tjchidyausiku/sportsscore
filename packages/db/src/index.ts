import { Prisma, PrismaClient } from '@prisma/client';

export * from '@prisma/client';

const globalForPrisma = globalThis as unknown as { __ssPrisma?: PrismaClient };

/** Unscoped client. Use only for non-tenant data or trusted system work. */
export const prisma: PrismaClient = globalForPrisma.__ssPrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.__ssPrisma = prisma;

/**
 * Models whose rows belong to exactly one organisation. tenantPrisma() scopes
 * every query on these by `organisationId`.
 *
 * Every model with an `organisationId` field MUST be listed here (or, with a
 * written reason, in TENANT_EXEMPT); test/tenant.test.ts enforces this from
 * the Prisma schema. Organisation itself is not tenant-scoped.
 * See docs/architecture/tenancy.md.
 */
export const TENANT_MODELS = [
  'Membership',
  'Invitation',
  'AuditLog',
  'Venue',
  'Team',
  'Player',
  'Competition',
  'Season',
  'Division',
  'DivisionEntry',
  'SquadMember',
  'Fixture',
  'LineupEntry',
  'MatchEvent',
  'MatchState',
  'MatchSeat',
  'MatchFlag',
  'ScoringOp',
  'MatchSignOff',
  'PlayerMatchStat',
  'StandingsSnapshot',
  'StandingAdjustment',
  'SiteSettings',
  'NewsPost',
  'Follow',
  'TeamAssignment',
  'Official',
  'MatchOfficial',
  'MatchJoinCode',
  'MatchGrant',
] as const;
export type TenantModel = (typeof TENANT_MODELS)[number];

/**
 * Models that have an `organisationId` field but are deliberately NOT
 * tenant-scoped. Each entry needs a comment saying why. Currently none.
 */
export const TENANT_EXEMPT: readonly string[] = [];

const tenantModelSet: ReadonlySet<string> = new Set(TENANT_MODELS);

export function isTenantModel(model: string | undefined): model is TenantModel {
  return model !== undefined && tenantModelSet.has(model);
}

type Args = Record<string, unknown>;
type Data = Record<string, unknown>;

/** Thrown when a query on a tenant model tries to reach outside its organisation. */
export class TenantScopeError extends Error {
  constructor(message: string) {
    super(`tenantPrisma: ${message}`);
    this.name = 'TenantScopeError';
  }
}

interface RelationField {
  target: string;
  isList: boolean;
  /** Scalar FK fields of this relation other than organisationId, for error hints. */
  fkFields: readonly string[];
}

/** model name -> relation field name -> relation info, read from the Prisma DMMF. */
const relationsByModel: ReadonlyMap<string, ReadonlyMap<string, RelationField>> = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name,
    new Map(
      m.fields
        .filter((f) => f.kind === 'object')
        .map((f): [string, RelationField] => [
          f.name,
          {
            target: f.type,
            isList: f.isList,
            fkFields: (f.relationFromFields ?? []).filter((n) => n !== 'organisationId'),
          },
        ]),
    ),
  ]),
);

/** model name -> its scalar (non-relation) field names, read from the Prisma DMMF. */
const scalarsByModel: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name,
    new Set(m.fields.filter((f) => f.kind !== 'object').map((f) => f.name)),
  ]),
);

function relationsOf(model: string): ReadonlyMap<string, RelationField> {
  const rel = relationsByModel.get(model);
  if (!rel) throw new TenantScopeError(`unknown model "${model}"`);
  return rel;
}

function isPlainObject(v: unknown): v is Args {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

/**
 * Reject relation filters that reach into a to-many relation anywhere in a
 * `where` tree. To-one relation filters are followed and checked recursively.
 */
function assertSafeWhere(model: string, where: unknown, path: string): void {
  if (where === undefined || where === null) return;
  if (Array.isArray(where)) {
    where.forEach((w, i) => assertSafeWhere(model, w, `${path}[${i}]`));
    return;
  }
  if (!isPlainObject(where)) return;
  const rels = relationsOf(model);
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;
    if (key === 'AND' || key === 'OR' || key === 'NOT') {
      assertSafeWhere(model, value, `${path}.${key}`);
      continue;
    }
    const rel = rels.get(key);
    if (!rel) continue; // scalar filter
    if (rel.isList) {
      throw new TenantScopeError(`to-many relation filter "${path}.${key}" is not allowed`);
    }
    if (isPlainObject(value) && ('is' in value || 'isNot' in value)) {
      assertSafeWhere(rel.target, value.is, `${path}.${key}.is`);
      assertSafeWhere(rel.target, value.isNot, `${path}.${key}.isNot`);
    } else {
      assertSafeWhere(rel.target, value, `${path}.${key}`);
    }
  }
}

/** Reject ordering through a to-many relation (its aggregates span tenants). */
function assertSafeOrderBy(model: string, orderBy: unknown, path: string): void {
  if (orderBy === undefined || orderBy === null) return;
  if (Array.isArray(orderBy)) {
    orderBy.forEach((o, i) => assertSafeOrderBy(model, o, `${path}[${i}]`));
    return;
  }
  if (!isPlainObject(orderBy)) return;
  const rels = relationsOf(model);
  for (const [key, value] of Object.entries(orderBy)) {
    const rel = rels.get(key);
    if (!rel) continue;
    if (rel.isList) {
      throw new TenantScopeError(`ordering by to-many relation "${path}.${key}" is not allowed`);
    }
    assertSafeOrderBy(rel.target, value, `${path}.${key}`);
  }
}

/** Throw if a nested select/include contains any relation field (or `_count`). */
function assertNoRelationsSelected(model: string, sel: unknown, path: string): void {
  if (!isPlainObject(sel)) return;
  const rels = relationsOf(model);
  for (const [key, value] of Object.entries(sel)) {
    if (value === undefined || value === false) continue;
    if (key === '_count' || rels.has(key)) {
      throw new TenantScopeError(`relation "${path}.${key}" is deeper than one level`);
    }
  }
}

/**
 * Relations of a tenant model may be selected/included one level deep only;
 * the related model's own select/include may not contain relations.
 */
function assertSafeProjection(model: string, args: Args): void {
  const rels = relationsOf(model);
  for (const kind of ['select', 'include'] as const) {
    const proj = args[kind];
    if (!isPlainObject(proj)) continue;
    for (const [key, value] of Object.entries(proj)) {
      const rel = rels.get(key);
      if (!rel || !isPlainObject(value)) continue;
      assertNoRelationsSelected(rel.target, value.select, `${kind}.${key}.select`);
      assertNoRelationsSelected(rel.target, value.include, `${kind}.${key}.include`);
      assertSafeWhere(rel.target, value.where, `${kind}.${key}.where`);
      assertSafeOrderBy(rel.target, value.orderBy, `${kind}.${key}.orderBy`);
    }
  }
}

function tenantRelationError(model: string, key: string, rel: RelationField): TenantScopeError {
  const hint =
    rel.fkFields.length > 0
      ? `set the scalar id (${rel.fkFields.join(', ')}) instead`
      : 'use the scalar id of the related row instead';
  return new TenantScopeError(
    `relation write on "${model}.${key}" targets tenant model "${rel.target}" and could move the row to another organisation; ${hint}`,
  );
}

/**
 * Reject any relation write (connect, disconnect, set, create, ...) whose target
 * is a tenant model, at any depth. Composite FKs include organisationId, so
 * Prisma would write the connected row's organisationId into this row.
 * Used for writes on non-tenant models, which are otherwise not scoped.
 */
function assertNoTenantRelationWrites(model: string, value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach((v) => assertNoTenantRelationWrites(model, v));
    return;
  }
  if (!isPlainObject(value)) return;
  const rels = relationsOf(model);
  const scalars = scalarsByModel.get(model);
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const rel = rels.get(key);
    if (rel) {
      if (isTenantModel(rel.target)) throw tenantRelationError(model, key, rel);
      assertNoTenantRelationWrites(rel.target, v);
    } else if (!scalars?.has(key)) {
      // Wrapper keys (create, update, data, upsert, ...) stay on the same model.
      assertNoTenantRelationWrites(model, v);
    }
  }
}

const WRITE_OPERATIONS: ReadonlySet<string> = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'upsert',
]);

/** A to-one `{ connect: { ...unique } }` and nothing else. */
function isSimpleConnect(rel: RelationField, value: unknown): boolean {
  return (
    !rel.isList &&
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    isPlainObject(value.connect)
  );
}

/**
 * Validate write data and pin it to the tenant. The `organisation` relation is
 * replaced by the scoped org. Any other relation may only be a to-one
 * `connect`; nested create/update/delete/etc. would escape the tenant filter.
 * Returns the data in checked (relation) form when the caller used relation
 * connects, otherwise in unchecked (`organisationId`) form.
 */
function scopeWriteData(model: string, data: unknown, organisationId: string, pin: boolean): Data {
  const rels = relationsOf(model);
  const rest: Data = { ...((data as Data | undefined) ?? {}) };
  const touchesTenant = pin || 'organisationId' in rest || 'organisation' in rest;
  delete rest.organisation;
  let usesRelations = false;
  for (const [key, value] of Object.entries(rest)) {
    const rel = rels.get(key);
    if (!rel || value === undefined) continue;
    if (isTenantModel(rel.target)) throw tenantRelationError(model, key, rel);
    if (!isSimpleConnect(rel, value)) {
      throw new TenantScopeError(
        `nested write on relation "${model}.${key}" is not allowed (only to-one connect)`,
      );
    }
    // WhereUniqueInput accepts relation filters too; keep them off to-many relations.
    assertSafeWhere(rel.target, (value as Args).connect, `data.${key}.connect`);
    usesRelations = true;
  }
  if (!touchesTenant) return rest;
  if (usesRelations) {
    delete rest.organisationId;
    return { ...rest, organisation: { connect: { id: organisationId } } };
  }
  return { ...rest, organisationId };
}

/** AND the tenant filter onto `where`; a caller-supplied organisationId is overridden. */
function scopeWhere(model: string, where: unknown, organisationId: string): Args {
  assertSafeWhere(model, where, 'where');
  return { ...((where as Args | undefined) ?? {}), organisationId };
}

/**
 * Rewrite the arguments of a tenant-model operation so it can only see or
 * change rows of `organisationId`. Unknown operations are refused (fail closed);
 * cross-tenant shapes throw TenantScopeError.
 */
export function scopeTenantArgs(
  model: TenantModel,
  operation: string,
  args: unknown,
  organisationId: string,
): Args {
  const a: Args = { ...((args as Args | undefined) ?? {}) };
  assertSafeProjection(model, a);
  assertSafeOrderBy(model, a.orderBy, 'orderBy');
  if (a.cursor !== undefined) {
    // A cursor is a WhereUniqueInput: check it and pin it to the tenant so a
    // foreign row id cannot serve as the pagination anchor.
    assertSafeWhere(model, a.cursor, 'cursor');
    a.cursor = { ...(a.cursor as Args), organisationId };
  }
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
      a.where = scopeWhere(model, a.where, organisationId);
      if (operation === 'groupBy') assertSafeWhere(model, a.having, 'having');
      return a;
    case 'update':
    case 'updateMany':
      a.where = scopeWhere(model, a.where, organisationId);
      a.data = scopeWriteData(model, a.data, organisationId, false);
      return a;
    case 'upsert':
      a.where = scopeWhere(model, a.where, organisationId);
      a.create = scopeWriteData(model, a.create, organisationId, true);
      a.update = scopeWriteData(model, a.update, organisationId, false);
      return a;
    case 'create':
      a.data = scopeWriteData(model, a.data, organisationId, true);
      return a;
    case 'createMany':
    case 'createManyAndReturn':
      a.data = Array.isArray(a.data)
        ? a.data.map((d: unknown) => scopeWriteData(model, d, organisationId, true))
        : scopeWriteData(model, a.data, organisationId, true);
      return a;
    default:
      throw new TenantScopeError(`operation "${operation}" is not supported on tenant models`);
  }
}

/**
 * Extend `base` so its queries on TENANT_MODELS are confined to one organisation.
 * The result shares base's connection pool.
 *
 * Scoped (tenant models only):
 * - every read, count, aggregate, groupBy, update and delete gets
 *   `organisationId` ANDed onto `where`; a foreign id is not found
 *   (findUnique -> null, update/delete/findUniqueOrThrow -> P2025);
 * - create/createMany/upsert-create are pinned to the org; update cannot move
 *   a row to another org (`organisationId`/`organisation` are forced back).
 *
 * Rejected with TenantScopeError (tenant models only):
 * - any relation write (connect, disconnect, set, create, ...) whose target is a
 *   tenant model, on any model: composite FKs carry organisationId, so a connect
 *   would move the row to the connected row's org. Use the scalar id instead
 *   (e.g. `homeVenueId`); the FK then rejects a foreign id with P2003;
 * - nested relation writes in `data` other than a to-one `{ connect }` to a
 *   non-tenant model;
 * - select/include of relations deeper than one level (incl. nested `_count`);
 * - `where`/`having`/`orderBy` reaching into a to-many relation at any depth;
 * - `cursor` and `connect` unique-where inputs that reach into a to-many
 *   relation (the cursor is also pinned to the org);
 * - to-one relation `disconnect`/`set`/`update`/`create` in `data`: use the
 *   scalar FK form instead (e.g. `actorUserId: null`);
 * - any operation not listed in scopeTenantArgs.
 *
 * NOT scoped: non-tenant models (Organisation, User, Country, RefreshToken, Device)
 * pass through unchanged, including their includes of tenant relations, e.g.
 * `organisation.findUnique({ include: { memberships: true } })`. Raw SQL
 * (`$queryRaw`, `$executeRaw`) is never scoped. Reach tenant data only through
 * tenant-model delegates.
 */
export function tenantScoped(base: PrismaClient, organisationId: string) {
  if (!organisationId) throw new TenantScopeError('organisationId is required');
  return base.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (!isTenantModel(model)) {
            if (WRITE_OPERATIONS.has(operation)) {
              const a = (args ?? {}) as Args;
              assertNoTenantRelationWrites(model, a.data);
              assertNoTenantRelationWrites(model, a.create);
              assertNoTenantRelationWrites(model, a.update);
            }
            return query(args);
          }
          return query(scopeTenantArgs(model, operation, args, organisationId) as typeof args);
        },
      },
    },
  });
}

/**
 * tenantScoped() on the shared process-wide `prisma` client. Apps that own
 * their own PrismaClient (e.g. the API's PrismaService) should call
 * tenantScoped(theirClient, orgId) instead, so there is one pool and one
 * config source.
 */
export function tenantPrisma(organisationId: string) {
  return tenantScoped(prisma, organisationId);
}

export type TenantPrismaClient = ReturnType<typeof tenantScoped>;

export { assertSafeTestDatabaseUrl } from './test-guard';
export * from './public';
