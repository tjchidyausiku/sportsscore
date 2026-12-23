# Phase 3 rulings

Decisions taken while building Phase 3 (public sites, widgets, calendars, public API), in the order they were made.
Format: what was decided — why — what it costs if wrong.

## Rulings

- Ruling: P1 sweep tests assert on seeded divisions only — shared test DB — none.
- Ruling: P2 rate limit covers the media route, which keeps its year-long cache — it is public too — none.
- Ruling: P3 draft news in the sweep is seeded with Prisma until T7 — order of tasks — none.
- Ruling: P4 non-points adjustments show amount and column name — admins can adjust any sum column — wording only.
- Ruling: P5 past meetings skip archived competitions — archived data is never public — fewer past meetings shown.
- Ruling: P6 public pages use a hard-expiry in-process cache, not Next's revalidate — Next serves stale once after expiry and does not store 404s, so an unpublished site could stay up — slightly more API traffic.
- Ruling: P7 host comparison ignores ports; nosniff applies everywhere — table and header text were ambiguous — none.
- Ruling: plan amended in place with P1-P7 so briefs carry them.
- Ruling: commit trailers may name the model that did the work (Sonnet 5.6) — accurate attribution; earlier commits are not amended — none.
- Ruling: contactEmail also refuses quoted local parts — no real club address needs one, and it closes the whole class — an exotic valid address is refused.
- Ruling: T3 body-reading interceptor instead of express.raw — authorisation then runs before the body is read, which the dispatch asked for — a small piece of our own code to maintain.
- Ruling: T3 media key check lives in @ss/core — API and web must agree on it — none.
- Ruling: T5 inAgeGroupTeam is also true when the player has any lineup entry for an age-group team — the decision is "never name a no-DOB player in any age-group team"; a lineup without a squad entry is the same child — an adult with no date of birth who once filled in for an age-group side goes unnamed until a date of birth is added.
- Ruling: T5 results order kickoff desc then id asc; lineups null only when neither side has rows; squad merges the current seasons of all the team's competitions; archived teams have no page but stay in fixtures and tables; timeline labelKey may be null — sensible readings of open points — wording/ordering only.
- Ruling: T5 events (including voided ones) also count towards inAgeGroupTeam — the API lets an event name a player in no squad or lineup — a wrongly logged player of unknown age stays unnamed until a date of birth is entered.
- Ruling: T6 the calendar may carry a fixture's updatedAt as DTSTAMP/LAST-MODIFIED although the constraints ban updatedAt in public responses — the task names it and calendar apps need it to notice changes — reveals when a fixture was last edited.
- Ruling: T7 admin news list shows the 100 newest posts, like the other admin lists — consistent, and older posts stay public — a club with over 100 posts cannot edit the oldest ones until the list is paged (deferred).
- Ruling: T7 a deleted post's slug may be reused — the old post is gone, so its link would be dead anyway — an old shared link could open a newer post of the same title.
- Ruling: T8 Minor 1 (a stale tab can turn player names back on or unhide a player) is promoted to a fix — it touches children's privacy, the one thing this phase must not get wrong — a little extra form code.
- Ruling: T8 no-JavaScript tests for save, unpublish and delete are added in the same round — the dispatch required the behaviour — test time only.
- Ruling: T8 an unsaved privacy tick is redrawn from the server when another admin's change arrives — the stored setting wins, which is the safe side — the admin may have to tick again.
- Ruling: T9 matcher covers /_next/ except /_next/static/ — otherwise a server action can be run through a site host (shown by the implementer) — a little middleware work on those paths.
- Ruling: T9 FixtureList takes a locale prop — dates need it — none.
- Ruling: T10 readable 404 for an unknown team, match or post: middleware looks the item up through the shared cached loader and rewrites to the missing page with status 404 — same pattern as the site check, works without JavaScript, the page reuses the cached answer — one API call moves from page to middleware.
- Ruling: T5/T10 the upcoming view holds every status but COMPLETED from today on — a fan must see "Cancelled", not a match that vanished — called-off matches take places in the home page's next 5.
- Ruling: T10 unknown filters show the unfiltered list; canonical of filtered/paged lists is the unfiltered page; htmlLimitedBots applies app-wide so metadata is in the head; calendar.ics is buffered; ABANDONED maps to EventCancelled — accepted — small.
- Ruling: T11 embedSnippet has a required title, and embed.js may ask a widget for its height (sportsscore:measure) — the brief's own test needs a title; a late script must still resize — two message types to document.
- Ruling: T11 redirects (308) for /embed spellings may lack the two headers — no content, and the target has them — none.
- Ruling: Final: a sticky, private flag marks anyone ever linked to an age-group team — live rows are deleted in normal use, so they cannot carry a promise — a team wrongly labelled as an age group leaves its players without a date of birth unnamed until one is entered.
- Ruling: Final: production refuses to start with the example token or no SITE_DOMAIN — silent localhost addresses or a public token are worse than a failed start — a misconfigured deployment stops instead of limping.
- Ruling: Final: archived players leave the public squad but stay in past lineups — history stays true — none.

## Deferred minors

Known small issues that were left for later on purpose.

- Task 1: minor (deferred): a running sweep has no stop signal, so a large backlog keeps logging during shutdown (bounded at 5 s).
- Task 1: minor (deferred): Redis gating and shutdown order in worker main.ts have no automated test.
- Task 1: minor (deferred): a table that can never be computed is re-queued and logged every interval; archived competitions are swept too.
- Task 3: minor (deferred): every sharp failure becomes 400 with no server log.
- Task 3: minor (deferred): a lost commit acknowledgement could delete a file the row points to.
- Task 3: minor (deferred): no tests for upload-vs-removal at once, chunked oversize end to end, Content-Encoding refusal.
- Task 3: minor (deferred): sharp 0.35.6 needs Node >=20.9; root engines says >=20.
- Task 4: minor (deferred): listRoutes skips express mounted_app layers silently.
- Task 4: minor (deferred): "same 404" test compares only body and Cache-Control, not all headers.
- Task 4: minor (deferred): while Redis hangs, abandoned commands queue in memory; skip Redis for a few seconds after a timeout.
- Task 4: minor (deferred): rate-limit outage warning is per guard instance.
- Task 5: minor (deferred): fixed-query-count test covers only the fixtures list.
- Task 5: minor (deferred): toPublicTables trusts the snapshot shape; treat an unknown shape as tables null.
- Task 6: minor (deferred): requireDivision duplicates the visible-division check in public-matches.service.ts.
- Task 6: minor (deferred): updatedAt side map and cast in the calendar service.
- Task 6: minor (deferred): no tests for a team only in an archived competition, or a repeated divisionId, on the feed.
- Task 7: minor (deferred): slug fallback, 409 news.duplicate and the rethrow of other P2002 have no direct test.
- Task 7: minor (deferred): lists load full bodies; public list reads up to 101 x 80 kB for excerpts.
- Task 7: minor (deferred): freeSlug reads every slug sharing a prefix; admin list needs paging beyond 100.
- Task 8: minor (deferred): SiteForm comment on redrawing after a refusal is not quite true.
- Task 9: minor (deferred to deployment): made-up subdomains each cost one uncached, unlimited API call; needs a limit at the proxy.
- Task 11: minor (deferred to Phase 4): a live match from before midnight leaves the scoreboard and upcoming view after midnight; nothing sets LIVE until the mobile scorer.
- Task 11: minor (deferred): a failure between middleware and page gives a 200 "not available" with the site's header.
- Task 11: minor (deferred): unavailable widgets keep a 400 px frame.
- Final: minor (deferred): nodemailer 6 upgrade to 7.
- Final: minor (deferred, pre-existing): that prisma generate race can fail a cold parallel `pnpm typecheck`; CI avoids it because lint builds first.
- Final: minor (deferred): a form post without its `<name>Was` value sends the field, so a blank date of birth could clear a stored one; treat missing as unchanged.
- Final: minor (deferred): the reschedule form can keep "Saved" after a later save on the page, and show an old time after a refresh.
- Final: minor (deferred): the venue form still saves every field from an old page.
- Final: minor (deferred): two divisions with the same name in different competitions give calendars with the same name.
- Final: minor (deferred): stop the old API before running the age-group migration on real data, or links removed in between go unmarked.

## Known limits and things to do before going live

- An unnamed player keeps the shirt number, so someone who knows the team could recognise them.
- A child without a date of birth who has only been in open teams is named when player names are on.
- Competitions cannot be archived from the screens yet; unpublishing is the only way to hide a trial one.
- Calendar feeds have not been tried in real Google, Apple or Outlook calendars.
- Production needs SITE_DOMAIN, its own INTERNAL_API_TOKEN, the right TRUST_PROXY, and a request limit at the proxy that covers site hosts (made-up subdomains, team and match ids each cost an API call).
- Uploaded images are on local disk; more than one server needs shared storage (S3).
- Have someone qualified check the player-name rules against the Cyber and Data Protection Act.
