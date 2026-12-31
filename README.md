# Sports Score

A multi-tenant SaaS for sports clubs, leagues and federations, starting in
Zimbabwe (football, rugby, cricket, netball and basketball) and later the
wider Southern African region. It has a web app for organisations and fans, a
mobile app for live scoring, and fantasy leagues; it earns from subscriptions
and ads.

This repository is a pnpm + Turborepo TypeScript monorepo:

| Path               | What                                                         |
| ------------------ | ------------------------------------------------------------ |
| `apps/api`         | NestJS API                                                   |
| `apps/web`         | Next.js 15 web app (talks to the API only through `@ss/sdk`) |
| `apps/mobile`      | iOS and Android app (Expo): scoring and following teams      |
| `packages/core`    | Money, currency and time primitives                          |
| `packages/i18n`    | Translator and locale files (`en`, `sn`, `nd`)               |
| `packages/db`      | Prisma schema, migrations, seed and the tenant-scoped client |
| `packages/sdk`     | Typed API client                                             |
| `packages/scoring` | Offline scoring for the mobile app: store, projection, sync  |

## Two-team recording

In a match, each team can record its own side on its own phone: its lineup, goals and cards. One
phone, usually the home team's, runs the clock. Each phone shows what the other one recorded, and
keeps working without a signal. A team can say that an entry of the other one is wrong. After the
match the referee (if the competition asks for it) and then both teams sign the same record. Until
then the result is shown as provisional, and it already counts in the table. If somebody does not
sign, the league can confirm the result with a reason.

It works in the API, on the website and in the app. The whole match is tested against the real API
without a screen (`pnpm --filter @ss/mobile e2e:dry-run`), and there is a flow that plays it in the
app. It has not been tried at a real match yet.
[For organisers: a match with two teams](docs/two-team-matches.md) says how it runs.

## Getting started

See [docs/local-setup.md](docs/local-setup.md) for the full first run
(Homebrew services, databases, `.env`, build, migrate, seed, `pnpm dev`, tests).

## Docs

- [A match with two teams](docs/two-team-matches.md): for organisers, from the
  appointment of the referee to the confirmed result.
- [Tenancy rules](docs/architecture/tenancy.md): read before adding a model or
  an org-scoped route.
- [Product and technical design](docs/superpowers/specs/2026-12-21-sports-saas-design.md)
- [Phase 1 (Foundations) plan](docs/superpowers/plans/2026-12-21-phase1-foundations.md)
