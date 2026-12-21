# Local development setup (macOS, Homebrew)

First run from a clean checkout, in order. Docker is optional (see the end).

## 1. Tooling

Node 24 and pnpm 9 (pinned in `package.json` via `packageManager`):

```bash
corepack enable
corepack prepare pnpm@9 --activate
```

## 2. Services (Homebrew)

```bash
brew install postgresql@16 redis mailpit
brew services start postgresql@16
brew services start redis
brew services start mailpit
```

- **PostgreSQL 16 runs on port 5433**, not 5432 (5432 is taken by a separate
  PostgreSQL install on this machine). Set `port = 5433` in
  `/opt/homebrew/var/postgresql@16/postgresql.conf`, then
  `brew services restart postgresql@16`.
- Redis: `localhost:6379`.
- Mailpit: SMTP `localhost:1025`, web UI and API at http://localhost:8025. All
  mail the API sends locally (e.g. invitations) lands there.

Create the role and the two databases (dev and test):

```bash
PGPORT=5433 psql -h localhost -d postgres -c "CREATE ROLE sportsscore LOGIN PASSWORD 'sportsscore' CREATEDB"
PGPORT=5433 createdb -h localhost -O sportsscore sportsscore
PGPORT=5433 createdb -h localhost -O sportsscore sportsscore_test
```

The test database name must contain a `test` word (`sportsscore_test`): test
setup resets it and refuses any other name, or the dev database.

## 3. Install, build, migrate, seed

```bash
cp .env.example .env          # never commit .env
pnpm install
pnpm build                    # libraries resolve through their dist/ folders
pnpm --filter @ss/db db:deploy   # apply migrations to the dev database
pnpm --filter @ss/db db:seed     # idempotent: country ZW, etc.
```

## 4. Run

```bash
pnpm dev
```

- Web: http://localhost:3000 (e.g. http://localhost:3000/en/login)
- API: http://localhost:4000 (health: http://localhost:4000/health)

`pnpm dev` builds the libraries first (turbo `dev` depends on `^build`), then
runs `tsc --watch` for `@ss/core`, `@ss/i18n`, `@ss/db` and `@ss/sdk` next to
`next dev` and `nest start --watch`, so library edits are picked up.

**Keep the dev server on localhost only.** `next dev` embeds server-side
values, including the session token, in React's development debug payloads.
Never expose a dev server on a network or tunnel; the production build
(`next build && next start`) does not do this.

## 5. Tests

```bash
pnpm lint && pnpm typecheck
pnpm test        # unit tests; @ss/db resets and seeds sportsscore_test
pnpm test:e2e    # API e2e (sportsscore_test) + web Playwright
```

Playwright needs its browser once:

```bash
pnpm --filter @ss/web exec playwright install chromium
```

The web e2e run builds the web app into `.next-e2e` and serves it on :3100,
starts the API on :4000 (reusing one that is already running, outside CI),
and runs against the **dev** database: it applies migrations and the seed but
never resets it, and uses unique emails/slugs per run. It reads invitation
emails from Mailpit, so Mailpit must be running.

## Docker (optional)

`docker-compose.yml` starts Postgres (host port 5433), Redis, Mailpit and
MinIO. MinIO (S3) isn't needed until file uploads arrive.
