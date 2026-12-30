# Phase 4 rulings

Decisions taken while building Phase 4 (mobile app: offline scoring, live scores, notifications, fans), in the order they were made.
Format: what was decided — why — what it costs if wrong.

## Rulings

- Ruling: P1 clock state carries periodEnded — half-time and a pause are different to fans and notifications — one extra column.
- Ruling: P2 NotifyJob carries `at` — staleness rule needs it — none.
- Ruling: P3 only production app builds demand EXPO_PUBLIC_API_URL — existing setups and CI must keep building — a developer may build against localhost by accident.
- Ruling: P4 the request that loses a refresh race follows the retry rule too — it is the same situation as a lost answer — none.
- Ruling: T1 old events exactly on a period boundary belong to the earlier period (45:00 shows 45+1, was 46) — keeps 90:00 out of extra time — wording of old events only.
- Ruling: T2 a typed result and a move to ABANDONED/POSTPONED/CANCELLED/SCHEDULED also stop the clock and release the holder — otherwise fans see a clock running on a finished match — a phone still scoring simply takes the match again.
- Ruling: T2 extra-time periods are bounded at periods.count + 10 for every sport, so football period 5 is accepted although the plan's test name says refused — basketball has no fixed number of overtimes — a nonsense football period needs an admin's void.
- Ruling: T2 clearing a result or moving to SCHEDULED resets period, periodEnded and elapsedMs only when the match has no unvoided events; with events they stay — a cleared result is usually re-finished, a replay starts with its events voided — wrong minutes if someone replays without voiding.
- Ruling: T3 the extra fix to revokeFamily (repeat until no token is live) stays — signing out must really end a session — small extra code.
- Ruling: T3 a repeat past the old token's 30-day expiry but inside the repeat window (first 5 minutes, later 4 hours) is accepted — the replacement was issued while it was valid — none.
- Ruling: T4 a signOff never takes a match (still refused while another phone holds it) — sign-offs follow finish, so taking it would leave the match held for good — none.
- Ruling: T4 finish sent by a phone on an ABANDONED match is rejected with scoring.finished — a late offline finish must not undo an admin's decision; the web can still complete it — a scorer must ask an admin. Replaced at the end of the phase: such a finish is held on the phone and sent after Reinstate (see I1).
- Ruling: T4 a first batch whose operations are all rejected still takes the match (not a postponed or cancelled one, see I1) — the scorer is at work; take-over exists — an extra tap for the next phone.
- Ruling: T4 a match without a MatchState row gets its live score worked out from its events when read — 0-0 would be a wrong score — one more query for old matches.
- Ruling: T4 2 MB body limit on the sync route only, and pack naming of non-squad players: accepted.
- Ruling: T5 Follow has plain foreign keys to Organisation and Device, no composite one — targetId is polymorphic and Device is not a tenant model; the scoped visibility check guards it — a stray target id only yields nothing.
- Ruling: T6 verified phones don't count towards the 500 sockets per address; they get their own ceiling of 5000 per address — fans behind one carrier address must not lock each other out — more memory per process under load.
- Ruling: T6 createLiveClient stays in @ss/sdk/live (keeps the socket library out of web bundles).
- Ruling: T6 limits per process accepted, documented.
- Ruling: T7 clockAt(def, clock, now) replaces the plan's (clock, now) — it needs the sport.
- Ruling: T7 add ScoringStore.discardUnsent(userId) (Task 8's "Delete them") and LocalEvent.position: string | null (Task 9) — the plan needs both — none.
- Ruling: T7 pack refetch after a MANUAL answer accepted; until it succeeds the events' score shows — rare.
- Ruling: T7 clock offset kept as a narrowing range per phone instead of "receipt time" — a frozen app must not set the match clock back — a little more state in the store.
- Ruling: T6 a phone's fourth connection replaces its oldest — dead connections linger up to 45 s on mobile networks — an old screen loses live updates until it reconnects.
- Ruling: T7 a slow way up shifts an operation's server time by the delay between sentAt and arrival; no API change — Task 8 bounds a whole sync attempt (token refresh included) to 20 s and aborts it, so the match clock is at most 20 s late, corrected by the next clock operation — a 20 s error in the worst case.
- Ruling: T8 signing out also deletes saved matches without unsent work or problems (children's names) — accepted — packs download again.
- Ruling: T8 two database files accepted — the store owns its connection.
- Ruling: T8 two lost refresh answers in a row sign the scorer out; unsent actions stay — server security rule — sign in again.
- Ruling: T8 signing in as a second user signs the first out, keeping their unsent work and its notice — accepted.
- Ruling: T9 no team colours — teams have none in the database; sides are told apart by name and place — a later feature can add them.
- Ruling: T9 cards must also be offered for bench players (the engine accepts anyone in the lineup) — real football and rugby.
- Ruling: T9 extra time offered in every match of a sport that has it, behind a confirmation — competitions don't store it — a wrong tap can be undone by the clock controls.
- Ruling: T9 a goal logged on both phones around a take-over counts twice, with a warning — no safe way to guess — undo fixes it.
- Ruling: T9 basketball personal fouls are NOT offered from the bench (a benched player can't commit one) — remove the flag in the next change to packages/sports.
- Ruling: T10 the pack gets each team's logoUrl from the API (the brief needs logos in the picture).
- Ruling: T10 the server must not attach a sign-off to a score the signers did not see — refuse it with a reason.
- Ruling: leaders give ONE row per player, all matches of the division added up, shown with the team of their latest completed match there — the brief says "leaders add up every match of the division", and a 3+3 scorer must rank above a 5 — small rework of totalsOf, its test and one doc line.
- Ruling: typed-in results add nothing to leaders, and archived players stay: both as the existing rules (results.service.ts:91; tenancy.md) — a filter.
- Ruling: T13 only live scoring notifies, a result typed on the web does not — typing in old results must not wake phones — web-only clubs' followers get no full-time message until a later task.
- Ruling: T13 LogPushSender is the default; Expo only by environment variable — nothing leaves the machine until the owner has the accounts — none.
- Ruling: T13 the brief's job id `notify-<fixture>-score-<home>-<away>` may carry the scoring event too — the plan's id silences real goals — none.
- Ruling: T15 no live socket on the website, only PublicFixture.live as loaded — plan decision 7 — a page left open shows an old score until reloaded.
- Ruling: T16 Maestro reaches the script through a small local control server (runScript http), Android reaches the API by `adb reverse` — same localhost address on both platforms, no cleartext exception for outside hosts — none.
- Ruling: I1 what a phone logged for a match that was postponed, cancelled or abandoned meanwhile is a per-operation `held` outcome, not an ended batch — goals after the first clock change of an abandoned match must still arrive — one more outcome to support in the sync contract.
- Ruling: M7 a phone restored from another phone's backup is recognised by a this-device-only marker unless Expo has a backup setting — no own native module before the merge — squad names can sit in an iPhone backup until solved.
- Ruling: the database also remembers that the Keychain marker was written — otherwise one refused Keychain write makes a phone take itself for a copy — a backup made before the marker existed is not recognised as a copy.
- Ruling: the two small faults found by the last check are left for later — neither loses an unsent action — a restored phone may be asked to take over its own match.

## Deferred minors

Known small issues that were left for later on purpose.

- T1: no test for the tie-break between events at the same clock time, nor for a substitute keeping their own position when the replaced player was not on; validateDefinition accepts setsPosition without requiresPlayer; an unneeded cast in clock.ts.
- T3: no concurrent test for a retry against a rotation that is not committed yet, for signing out during a retry, or for a retry late in the window; one test waits a fixed 500 ms.
- T3: phase1-rulings.md still gives the stricter first rule for refresh tokens, which this phase replaced.
- T3: before launch: refresh requests have no rate limit, token rows are never deleted, and a very late abandoned refresh can still sign a phone out.
- T4: a finish refused because a result exists leaves the match held by that phone; no test forces a refusal and a success of the same operation at once.
- T5: a wrong x-device header costs one key lookup before the address limit; a third copy of the sha256 helper.
- T6: someone behind the same address can fill the pending places or the shared watch limit; new connections have no rate limit of their own (the proxy's job); a client that sent `41` keeps its place until its socket closes.
- T6: one match that keeps failing to build slows the other matches of a busy client by about 2 s each time (live.gateway.ts).
- T7: clock drift plus one slow request can move the match clock by half the request, 10 s at most.
- T8: a sign-out landing inside a second user's sign-in can drop the first user's notice; a sign-out during the login request does not cancel it. Not reachable from today's screens.
- T8: in dark mode a panel has the page's colour and no edge; the start picture goes before the first page is drawn; native-versions.test.ts skips scoped names and ^0.x ranges; header.test.tsx mocks an undeclared package and covers the light palette only.
- T9: moving a player to a position that is taken leaves two players there without a word (netball: two Centres). First among the usability items.
- T9: a phone clock changed in the middle of a half without signal shifts the match clock until the next answer or "Set clock".
- T9: moving an action's minute does not check later actions again; the guard against double taps does not cover the page under a closing panel.
- T9: openMatch.ts can drop a pending failure notice when the newest read fails, correct against older state, or clear a second save's alarm; rare storage failures, the action itself is kept.
- T9: a long team name pushes that team's action buttons down; "Lineups" opens on the home team, not on the team that lacks one; missedShot offers all seven netball positions; the "from" time in the clock question is that of the last key pressed.
- T9: small layout faults: a page at its very end can slide when notices change; about 110 pt of empty page after the timeline in landscape with a notice; the "Needs attention" sheet closes on rotation; a long status cuts the one-row header; Undo scrolls out of reach and the header scrolls with large text; "Take over" can need scrolling inside its notice; the Add assist question closes when the text size changes; the `failed` banner can go stale; minPage constants are not compared with the rendered styles.
- T9: all banners are remade when one comes or goes, so a screen reader may repeat them or lose its place.
- T9: once a player tap was lost in the simulator while iOS ignored touches. Nothing was stored or lost. Repeat with fast taps on a real phone.
- T10: a late action that leaves the score equal still shows "official"; a batch broken between a void and its correction can briefly show a removed event.
- T10: a void applied before a take-over, whose correction arrives after it, can count twice if the new holder logs the goal by hand.
- T10: an honest later correction can be hidden until the next answer; mobile.finish.others should say that the score shown includes the other user's action; the first finish is still judged with others' unsent entries; a passing refusal of a void and its correction can let a later correction count beside the original.
- T10: the shared result picture has a random file name.
- T11: a directory page ends early when all its rows have slugs that count as invalid; the docs do not say that archived players stay among the leaders; leaders load every statistics row, also with player names off.
- T11: before fantasy: a match finished early counts full minutes (4:28 played is stored as 90).
- T12: GoneNotice can vanish unread; only the same 10 single matches are refreshed; a late old "not found" can remove a site; one bad entry drops the whole list of follows, and its test misses per-item checks; one test title is wrong; Home redraws all cards on every change.
- T12: Home can keep a false "could not be updated" for a completed match; a quick retry after the socket's return can be lost; one round of requests in the background on Android after a network change; Find does not retry after a pause; Back reads "< ..." at the largest text.
- T12: before launch: fans who follow nothing share the request limit of their address, which on a mobile network is shared by many. Choose real limits, or register the phone at its first use.
- Sending: an open match tries again every 15 s after a server error, without spread; "Log out" can cut off a request the server already has and then say "saved only on this phone"; a match reopened during a late save can miss that action until the next send; an older pack can override a newer row of the list for up to a minute; test gaps (single owner, hold during a round, database error, change of user, spread).
- T13: the test with Redis away does not measure that the request does not wait; the limiter counts jobs, though a split job makes up to 6 requests; a 2xx answer with `errors` is not split; phones missing from `details` count as sent in the log; Expo allows 600 messages a second per project.
- T13: a correction chain split over two requests (100 operations each) after a refused link can announce a goal twice.
- T14: the push credential is split outside device.ts; storage that takes the first mark and then no write at all brings old follows back after "Delete my data".
- T14: saved matches with squad names stay on the phone after the server ended the session, until the 14-day clean-up; result pictures go only at the next start.
- T15: a refused confirmed save asks twice; no web test for a match live for more than 24 hours; the error of Abandon is lost without JavaScript on an old page when the match has finished; one API race test cannot fail without its precondition; an SDK comment misses fixtures.beingPlayed.
- T16: two mobile test runs at once can delete each other's android folder; lint does not cover e2e/*.mjs; the second port check is weak by itself.
- Final, before the first release (one line): a phone restored from a backup whose Keychain refuses the new marker makes a new id at every start, and is then asked to take over its own match; nothing unsent is lost. Remove `deviceMarked` after the purge and before writing the marker (phoneId.ts).
- Final: sign-offs replaced by a later finish while a match was abandoned can show as refused after Reinstate; the result and the new sign-offs are right.
- Final: a 0-0 match in extra time, abandoned with only its finish waiting: Reinstate resets the period, so minutes count the normal periods.

## Known limits and things to do before going live

- Android has never been built or run. The workflow `.github/workflows/mobile.yml` has never run either. Watch on its first run: Gradle time, disk and memory (90 minutes), the NDK download, the first minified release build, Enter in the password field, "Navigate up", rows behind the keyboard, 5 seconds on a software emulator, and localhost through `adb reverse`.
- Squad names still end up in iPhone backups. Keeping them out needs a native module or a decision before the first release. Restoring a real backup has not been tried.
- Not checked on a device: the end of the page and "Taken over" in landscape, club logos and 40-character names on the result picture, keeping the screen awake, other time zones, the Android status bar icon, fast taps.
- Push notifications have never been sent for real. They need an Expo project, Firebase and an Apple key; set EXPO_PROJECT in production.
- A native speaker should check the Shona and Ndebele notification texts.
- Confirm the app identifier `app.sportsscore.mobile` before the first store upload; it cannot be changed later.
- To decide: actions held for a postponed match have no age limit. If a match was started and then postponed for weeks, the old actions are sent as soon as an admin reinstates it, and the match goes live. An admin can void them; the scorer can only delete them by signing out. Consider a question on the phone when the kickoff has changed.
- There is no sending in the background: actions go out while the app is in front.
- From the first release on, a change to the phone's database needs a migration step of its own.
- Socket limits count per server process and are not shared between servers.
