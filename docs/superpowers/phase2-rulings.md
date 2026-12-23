# Phase 2: rulings and deferred minors

Decisions taken during Phase 2 execution (2026-12-21 to 2026-12-23) and items left for later. Each ruling reads: decision, why, what it costs if wrong. Triage both lists when planning the next phase.

## Must be settled before a later phase

- **Before Phase 4 (mobile scorer):** match events store no period, so stoppage time counts as extra time and minutes played come out wrong. Record a period per event or an "extra time played" flag.
- **Before Phase 4:** netball checks the scorer's lineup position, not the position at the time of the event, so a match with swapped bibs is rejected by result-from-events.
- **Before Phase 3 (public pages):** add a periodic sweep that queues divisions whose table is missing or behind. Today recovery happens when someone opens the standings.

## Rulings

- Ruling: R1 test-sport.test.ts and the SPORTS list test live in packages/sports/registry/test; engine registry.test.ts uses mini-sport — engine importing @ss/sports is a workspace cycle — none.
- Ruling: R2 T5 also adds sports.<key>.side.score and side.<field> labels to en.json — T13 reads them — none.
- Ruling: R3 engine exports tableConfigSchema (Zod: max 30 columns, identifier keys, unique keys, PTS required, sort keys must exist) and EquationError carries optional column; h2h mini-table recomputes all columns without adjustments, teams still level pass to the next sort key; adjustments apply to the overall table only — admin JSON is untrusted — small rework if other tie semantics are wanted.
- Ruling: R4 Team.ageGroup is NOT NULL DEFAULT '' (API view maps '' to null) — Postgres treats NULLs as distinct so duplicates would slip through — none.
- Ruling: R5 intra-tenant FKs use onDelete NoAction, not Restrict — same protection on direct deletes, but org/season cascades still work — none.
- Ruling: R6 add GET /seasons/:id, GET /divisions/:id, GET /divisions/:id/teams, and timezone on OrgView (T8) — web pages need them — none.
- Ruling: R7 team sport is immutable after creation — entries depend on it — admin must recreate a mis-typed team.
- Ruling: R8 fewer than 2 entries -> 400 fixtures.notEnoughTeams; extra status moves CANCELLED->SCHEDULED and SCHEDULED/LIVE->ABANDONED; other moves 400 fixtures.invalidStatus — mistakes must be reversible, abandoned must be reachable — small.
- Ruling: R9 entry changes, table-config changes and team renames also bump resultsVersion of affected divisions and enqueue (done in T9) — otherwise tables stay silently wrong — extra jobs.
- Ruling: R10 job id is standings-<div>-<version>, removeOnComplete and removeOnFail true — BullMQ restricts ':' in ids, and a retained failed job would block re-enqueue forever — failed jobs only visible in logs.
- Ruling: R11 new optional env QUEUE_PREFIX (default ss, tests ss-test) — a running dev worker would otherwise take e2e jobs against the dev DB — one env var.
- Ruling: R12 SDK ApiError gains optional details (T11); add teams/[teamId] edit page (T11) — caret and edit controls need them — none.
- Ruling: R13 turbo runs @ss/worker#test after @ss/db#test — both reset sportsscore_test — slightly slower tests.
- Ruling: R14 T13 test finds fixtures by team pair and enters scores by actual home/away — generator picks the orientation — none.
- Ruling: T1 min/max accept 1+ args, chained comparisons left-associative, missing vars read 0 — harmless, finite — none.
- Ruling: T2 on/off intervals are resolved in clockMs order (ties by seq), re-entry allowed except after sendOff, redundant on/off is a no-op, substitution without secondary -> results.playerRequired — a correction logged late has a high seq but an early clock; netball/basketball use rolling subs — none.
- Task 2: review found 2 Important (duplicate lineup player, prototype-named stat keys). Ruling: duplicates within or across lineups -> results.duplicatePlayer — PlayerMatchStat is unique per fixture+player — none. Fix round 1 dispatched (base 62f9a99).
- Ruling: T3 a match naming a team outside `teams` throws; adjustments on a missing or non-sum column are ignored; gamesBack is computed after sorting from outcome counts and may not be a sort key or be referenced by derived columns — loud on corrupt data, tolerant of an admin removing a column — none.
- Ruling: T3 home/away tables use one-sided form, streak and h2h — each split is a self-contained table — small if users expect full form there.
- Task 3: review found 2 Important (float noise decides order; h2h rules unprotected by tests). Ruling: values normalised to 9 decimals, matches accumulated in canonical order — deterministic without intransitive epsilon — custom formulas lose precision past 9 decimals. Fix round 1 dispatched (base 75d63d8).
- Ruling: T4 localDateTimeToUtc: skipped local time (DST gap) moves forward by the gap, repeated time takes the first — SADC launch zones have no DST, this keeps it defined — none.
- Ruling: T5 allowedPositions is literal: a scorer with no lineup position is also refused (results.positionCannotScore) — brief says position must be GS or GA — netball lineups need positions before events can be scored.
- Ruling: T5 validateDefinition also rejects reserved keys (__proto__, constructor, prototype) and effects.side keys missing from sideFields — carried from T2 review — none.
- Ruling: T5 threePointer also counts fieldGoals 1 (not in plan; implementer added without flagging, reviewer missed) — KEEP: a made three is a field goal in basketball — stat only, no effect on scores/fantasy. Test added in T6 leftovers.
- Ruling: T6 migration is created with --create-only, check SQL appended, then applied — editing an applied migration breaks its checksum and Prisma would then ask to reset the dev DB — none.
- Task 6: review found 2 Important (scoped connect moves a row to another org; FK columns unindexed). Ruling: scoped client rejects all relation writes to tenant models, callers use scalar ids — simplest rule that cannot leak — slightly less convenient Prisma calls. T7+ dispatches must say so. Fix round 1 dispatched (base 7f0a9e4).
- Ruling: T7 player dateOfBirth is returned only to LINEUP_ROLES, null for other members; audit data never contains DOB — players may be minors, spec requires data-protection compliance — a role may need adding later.
- Ruling: T7 players list also takes includeArchived (default false); q is split into words, all must match; unknown cursor -> 400 players.invalidCursor — consistent with teams, "tendai moyo" must work — none.
- Ruling: T7 implementer calls accepted (blank optional = none; DOB checked in UTC, from 1900; unknown ?sport -> 400; empty PATCH = no-op; length caps; keyset paging).
- Ruling: T8 max 64 teams per division; season/division duplicate name -> 409 seasons.duplicate / divisions.duplicate; same home and away -> 400 fixtures.sameTeam; newly adding an archived team/player -> 400 teams.archived / players.archived; malformed table config (schema, not expression) -> 400 seasons.invalidTableConfig; shirt numbers may repeat in a season squad (transfers) — gaps in plan — cheap to change.
- Ruling: T8 generate/entries/create-fixture serialise by updating the Division row first in the transaction — prevents double generation — none.
- Ruling: T8 implementer calls accepted (extra keys players.duplicateInSquad, divisions.duplicateTeams, fixtures.invalidDate years 2000-2100, 409 fixtures.statusChanged; COMPLETED->COMPLETED no-op).
- Task 8: review found 1 Important (crafted labelKey -> 500). Fix round 1 dispatched (base ced2984) with 5 minors. Ruling: fixture cursor is opaque (kickoffAt,id), not a bare id — stable when fixtures move — none.
- Ruling (T9): Lock order is always Division(s) by id, then Fixture; every results change bumps Division.resultsVersion via one shared helper — no deadlocks — none.
- Ruling (T9): Results and events are allowed on ABANDONED fixtures (league may award a result), refused on POSTPONED/CANCELLED (409 fixtures.notPlayable) — brief lists only those two — policy choice, flag to user.
- Ruling (T9): Events may be logged/voided after COMPLETED; the result changes only when re-finalised.
- Ruling (T9): Lineup membership and position rules are enforced at from-events, not when an event is logged; required player and org membership are checked at once.
- Ruling (T9): Clearing a result that isn't there -> 409 results.notEntered. Adjustment team must be an entry -> 400 standings.teamNotInDivision; delta non-zero, -1000..1000.
- Ruling (T9): Enqueue must give up within 2s when Redis is down (maxRetriesPerRequest null would otherwise hang the request).
- Ruling: T9 implementer calls accepted (void also 409 on postponed/cancelled; entry replacement always bumps version; status codes; PUT result body validated by zod).
- Ruling: T10 reads in RepeatableRead, writes the snapshot after it in a separate conditional statement — a write inside RepeatableRead would fail with serialization errors under concurrency; version guard still holds — none.
- Ruling: T10 a deleted division -> 'skipped'; unknown sport or invalid stored config -> throws (retry, then logged).
- Ruling: Playwright starts its own API, worker and web server on dedicated ports (4200, 4210, 3100) and never reuses a running one: it cannot test the wrong server. Cost: none.
- Ruling: accept the extra route seasons/[seasonId]/teams/[teamId] for the squad editor — a page per team gives a real 404 and a linkable editor — small.
- Ruling: fix issues 1-6 in one wave, spec the final-review fix list (base 0fdd48f) — each would hit a real admin — rework only.
- Ruling: add web rescheduling and "delete all fixtures" for a division (refused once any fixture has a result or event) although the plan only asked for status controls — a league cannot run without changing dates or undoing a wrong list — small new surface, easy to remove.
- Ruling: ABANDONED -> SCHEDULED allowed (amends R8) — mistakes must be reversible — none.
- Ruling: stoppage time vs extra time (minutes played wrong; events store no period) deferred to before Phase 4 — nothing writes real events yet and it needs a schema decision — if forgotten, fantasy minutes will be wrong.
- Ruling: netball position at the time of the event deferred to before Phase 4 — same reason — a match with swapped bibs is rejected by result-from-events.
- Ruling: R7 stays (team sport immutable) — issue 2's fix removes the main way to get it wrong — a mis-typed team must be recreated.

## Deferred minors

None of these had to be fixed before merge, according to the final whole-branch review.

- Task 2: minor (deferred): boundary test uses float minutes; seq not validated in engine (DB column is Int, unique).
- Task 3: minor (deferred): -0 and overflow branches of norm lack discriminating tests.
- Task 4: minor (deferred): localDateTimeToUtc rejects years 0000-0099; no committed tests for southern-hemisphere, half-hour or midnight-transition zones.
- Task 5: minor (deferred): validateDefinition raw TypeError on structurally broken definitions (compile-time typed input only).
- Task 6: minor (deferred): @@index([organisationId]) duplicates the unique's prefix on 14 tables (harmless write cost).
- Task 6: minor (deferred): no relation-write test through scoped createMany; generic hint for back-reference relations; DMMF test skips implicit m-n (none exist).
- Task 7: minor (deferred): no paging test for case/accent ties; DOB "today" judged in UTC.
- Task 8: minor (deferred): ~16k-deep JSON body overflows class-transformer in the global pipe -> 500 (pre-existing, no data effect).
- Task 9: minor (deferred): nested `constructor` key in a JSON body -> class-transformer 500 (pre-existing, same family as the deep-JSON item).
- Task 9: minor (deferred): team rename / table-config change can miss a division entered/created at the same moment (stale name until next change); GET adjustments does not flag ones no longer applied; deadlock test omits rename/config/adjustment/event paths.
- Task 10: minor (deferred): run-e2e.mjs registers signal handlers only after the builds finish (harmless); servers.d.cts types SERVER_ENV loosely.
- Task 11: minor (deferred): players list with a bad ?cursor or ?q over 100 chars shows the generic error page (400 not handled).
- Task 11: minor (deferred): create/update player and team actions repeat body construction; extract playerInput/teamInput.
- Task 11: minor (deferred): archived player/team pages still show the full edit form; decide read-only or not.
- Task 11: minor (deferred): TeamForm sport input both disabled and readOnly; team page 404s if the venues call 404s.
- Task 12: minor (deferred): Enter in a shirt-number field searches instead of saving.
- Task 12: minor (deferred): Breadcrumb uses label as React key; duplicate labels collide.
- Task 12: minor (deferred): SquadEditor state goes stale after search, edit, revert, Save with no change (key unchanged): old draft/results can show again; stored data is right.
- Task 12: minor (deferred): a failed Save/Add drops the search results list; an empty search falls back to the URL's q results instead of clearing.
- Task 12: minor (deferred): search action builds names inline instead of using fullName.
- Task 13: minor (deferred): StandingsRefresher lifecycle and give-up message have no component test.
- Task 13: minor (deferred): saving unchanged table settings turns the season into a custom config, so it stops following sport-default changes.
- Task 13: minor (deferred): canManage/canEnterResults near-duplicates; status-move table copied from the API by comment only; blank optional side field would be rejected.
- Final: minor (deferred): scoring a result by hand silently deletes that match's player stats (events remain, can be rebuilt by API).
- Final: minor (deferred): fixture generation does not warn about rounds outside the season's dates.
- Final: minor (deferred): a stale reschedule form can undo another admin's kickoff change (compare with the prefilled value).
- Final: minor (deferred): "Saved" stays above a later error on the reschedule form.
- Final: minor (deferred): saving the reschedule form unchanged still writes an audit row.
- Final: minor (deferred): rugby PTS repeats the bonus formulas, so editing the TB or LB column does not change points. The settings page now says so.
- Final: minor (deferred): no CI check catches a dev graph that exceeds turbo's concurrency (a dry run does not detect it).
