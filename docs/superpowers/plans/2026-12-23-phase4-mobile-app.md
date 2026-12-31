# Mobile App: Match-Day Scoring and Fan Mode (Phase 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One iOS and Android app in which a scorer runs a match with no signal and it reaches the official result and table by itself, and in which fans follow teams, see scores live and get notified.

**Architecture:**

- **Offline first:** every scoring action is an _operation_ saved in SQLite before the screen changes. The screen is always "last server state + unsent operations", computed by the same `@ss/sport-engine` the API uses. One API route takes operations in batches, each exactly once.
- **Pure core:** the queue, clock and sync live in `packages/scoring`, with no React Native, so they are tested in Node. `apps/mobile` (Expo) is screens on top.
- **Live:** after a write commits, the API announces the match on Redis; each API process sends the public view of it over Socket.IO. Push notifications go through BullMQ and the worker.

**Tech Stack:** as Phase 3, plus Expo SDK 58 (React Native 0.88.2, React 19.3.0, Expo Router, expo-sqlite, expo-secure-store, expo-notifications, react-native-view-shot, expo-sharing), Socket.IO 4.8 with `@nestjs/websockets` 10.4, jest-expo with React Native Testing Library, and Maestro for end-to-end tests.

**Spec:** `docs/superpowers/specs/2026-12-21-sports-saas-design.md`, "Delivery phases → 4. Mobile app", plus "Mobile: Scorer mode", "Mobile: Fan mode" and "Regionalisation". Also binding: `docs/architecture/tenancy.md` and the "Must be settled before a later phase" list in `docs/superpowers/phase2-rulings.md`.

## Decisions for the user to confirm

These are builder's calls. Changing one before the build is cheap.

1. **Fans need no account.** Follows belong to the phone. Only club and league people sign in, with the email and password they already have; accounts are still made on the web. Google and Apple sign-in wait until there are store accounts to register them under.
2. **One phone scores a match at a time.** A second phone must choose "Take over". Two phones logging the same goal would count it twice.
3. **Notifications never name a player.** They say "Goal! Dynamos 1–0 CAPS (23')". Football and rugby notify every score; netball and basketball only the end of each period and the final score. They wait 20 seconds, so an undone goal is never announced.
4. **Sign-off is a typed name and a tap** by each captain or the referee, not a drawn signature. Correcting the match afterwards clears the sign-offs.
5. **The result picture shows no player names,** because it gets forwarded without limit and players may be children.
6. **The app lists every organisation whose site is published,** so that fans can find them.
7. **Live updating is in the app.** The public website and scoreboard widget show the live score when loaded, but do not refresh by themselves.
8. **Deferred:** cricket scoring (Phase 6), fan premium and ads (Phase 5), SMS and WhatsApp messages, sin-bin and penalty-shootout timers, player profile pages, and leaderboards on the website.

## Needed from the user

| What                                                                   | Blocks                      | Notes                                                               |
| ---------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------- |
| About 15 GB of free disk space                                         | Task 8 onwards on this Mac  | About 5 GB is free today; an iOS build of React Native will not fit |
| OK to install Maestro (`brew install maestro`)                         | Task 16 on this Mac         | GitHub installs its own copy                                        |
| Expo account and Firebase project (both free)                          | Push on real phones only    | Everything is built and tested without them                         |
| Apple Developer (99 USD a year) and Google Play (25 USD once) accounts | iPhone push, and the stores | Not needed to build or test                                         |

This Mac has no Android tools. Most Zimbabwean phones are Android, so GitHub builds and tests the Android app on an emulator and keeps an installable APK (Task 16).

## Global Constraints

- Earlier constraints still hold: strict TS with no `any` in exported signatures, UTC storage, all user-facing text through i18n (`en` required; `sn` and `nd` fall back), secrets only from env, tenant models in `TENANT_MODELS` with composite foreign keys, and new org routes in the `routes` table of `tenancy.e2e-spec.ts`.
- **Lock order:** divisions by id, then the fixture row, then writes. Queue jobs and live messages go out only after the commit, and their failure never fails the request.
- **Nothing scored is lost.** An operation leaves the phone's database only when the server has answered for it, or the scorer confirms deleting it. Network errors, 401, 403, 409, 429 and 5xx all keep it.
- **Clock:** `clockMs` is the nominal match clock: the period's start plus time elapsed in it. The second half starts at 45:00 however long the first ran. `period` counts from 1; periods after `periods.count` are extra time.
- **Privacy:** socket messages and public routes use only the views in `apps/api/src/public/views.ts`, with names from `loadPublicPlayers`. The offline pack has names, shirt numbers and positions, never dates of birth. Tokens live only in SecureStore. No player name is logged.
- **Error keys:** new areas are `scoring` and `devices`.
- **App rules:** touch targets at least 48 by 48; text follows the system font size; colour never carries meaning alone; no screen needs a connection to open once it has been seen.
- **Expo versions** come from `pnpm expo install`, never by hand. `expo` is pinned to `~58.1`; 59 is still a preview. React is 19.3.0 exactly in `apps/mobile`.
- **Existing setups keep starting:** every new server variable has a default. Add each to `.env.example`, `globalEnv` and `docs/local-setup.md`:

| Variable                    | Used by          | Default                                                          |
| --------------------------- | ---------------- | ---------------------------------------------------------------- |
| `DEVICE_REGISTRATION_LIMIT` | api              | 300 new phones an hour per address                               |
| `PUSH_PROVIDER`             | worker           | `log` (writes counts only); `expo` sends                         |
| `EXPO_ACCESS_TOKEN`         | worker           | optional                                                         |
| `EXPO_PUBLIC_API_URL`       | mobile, at build | `http://localhost:4000`; production builds must set it (`https`) |
| `EXPO_PUBLIC_SITE_DOMAIN`   | mobile, at build | none; without it "Share link" is hidden                          |

- **Test safety:** as before (`sportsscore_test` for API and worker, dev DB with unique data for end-to-end, never port 4000, never flush Redis). Mobile end-to-end uses ports 4300 (API) and 4310 (worker). Never delete simulators, or build data of other projects.

## Review Focus

1. **Bad signal:** a request that reached the server but whose answer was lost, sent again, neither doubles a goal nor signs the scorer out in the middle of a match. (Tasks 3, 4, 7)
2. **The phone dies or the app is closed mid-half:** on reopening, the clock shows the right time and every action is there. (Tasks 7, 9, 16)
3. **Two people, one match:** a second scorer, or an admin who types a result on the web while a phone is offline, never silently overwrites or doubles anything. (Tasks 4, 7, 10)
4. **Many fans behind one address:** mobile networks put thousands of phones behind one IP address, so limits by address would lock real fans out. (Tasks 5, 6)
5. **Children's names:** sockets, notifications, the leaders route and the result picture are swept for names that may not be public. (Tasks 6, 10, 11, 13)

**Branch:** `phase4-mobile`, from `main`.

**Natural stopping point:** after Task 10 the scorer half is complete and usable. Tasks 11 to 15 are the fan half.

---

## File Structure

```
packages/sport-engine/src/clock.ts   periodWindow, periodOf, matchMinute
packages/sport-engine/src/match.ts   reduceMatch (periods, positions), liveScore, onField
packages/scoring/src/                types.ts, store.ts (SQLite), project.ts, clock.ts, sync.ts
apps/api/src/scoring/                scoring.controller, pack.service, sync.service, dto
apps/api/src/live/                   live-publisher.service, live.gateway, live-view.service
apps/api/src/devices/                devices.controller, devices.service, device-auth
apps/api/src/public/                 + public-directory, public-leaders
apps/worker/src/notify/              notify.ts, message.ts, push-sender.ts, receipts.ts
packages/jobs/src/notifications.ts
packages/sdk/src/                    + scoring.ts, devices.ts, live.ts
apps/mobile/app/                     Expo Router screens: (tabs)/{index,find,score,settings}, sign-in,
                                     match/[slug]/[id], team/[slug]/[id], org/[slug], scoring/[orgId]/[id]/…
apps/mobile/src/                     api/, session/, scoring/, fan/, push/, ui/, i18n.ts, theme.ts
apps/mobile/e2e/                     run-e2e.mjs, seed.mjs, flows/*.yaml
```

---

### Task 1: Engine: periods, stoppage time and positions during the match

Settles both items that Phase 2 left open for this phase.

**Files:**

- Create: `packages/sport-engine/src/clock.ts`, `test/clock.test.ts`
- Modify: `packages/sport-engine/src/{types,match,registry,index}.ts`, `packages/sports/*/src/index.ts`, `packages/i18n/src/locales/en.json`
- Test: `packages/sport-engine/test/match.test.ts`, `packages/sports/*/test/golden.test.ts`

**Interfaces (Produces):**

- `SportDefinition` gains `clock: 'up' | 'down'`, `notify: 'everyScore' | 'periodEnd'` and `leaders: { stat: string; labelKey: string }[]`. `ActionType` gains `setsPosition?: true`. `MatchEventInput` gains `period?: number; position?: string`.
- `periodWindow(def, period: number): { startMs: number; lengthMs: number }`; throws `MatchError('results.invalidPeriod')` below 1, or for extra time in a sport without it
- `periodOf(def, clockMs: number): number`, for old events that have no period
- `matchMinute(def, at: { period?: number | null; clockMs: number }): { minute: number; added: number }`
- `liveScore(def, events: MatchEventInput[]): { home: number; away: number }`; ignores lineups and unknown actions, and never throws
- `onField(def, input): Record<'home' | 'away', { playerId: string; on: boolean; sentOff: boolean; position?: string }[]>`
- `reduceMatch(def, { lineups, events, periodsPlayed?: number })`

| Sport      | clock | notify     | leaders                   |
| ---------- | ----- | ---------- | ------------------------- |
| football   | up    | everyScore | goals, assists            |
| rugby      | up    | everyScore | tries                     |
| netball    | down  | periodEnd  | goals, intercepts         |
| basketball | down  | periodEnd  | points, rebounds, assists |

- [ ] **Step 1: Failing tests.**
  - `matchMinute(football, …)`: period 1 at 44:30 → `{45, 0}`; period 1 at 47:10 → `{45, 3}`; period 2 at 45:00 → `{46, 0}`; period 2 at 93:00 → `{90, 4}`; no period at 93:00 → `{94, 0}`
  - `stoppage time is not extra time`: a football goal in period 2 at 93:00 leaves a full-match player on 90 minutes
  - `extra time counts when it was played without an event`: `periodsPlayed: 4` gives 120 minutes
  - `a substitution at 45+2 splits 45 and 45`
  - `events are ordered by period, then clock, then seq`: 47:00 in period 1 comes before 45:30 in period 2
  - `events without a period give the same result as before`: all existing tests pass unchanged
  - netball: `a goal counts after a player moves to GS`; `the same goal before the move throws results.positionCannotScore`; `a substitute takes the bib of the player going off`; `PlayerLine.position stays the starting position`
  - `liveScore` counts an own goal for the other side and survives an unknown action
  - `validateDefinition` rejects a `leaders` stat that no action produces
- [ ] **Step 2: Run** `pnpm --filter @ss/sport-engine test`. Expected: FAIL, `clock` not found.
- [ ] **Step 3: Implement.** Resolve a missing period with `periodOf`. Clamp clocks inside their own period's window when counting minutes. Track positions along the same timeline. Netball gains `act('positionChange', { requiresPlayer: true, secondary: null, setsPosition: true, effects: {} })`; an event with `setsPosition` and no valid `position` throws `results.positionRequired`. Raise each definition's `version` to 2.
- [ ] **Step 4: Run** `pnpm --filter "@ss/sport*" test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): periods, stoppage time and positions during the match`

---

### Task 2: Store periods, positions and match state

**Files:**

- Modify: `packages/db/prisma/schema.prisma` (migration `phase4_scoring`), `packages/db/src/index.ts`, `docs/architecture/tenancy.md`, `apps/api/src/matches/{events,lineups,results}.service.ts` and `dto.ts`, `apps/api/src/public/views.ts`, `packages/sdk/src/types.ts`, `docs/public-api.md`, web timeline components
- Test: `apps/api/test/matches.e2e-spec.ts`, `public.e2e-spec.ts`

**Interfaces (Produces):**

- `MatchEvent` gains `clientId String?` with `@@unique([fixtureId, clientId])`, `period Int?` and `position String?`
- New tenant models:
  - `MatchState`: `fixtureId` (unique), `period Int @default(0)` (0 = not started), `running Boolean`, `periodEnded Boolean @default(false)` (a pause and a half-time are different), `elapsedMs Int` (in the period), `anchorAt DateTime`, `homeScore Int`, `awayScore Int`, `revision Int`, `deviceId String?`, `scorerUserId String?`
  - `ScoringOp`: `fixtureId`, `opId`, `kind`, `errorKey String?`, with `@@unique([fixtureId, opId])`
  - `MatchSignOff`: `fixtureId`, `role` (enum `HOME_CAPTAIN | AWAY_CAPTAIN | REFEREE`), `name`, `signedAt`, with `@@unique([fixtureId, role])`
- `LogEventDto` and `EventView` gain `period: number | null`, `position: string | null`, and the view also `clientId: string | null`
- Each write service gains an inner function without its own transaction, which the existing routes wrap: `logEventIn(tx, ctx, fixtureId, input)`, `voidEventIn(tx, ctx, fixtureId, eventId)`, `replaceLineupIn(tx, ctx, fixtureId, teamId, entries)`, `finishIn(tx, ctx, fixtureId, version)`
- `touchState(tx, ctx, fixtureId): Promise<number>` recalculates the score with `liveScore`, raises `revision` and returns it. Every event, void, lineup, result and status write calls it.
- `PublicTimelineEvent` gains `added: number`

- [ ] **Step 1: Failing tests.**
  - `an event at 47:10 of period 1 is public as minute 45, added 3`, and the site shows `45+3'`
  - `period 5 in football is refused with results.invalidPeriod`; `an unknown position is refused with players.invalidPosition`
  - `from-events uses the periods that were played`: state at period 4, no event in extra time, stats say 120 minutes
  - `voiding a goal lowers the live score and raises the revision`
  - `correcting an event of a finished match clears its sign-offs`
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- matches public`. Expected: FAIL.
- [ ] **Step 3: Implement.** Create the migration with `--create-only`, then apply. All new columns are nullable or defaulted, so existing rows need no backfill.
- [ ] **Step 4: Run** the same command and `pnpm --filter @ss/db test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): match state, periods and positions`

---

### Task 3: A lost answer must not sign the scorer out

Today, presenting a refresh token twice signs out the whole session. On a weak network the first answer is easily lost, and the phone has no choice but to ask again.

> **Changed on 2026-12-23, approved by the user:** the window is 4 hours from the first rotation (`REFRESH_RETRY_MS = 4 * 60 * 60_000`), and A may be repeated any number of times in it, until A expires or its current replacement is used, revoked or expired. Each repeat revokes the current replacement and points A at a new one. This replaces "5 minutes", "once" and "no third time" below.

**Files:** Modify `apps/api/src/auth/tokens.service.ts`; Test `apps/api/test/auth.e2e-spec.ts`

**Interfaces (Produces):** `REFRESH_RETRY_MS = 5 * 60_000`. `rotate(raw)` keeps its signature.

- [ ] **Step 1: Failing tests.**
  - `a refresh repeated because its answer was lost works once`: rotate A → B; present A again → C, and B is revoked
  - `the replaced token B then signs the family out`: present B → 401, then C → 401
  - `A works no third time`: → 401 and the family is revoked
  - `after B has been used, A signs the family out`
  - `after 5 minutes A signs the family out`: age the rows with Prisma
  - `signing out still ends the session at once`: log out with B, present A → 401
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- auth`. Expected: the first test FAILS.
- [ ] **Step 3: Implement** in the rotation transaction. The exception applies only when all hold: the token was revoked by rotation (`replacedById` set), less than `REFRESH_RETRY_MS` ago, and its replacement is neither revoked nor expired. A request that loses the race to rotate reads the token again and follows the same rule. Claim the replacement with the same conditional update rotation uses, leave its `replacedById` null, and set the presented token's `replacedById` to null, so that neither qualifies again. An existing test that two simultaneous refreshes sign out both is adjusted only if it contradicts these.
- [ ] **Step 4: Run** `pnpm --filter @ss/api test:e2e -- auth` and `pnpm --filter @ss/web test:e2e -- auth.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(auth): a refresh whose answer was lost can be repeated once`

---

### Task 4: Scoring API

**Files:**

- Create: `apps/api/src/scoring/{scoring.module,scoring.controller,pack.service,sync.service,dto}.ts`, `packages/sdk/src/scoring.ts`
- Test: `apps/api/test/scoring.e2e-spec.ts`, `tenancy.e2e-spec.ts`

**Interfaces (Produces):**

- `GET /v1/orgs/:orgId/scoring/fixtures?from=YYYY-MM-DD&to=YYYY-MM-DD` (`LINEUP_ROLES`; default today to +7 days in the organisation's timezone, at most 31 days) → `ScoringFixture[] = FixtureView & { competitionName; divisionName; seasonId }`
- `GET /v1/orgs/:orgId/scoring/fixtures/:fixtureId` (`LINEUP_ROLES`) → `ScoringPack = { fixture: ScoringFixture; timezone: string; squads: { home: PackPlayer[]; away: PackPlayer[] }; state: ScoringState }`, where `PackPlayer = { playerId; name; shirtNumber: number | null; position: string | null }`
- `POST /v1/orgs/:orgId/scoring/fixtures/:fixtureId/sync` (`LINEUP_ROLES`; every kind but `lineup` also needs `RESULT_ROLES`):

```ts
type ScoringOp = { opId: string; at: number } & ( // opId: UUID; at: epoch ms on the phone
  | { kind: 'lineup'; teamId: string; entries: LineupEntryInput[] }
  | { kind: 'clock'; period: number; running: boolean; periodEnded: boolean; elapsedMs: number }
  | {
      kind: 'event';
      type: string;
      teamId: string;
      playerId?: string;
      secondaryPlayerId?: string;
      position?: string;
      period: number;
      clockMs: number;
      replaces?: { eventOpId?: string; eventId?: string }; // a correction: the voided event
    } // stored with clientId = opId
  | { kind: 'void'; eventOpId?: string; eventId?: string } // exactly one; eventId for web events
  | { kind: 'finish' }
  | { kind: 'signOff'; role: SignOffRole; name: string; homeScore: number; awayScore: number }
); // name 1..80
interface SyncInput {
  deviceId: string;
  takeOver?: boolean;
  sentAt: number;
  ops: ScoringOp[];
} // 0..100 ops
interface SyncResult {
  results: { opId: string; outcome: 'applied' | 'duplicate' | 'rejected'; error?: string }[];
  state: ScoringState;
}
interface ScoringState {
  revision: number;
  status: FixtureStatus;
  period: number;
  running: boolean;
  periodEnded: boolean;
  elapsedMs: number;
  serverNow: string;
  anchorAt: string;
  homeScore: number;
  awayScore: number;
  resultSource: 'MANUAL' | 'EVENTS' | null;
  officialScore: { home: number; away: number } | null; // of the result; null while there is none
  holder: { deviceId: string; name: string } | null;
  lineups: { home: LineupEntryInput[]; away: LineupEntryInput[] };
  events: EventView[];
  signOffs: { role: SignOffRole; name: string; signedAt: string }[];
}
```

Rules:

- Operations run in order, each in its own transaction together with its `ScoringOp` row. A known `opId` is `duplicate` and changes nothing; if it was rejected before, it is `rejected` again with the same key.
- A 4xx rule failure is `rejected` and the next operation runs. Anything else aborts with a 5xx; sending the batch again is safe.
- The first phone to send anything but a lineup holds the match. Batches that are empty or hold only lineups (a team manager's) neither take the match nor are refused. Any other phone gets 409 `scoring.takenOver` with `details.holderName` before any operation runs, unless `takeOver` is true. The holder is released by `finish`.
- `clock` sets a SCHEDULED fixture LIVE. `anchorAt` is the server's time minus how long ago the phone says it was (`sentAt - at`, never negative).
- `finish` stops the clock and makes the result from events. It is rejected with `scoring.resultEntered` when an admin typed a result by hand. A repeated `finish` recalculates.
- `signOff` before the match is COMPLETED is rejected with `scoring.notFinished`; the same role signing again replaces the name. It carries the score that was signed, and is rejected with `scoring.otherScore` when that is not the score of the official result.
- An event with `replaces` is a correction: the void of the replaced event comes just before it. It is rejected with `scoring.eventRemoved` when that event was voided by anyone else, or was already corrected, and so is a correction of a correction that was rejected for that.
- Actions that arrive after a finish change the live score, not the result: `officialScore` stays until the match is finished again.

- [ ] **Step 1: Failing tests.**
  - `a whole match in one batch`: lineups, clock, 2 goals, half time, a void, finish → COMPLETED, right score, stats and one standings job
  - `the same batch twice changes nothing the second time`: all `duplicate`, the same revision, the same audit count
  - `two identical batches at once apply once`
  - `a rejected operation does not stop the ones after it`
  - `a second phone is refused, then takes over, and the first is refused`
  - `a team manager's lineup neither takes the match nor is refused`
  - `a typed result is not overwritten by finish`; `a postponed match rejects everything but lineups and keeps its status`
  - `the clock is anchored correctly for a phone whose time is 3 hours wrong`
  - `a team manager may set lineups; an event from one is rejected with orgs.forbidden`
  - `the pack holds no date of birth`: search the raw body for the seeded date
  - `101 operations are refused with 400`; `an operation naming another organisation's player is rejected`
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- scoring tenancy`. Expected: FAIL with 404s.
- [ ] **Step 3: Implement** with Task 2's inner functions; `finish` bumps the division before it locks the fixture. SDK: `api.scoring.{fixtures, pack, sync}`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): offline scoring sync, applied exactly once`

---

### Task 5: Phones as clients, and limits that suit mobile networks

**Files:**

- Create: `apps/api/src/devices/{devices.module,devices.controller,devices.service,device-auth}.ts`, `packages/sdk/src/devices.ts`
- Modify: schema (migration `phase4_devices`), `apps/api/src/public/rate-limit.guard.ts`, `config.ts`, `packages/sdk/src/public.ts`, `docs/architecture/tenancy.md`
- Test: `apps/api/test/devices.e2e-spec.ts`, `rate-limit.guard.spec.ts`

**Interfaces (Produces):**

- `Device` (not a tenant model): `secretHash`, `platform` (`ios | android`), `pushToken String? @unique`, `locale`, `lastSeenAt`
- `Follow` (tenant model): `deviceId`, `kind` (`TEAM | COMPETITION | FIXTURE`), `targetId`, with `@@unique([deviceId, kind, targetId])` and `@@index([organisationId, kind, targetId])`
- `POST /v1/devices` `{ platform, locale }` → `{ deviceId, secret }`. All other device routes, and optionally every public route, take the header `x-device: <deviceId>.<secret>`.
- `PATCH /v1/devices/me` `{ pushToken?: string | null; locale? }`; `DELETE /v1/devices/me` deletes the phone and its follows
- `GET /v1/devices/me/follows` → `Follow[]`; `PUT` the same path with `{ follows: { slug: string; kind; targetId }[] }` (at most 200) replaces them. Unknown, unpublished or archived targets are left out of the answer.
- `DeviceAuth.verify(header: unknown): Promise<string | null>`, remembered for 60 seconds in the process
- `createPublicClient` gains `deviceCredential?: () => MaybePromise<string | null>`

- [ ] **Step 1: Failing tests.**
  - `two phones behind one address each get the full limit`: with `PUBLIC_RATE_LIMIT=5`, 5 requests each pass and the 6th of either is 429
  - `a wrong secret counts against the address, not the phone`
  - `registering is limited per address`; `a push token moves to the phone that registered it last`
  - `follows of an unpublished site are dropped`; `a phone cannot read another's follows`
  - `deleting the phone deletes its follows`; `the secret is stored only as a hash`
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- devices`. Expected: FAIL.
- [ ] **Step 3: Implement.** The secret is 32 random bytes in base64url, kept as SHA-256 like refresh tokens. Follow writes use the scoped client of each organisation.
- [ ] **Step 4: Run** `pnpm --filter @ss/api test && pnpm --filter @ss/api test:e2e -- devices public tenancy`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): anonymous phones with their own limits and follows`

---

### Task 6: Live scores

**Files:**

- Create: `apps/api/src/live/{live.module,live-publisher.service,live-view.service,live.gateway}.ts`, `packages/sdk/src/live.ts`
- Modify: `apps/api/src/public/{views,public-matches.service}.ts`, write services (publish after commit), `docs/public-api.md`
- Test: `apps/api/test/live.e2e-spec.ts`, `public-sweep.e2e-spec.ts`

**Interfaces (Produces):**

- `PublicFixture` gains `live: PublicLive | null`, set only while LIVE: `{ home: number; away: number; period: number; running: boolean; periodEnded: boolean; elapsedMs: number; asOf: string }`. `asOf` is the server's time when `elapsedMs` was true. A running clock with no update for 3 hours is given as stopped. It also gains `revision: number` (0 before anything is scored), so that an app never replaces newer data with an older cached answer.
- `LivePublisher.changed(orgId: string, fixtureId: string): void` publishes to the Redis channel `<QUEUE_PREFIX>:live`; never throws
- Socket.IO at path `/v1/live`: `watch { slug, fixtureIds }` (at most 50 per socket) acknowledges `{ ok: true } | { error: string }` and sends each match at once; `unwatch { fixtureIds }`; the server sends `match: LiveMatch = { slug: string; fixture: PublicFixture; lineups: PublicMatch['lineups']; timeline: PublicTimelineEvent[] }`
- SDK: `createLiveClient({ baseUrl, deviceCredential, onMatch, onStatus }): { watch(slug, ids): void; unwatch(ids): void; close(): void }`, which watches again after every reconnect

- [ ] **Step 1: Failing tests** with a listening server and real Redis.
  - `a goal reaches a watcher within 2 seconds`, with score, clock and timeline
  - `a watcher on a second API process gets it too`: two apps, one Redis
  - `ten changes in a burst build the view at most twice`, and the last message has the final score
  - `an unpublished site sends nothing more`; `an unknown slug answers sites.notFound`
  - `scoring works while Redis is down`: the sync succeeds within its usual time
  - `a match that kicked off yesterday and is still live is in the upcoming view`; one from 25 hours ago is not
  - sweep: live messages join the private-value search
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- live public-sweep`. Expected: FAIL.
- [ ] **Step 3: Implement.** The gateway builds a match only when somebody in its process watches it, at most every 250 ms per match, always through `PublicSiteCtx`, which checks publication again. Sockets are limited to 3 per phone and 500 per address. Shutdown closes the sockets before Redis.
- [ ] **Step 4: Run** `pnpm --filter @ss/api test:e2e -- live public`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): live scores over websockets`

---

### Task 7: Offline scoring core

**Files:** Create `packages/scoring/` (as other packages) with `src/{types,store,project,clock,sync,index}.ts` and a test for each. Tests run the real SQL on Node's built-in `node:sqlite`.

**Interfaces (Produces):**

- `NewOp`: a `ScoringOp` (Task 4) without `opId` and `at`. `ClockState = { period: number; running: boolean; periodEnded: boolean; elapsedMs: number; anchorAt: number }`, with `anchorAt` in the phone's own time.
- `LocalEvent = { opId: string | null; eventId: string | null; type: string; side: 'home' | 'away'; playerId: string | null; secondaryPlayerId: string | null; period: number; clockMs: number; minute: number; added: number; sent: boolean }`
- `SqlDb`: the part of expo-sqlite's async database that is used: `execAsync`, `runAsync`, `getFirstAsync`, `getAllAsync`, `withTransactionAsync`
- `openStore(db: SqlDb): Promise<ScoringStore>` creates or upgrades tables (`PRAGMA user_version`)
- `ScoringStore`: `savePack(userId, orgId, pack)`, `pack(fixtureId)`, `packs(userId)`, `add(userId, fixtureId, op: NewOp): Promise<ScoringOp>` (assigns `opId` and `at`), `pending(fixtureId)`, `settle(fixtureId, results, state)`, `problems(fixtureId)`, `dismissProblem(opId)`, `unsentCount(userId)`, `purge(userId, olderThanDays)`
- `project(def, pack, pending): LocalMatch = { status; clock: ClockState; score: { home: number; away: number }; lineups; onField; timeline: LocalEvent[]; summary: MatchSummary | null; problem: string | null; signOffs }`
- `clockAt(clock, now: number): { period: number; elapsedMs: number; clockMs: number; label: string }`; the label is `47:10` counting up, and time left counting down, never below `00:00`
- `syncMatch({ store, api, deviceId, fixtureId, userId, takeOver?, now }): Promise<SyncOutcome>`, one of `'synced' | 'offline' | 'signedOut' | 'forbidden' | { takenOverBy: string }`. One run at a time per match; batches of 100.

- [ ] **Step 1: Failing tests.**
  - `an answer lost after the server applied it does not double a goal`: a fake API applies, then throws; the next run settles everything as duplicate
  - `closing and reopening the database keeps the clock and every operation`
  - `the clock is right after 20 minutes closed`; `pausing and resuming adds up`
  - `the projection equals the server's state after syncing`, for a recorded match of each of the four sports
  - `a rejected operation leaves the queue, disappears from the score and is listed as a problem`
  - `operations added during a sync go out in the next batch, in order`
  - `401, 403, 409, 429, 500 and no network each keep every operation`
  - `one user's operations are never sent as another's`
  - `purge keeps matches with unsent operations or problems`
  - `a level basketball match gives problem results.drawNotAllowed instead of a finish`
- [ ] **Step 2: Run** `pnpm --filter @ss/scoring test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `settle` saves the server state and removes the operations in one transaction. Nothing is held only in memory.
- [ ] **Step 4: Run** `pnpm --filter @ss/scoring test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(scoring): offline match store, projection and sync`

---

### Task 8: The app: shell, sign-in and choosing a match

**Files:** Create `apps/mobile` (Expo Router, TypeScript, jest-expo): `app.config.ts`, `app/_layout.tsx`, `app/(tabs)/{_layout,index,find,score,settings}.tsx`, `app/sign-in.tsx`, `src/{theme,i18n}.ts`, `src/session/`, `src/api/`, `src/ui/`; Modify `.github/workflows/*.yml` only if the new package is not picked up by turbo, `docs/local-setup.md`

**Interfaces (Produces):**

- App name "SportsScore", scheme `sportsscore`, identifier `app.sportsscore.mobile` on both platforms. The identifier cannot change after the first store upload, so the user confirms it before then.
- `useSession(): { user: Me | null; orgs: OrgWithRoles[]; signIn(email, password): Promise<void>; signOut(): Promise<void>; api: ApiClient }`; `usePublicApi(slug: string)`; `useStore(): ScoringStore`; `useOnline(): boolean`
- `ui/`: `Screen`, `Button`, `ListRow`, `Banner`, `Empty`, `TeamBadge`, `ConfirmSheet`
- Scripts: `start`, `ios`, `android`, `test`, `lint`, `typecheck`, and `build` = `expo export --platform all --output-dir dist`, which proves that both platforms bundle

- [ ] **Step 1: Failing component tests.**
  - `signing in keeps the tokens in SecureStore only`; `a wrong password shows the translated message`
  - `a network failure while refreshing keeps the user signed in`; only a refused refresh signs out
  - `signing out with unsent actions asks first, and says how many`: the choices are "Send now", "Delete them" and "Cancel"
  - `the score tab lists today's matches first and works offline from the last list`
  - `a member without a scoring role sees why the list is empty`
  - `app.config` in a production build (`APP_ENV=production`) throws without `EXPO_PUBLIC_API_URL` and for an `http://` address; any other build falls back to `http://localhost:4000`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Create with `create-expo-app`, delete its sample screens, then `pnpm expo install` each library. Opening a match online saves its pack; matches starting within 24 hours are saved in the background. Packs older than 14 days are purged at start.
- [ ] **Step 4: Run** `pnpm --filter @ss/mobile test && pnpm --filter @ss/mobile build && pnpm lint && pnpm typecheck`. Expected: PASS, and both bundles written.
- [ ] **Step 5: Check by hand** in the iOS Simulator: `pnpm --filter @ss/mobile ios`, sign in as a seeded scorer, see today's match.
- [ ] **Step 6: Commit** `feat(mobile): app shell, sign-in and match list`

---

### Task 9: Scoring screens

**Files:** Create `apps/mobile/app/scoring/[orgId]/[fixtureId]/{index,lineups,live}.tsx`, `apps/mobile/src/scoring/{useMatch,SyncBadge,ActionPad,PlayerPicker,ClockBar,TimelineList,EventEditor}.tsx`

**Interfaces:**

- Consumes: Task 7's store, `project`, `clockAt`, `syncMatch`; Task 8's `ui/` and `useSession`
- Produces: `useMatch(fixtureId): { match: LocalMatch; act(op: NewOp): Promise<void>; undo(): Promise<void>; sync: SyncView }`

Behaviour:

- **Lineups:** starts from the last lineup, else the squad. Tap to cycle starting, bench, out. Shirt numbers and positions can be edited. Netball asks for seven bibs.
- **Live:** clock bar, score, one large button per action of the sport for each team, then the player picker showing who is on the field. A goal takes two taps: action, player. The clock time is taken at the first tap. An assist is an optional third tap.
- **Clock:** Start, Pause, End period, Start next period, Extra time (only for sports that have it), and "Set clock". The screen stays awake.
- **Undo** removes the latest action not yet voided, for as long as the match is open. Tapping a timeline row edits it, which voids it and logs a corrected one at the same time of play.
- **Sync badge:** "Saved on this phone · 3 to send", "Up to date", or "Needs attention". It never blocks scoring. Sending is tried after each action, on reconnect, on returning to the app, and every 15 seconds while anything waits.

- [ ] **Step 1: Failing component tests.**
  - `a goal is on screen and in the database before any request is made`
  - `the time of a goal is when the action was tapped, not when the player was chosen`
  - `undo twice removes the last two actions`; `editing the scorer keeps the minute`
  - `players who are off or sent off are not offered`; `netball offers only GS and GA for a goal`
  - `a double tap logs one goal`
  - `taking over asks first and names the other scorer`
  - `a rejected action is explained in words, with Dismiss`
  - `at twice the font size every action button is reachable`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Team names and colours come from the pack. Every button's accessibility label names team and action.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Check by hand** in the simulator: score part of a football and a netball match, stop the API, continue, force-quit, reopen: clock and actions are right.
- [ ] **Step 6: Commit** `feat(mobile): lineups and live scoring`

---

### Task 10: Full time: report, sign-off and result picture

**Files:** Create `apps/mobile/app/scoring/[orgId]/[fixtureId]/{report,sign-off}.tsx`, `apps/mobile/src/scoring/{MatchReport,ResultCard,share}.tsx`

**Interfaces (Produces):** `ResultCard({ card, official }: { card: ResultCardData; official: boolean })`, where `ResultCardData = { competition: string; home: { name; logoUrl }; away: { name; logoUrl }; homeScore: number; awayScore: number; date: string; venue: string | null; scoringTimes: { home: string[]; away: string[] } }`. The type has no field that could hold a player's name. `shareResult(card, official, onOpen): Promise<void>` makes a 1080 × 1350 PNG and opens the share sheet. The picture of a result that is not official says so.

- [ ] **Step 1: Failing component tests.**
  - `finishing asks first and shows the score`; `a level basketball match offers overtime instead`
  - `the report is complete with no connection`: score by period, timeline, lineups, minutes and stats per player
  - `the result picture shows no player's name`: render with a named scorer and search the tree
  - `a sign-off works offline and is sent later`; `correcting a goal afterwards clears the sign-offs, after a warning`
  - `a typed result on the server is explained`: "An admin has already entered a result"
  - `the picture works without logos and with names of 40 characters`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.** A correction after full time adds a new `finish`. Basketball and netball leave `scoringTimes` empty.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Check by hand** in the simulator: finish a match, share the picture, and see the result and table on the web.
- [ ] **Step 6: Commit** `feat(mobile): match report, sign-off and result picture`

---

### Task 11: Finding clubs, and leaders

**Files:** Create `apps/api/src/public/{public-directory,public-leaders}.{controller,service}.ts`; Modify `packages/sdk/src/public.ts`, `docs/public-api.md`; Test `apps/api/test/public.e2e-spec.ts`, `public-sweep.e2e-spec.ts`, `public-docs.e2e-spec.ts`

**Interfaces (Produces):**

- `GET /v1/public/directory?q=&cursor=&limit=` → `{ items: { slug; name; type: OrgType; logoUrl: string | null }[]; nextCursor: string | null }`. Published only, by name; every word of `q` (at most 100 characters) must match.
- `GET /v1/public/sites/:slug/divisions/:id/leaders` → `{ boards: { stat: string; labelKey: string; rows: { rank: number; player: PublicPlayer; team: PublicTeamRef; value: number }[] }[] }`: the sport's `leaders`, top 20, equal values sharing a rank, zero left out

- [ ] **Step 1: Failing tests.**
  - `the directory lists published sites only`, and an unpublished one disappears
  - `leaders add up every match of the division`; `ties share a rank: 1, 2, 2, 4`
  - `a player who may not be named is left out, and ranks do not show the gap`
  - `with player names off, boards are empty`
  - sweep and docs tests include both routes
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- public`. Expected: FAIL.
- [ ] **Step 3: Implement.** Names go through `loadPublicPlayers` before ranking.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): public directory and leaders`

---

### Task 12: Fan screens

**Files:** Replace Task 8's placeholders `apps/mobile/app/(tabs)/{index,find}.tsx`; Create `app/org/[slug].tsx`, `app/team/[slug]/[teamId].tsx`, `app/match/[slug]/[fixtureId].tsx`, `app/news/[slug]/[postSlug].tsx`, `apps/mobile/src/fan/{useFollows,useLive,useCached,MatchCard,Table,Leaders}.tsx`

**Interfaces (Produces):** `useFollows(): { follows: Follow[]; isFollowing(kind, id): boolean; toggle(f): Promise<void> }`, saved on the phone first and sent when possible; `useCached<T>(key, load): { data: T | null; staleSince: Date | null; refresh(): void }`; `useLive(slug, ids)`.

Screens: Home (live now, today, next, latest results of what is followed; a first-time screen that leads to Find), Find, organisation (matches, tables, leaders, news), team, match (live score, clock, timeline, lineups) and news. All use the public API only.

- [ ] **Step 1: Failing component tests.**
  - `a live message updates score and timeline without a reload`; `an older message never replaces a newer one`
  - `the clock counts on between messages`; it stops when `running` is false
  - `when the socket is down, live matches are fetched every 30 seconds`, and not in the background
  - `with no connection the last data shows with its age`; `a first visit with no connection explains itself`
  - `a site unpublished since the last visit is removed from Home, with a message`
  - `an unnamed player shows as a shirt number, or "Player"`
  - `times show in the organisation's timezone`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `fixture.revision` decides which of two answers is newer, from the socket or from a request. The socket is open only while a watched match is on screen and the app is in front.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Check by hand:** score on one simulator, watch on another.
- [ ] **Step 6: Commit** `feat(mobile): follow teams, live matches, tables and news`

---

### Task 13: Sending notifications

**Files:** Create `packages/jobs/src/notifications.ts`, `apps/worker/src/notify/{notify,message,push-sender,receipts}.ts`, `apps/api/src/live/notify-queue.service.ts`; Modify `apps/worker/src/{config,main}.ts`; Test `apps/worker/test/notify.test.ts`, `apps/api/test/scoring.e2e-spec.ts`

**Interfaces (Produces):**

- `NotifyJob = { organisationId: string; fixtureId: string; kind: 'lineups' | 'kickoff' | 'score' | 'periodEnd' | 'fullTime'; marker: string; at: string }` (`at`: when it happened, by the server's clock), queue `notifications`, job id `notify-<fixtureId>-<kind>-<marker>`, delay 20 seconds, finished ids kept for an hour. The marker is `<home>-<away>` for a score, the period for a period end, else `once`.
- `buildMessage(kind, match, locale): { title: string; body: string }`; `match` has no players
- `PushSender = { send(messages: PushMessage[]): Promise<PushTicket[]>; receipts(ids: string[]): Promise<Record<string, PushReceipt>> }`, with `LogPushSender` and `ExpoPushSender(fetch, accessToken?)`

- [ ] **Step 1: Failing tests.**
  - `a goal undone before the job runs is not announced`; `two quick goals announce 2–0 only`
  - `basketball scores are not announced; period ends are`
  - `a match synced hours later announces only full time`; anything more than 10 minutes old is skipped, and full time more than 12 hours old
  - `someone following both teams gets one message`
  - `each phone gets its own language`; `an unpublished site announces nothing`
  - `a phone whose app was removed loses its token`: `DeviceNotRegistered` in a ticket or a receipt
  - `250 phones make 3 requests, and a failed one is retried alone`
  - `with a named scorer, no message contains the name`; `tokens are never logged`
- [ ] **Step 2: Run** `pnpm --filter @ss/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The API queues after commit. The job reads the match again and does nothing if the marker is no longer true. It makes one follow-up job per 100 phones, and one that reads receipts 15 minutes later.
- [ ] **Step 4: Run** `pnpm --filter @ss/worker test && pnpm --filter @ss/api test:e2e -- scoring`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(worker): match notifications`

---

### Task 14: Receiving notifications

**Files:** Create `apps/mobile/src/push/{register,open}.ts`; Modify `app/_layout.tsx`, `app/(tabs)/settings.tsx`, `docs/local-setup.md`

**Interfaces (Produces):** `enablePush(): Promise<'on' | 'denied' | 'unavailable'>`; `linkFor(data: unknown): string | null`, which returns only `/match/<slug>/<fixtureId>` for a well-formed pair.

- [ ] **Step 1: Failing component tests.**
  - `permission is asked on the first follow, after a sentence saying why, never at start`
  - `saying no keeps the follow`, and Settings then explains how to turn them on
  - `a build without push credentials says unavailable and keeps working`
  - `tapping a notification opens its match, also from a closed app`
  - `a notification with an odd address opens Home`
  - `turning notifications off removes the token from the server, later if offline`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.** One Android channel, "Match updates". Settings also has language, "Delete my data on this phone" (calls `DELETE /v1/devices/me`) and the app version. `local-setup.md` gives the steps for Expo and Firebase credentials.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Check by hand:** `xcrun simctl push booted app.sportsscore.mobile <payload.json>` opens the match.
- [ ] **Step 6: Commit** `feat(mobile): match notifications`

---

### Task 15: Live scores on the website

**Files:** Modify `apps/web/components/site/MatchStatus.tsx` and the match, fixture-list and scoreboard components, `apps/web/lib/embed-data.ts`, the admin match page and its actions; Test `apps/web/e2e/{site-matches,embed,league}.spec.ts`

- [ ] **Step 1: Failing tests.**
  - `a live match shows its score and "Live, 2nd half" on the site, match page and scoreboard`, without JavaScript
  - `a match live since before midnight stays on the scoreboard`
  - `the admin match page says who is scoring, and shows events and sign-offs`
  - `typing a result while a phone is scoring asks for confirmation first`
- [ ] **Step 2: Run** `pnpm --filter @ss/web test:e2e -- site-matches.spec.ts embed.spec.ts league.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** from `PublicFixture.live`. The minute is left out, because a cached page would show a wrong one.
- [ ] **Step 4: Run** the same command, then `pnpm --filter @ss/web build`. Expected: PASS, and every `/site` and `/embed` route still at most 130 kB.
- [ ] **Step 5: Commit** `feat(web): live scores and scorer details`

---

### Task 16: Whole journey on both platforms

**Files:** Create `apps/mobile/e2e/{run-e2e,seed}.mjs`, `apps/mobile/e2e/flows/{score-offline,fan-live}.yaml`, `.github/workflows/mobile.yml`; Modify `docs/local-setup.md`, `docs/public-api.md`

**Interfaces (Produces):** `pnpm --filter @ss/mobile e2e:ios` and `e2e:android`. The script starts its own API and worker, adds unique data to the dev database, installs a release build, runs the flows, and stops only what it started. It is not part of `pnpm test:e2e`.

- [ ] **Step 1: Write the flows.**
  - `score-offline`: sign in, open a football match, confirm lineups, start, log a goal; the script stops the API; log a second goal, undo it, log another, force-quit, reopen, finish; the script starts the API; wait for "Up to date". The script then asserts through the API: COMPLETED, 2–0, two events not voided, table updated, no doubles.
  - `fan-live`: find the league, follow a team, open the match; the script logs a goal through the API; the new score appears within 5 seconds.
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile e2e:ios`. Fix what it finds, with a component or package test for each bug. Expected: both flows PASS.
- [ ] **Step 3: Add `mobile.yml`:** on pull requests and `main`, for changes under `apps/mobile`, `apps/api`, `apps/worker` or `packages`. It builds a release APK, runs both flows on an Android emulator, and keeps the APK for 7 days. The APK points at the test API and is signed with the debug key, so it is for trying out, not publishing.
- [ ] **Step 4: Update the docs:** running the app on a simulator and on a phone in the same Wi-Fi, the new variables, sockets and `x-device` for API users.
- [ ] **Step 5: Run** from the root: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build`. Expected: exit 0.
- [ ] **Step 6: Commit** `test(mobile): offline scoring and live fans on iOS and Android`

---

## Done when

- The root command in Task 16 and `e2e:ios` pass locally, and both GitHub workflows are green on the pull request.
- A match scored with no connection reaches the result, table, stats, site and a watching fan with nobody typing it again.
- The privacy sweep covers the new routes and live messages.

## Before going live (not part of this build)

- Everything in Phase 3's list, plus: a proxy that passes websockets through, and HTTPS for the API.
- Expo, Firebase, Apple and Google accounts; one real push to an iPhone and an Android phone.
- Store listings: privacy answers, screenshots, a support address, and final confirmation of the app identifier.
- Try a real match on a cheap Android phone on a real pitch, in sunlight and with poor signal.
- Have the children's-privacy rules checked for the stores as well as for the Cyber and Data Protection Act.
