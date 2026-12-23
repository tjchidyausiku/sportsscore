# Tenancy rules

Sports Score is one shared PostgreSQL database. Every tenant-owned row carries
`organisationId`, and isolation is enforced in three places: the API's
`OrgAccessGuard` (`PublicSiteGuard` on public routes), the `tenantScoped()` Prisma extension in `packages/db`, and
the composite foreign keys in the database (see below).
Follow these rules for every new model and route.

## Tenant models

- A **tenant model** is any model whose rows belong to one organisation. Today:
  `Membership`, `Invitation`, `AuditLog`, and the competition models `Venue`,
  `Team`, `Player`, `Competition`, `Season`, `Division`, `DivisionEntry`,
  `SquadMember`, `Fixture`, `LineupEntry`, `MatchEvent`, `PlayerMatchStat`,
  `StandingsSnapshot`, `StandingAdjustment`, and the public-site models
  `SiteSettings`, `NewsPost`. `Organisation` itself is not one.
- Every model with an `organisationId` field **must** be listed in
  `TENANT_MODELS` (`packages/db/src/index.ts`). The only way out is the
  `TENANT_EXEMPT` allowlist next to it (empty today), with a comment saying why.
- `packages/db/test/tenant.test.ts` enforces this from the Prisma schema
  (DMMF): it fails when a model has `organisationId` but is not registered, or
  when a `TENANT_MODELS` entry has no `organisationId`.

## Same-tenant composite foreign keys

Competition models never reference each other by `id` alone. Every
intra-tenant reference is a composite relation
`fields: [organisationId, xId], references: [organisationId, id]`, backed by a
`@@unique([organisationId, id])` on the target. The database therefore rejects
(`P2003`) any row that points at another organisation's row, even if a service
check is missed.

- Intra-tenant relations use `onDelete: NoAction` (or `Cascade` for owned
  children such as Season -> Division -> Fixture). NO ACTION is checked at the
  end of the statement, so deleting an Organisation or Competition still
  cascades through the whole graph, while deleting a team that is in use fails.
- Composite FKs cannot use `SetNull` (it would null the shared
  `organisationId`); the API blocks deleting a used venue instead.
- New tenant models must follow the same pattern.
- The database guarantees **same organisation only**. It does not know the
  domain rules, so services must still check that the teams of a fixture
  belong to its division, that a team's sport matches the competition's sport,
  and that lineup and event teams and players belong to the fixture.

## Org-scoped API routes

- Every `/orgs/:orgId/...` route uses `@UseGuards(JwtGuard, OrgAccessGuard)`
  (JwtGuard may come from the controller), plus `@Roles(...)` when only some
  roles may call it.
- Handlers reach tenant data only through the scoped client: `@OrgDb()` (or
  `req.db`), never the global client. `apps/api/src/prisma.service.spec.ts`
  scans the API source and fails if anything imports `prisma` or
  `tenantPrisma` from `@ss/db`.
- A caller who is not a member of `:orgId` gets **404 `orgs.notFound`**, the
  same answer as for an org that does not exist, so other tenants' ids never
  leak. A member without an allowed role gets 403.
- Add every new org-scoped route to the `routes` table in
  `apps/api/test/tenancy.e2e-spec.ts`; it checks 404 for foreign and missing
  orgs, and 401 without a token, for each route.

## Public routes

`/v1/public/...` needs no login. It is read-only, and is the only place where
tenant data leaves without a membership.

- Every `/public/sites/:slug/...` controller uses
  `@UseGuards(RateLimitGuard, PublicSiteGuard)` and
  `@UseInterceptors(PublicCacheInterceptor)`. Handlers reach tenant data only
  through `@Site()`'s `db`.
- An unknown, reserved, malformed or unpublished slug always gets the same
  **404 `sites.notFound`**.
- Responses are built field by field in `apps/api/src/public/views.ts`. Never
  spread a row or reuse an admin view.
- Add every new public route to `PUBLIC_ROUTES` in
  `apps/api/test/public-sweep.e2e-spec.ts`, which searches the raw responses for
  private values and fails while a route is missing.

## What `tenantScoped()` does and does not do

On tenant models it ANDs `organisationId` onto every read, count, aggregate,
update and delete, and pins creates and upserts to the org. It **rejects**
(throws `TenantScopeError`):

- any relation write whose target is a tenant model (connect, disconnect, set,
  create, ...), on any model: composite FKs carry `organisationId`, so Prisma
  would copy the connected row's org into the row and move it across tenants.
  Set the scalar id (e.g. `homeVenueId`) instead; the FK then rejects a foreign
  id with `P2003`;
- nested relation writes other than a to-one `{ connect }` to a non-tenant
  model such as `User` (no nested create/update/delete/connectOrCreate/
  disconnect/set);
- `select`/`include` of relations deeper than one level, including nested
  `_count`;
- `where`, `having` and `orderBy` that reach into a to-many relation at any
  depth;
- `cursor` and `connect` unique inputs that filter a to-many relation (the
  cursor is also pinned to the org);
- any operation it does not know (fail closed).

It does **not** scope:

- non-tenant models (`Organisation`, `User`, `Country`, `RefreshToken`),
  including their includes of tenant relations;
- raw SQL (`$queryRaw`, `$executeRaw`). Avoid raw SQL on tenant tables; if
  unavoidable, filter by `organisationId` by hand and get it reviewed.

## Personal data

Never return `User` rows without an explicit `select` that leaves out
`passwordHash` (see `PUBLIC_USER_SELECT` in `apps/api/src/auth/auth.service.ts`). Including `user: true` from a
tenant model returns the hash; use `user: { select: { ... } }`.
