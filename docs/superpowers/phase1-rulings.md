# Phase 1 — rulings and deferred minors

Decisions taken during Phase 1 execution (2026-12-21) and minors deferred to later phases. Triage the deferred list when planning Phase 2.

## Rulings
- Ruling: T1 extends existing .gitignore and skips git init — repo already exists — none.
- Ruling: T1 writes docker-compose but defers `docker compose up` verification until Docker Desktop is installed; must be verified before T4 — no DB-dependent task runs without it — T4 blocked if user hasn't installed Docker.
- Ruling: formatInZone uses 24h clock (hourCycle 'h23') so the '15:00' assertion is deterministic — matches plan test — cosmetic only.
- Ruling: i18n locale JSON lives in packages/i18n/src/locales (not locales/) so tsc emits it — keeps package entry-only consumption — none.
- Ruling (user-approved): local services via Homebrew, not Docker — Docker not installed; user chose Homebrew. Postgres 16 on port 5433 (existing EDB PostgreSQL 18 owns 5432, untouched). DBs sportsscore + sportsscore_test, role sportsscore/sportsscore. Redis 6379, Mailpit 1025/8025 running. MinIO not installed (unused in Phase 1). Commit 0c? see git log "chore: Homebrew local setup".
- Ruling: I1 block all nested relation writes except to-one connect; I2 allow include/select one level, reject to-many relation filters in where — keeps isolation enforceable in one place — costs some query ergonomics later (handlers join via separate queries).
- Ruling: concurrent refresh with same token → loser treated as reuse, family revoked (winner logged out too) — strict reuse detection is the standard safe behaviour; web sdk (T8) must single-flight refresh — costs occasional re-login if a client races.
- Ruling: Playwright runs against dev DB sportsscore (migrate+seed, never reset, unique data) — keeps test DB exclusive to api e2e — costs accumulating dev test rows.
- Task 8: review Needs fixes (head 2880121) — I1 30s refresh memo replay window survives logout; I2 logout button navigates on failure. Ruling: memo window 5s + logout revokes family at API — covers concurrent nav only — residual ≤15m AT validity accepted. Fix round 1 dispatched with minors (i18n title, drop unused refresh route, server-only, sdk body-read errors, network vs logout, form consistency, e2e additions).
- Ruling: fix I1 fully (web accept page) rather than dropping the link — plan goal "invite members with roles" needs it — costs one more page in Phase 1.

## Deferred minors
- Task 4: minor (deferred): seed test toHaveLength(1) on all countries breaks when more countries seeded.
- Task 5: minor (deferred): @ss/core/@ss/i18n unused deps in api; turbo/package.json reformat noise.
- Task 6: minor (deferred): precompute dummy hash onModuleInit; displayName trimmed only on validation instance (store trimmed); P2002 map by meta.target; add iss/aud later; pin winner-revoked in concurrent refresh test; AppModule global:true → CoreModule later.
- Task 7: minor (deferred): MAIL_FROM display name; source-scan regex only catches named imports.
- Task 8: minor (deferred): revokeRefreshToken doesn't walk rotation chains within 5s; logout route returns 200 even if API revoke fails; session.ts comment stale; next dev embeds ss_at (dev only — keep dev server on localhost).
- Task 9: minor (deferred): CI Playwright html reporter for artifact; mailpit healthcheck.
- Final: minor (deferred): sdk 4xx non-key → errors.validation even for 403/404; I18N_KEY regex excludes digits/underscores; invite token in login `next` query (add Referrer-Policy/noindex); 502 orgs.inviteEmailFailed masked as errors.unknown; parent rules duplicated web/API; sn/nd invite strings fall back to en.
