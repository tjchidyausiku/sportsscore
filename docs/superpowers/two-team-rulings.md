# Two-team recording: rulings, postponed items and limits

Decisions taken while building the plan `plans/2026-12-31-two-team-recording.md`, beyond what the
design says. Change any of them; "if wrong" says what it costs.

## Rulings

### Who may do what

- An entry from somebody without the right is answered `forbidden` and not stored, so the phone keeps
  it: rights can come back. If wrong: one more outcome in the sync contract.
- A clock operation or a finish from somebody without any right gives 403 for the whole request.
- Team links belong to the person, not to one role. If wrong: a scorer of A who becomes manager of B
  can also edit A's squad.
- Removing a role cancels all pending invitations of that email in the organisation. If wrong: an
  admin invites again.
- Removing a role that allows recording, or the person, ends all their match access there, and the
  open codes of those matches and teams. A manager's lost role or link cancels the codes they made,
  but people who joined with them stay in. If wrong: a new code.
- A stand-in from another phone never becomes one for a team whose link was removed without choosing
  it. A finish in that request goes without those entries and is needed again.
- The website got a People page in the first task, because links to teams need a place.
- The rule for large touch targets is for the app; the website keeps its sizes.

### Sides and clock

- A flag and "We've entered everything" take a free side of the own team. A lineup does not.
- `cover` takes a side only if it is free, in one step, and the phone names covered sides up front.
- Who records follows the sides that the server gives the person, not their role.
- The home phone gets the clock buttons while nobody has the clock. A phone without news for a minute
  may run a clock of its own.
- "Run the clock here" with a free clock claims it only with the first clock operation.
- Clearing a result names only a phone that runs the clock.
- No button moves on the live page; on the match page a line may appear by itself.

### Disagreements

- A flag says itself which side raised it. A dismissed flag can't be raised again by the same side.
- A goal is never refused because of a flag. The check page marks two entries that may be the same,
  only where an admin's decision added one.
- The number of open flags stands in the heading of the timeline, without a notice during the match.
  If wrong: it is noticed later, at "Check and sign".
- A flag after both teams signed removes their signatures, with a warning first.
- After an admin confirmed, people with limited teams change nothing, also not by taking a side or
  saying "We've entered everything". If wrong: a real late dispute needs an admin.

### Signing

- A one-phone match that becomes a two-team match loses the names typed for it.
- The referee signs after both teams entered everything and no flag is open. The signature falls with
  the record. If wrong: the referee waits a little.
- "Referee must sign" is copied to a match with its result, so a change leaves older results alone.
- An admin can confirm a one-phone match whose required referee never signed.
- The referee's name is recorded on the phone of the team that the account is linked to.
- "We've entered everything" ends when a later period starts. Said before extra time but received
  after it began, it still stands. If wrong: one team believes the other is ready.

### Codes

- The QR opens a page of our website that opens the app. The code stands behind `#`, so no server
  log has it. If wrong: one more tap.
- Nobody can hold access to both teams of a match by code.
- A new code leaves joined people in. Only cancelling ends access.
- 600 attempts an hour for each address, because phones share addresses. Codes are stored as HMAC.

### What followers see

- Lists show only "Provisional"; the match page also shows "Confirmed".
- No message for corrections of a provisional result, but one to those who were told "Full time"
  without "provisional".
- Lists stop following a provisional result 24 hours after kick-off.
- A provisional message that is sent again after a failure may repeat a score.

### How it was built

- The look at the screens and the app tests on the simulator were done together at the end.
- Two minor findings of the last check were postponed (the first two under "The app").

## Postponed

### People and invitations

- No screen lists or cancels pending invitations. Those that a removed admin sent to others stay
  valid. An invitation being made in the moment of a removal can survive it.
- The invitation email does not name the teams, and teams archived meanwhile are dropped silently.
- Removing a role that has nothing to do with recording asks nothing first.

### The app

- Taking the clock after going on alone clears the team's own "We've entered everything"
  (`parts.ts`: send the local clock with its own time).
- The fake servers of the tests keep "entered everything" when a later period starts, accept a
  sign-off from somebody only linked to a team, and ignore covering sides that ran out.
- An undo by a second user can briefly show no effect.
- While a match is postponed, a player moved between the lineups can be refused as a duplicate.
- A live page opened without a side gets no buttons until it is opened again.
- The notice that the clock was lost is gone if the app is closed first.
- "Take back" can name holders whose side can't be taken.
- A phone that was offline while the clock was handed over can, very rarely, send an older period.
- A row that this team already flagged still says "Disagree".
- "Add it" that meets a flag an admin already upheld counts twice, and nobody is told at once.
- "Did not arrive, so nothing is signed" can be wrong for a moment after a timeout.
- A refusal stays on the check page after its cause is gone.
- A refused typed name can keep looking signed for somebody linked to both teams.
- A phone whose clock is set back keeps lists following. The limit of requests per site is doubled
  in mixed cases.
- `openMatch.ts` is long and should be split before the next feature there.

### The server and the website

- The scoring routes have no rate limit. A later one must allow for phones that ask every 10 seconds.
- An admin or scorer who is also linked to the free team removes a league confirmation by recording
  for it, without being told.
- The order of substitutions at the same moment changes minutes, but not the fingerprint.
- A result renewed after a failure is logged as the next reader's act.
- The list of results to confirm names only the missing referee when the entries of a one-phone match
  no longer make its result, and such a match can be confirmed with older statistics.
- Making the result from the entries on the website clears the correction mark without a message.
- "Missing" flags upheld before `eedace0` have no link to their entry (development data only).
- A match finished in its 10th minute gives every player 90 minutes. Older than this plan.
- The new words are in English in Shona and Ndebele.
- `matches` imports `correctedNews` from `scoring`: the direction of the modules.
- Small things in tests and comments: `scoring.e2e-spec.ts` flags that should be a boolean,
  `two-phones.test.ts` skips flags more widely than it says, a long comment in `ActionPad.tsx`.

## Limits, and what a release needs

- Existing team managers can edit no squad or lineup until an admin links them to their team on the
  People page.
- Migrate and start the new API together, outside match hours. A result written in between has no
  label.
- Set `EXPO_PUBLIC_WEB_URL`. The page `/join` has no app store address yet.
- Changing `JWT_ACCESS_SECRET` ends unused codes. A squad stays on a stand-in's phone for up to 14 days
  after the code is cancelled.
- Tried on one iPhone simulator with a script as the other phone. Not tried: two real phones, Android,
  scanning the QR with a camera. `mobile.yml` has not run on GitHub.
- The API test "invites by email" timed out in 3 of about 18 runs. Not explained; Mailpit's name
  lookup for each connection is a suspect (`--smtp-disable-rdns`).
