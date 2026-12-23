# Phase 2: Core Sports Data + Sport Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A league or club admin can set up teams, players and venues, create a competition in football, rugby, netball or basketball, generate a round-robin fixture list, enter results, and see the league table update automatically. Every match also captures the data fantasy needs later.

**Architecture:**
- **Sport engine:** pure, I/O-free TypeScript in `packages/sport-engine`. It holds the `SportDefinition` contract, a safe equation language, a generic timed-event match reducer, standings with tie-breakers, and a round-robin generator.
- **Sports:** each sport is its own package under `packages/sports/<sport>`. They are collected in a registry, `@ss/sports`.
- **API:** the NestJS API stores competition data in new tenant models. Every model is scoped by `organisationId`, and composite foreign keys keep cross-row references inside one org.
- **Standings:** results bump a per-division version and enqueue a BullMQ job. The new `apps/worker` recomputes the table and writes a snapshot.
- **Web:** the Next.js admin reaches all of this through `@ss/sdk`.

**Tech Stack:** Node 24, TypeScript 5 strict, pnpm 9, Turborepo, NestJS 10, Prisma 5, PostgreSQL 16 (Homebrew, port 5433), Redis 7, BullMQ 5, Zod 3, Next.js 15, Vitest (packages and worker), Jest + Supertest (api), Playwright (web).

**Spec:** `docs/superpowers/specs/2026-12-21-sports-saas-design.md`. Phase 2 corresponds to "Delivery phases → 2. Core data + sport engine". Phase 1's plan, `docs/architecture/tenancy.md` and `docs/superpowers/phase1-rulings.md` describe what this builds on.

## Global Constraints
- Every Phase 1 constraint still holds: strict TS with no `any` in exported signatures, UTC `timestamptz` storage, i18n for every user-facing string (`en` default; `sn` and `nd` fall back to `en`), and secrets only from env.
- **Tenancy (`docs/architecture/tenancy.md` is binding):**
  - Every new model carries `organisationId` and is added to `TENANT_MODELS`.
  - Every `/v1/orgs/:orgId/...` route uses `OrgAccessGuard` and `@OrgDb()`, and is added to the `routes` table in `apps/api/test/tenancy.e2e-spec.ts`.
  - A reference to another tenant row (team, player, venue, division, fixture) is a **composite foreign key** `(organisationId, xId) → X(organisationId, id)`. Each referenced model declares `@@unique([organisationId, id])`.
- **Sport-neutral storage:** no sport names or sport-specific columns in the Prisma schema. Sports are referenced by key string (`football`, `rugby`, `netball`, `basketball`). Sport-specific values live in validated JSON. Adding a sport means a new package plus a registry entry, with **no migration**.
- **Engine purity:** `packages/sport-engine` and `packages/sports/*` must not import Prisma, Nest, `fetch`, `fs` or `process`, and must not call `Date.now()` or `new Date()` without arguments. Time arrives as arguments.
- **Equation safety:** the equation language never uses `eval`, `Function`, `vm`, or property access on user-named keys of ordinary objects. Variables are looked up in a `Map`.
- **Kickoff times:**
  - Kickoffs are stored as UTC `kickoffAt`.
  - Admins enter a local date and time, which is converted using the org country's `timezone` (ZW = `Africa/Harare`).
  - Times are shown with `formatInZone`.
- **Role sets** (in `apps/api/src/orgs/role-grants.ts`):
  - `ADMIN_ROLES = OWNER, LEAGUE_ADMIN, CLUB_ADMIN`
  - `RESULT_ROLES = ADMIN_ROLES + SCORER`
  - `LINEUP_ROLES = ADMIN_ROLES + TEAM_MANAGER + SCORER`
  - Any member may read.
- **Error keys:**
  - API errors return i18n keys shaped `area.reason` that match `^[a-z]+(\.[A-Za-z]+)+$`, with no digits or underscores, because the SDK's `I18N_KEY` filter depends on that.
  - New areas are `sports`, `venues`, `teams`, `players`, `competitions`, `seasons`, `divisions`, `fixtures`, `results`, `standings` and `equations`.
  - Every key the API throws exists in `packages/i18n/src/locales/en.json`.
- **Pagination:** the players and fixtures lists accept `?cursor=<id>&limit=<1..100, default 50>` and return `{ items, nextCursor: string | null }`. Other lists return plain arrays.
- **Local test data:**
  - API e2e uses `sportsscore_test`.
  - Worker integration tests also use `sportsscore_test`, through `assertSafeTestDatabaseUrl`.
  - Playwright uses the dev DB with unique data and never resets it.
- **Decisions taken for this plan** (builder's calls, flagged to the user):
  1. **Teams are owned by the org that creates them.** A league can create its participating teams itself, and a club creates its own teams and opponents. Linking a club-owned team into another org's league ("club → league registration") is deferred to the registrations work (Phase 5/6). No cross-org reads in Phase 2.
  2. **Web result entry is final-score entry with each sport's side fields**, such as rugby tries. Event-by-event logging exists in the API for the Phase 4 mobile scorer. The web timeline and box-score UI is Phase 3.
  3. **Out of scope:** staff, CSV import, duplicator, transfers, tournaments/brackets, cricket, leaderboard UI, and linking players to user accounts.
  4. Rugby means rugby union scoring (sevens uses the same rules with shorter periods via a season override later).

## Review Focus
1. **Cross-tenant references:** creating a fixture, division entry, squad member, lineup entry or match event with a team, player, venue or division id from another org returns **404 `<area>.notFound`**. The DB composite FK rejects it even if a service check is bypassed.
2. **Odd team counts and round-robin fairness:**
   - With 5 teams, every team gets exactly one bye per cycle.
   - No team plays itself or plays twice in a round.
   - Every pair meets exactly once (twice in a double round, with home and away swapped).
   - Home/away counts per team differ by at most 1 in a single round.
3. **Result corrections and stale workers:**
   - Re-entering or voiding a result recomputes the table without double counting.
   - Postponed, cancelled and abandoned fixtures never count.
   - A snapshot computed from an older version never overwrites a newer one.
4. **Ties:**
   - A 3-way tie on points is broken by head-to-head among exactly the tied teams (points, then score difference, then score for).
   - If still tied, the order is by team name, which is deterministic.
   - Teams with no matches appear with zeros.
5. **Hostile or broken equations:** inputs such as `constructor`, `__proto__`, `process.exit()`, `1/0`, `W/P` with `P=0`, 600-character input, 40-deep parentheses and unknown variables either fail at compile time with an `EquationError` that has a 0-based `position`, or evaluate to a finite number. Code never runs.

---

## File Structure
```
pnpm-workspace.yaml                       + "packages/sports/*"
packages/core/src/time.ts                 + localDateTimeToUtc
packages/sport-engine/                    @ss/sport-engine
  src/types.ts          SportDefinition, ActionType, TableConfig, SideResult, MatchEventInput, PlayerLine, ...
  src/equation.ts       compileEquation, EquationError
  src/match.ts          reduceMatch (generic timed-event reducer), sideResultSchema
  src/standings.ts      computeStandings
  src/round-robin.ts    roundRobin
  src/registry.ts       createSportRegistry, validateDefinition
  test/*.test.ts        incl. test-sport.test.ts (extensibility check)
packages/sports/football|rugby|netball|basketball/   @ss/sport-<key>: src/index.ts + test/golden.test.ts
packages/sports/registry/                 @ss/sports: SPORTS registry of the four
packages/jobs/                            @ss/jobs: queue names, payload types, job ids
packages/db/prisma/schema.prisma          + Venue, Team, Player, Competition, Season, Division, DivisionEntry,
                                            SquadMember, Fixture, LineupEntry, MatchEvent, PlayerMatchStat,
                                            StandingsSnapshot, StandingAdjustment
apps/api/src/sports/   sports.module, sports.controller (GET /v1/sports), SPORT_REGISTRY provider
apps/api/src/club/     venues, teams, players: controller + service + dto
apps/api/src/competitions/  competitions, seasons, divisions, entries, squads, fixtures: controller + service + dto
apps/api/src/matches/  lineups, events, results, standings, adjustments; standings-queue.service.ts
apps/worker/           @ss/worker: src/main.ts, src/recompute.ts, test/recompute.test.ts
packages/sdk/src/      + venues, teams, players, sports, competitions, fixtures, standings clients and types
apps/web/app/[locale]/orgs/[orgId]/       layout (nav), teams, players, venues, competitions/..., fixtures/[fixtureId], divisions/[divisionId]/...
apps/web/e2e/league.spec.ts
```

---

### Task 1: Sport engine contract and safe equations

**Files:**
- Create: `packages/sport-engine/` (package.json named `@ss/sport-engine`, copying `@ss/core`'s scripts, tsconfigs and vitest; dependency `zod`)
- Create: `src/types.ts`, `src/equation.ts`, `src/index.ts`
- Test: `test/equation.test.ts`

**Interfaces (Produces):**
- `src/types.ts` (exact names; later tasks rely on them):
  - `SideResult = { score: number } & Record<string, number>`
  - `Outcome = 'W' | 'D' | 'L'`
  - `ActionType = { key; labelKey; requiresPlayer: boolean; secondary: 'assist' | 'subOn' | null; substitution?: true; sendOff?: true; effects: { score?: number; opponentScore?: number; side?: Record<string, number>; player?: Record<string, number>; secondaryPlayer?: Record<string, number> } }`
  - `Position = { key; labelKey; group: string }`
  - `TableColumn = { key; labelKey; kind: 'sum' | 'derived' | 'gamesBack'; expr?: string; format: 'int' | 'dec1' | 'dec3' }`
  - `SortKey = { column: string; dir: 'asc' | 'desc' } | { tieBreaker: 'h2h' | 'name' }`
  - `TableConfig = { columns: TableColumn[]; sort: SortKey[] }`
  - `MatchEventInput = { id: string; seq: number; type: string; side: 'home' | 'away'; playerId?: string; secondaryPlayerId?: string; clockMs: number; voided?: boolean }` (`clockMs` is cumulative from kickoff)
  - `LineupInput = { playerId: string; starter: boolean; position?: string }`
  - `PlayerLine = { playerId; side; position?: string; minutesPlayed: number; sentOff: boolean; stats: Record<string, number> }`
  - `MatchSummary = { home: SideResult; away: SideResult; players: PlayerLine[] }`
  - `FantasyContext = { group: string | null; sideConceded: number; outcome: Outcome }`
  - `SportDefinition`:
    - `key: string; version: number; nameKey: string`
    - `periods: { count: number; minutes: number; overtimeMinutes?: number }`
    - `positions: Position[]; actions: ActionType[]; sideFields: string[]; allowsDraw: boolean`
    - `matchVariables(side: SideResult, opp: SideResult): Record<string, number>`
    - `table: TableConfig`
    - `fantasy: { pointsFor(line: PlayerLine, ctx: FantasyContext): number }`
- `compileEquation(src: string, allowed: ReadonlySet<string>): CompiledEquation`, where `CompiledEquation = { evaluate(vars: ReadonlyMap<string, number>): number; variables: ReadonlySet<string> }`
- `class EquationError extends Error { code: 'syntax' | 'unknownVariable' | 'unknownFunction' | 'tooLong' | 'tooDeep'; position: number }`
- Grammar, highest to lowest precedence:
  - Atoms: number literal (`12`, `0.5`), identifier `[A-Za-z][A-Za-z0-9]*`, call `name(args)`, `( expr )`.
  - Operators: unary `-` and `not`; then `* /`; then `+ -`; then `< <= > >= == !=` (yield 1 or 0); then `and`; then `or`.
  - Functions: `if(c,a,b)` (c ≠ 0 → a), `min(a,b,...)`, `max(a,b,...)`, `abs(a)`.
  - Limits: max 500 characters, max nesting depth 32.
  - Division by zero yields 0, and any non-finite result yields 0.
  - Identifiers are resolved against `allowed` at compile time.

- [ ] **Step 1: Failing tests** in `test/equation.test.ts`:
  - `compileEquation('W*3 + D', set(['W','D'])).evaluate(map({W:2,D:1}))` → `7`
  - `'if(TF >= 4, 1, 0)'` with `TF=4` → `1`, `TF=3` → `0`
  - `'L and A - F <= 7'` with `L=1,A=31,F=24` → `1`
  - `'not W or D'` with `W=0,D=0` → `1`
  - `'W / P'` with `P=0` → `0`
  - `'max(1, 2, 3) - min(4, 5) + abs(-2)'` → `1`
  - `'2 + * 3'` throws `EquationError` with `code 'syntax'` and `position 4`
  - `'constructor'`, `'__proto__'` and `'toString'` throw `code 'unknownVariable'` or `'syntax'` (`__` isn't an identifier start)
  - `'process.exit()'` throws `'syntax'`
  - `'eval(1)'` throws `'unknownFunction'`
  - `'1'.repeat(501)` throws `'tooLong'`
  - `'('.repeat(40) + '1' + ')'.repeat(40)` throws `'tooDeep'`
- [ ] **Step 2:** `pnpm --filter @ss/sport-engine test` → FAIL (module missing).
- [ ] **Step 3:** Implement a hand-written tokenizer and Pratt or recursive-descent parser that produces an AST, then evaluate it over a `Map`. Export everything from `src/index.ts`.
- [ ] **Step 4:** Run → PASS. Also run `pnpm typecheck` and `pnpm lint` → PASS.
- [ ] **Step 5:** Commit `feat(sport-engine): sport definition contract and safe equation language`.

### Task 2: Generic timed-event match reducer

**Files:**
- Create: `packages/sport-engine/src/match.ts`
- Test: `packages/sport-engine/test/match.test.ts`, `test/fixtures/mini-sport.ts` (a test-only definition: `goal` gives `score +1` and player `goals +1` with assist `assists +1`; `own-goal` gives `opponentScore +1` and player `ownGoals +1`; `sub` is a substitution with `secondary: 'subOn'`; `red` has `sendOff` and player `reds +1`; 2 periods of 45 minutes)

**Interfaces (Produces):**
- `reduceMatch(def: SportDefinition, input: { lineups: { home: LineupInput[]; away: LineupInput[] }; events: MatchEventInput[] }): MatchSummary`
  - Event handling:
    - Ignores voided events. Processes events in `seq` order.
    - An unknown `type` throws `MatchError('results.unknownAction')`.
    - `requiresPlayer` without `playerId` throws `MatchError('results.playerRequired')`.
    - A player who is not in that side's lineup throws `MatchError('results.playerNotInLineup')`.
  - Scoring:
    - `effects.score` goes to the event's side and `opponentScore` to the other side.
    - `effects.side` keys add to the event side's `SideResult`, which starts with each of `def.sideFields` at 0.
    - `effects.player` and `effects.secondaryPlayer` add to `PlayerLine.stats`.
  - Minutes played:
    - Starters are on from 0. A substitution takes `playerId` off and puts `secondaryPlayerId` on at `clockMs`. `sendOff` takes the player off and sets `sentOff`.
    - Match length is `periods.count * periods.minutes` minutes, extended by `overtimeMinutes` blocks when any event's `clockMs` falls beyond regulation.
    - `minutesPlayed = floor(onMs / 60000)`, capped at match length.
    - Lineup players never brought on get 0 minutes and still appear in `players`.
- `sideResultSchema(def): z.ZodType<SideResult>`: `score` and each side field are integers ≥ 0, with no other keys.
- `class MatchError extends Error { key: string }`

- [ ] **Step 1: Failing tests** with the mini sport:
  - Lineup: home has p1 (starter) and p2 (bench); away has q1 (starter).
  - Events:
    1. `goal home p1 assist none @ 10m`
    2. `sub home p1→p2 @ 60m`
    3. `own-goal away q1 @ 70m`
    4. `goal home p2 @ 80m`
    5. a voided `goal away q1 @ 85m`
  - Expected:
    - `home.score 3`, `away.score 0`
    - p1 `minutesPlayed 60`, `stats {goals:1}`
    - p2 `minutesPlayed 30`, `stats {goals:1}`
    - q1 `minutesPlayed 90`, `stats {ownGoals:1}`
  - Separate tests:
    - A red card at 30m gives `minutesPlayed 30` and `sentOff true`.
    - An event at 100m with `overtimeMinutes 15` extends a starter's minutes to 105.
    - Unknown type throws `results.unknownAction`.
    - A player not in the lineup throws `results.playerNotInLineup`.
    - `sideResultSchema` rejects `{score:-1}`, `{score:1.5}` and `{score:1, extra:2}`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sport-engine): generic timed-event match reducer with minutes played`.

### Task 3: Standings with tie-breakers, splits, form and adjustments

**Files:**
- Create: `packages/sport-engine/src/standings.ts`
- Test: `packages/sport-engine/test/standings.test.ts`

**Interfaces (Produces):**
- `computeStandings(input: { config: TableConfig; variables: (side: SideResult, opp: SideResult) => Record<string, number>; teams: { id: string; name: string }[]; matches: CompletedMatch[]; adjustments?: { teamId: string; column: string; delta: number }[] }): StandingsTables`
  - `CompletedMatch = { id; homeTeamId; awayTeamId; kickoffAt: string /* ISO UTC */; home: SideResult; away: SideResult }`
  - `StandingsTables = { overall: StandingsRow[]; home: StandingsRow[]; away: StandingsRow[] }`
  - `StandingsRow = { position: number; teamId; teamName; values: Record<string, number>; form: Outcome[] /* last 5, newest first */; streak: string /* e.g. 'W3', '' if none */ }`
- Base variables provided for every side: `P=1, W, D, L` (from `score` vs opponent), `F = score`, `A = opp.score`, merged with `variables(side, opp)`, where the sport's keys win.
- Column kinds:
  - `sum` columns add `expr` evaluated per match.
  - Adjustments add `delta` to a `sum` column after summing.
  - `derived` columns evaluate `expr` over the final values of earlier columns, in column order.
  - `gamesBack` is `((leaderW - W) + (L - leaderL)) / 2` against the row ranked first.
- Sorting: apply `config.sort` in order.
  - `h2h` builds a mini-table among exactly the still-tied teams. It compares `PTS` (the column keyed `PTS` must exist), then `F - A`, then `F`, using only matches between those teams.
  - `name` uses `localeCompare(b, 'en')`.
  - Equal rows share nothing: positions are 1..n.
- Splits: the home and away tables apply the same config to home-only or away-only matches.
- Engine-level validation:
  - Every `expr` compiles with `compileEquation` against base + sport variables (sum) or previously declared column keys (derived).
  - Failure throws `EquationError`.
  - The `validateTableConfig(config, variableNames: string[]): void` helper is exported.

- [ ] **Step 1: Failing tests:**
  - Config: `P,W,D,L,F,A` as sum columns, `GD` derived `F - A`, `PTS` sum `W*3 + D`; sort `PTS desc, h2h, GD desc, name`.
  - Matches: X 2–0 Y, Y 1–0 Z, Z 3–1 X, X 1–0 W, Y 1–0 W, Z 1–0 W.
  - Expected order Z, X, Y, W, with `PTS` 6, 6, 6, 0 (Review Focus 4).
  - Unplayed "Bravo" and "Alpha" with no matches → Alpha above Bravo, all values 0, `form []`, `streak ''`.
  - Form and streak: X's results in kickoff order W, L, W → `form ['W','L','W']` newest first, `streak 'W1'`.
  - Adjustment `{teamId: Y, column:'PTS', delta:-3}` → Y `PTS 3`, positioned after X.
  - Home table only counts home matches: X's home P is 2 (vs Y and vs W).
  - `gamesBack`: leader 10–2, other 8–4 → `2`.
  - A derived column referencing a later column throws `EquationError` `unknownVariable`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sport-engine): standings with head-to-head, splits, form and adjustments`.

### Task 4: Round-robin scheduling and local-time conversion

**Files:**
- Create: `packages/sport-engine/src/round-robin.ts`; modify `packages/core/src/time.ts`
- Test: `packages/sport-engine/test/round-robin.test.ts`, `packages/core/test/time.test.ts`

**Interfaces (Produces):**
- `roundRobin(teamIds: string[], opts: { doubleRound: boolean }): { round: number; homeTeamId: string; awayTeamId: string }[]`
  - Uses the circle method. An odd count adds a bye, and bye pairings are omitted.
  - Rounds are numbered from 1.
  - Home/away alternates so each team's home and away counts differ by at most 1 per cycle.
  - The second cycle repeats the first with home and away swapped and rounds offset by `n-1` (or `n` with an odd count).
  - Input order is the seed. The function is deterministic.
  - Fewer than 2 teams, or duplicate ids, throws `RangeError`.
- `localDateTimeToUtc(date: 'YYYY-MM-DD', time: 'HH:mm', timeZone: string): Date` in `@ss/core`, using an Intl offset lookup with no new dependency. An invalid date or time throws `RangeError`.

- [ ] **Step 1: Failing tests:**
  - 4 teams, single round → 3 rounds × 2 fixtures, and every pair exactly once.
  - 5 teams, single round → 5 rounds × 2 fixtures, each team has exactly one bye (it appears in 4 rounds), and no team appears twice in a round (Review Focus 2).
  - 6 teams, double round → 10 rounds, every ordered pair (h, a) exactly once, and per-team home count = 5.
  - Home/away difference ≤ 1 for 4, 5 and 6 teams, single round.
  - `roundRobin(['a'])` throws.
  - `localDateTimeToUtc('2027-03-06','15:00','Africa/Harare').toISOString()` → `'2027-03-06T13:00:00.000Z'`.
  - `('2027-02-30','15:00', …)` throws.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sport-engine): round-robin generator; core local time to UTC`.

### Task 5: Sport packages, registry and extensibility check

**Files:**
- Modify `pnpm-workspace.yaml` (add `packages/sports/*`).
- Create `packages/sports/{football,rugby,netball,basketball}/` (`@ss/sport-football`, `@ss/sport-rugby`, `@ss/sport-netball`, `@ss/sport-basketball`), each with `src/index.ts` exporting its definition and `test/golden.test.ts`.
- Create `packages/sports/registry/` (`@ss/sports`, `src/index.ts`) and `packages/sport-engine/src/registry.ts`.
- Test: `packages/sport-engine/test/test-sport.test.ts`, `packages/sport-engine/test/registry.test.ts`.
- Add the sport name, position, action and column `labelKey`s to `en.json` under `sports.<key>.*`.

**Interfaces (Produces):**
- `createSportRegistry(defs: SportDefinition[]): SportRegistry`, where `SportRegistry = { get(key: string): SportDefinition | undefined; list(): SportDefinition[] }`. It calls `validateDefinition` on each definition:
  - Keys are unique.
  - The `key` matches `^[a-z]+$`.
  - Actions and positions are unique.
  - `table` passes `validateTableConfig` against `P,W,D,L,F,A` plus `matchVariables` keys, probed with zeroed side results.
  - The table includes a `PTS` column.
- `SPORTS: SportRegistry` from `@ss/sports`, holding the four definitions.
- **Definitions (version 1).** Labels use `labelKey: 'sports.<key>.…'`. Each line gives periods, positions (group), actions, side fields, draw rule, table columns, sort and fantasy points.
  - **`football`:**
    - Periods: 2 × 45, overtime 15.
    - Positions: `GK`(GK), `DEF`(DEF), `MID`(MID), `FWD`(FWD).
    - Actions: `goal` (score 1, player `goals`, secondary assist → `assists`), `ownGoal` (opponentScore 1, player `ownGoals`), `penaltyMiss` (player `penaltyMisses`), `yellowCard` (`yellowCards`), `redCard` (sendOff, `redCards`), `save` (`saves`), `substitution`.
    - Side fields `[]`; allowsDraw true.
    - Table: `P W D L F A` (sum), `GD`=`F - A` (derived), `PTS`=`W*3 + D` (sum).
    - Sort: `PTS, GD, F, h2h, name`.
    - Fantasy:
      - Appearance 1 if minutes > 0, 2 if minutes ≥ 60.
      - Goal: GK/DEF 6, MID 5, FWD 4. Assist 3.
      - Clean sheet (minutes ≥ 60 and sideConceded 0): GK/DEF 4, MID 1.
      - Every 3 saves 1. Penalty miss −2. Yellow −1. Red −3. Own goal −2.
  - **`rugby`:**
    - Periods: 2 × 40, overtime 10.
    - Positions: `PROP HOOKER LOCK FLANKER NUMBER8 SCRUMHALF FLYHALF CENTRE WING FULLBACK`. Group `FWD` for the first five, `BACK` for the rest.
    - Actions: `try` (score 5, side `tries` 1, player `tries`), `penaltyTry` (score 7, side `tries` 1, no player), `conversion` (2, `conversions`), `penaltyGoal` (3, `penaltyGoals`), `dropGoal` (3, `dropGoals`), `yellowCard`, `redCard` (sendOff), `substitution`.
    - Side fields `['tries']`; allowsDraw true.
    - `matchVariables` gives `TF = side.tries`, `TA = opp.tries`.
    - Table: `P W D L` (sum), `PF`=`F`, `PA`=`A` (sum), `PD`=`PF - PA` (derived), `TF` (sum), `TB`=`if(TF >= 4, 1, 0)` (sum), `LB`=`if(L and A - F <= 7, 1, 0)` (sum), `PTS`=`W*4 + D*2 + if(TF >= 4, 1, 0) + if(L and A - F <= 7, 1, 0)` (sum).
    - Sort: `PTS, W, PD, TF, h2h, name`.
    - Fantasy: appearance 1, or 2 if ≥ 40 min. Try 10. Conversion 2. Penalty goal 3. Drop goal 3. Yellow −2. Red −5.
  - **`netball`:**
    - Periods: 4 × 15, overtime 7.
    - Positions: `GS GA WA C WD GD GK`, each its own group.
    - Actions: `goal` (score 1, `goals`; player position must be GS or GA, otherwise `results.positionCannotScore`, which the reducer enforces via an optional `ActionType.allowedPositions?: string[]` added in this task), `missedShot` (`missedShots`), `intercept` (`intercepts`), `rebound` (`rebounds`), `substitution`.
    - Side fields `[]`; allowsDraw true.
    - Table: `P W D L` (sum), `GF`=`F`, `GA`=`A` (sum), `GD`=`GF - GA` (derived), `PTS`=`W*2 + D` (sum).
    - Sort: `PTS, GD, GF, h2h, name`.
    - Fantasy: goal 2, missed shot −1, intercept 5, rebound 3, appearance 1.
  - **`basketball`:**
    - Periods: 4 × 10, overtime 5.
    - Positions: `PG SG SF PF C`, each its own group.
    - Actions: `twoPointer` (score 2, `points` 2, `fieldGoals` 1, secondary assist → `assists`), `threePointer` (score 3, `points` 3, `threePointers` 1, assist), `freeThrow` (score 1, `points` 1), `rebound`, `steal`, `block`, `turnover`, `foul`, `substitution`.
    - Side fields `[]`; allowsDraw **false**.
    - Table: `P W L` (sum), `PF`=`F`, `PA`=`A` (sum), `PD`=`PF - PA` (derived), `PCT`=`W / P` (derived, dec3), `GB` (gamesBack, dec1), `PTS`=`W*2 + L` (sum).
    - Sort: `PTS, h2h, PD, PF, name`.
    - Fantasy: point 1, rebound 1, assist 2, steal 3, block 3, turnover −1.

- [ ] **Step 1: Failing golden tests** (hand-calculated; each calls `computeStandings` with the definition's table and `matchVariables`):
  - **Football:** A 2–0 B, C 1–1 D, A 1–1 C, B 3–1 D, D 0–2 A, B 2–2 C.
    - A `P3 W2 D1 L0 F5 A1 GD4 PTS7`
    - B `P3 W1 D1 L1 F5 A5 GD0 PTS4`
    - C `P3 W0 D3 L0 F4 A4 GD0 PTS3`
    - D `P3 W0 D1 L2 F2 A6 GD-4 PTS1`
    - Order A, B, C, D.
  - **Rugby** (`{score, tries}`): R1 31(5)–24(4) R2, R2 20(2)–20(2) R3, R3 10(1)–25(3) R1.
    - R1 `P2 W2 PF56 PA34 PD22 TF8 TB1 LB0 PTS9`
    - R2 `P2 D1 L1 PF44 PA51 PD-7 TF6 TB1 LB1 PTS4`
    - R3 `P2 D1 L1 PF30 PA45 PD-15 TF3 TB0 LB0 PTS2`
    - Also `reduceMatch(rugby)` on 5 `try` + 3 `conversion` events for one side → `{score:31, tries:5}`.
  - **Netball:** N1 45–40 N2, N2 38–38 N3, N3 30–50 N1.
    - N1 `PTS4 GD25`
    - N2 `PTS1 GD-5`
    - N3 `PTS1 GD-20`
    - Order N1, N2, N3.
    - A `goal` by a `WA` throws `results.positionCannotScore`.
  - **Basketball:** B1 80–75 B2, B2 90–70 B3, B3 66–64 B1.
    - All `PTS3 PCT 0.5 GB 0`.
    - Order B2, B1, B3 by h2h score difference (+15, +3, −18).
  - **Fantasy, one assertion per sport:**
    - A football DEF with 90 min, 1 goal and a clean sheet → `2+6+4 = 12`.
    - A rugby BACK with 80 min, 2 tries and 1 conversion → `2+20+2 = 24`.
    - A netball GS with 60 min, 30 goals and 5 missed shots → `1+60-5 = 56`.
    - A basketball player with 20 points, 5 rebounds and 3 assists → `20+5+6 = 31`.
  - **Extensibility** (`test-sport.test.ts`): define a `tugofwar` sport inline (one action `pull` with score 1, table `P W D L F A PTS=W*2`, fantasy 1 per pull).
    - Register it with the four real ones.
    - Reduce a match, compute a table, and score fantasy, with no other code changes.
  - **Registry:**
    - A duplicate key throws.
    - A table with `PTS` missing throws.
    - A table referencing an unknown variable throws `EquationError`.
    - `SPORTS.list().map(s=>s.key)` → `['basketball','football','netball','rugby']` (sorted).
- [ ] **Step 2:** `pnpm install && pnpm test --filter "./packages/sports/*" --filter @ss/sport-engine` → FAIL.
- [ ] **Step 3:** Implement the definitions, registry and `allowedPositions` support in `reduceMatch`.
- [ ] **Step 4:** Run → PASS. Also run `pnpm build` (the dist of all new packages) → PASS.
- [ ] **Step 5:** Commit `feat(sports): football, rugby, netball, basketball definitions and registry`.

### Task 6: Competition data model

**Files:**
- Modify: `packages/db/prisma/schema.prisma`, `packages/db/src/index.ts` (`TENANT_MODELS`), `docs/architecture/tenancy.md` (list the new tenant models and the composite-FK rule)
- Create: the migration `phase2_core_data`
- Test: `packages/db/test/composite-fk.test.ts`

**Interfaces (Produces):** Prisma models.
- Every model has `id cuid`, `organisationId` (FK to `Organisation`, `onDelete: Cascade`), `createdAt`/`updatedAt` Timestamptz(3), `@@unique([organisationId, id])` and `@@index([organisationId])`.
- Every intra-tenant reference is a composite relation `fields: [organisationId, xId], references: [organisationId, id]`, with `onDelete: Restrict` unless stated.
- Models:
  - `Venue { name, address?, latitude Decimal(9,6)?, longitude Decimal(9,6)?, capacity Int? }`
  - `Team { name, shortName? (≤ 5 chars), sport String, gender TeamGender (MEN | WOMEN | MIXED | OPEN), ageGroup String?, homeVenueId? → Venue, archivedAt? }` (composite FKs can't use `SetNull` because it would null the shared `organisationId`; the API blocks deleting a used venue instead), with `@@unique([organisationId, name, sport, gender, ageGroup])`.
  - `Player { firstName, lastName, displayName?, dateOfBirth Date?, gender PlayerGender (MALE | FEMALE | OTHER | UNDISCLOSED), photoUrl?, archivedAt? }`, with `@@index([organisationId, lastName])`.
  - `Competition { name, sport String, archivedAt? }`
  - `Season { competitionId → Competition (Cascade), name, startsOn Date, endsOn Date, tableConfig Json? }`, with `@@unique([competitionId, name])`.
  - `Division { seasonId → Season (Cascade), name, resultsVersion Int @default(0) }`, with `@@unique([seasonId, name])`.
  - `DivisionEntry { divisionId → Division (Cascade), teamId → Team }`, with `@@unique([divisionId, teamId])`.
  - `SquadMember { seasonId → Season (Cascade), teamId → Team, playerId → Player, shirtNumber Int?, position String? }`, with `@@unique([seasonId, teamId, playerId])`.
  - `Fixture { divisionId → Division (Cascade), round Int, homeTeamId → Team, awayTeamId → Team, venueId? → Venue, kickoffAt Timestamptz, status FixtureStatus (SCHEDULED | LIVE | COMPLETED | POSTPONED | CANCELLED | ABANDONED) @default(SCHEDULED), homeResult Json?, awayResult Json?, resultSource ResultSource? (MANUAL | EVENTS), resultEnteredAt Timestamptz? }`
    - `@@index([organisationId, divisionId, round])` and `@@index([organisationId, kickoffAt])`.
    - DB check: `homeTeamId <> awayTeamId` (raw SQL added to the migration).
  - `LineupEntry { fixtureId → Fixture (Cascade), teamId → Team, playerId → Player, starter Boolean, shirtNumber Int?, position String? }`, with `@@unique([fixtureId, playerId])`.
  - `MatchEvent { fixtureId → Fixture (Cascade), seq Int, type String, teamId → Team, playerId? → Player, secondaryPlayerId? → Player, clockMs Int, data Json @default("{}"), voidedAt Timestamptz?, createdById String? }`, with `@@unique([fixtureId, seq])`.
  - `PlayerMatchStat { fixtureId → Fixture (Cascade), playerId → Player, teamId → Team, position String?, minutesPlayed Int, stats Json }`, with `@@unique([fixtureId, playerId])`.
  - `StandingsSnapshot { divisionId → Division (Cascade) @unique, sourceVersion Int, tables Json, computedAt Timestamptz }`
  - `StandingAdjustment { divisionId → Division (Cascade), teamId → Team, column String, delta Int, reason String }`
- All 14 models are added to `TENANT_MODELS`. The existing DMMF test must pass unchanged.

- [ ] **Step 1: Failing tests** in `composite-fk.test.ts` (base client on `sportsscore_test`):
  - Create orgs O1 and O2 with a football Team in each.
  - Creating a `DivisionEntry` in O1 with O2's `teamId` (via the base client, so no service check) fails with a Prisma FK error `P2003`.
  - Creating a `Fixture` with `homeTeamId == awayTeamId` fails with the check-constraint violation.
  - The O1 → O1 references succeed.
  - `TENANT_MODELS` includes all 14 new model names.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Edit the schema, then run `pnpm --filter @ss/db db:migrate --name phase2_core_data` and append the check-constraint SQL to the generated migration.
- [ ] **Step 4:** `pnpm --filter @ss/db test` → PASS (including the existing DMMF tenant test), and `pnpm --filter @ss/api test:e2e` still → PASS.
- [ ] **Step 5:** Commit `feat(db): competition, team, player, fixture and standings models with same-tenant FKs`.

### Task 7: API — sports catalogue, venues, teams, players

**Files:**
- Create: `apps/api/src/sports/{sports.module,sports.controller,sport-registry.provider}.ts`, `apps/api/src/club/{club.module,venues.controller,venues.service,teams.controller,teams.service,players.controller,players.service,dto}.ts`
- Modify: `app.module.ts`, `role-grants.ts` (add `ADMIN_ROLES`, `RESULT_ROLES`, `LINEUP_ROLES`), `en.json`
- Test: `apps/api/test/club.e2e-spec.ts`; add the routes to `test/tenancy.e2e-spec.ts`

**Interfaces (Produces):**
- `SPORT_REGISTRY` injection token (a Nest provider defaulting to `SPORTS`; tests may override it with a registry that includes a test sport).
- `GET /v1/sports` (JwtGuard only) → `SportView[]`, where `SportView = { key, nameKey, periods, positions, actions: {key,labelKey,requiresPlayer,secondary}[], sideFields, allowsDraw, table: TableConfig }`.
- Venues:
  - `POST|GET /v1/orgs/:orgId/venues` and `PATCH|DELETE /v1/orgs/:orgId/venues/:venueId` (writes: `ADMIN_ROLES`).
  - Deleting a venue that is used by a team or fixture → 409 `venues.inUse`.
- Teams:
  - `POST /v1/orgs/:orgId/teams {name, shortName?, sport, gender, ageGroup?, homeVenueId?}` → 201.
  - Errors: unknown sport → 400 `sports.unknown`; foreign or missing venue → 404 `venues.notFound`; duplicate → 409 `teams.duplicate`.
  - `GET /teams?sport=&includeArchived=false`, `GET /teams/:teamId`, `PATCH /teams/:teamId`, `POST /teams/:teamId/archive`.
- Players:
  - `POST /players {firstName, lastName, displayName?, dateOfBirth?, gender}`
  - `GET /players?q=&cursor=&limit=` (paged; `q` matches first, last or display name, case-insensitive)
  - `GET|PATCH /players/:playerId`, `POST /players/:playerId/archive`
- Every mutation writes an `AuditLog` (`entity` = model name).
- Views exclude `organisationId`.

- [ ] **Step 1: Failing e2e tests:**
  - `GET /v1/sports` lists 4 keys.
  - Team create (football) → 201; the same team again → 409; sport `cricket` → 400 `sports.unknown`.
  - O2's venue id → 404 `venues.notFound` (Review Focus 1).
  - A `SCORER` creating a team → 403.
  - Player paging: create 3 players, `limit=2` → 2 items plus `nextCursor`, and the next page → 1 item with `nextCursor null`.
  - Create "Tendai Moyo" and "Rudo Motsi": `q=mo` → 2 and `q=mots` → 1.
  - Deleting a venue used by a team → 409.
  - The tenancy table includes every new route and passes.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `pnpm --filter @ss/api test && pnpm --filter @ss/api test:e2e` → PASS.
- [ ] **Step 5:** Commit `feat(api): sports catalogue, venues, teams and players`.

### Task 8: API — competitions, seasons, divisions, squads and fixtures

**Files:**
- Create: `apps/api/src/competitions/{competitions.module,competitions.controller,competitions.service,fixtures.controller,fixtures.service,dto}.ts`
- Test: `apps/api/test/competitions.e2e-spec.ts`; extend the tenancy routes

**Interfaces (Produces):** writes require `ADMIN_ROLES` unless stated; all paths are under `/v1/orgs/:orgId`.
- Competitions, seasons and divisions:
  - `POST|GET /competitions {name, sport}` and `GET /competitions/:competitionId`
  - `POST|GET /competitions/:competitionId/seasons {name, startsOn, endsOn}`. `endsOn < startsOn` → 400 `seasons.invalidDates`.
  - `PUT /seasons/:seasonId/table-config {config: TableConfig | null}` validates with `validateTableConfig`. Failure → 400 `{message:'equations.invalid', position, code}`.
  - `POST|GET /seasons/:seasonId/divisions {name}`
- Entries:
  - `PUT /divisions/:divisionId/teams {teamIds: string[]}` replaces the entries.
  - Each team must exist in the org (else 404 `teams.notFound`) and its sport must equal the competition's (else 400 `teams.wrongSport`).
  - When fixtures exist, removing a team that has fixtures → 409 `divisions.teamHasFixtures`.
- Squads:
  - `PUT /seasons/:seasonId/teams/:teamId/squad {members: {playerId, shirtNumber?, position?}[]}` (`LINEUP_ROLES`). `position` must be one of the sport's positions (else 400 `players.invalidPosition`).
  - `GET` the same path.
- Fixture generation:
  - `POST /divisions/:divisionId/fixtures/generate {doubleRound, firstRoundDate 'YYYY-MM-DD', daysBetweenRounds 1..28, kickoffTime 'HH:mm', useHomeVenues: boolean}`
  - Requires at least 2 entries and no existing fixtures (else 409 `fixtures.alreadyGenerated`).
  - Uses `roundRobin` over entries ordered by team name. Round r kicks off at `firstRoundDate + (r-1)*daysBetweenRounds` at `kickoffTime` in the org country's timezone, via `localDateTimeToUtc`.
  - `useHomeVenues` sets `venueId` from the home team's `homeVenueId`.
  - Returns the created fixtures.
- Single fixtures and listing:
  - `POST /divisions/:divisionId/fixtures {round, homeTeamId, awayTeamId, kickoffDate, kickoffTime, venueId?}`. Both teams must be entries (else 400 `fixtures.teamNotInDivision`).
  - `GET /divisions/:divisionId/fixtures?round=&cursor=&limit=` (paged, ordered by `kickoffAt, id`)
  - `GET /fixtures/:fixtureId` → `FixtureView`: `{id, divisionId, round, home:{id,name}, away:{id,name}, venue, kickoffAt, status, homeResult, awayResult, resultSource, sport}`.
  - `PATCH /fixtures/:fixtureId {kickoffDate?, kickoffTime?, venueId?, status?}`. Allowed status moves: SCHEDULED ↔ POSTPONED, and SCHEDULED/POSTPONED → CANCELLED. A move to or from COMPLETED via PATCH → 400 `fixtures.useResultEndpoint`.

- [ ] **Step 1: Failing e2e tests:**
  - Football competition → season → division. Add 5 teams, then generate a single round from first round date `2027-03-06` at `15:00` with 7 days between rounds.
    - Result: 10 fixtures across rounds 1..5.
    - Round 1's `kickoffAt` = `2027-03-06T13:00:00.000Z`. Round 2 = `2027-03-13T13:00:00.000Z`.
    - Generating again → 409.
  - A rugby team in a football division → 400 `teams.wrongSport`.
  - O2's team id in entries → 404 `teams.notFound`.
  - Squad position `GK` OK, `PROP` → 400 `players.invalidPosition`.
  - Table config with `PTS = W*3 + BONUS` → 400 `equations.invalid` with `position 6`.
  - PATCH status SCHEDULED → POSTPONED OK; → COMPLETED → 400.
  - Tenancy routes table extended and passing.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(api): competitions, seasons, divisions, squads and fixture generation`.

### Task 9: API — lineups, match events, results and standings queue

**Files:**
- Create: `packages/jobs/` (`@ss/jobs`), `apps/api/src/matches/{matches.module,lineups.controller,events.controller,results.controller,results.service,standings.controller,standings.service,standings-queue.service,dto}.ts`
- Modify: `config.ts` (no new env; reuse `REDIS_URL`)
- Test: `apps/api/test/matches.e2e-spec.ts`; extend the tenancy routes

**Interfaces (Produces):**
- `@ss/jobs`:
  - `STANDINGS_QUEUE = 'standings'`
  - `type StandingsJob = { organisationId: string; divisionId: string; version: number }`
  - `standingsJobId(j) = \`standings:${j.divisionId}:${j.version}\``
- `StandingsQueueService.enqueue(job: StandingsJob): Promise<void>` uses BullMQ `Queue` with options `{ jobId: standingsJobId(job), removeOnComplete: 100, removeOnFail: 500, attempts: 3, backoff: {type:'exponential', delay: 1000} }`.
  - Its own ioredis connection uses `maxRetriesPerRequest: null`.
  - Failures are logged and swallowed: the result is still saved.
- Lineups: `PUT /v1/orgs/:orgId/fixtures/:fixtureId/lineups/:teamId {entries: LineupInput & {shirtNumber?}[]}` (`LINEUP_ROLES`).
  - The team must be home or away (else 400 `fixtures.teamNotInFixture`).
  - Players must belong to the org (else 404 `players.notFound`).
- Events:
  - `POST /fixtures/:fixtureId/events {type, teamId, playerId?, secondaryPlayerId?, clockMs}` (`RESULT_ROLES`).
    - Validates `type` against the sport (else 400 `results.unknownAction`). `seq` = max + 1.
    - Sets the fixture LIVE if it was SCHEDULED.
  - `POST /fixtures/:fixtureId/events/:eventId/void`
  - `GET /fixtures/:fixtureId/events`
- Results:
  - `PUT /fixtures/:fixtureId/result {home: SideResult, away: SideResult}` (`RESULT_ROLES`).
    - Validates with `sideResultSchema(def)` (else 400 `results.invalid`).
    - A draw when `!allowsDraw` → 400 `results.drawNotAllowed`.
    - Fixtures CANCELLED or POSTPONED → 409 `fixtures.notPlayable`.
    - Sets COMPLETED, `resultSource MANUAL` and `resultEnteredAt`. Deletes the fixture's `PlayerMatchStat` rows.
  - `POST /fixtures/:fixtureId/result/from-events`:
    - Runs `reduceMatch` with the lineups and non-voided events.
    - Stores the side results with `resultSource EVENTS`, and replaces `PlayerMatchStat` rows (minutes, position, stats).
    - Engine `MatchError` becomes 400 with its key.
  - `DELETE /fixtures/:fixtureId/result` → back to SCHEDULED, clearing the results and stats.
- Every result change (set, from-events, clear) and every adjustment runs in **one transaction** that increments `Division.resultsVersion`. After commit it enqueues `{organisationId, divisionId, version}`.
- Standings:
  - `GET /divisions/:divisionId/standings` → `{ tables: StandingsTables | null, computedAt: string | null, version: number, stale: boolean }`.
  - `stale` = no snapshot, or `snapshot.sourceVersion < division.resultsVersion`. When stale, it (re-)enqueues the current version; the job id dedupes.
- Adjustments: `POST /divisions/:divisionId/adjustments {teamId, column, delta, reason}` (`ADMIN_ROLES`).
  - `column` must be a `sum` column of the effective table config (else 400 `standings.invalidColumn`).
  - Bumps the version and enqueues, like results.
  - `GET` the same path.
- Extensibility check: the e2e app is built with `SPORT_REGISTRY` overridden to the four sports plus an inline `tugofwar` definition.
  - It creates a `tugofwar` team, competition, two fixtures and results with no migration.
  - It asserts the job is enqueued and `GET standings` reports `stale: true`. (The worker that computes the table arrives in Task 10.)

- [ ] **Step 1: Failing e2e tests:**
  - Football fixture: manual result `{score:2}` vs `{score:0}` → 200, status COMPLETED.
  - The BullMQ queue holds a job with id `standings:<div>:1`; `GET standings` → `stale true, version 1`.
  - Basketball `80–80` → 400 `results.drawNotAllowed`.
  - Result on a POSTPONED fixture → 409.
  - Event flow: lineups, then `goal` by p1 at 600000 ms, `substitution` p1 → p2 at 3600000 ms, `goal` by p2 at 4800000 ms, then `result/from-events`.
    - Home `score 2`.
    - `PlayerMatchStat` p1 `minutesPlayed 60` and p2 `30`.
  - Voiding the second goal and re-finalising → `score 1` and version incremented (Review Focus 3).
  - An event for a player from O2 → 404.
  - Adjustment on `GD` (derived) → 400 `standings.invalidColumn`.
  - `tugofwar` result accepted under the overridden registry.
  - Tenancy routes extended and passing.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(api): lineups, match events, results and standings queue`.

### Task 10: Standings worker

**Files:**
- Create: `apps/worker/` (`@ss/worker`: package.json with `build`/`dev`/`start`/`lint`/`typecheck`/`test`, `src/main.ts`, `src/recompute.ts`, `test/recompute.test.ts`, vitest config with a test-DB guard)
- Modify: `turbo.json` (`dev` includes the worker), `apps/web/playwright.config.ts` (a third `webServer` entry: `pnpm --filter @ss/worker build && pnpm --filter @ss/worker start`, ready when `http://localhost:4100/health` answers), `.github/workflows/ci.yml` (no change: Playwright starts the worker), `.env.example` (`WORKER_HEALTH_PORT=4100`), `docs/local-setup.md`

**Interfaces (Produces):**
- `recomputeStandings(base: PrismaClient, registry: SportRegistry, job: StandingsJob): Promise<'written' | 'skipped'>`. It uses `tenantScoped(base, job.organisationId)` and:
  - loads the division (with season and competition), entries plus teams, COMPLETED fixtures, adjustments and the effective table config (`season.tableConfig ?? def.table`);
  - reads `resultsVersion` as `v` inside the same transaction as the data reads (`isolationLevel: RepeatableRead`);
  - calls `computeStandings`;
  - writes the snapshot only if no snapshot exists or `existing.sourceVersion < v`: `updateMany({ where: {divisionId, sourceVersion: {lt: v}} })`, and if 0 rows updated and none exists, `create`; a `P2002` race leads to a retry of `updateMany`;
  - returns `'skipped'` when the stored version is ≥ `v`.
- `main.ts` runs a BullMQ `Worker(STANDINGS_QUEUE, processor, { concurrency: 4, connection })` with graceful shutdown on SIGTERM/SIGINT, plus a health server on `WORKER_HEALTH_PORT` reporting `{status:'ok', redis}`.

- [ ] **Step 1: Failing tests** in `recompute.test.ts` (seed via the base client on `sportsscore_test`):
  - A football division with the Task 5 golden football results produces a snapshot whose `overall` order is A, B, C, D, with `sourceVersion` = the division's version.
  - Running with a stale job version and then the old snapshot again → `'skipped'`, and the snapshot is unchanged (Review Focus 3).
  - A POSTPONED fixture with a stored result is not counted.
  - An adjustment of −4 PTS on A gives A `PTS3` and the order B, A, C, D (A stays above C on GD).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter @ss/worker test` → PASS. Then `pnpm dev` starts the worker: enter a result via the API and `GET standings` → `stale false` within 5 s.
- [ ] **Step 5:** Commit `feat(worker): BullMQ standings recompute with version guard`.

### Task 11: SDK + web admin workspace (teams, players, venues)

**Files:**
- Modify: `packages/sdk/src/{client,types}.ts` and `test/client.test.ts`
- Create: `apps/web/app/[locale]/orgs/[orgId]/{layout.tsx,page.tsx,teams/page.tsx,teams/new/page.tsx,players/page.tsx,players/new/page.tsx,players/[playerId]/page.tsx,venues/page.tsx}` and the matching server actions
- Modify: the dashboard (org links to `/[locale]/orgs/[orgId]`), `en.json`

**Interfaces (Produces):**
- SDK groups mirroring Tasks 7–9: `sports.list()`; `venues.{list,create,update,remove}`; `teams.{list,get,create,update,archive}`; `players.{list({q,cursor,limit}),get,create,update,archive}`; `competitions.{list,get,create,seasons,createSeason,divisions,createDivision,setTableConfig,setEntries,squad,setSquad}`; `fixtures.{generate,create,list,get,update,lineups,setLineup,events,addEvent,voidEvent,setResult,resultFromEvents,clearResult}`; `standings.{get,adjustments,addAdjustment}`.
- Typed views are exported from `@ss/sdk`. `TableConfig` and `SideResult` are re-declared structurally in the SDK; the SDK must not depend on the engine.
- Org workspace:
  - The layout shows the org name and a nav (Overview, Teams, Players, Venues, Competitions).
  - Create, edit and archive controls render only for `ADMIN_ROLES`, as read from `/v1/orgs` roles. The server still enforces this.
  - All strings come through i18n.
  - Forms follow the Phase 1 pattern: Server Actions, `noValidate`, and translated error keys inline.

- [ ] **Step 1: Failing tests:**
  - SDK unit tests: `players.list({q:'mo', limit:2})` calls `GET /v1/orgs/o1/players?q=mo&limit=2`. A paged response is typed `{items, nextCursor}`.
  - Playwright `e2e/workspace.spec.ts`: register, create a LEAGUE, open the workspace, create venue "Rufaro Stadium", create football team "Dynamos FC" with that home venue and team "Highlanders FC", then create player "Rudo Motsi".
    - Expected: teams list shows both; players search `mots` shows Rudo.
    - Then a SCORER-invited user sees no "New team" button. Invite via the API and Mailpit, reusing the Phase 1 helper.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `pnpm --filter @ss/sdk test && pnpm --filter @ss/web test:e2e` → PASS.
- [ ] **Step 5:** Commit `feat(web): org workspace with teams, players and venues`.

### Task 12: Web — competitions, divisions, squads and fixture generation

**Files:**
- Create: `apps/web/app/[locale]/orgs/[orgId]/competitions/{page.tsx,new/page.tsx,[competitionId]/page.tsx}`, `.../seasons/[seasonId]/page.tsx` (divisions plus squads per team), `.../divisions/[divisionId]/{page.tsx,fixtures/page.tsx}`
- Modify: `en.json`

**Interfaces:**
- The competition create form shows a sport select from `sports.list()`, with names via `t(nameKey)`.
- The division page:
  - Has an entries multi-select (teams filtered to the competition's sport).
  - Has a "Generate fixtures" form: double round checkbox, first round date, days between rounds, kickoff time, and use home venues. It is shown only while the division has no fixtures.
  - Links to fixtures and standings.
- The fixtures page groups by round and shows `formatInZone(kickoffAt, org country timezone)`, home v away, the status badge and the score when completed. Each row links to `/fixtures/[fixtureId]`.
- The squad editor:
  - Has one row per player with a shirt number and a position select from the sport's positions.
  - Adds players from a search box backed by `players.list({q})`.

- [ ] **Step 1: Failing Playwright test** (`e2e/competition.spec.ts`):
  - Register and create a LEAGUE with 4 football teams.
  - Create competition "Harare Premier League" with sport Football.
  - Create season "2027" (2027-03-01 → 2027-11-30) and division "Main", and enter all 4 teams.
  - Generate a double round on 2027-03-06 at 15:00 with 7 days between rounds.
  - Expected: the fixtures page shows rounds 1–6 with 2 fixtures each, and round 1 shows "Mar 6, 2027, 15:00".
  - A squad with a GK position saves and reloads with the GK still selected.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): competitions, divisions, squads and fixture generation`.

### Task 13: Web — results, standings and the full league journey

**Files:**
- Create: `apps/web/app/[locale]/orgs/[orgId]/fixtures/[fixtureId]/page.tsx` (result form), `.../divisions/[divisionId]/standings/page.tsx`, `.../seasons/[seasonId]/table/page.tsx` (table settings), `apps/web/e2e/league.spec.ts`
- Modify: `en.json`

**Interfaces:**
- Fixture page:
  - Shows a result form with one numeric input per side for `score` plus each sport `sideFields` entry, such as rugby "Tries". The labels come from `sports.<key>.side.<field>`.
  - Has Save and Clear result buttons, and a status control for postpone, cancel and reinstate.
  - Server errors are shown translated.
- Standings page:
  - Tabs for Overall, Home and Away.
  - Columns come from the effective table config's `labelKey`s, plus Form (last 5 as W, D and L badges) and Streak.
  - While `stale` is true it shows "Updating table…" and auto-refreshes every 2 s, up to 30 s, via `router.refresh()`.
  - Admins get an adjustments form (sum columns only) and a list of adjustments with their reasons.
- Table settings page:
  - Lists the columns with an editable `expr` per `sum` or `derived` column. Save calls `setTableConfig`.
  - An invalid expression shows the translated `equations.invalid` plus a caret at `position`.
  - "Reset to sport default" sends `null`.

- [ ] **Step 1: Failing Playwright test** (`e2e/league.spec.ts`, the spec's Phase 2 journey):
  - Create a league with 4 football teams. Generate a single round.
  - Enter round 1: Dynamos 2–0 Highlanders and CAPS United 1–1 Ngezi Platinum.
  - Standings show Dynamos 1st with PTS 3 once the worker updates them, with CAPS United and Ngezi Platinum both at PTS 1.
  - Correct the first result to 0–1. The standings recompute with Highlanders 1st on PTS 3 and Dynamos on PTS 0, with no double counting (Review Focus 3).
  - Clear the second fixture's result, then postpone it. CAPS United and Ngezi Platinum both return to P 0.
  - Table settings: an expr of `W*3 + BONUS` shows the translated error. Reset.
  - Also a rugby league: one result 31(5)–24(4) → standings show the winner `PTS 5` and the loser `PTS 2`.
  - `/sn/...` standings render with English fallback for untranslated labels.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Run root `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e` → all PASS (api e2e, worker, Playwright including Phase 1 specs).
- [ ] **Step 5:** Commit `feat(web): results entry, live standings and table settings`.

---

## Done when
- `pnpm dev` serves web :3000, api :4000 and the worker (health :4100).
- The Task 13 journey passes, and all unit, integration and e2e suites pass, including the five Review Focus cases.
- CI is green on the Phase 2 pull request.
- `docs/architecture/tenancy.md` lists the 14 new tenant models and the composite-FK rule.
- Next: the Phase 3 plan (public tenant sites, widgets, iCal, public API, box scores and timelines), building on standings snapshots, `PlayerMatchStat` and the sport registry.
