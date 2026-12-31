# Tenancy rules

Sports Score is one shared PostgreSQL database. Every tenant-owned row carries
`organisationId`, and isolation is enforced in three places: the API's
`OrgAccessGuard` (`PublicSiteGuard` on public routes), the `tenantScoped()` Prisma extension in `packages/db`, and
the composite foreign keys in the database (see below).
Follow these rules for every new model and route.

## Tenant models

- A **tenant model** is any model whose rows belong to one organisation. Today:
  `Membership`, `TeamAssignment`, `Invitation`, `AuditLog`, and the competition models `Venue`,
  `Team`, `Player`, `Competition`, `Season`, `Division`, `DivisionEntry`,
  `SquadMember`, `Fixture`, `LineupEntry`, `MatchEvent`, `MatchState`,
  `MatchSeat`, `MatchFlag`, `ScoringOp`, `MatchSignOff`, `MatchJoinCode`, `MatchGrant`,
  `Official`, `MatchOfficial`, `PlayerMatchStat`, `StandingsSnapshot`, `StandingAdjustment`,
  and the public-site models `SiteSettings`, `NewsPost`, and `Follow`. `Organisation` itself is not one, nor is
  `Device` (a fan's phone, which belongs to no organisation).
- Every model with an `organisationId` field **must** be listed in
  `TENANT_MODELS` (`packages/db/src/index.ts`). The only way out is the
  `TENANT_EXEMPT` allowlist next to it (empty today), with a comment saying why.
- `packages/db/test/tenant.test.ts` enforces this from the Prisma schema
  (DMMF): it fails when a model has `organisationId` but is not registered, or
  when a `TENANT_MODELS` entry has no `organisationId`.

## Same-tenant composite foreign keys

Competition models never reference each other by `id` alone. Every
intra-tenant reference is a composite relation
`fields: [organisationId, xId], references: [organisationId, id]`, backed by a
`@@unique([organisationId, id])` on the target. The database therefore rejects
(`P2003`) any row that points at another organisation's row, even if a service
check is missed.

- Intra-tenant relations use `onDelete: NoAction` (or `Cascade` for owned
  children such as Season -> Division -> Fixture). NO ACTION is checked at the
  end of the statement, so deleting an Organisation or Competition still
  cascades through the whole graph, while deleting a team that is in use fails.
- Composite FKs cannot use `SetNull` (it would null the shared
  `organisationId`); the API blocks deleting a used venue instead.
- New tenant models must follow the same pattern.
- The database guarantees **same organisation only**. It does not know the
  domain rules, so services must still check that the teams of a fixture
  belong to its division, that a team's sport matches the competition's sport,
  and that lineup and event teams and players belong to the fixture.

## Org-scoped API routes

- Every `/orgs/:orgId/...` route, but for five (see "Match codes"), uses `@UseGuards(JwtGuard, OrgAccessGuard)`
  (JwtGuard may come from the controller), plus `@Roles(...)` when only some
  roles may call it.
- Handlers reach tenant data only through the scoped client: `@OrgDb()` (or
  `req.db`), never the global client. `apps/api/src/prisma.service.spec.ts`
  scans the API source and fails if anything imports `prisma` or
  `tenantPrisma` from `@ss/db`.
- A caller who is not a member of `:orgId` gets **404 `orgs.notFound`**, the
  same answer as for an org that does not exist, so other tenants' ids never
  leak. A member without an allowed role gets 403.
- Add every new org-scoped route to the `routes` table in
  `apps/api/test/tenancy.e2e-spec.ts`; it checks 404 for foreign and missing
  orgs, and 401 without a token, for each route.

## Roles that act for some teams only

A `TEAM_MANAGER` and a `TEAM_SCORER` act for the teams they are linked to
(`TeamAssignment`), and for none without a link. Admins and a `SCORER` act for every
team. `apps/api/src/orgs/team-access.ts` decides it.

- `@Roles(...)` only says that a role may call the route. Whatever writes something of one
  team must also call `requireTeamAccess(tx, ctx, teamId)` (403 `orgs.forbidden`), inside
  the transaction that writes and after its locks, so that a removed link counts at once.
- `TEAM_SCORER` is in `SCORING_ROLES` but not in `LINEUP_ROLES`: it sees no dates of birth.
- A link gives nothing without a team role. Removing the last such role removes the links,
  and so does deleting the team. An archived team stays linked but cannot be newly linked.
- Whatever changes roles or links calls `lockMembers` first (`members.service.ts`). So does whatever
  writes or deletes match codes and grants, and what deletes fixtures. Lock order everywhere: the
  organisation (`lockMembers`), divisions by id, the fixture. Recording a match needs only the last
  two, so it never waits for a change of members.
- `Invitation.teamIds` has no foreign keys: the teams are looked up in the organisation
  when it is created and again when it is accepted.
- Removing a role deletes all of that person's unused invitations to the organisation, and
  unlinking a team takes it out of them, so that an old invitation cannot undo either. Match codes
  follow the same rule (below).
- Members and their email addresses are shown to `INVITER_ROLES` only.

### Recording a match

Each side of a match has one seat (`MatchSeat`): the phone that records it. One phone runs
the clock (`MatchState.deviceId`). `apps/api/src/scoring/seats.ts` decides both.

- The scoring routes are for `SCORING_ROLES`. A team role opens only the matches of linked
  teams (403 `orgs.forbidden` for others), and gets the full squad only of a side that it
  records or covers.
- Rights and seats are read again for every operation, inside its transaction and under the
  fixture's lock. An operation for the other team is answered `forbidden`, one for what
  another phone has `taken`. Neither is stored, so the phone can send it again.
- A team role may cover for the other team only while that side is free, and must name it. The
  phone does so with `cover` in every request that has operations for such a side. It is given
  before the operations, so the end of the match cannot overtake the covered side's goals. The
  team itself gets a covered side back without asking.
- `take` moves a side or the clock from another phone, for a person who has said so. `cover`
  gives only what nobody has: no seat, or a covering seat whose holder may record nothing here
  any more. It leaves every other phone alone, also another one of the same person.
- A flag (`MatchFlag`) says that an entry of the other team is wrong, or that one is missing.
  It needs the seat of the side that flags, and changes nothing of the match. It ends when the
  other team corrects, removes or adds the entry, when the flagging side takes it back, or when
  someone in `ADMIN_ROLES` decides. `apps/api/src/scoring/flags.service.ts` has the rules.
- The result of a match that two teams record (`MatchState.twoTeam`) follows its entries. A
  change after the end sets `resultStale`, and `result-renewal.service.ts` makes the result again
  in a transaction of its own. When the entries make no valid result the old one stays, and
  `resultProblem` says why.
- Both teams sign the same record, each by the account of somebody linked to the team, and
  nobody for both. `POST …/sign` takes the `recordHash` of the state that the person saw and is
  refused under the fixture's lock when the match is another one by then. An admin signs for no
  team without a link to it, but may confirm the result with a reason (`POST …/confirm`).
- A referee has no account. `POST …/referee-sign` takes the name as typed on the phone of somebody
  with a seat, or of an admin or neutral scorer, and keeps who typed it, for which team, and who
  was appointed then. That is part of the record, so it removes the teams' signatures, and they
  sign after it. With `Competition.refereeMustSign` they cannot sign before (`scoring.refereeFirst`).
- A match takes that setting over with its result (`Fixture.refereeMustSign`) and loses it when the
  result is cleared. Ask `needsReferee`, never the competition: a change of the setting must touch no
  match that has a result.
- `Fixture.verification` says how far a result is agreed to. Only `refreshVerification`
  (`apps/api/src/matches/verification.ts`) writes it. Call it in every transaction that changes
  the result or its source, the sign-offs or `twoTeam`; after a change of an entry or a lineup
  call `recordChanged`, which also removes the signatures, the referee's too.
- The public gets one word for it, or none. `publicVerification` (`packages/db/src/public.ts`)
  alone turns what is stored into that, for the API and the worker. It does not say that the
  league confirmed a result, nor what a provisional one waits for.
- A provisional result may change without a word to the followers. Whatever changes one that was
  not provisional sets `MatchState.tellCorrection`, and they hear once when the score changes.
  A change that leaves the score alone leaves the mark.
- Whatever changes a match locks its division first, if it changes the result, and then the
  fixture. Never the other way round.
- Phones' ids, scorers', signers' and officials' names, the notes of flags, the reason of a confirmation and
  `recordHash` are for those who may open the match in the scoring routes: never in a public
  answer, a socket message, a log or the audit data.

### Match codes

A code (`MatchJoinCode`) lets somebody without a role in the organisation record for one team in
one match. Using it stores a `MatchGrant`. `apps/api/src/scoring/join.service.ts` does both.

- **The five routes.** `MatchAccessGuard` takes the place of `OrgAccessGuard` on the pack, `state`,
  `sync`, `sign` and `referee-sign` of a match, and on nothing else. It lets in `SCORING_ROLES`, and
  whoever has a grant for exactly this fixture in this organisation. Everybody else gets the
  answers of `OrgAccessGuard`. Never put it on another route: `tenancy.e2e-spec.ts` tries every
  route of `/orgs/:orgId` with a grant.
- **What a grant is.** In `rightsOf` it counts as a link to that team for this one match, read under
  the same lock, so a cancelled one ends in the middle of a batch. It makes nobody neutral, and
  counts for nothing beside a link to the other team. Nothing else may read `MatchGrant` as a
  right: not `teamAccessOf`, not `requireTeamAccess`, not a list of members.
- **How long.** Both work until 24 hours after the kickoff as it is now. That is worked out when they
  are used (`grants.ts`) and never stored, so a match that is moved takes them along.
- **Who.** `ADMIN_ROLES` for both teams, a `TEAM_MANAGER` for linked teams (`codeAccessOf`). A neutral
  scorer makes none.
- A team has one code in a match. A new one takes its place and leaves in whoever has joined.
  Cancelling ends the code and every grant for the team.
- **A removal ends them** (`endCodes` in `members.service.ts`, in the transaction of the removal). When
  somebody may no longer make codes for a team, by a role or a link that went, the codes that they
  made for it (`createdById`) are deleted. Their own grants go for each team that they are unlinked
  from. All of them in the organisation go with any role in `SCORING_ROLES`, also when the person
  stays a member by another role, and with the last role: taking a recording role away takes
  recording away. Links that still stand are not touched, and losing any other role ends nothing.
  With each of their grants goes the open code of that match and team, whoever made it: they know
  it, and could come back in with it. Other people who joined with such a code stay in, so that
  a manager's exit does not stop a match that is being recorded: an admin can end their access on
  the page of the match, or make a new code there.
  What remains: somebody who only knows a colleague's code, and has not used it, can use it until
  it is cancelled or replaced. Nothing stored says who knows a code, so the People page says so
  before such a removal.
- **Deleting an account** has no route today. One that does must first delete the codes that the
  account made: `createdById` would only become null (`SetNull`) and leave them working.
- **Nobody acts for both teams.** One grant per person and match (unique in the database), and none
  for somebody who may record for the other team (409 `scoring.otherTeam`, only once the code
  proved right). Whoever may record for the team anyway gets no grant.
- **The code is a secret.** Only an HMAC-SHA-256 of it is stored, with a key derived from
  `JWT_ACCESS_SECRET`, as a copy of the table alone could be tried against every code there is.
  Changing that secret ends all open codes, but no access that they gave. Only the answer that made
  a code has it. It
  goes in a request's body, never in a path or a query, and never into a log, an error, the audit
  data or Redis. Everything wrong with one gets the same 404 `scoring.badCode`, and each attempt
  counts (`JoinLimitGuard`: 10 a minute per account, 600 an hour per address, as
  whole mobile networks share one).
- **Two reads on the unscoped client**, as a code and a person know no organisation: `join` finds
  the organisation and the fixture of a code by its hash; `joined` finds the user's own grants,
  always `where: { userId }`. Whatever follows is on the client of that organisation, and
  `join` reads the code again there, under the fixture's lock.

### Officials

`Official` holds the names and contact details of referees. Only the officials routes
(`/orgs/:orgId/officials`, `ADMIN_ROLES`) answer with a phone number or an email address.

- Who officiates a match (`MatchOfficial`) is read by every member, by name and role. It is no part
  of `recordHash` and cancels no signature.
- Audit rows hold ids, roles and field names: never a name, a phone number or an email address.
- Nobody is deleted, only archived: past matches keep their officials.

## Phones and their follows

Fans have no account. `/v1/devices` is for their phones: `x-device:
<deviceId>.<secret>` says which one (`DeviceAuth`), and nothing about a user or
about the scorer's `deviceId` of the sync route. `Device` is not a tenant model.

A `Follow` is one, but the list of a phone spans organisations. So
`DevicesService`, and only for the phone that asks:

- reads and deletes its follows on the unscoped client, always `where: { deviceId }`;
- writes each organisation's rows, and checks their targets, with that
  organisation's `forOrg` client. The scoped creates and the delete run in one
  `prisma.$transaction([...])`, which first updates the `Device` row to lock it.

`targetId` has no foreign key (it is a team, competition or fixture, by `kind`):
a row may outlive its target, or its site may be unpublished, so whoever reads
follows checks that the target is still public. Anything that acts on follows
(notifications) starts from `organisationId`, with that organisation's client.

The worker does so in `apps/worker/src/notify/`: it finds the follows of a match with
the scoped client, then reads and clears push tokens by device id on the unscoped one.
Push tokens stay in the database: never in a job, an error or a log. Messages name no
player, whatever the site shows.

## Public routes

`/v1/public/...` needs no login. It is read-only. Only here and over the live
socket (below) does tenant data leave without a membership.
[public-api.md](../public-api.md) describes both for outside developers; `apps/api/test/public-docs.e2e-spec.ts`
fails when its routes and the router's differ.

**The way in**

- Every `/public/sites/:slug/...` controller uses
  `@UseGuards(RateLimitGuard, PublicSiteGuard)`, in that order, so that guessing
  at slugs is limited too, and `@UseInterceptors(PublicCacheInterceptor)`.
  Handlers reach tenant data only through `@Site()`'s `db`.
- Two routes have no site and are rate limited only. `GET /public/media/:key`
  serves uploaded logos and crests by their unguessable key.
  `GET /public/directory` lists the organisations for which `publicSiteOf` finds a
  site: slug, name, type and logo, nothing else.
- An unknown, reserved, malformed or unpublished slug always gets the same
  **404 `sites.notFound`**. A row that is hidden, foreign or missing gives its
  area's `notFound` key, the same for all three.

**What may be read**

- What makes a site, a team or a fixture public is defined in
  `packages/db/src/public.ts`, for the API and the worker's notifications alike.
- Nothing of an archived competition: every query for its seasons, divisions,
  fixtures and tables filters on `archivedAt`, also the queries behind a filter
  (`teamId`, `divisionId`). A team is listed only while it is not archived and is
  entered in a competition that is not.
- Only published news (`publishedAt` set).
- A team's squad leaves out archived players. They stay in the lineups and events of
  past matches.
- Responses are built field by field in `apps/api/src/public/views.ts`, with the
  `PUBLIC_*_SELECT` lists next to them. Never spread a row or reuse an admin view.
  Never public: dates of birth, player gender, `photoUrl`, user data, adjustment
  reasons, audit data, voided events, and `createdAt`/`updatedAt` (except as the
  change stamps of calendar events).

**Naming a player** is decided only by `isPubliclyNamed` in
`apps/api/src/public/visibility.ts`, and every response loads its players with
`loadPublicPlayers`. A player is not named:

- while the organisation does not show players (`showPlayers`);
- when hidden from public pages (`hiddenFromPublic`);
- when under 18, by the date in the organisation's time zone;
- without a date of birth, when they were ever in an age-group team's squad,
  lineup or match events (voided ones too), in any season. Such rows can be edited
  and deleted, and a team can lose its age group, so the player keeps a mark:
  `Player.wasInAgeGroupTeam`. Whatever writes a squad, a lineup, a match event or a
  team's `ageGroup` must set it in the same transaction, with the functions of
  `apps/api/src/club/age-group.ts`. Nothing ever clears it.

Anyone not named is `null`, or left out of a list: not even their id leaves.

**Caching and other sites**

- Everything under `/v1/public` starts as `no-store`; only a successful answer is
  marked cacheable (`PUBLIC_CACHE_SECONDS`; images for a year). So unpublishing
  or archiving takes effect within that time. An image is the exception: it stays
  reachable by its own address after unpublishing, until it is replaced or removed.
- CORS allows any origin, `GET` only, without credentials.
- The public pages and widgets of the web app call only this API, never the
  session API, and keep its answers no longer than `PUBLIC_CACHE_SECONDS`
  (`apps/web/lib/shared-cache.ts`).

**Adding a route**

- Add it to `PUBLIC_ROUTES` in `apps/api/test/public-sweep.e2e-spec.ts`, which
  searches the raw responses for private values and fails while a route is
  missing; store any new private value there.
- Describe it in `docs/public-api.md`.

**The live socket** (`/v1/live`, `apps/api/src/live/`) sends a watched match to
anyone, whenever it changes.

- What it sends is built by `PublicMatchesService`, so all of the above holds for
  it. Never put anything else into a message.
- The slug given with `watch` decides the organisation, and only ids that its own
  client finds are watched. Every message is built anew from the database, after
  checking again that the site is published.
- Between API processes only the ids of a changed match travel, on the Redis
  channel `<QUEUE_PREFIX>:live`.
- **Whatever changes what a public match shows must call
  `LivePublisher.changed(orgId, fixtureId)` once, after its commit.** It never
  throws or waits: without Redis, scoring goes on, and watchers
  get the match once the API listens again or with its next change. A signature, a flag or
  a side that is done is not public: those call it only when `publicVerificationOf` differs
  after them.

## What `tenantScoped()` does and does not do

On tenant models it ANDs `organisationId` onto every read, count, aggregate,
update and delete, and pins creates and upserts to the org. It **rejects**
(throws `TenantScopeError`):

- any relation write whose target is a tenant model (connect, disconnect, set,
  create, ...), on any model: composite FKs carry `organisationId`, so Prisma
  would copy the connected row's org into the row and move it across tenants.
  Set the scalar id (e.g. `homeVenueId`) instead; the FK then rejects a foreign
  id with `P2003`;
- nested relation writes other than a to-one `{ connect }` to a non-tenant
  model such as `User` (no nested create/update/delete/connectOrCreate/
  disconnect/set);
- `select`/`include` of relations deeper than one level, including nested
  `_count`;
- `where`, `having` and `orderBy` that reach into a to-many relation at any
  depth;
- `cursor` and `connect` unique inputs that filter a to-many relation (the
  cursor is also pinned to the org);
- any operation it does not know (fail closed).

It does **not** scope:

- non-tenant models (`Organisation`, `User`, `Country`, `RefreshToken`, `Device`),
  including their includes of tenant relations;
- raw SQL (`$queryRaw`, `$executeRaw`). Avoid raw SQL on tenant tables; if
  unavoidable, filter by `organisationId` by hand and get it reviewed.

## Personal data

Never return `User` rows without an explicit `select` that leaves out
`passwordHash` (see `PUBLIC_USER_SELECT` in `apps/api/src/auth/auth.service.ts`). Including `user: true` from a
tenant model returns the hash; use `user: { select: { ... } }`.
