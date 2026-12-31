# Two-Team Match Recording Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each team records its own side of a match on its own phone, both see one shared match, and the result is confirmed when both teams have signed the same record from their own accounts.

**Architecture:** The single "holder" of a match becomes a _seat_ per side plus one phone that runs the clock. The sync route keeps its shape (operations in order, each exactly once), but decides per side whether a phone may write. Flags are queued like actions and work offline. Signing goes straight to the API, because both teams must sign the record the server has.

**Tech Stack:** as Phase 4. New: `qrcode` (web, server side only). No new native modules in the app.

**Spec:** `docs/superpowers/specs/2026-12-31-two-team-recording-design.md`. Also binding: `docs/architecture/tenancy.md`, `docs/superpowers/phase4-rulings.md`.

## Decisions for the user to confirm

Details the design left open. Changing one before the build is cheap.

1. **Team managers may record too**, for their linked teams, not only "Team scorers". Small clubs often have one person.
2. **One person can't sign for both teams**, even when linked to both.
3. **League admins and neutral scorers don't sign for a team.** An admin confirms the result with a reason instead.
4. **When covering for a missing team**, the phone sees that team's squad names and shirt numbers, only while it covers. Without them no goal could be given to a player.
5. **If the other team turns up later and records its own side**, what the covering phone had not sent yet for that side is not used. It stays on that phone until the person deletes it or takes the side back.
6. **The match code is shown once**, when it is made. A new code cancels the old one.
7. **The QR code opens the app through the phone's own camera.** The app itself needs no camera permission.
8. **No extra notification** when a provisional result changes or is confirmed. The full-time message says "provisional".

Two technical changes from the design, with the same effect: the server alone computes the record's fingerprint and the phone returns the one it showed; and the automated journey uses one simulator with a script as the other phone, plus one run by hand on two simulators if this Mac's memory allows it.

## Global Constraints

- The Phase 4 constraints hold: strict TS with no `any` in exported signatures; text through i18n (`en` required); tenant models in `TENANT_MODELS` with composite foreign keys; new org routes in the `routes` table of `tenancy.e2e-spec.ts`; touch targets of at least 48; colour never carries meaning alone.
- **Lock order:** division, then fixture, then writes. Queue jobs and live messages go out only after the commit.
- **Nothing recorded is lost.** An operation leaves the phone only when the server has answered for it for good, or the person deletes it. The outcomes `held`, `taken`, `forbidden` and any unknown one keep it. Exception: `clock` and `finish` operations answered `taken` are dropped, as another phone runs the clock.
- **A side belongs to its seat.** No route lets a person with limited teams write for another team, except a covering seat.
- **Single-phone matches work as before.** Existing tests for a league scorer who records both sides pass with unchanged results.
- **Privacy:** flag texts, officials' contact details, match codes and signers' names never reach a public route, a socket message, a log or audit data.
- **Error keys** in area `scoring`: `teamForbidden`, `flagsOpen`, `notDone`, `recordChanged`, `refereeFirst`, `sameSigner`, `signOnline`, `badCode`. Area `officials`: `notFound`, `duplicateRole`.
- **Phone database:** add entry 2 to `MIGRATIONS` in `packages/scoring/src/store.ts`; never change entry 1.
- **Test safety:** as in Phase 4 (`sportsscore_test` only, never port 4000, never flush Redis, never delete simulators). Heavy jobs one after another.

## Review Focus

1. **One phone is offline for the whole match** and sends everything after the other team's phone ended it: the result, table and minutes are right and nothing is doubled. (Tasks 2, 3, 6)
2. **The record changes while someone reads it:** a signature never lands on something the signer did not see. (Task 6)
3. **A team opens the app twice, or a second person takes over one side:** the other side is not disturbed. (Tasks 2, 4)
4. **Rights are removed** (team link deleted, code cancelled) while a phone still has unsent entries: the server refuses them, and the phone keeps them and says why. (Tasks 1, 8)
5. **The clock phone dies at half time:** the other team can take the clock and the match goes on with the right minutes. (Tasks 2, 3, 4)

**Branch:** `two-team-recording`, from `phase4-mobile`.

**Natural stopping points:** after Task 4 two teams can record together; after Task 6 they can sign.

---

## File Structure

```
apps/api/src/orgs/team-access.ts        who may act for which team
apps/api/src/orgs/members.*             members, team links
apps/api/src/scoring/seats.ts           seats, clock phone, taking over
apps/api/src/scoring/flags.service.ts   flags and their outcomes
apps/api/src/scoring/record.ts          fingerprint of the record, verification
apps/api/src/scoring/signing.service.ts referee, teams, admin confirm
apps/api/src/scoring/match-access.guard.ts, join.*   codes and grants
apps/api/src/officials/                 register and appointments
packages/scoring/src/                   sides.ts, flags in project.ts, store entry 2
apps/mobile/src/scoring/                SideChooser, FlagSheet, ReviewPage, useOtherPhone
apps/web/app/[locale]/orgs/[orgId]/     people/, officials/, waiting/
```

Each task that changes the database adds its own migration.

---

### Task 1: Members, team links and team limits

**Files:**

- Create: `apps/api/src/orgs/{members.service,members.controller,team-access}.ts`, `apps/web/app/[locale]/orgs/[orgId]/people/page.tsx` with actions
- Modify: schema (`TEAM_SCORER` in `Role`; `TeamAssignment`), `role-grants.ts`, `packages/sdk/src/types.ts`, `matches/lineups.service.ts`, the squad routes in `competitions.controller.ts`, `WorkspaceNav.tsx`, `docs/architecture/tenancy.md`
- Test: `apps/api/test/orgs.e2e-spec.ts`, `matches.e2e-spec.ts`, `tenancy.e2e-spec.ts`, `role-grants.spec.ts`, `apps/web/e2e/people.spec.ts`

**Interfaces (Produces):**

- `TeamAssignment { organisationId, teamId, userId }`, unique per team and user
- `SCORING_ROLES = [...LINEUP_ROLES, 'TEAM_SCORER']`, defined here in API and SDK; the scoring routes use it from Task 2 on. `TEAM_SCORER` is **not** in `LINEUP_ROLES`, so it sees no dates of birth and edits no squads
- `type TeamAccess = { all: true } | { all: false; teamIds: ReadonlySet<string> }`
- `teamAccessOf(db, userId, roles): Promise<TeamAccess>`: `all` for admins and `SCORER`; the linked teams for `TEAM_MANAGER` and `TEAM_SCORER`; otherwise none
- `mayActFor(access: TeamAccess, teamId: string): boolean`
- Routes, `INVITER_ROLES`: `GET /orgs/:orgId/members` → `{ userId; displayName; email; roles; teamIds }[]`; `PUT /orgs/:orgId/members/:userId/teams` with `{ teamIds: string[] }`; `DELETE /orgs/:orgId/members/:userId/roles/:role`. An invitation may carry `teamIds`, linked when it is accepted

- [ ] **Step 1: Failing tests.**
  - `a team manager sets the lineup of a linked team and gets 403 orgs.forbidden for any other`; the same for squads
  - `a team manager without a link can change no team`; `an admin and a scorer act for every team`
  - `an invitation with teams links them on acceptance`; `a team of another organisation is refused`
  - `the last owner cannot lose the role`; `nobody removes a role above their own`
  - `a team scorer reads no date of birth`: search the raw player answers for the seeded date
  - Web: invite a team scorer for one team, see the link on the People page, remove it
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- orgs matches tenancy`. Expected: FAIL with 404s.
- [ ] **Step 3: Implement.** The People page lists members with roles and teams, and has the invite form; without JavaScript it works too. Existing invitations keep working.
- [ ] **Step 4: Run** the same command and `pnpm --filter @ss/web test:e2e -- people`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: members page, team scorers and team limits`

---

### Task 2: A seat for each side and one clock phone (API)

**Files:**

- Create: `apps/api/src/scoring/seats.ts`
- Modify: schema (`MatchSeat`), `scoring/{sync.service,pack.service,dto,scoring.controller}.ts`, `matches/match-state.service.ts`, `packages/sdk/src/scoring.ts`, `apps/web/lib/match-guard.ts`
- Test: `apps/api/test/scoring.e2e-spec.ts`, `scoring-recordings.e2e-spec.ts`

**Interfaces (Produces):**

```ts
type SideKey = 'home' | 'away';
interface SyncInput {
  deviceId: string;
  /** Taken from another phone, or covered for a team that is not the person's. */
  take?: ('home' | 'away' | 'clock')[]; // replaces takeOver
  sentAt: number;
  ops: ScoringOp[];
}
// SyncOpResult.outcome gains 'taken', with `part: SideKey | 'clock'` and `holderName`,
// and 'forbidden', with `part: SideKey` and `error: 'scoring.teamForbidden'`
interface Seat {
  side: SideKey;
  deviceId: string;
  name: string;
  /** team: linked to it. neutral: admin or league scorer. covering: stands in for it. */
  kind: 'team' | 'neutral' | 'covering';
  doneAt: string | null;
}
// ScoringState: `holder` is replaced by
//   seats: Seat[]; clockPhone: { deviceId: string; name: string } | null; twoTeam: boolean
```

- `MatchSeat { fixtureId, side, deviceId, userId, kind, doneAt }`, unique per fixture and side. `MatchState.deviceId/scorerUserId` now mean the clock phone
- `GET …/scoring/fixtures/:fixtureId/state?revision=N` → `{ state: ScoringState | null }`; null when nothing changed. Seat and clock changes raise the revision
- `ScoringPack.mySides: SideKey[]`: the sides the person may record without covering

Rules:

- `event`, `void` and `lineup` belong to the side of their team (a void to that of its event). The first `event` or `void` for a free side claims its seat; a lineup needs the right to act for the team, not the seat.
- A person with limited teams gets a side that is not theirs only when it is free **and** named in `take`; the seat is then `covering`. Otherwise the operation answers `forbidden`: nothing is stored, so it can still be applied once the person has the right (again).
- Someone linked to the team may always take a `covering` seat, without being asked for `take`. Any other occupied seat needs `take`.
- A side held by another phone answers `taken` for that side's operations only; nothing is stored, and the rest of the batch goes on. There is no 409 for the whole batch any more.
- `clock` and `finish` need the clock phone. The first `clock` operation claims it when it is free; a seat holder may `take` it. `finish` releases it; seats stay.
- `twoTeam` is true once a seat was `team` or `covering`; it stays true.
- The pack holds the full squad only of sides the person may act for or covers. Of the other side: only players in the lineup or in an event.

- [ ] **Step 1: Failing tests.**
  - `two phones record one side each`, sending at the same moment: every action once, right score, distinct seq
  - `an away phone's home goal answers forbidden and stores nothing`, also through `void` and `replaces`
  - `taking over the away side leaves the home phone alone`
  - `a side that is held answers taken, and the clock and other side in that batch are applied`
  - `covering needs a free side and take`; `the real team gets its side back without take`
  - `the away phone takes the clock when the home phone is gone`; `the old clock phone's clock and finish are answered taken`
  - `rights removed in the middle of a match answer forbidden; linked again, the same operation is applied once`
  - `the pack of a team scorer names no player of the other team outside its lineup`; `state is null for a known revision`
  - `a league scorer with one phone records a whole match as before`: existing recordings unchanged
  - Held operations (postponed, abandoned) keep their order per side; repeat of a batch after a lost answer is all `duplicate`
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- scoring`. Expected: FAIL.
- [ ] **Step 3: Implement.** `enter` claims nothing up front any more: seat checks run inside each operation's transaction, under the fixture lock. Keep `held`, `behind`, `replaces` and news as they are.
- [ ] **Step 4: Run** the same command, `pnpm --filter @ss/web test` and `pnpm typecheck`. Expected: PASS except `packages/scoring` and `apps/mobile`, which Task 3 and 4 adapt; make their types compile here with the smallest change. Name in the report the tests of these two packages that fail until then; nothing outside taking over may be among them.
- [ ] **Step 5: Commit** `feat(api): one phone for each team and one for the clock`

---

### Task 3: Sides on the phone (shared scoring code)

**Files:**

- Create: `packages/scoring/src/sides.ts`
- Modify: `packages/scoring/src/{types,store,sync,project,held,clock,index}.ts`
- Test: `packages/scoring/test/*`, recordings from Task 2

**Interfaces:**

- Consumes: Task 2's types
- Produces: `sideOfOp(pack, op, events): SideKey | null`; `ScoringStore.setSides(userId, fixtureId, sides)`, `.sides(...)`, `.setLocalClock(fixtureId, clock)`; `discardSide(userId, fixtureId, side)`; `SyncOutcome` gains `{ taken: (SideKey | 'clock')[] }` in place of `takenOverBy`; `syncMatch({ …, take? })`; `LocalMatch.seats`, `.clockPhone`; `LocalEvent.mine: boolean`
- Store entry 2: tables `match_sides (user_id, fixture_id, sides)` and `local_clock (fixture_id, clock)`

Rules:

- After a `taken` or `forbidden` answer the run sets that side's operations aside and goes on with the rest, as it does for `held`.
- A phone that doesn't run the clock keeps a local copy when it has not heard of a start. The server's clock replaces it as soon as it has the same or a later period. Entries keep the minute they were given.

- [ ] **Step 1: Failing tests.**
  - `a side that is taken or forbidden does not stop the other side or the lineups`; `a run always ends`: 231 waiting, some taken, some held
  - `taken clock operations are dropped, taken actions are kept`; `take is used once, and not repeated after a lost answer`
  - `an away phone without signal starts its own clock; its goal at 23:10 stays at 23:10 when the home clock arrives`
  - `a local clock never overrides a later period of the server`
  - `a database of version 1 with unsent operations is upgraded and keeps them`
  - `two phones and the server show the same match`: replay the Task 2 recordings for all four sports, in both orders of arrival
- [ ] **Step 2: Run** `pnpm --filter @ss/scoring test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(scoring): record one side, follow the other`

---

### Task 4: The app: choose a side and record together

**Files:**

- Create: `apps/mobile/src/scoring/{SideChooser,useOtherPhone}.tsx`
- Modify: `ActionPad.tsx`, `ClockBar.tsx`, `TimelineList.tsx`, `MatchNotices.tsx`, `openMatch.ts`, `useMatch.ts`, `rules.ts`, `matches.ts`, `app/scoring/[orgId]/[fixtureId]/{index,live}.tsx`, `en.json`
- Test: `apps/mobile/test/*` beside the existing scoring tests

What the person sees:

- Opening a match: "Record for Dynamos" when one side is theirs. Neutral scorers choose "Both teams", "Dynamos" or "CAPS". A free other side adds "CAPS has nobody here? Record both".
- `ActionPad` shows one team at full width, two buttons to a row. The other team's entries are in the timeline without edit controls.
- The clock buttons are on the home phone. The away phone shows the running clock and "Run the clock here", with a question that names who runs it now.
- A line shows the other phone: "CAPS: Tendai, up to date 10 s ago", or "CAPS has not joined yet".
- Notices: side taken (with "Take back" and "Delete them"), clock taken, entries refused because the team link was removed.

`useOtherPhone`: asks for the state every 10 s while the match is open and in front, every 30 s after two minutes without a change, each with a random part of up to 20 %; none in the background or without a connection.

- [ ] **Step 1: Failing tests** for each point above, and:
  - `the away phone never offers home actions`; `undo removes only an own entry`
  - `another phone's goal moves no button`; it is read out for a screen reader
  - `the choice of side is remembered without a connection`
  - `asking for the state stops in the background and when the page closes`
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again, with lint and typecheck. Expected: PASS.
- [ ] **Step 5: Look at it** in the simulator with a script as the away phone: light, dark, the largest text, landscape.
- [ ] **Step 6: Commit** `feat(mobile): each team records its own side`

---

### Task 5: Flags

**Files:**

- Create: `apps/api/src/scoring/flags.service.ts`, `apps/mobile/src/scoring/FlagSheet.tsx`, `apps/web/components/FlagDecision.tsx`
- Modify: schema (`MatchFlag`), `sync.service.ts`, `dto.ts`, `pack.service.ts`, SDK, `project.ts`, `TimelineList.tsx`, the web match page
- Test: `scoring.e2e-spec.ts`, `packages/scoring/test`, mobile tests, `apps/web/e2e/flags.spec.ts`

**Interfaces (Produces):**

```ts
type FlagOps =
  | { kind: 'flag'; about: EventRef; note?: string } // "This is wrong"
  | { kind: 'flag'; missing: { type: string; period: number; clockMs: number }; note?: string }
  | { kind: 'withdrawFlag'; flagOpId: string };
// The `event` operation gains `answers?: string` (flag id): "Add it"
interface MatchFlag {
  id: string;
  opId: string;
  bySide: SideKey;
  about: string | null;
  missing: { type: string; period: number; clockMs: number } | null;
  note: string | null; // 1..200, no control characters
  outcome: 'open' | 'corrected' | 'withdrawn' | 'upheld' | 'dismissed';
  decidedBy: string | null;
  decidedAt: string | null;
}
// ScoringState gains flags: MatchFlag[]
```

- `POST /orgs/:orgId/scoring/fixtures/:fixtureId/flags/:flagId/decision` (`ADMIN_ROLES`) with `{ outcome: 'upheld' | 'dismissed'; event?: LogEventDto }`. Upholding "wrong" voids the entry. Upholding "missing" needs `event`, which is logged
- While an admin has called the match off, flags are `held` like actions; on an abandoned match they go on
- A `flag` claims a free seat of its own side, like an action does
- Once a result is confirmed (Task 6), a flag is rejected with `scoring.finished`
- Flags belong to the flagging side's seat and are only about the other team. They exist only in `twoTeam` matches

- [ ] **Step 1: Failing tests.**
  - `a flag made offline arrives after the goal it is about`; `flagging the same entry twice keeps one open flag`
  - `a flag on an own entry is refused`; `correcting or voiding the entry settles it as corrected`; `adding the missing entry settles it`
  - `only the flagging side withdraws`; `a flag changes neither score nor notifications`
  - `a scorer or team manager gets 403 on a decision`; `upholding voids the goal and the live score follows` (the result: Task 6)
  - `no public answer, socket message, log or audit row holds a note`: search for a seeded text
  - App: "Disagree" on the other team's entry, "Something is missing" at the end of the timeline, a badge with the number of open flags in words
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- scoring`, the scoring and mobile tests, then `pnpm --filter @ss/web test:e2e -- flags`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat: teams can flag each other's entries`

---

### Task 6: The shared record and signing

**Files:**

- Create: `apps/api/src/scoring/{record,signing.service}.ts`, `apps/mobile/src/scoring/ReviewPage.tsx`, `apps/web/app/[locale]/orgs/[orgId]/waiting/page.tsx`
- Modify: schema (`Fixture.verification`; `MatchState.resultStale`; `MatchSignOff.userId`, `recordHash`, `method`), `sync.service.ts`, `results.service.ts`, `match-state.service.ts` (`clearSignOffs`), `sign-off.tsx`, `report.tsx`, `apps/web/lib/match-guard.ts`, `MatchQuestion.tsx`
- Test: `scoring.e2e-spec.ts`, `record.spec.ts`, mobile tests, `apps/web/e2e/signing.spec.ts`

**Interfaces (Produces):**

- Operation `{ kind: 'done'; side: SideKey }`: everything that side recorded has arrived. It claims a free seat of its own side, as a team may have nothing to record. Stays set until the seat goes to another phone or the result is cleared
- `recordHash(record): string`: SHA-256 of canonical JSON of teams, result, lineups, entries that count, and the referee's sign-off. Computed by the server only. `ScoringState` gains `recordHash: string | null`
- `verification: 'provisional' | 'confirmed' | 'league' | 'onePhone' | null`, set by `refreshVerification(tx, fixtureId)`, the only place that writes it:

| Value         | When                                                             |
| ------------- | ---------------------------------------------------------------- |
| `null`        | No result, a result typed by an admin, or one phone and unsigned |
| `provisional` | A `twoTeam` match with a result that is not confirmed            |
| `confirmed`   | Both teams signed the current record                             |
| `league`      | An admin confirmed it, with a reason                             |
| `onePhone`    | A match recorded by a neutral scorer, with typed names as before |

- `POST …/sign` with `{ side: SideKey; recordHash: string }`: a person linked to that team. 409 `scoring.recordChanged`, `flagsOpen`, `notDone`, `sameSigner`
- `POST …/confirm` (`ADMIN_ROLES`) with `{ reason: string; recordHash: string }`, reason 1 to 200 characters. Open flags must be decided first; a missing `done` does not stop it
- `GET /orgs/:orgId/scoring/waiting` (`ADMIN_ROLES`): provisional matches, oldest first, with what each waits for

Rules:

- In a `twoTeam` match, an action or lineup that arrives when the match is COMPLETED from events sets `resultStale`. After the batch the API makes the result again with `finishIn` in its own transaction (division first). If that fails, the next sync, state read by a seat holder, or `sign` tries again; nobody can sign a stale result. When the entries make no valid result, the old one stays and the state says why.
- An admin's decision on a flag changes the result in the same way. Test: upholding a flag after full time changes the result and the table.
- After an admin confirmed (`league`), entries, lineups and flags of people with limited teams are rejected with `scoring.finished`; only an admin or neutral scorer changes the match. After both teams signed, a change by either makes it provisional again.
- In a `twoTeam` match the app no longer adds a `finish` to a correction.
- `finish` in a `twoTeam` match does not need the other side to be done.
- `done` is `held` like `finish` on a match that was called off.
- The app offers signing only when nothing of the person's is unsent and the page shows the state whose `recordHash` it sends.
- The typed `signOff` operation is rejected with `scoring.signOnline` in a `twoTeam` match.

- [ ] **Step 1: Failing tests.**
  - `the away phone was offline all match and sends after full time`: the result, statistics, table and minutes follow without another finish
  - `a goal that arrives between reading and signing refuses the signature`, and the same with both requests at once
  - `both sign: confirmed`; `any correction, lineup or admin change afterwards: provisional again, both signatures gone`
  - `one person linked to both teams signs once only`; `an admin cannot sign for a team`; `a person linked to the away team signs without having recorded`
  - `an open flag, a side that is not done, or a stale result stops signing`; a covered side needs `done` from the covering phone
  - `recordHash` does not depend on the order of arrival, and changes with score, entry, minute, player, lineup and referee
  - `an admin's typed result over a confirmed one asks first and names the signatures` (web)
  - App: review page with score, both lineups' numbers, entries of both teams, open flags; "We've entered everything"; "Sign for Dynamos" disabled with the reason in words; needs a connection and says so
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- scoring`, the mobile tests, then `pnpm --filter @ss/web test:e2e -- signing`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat: both teams sign the same record`

---

### Task 7: Officials and the referee's signature

**Files:**

- Create: `apps/api/src/officials/*`, `apps/web/app/[locale]/orgs/[orgId]/officials/page.tsx`, `apps/web/components/MatchOfficials.tsx`
- Modify: schema (`Official`, `MatchOfficial`, `Competition.refereeMustSign Boolean @default(false)`), `signing.service.ts`, `record.ts`, `pack.service.ts`, competition form, `ReviewPage.tsx`, `report.tsx`
- Test: `officials.e2e-spec.ts`, `scoring.e2e-spec.ts`, `tenancy.e2e-spec.ts`, `apps/web/e2e/officials.spec.ts`

**Interfaces (Produces):**

- `Official { fullName 1..120, phone?, email?, archivedAt }`: `GET/POST /orgs/:orgId/officials`, `PATCH …/:id` (`ADMIN_ROLES`)
- `PUT /orgs/:orgId/fixtures/:fixtureId/officials` (`ADMIN_ROLES`) with `{ role: 'REFEREE' | 'ASSISTANT_1' | 'ASSISTANT_2' | 'FOURTH'; officialId }[]`; one person per role and one role per person
- `ScoringPack.officials: { role; name }[]`, names only
- `POST …/referee-sign` with `{ name: string; recordHash: string }`: anyone with a seat, or a neutral scorer. Stores the name, the account and phone it was typed on, and whether it is the appointed name. Signing again removes the team signatures

Rules:

- With `refereeMustSign`, a team's `sign` is refused with `scoring.refereeFirst` until the referee has signed. A match recorded by a neutral scorer is `provisional`, and on the waiting list, until then; this adds a row to Task 6's table. There the referee signs by the typed `signOff` operation as before.
- Without it the step can be skipped; a referee who signs after a team did removes that team's signature, and the app says so before.
- Switching the setting changes no match that already has a result.

- [ ] **Step 1: Failing tests** for each rule, and:
  - `contact details appear only on the officials routes`: search the pack, state, report data, public answers and audit rows for a seeded phone and email
  - `a stand-in's name is kept with the name of the appointed referee`
  - `an archived official stays on past matches and cannot be appointed`
  - App: the appointed name is filled in; the other team sees "Referee: T. Moyo, typed on Dynamos' phone" before signing
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- officials scoring tenancy`, the mobile tests, then `pnpm --filter @ss/web test:e2e -- officials`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat: officials, appointments and the referee's signature`

---

### Task 8: Match codes for stand-ins

**Files:**

- Create: `apps/api/src/scoring/{match-access.guard,join.controller,join.service}.ts`, `apps/mobile/app/join/[code].tsx`, `apps/web/components/MatchCode.tsx`
- Modify: schema (`MatchJoinCode`, `MatchGrant`), `scoring.controller.ts`, `team-access.ts`, `apps/mobile/app/(tabs)/score.tsx`, `+native-intent.ts`, `docs/architecture/tenancy.md`
- Test: `join.e2e-spec.ts`, `tenancy.e2e-spec.ts`, mobile tests, `apps/web/e2e/match-code.spec.ts`

**Interfaces (Produces):**

- Code: 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, shown as `ABCD-2345`; stored as SHA-256. Valid until 24 hours after the current kickoff, also when the match is moved
- `POST /orgs/:orgId/scoring/fixtures/:fixtureId/codes` with `{ teamId }` → `{ code, expiresAt }`; `DELETE …/codes/:teamId` also ends the grants made with it. For admins, and team managers of that team
- `POST /v1/scoring/join` with `{ code }` → `{ orgId; fixtureId; teamId }`. Wrong, expired and cancelled codes all give 404 `scoring.badCode`. At most 10 attempts a minute per account and 60 an hour per address
- `GET /v1/scoring/joined` → the matches the person has a grant for
- `MatchAccessGuard`: membership with `SCORING_ROLES`, or a grant for this fixture. Used on pack, state, sync, sign and referee-sign only

- [ ] **Step 1: Failing tests.**
  - `a stand-in without membership records and signs for that team in that match`, and gets 404 for the match list, another match, and every other route in the `routes` table
  - `a code for the away team gives no home rights, nor a way to cover without take`
  - `a cancelled code ends the access; the phone keeps its unsent entries and says why`
  - `the eleventh attempt in a minute gives 429`; two people may use one code, the second must take the seat
  - App: "Join with a code" (small letters and the hyphen accepted), and the link behind the QR; signed out, it returns to the code after signing in; "No account yet?" opens the website
  - Web: the code and QR are shown once with "Cancel code"
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- join tenancy`, the mobile tests, then `pnpm --filter @ss/web test:e2e -- match-code`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS. The QR is an SVG made on the server; no outside service.
- [ ] **Step 5: Commit** `feat: match codes for stand-in scorers`

---

### Task 9: Provisional and Confirmed for fans

**Files:**

- Modify: `apps/api/src/public/views.ts`, live view, `packages/sdk/src/public.ts`, site and widget match components, `apps/mobile/src/fan/*` match card and page, result picture, `apps/worker/src/notify/message.ts`, `docs/public-api.md`, locales
- Test: `public.e2e-spec.ts`, `public-docs.e2e-spec.ts`, `live.e2e-spec.ts`, web and mobile component tests, worker message tests

**Interfaces (Produces):** `PublicFixture.verification: 'provisional' | 'confirmed' | null`; `league` reads as `confirmed`, `onePhone` as `null`.

- [ ] **Step 1: Failing tests.**
  - `a provisional result counts in the table`; the label is text, not colour alone
  - `signing reaches an open match page over the socket`
  - `an old cached match without the field shows no label`
  - `the full-time message says provisional`; `confirming or changing a provisional result sends no message`
  - `no public answer holds a signer's or official's name, a reason or a seat`
- [ ] **Step 2: Run** `pnpm --filter @ss/api test:e2e -- public live`, and the web, mobile and worker tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat: provisional and confirmed results for fans`

---

### Task 10: The whole journey and the documents

**Files:**

- Create: `apps/mobile/e2e/flows/two-teams.yaml`, `apps/mobile/e2e/away-phone.mjs` (plays the away phone with `@ss/scoring` and the real API)
- Modify: `e2e/{seed,run-e2e}.mjs`, `mobile.yml`, `docs/{local-setup,architecture/tenancy}.md`, `README.md`

- [ ] **Step 1: Write the flow.** The app records for the home team and runs the clock. The away phone is offline for the second half, records a goal and a card, reconnects after full time, flags a home goal, and the home team removes it. Both are done, the referee's name is typed, both sign. Expect "Confirmed" in the app and on the site, and the right table.
- [ ] **Step 2: Run** `pnpm --filter @ss/mobile e2e:ios`. Expected: all flows PASS, the two older ones unchanged.
- [ ] **Step 3: By hand** on two simulators if memory allows: the same match, both sides in the app. Record what was seen, or that it was not possible.
- [ ] **Step 4: Run** from the root, one after another: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build`. Expected: PASS.
- [ ] **Step 5: Commit** `test(mobile): two teams record and sign one match`

## Not in this plan

Referee accounts, licences, incident reports and suspensions; both teams recording every goal twice; asking the other team to confirm goals during play; live video; cricket; creating an account in the app.
