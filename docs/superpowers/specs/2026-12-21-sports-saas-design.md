# Sports club & league SaaS — web + mobile (working name "SportsScore")

## Context
We're building a multi-tenant SaaS for clubs and leagues. It combines two products:
- **SportsPress Pro** (club/league websites): teams, players, staff, venues, competitions, seasons, fixtures and results, auto-calculated league tables, player stats with custom equations, box scores, timelines, tournaments, sponsors, calendar feeds, branding, roles, CSV import, widgets, REST API.
- **ScorePort** (match-day mobile): a scorer logs events against a running clock, manages squads, generates a match report and shares it. It's freemium, with reports, analytics and unlimited history behind a subscription.

In our product, scoring on a phone flows straight into the official tables, stats and public site that SportsPress builds. Fans follow on the mobile app. The business earns from subscriptions, ads, sponsorship and transactions.

**Decisions already made by the user**
- Stack: Node/TypeScript + Next.js (web) + React Native (mobile). XAMPP/PHP isn't used.
- Sports at launch: football, rugby, cricket, netball/basketball.
- Customers: both leagues/associations and independent clubs from day one.
- Payments: EFTCorp (ACI/PAY.ON "OPPWA" platform) for Visa, Mastercard and EcoCash. Sandbox is `https://eu-test.oppwa.com/`. The portal is under maintenance right now, so the docs couldn't be read.

- More sports come later. The sport engine must let a new sport be added as a definition package, without schema changes.
- Make provision for **fantasy sports leagues**, built on the same live match data.
- Market: **Zimbabwe first**, then expansion into Southern Africa (SADC). The platform is region-aware from day one.

**Flags to resolve during the build**
1. Live OPPWA host confirmed by user: `https://eu-prod.oppwa.com/` (sandbox `https://eu-test.oppwa.com/`).
2. Apple and Google require **in-app purchase** for digital content bought inside the app, such as fan premium. Club and league subscriptions are bought on the web (B2B, allowed). Fan premium in the app needs IAP (RevenueCat), with EFTCorp used on the web.
3. **Fantasy with paid entry and cash prizes** may count as gaming under Zimbabwe's Lotteries and Gaming Act, and under other SADC regulators. Launch fantasy as **free-to-play with sponsor-funded prizes**. Keep paid contests behind a per-country feature flag, enabled only after legal sign-off.
4. Four sports plus two customer types is a big first release. It's delivered in phases (below), but every phase is built on the sport engine so no sport gets bolted on later.

## Architecture (recommended)
A monorepo (pnpm + Turborepo) at `/Applications/XAMPP/xamppfiles/htdocs/Sports-Score`:

```
apps/
  api/      NestJS REST + WebSocket (Socket.IO) — single backend for web & mobile
  web/      Next.js 15 (App Router): marketing site, dashboards, public tenant sites
  mobile/   Expo React Native: scorer mode + fan mode (one app, role-based)
  worker/   BullMQ jobs: standings recalculation, notifications, report images, billing
packages/
  db/           Prisma schema + migrations (PostgreSQL)
  sport-engine/ sport definitions, event→stat reducers, table/equation evaluator (pure TS, heavily tested)
  ui/           shared design tokens/components
  sdk/          typed API client used by web & mobile
  payments/     PaymentProvider interface + EFTCorp (OPPWA) adapter
  fantasy/      fantasy rules engine: pricing, squad validation, scoring from match events
  sports/       one package per sport definition (football, rugby, cricket, netball, basketball) — new sports drop in here
  i18n/         translations (English first; Shona, Ndebele, then Portuguese for Mozambique/Angola etc.)
```
- **PostgreSQL** (JSONB for sport-specific stats), **Redis** (cache, pub/sub for live scores, queues), and S3-compatible storage for logos and photos. Docker Compose for local dev.
- **Multi-tenancy:** a shared DB where every row has a `tenant_id` and access is enforced by a Prisma middleware/guard. Public sites are served at `{slug}.sportsscore.app` or a custom domain through Next.js middleware.
- **Auth:** email/password + Google/Apple sign-in, with JWT for mobile and session cookies for web. Roles per organisation: Owner, League Admin, Club Admin, Team Manager/Coach, Scorer, Referee, Player, Fan.

## Domain model (core)
Organisation (type: league | club | federation) → Competitions → Seasons → Divisions/Groups → Fixtures (Events)
Club → Teams (age group/gender) → Squad memberships (Player per season) ; Staff ; Venues
Event → Lineups, EventActions (timestamped: goal, try, card, sub, ball…) → derived PlayerStats, TeamStats, Result
Standings (materialised per season/division, recomputed by worker) ; Leaderboards
Registrations (club→league, player→club) ; Transfers ; Sponsors/Ads ; Subscriptions/Invoices/Payments

## Sport engine (`packages/sport-engine`)
- Each sport is defined by **config**: periods (halves, quarters, innings), action types with point values, player stat columns, team table columns, tie-breakers and bonus rules.
- An **equation builder** (from SportsPress) lets admins define custom columns such as `PTS = W*3 + D` or the rugby bonus points, evaluated safely. No `eval`.
- Football, rugby, netball and basketball share a generic "timed event" scorer.
- Cricket gets its own **ball-by-ball** module: overs, extras, wickets, batting and bowling cards, NRR, DLS later.
- **Adding a sport later:** create `packages/sports/<sport>` implementing the `SportDefinition` interface (config + optional custom scorer UI component + fantasy points table), register it, and write its golden-match tests. No DB migration, because sport-specific stats are stored as typed JSONB validated by the definition's Zod schema.
- Standings support head-to-head tie-breakers, home/away splits, form (last 5), streaks, games back and manual adjustments.

## Feature scope (SportsPress parity + ScorePort + more)
**Web: league and club admin**
- Setup wizard, branding (logo, colours, custom domain), roles and team access.
- Teams, players, staff and venues (with maps). CSV import, duplicator, midseason transfers.
- Competitions, seasons and divisions. Fixture generator (round-robin, home/away), tournament brackets, results matrix.
- Results entry (web) and live entry (mobile). Box scores, timelines, match reports with media, past meetings.
- Tables, leaderboards, player and team profiles, team comparison.
- Club→league registration and player registration with fees. Referee/official assignment. Discipline (cards → suspensions).
- Calendar feeds (iCal), embeddable widgets (tables, fixtures, countdown, scoreboard), public REST API.

**Web: public tenant site**
- Home, fixtures/results, tables, teams, players, news, sponsors and shop. SEO-friendly (SSR) and responsive.

**Mobile: Scorer mode (ScorePort)**
- Pick a fixture, confirm the lineups, then run the match clock and log events with one tap.
- **Offline-first:** a local SQLite queue syncs when back online.
- Undo, corrections, and sign-off by both captains or the referee.
- Instant match report plus a shareable result graphic for WhatsApp and social.

**Mobile: Fan mode**
- Follow teams and leagues, live scores (WebSocket), push notifications (goal, full-time, lineup), tables, stats, news and favourites.

**Fantasy leagues (provisioned in Phase 2, built in Phase 6)**
- Any real competition on the platform (e.g. a national league) can be enabled for fantasy by the platform or the league owner.
- Player pricing per round, squad rules (budget, positions, max per club), captain/vice-captain, transfers and chips.
- Gameweeks/rounds map to fixture rounds. Deadlines lock at the first kickoff.
- Fantasy points come **automatically from the same EventActions the scorer logs** (goals, tries, wickets, clean sheets, minutes). Points tables are defined per sport in its definition package.
- Global, private (invite code) and club/sponsor-branded leagues. Head-to-head and classic formats. Live points during matches.
- Monetisation: sponsored leagues and prizes, ads, fan-premium perks. Paid contests are country-flagged (see flags).
- Data needed is captured from Phase 2: player positions, per-event player attribution, minutes played and round numbers. Fantasy can then be added without rework.

**Regionalisation (Zimbabwe first → SADC)**
- A `Country` entity owns currency(ies), timezone, languages, phone format, tax rules, enabled payment providers and enabled features (e.g. paid fantasy).
- Organisations belong to a country. Federations/national associations sit at the top of the hierarchy per country, and cross-border regional competitions (e.g. COSAFA-style) are supported.
- Multi-currency money stored as `amount_minor + currency` (USD and ZWG at launch; ZAR, BWP, ZMW, MZN, NAD etc. later). Prices on plans are set per country.
- Payment providers are pluggable per country (EFTCorp for Zimbabwe; e.g. local mobile money gateways added per new market through the same `PaymentProvider` interface).
- All UI text goes through i18n from day one. Dates and times are stored in UTC and shown in local time.
- Low-bandwidth design: compressed images, offline caching, lightweight data use, and SMS/WhatsApp notification fallbacks.
- Data protection: comply with Zimbabwe's Cyber and Data Protection Act; South Africa's POPIA as we expand. Consent records, data export and deletion.

**Platform (super-admin)**
- Tenants, plans, usage, ad inventory, payouts, moderation and analytics.

## Monetisation
| Stream | How |
|---|---|
| SaaS plans | **Free** (1 team, basic scoring, ads shown) → **Club** (all teams, public site, reports, no platform ads on own site) → **League** (multi-club, fixtures generator, registrations, referees) → **Federation/White-label** (own branded app, custom domain, API). Monthly or annual, billed via EFTCorp with stored-card recurring. |
| Fan premium | Ad-free, advanced stats, unlimited history, highlight alerts. IAP in the app, EFTCorp on the web. |
| Advertising | First-party ad server (sold to local businesses, geo and sport targeting, impression/click tracking) with AdMob/AdSense fallback on free tenants and fan screens. |
| Sponsorship | Clubs sell sponsor slots on their site and app pages. Platform takes a commission. |
| Transactions | Registration fees, membership dues, match tickets (QR) and merchandise. Platform fee % per payment. |
| Fantasy | Sponsored/branded fantasy leagues, prize partnerships, fantasy ad slots; paid contests only where licensed. |
| Add-ons | SMS/WhatsApp notification bundles, extra storage, livestream links/PPV (later), data/API access. |

**Payments package:** a `PaymentProvider` interface (`createCheckout`, `getStatus`, `createRegistration`/token, `chargeRecurring`, `refund`, `verifyWebhook`). The EFTCorp adapter follows the standard OPPWA pattern: `POST /v1/checkouts` → COPYandPAY widget → `GET /v1/checkouts/{id}/payment`, with `createRegistration=true` plus `standingInstruction` for recurring, and encrypted webhooks. Exact params get verified against the EFTCorp docs once the portal is back. Entity IDs and tokens live in env vars only.

## Delivery phases
1. **Foundations:** monorepo, Docker (Postgres/Redis/MinIO), Prisma schema (incl. Country, currency, i18n), auth and roles, tenancy, CI (lint, typecheck, tests). Zimbabwe configured as the first country.
2. **Core data + sport engine:** orgs (federation/league/club), clubs, teams, players, seasons, fixtures and results. `SportDefinition` interface plus football, rugby, netball and basketball packages. Standings worker, admin dashboard. Fantasy-ready data capture (positions, attribution, minutes, rounds).
3. **Public sites and widgets:** tenant subdomains, theming, iCal, embeds, public API.
4. **Mobile app:** scorer mode (offline-first) + fan mode, live WebSocket, push (Expo Notifications), share cards.
5. **Billing and monetisation:** EFTCorp plans and recurring, plan limits/feature flags, ad server, sponsors, registration fees.
6. **Cricket ball-by-ball, tournaments/brackets, fantasy leagues (free-to-play), ticketing, shop, referees/discipline.**
7. **Regional expansion + growth:** second country onboarding (currency, payment provider, languages), white-label apps, advanced analytics, livestream integration, data API tiers, additional sports.

This plan approves the overall design. Each phase then gets its own detailed implementation plan before coding (writing-plans). Phase 1 starts first.

## Verification
- `packages/sport-engine`: unit tests (Vitest) with fixture matches per sport, checking the final table and stat values against hand-calculated results, including tie-breakers and rugby bonus points.
- API: integration tests (Jest + Testcontainers Postgres) for tenancy isolation (a tenant can't read another's data) and role permissions.
- Payments: run against the EFTCorp sandbox `eu-test.oppwa.com` with published test cards; a webhook replay test.
- E2E: Playwright on web (create league → add clubs → generate fixtures → enter result → table updates on the public site). Mobile: Expo on the iOS Simulator, score a match offline, reconnect, confirm the result syncs and fans get the live update.
- Fantasy: golden tests that replay a recorded gameweek of EventActions and assert every fantasy team's points; deadline-lock and squad-rule validation tests.
- Regionalisation: tests for currency formatting/rounding in minor units, country feature flags (paid fantasy off in ZW), and timezone display.
- Extensibility check: add a dummy "test sport" package in a test and confirm it scores, builds a table and awards fantasy points with no schema change.
- `pnpm dev` brings up api, web and worker locally; the mobile app runs with `npx expo start`.
