# Tenancy rules

Sports Score is one shared PostgreSQL database. Every tenant-owned row carries
`organisationId`, and isolation is enforced in two places only: the API's
`OrgAccessGuard` and the `tenantScoped()` Prisma extension in `packages/db`.
Follow these rules for every new model and route.

## Tenant models

- A **tenant model** is any model whose rows belong to one organisation. Today:
  `Membership`, `Invitation`, `AuditLog`. `Organisation` itself is not one.
- Every model with an `organisationId` field **must** be listed in
  `TENANT_MODELS` (`packages/db/src/index.ts`). The only way out is the
  `TENANT_EXEMPT` allowlist next to it (empty today), with a comment saying why.
- `packages/db/test/tenant.test.ts` enforces this from the Prisma schema
  (DMMF): it fails when a model has `organisationId` but is not registered, or
  when a `TENANT_MODELS` entry has no `organisationId`.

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

## What `tenantScoped()` does and does not do

On tenant models it ANDs `organisationId` onto every read, count, aggregate,
update and delete, and pins creates and upserts to the org. It **rejects**
(throws `TenantScopeError`):

- nested relation writes other than a to-one `{ connect }` (no nested
  create/update/delete/connectOrCreate/disconnect/set);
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
