# Two-team match recording ("each team records its own side")

**Status:** approved 2026-12-31. Extends `2026-12-21-sports-saas-design.md` (mobile scorer mode) and replaces the Phase 4 decision "one phone scores a match at a time".

## Context

Today one phone records a match for both teams. In a fast game one person misses things, and the other team has only that person's word for the result.

The request: each team should capture its own data, sync it into one match that was created beforehand, and then sign it, so that the record is fair, more complete and authentic.

**This isn't covered yet.** Phase 4 decided "one phone scores a match at a time"; a second phone can only take over. Related gaps:

- Accounts aren't linked to teams. Any scorer can record any match in the organisation, and any team manager can set any lineup.
- Signing is three typed names on one phone, so it doesn't prove who signed.
- The referee is only a typed name. There is no list of officials, and nobody can be appointed to a match.

**What we can keep:** matches created beforehand, every action stored against a team, offline recording that sends each action exactly once, correcting without erasing, and signatures that are cleared when the match changes.

## Decisions by the owner

| Topic             | Choice                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disputes          | Entries count at once. The other team can flag one. All flags are settled before signing; if the teams can't agree, a league admin decides (see Referee) |
| Joining           | Scorers are linked to their team. A match code or QR covers stand-ins                                                                                    |
| Clock             | The home team runs it and can hand it over. The other phone follows                                                                                      |
| Signing           | Each team signs on its own phone and account. "Provisional" until both have signed                                                                       |
| Referee signs     | Typed name on a team's phone                                                                                                                             |
| Referee required? | Each competition has a "Referee must sign" setting                                                                                                       |
| Referee details   | Full name and contact details, plus assistants and fourth official. No licence, incident report or national ID                                           |

## How a match works

```
 Before      Admin creates the match. Each team's scorer opens it: "Record for Dynamos"
 During      HOME phone: Dynamos buttons + clock     AWAY phone: CAPS buttons, follows clock
             Both see one shared score and timeline. Tap the other team's entry -> "Disagree"
 Full time   Home ends the match -> result shows as PROVISIONAL
             Each team taps "We've entered everything"
 Check       Both see the same summary; open flags are settled
 Sign        Referee types their name on one team's phone (if used)
             Home signs on its phone, away on its phone -> CONFIRMED
```

**During the match**

- Each phone shows one team's action buttons, larger and with half the work. The other team's entries are read-only.
- An own goal is recorded by the team whose player scored it, as today.
- **Flags** are of two kinds: "This is wrong" on an entry, and "Something is missing" (for example a card or own goal the other team didn't record). The second is needed because each team could leave out what hurts it.
- A flag ends when the recording team corrects, removes or adds the entry, when the flagging team withdraws it, or when a league admin decides. Every step keeps who and when.
- **Clock offline:** each phone carries on with its own copy, and entries keep the minute they were given.
- **Nobody from the other team?** One phone can record both sides, as today. Those entries are marked "recorded by Dynamos". The other team can still join later, take over its own side and correct it.

**After the match**

- The clock phone ends the match, which gives a provisional result at once. Entries that arrive later from an offline phone update it automatically until both have signed.
- Signing needs a connection, because both teams must be signing exactly the same record: score, entries and lineups. Any later change cancels the signatures and both must sign again.

**Referee and officials**

- The league keeps a list of officials: full name, phone and email. An admin appoints a referee to a match, with assistants and a fourth official if there are any.
- **The referee signs first, then the teams.** The name and the phone it was typed on become part of the record that both teams sign. This matters because a typed name alone doesn't prove who typed it: this way the other team sees it and agrees to it.
- The app suggests the appointed referee's name. A stand-in types their own, and the record shows that it differs from the appointment.
- With "Referee must sign" on, the teams can't sign before the referee has. With it off, the step can be skipped.
- **Disputes on the day:** the referee has no account, so can't decide a flag in the app; otherwise a team could decide its own dispute on its own phone. The teams ask the referee, then correct the entry or withdraw the flag. If they still disagree, a league admin decides.
- The match report lists the officials by name. Phone and email are visible to admins only and never public.

## Builder's calls, approved with the design

1. **Provisional results count in the league table straight away**, with a "Provisional" label on the app and website. Waiting for signatures would freeze tables.
2. **Nothing is confirmed automatically.** Admins get a "Waiting for signatures" list and can confirm a result themselves with a reason, which is shown as "Confirmed by the league".
3. **Typed names on one phone stay** only for matches recorded on a single phone. They read "Signed on one phone", never "Confirmed".
4. **New role "Team scorer"**, always limited to linked teams. Team managers become limited to their linked teams too. The existing "Scorer" stays as the neutral league scorer for any match.
5. **Match code:** one per team and match, 8 characters or a QR, created by an admin or that team's manager. It can be cancelled, and stops working 24 hours after kickoff. It gives access to that one match only.
6. **A stand-in from another club needs an account, but not membership of the organisation.** Two clubs can therefore record a friendly together. Accounts are still created on the web; the app links there.
7. **Privacy:** a team's scorer gets its own squad, but only the lineup of the other team, never dates of birth.
8. **"Referee must sign" is off** until a league turns it on for a competition.
9. **Officials' names are not shown on the public website**, only in the match report for the league and both teams.
10. **Not included:** referee accounts, licences, incident reports, suspensions, both teams recording every goal twice, live video, and cricket. Referee accounts can be added later without changing the record.

## Technical design

**Database (one migration, `packages/db/prisma/schema.prisma`)**; every new table is tenant-scoped like the others, with composite foreign keys:

- `TeamAssignment` (team, user) and `Role.TEAM_SCORER`
- `MatchJoinCode` (fixture, team, code hash, expiry, revoked) and `MatchGrant` (fixture, team, user, expiry)
- `MatchSeat` (fixture, side; device, user, `doneAt`), unique per fixture and side. One device may hold both. It replaces the single holder for actions. `MatchState.deviceId/scorerUserId` stay and now mean "runs the clock"
- `MatchFlag` (fixture, kind, event or note, raised by side, outcome, decided by)
- `Official` (name, phone, email, archived) and `MatchOfficial` (fixture, official, role: referee, assistant 1 or 2, fourth official); `Competition.refereeMustSign`
- `MatchSignOff` gains `userId`, `side`, `recordHash` and `method`; `MatchState` gains the revision that the result was made from

**API (`apps/api/src/scoring`)**

- `sync.service.ts`: `enter`, `assertHolder` and `claim` work per side instead of per match. `event`, `void` and `lineup` need the seat of their team, `clock` and `finish` need the clock. New queued operations: `flag`, `withdrawFlag`, `done`. A refused seat only stops that side's operations.
- Keep as they are: one transaction per operation, the `ScoringOp` answer row, the lock order (division, then fixture), the `held` outcome and `replaces`.
- Late entries after the end: after the batch, run the existing `ResultsService.finishIn` again when the result is older than the entries. This is safe to repeat.
- New routes: join by code (strict rate limit, same answer for wrong and expired codes), claim or hand over the clock, decide a flag, sign, admin confirm. Signing compares `recordHash` under the fixture lock; the hash for the teams includes the referee's sign-off. Officials: admin-only list and appointments; contact details never leave the admin routes.
- Access: scoring routes get a guard that accepts membership **or** a grant for that one match. `OrgAccessGuard` stays strict everywhere else.
- `events.service.ts` and `lineups.service.ts` enforce the team limit too, so the web can't be used to get around it.

**Shared code:** `packages/scoring` (`project.ts`, `sync.ts`, `store.ts`) gets sides, flags, a local clock copy, and `recordHash`, computed by the same function on phone and server. The phone's database gets its first migration step. `packages/sdk` gets the new types.

**App (`apps/mobile/src/scoring`, `app/scoring/...`)**

- "Which team are you recording for?" with join by code or QR; `ActionPad` for one side; flag buttons in `TimelineList`; a check-and-sign page in place of `sign-off.tsx` for two-phone matches.
- While a match is open the app asks for the other side's changes about every 10 seconds, less often when nothing happens. Today it only learns of them when it sends something itself.

**Web:** list of officials and appointments per match, the "Referee must sign" setting, link scorers to teams, show the code and QR on the match page, "Waiting for signatures", deciding flags, and the Provisional and Confirmed labels, also on the public site, widgets and public API. `lib/match-guard.ts` must also ask when an admin's change would cancel account signatures or open flags.

## Build order

Each step has its own tests and review, on a new branch from `phase4-mobile`:

1. Team links, "Team scorer" role and team limits (API and web)
2. Seats per side and the clock holder (API, SDK)
3. Shared scoring code: sides, clock copy, sending, phone database step
4. App: choose a side, one-team buttons, following the other phone, fallback and hand-over
5. Flags (API, app, web)
6. "We've entered everything", automatic update of the provisional result, record hash, signing, admin confirm
7. Officials: list, appointments, referee's signature and the competition setting (API, web, app)
8. Match codes and QR, access for outsiders
9. Labels on the public site, app, widgets, notifications and public docs
10. Whole-journey test and documentation

**Order with other work:** build this before Phase 5 (payments), because it changes the core of match day. The Phase 4 pull request should come first, so that Android is tested before more is built on it.

## Verification

- **API tests:** both phones sending at once; wrong side refused; one side offline for the whole match; take-over of one side leaving the other alone; late entries updating a provisional result; signing a record that has just changed is refused; codes that are wrong, expired, cancelled or for another match; an outsider can't reach anything else; a team can't sign before a required referee; a new referee name cancels the team signatures; officials' contact details never reach a scorer or a public answer.
- **Same-answer test:** phone and server give the same score, timeline and hash for recorded two-phone matches in football, rugby, netball and basketball.
- **Existing tests:** single-phone matches must keep passing with their current results.
- **iPhone:** two simulators, home and away. Record a match with the away phone offline for a half, reconnect, flag and settle a goal, sign on both, and see "Confirmed" on the website and the right table.
- **Android:** the same journey on GitHub once its workflow runs.
- Lint, type checks, all suites and the build pass.
