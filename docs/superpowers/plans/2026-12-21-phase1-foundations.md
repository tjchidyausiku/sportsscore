# Phase 1 — Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running monorepo where a user can register, log in, create a league or club organisation in Zimbabwe, invite members with roles, and only ever see their own organisations' data. It also ships money, timezone and i18n primitives that every later phase builds on.

**Architecture:** pnpm + Turborepo monorepo. NestJS API (`apps/api`) on PostgreSQL via Prisma (`packages/db`). Next.js 15 web (`apps/web`) talks to the API only through the typed client (`packages/sdk`). Domain-neutral primitives live in `packages/core` (money, time) and `packages/i18n`. Tenancy is a shared DB where every tenant-owned row is scoped by `organisationId` and enforced in one place: the `OrgAccessGuard` plus the `tenantPrisma(orgId)` client extension.

**Tech Stack:** Node 24, TypeScript 5 (strict), pnpm 9 (via corepack), Turborepo, NestJS 10, Prisma 5, PostgreSQL 16, Redis 7, MinIO, Mailpit, Next.js 15 (App Router), Zod, argon2, @nestjs/jwt, Vitest (packages), Jest + Supertest (api), Playwright (web), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-21-sports-saas-design.md`. Phase 1 corresponds to "Delivery phases → 1. Foundations".

## Global Constraints
- Repo root: `/Applications/XAMPP/xamppfiles/htdocs/Sports-Score` (renamed from "Sports Score" on 2026-12-21).
- TypeScript `strict: true` everywhere. No `any` in exported signatures.
- Money is always `{ amountMinor: bigint-safe integer, currency: CurrencyCode }`. Floats are never used for money. Launch currencies are `USD` and `ZWG`.
- Timestamps are stored in UTC (`timestamptz`) and shown in the country's timezone. Zimbabwe's timezone is `Africa/Harare`.
- All user-facing strings go through `packages/i18n`. Locales are `en` (default), `sn` (Shona) and `nd` (Ndebele).
- Roles enum (exact): `OWNER, LEAGUE_ADMIN, CLUB_ADMIN, TEAM_MANAGER, SCORER, REFEREE, PLAYER, FAN`.
- Organisation types (exact): `FEDERATION, LEAGUE, CLUB`.
- First seeded country: `ZW`, name "Zimbabwe", currencies `["USD","ZWG"]`, default `USD`, locales `["en","sn","nd"]`, phone prefix `+263`, featureFlags `{ paidFantasy: false }`.
- Secrets only come from env vars. `.env` is git-ignored and `.env.example` is committed.
- Social sign-in (Google/Apple) is **deferred to Phase 4** (mobile). Phase 1 is email + password only. *(Builder's call, flagged to user.)*

## Prerequisites (one-time, user's machine)
- **Docker Desktop** for Mac (not installed yet). It's needed for Postgres, Redis, MinIO and Mailpit, and for CI parity.
- `corepack enable && corepack prepare pnpm@9 --activate` (pnpm isn't installed yet; Node 24 is).

## Review Focus
1. **Email case/whitespace:** `" Taka@Example.com "` and `taka@example.com` are the same account. Registering the second returns 409, and login works with either form.
2. **Cross-tenant access:** a member of org A requesting `/orgs/{B}/…` gets **404** (not 403), so it can't tell whether B exists.
3. **Refresh-token reuse:** reusing an already-rotated refresh token revokes the whole token family, and later refreshes fail with 401.
4. **Org slug collisions and reserved words:** slugs `www`, `api`, `admin`, `app`, `static` and duplicates are rejected (409/400). Slugs are lowercased and limited to `[a-z0-9-]{3,40}`.
5. **Missing translation in `sn`/`nd`:** falls back to the `en` string, never shows the raw key. A key missing everywhere returns the key and logs a warning once.

---

## File Structure
```
package.json, pnpm-workspace.yaml, turbo.json, tsconfig.base.json, .eslintrc.cjs, .prettierrc, .gitignore, .env.example, docker-compose.yml
.github/workflows/ci.yml
packages/core/      src/money.ts, src/currency.ts, src/time.ts, src/index.ts, test/*.test.ts
packages/i18n/      src/index.ts (createTranslator), locales/{en,sn,nd}.json, test/i18n.test.ts
packages/db/        prisma/schema.prisma, prisma/seed.ts, src/index.ts (prisma client + tenantPrisma), test/tenant.test.ts
packages/sdk/       src/index.ts (createApiClient), src/types.ts
apps/api/           src/main.ts, src/app.module.ts, src/config.ts,
                    src/health/health.controller.ts,
                    src/auth/{auth.module,auth.controller,auth.service,tokens.service,jwt.guard}.ts,
                    src/orgs/{orgs.module,orgs.controller,orgs.service,org-access.guard,roles.decorator}.ts,
                    test/{auth,orgs,tenancy}.e2e-spec.ts, test/setup.ts
apps/web/           app/[locale]/(auth)/{login,register}/page.tsx, app/[locale]/dashboard/page.tsx,
                    middleware.ts (locale), lib/api.ts, e2e/auth.spec.ts
```

---

### Task 1: Monorepo scaffold and local infrastructure

**Files:**
- Create: root `package.json`, `pnpm-workspace.yaml` (`apps/*`, `packages/*`), `turbo.json` (pipelines `build`, `dev`, `lint`, `typecheck`, `test`), `tsconfig.base.json`, `.eslintrc.cjs`, `.prettierrc`, `.gitignore` (node_modules, .env, dist, .next, .turbo), `.env.example`, `docker-compose.yml`

**Interfaces:**
- Produces: `pnpm lint|typecheck|test|dev` at the root. Services: `postgres:16` on 5432 (db `sportsscore`, plus `sportsscore_test` created through an init script), `redis:7` on 6379, `minio` on 9000/9001, `mailpit` on 1025/8025.
- `.env.example` keys: `DATABASE_URL`, `DATABASE_URL_TEST`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `SMTP_URL`, `WEB_ORIGIN=http://localhost:3000`, `API_URL=http://localhost:4000`, `EFTCORP_BASE_URL=https://eu-test.oppwa.com` (live: `https://eu-prod.oppwa.com`), `EFTCORP_ENTITY_ID=`, `EFTCORP_ACCESS_TOKEN=`.

- [ ] **Step 1:** `git init`, then create the files above. Root scripts delegate to `turbo run <task>`.
- [ ] **Step 2:** `cp .env.example .env && docker compose up -d && docker compose ps`. Expected: 4 services `running (healthy)`.
- [ ] **Step 3:** `pnpm install && pnpm lint && pnpm typecheck`. Expected: exit 0 (no packages yet = no-op).
- [ ] **Step 4:** Commit `chore: monorepo scaffold and local infra`.

### Task 2: `packages/core` — money, currency, time

**Files:** Create `packages/core/{package.json,tsconfig.json,vitest.config.ts}`, `src/currency.ts`, `src/money.ts`, `src/time.ts`, `src/index.ts`, `test/money.test.ts`, `test/time.test.ts`

**Interfaces (Produces):**
- `type CurrencyCode = 'USD' | 'ZWG'` and `const CURRENCIES: Record<CurrencyCode, { minorUnits: number; symbol: string }>`, with `USD: {2,'$'}` and `ZWG: {2,'ZiG'}`. Add new SADC currencies here later.
- `type Money = { amountMinor: number; currency: CurrencyCode }`
- `money(amountMinor: number, currency: CurrencyCode): Money`. Throws `RangeError` if the amount isn't a safe integer.
- `addMoney(a: Money, b: Money): Money`. Throws `CurrencyMismatchError` if the currencies differ.
- `percentOf(m: Money, basisPoints: number): Money`. Rounds half-up to the minor unit, for platform fees.
- `formatMoney(m: Money, locale?: string): string`
- `formatInZone(utc: Date, timeZone: string, locale?: string): string` (Intl based)

- [ ] **Step 1: Write failing tests**
```ts
expect(formatMoney(money(150000,'USD'),'en')).toBe('$1,500.00');
expect(formatMoney(money(2550,'ZWG'),'en')).toBe('ZiG 25.50');
expect(formatMoney(money(-500,'USD'),'en')).toBe('-$5.00');
expect(() => addMoney(money(1,'USD'), money(1,'ZWG'))).toThrow(CurrencyMismatchError);
expect(percentOf(money(999,'USD'), 500)).toEqual(money(50,'USD'));   // 49.95 → 50
expect(() => money(1.5,'USD')).toThrow(RangeError);
expect(formatInZone(new Date('2026-12-21T13:00:00Z'),'Africa/Harare','en-ZW')).toContain('15:00');
```
- [ ] **Step 2:** `pnpm --filter @ss/core test`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement. `formatMoney` builds the symbol and number itself from `CURRENCIES`, because Intl doesn't know `ZWG`.
- [ ] **Step 4:** Re-run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): money, currency and timezone primitives`.

### Task 3: `packages/i18n`

**Files:** Create `packages/i18n/{package.json,tsconfig.json}`, `src/index.ts`, `locales/en.json`, `locales/sn.json`, `locales/nd.json`, `test/i18n.test.ts`

**Interfaces (Produces):**
- `type Locale = 'en' | 'sn' | 'nd'`, `const SUPPORTED_LOCALES: Locale[]`, `DEFAULT_LOCALE = 'en'`
- `createTranslator(locale: Locale): (key: string, params?: Record<string, string | number>) => string`. `{name}` interpolation. Fallback order is locale → `en` → the key itself, with one `console.warn` per missing key.
- Seed keys: `auth.login`, `auth.register`, `auth.email`, `auth.password`, `auth.invalidCredentials`, `orgs.create`, `orgs.type.LEAGUE`, `orgs.type.CLUB`, `orgs.type.FEDERATION`, `dashboard.welcome` = "Welcome, {name}". `sn`/`nd` start with a subset so the fallback gets tested. Native-speaker translations are a content task. *(Flag to user.)*

- [ ] **Step 1: Failing tests:** `t('dashboard.welcome',{name:'Rudo'})` → `'Welcome, Rudo'`. An `sn` key missing in sn returns the `en` value. `t('nope.key')` returns `'nope.key'` and warns exactly once across two calls.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(i18n): translator with en fallback`.

### Task 4: `packages/db` — schema, seed, tenant-scoped client

**Files:** Create `packages/db/{package.json,tsconfig.json}`, `prisma/schema.prisma`, `prisma/seed.ts`, `src/index.ts`, `test/tenant.test.ts`

**Schema (models and key fields; ids are `cuid()`, all have `createdAt`/`updatedAt`):**
- `Country { code String @id (ISO-2), name, currencies String[], defaultCurrency, locales String[], timezone, phonePrefix, featureFlags Json }`
- `Organisation { id, type OrgType, name, slug @unique, countryCode → Country, parentId → Organisation? (club→league→federation), logoUrl?, primaryColor?, defaultLocale }`
- `User { id, email @unique (stored lowercased+trimmed), passwordHash, displayName, locale, phone?, countryCode? }`
- `Membership { id, userId, organisationId, role Role, @@unique([userId, organisationId, role]) }`
- `Invitation { id, organisationId, email, role, tokenHash @unique, expiresAt, acceptedAt? }`
- `RefreshToken { id, userId, familyId, tokenHash @unique, expiresAt, revokedAt?, replacedById? }`
- `AuditLog { id, organisationId?, actorUserId?, action, entity, entityId, data Json, createdAt }`
- Enums `OrgType`, `Role` per Global Constraints.

**Interfaces (Produces):**
- `export const prisma: PrismaClient`
- `export function tenantPrisma(organisationId: string)`: a Prisma client `$extends` that, for models in `TENANT_MODELS = ['Membership','Invitation','AuditLog']` (later phases add their models), injects `where.organisationId` on find/update/delete/count and sets `data.organisationId` on create. Every tenant-owned model added in later phases **must** be appended to `TENANT_MODELS`.
- Seed: `ZW` country per Global Constraints (idempotent upsert).

- [ ] **Step 1: Failing test** (against `DATABASE_URL_TEST`): create orgs A and B with a membership in each. `tenantPrisma(A).membership.findMany()` returns only A's rows. `tenantPrisma(A).membership.update({where:{id: bMembershipId}, …})` throws `NotFound` (P2025).
- [ ] **Step 2:** `pnpm --filter @ss/db exec prisma migrate dev --name init` then test → FAIL (extension missing).
- [ ] **Step 3:** Implement `tenantPrisma` and the seed. Add the `"prisma": {"seed": "tsx prisma/seed.ts"}` script.
- [ ] **Step 4:** `pnpm --filter @ss/db test` → PASS. `pnpm --filter @ss/db exec prisma db seed` twice → no error, 1 country row.
- [ ] **Step 5:** Commit `feat(db): core schema, ZW seed, tenant-scoped client`.

### Task 5: `apps/api` scaffold — config, health, Prisma wiring

**Files:** Create `apps/api/{package.json,tsconfig.json,nest-cli.json,jest-e2e.json}`, `src/main.ts`, `src/app.module.ts`, `src/config.ts`, `src/prisma.service.ts`, `src/health/health.controller.ts`, `test/setup.ts`, `test/health.e2e-spec.ts`

**Interfaces (Produces):**
- `loadConfig(env = process.env): AppConfig`. It's a Zod-validated object with all `.env.example` keys used by the API and throws with the list of missing keys. Port is `4000`.
- `GET /health` → `200 {status:'ok', db:'ok'|'down', redis:'ok'|'down'}`
- Global `ValidationPipe` (whitelist, forbidNonWhitelisted). CORS is limited to `WEB_ORIGIN`. All routes are prefixed `/v1` except `/health`.
- `test/setup.ts`: `prisma migrate reset --force --skip-seed` on `DATABASE_URL_TEST`, then seed, once per run (Jest `globalSetup`).

- [ ] **Step 1:** Failing e2e: `GET /health` → 200 with `db:'ok'`. A `loadConfig({})` unit test throws listing `DATABASE_URL`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `pnpm --filter @ss/api test:e2e` → PASS.
- [ ] **Step 5:** Commit `feat(api): nest scaffold, config validation, health`.

### Task 6: Authentication

**Files:** Create `apps/api/src/auth/{auth.module,auth.controller,auth.service,tokens.service,jwt.guard,current-user.decorator}.ts`, `test/auth.e2e-spec.ts`

**Interfaces (Produces):**
- `POST /v1/auth/register {email, password (min 10), displayName, locale?}` → `201 {user, accessToken, refreshToken}`. Responds 409 if the email exists after normalising.
- `POST /v1/auth/login {email, password}` → `200 {user, accessToken, refreshToken}`. Returns 401 with the generic message `auth.invalidCredentials` for an unknown email or a wrong password.
- `POST /v1/auth/refresh {refreshToken}` → `200 {accessToken, refreshToken}`. Rotates the token. Reusing a revoked token revokes the whole family and returns 401.
- `POST /v1/auth/logout {refreshToken}` → `204`
- `GET /v1/me` → `{id,email,displayName,locale,memberships:[{organisationId,role}]}`
- `JwtGuard` (Bearer access token, 15 min, payload `{sub}`). `@CurrentUser()` gives `{id}`. Refresh tokens are 30 days, opaque random 32 bytes, stored as sha256.
- Passwords are hashed with argon2id.

- [ ] **Step 1: Failing e2e tests:** register → 201; register `" Taka@Example.com "` after `taka@example.com` → 409; login with mixed case works; wrong password → 401; `/v1/me` without a token → 401; refresh rotates (the old token reused → 401, and the new token is now also 401 because the family is revoked); logout then refresh → 401.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(api): email/password auth with rotating refresh tokens`.

### Task 7: Organisations, roles and tenancy enforcement

**Files:** Create `apps/api/src/orgs/{orgs.module,orgs.controller,orgs.service,org-access.guard,roles.decorator,slug.ts}.ts`, `test/orgs.e2e-spec.ts`, `test/tenancy.e2e-spec.ts`

**Interfaces:**
- Consumes: `JwtGuard`, `@CurrentUser()` (Task 6), `tenantPrisma` (Task 4).
- Produces:
  - `POST /v1/orgs {type, name, slug, countryCode, parentId?}` → 201. The creator becomes `OWNER`. `countryCode` must exist. Validates `parentId` type (a CLUB's parent must be a LEAGUE or FEDERATION; a LEAGUE's parent must be a FEDERATION; a FEDERATION has no parent). Slug rules come from Review Focus #4.
  - `GET /v1/orgs` → orgs the user is a member of.
  - `GET /v1/orgs/:orgId` → the org. 404 if the user isn't a member.
  - `POST /v1/orgs/:orgId/invitations {email, role}` → 201. Requires `OWNER|LEAGUE_ADMIN|CLUB_ADMIN`. Sends an email through SMTP (Mailpit locally) with the token link `${WEB_ORIGIN}/invite/{token}`.
  - `POST /v1/invitations/:token/accept` → 200. Creates the membership for the logged-in user. 410 if expired (7 days) or already used.
  - `@Roles(...roles)` decorator + `OrgAccessGuard`. It reads `:orgId`, loads the membership, returns **404** if there's none and 403 if the role isn't allowed, then attaches `req.org` and `req.db = tenantPrisma(orgId)`. Every org-scoped controller in later phases must use this guard and `req.db`.
  - Every mutating org endpoint writes an `AuditLog` row.
- `validateSlug(slug: string): 'ok' | 'invalid' | 'reserved'` in `slug.ts`.

- [ ] **Step 1: Failing tests:** create a LEAGUE then a CLUB with the league as parent → 201; a CLUB with a CLUB parent → 400; slug `admin` → 400; a duplicate slug → 409; user B GET org A → 404; a `SCORER` member inviting → 403; invite → accept → the member appears in `/v1/me` memberships; accepting twice → 410; an audit row exists for create and invite.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(api): organisations, invitations, RBAC and tenant guard`.

### Task 8: `packages/sdk` + `apps/web` auth and dashboard

**Files:** Create `packages/sdk/src/{index,types}.ts`. Create `apps/web` (Next.js 15, App Router, Tailwind): `middleware.ts`, `app/[locale]/layout.tsx`, `app/[locale]/(auth)/login/page.tsx`, `app/[locale]/(auth)/register/page.tsx`, `app/[locale]/dashboard/page.tsx`, `app/[locale]/orgs/new/page.tsx`, `lib/api.ts`, `lib/session.ts`, `playwright.config.ts`, `e2e/auth.spec.ts`

**Interfaces:**
- Consumes: the API endpoints from Tasks 6–7 and `createTranslator` (Task 3).
- Produces: `createApiClient({ baseUrl, getAccessToken, onRefresh }): { auth: {register, login, refresh, logout, me}, orgs: {list, get, create, invite, acceptInvite} }`, with types mirroring the API responses. It retries once after a 401 using refresh.
- Web stores tokens in **httpOnly cookies** set by Next.js route handlers (`app/api/session/*`). Tokens never go in localStorage.
- Locale middleware: `/` → `/en`. Paths are prefixed by `en|sn|nd`.

- [ ] **Step 1: Failing Playwright test** (`e2e/auth.spec.ts`): register → land on `/en/dashboard` showing "Welcome, {name}" → create a LEAGUE "Harare Premier" with slug `harare-premier` → it appears in the org list → log out → log in again → the org is still listed. `/sn/login` renders the Shona string where it exists and English otherwise.
- [ ] **Step 2:** Run with api + web dev servers → FAIL. **Step 3:** Implement (minimal, unstyled-but-clean Tailwind forms). **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): auth pages, dashboard, org creation via sdk`.

### Task 9: Continuous integration

**Files:** Create `.github/workflows/ci.yml`

**Interfaces:** On push/PR: Node 24, corepack pnpm, `services: postgres:16, redis:7`, then `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm --filter @ss/db exec prisma migrate deploy`, `pnpm test`, `pnpm --filter @ss/api test:e2e`, and Playwright (`apps/web`) with the API started in the background.

- [ ] **Step 1:** Run the same command sequence locally from a clean `docker compose down -v && up -d`. Expected: all green.
- [ ] **Step 2:** Commit `ci: lint, typecheck, unit, e2e`. (Push only when the user creates a remote and asks.)

---

## Done when
- `docker compose up -d && pnpm dev` serves web at :3000 and the API at :4000. The Task 8 Playwright journey passes. All unit and e2e suites pass, including the five Review Focus cases.
- Next phase: write the Phase 2 plan (core sports data + `SportDefinition` engine), built on `tenantPrisma`, `OrgAccessGuard`, `Money` and `createTranslator`.
