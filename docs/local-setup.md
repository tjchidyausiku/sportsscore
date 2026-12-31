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
- Standings worker: health at http://localhost:4100/health (`WORKER_HEALTH_PORT`)

If another program already uses :4000, run the API elsewhere and point the web
app at it, both in the same command:

```bash
PORT=4001 API_URL=http://localhost:4001 pnpm dev
```

`PORT` is the API's port only (the web app always uses :3000), and
`WORKER_HEALTH_PORT=4101` moves the worker's health endpoint the same way. These
win over `.env`, because dotenv never overrides a variable that is already set,
and turbo passes them on because they are listed in `globalEnv` in `turbo.json`.

`pnpm dev` builds the libraries first (turbo `dev` depends on `^build`), then
runs `tsc --watch` for every library in `packages/` next to `next dev`,
`nest start --watch` and the worker (`tsx watch`), so library edits are picked
up. Each of these is a persistent turbo task, and turbo refuses to start when
there are as many of them as its `concurrency` in `turbo.json` (30; 14 are used).
Raise it if new packages ever reach that number.

### Public websites

Each organisation's website is at `{slug}.<SITE_DOMAIN>`, with the scheme of
`WEB_ORIGIN`. `SITE_DOMAIN` is read by the web app and defaults to
`localhost:3000`. An admin publishes it under **Website** in the workspace.
Locally, open `http://{slug}.localhost:3000`. Chrome resolves such names by
itself. Safari may not: add the line `127.0.0.1 {slug}.localhost` to `/etc/hosts`
(one line for each slug). Other programs may need `http://127.0.0.1:3000` with a
`Host` header. The web app also remembers API answers for `PUBLIC_CACHE_SECONDS`
(below), so a change can take that long to show.

### Uploaded images

Organisation logos and team crests are stored on the API server's disk, in
`MEDIA_DIR` (default `.data/media` under the repo root; a relative path is taken
from the repo root, wherever the API is started). The directory is git-ignored
and created on the first upload. Each file is served at `/media/<key>` by the web
app and `/v1/public/media/<key>` by the API. A disk directory serves one API
server only: production with more than one needs a shared (S3) store first.

### The public API

`GET /v1/public/...` needs no login: it serves published organisations only
(`/v1/public/sites/<slug>`) and uploaded images. It is described for outside
developers in [public-api.md](public-api.md). Its settings, all optional:

| Variable                    | Default | Meaning                                                                                                                                                                                                                |
| --------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_CACHE_SECONDS`      | 30      | How long an answer may be cached, so also how long an unpublished site can linger                                                                                                                                      |
| `PUBLIC_RATE_LIMIT`         | 120     | Requests a minute per client, counted in Redis; more get 429. A client is a registered phone, else an IPv4 address or IPv6 /64. All phones of one address together get 60 times this. Without Redis nothing is limited |
| `INTERNAL_API_TOKEN`        | unset   | Secret of at least 32 characters given to both the API and the web server, which asks on behalf of every visitor and so must not be limited. Unset: nobody is exempt. Never put it in a `NEXT_PUBLIC_` variable        |
| `TRUST_PROXY`               | 0       | Number of proxies in front of the API. Clients are told apart by address: too low, and all visitors count as the proxy; too high, and a client can forge its address                                                   |
| `DEVICE_REGISTRATION_LIMIT` | 300     | New phones (`POST /v1/devices`) an hour per address; more get 429. Without Redis nothing is limited                                                                                                                    |

**An `.env` from before these existed** still starts, but has no
`INTERNAL_API_TOKEN`: the web server is then limited like any client, so all
local visitors share one limit and see errors when it runs out. Copy the line
from `.env.example`.

**In production** (whenever `WEB_ORIGIN` is not an address of this machine):

- `SITE_DOMAIN` must be set. The web app refuses to start without it.
- `INTERNAL_API_TOKEN` needs its own random value (for example
  `openssl rand -hex 32`), the same for the API and the web app. With the one in
  `.env.example` neither starts; without any, each logs a warning.
- `TRUST_PROXY` must be the real number of proxies in front of the API.
- Every proxy must let websockets through to `/v1/live` (the `Upgrade` header), or
  nobody gets live scores.

### The standings worker

Entering a result, clearing one or adding a standings adjustment does not
recompute the league table in the request. It raises the division's
`resultsVersion` and queues a BullMQ job (queue `standings`, key prefix
`QUEUE_PREFIX`, default `ss`). The **worker** (`apps/worker`, `@ss/worker`)
takes that job, rebuilds the table and stores it as the division's snapshot.

Run it on its own with:

```bash
pnpm --filter @ss/worker build && pnpm --filter @ss/worker start   # or: pnpm --filter @ss/worker dev
```

It reads `DATABASE_URL`, `REDIS_URL`, `QUEUE_PREFIX` (must equal the API's),
`WORKER_HEALTH_PORT`, `STANDINGS_SWEEP_SECONDS`, `PUSH_PROVIDER`,
`EXPO_ACCESS_TOKEN` and `EXPO_PROJECT` (all three below) from the root `.env`, and exits at once with a
clear message if `DATABASE_URL` or `REDIS_URL` is missing.
`GET /health` on the health port answers 200 while Redis is reachable and 503 when it is not.
`SIGTERM`/`Ctrl-C` stops it taking jobs, lets running ones finish, then closes
Redis, the database and the health server.

**The sweep.** A job can be lost (Redis was down when the result was saved, or
the job ran out of retries). So when it starts, and then every
`STANDINGS_SWEEP_SECONDS` (default 300), the worker queues every division whose
table is missing or behind its results. A version that is already queued is not
queued twice.

**What "stale" means when the worker is not running.** `GET .../standings`
returns `stale: true` whenever the stored snapshot is older than the division's
current `resultsVersion` (or there is no snapshot yet). With no worker running,
the queued jobs simply wait in Redis, so tables stay stale and keep showing the
last computed standings (or `null` for a division that never had one). Nothing
is lost: each read of a stale table queues the job again, and as soon as the
worker starts it works through the queue and the tables turn `stale: false`,
normally within a second or two. If Redis itself is down, results are still
saved; the job is queued on a later read once Redis is back.

### Match notifications

When a phone that scores a match sends what happened, the API queues it (queue
`notifications`) once it is saved. The worker takes it 20 seconds later, reads the
match again, and if it is still true, tells the phones that follow a team, the
competition or the match (queue `push`, one job per 100 phones). Results typed in
on the web announce nothing, and nothing names a player.

Each goal is announced once. Correcting its scorer announces nothing new; a goal that
follows one that was undone does, also when the score is the same. A kick-off or a
period end that was a mistake is announced again when it really comes.

| Variable            | Default | Meaning                                                                                                     |
| ------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `PUSH_PROVIDER`     | `log`   | `log` sends nothing: the worker's log says how many messages there would be. `expo` sends them through Expo |
| `EXPO_ACCESS_TOKEN` | unset   | Access token of the Expo project, if it requires one. Only used with `expo`                                 |
| `EXPO_PROJECT`      | unset   | Our project at Expo, `@owner/app`. Set it whenever you use `expo`                                           |

Expo refuses a request that mixes push tokens of several projects. `EXPO_PROJECT` says
which are ours: the other phones then get nothing and their tokens are forgotten. Without
it, each project's phones get a request of their own, for the 5 largest at most, and the
worker warns of that when it starts.

Without Redis or a running worker, scoring goes on. A notification that Redis did
not take is lost, and one that waited too long for a worker (10 minutes, a full
time 12 hours) is dropped.

### The mobile app

`apps/mobile` is an Expo app for iOS and Android. It is not part of `pnpm dev`:

```bash
pnpm --filter @ss/mobile ios        # build and open it in the iOS Simulator (needs Xcode)
pnpm --filter @ss/mobile android    # the same for an Android emulator (needs Android Studio)
pnpm --filter @ss/mobile start      # only the bundler, once the app is installed
```

The first native build needs about 10 GB of free disk space. The folders `ios` and
`android` are generated from `app.config.ts` and git-ignored: change the config, not them.
The app uses the libraries' `dist/` folders, so run `pnpm build` after changing one.

| Variable               | Default                 | Meaning                                                                                                                                                    |
| ---------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPO_PUBLIC_API_URL`  | `http://localhost:4000` | The API's address, fixed when the app is built. Everyone who has the app can read it                                                                       |
| `EXPO_PUBLIC_WEB_URL`  | `http://localhost:3000` | The website's address, for "No account yet?". Set it for a release: whoever gets a match code needs an account. In production it must start with `https`   |
| `APP_ENV`              | unset                   | `production` makes the build fail unless `EXPO_PUBLIC_API_URL` is set and starts `https`                                                                   |
| `EXPO_PROJECT_ID`      | unset                   | The id of our project at Expo. Without it the app cannot receive notifications                                                                             |
| `GOOGLE_SERVICES_FILE` | unset                   | The Firebase file for notifications on Android, seen from `apps/mobile`                                                                                    |
| `ALLOW_LOCALHOST_HTTP` | unset                   | `1` lets an Android release build use `http://localhost`, and no other `http://` address. Only for the end-to-end tests; refused with `APP_ENV=production` |

**On a simulator.** With the API running, `ios` or `android` as above is all. The iOS Simulator
reaches the Mac as `localhost`. An Android emulator does not: build with
`EXPO_PUBLIC_API_URL=http://10.0.2.2:4000`. With the API on another port, set the address in
`.env` or in the same command
(`EXPO_PUBLIC_API_URL=http://localhost:4001 pnpm --filter @ss/mobile ios`).

**On a phone in the same Wi-Fi.** For a phone, `localhost` is the phone itself, so the app needs
the Mac's address. `ipconfig getifaddr en0` prints it.

1. Connect the phone by cable. An iPhone needs **Developer Mode** (Settings, Privacy & Security)
   and an Apple ID in Xcode under **Signing & Capabilities**; an Android phone needs **USB
   debugging**.
2. Build with that address, and choose the phone from the list:

   ```bash
   EXPO_PUBLIC_API_URL=http://<address>:4000 pnpm --filter @ss/mobile ios --device
   EXPO_PUBLIC_API_URL=http://<address>:4000 pnpm --filter @ss/mobile android --device
   ```

3. Allow the Mac's firewall and the phone to use the local network, if they ask.

If it finds no server, open `http://<address>:4000/health` in the phone's browser. When the Mac
gets another address, build again. An Android **release** build refuses every `http://` address;
the commands above make a debug build, which does not.

Its tests run in Node and need no API, simulator or phone.
`pnpm --filter @ss/mobile build` writes both JavaScript bundles to `dist/`, which shows that the
app can be bundled for both platforms. It is not an installable app.

#### Notifications on phones

The app builds and runs without any of this. Its settings then say that this version cannot
receive notifications, and it asks for no permission. To turn them on:

1. **Expo.** Create an account and a project at expo.dev, with the slug `sportsscore`. Copy the
   project's **ID** from its overview into the root `.env` as `EXPO_PROJECT_ID`, and its full
   name into `EXPO_PROJECT` as `@owner/sportsscore`.
2. **iPhone.** This needs a paid Apple Developer membership. In `apps/mobile`, with
   `EXPO_PROJECT_ID` in the environment, run `npx eas-cli@latest credentials`, choose iOS, and
   under **Push Notifications** let it create a push key for `app.sportsscore.mobile`. The key is
   kept at Expo; the app does not need it.
3. **Android.** In the Firebase console create a project and add an Android app with the
   package name `app.sportsscore.mobile`.
   - Download its `google-services.json` into `apps/mobile` (git ignores it there) and set
     `GOOGLE_SERVICES_FILE=./google-services.json`.
   - Under **Project settings, Service accounts**, generate a private key. Upload that file at
     expo.dev, in the project's **Credentials** for Android, as the **FCM V1 service account
     key**. Then delete it from the Mac: it is a secret, and nothing here reads it.
4. **The worker.** Set `PUSH_PROVIDER=expo`. If the Expo project requires an access token for
   sending (the safer choice), create one in the account's settings at expo.dev and set it as
   `EXPO_ACCESS_TOKEN`. Restart the worker.
5. **Build the app again.** `EXPO_PROJECT_ID` and `GOOGLE_SERVICES_FILE` are fixed in the build:
   `pnpm --filter @ss/mobile ios` or `android`. If `apps/mobile/ios` or `android` is there from
   an earlier build, run `npx expo prebuild --clean` in `apps/mobile` first.

Then follow something in the app and choose **Turn on notifications**. Settings shows whether
it worked. Use a real phone, since a simulator does not always get a token.

#### Before the app goes live

**Names in iPhone backups.** The app keeps the matches a scorer opened, with the names in the
squads, until up to 14 days after they were last used. Some of those are children's names. On
Android they stay out of the phone's backups. On an iPhone they are part of them, in iCloud or
on a computer, and the app cannot prevent that with the settings that Expo offers. A phone
that gets the backup of another deletes those matches at its first start, except those with
something unsent or refused, but the backup itself keeps them. Keeping them out needs a small
native module that excludes the app's `SQLite` folder from backups. Decide on that before the
first release, and until then say it in the privacy policy.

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
starts its **own** API (:4200) and standings worker (health :4210), and never
reuses a server already running, so it cannot attach to a program on a dev
port such as :4000. The API and worker share a separate BullMQ prefix
(`ss-e2e`), so a dev worker never takes e2e jobs. Its uploads go to
`.data/e2e-media`, apart from the dev ones. Ports, prefix and the other e2e
settings live in `apps/web/e2e/servers.cjs`. Everything is built once, before any server
starts, by the `test:e2e` script (`e2e/run-e2e.mjs`: one turbo build of the API,
worker and libraries, then the web app's `.next-e2e` build), so a clean checkout
works and CI uses the same script. Extra arguments reach Playwright, e.g.
`pnpm --filter @ss/web test:e2e -- invite.spec.ts`. Running `playwright test`
directly skips the build and would test stale output. It runs against the **dev** database: it applies migrations and the seed but
never resets it, and uses unique emails/slugs per run. It reads invitation
emails from Mailpit, so Mailpit must be running.

### The app on a simulator

Three flows play the real app with [Maestro](https://docs.maestro.dev). They are not part of
`pnpm test:e2e`:

- `score-offline`: a scorer loses the API in the middle of a match, the app is closed by force,
  and everything still arrives once when the API is back.
- `two-teams`: each team records its own side, and both sign the match. The app is the home team's
  phone. A script plays the away team's, which has no signal in the second half.
- `fan-live`: a fan follows a team and sees a goal within 5 seconds.

```bash
brew install mobile-dev-inc/tap/maestro     # needs Java 17 or later; plain `maestro` is another program
pnpm --filter @ss/mobile e2e:ios            # an iPhone simulator, started if none is
pnpm --filter @ss/mobile e2e:android        # an emulator that is running, with ANDROID_HOME set
```

If you already have Java, add `--ignore-dependencies` to the `brew` command so that it does not
upgrade it. PostgreSQL, Redis and Mailpit must be running: `two-teams` reads its invitations from
Mailpit. After the command you can name one flow, such as `e2e:ios two-teams`, and:

| Option                            | Effect                                                                     |
| --------------------------------- | -------------------------------------------------------------------------- |
| `--device <id>` (or `E2E_DEVICE`) | Uses that simulator or emulator                                            |
| `--build-only`                    | Only builds the app                                                        |
| `--skip-build`                    | Uses the app of the last run. Not after a change to the app or a library   |
| `E2E_DERIVED_DATA=<folder>` (iOS) | Where Xcode builds, instead of `.data/e2e-mobile/ios`. It takes about 3 GB |

Each run builds the app, starts its **own** API (:4300) and worker (health :4310) with the queue
prefix `ss-e2e-mobile`, and stops them at the end. It uses the **dev** database like the web e2e:
it applies migrations and the seed, never resets it, and makes a new league each time. It
installs the app and clears its data on that simulator. Logs and Maestro's screenshots are in
`.data/e2e-mobile/logs`. `play.log` there has every step as it happens, so it also shows how far a run
came that was stopped. The flows are played one after another, also after one that failed.

**Two teams without a simulator.** This plays the match of `two-teams` with a second script in
place of the app, against the same API and worker. It needs neither Maestro nor a build of the app,
and takes about a minute. It proves all but the screens, so run it before the flow:

```bash
pnpm --filter @ss/mobile e2e:dry-run
```

A step that fails says which one it was, and how the match stood for the server and for the phones.
The scripts are in `apps/mobile/e2e`: `away-phone.mjs` is a phone without a screen, which stores and
sends with `@ss/scoring` as the app does, and `seed.mjs` has what the match must have become.

An Android run keeps its app as `.data/e2e-mobile/app-release.apk` and deletes the generated
folder `apps/mobile/android`, also when it fails or is stopped: that project allows
`http://localhost`, which no other app may take over. If a run was killed, the next one deletes
it. The next `pnpm --filter @ss/mobile android` generates the folder again.

**The APK from GitHub.** The workflow `mobile.yml` plays all three flows on an emulator and keeps the
APK for 7 days (`sportsscore-test-apk`). It is for trying out, not for publishing: it is signed
with the public debug key. It runs on nearly every phone (`arm64-v8a`) and on emulators on a PC
(`x86_64`). It only talks to `http://localhost:4300`, which on a phone is the phone itself, so
**being in the same Wi-Fi is not enough**: it opens, but finds no server. Connect the phone by
cable, with USB debugging on, and lead that address to your computer:

```bash
adb install app-release.apk
adb reverse tcp:4300 tcp:4300
PORT=4300 API_URL=http://localhost:4300 pnpm --filter @ss/api start     # after pnpm build
```

Without a cable, build the app yourself with the Mac's address, as described above.

The worker's own tests (`pnpm --filter @ss/worker test`) also use
`sportsscore_test`: they refuse any database that is not a test database, apply
pending migrations (they never reset it) and use their own BullMQ key prefix,
cleaning up only that prefix. Turbo runs them after `@ss/db`'s tests so the two
suites never use the database at the same time.

## Docker (optional)

`docker-compose.yml` starts Postgres (host port 5433), Redis, Mailpit and
MinIO. MinIO (S3) is not used: uploads go to `MEDIA_DIR` (see above).
