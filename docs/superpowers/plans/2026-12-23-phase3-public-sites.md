# Public Sites, Widgets, Calendars and Public API (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A league or club publishes its own branded website at `{slug}.<site domain>` where anyone can see fixtures, results, tables, teams, match pages and news, subscribe to a calendar, and embed widgets elsewhere. The same data is available through a documented read-only public API.

**Architecture:**
- **Public API:** new unauthenticated, read-only routes under `/v1/public/sites/:slug/...`. One guard resolves the slug to a *published* organisation and hands services a tenant-scoped client. Every response is built from an explicit list of public fields.
- **Public sites:** the existing Next.js app serves them. Middleware maps the request host to an organisation and rewrites to `app/site/[slug]/...` or `app/embed/[slug]/...`. These pages call only the public API, never the session API.
- **Admin:** site settings, logos and news are ordinary org-scoped routes and workspace pages.
- **Worker:** a periodic sweep repairs missing or outdated tables, so a public table never depends on an admin opening it.

**Tech Stack:** as Phase 2 (Node 24, TypeScript 5 strict, NestJS 10, Prisma 5, PostgreSQL 16 on 5433, Redis 7, BullMQ 5, Next.js 15, Vitest, Jest + Supertest, Playwright), plus `sharp` for images in the API.

**Spec:** `docs/superpowers/specs/2026-12-21-sports-saas-design.md`, "Delivery phases → 3. Public sites and widgets", plus "Web: public tenant site" and the iCal, widgets and REST API line of the admin scope. Also binding: `docs/architecture/tenancy.md` and `docs/superpowers/phase2-rulings.md`.

## Decisions for the user to confirm
These are builder's calls. Changing one before the build is cheap.
1. **Sites start unpublished.** Nothing is public until an admin publishes, and unpublishing takes it offline again.
2. **Player names are off by default.** An admin can turn them on for the organisation. Even then, a player is never named if they are under 18, are individually hidden, or have no date of birth and are in any age-group team. Dates of birth, gender and photos are never public.
3. **News is included** (short plain-text posts). The spec lists it for the public site but no phase claims it. It is Task 7 plus small parts of Tasks 8 to 10, so it is easy to drop.
4. **The public API needs no key.** It is rate limited and read-only. Paid API access waits for billing (Phase 5) and data tiers (Phase 7).
5. **Deferred:**
   - Custom domains: they need a hosting provider to issue certificates.
   - Player profile pages and leaderboards: nothing records player stats until the Phase 4 mobile scorer.
   - Sponsors (Phase 5) and shop (Phase 6).
   - Results matrix and team comparison.
   - Language switcher on public sites: sites use the organisation's default language.
6. **Uploaded images are stored on the API server's disk** behind a `MediaStore` interface. The spec asks for S3-compatible storage, but no hosting is chosen and MinIO, the local S3 server, is discontinued. An S3 store must be added before production runs more than one API server.

## Global Constraints
- Phase 1 and 2 constraints still hold: strict TS with no `any` in exported signatures, UTC storage, every user-facing string through i18n (`en` required; `sn` and `nd` fall back), and secrets only from env.
- **Tenancy:** new tenant models carry `organisationId`, are listed in `TENANT_MODELS`, and declare `@@unique([organisationId, id])`. New `/v1/orgs/:orgId/...` routes use `OrgAccessGuard` and join the `routes` table in `apps/api/test/tenancy.e2e-spec.ts`. Public handlers use only the scoped client set by `PublicSiteGuard`.
- **Public views are allowlists.** Never spread a row or reuse an admin view. These never appear in any public response: date of birth, gender of players, `photoUrl`, user data, adjustment reasons, audit data, archived competitions and their contents, draft news, `createdAt`/`updatedAt`, or a name that `isPubliclyNamed` rejects.
- **One 404:** unknown slug, reserved slug and unpublished site all give the same 404 `sites.notFound`. A row that is hidden, foreign or missing gives its area's `notFound` key.
- **Error keys** match `^[a-z]+(\.[A-Za-z]+)+$` and exist in `en.json`. New areas: `sites`, `media`, `news`, `rate`.
- **Admin edits** (settings, logos, news, hiding a player) require `ADMIN_ROLES`; any member may read settings and news. Each write is audited.
- **No tenant HTML or scripts.** All tenant text is rendered as text. Colours must match `^#[0-9a-f]{6}$` before reaching a style. Links must be `https://`.
- **Caching:** public GETs send `Cache-Control: public, max-age=<PUBLIC_CACHE_SECONDS>`. Default 30; tests use 1. Errors send `no-store`. Uploaded images are the exception: their keys never change content, so they are cached for a year (Task 3).
- **Low bandwidth:** public pages work without JavaScript, except the countdown. `next build` must report at most 130 kB First Load JS for every `/site` and `/embed` route. At 360 px wide the page itself never scrolls sideways; wide tables scroll in their own container.
- **New environment variables,** each added to `.env.example`, `globalEnv` in `turbo.json` and `docs/local-setup.md`:

| Variable | Used by | Default / example |
|---|---|---|
| `SITE_DOMAIN` | web | `localhost:3000` (e2e `localhost:3100`) |
| `PUBLIC_CACHE_SECONDS` | api, web | 30 |
| `PUBLIC_RATE_LIMIT` | api | 120 requests per minute per client |
| `INTERNAL_API_TOKEN` | api, web | optional, min 32 chars; dev value in `.env.example`. Unset means no client is exempt from the limit |
| `TRUST_PROXY` | api | 0 (number of proxies in front) |
| `MEDIA_DIR` | api | `.data/media` under the repo root (git-ignored) |
| `STANDINGS_SWEEP_SECONDS` | worker | 300 |

- **Existing setups keep starting:** every new variable has a default or is optional, so an old `.env` still works.
- **Test safety:** API and worker tests use `sportsscore_test`; Playwright uses the dev DB with unique data and never resets it. Never use port 4000 or flush Redis.
- **Local hosts:** Chromium resolves `*.localhost` by itself, Node on macOS does not. Non-browser test requests go to `http://127.0.0.1:3100` with a `Host` header.

## Review Focus
1. **Children's names:** every public route, the calendar and every widget are swept for names, dates of birth and other private values that must not appear. (Tasks 4 to 7 and 11 extend one sweep.)
2. **Unpublishing or archiving:** the site, embeds, calendar and API all stop serving within `PUBLIC_CACHE_SECONDS`, and an organisation's draft or archived data is never reachable by guessing an id. (Tasks 4, 5, 12)
3. **Host tricks:** upper case, a trailing dot, a port, `a.b.<domain>`, reserved words and a direct request for `/site/<slug>` on the main host never show a site in the wrong place, and never expose the dashboard on a site host. (Task 9)
4. **Hostile content:** a team called `</script><script>alert(1)</script>`, a name with commas, semicolons and newlines in a calendar, and an SVG or disguised file uploaded as a logo are all harmless. (Tasks 3, 6, 10)
5. **Ordinary empty states:** a site with no seasons, a division with no table yet, a season that has ended, a match with no venue, and a match whose kickoff passed without a result all read sensibly. (Tasks 5, 9, 10)

**Branch:** `phase3-public-sites`, cut from `phase2-core-data`. Its pull request is stacked on Phase 2's until that is merged.

---

## File Structure
```
packages/core/src/slug.ts            RESERVED_SLUGS, validateSlug, normaliseSlug (moved from the API)
packages/core/src/ical.ts            buildCalendar
packages/core/src/colour.ts          isHexColour, textOn
packages/jobs/src/index.ts           + standingsJobOptions
packages/db/prisma/schema.prisma     + SiteSettings, NewsPost, Player.hiddenFromPublic, Team.logoUrl
apps/worker/src/sweep.ts             sweepStaleStandings, startSweep
apps/api/src/sites/                  site settings and news (org-scoped): controller, services, dto
apps/api/src/media/                  media-store.ts (interface + DiskMediaStore), images.ts, media.controller.ts
apps/api/src/public/                 public-site.guard.ts, rate-limit.guard.ts, cache.interceptor.ts, visibility.ts,
                                     public-sites / -matches / -teams / -news / -calendar services, controllers, views.ts
apps/api/test/public.e2e-spec.ts     public routes; public-sweep.e2e-spec.ts: the privacy sweep
packages/sdk/src/public.ts           createPublicClient and Public* types
apps/web/lib/hosts.ts                parseHost
apps/web/lib/public-api.ts           siteApi(slug)
apps/web/app/[locale]/orgs/[orgId]/site/   settings, news, widgets pages
apps/web/app/site/[slug]/            public site (own root layout)
apps/web/app/embed/[slug]/           widgets (own root layout)
apps/web/public/embed.js             auto-height helper for host pages
apps/web/e2e/{site,embed}.spec.ts
docs/public-api.md
```

---

### Task 1: Sweep for missing or outdated tables

**Files:**
- Create: `apps/worker/src/sweep.ts`; Test: `apps/worker/test/sweep.test.ts`
- Modify: `packages/jobs/src/index.ts`, `apps/api/src/matches/standings-queue.service.ts`, `apps/worker/src/{config,main}.ts`

**Interfaces (Produces):**
- `@ss/jobs`: `standingsJobOptions(job: StandingsJob): { jobId: string; removeOnComplete: true; removeOnFail: true; attempts: 3; backoff: { type: 'exponential'; delay: 1000 } }`, used by both the API and the sweep.
- `sweepStaleStandings(prisma: PrismaClient, enqueue: (job: StandingsJob) => Promise<void>, pageSize = 500): Promise<number>` returns how many were queued.
- `startSweep(run: () => Promise<number>, everyMs: number, log: (line: string) => void): { stop(): Promise<void> }` runs once at start, then on the interval. It never overlaps itself, and `stop` waits for a running sweep.

- [ ] **Step 1: Failing tests.** Seed four divisions: no snapshot at version 0; snapshot 1 behind version 3; snapshot equal to version 3; no snapshot at version 2.
  - `queues exactly the divisions whose table is missing or behind`: jobs are the first, second and fourth, with their current versions. The test database holds other rows, so assert on the seeded divisions only, and that the return value equals the number of enqueue calls
  - `pages through more divisions than one page`: with `pageSize` 2 all three are queued once
  - `queueing the same version twice makes one job`: against real Redis, two sweeps leave 3 jobs
  - `one failing enqueue does not stop the rest`
  - `startSweep never overlaps and stop waits`: a slow run with fake timers
- [ ] **Step 2: Run** `pnpm --filter @ss/worker test`. Expected: FAIL, `sweep` not found.
- [ ] **Step 3: Implement.** Page by `Division.id`, joining the snapshot and comparing `sourceVersion < resultsVersion`. This is trusted cross-tenant system work and says so in a comment. Wire into `main.ts` with a `Queue` on the worker's connection; shutdown stops the sweep before closing the worker.
- [ ] **Step 4: Run** `pnpm --filter @ss/worker test && pnpm --filter @ss/api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(worker): repair missing or outdated tables on a schedule`

---

### Task 2: Site settings, and slugs that are safe as web addresses

**Files:**
- Modify: `packages/db/prisma/schema.prisma` (one migration `phase3_public_sites`), `packages/db/src/index.ts`, `docs/architecture/tenancy.md` (model list)
- Create: `packages/core/src/{slug,colour}.ts`, `apps/api/src/sites/{sites.module,site-settings.controller,site-settings.service,dto}.ts`; delete `apps/api/src/orgs/slug.ts` (move its spec to core)
- Modify: `apps/api/src/club/{players,teams}.service.ts` and `dto.ts`, `packages/sdk/src/{types,client}.ts`
- Test: `packages/core/test/{slug,colour}.test.ts`, `apps/api/test/sites.e2e-spec.ts`, `tenancy.e2e-spec.ts`

**Interfaces (Produces):**
- Models:
  - `SiteSettings`: `organisationId` (unique), `publishedAt DateTime?`, `showPlayers Boolean @default(false)`, `tagline`, `about`, `contactEmail`, `contactPhone`, `facebookUrl`, `instagramUrl`, `xUrl`, `youtubeUrl` (all optional strings)
  - `NewsPost`: `slug`, `title`, `body`, `publishedAt DateTime?`, with `@@unique([organisationId, slug])` and `@@index([organisationId, publishedAt])`
  - `Player.hiddenFromPublic Boolean @default(false)`; `Team.logoUrl String?`
- `GET /v1/orgs/:orgId/site` → `SiteSettingsView = { published: boolean; showPlayers: boolean; primaryColor: string | null; logoUrl: string | null; tagline; about; contactEmail; contactPhone; facebookUrl; instagramUrl; xUrl; youtubeUrl }`. An org with no row gets the defaults.
- `PATCH /v1/orgs/:orgId/site` takes any subset except `logoUrl`; `null` clears a text field. Limits: tagline 160, about 4000 (line breaks allowed), phone 40, links 300.
- `PlayerView` and `UpdatePlayerInput` gain `hiddenFromPublic: boolean`; `TeamView` gains `logoUrl: string | null`.
- SDK: `api.site.get(orgId)`, `api.site.update(orgId, input)`.
- `@ss/core`: `validateSlug`, `normaliseSlug`, `RESERVED_SLUGS`; `isHexColour(v: string): boolean`; `textOn(hex: string): '#000000' | '#ffffff'`, whichever has the higher WCAG contrast.

- [ ] **Step 1: Failing core tests.**
  - `validateSlug` returns `reserved` for `www api admin app static mail smtp ftp cdn media assets embed docs help support status blog dev staging test demo login auth account billing pay mobile sportsscore`
  - it returns `invalid` for `xn--abc` and any slug with `--` at positions 3 and 4, and `ok` for `harare-league`
  - `textOn('#ffff00')` → `#000000`; `textOn('#0b3d91')` → `#ffffff`; `isHexColour` rejects `red`, `#fff`, `#12345g` and `#123456;x`
- [ ] **Step 2: Failing API tests.**
  - `defaults before anything is saved`: `published` false, `showPlayers` false
  - `publishing and unpublishing are audited` as `site.publish` and `site.unpublish`; publishing twice keeps the first `publishedAt`
  - `rejects a colour, link or email that is not safe`: `red`, `http://x.com`, `javascript:alert(1)`, `not-an-email` → 400
  - `a scorer can read but not change`: 200, then 403
  - `hiding a player round-trips`; both site routes added to the tenancy table
- [ ] **Step 3: Run** `pnpm --filter @ss/core test` and `pnpm --filter @ss/api test:e2e -- sites tenancy`. Expected: FAIL.
- [ ] **Step 4: Implement.** `primaryColor` stays on `Organisation`; the PATCH writes both rows in one transaction. Colours are stored lower case. Existing organisations with a newly reserved slug keep working in the dashboard but get no site.
- [ ] **Step 5: Run** the same commands plus `pnpm --filter @ss/db test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: site settings and address-safe slugs`

---

### Task 3: Logo and crest uploads

**Files:**
- Create: `apps/api/src/media/{media.module,media-store,images,media.controller,logos.controller}.ts`; Test: `apps/api/src/media/images.spec.ts`, `apps/api/test/media.e2e-spec.ts`
- Create: `apps/web/app/media/[key]/route.ts`
- Modify: `apps/api/src/config.ts`, `packages/sdk/src/client.ts`, `.gitignore`

**Interfaces (Produces):**
- `interface MediaStore { put(key: string, bytes: Buffer): Promise<void>; get(key: string): Promise<Buffer | null>; delete(key: string): Promise<void> }`, provided as `MEDIA_STORE`; `DiskMediaStore(dir)` writes to a temporary file, then renames.
- `processLogo(input: Buffer): Promise<Buffer>` → WebP, at most 512×512, aspect ratio kept, transparency kept, metadata removed.
- `PUT` and `DELETE /v1/orgs/:orgId/site/logo` and `/v1/orgs/:orgId/teams/:teamId/logo`. The PUT body is the raw image (`image/png`, `image/jpeg`, `image/webp`; max 2 MB). Both return `{ logoUrl: string | null }`.
- Keys are `<uuid>.webp` and `logoUrl` is `/media/<key>`. `GET /v1/public/media/:key` serves the bytes with `Content-Type: image/webp`, `X-Content-Type-Options: nosniff` and `Cache-Control: public, max-age=31536000, immutable`. The web route `/media/[key]` passes it through on every host.
- SDK: `api.site.setLogo(orgId, bytes: Uint8Array, contentType: string)`, `removeLogo`, `api.teams.setLogo`, `api.teams.removeLogo`.

- [ ] **Step 1: Failing tests.**
  - `shrinks a 2000×1000 PNG to 512×256 WebP` and `drops EXIF`
  - `refuses what is not a PNG, JPEG or WebP inside`: an SVG and a text file labelled `image/png`, and a truncated PNG → 400 `media.invalidImage`
  - `refuses more than 2 MB` → 413 `media.tooLarge`; `refuses a decompression bomb`: a small file declaring 30000×30000 → 400
  - `replacing a logo deletes the old file`; `removing clears logoUrl`
  - `a key that is not a uuid.webp is 404`, including `..%2f..%2f.env`
  - `a failed save leaves the old logo in place`; the four write routes added to the tenancy table; team manager → 403
- [ ] **Step 2: Run** `pnpm --filter @ss/api test && pnpm --filter @ss/api test:e2e -- media tenancy`. Expected: FAIL.
- [ ] **Step 3: Implement** with `sharp` (`limitInputPixels: 25_000_000`), checking the decoded format rather than the header. Read the raw body with `express.raw` on these routes only. Order: store new file, update the row, then delete the old file (a failed delete is logged, not raised).
- [ ] **Step 4: Run** the same commands. Expected: PASS.
- [ ] **Step 5: Commit** `feat: upload organisation logos and team crests`

---

### Task 4: Public API foundation

**Files:**
- Create: `apps/api/src/public/{public.module,public-site.guard,rate-limit.guard,cache.interceptor,public-sites.controller,public-sites.service,views}.ts`
- Create: `packages/sdk/src/public.ts`; Test: `packages/sdk/test/public.test.ts`
- Modify: `apps/api/src/{app,config}.ts`
- Test: `apps/api/src/public/rate-limit.guard.spec.ts`, `apps/api/test/public.e2e-spec.ts`, `apps/api/test/public-sweep.e2e-spec.ts`

**Interfaces (Produces):**
- `PublicSiteGuard` sets `req.site: PublicSiteCtx = { db: TenantPrismaClient; orgId: string; slug: string; timezone: string; showPlayers: boolean }`, read with `@Site()`.
- `GET /v1/public/sites/:slug` → `PublicSite = { slug; name; type; logoUrl; primaryColor; timezone; defaultLocale; showPlayers; tagline; about; contactEmail; contactPhone; links: { facebook; instagram; x; youtube } }`
- `GET /v1/public/sites/:slug/competitions` → `PublicCompetition[] = { id; name; sport; seasons: { id; name; startsOn; endsOn; current: boolean; divisions: { id; name }[] }[] }[]`. Archived competitions are left out. Competitions are ordered by name, seasons by `startsOn` newest first.
- `currentSeason(seasons, today: string)`: the season whose dates contain today in the org's timezone; else the next to start; else the last to end. Exactly one season per competition is `current`.
- SDK: `createPublicClient({ baseUrl, fetch?, headers? })` → `client.site(slug)` with `.get()` and `.competitions()`. Later tasks add to it. It never sends credentials.
- Rate limit: `PUBLIC_RATE_LIMIT` per minute per client in Redis (`<QUEUE_PREFIX>:rl:<client>:<minute>`, expiring), then 429 `rate.limited` with `Retry-After`. IPv6 clients are counted per /64. A request whose `x-internal-token` equals `INTERNAL_API_TOKEN` (constant-time comparison) is not counted. If Redis is down, requests are allowed.
- The rate limit also covers `GET /v1/public/media/:key` (Task 3), which keeps its own cache header.
- CORS: `/v1/public/*` answers `Access-Control-Allow-Origin: *` without credentials; every other route keeps `WEB_ORIGIN` only.

- [ ] **Step 1: Failing tests** in `public.e2e-spec.ts`:
  - `an unknown, reserved or unpublished slug gives the same 404`: bodies are deep-equal and `Cache-Control` is `no-store`
  - `publishing makes the site readable without a token, unpublishing hides it`
  - `archived competitions are absent`; `marks the current season` for a date inside, before and after all seasons, and at 23:30 UTC on the last day in Africa/Harare
  - `limits one client and tells it when to retry`; `the web server's token is not limited`; `a wrong token is limited`; `a forged X-Forwarded-For does not reset the limit` with `TRUST_PROXY=0`; `keeps answering when Redis is down`
  - `any website may read public data, but not the rest of the API`
  - `only GET exists under /v1/public`: enumerate the router
  - `every route outside public, auth, health, sports and media needs a token`: enumerate the router
- [ ] **Step 2: The privacy sweep** in `public-sweep.e2e-spec.ts`. Seed one published org through the API with sentinel values: a player DOB, a hidden player's name, an under-18's name, an adjustment reason, a draft news title, an archived competition's name, a member's email and a second org's team name. Seed the draft post with Prisma, since the news API arrives in Task 7. `PUBLIC_ROUTES` lists every public route with real ids. Assert each returns 200 and contains no sentinel, and that the list equals the router's public routes, so a route cannot be forgotten.
- [ ] **Step 3: Run** `pnpm --filter @ss/api test:e2e -- public`. Expected: FAIL.
- [ ] **Step 4: Implement.** The guard reads `Organisation` by slug with its `siteSettings` (allowed: `Organisation` is not a tenant model) and then uses only `prisma.forOrg(orgId)`.
- [ ] **Step 5: Run** `pnpm --filter @ss/api test && pnpm --filter @ss/api test:e2e && pnpm --filter @ss/sdk test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): public read-only site API`

---

### Task 5: Public fixtures, tables, teams and matches

**Files:**
- Create: `apps/api/src/public/{visibility,public-matches.service,public-teams.service,public-matches.controller,public-teams.controller}.ts`; Test: `apps/api/src/public/visibility.spec.ts`
- Modify: `apps/api/src/public/views.ts`, `packages/sdk/src/public.ts`, both public e2e specs

**Interfaces:**
- Consumes: `PublicSiteCtx`, `@Site()` (Task 4).
- Produces (paths under `/v1/public/sites/:slug`):
  - `isPubliclyNamed(p: { dateOfBirth: Date | null; hiddenFromPublic: boolean }, ctx: { showPlayers: boolean; inAgeGroupTeam: boolean; today: string }): boolean`. `inAgeGroupTeam` is true when the player has any squad membership in, lineup entry for or match event for a team with a non-empty `ageGroup`.
  - `PublicPlayer = { id: string; name: string }`, where the name is `displayName` or first plus last name.
  - `PublicTeamRef = { id; name; gender; ageGroup: string | null; logoUrl: string | null }`
  - `PublicFixture = { id; divisionId; divisionName; competitionName; sport; round; home: PublicTeamRef; away: PublicTeamRef; venue: { name; address; latitude; longitude } | null; kickoffAt; status; homeResult; awayResult }`
  - `GET /fixtures?view=upcoming|results|all&divisionId&teamId&cursor&limit` → `Page<PublicFixture>`; limit 1 to 100, default 20
    - `upcoming`: every status except `COMPLETED`, so a cancelled match is seen and not just missing, with kickoff from the start of today (org timezone), oldest first
    - `results`: `COMPLETED`, newest first
    - `all` (the default): every status, oldest first
  - `GET /divisions/:id/standings` → `{ division: { id; name; seasonName; competitionName; sport }; columns: { key; labelKey; format }[]; tables: StandingsTables | null; computedAt: string | null; teams: PublicTeamRef[]; adjustments: { teamId; column; delta }[] }`. It only reads; it never queues a job.
  - `GET /teams` → `(PublicTeamRef & { sport })[]`: teams entered in a competition that is not archived, by name
  - `GET /teams/:id` → `PublicTeam = PublicTeamRef & { sport; homeVenue: { name; address } | null; divisions: { id; name; competitionName; seasonName; current }[]; squad: { player: PublicPlayer; shirtNumber; position }[] | null }`. `squad` is for the current season, and is null when `showPlayers` is off.
  - `GET /fixtures/:id` → `PublicMatch = PublicFixture & { lineups: { home: PublicLineupEntry[]; away: PublicLineupEntry[] } | null; timeline: { type; labelKey; side; minute; player: PublicPlayer | null; secondaryPlayer: PublicPlayer | null }[]; pastMeetings: PublicFixture[] }`, with `PublicLineupEntry = { player: PublicPlayer | null; starter; shirtNumber; position }`
  - SDK: `.fixtures(query)`, `.fixture(id)`, `.standings(divisionId)`, `.teams()`, `.team(id)`

- [ ] **Step 1: Failing `visibility.spec.ts`** for today `2026-12-23`:

| showPlayers | hidden | date of birth | in an age-group team | named |
|---|---|---|---|---|
| off | no | 1990-01-01 | no | no |
| on | no | 1990-01-01 | yes | yes |
| on | yes | 1990-01-01 | no | no |
| on | no | 2008-12-23 (18 today) | no | yes |
| on | no | 2008-12-24 | no | no |
| on | no | unknown | no | yes |
| on | no | unknown | yes | no |

- [ ] **Step 2: Failing e2e tests:**
  - `upcoming keeps today's match after kickoff and drops yesterday's`; `results are newest first`; `pages without gaps when a match moves between pages`
  - `a fixture, team or division of an archived competition is 404`; `a foreign org's id is 404`
  - `a table shows its columns and point changes without the reason`; `a division with no table yet returns tables null`
  - `a child's goal shows in the timeline without a name`; `voided events are left out`; `the minute is clock time rounded down plus one`
  - `a hidden player is missing from the squad and unnamed in the lineup`
  - `past meetings are the last 5 completed matches between the two teams, either way round, before this kickoff`, never from an archived competition
  - Extend `PUBLIC_ROUTES` in the sweep with every route here
- [ ] **Step 3: Run** `pnpm --filter @ss/api test && pnpm --filter @ss/api test:e2e -- public`. Expected: FAIL.
- [ ] **Step 4: Implement.** Reach "not archived" through to-one filters (`division.season.competition.archivedAt: null`), which the scoped client allows. Load names for all players of a response in one query. Reuse the Phase 2 cursor by exporting `encodeCursor` and `decodeCursor`; `results` compares in the opposite direction.
- [ ] **Step 5: Run** the same commands and `pnpm --filter @ss/sdk test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): public fixtures, tables, teams and matches`

---

### Task 6: Calendar feeds

**Files:**
- Create: `packages/core/src/ical.ts`; Test: `packages/core/test/ical.test.ts`
- Create: `apps/api/src/public/{public-calendar.controller,public-calendar.service}.ts`; Modify: both public e2e specs

**Interfaces (Produces):**
- `buildCalendar(cal: { name: string; events: CalendarEvent[] }): string`, with `CalendarEvent = { uid: string; start: Date; end: Date; updatedAt: Date; summary: string; description?: string; location?: string; url?: string; status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED' }`
- `GET /v1/public/sites/:slug/calendar.ics?teamId=&divisionId=` → `text/calendar; charset=utf-8`: every fixture from 90 days ago onwards, at most 1000.
- UID is `fixture-<id>@sportsscore`. Length is `periods.count × periods.minutes` plus 30 minutes. Summary is `Home v Away`, or `Home 2–1 Away` once completed. Postponed is `TENTATIVE` with the summary prefixed by the translated "Postponed: ". Cancelled and abandoned are `CANCELLED`.

- [ ] **Step 1: Failing unit tests:** lines end in CRLF; `Smith, Jones; Co\nX` becomes `Smith\, Jones\; Co\nX`; a carriage return cannot start a new property; a long summary with `é` and emoji folds at 75 octets without splitting a character; times end in `Z`; the output is identical for the same input; no events still gives a valid `VCALENDAR` with `VERSION` and `PRODID`.
- [ ] **Step 2: Failing e2e tests:** `a team feed holds only its matches`; `moving a match keeps its UID and changes its time`; `an unknown team is 404`; `an unpublished site has no feed`; route added to the sweep.
- [ ] **Step 3: Run** `pnpm --filter @ss/core test && pnpm --filter @ss/api test:e2e -- public`. Expected: FAIL.
- [ ] **Step 4: Implement,** with `DTSTAMP` and `LAST-MODIFIED` from the fixture's `updatedAt`.
- [ ] **Step 5: Run** the same commands. Expected: PASS.
- [ ] **Step 6: Commit** `feat: calendar feeds for sites, teams and divisions`

---

### Task 7: News

**Files:**
- Create: `apps/api/src/sites/{news.controller,news.service}.ts`, `apps/api/src/public/{public-news.controller,public-news.service}.ts`; Test: `apps/api/test/news.e2e-spec.ts`
- Modify: `packages/sdk/src/{types,client,public}.ts`, tenancy table, sweep

**Interfaces (Produces):**
- `NewsPostView = { id; slug; title; body; publishedAt: string | null; createdAt; updatedAt }`
- `GET /v1/orgs/:orgId/news` (newest first), `POST` `{ title, body }`, `GET|PATCH|DELETE /:postId`. PATCH takes `{ title?, body?, published?: boolean }`. Title 1 to 160 characters; body 1 to 20000, line breaks allowed.
- The slug comes from the title at creation (accents removed, at most 80 characters, `-2`, `-3` on collision, `post` if nothing is left) and never changes.
- `GET /v1/public/sites/:slug/news?cursor&limit` → `Page<{ slug; title; excerpt; publishedAt }>`, with a 200-character excerpt cut at a word; `GET .../news/:postSlug` → `{ slug; title; body; publishedAt }`
- SDK: `api.news.{list,get,create,update,remove}`; public `.news(query)`, `.newsPost(slug)`

- [ ] **Step 1: Failing tests:** `a draft is invisible publicly, by list and by slug`; `publishing twice keeps the first date`; `unpublishing hides it`; `two posts with one title get different slugs, also when created at once`; `a title of only emoji works`; `a scorer can read but not write`; routes added to the tenancy table and the sweep.
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- news public tenancy`. Expected: FAIL.
- [ ] **Step 3: Implement.** On a slug collision (`P2002`) retry with the next suffix.
- [ ] **Step 4: Run** the same command and `pnpm --filter @ss/sdk test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): organisation news`

---

### Task 8: Admin pages for the site

**Files:**
- Create: `apps/web/app/[locale]/orgs/[orgId]/site/{page.tsx,actions.ts}`, `site/news/{page.tsx,new/page.tsx,[postId]/page.tsx}`, `apps/web/components/{SiteForm,LogoForm,NewsForm}.tsx`
- Modify: org `layout.tsx` (nav item "Website"), `components/{PlayerForm,TeamForm}.tsx`, `next.config.ts`, `en.json`
- Test: `apps/web/e2e/site-admin.spec.ts`

**Interfaces:**
- Consumes: `api.site`, `api.news`, `api.teams.setLogo` (Tasks 2, 3, 7), `FieldsForm`, `canManage`.
- Produces: a "Website" section with publish/unpublish, the site's address as a link, branding, player-name setting, contact details, links and news. `siteUrl(slug: string, path = '/'): string` in `apps/web/lib/env.ts`, using `SITE_DOMAIN` and the scheme of `WEB_ORIGIN`.

- [ ] **Step 1: Failing Playwright tests:**
  - `an admin brands and publishes the site`: upload a logo, set colour, tagline and contact, publish; the values survive a reload
  - `turning on player names explains who stays hidden`: the text says that under-18s, players you hide, and players without a date of birth in age-group teams are never named, and that the organisation needs the players' permission
  - `a refused colour keeps what was typed`; `an oversized logo shows a clear message`
  - `an admin hides one player`; `an admin sets a team crest`
  - `an admin writes, publishes, edits and deletes a post`, with a confirmation before deleting
  - `a scorer sees the settings and news read-only`
- [ ] **Step 2: Run** `pnpm --filter @ss/web test:e2e -- site-admin.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with server actions and the existing form components. Set `experimental.serverActions.bodySizeLimit` to `3mb` so the API's 2 MB message is the one shown.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): manage the public site`

---

### Task 9: Site addresses, layout and home page

**Files:**
- Create: `apps/web/lib/{hosts,public-api,theme}.ts`, `apps/web/app/site/[slug]/{layout,page,not-found}.tsx`, `apps/web/components/site/{SiteHeader,FixtureList,StandingsTable,TeamName}.tsx`
- Modify: `apps/web/middleware.ts`, `apps/web/next.config.ts`, `apps/web/e2e/servers.cjs`
- Test: `apps/web/test/hosts.test.ts`, `apps/web/e2e/site.spec.ts`

**Interfaces (Produces):**
- `parseHost(host: string | null, cfg: { webHost: string; siteDomain: string }): { kind: 'app' } | { kind: 'site'; slug: string } | { kind: 'none' }`
- `siteApi(slug: string)`: the public client with `INTERNAL_API_TOKEN`, `cache: 'no-store'`, and a small in-process cache of successful answers that expires hard after `PUBLIC_CACHE_SECONDS` (at most 500 entries, one request in flight per key). Do not use Next's `revalidate`: it serves the old answer once more after expiry and never stores a 404, so an unpublished site could stay visible; `loadSite(slug)`: cached per request, `notFound()` on 404.
- `themeVars(primaryColor: string | null): Record<'--brand' | '--brand-text', string>`; an invalid or missing colour gives `#047857` with `#ffffff`.
- `FixtureList({ fixtures, timezone, t })`, `StandingsTable({ standings, view, compact?, t })`: server components also used by widgets.

- [ ] **Step 1: Failing `hosts.test.ts`** with `webHost` `app.sportsscore.app` and `siteDomain` `sportsscore.app`:

| Host | Result |
|---|---|
| `harare.sportsscore.app`, `HARARE.SportsScore.app.`, `harare.sportsscore.app:443` | site `harare` |
| `app.sportsscore.app` | app |
| `sportsscore.app`, `127.0.0.1:3000`, missing | app |
| `www.sportsscore.app` and other reserved words | none |
| `a.b.sportsscore.app`, `-x.sportsscore.app`, `xn--a.sportsscore.app` | none |
| `harare.sportsscore.app.evil.com`, `evilsportsscore.app` | app |

  Ports are ignored in every comparison. Also with `webHost` and `siteDomain` both `localhost:3000`: `localhost:3000` → app, `harare.localhost:3000` → site.
  Also in this step, `apps/web/test/public-api.test.ts` with fake timers: an expired answer is never returned, a 404 after expiry is raised, errors are not cached, and two sites never share an entry.
- [ ] **Step 2: Failing Playwright tests:**
  - `a published site shows its name, logo, colours, next and latest matches, table and news`
  - `an unpublished or unknown address shows a plain not-found page with status 404`
  - `the dashboard and session routes do not exist on a site address`: `/en/dashboard`, `/en/login`, `/api/session/login` → 404
  - `/site/<slug> and /embed/<slug> on the main address are 404`
  - `a new site with no competitions reads sensibly`; `has no sideways scroll at 360 px`
- [ ] **Step 3: Run** `pnpm --filter @ss/web test && pnpm --filter @ss/web test:e2e -- site.spec.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Middleware decides by host first. On a site host it rewrites `/x` to `/site/<slug>/x` and `/embed/x` to `/embed/<slug>/x`, skips all session work, and leaves `/media/*` and `/embed.js` alone. `none` answers 404.
  - The matcher must now include paths with a dot (`calendar.ics`, `sitemap.xml`, `robots.txt`), except `/_next/`. On the main host, those keep today's behaviour.
  - Use only the `Host` header. Session cookies stay host-only: no `Domain` attribute.
  - `next.config.ts` adds `allowedDevOrigins: ['*.localhost']` and sends `X-Content-Type-Options: nosniff` everywhere and `Content-Security-Policy: frame-ancestors 'none'` everywhere except `/embed`.
  - Home page: next 5 matches, latest 5 results, the top of the first current division's table, 3 news posts, about and contact. Empty sections are left out.
- [ ] **Step 5: Run** the same commands and the full `pnpm --filter @ss/web test:e2e`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): public sites on their own addresses`

---

### Task 10: The rest of the public site

**Files:**
- Create in `apps/web/app/site/[slug]/`: `fixtures/page.tsx`, `results/page.tsx`, `tables/page.tsx`, `teams/page.tsx`, `teams/[teamId]/page.tsx`, `matches/[fixtureId]/page.tsx`, `news/page.tsx`, `news/[postSlug]/page.tsx`, `calendar.ics/route.ts`, `sitemap.xml/route.ts`, `robots.txt/route.ts`
- Create: `apps/web/lib/json-ld.ts`; Test: `apps/web/test/json-ld.test.ts`, `apps/web/e2e/site.spec.ts`

**Interfaces:**
- Consumes: `loadSite`, `siteApi`, `FixtureList`, `StandingsTable` (Task 9); every public client method.
- Produces: `jsonLd(value: object): string`, JSON with `<`, `>`, `&`, U+2028 and U+2029 escaped; `matchJsonLd(match, site, url)`, a schema.org `SportsEvent`.

- [ ] **Step 1: Failing tests:**
  - `jsonLd({ n: '</script><script>alert(1)</script>' })` contains no `<` and parses back to the same value
  - `fixtures and results can be filtered by division, and paged, without JavaScript`
  - `tables switch between competitions, seasons and home or away`; a point change shows as "3 points deducted" or "3 points added" next to the team, and a change to another column as its amount and column name
  - `a team page shows its squad only when names are on`; `offers a calendar link` (both `https` and `webcal`)
  - `a match page shows score, venue with a map link, lineups, timeline and past meetings, and leaves out what it lacks`
  - `a match with no result after kickoff says the result is awaited`; `postponed and cancelled are obvious in lists`
  - `news keeps line breaks and shows HTML as text`
  - `each page has its own title, description, canonical address and share image`; `the sitemap lists public pages on the site's own address`; an unpublished site has no sitemap
  - `a team named </script><script>alert(1)</script> is shown as text and runs nothing`: a dialog listener stays silent on the home, table, team and match pages
- [ ] **Step 2: Run** `pnpm --filter @ss/web test && pnpm --filter @ss/web test:e2e -- site.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as server components with filters as links and query parameters. Times are in the site's timezone. Same-named teams use `teamLabels`. Tables have a caption, `scope` on headers and full column names for screen readers.
- [ ] **Step 4: Run** the same commands, then `pnpm --filter @ss/web build`. Expected: PASS; every `/site` route is at most 130 kB First Load JS.
- [ ] **Step 5: Commit** `feat(web): public fixtures, tables, teams, matches and news`

---

### Task 11: Embeddable widgets

**Files:**
- Create: `apps/web/app/embed/[slug]/{layout.tsx,[widget]/page.tsx}`, `apps/web/components/embed/{Countdown,HeightReporter}.tsx`, `apps/web/public/embed.js`, `apps/web/lib/embed.ts`
- Create: `apps/web/app/[locale]/orgs/[orgId]/site/widgets/page.tsx`, `apps/web/components/WidgetBuilder.tsx`
- Test: `apps/web/test/embed.test.ts`, `apps/web/e2e/embed.spec.ts`

**Interfaces (Produces):**
- Widgets at `{slug}.<domain>/embed/<widget>`: `table?division=`, `fixtures?division=|team=`, `results?division=|team=`, `countdown?division=|team=` (next match), `scoreboard?division=|team=` (live matches, else the latest result).
- `embedSnippet(opts: { siteUrl: string; widget: Widget; division?: string; team?: string }): string` → `<iframe data-sportsscore src="…" title="…" width="100%" height="400" style="border:0" loading="lazy"></iframe>` plus `<script async src="{siteUrl}/embed.js"></script>`, with attributes escaped.
- Messages: the widget posts `{ type: 'sportsscore:height', height: number }` to its parent. `embed.js` resizes only the iframe whose `contentWindow` is `event.source`, only when `event.origin` is that iframe's own origin, and clamps the height to 50–5000.

- [ ] **Step 1: Failing tests:**
  - `embedSnippet` escapes `"` and `<` in the title
  - `each widget shows its data inside an iframe on another site`: a page served by the test on a different origin
  - `the iframe grows to fit`; `a message from another window changes nothing`
  - `the countdown ticks, and after kickoff says the match has started`; `with no next match it says so`
  - `an unknown widget, a foreign division or an unpublished site shows a short unavailable message`, and nothing else about the site
  - `widgets may be framed anywhere, all other pages nowhere`: response headers
  - `an admin picks a widget and division and copies working code`
  - The rendered text of every widget joins the hidden-name checks: the under-18 and hidden player never appear
- [ ] **Step 2: Run** `pnpm --filter @ss/web test && pnpm --filter @ss/web test:e2e -- embed.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The embed layout has no navigation, uses the site's colours, links to the full site in a new tab with `rel="noopener"`, sends `frame-ancestors *` and is `noindex`.
- [ ] **Step 4: Run** the same commands, then the build. Expected: PASS; every `/embed` route is at most 130 kB First Load JS.
- [ ] **Step 5: Commit** `feat(web): embeddable widgets`

---

### Task 12: Whole journey, documentation and small leftovers

**Files:**
- Create: `apps/web/e2e/public-journey.spec.ts`, `docs/public-api.md`; Test: `apps/api/test/public-docs.e2e-spec.ts`
- Modify: `docs/local-setup.md`, `docs/architecture/tenancy.md` ("Public routes"), `apps/web/app/[locale]/orgs/[orgId]/fixtures/{actions.ts,[fixtureId]/page.tsx}`

- [ ] **Step 1: Failing journey test** (the spec's web scenario): create a league, add four teams, generate fixtures, publish; as a visitor in a fresh browser context, see the fixtures; enter a result as admin; the visitor's table, results and widget update; unpublish; the site, widget, calendar and API all give not-found within `PUBLIC_CACHE_SECONDS`.
- [ ] **Step 2: Failing docs test:** every public route in the router appears in `docs/public-api.md`, and the document names no route that does not exist.
- [ ] **Step 3: Failing tests for three Phase 2 leftovers** on the reschedule form:
  - `changing only the venue does not undo another admin's new date`: the form posts the kickoff it was filled with, and the action compares with that
  - `an unchanged save writes no audit row`
  - `an error after a successful save hides "Saved"`
- [ ] **Step 4: Run** `pnpm --filter @ss/web test:e2e -- public-journey.spec.ts league.spec.ts` and `pnpm --filter @ss/api test:e2e -- public-docs`. Expected: FAIL.
- [ ] **Step 5: Implement and write the docs.** `public-api.md` covers the base address, limits, caching, paging, errors, one example per route and what is never included. `local-setup.md` covers opening `http://<slug>.localhost:3000` and the new variables.
- [ ] **Step 6: Run** from the root: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build`. Expected: exit 0.
- [ ] **Step 7: Commit** `feat: public journey, API guide and reschedule fixes`

---

## Done when
- The root command in Task 12 passes locally and CI is green on the Phase 3 pull request.
- The privacy sweep covers every public route in the router.
- `pnpm dev` serves a published site at `http://<slug>.localhost:3000`.

## Before going live (not part of this build)
- Register the real domain, with a wildcard DNS record and wildcard certificate for `*.<domain>`.
- Set `SITE_DOMAIN`, `TRUST_PROXY` and a production `INTERNAL_API_TOKEN`.
- Choose hosting, then add the S3 media store and custom domains.
- Have someone qualified check the player-name rules against Zimbabwe's Cyber and Data Protection Act.
