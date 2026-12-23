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

## Getting started

See [docs/local-setup.md](docs/local-setup.md) for the full first run
(Homebrew services, databases, `.env`, build, migrate, seed, `pnpm dev`, tests).

## Docs

- [Tenancy rules](docs/architecture/tenancy.md): read before adding a model or
  an org-scoped route.
- [Product and technical design](docs/superpowers/specs/2026-12-21-sports-saas-design.md)
- [Phase 1 (Foundations) plan](docs/superpowers/plans/2026-12-21-phase1-foundations.md)
