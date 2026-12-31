# Public API

Read-only data about leagues and clubs that have published a website on Sports
Score: competitions, fixtures, results, tables, teams, news and calendar feeds.

## Basics

**Base address.** This guide uses `https://api.example.com`. Ask whoever runs
the installation for the real one. All paths here start with `/v1/public`.

**No key.** You do not need an account, a key or a token.

**The site slug.** `:slug` is the organisation's short name, the first part of its
website address: `msasa-valley` for `msasa-valley.example.com`. It is lower case.
`:id`, `:postSlug` and `:key` are values you get from other answers.

**Format.** Requests are `GET`. Answers are JSON, except calendar feeds and images.

**Limits.** 120 requests a minute for each client (an IPv4 address, or an IPv6
/64), unless the operator has chosen another number. Over the limit you get
`429` with `{"message":"rate.limited"}` and a `Retry-After` header: wait that
many seconds. A phone of the Sports Score app sends its own credential in
`x-device` and has that limit to itself (see [Phones](#phones-and-x-device)); other
clients need not send anything.

**Caching.** A successful answer carries `Cache-Control: public, max-age=30` (the
operator may change the number). Keep it that long instead of asking again.
Errors are sent with `no-store`. Images never change under the same address and
are cached for a year. A site that is taken offline disappears once that time has
passed, except its images: each can still be fetched by its own address until the
organisation replaces or removes it.

**Paging.** The directory, fixtures and news lists answer
`{"items": [...], "nextCursor": ...}`.
For the next page, send `nextCursor` back as `cursor`, unchanged, with the same
other parameters. `null` means there are no more. `limit` is 1 to 100 (1 to 50 for
the directory), default 20. The other lists are not paged.

**Errors.** The body is `{"message": "<key>"}`. The key is stable; it is not text
for your users.

| Status | Keys                                                                                                                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `fixtures.invalidView`, `fixtures.invalidLimit`, `fixtures.invalidCursor`, `news.invalidLimit`, `news.invalidCursor`, `directory.invalidQuery`, `directory.invalidLimit`, `directory.invalidCursor` |
| 404    | `sites.notFound` (no such site, or not published), `fixtures.notFound`, `divisions.notFound`, `teams.notFound`, `news.notFound`, `media.notFound`                                                   |
| 429    | `rate.limited`                                                                                                                                                                                      |

A path that is not in this guide also gives 404, in a different shape.

**Dates and times.** Instants such as `kickoffAt` are UTC in ISO 8601. Show them
in the site's `timezone`. `startsOn` and `endsOn` are plain dates in that time zone.

**CORS.** Any website may call the API from the browser. Only `GET` is allowed,
without cookies or credentials. Your script can read `Retry-After`.

**What may change.** New fields, new routes and new values (such as a new sport or
event type) may be added within `/v1`. Ignore what you do not know, and do not
rely on the order of fields.

## What is never included

- Private player details: dates of birth, gender and photos.
- Names of players under 18.
- Players the organisation has hidden.
- Players without a date of birth who have ever been in an age-group team's squad,
  lineup or match events, also when they have left the team since.
- Any player, if the organisation does not show players.
- Draft news, archived competitions and their contents, the reasons for point
  adjustments, and anything about user accounts.
- Who has to confirm a result, who did, and why it is still provisional.

Where a player would appear, `player` can be `null`: the site may not name that
person, or nobody was recorded. The two look the same, and no id is given.
A squad simply leaves such players out, and players whom the organisation has
archived. Those stay in the lineups and events of past matches.

## Routes

The examples use an invented league. Some are shortened with `...`.

### Finding sites

`GET /v1/public/directory`

Every organisation that has published a website, by name.

| Parameter         | Meaning                                                                                |
| ----------------- | -------------------------------------------------------------------------------------- |
| `q`               | At most 100 characters. Every word must be somewhere in the name; case does not matter |
| `limit`, `cursor` | Paging; `limit` is at most 50                                                          |

`?q=valley&limit=1`:

```json
{
  "items": [
    {
      "slug": "msasa-valley",
      "name": "Msasa Valley League",
      "type": "LEAGUE",
      "logoUrl": "/media/1504f08e-b588-4696-86b7-094e49a2e1a6.webp"
    }
  ],
  "nextCursor": null
}
```

### The site

`GET /v1/public/sites/:slug`

```json
{
  "slug": "msasa-valley",
  "name": "Msasa Valley League",
  "type": "LEAGUE",
  "logoUrl": "/media/1504f08e-b588-4696-86b7-094e49a2e1a6.webp",
  "primaryColor": "#14532d",
  "timezone": "Africa/Harare",
  "defaultLocale": "en",
  "showPlayers": true,
  "tagline": "Sunday football since 2009",
  "about": "A community league.",
  "contactEmail": "secretary@example.org",
  "contactPhone": null,
  "links": { "facebook": null, "instagram": null, "x": null, "youtube": null }
}
```

`type` is `FEDERATION`, `LEAGUE` or `CLUB`.

### Competitions, seasons and divisions

`GET /v1/public/sites/:slug/competitions`

```json
[
  {
    "id": "cmxzv134b000wksbzvgkq49hv",
    "name": "Premier Division",
    "sport": "football",
    "seasons": [
      {
        "id": "cmxzv134l0011ksbztylge2j8",
        "name": "2026/27",
        "startsOn": "2026-09-01",
        "endsOn": "2027-05-31",
        "divisions": [{ "id": "cmxzv134u0016ksbz5wra9j29", "name": "Division One" }],
        "current": true
      }
    ]
  }
]
```

Seasons are newest first. One season of each competition that has any is `current`.

### Fixtures and results

`GET /v1/public/sites/:slug/fixtures`

| Parameter              | Meaning                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`                 | `all` (default, oldest first), `results` (completed, newest first) or `upcoming` (from the start of today, and matches in play, oldest first) |
| `divisionId`, `teamId` | Only those matches. An unknown id gives an empty list                                                                                         |
| `limit`, `cursor`      | Paging                                                                                                                                        |

`upcoming` holds every status except `COMPLETED`, so also postponed, cancelled and
abandoned matches: show the `status`. A match that is still `LIVE` stays in it for
24 hours after its kickoff, also past midnight. Statuses are `SCHEDULED`, `LIVE`,
`COMPLETED`, `POSTPONED`, `CANCELLED` and `ABANDONED`.

`?view=results&limit=1`:

```json
{
  "items": [
    {
      "id": "cmxzv137i0023ksbzkd6b4baj",
      "divisionId": "cmxzv134u0016ksbz5wra9j29",
      "divisionName": "Division One",
      "competitionName": "Premier Division",
      "sport": "football",
      "round": 2,
      "home": {
        "id": "cmxzv133w000mksbznqz4p018",
        "name": "Msasa Rovers",
        "gender": "MEN",
        "ageGroup": null,
        "logoUrl": null
      },
      "away": {
        "id": "cmxzv1346000rksbz37t117fi",
        "name": "Kopje United",
        "gender": "MEN",
        "ageGroup": null,
        "logoUrl": null
      },
      "venue": {
        "name": "Msasa Park",
        "address": "12 Example Road, Harare",
        "latitude": -17.8292,
        "longitude": 31.0522
      },
      "kickoffAt": "2026-12-13T13:00:00.000Z",
      "status": "COMPLETED",
      "homeResult": { "score": 2 },
      "awayResult": { "score": 0 },
      "verification": "confirmed",
      "live": null,
      "revision": 41
    }
  ],
  "nextCursor": "eyJrIjoiMjAyNi0xMi0xM1QxMzowMDowMC4wMDBaIiwiaSI6ImNteHp2MTM3aTAwMjNrc2J6a2Q2YjRiYWoifQ"
}
```

A team's `gender` is `MEN`, `WOMEN`, `MIXED` or `OPEN`. `venue` and the results
can be `null`. A result always has `score`; some sports add numbers such as `tries`.

`verification` says whether the result of a `COMPLETED` match is agreed to:

| Value           | Meaning                                                                             |
| --------------- | ----------------------------------------------------------------------------------- |
| `"provisional"` | The result still has to be confirmed, and may change. Say so next to the score      |
| `"confirmed"`   | It has been confirmed. It can still be corrected, and may then be provisional again |
| `null`          | Nobody has to confirm it, or there is no result: say nothing                        |

This field was added later, and more values may follow. Treat a missing or unknown
one as `null`, for example in an answer that you stored.

`live` is the score and clock while the `status` is `LIVE`, and `null` otherwise:

```json
{
  "home": 1,
  "away": 0,
  "period": 2,
  "running": true,
  "periodEnded": false,
  "elapsedMs": 754000,
  "asOf": "2026-12-13T14:20:34.000Z"
}
```

`elapsedMs` is the time played in the `period` at the moment `asOf`, by our clock.
While `running` is true, count on from there with your own timer, starting when
the answer arrived. `periodEnded` tells a break between periods from a pause.
`period` is 0 when nobody keeps the clock: show the score alone. A clock that
nobody has touched for 3 hours is given as stopped.

`revision` goes up as the match is scored, and is 0 before that. Never replace a
match with one of a lower `revision`: it is older. With equal ones the later
answer wins, since a new kickoff time or venue does not raise it.

### One match

`GET /v1/public/sites/:slug/fixtures/:id`

The fields of a fixture, and `lineups`, `timeline` and `pastMeetings`:

```json
{
  "id": "cmxzv137i0023ksbzkd6b4baj",
  "...": "as above",
  "lineups": {
    "home": [
      {
        "player": { "id": "cmxzv135n001gksbzddy1clo8", "name": "Tariro Example" },
        "starter": true,
        "shirtNumber": 9,
        "position": null
      },
      { "player": null, "starter": true, "shirtNumber": 10, "position": null }
    ],
    "away": []
  },
  "timeline": [
    {
      "type": "goal",
      "labelKey": "sports.football.action.goal",
      "side": "home",
      "minute": 13,
      "added": 0,
      "player": { "id": "cmxzv135n001gksbzddy1clo8", "name": "Tariro Example" },
      "secondaryPlayer": null
    }
  ],
  "pastMeetings": []
}
```

`minute` starts at 1 and `added` is stoppage time: `"minute": 45, "added": 3`
reads 45+3. The timeline is in the order things happened.

`lineups` is `null` when neither side has one. `labelKey` is a translation key, not
text, and may be `null`. `pastMeetings` holds up to 5 earlier results between the
two teams, newest first.

### A division's table

`GET /v1/public/sites/:slug/divisions/:id/standings`

```json
{
  "division": {
    "id": "cmxzv134u0016ksbz5wra9j29",
    "name": "Division One",
    "seasonName": "2026/27",
    "competitionName": "Premier Division",
    "sport": "football"
  },
  "columns": [
    { "key": "P", "labelKey": "sports.football.column.P", "format": "int" },
    { "key": "PTS", "labelKey": "sports.football.column.PTS", "format": "int" }
  ],
  "tables": {
    "overall": [
      {
        "position": 1,
        "teamId": "cmxzv133w000mksbznqz4p018",
        "teamName": "Msasa Rovers",
        "values": { "P": 2, "W": 1, "D": 1, "L": 0, "F": 3, "A": 1, "GD": 2, "PTS": 4 },
        "form": ["W", "D"],
        "streak": "W1"
      }
    ],
    "home": ["..."],
    "away": ["..."]
  },
  "computedAt": "2026-12-23T08:17:42.739Z",
  "includesProvisional": false,
  "teams": ["..."],
  "adjustments": [{ "teamId": "cmxzv1346000rksbz37t117fi", "column": "PTS", "delta": -1 }]
}
```

Show the `columns` in their order, taking each row's number from `values`; they
differ between sports and seasons. `tables` and `computedAt` are `null` until the
table has been worked out once. `adjustments` are point changes by the organisers,
already counted in `overall`. `teams` are all teams of the division.

Provisional results count like any other. `includesProvisional` is `true` while the
table has at least one: say so below it. Treat a missing one as `false`.

### A division's leading players

`GET /v1/public/sites/:slug/divisions/:id/leaders`

```json
{
  "boards": [
    {
      "stat": "goals",
      "labelKey": "sports.football.leader.goals",
      "rows": [
        {
          "rank": 1,
          "player": { "id": "cmxzv135n001gksbzddy1clo8", "name": "Tariro Example" },
          "team": {
            "id": "cmxzv133w000mksbznqz4p018",
            "name": "Msasa Rovers",
            "gender": "MEN",
            "ageGroup": null,
            "logoUrl": null
          },
          "value": 7
        }
      ]
    },
    { "stat": "assists", "labelKey": "sports.football.leader.assists", "rows": [] }
  ]
}
```

There is one board for each thing the sport ranks players by, added up over the
completed matches of the division that were scored event by event: a result typed
in as a final score has no player statistics. Each board has at most 20 rows,
best first, and leaves out zeros. Equal values share a `rank` (1, 2, 2, 4) and are
in name order; a tie at the twentieth place is cut in that order. A player has
one row: a player who played for two teams of the division has the numbers of both
added up, and the `team` of the latest of those matches. Players who may not be
named are left out before ranking, so the ranks show no gap. A sport without
leaders has no boards. `labelKey` is a translation key, not text.

### Teams

`GET /v1/public/sites/:slug/teams`

The teams entered in a competition, by name:

```json
[
  {
    "id": "cmxzv133w000mksbznqz4p018",
    "name": "Msasa Rovers",
    "gender": "MEN",
    "ageGroup": null,
    "logoUrl": null,
    "sport": "football"
  }
]
```

`GET /v1/public/sites/:slug/teams/:id`

```json
{
  "id": "cmxzv133w000mksbznqz4p018",
  "name": "Msasa Rovers",
  "gender": "MEN",
  "ageGroup": null,
  "logoUrl": null,
  "sport": "football",
  "homeVenue": { "name": "Msasa Park", "address": "12 Example Road, Harare" },
  "divisions": [
    {
      "id": "cmxzv134u0016ksbz5wra9j29",
      "name": "Division One",
      "competitionName": "Premier Division",
      "seasonName": "2026/27",
      "current": true
    }
  ],
  "squad": [
    {
      "player": { "id": "cmxzv135n001gksbzddy1clo8", "name": "Tariro Example" },
      "shirtNumber": 9,
      "position": null
    }
  ]
}
```

`squad` is that of the current season, and `null` when the site does not show players.

### Calendar feed

`GET /v1/public/sites/:slug/calendar.ics`

An iCalendar file of the matches from 90 days ago onwards (1000 at most).
`?teamId=` and `?divisionId=` narrow it, together or alone; an unknown id gives 404. The calendar's name starts with that team or division.
No player is ever in it. A result that still has to be confirmed says so after the
teams, in the site's language: `Msasa Rovers 2–0 Kopje United (provisional)`.

```text
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Sports Score//Calendar//EN
...
BEGIN:VEVENT
UID:fixture-cmxzv137i0023ksbzkd6b4baj@sportsscore
DTSTART:20261213T130000Z
DTEND:20261213T150000Z
SUMMARY:Msasa Rovers 2–0 Kopje United
LOCATION:Msasa Park\, 12 Example Road\, Harare
STATUS:CONFIRMED
...
END:VEVENT
END:VCALENDAR
```

People can subscribe at the same feed on the website itself:
`https://msasa-valley.example.com/calendar.ics`.

### News

`GET /v1/public/sites/:slug/news`

Newest first. `?limit=1`:

```json
{
  "items": [
    {
      "slug": "msasa-park-reopens",
      "title": "Msasa Park reopens",
      "excerpt": "The pitch has been relaid. Matches return on 10 January.",
      "publishedAt": "2026-12-23T08:17:42.383Z"
    }
  ],
  "nextCursor": "eyJrIjoiMjAyNi0xMi0yM1QwODoxNzo0Mi4zODNaIiwiaSI6ImNteHp2MTNhajAwM2Frc2J6aDBtczFiajUifQ"
}
```

`GET /v1/public/sites/:slug/news/:postSlug`

```json
{
  "slug": "msasa-park-reopens",
  "title": "Msasa Park reopens",
  "body": "The pitch has been relaid.\nMatches return on 10 January.",
  "publishedAt": "2026-12-23T08:17:42.383Z"
}
```

`body` is plain text with `\n` line breaks. Show it as text, never as HTML.

### Images

`GET /v1/public/media/:key`

A logo or crest, as `image/webp`. A `logoUrl` is `/media/<key>`: fetch it from
this route with the same key, or from the organisation's website.

```text
Address:       /v1/public/media/1504f08e-b588-4696-86b7-094e49a2e1a6.webp
Content-Type: image/webp
Cache-Control: public, max-age=31536000, immutable
```

## Live matches

Asking for a match again and again is slow and runs into the limit. To get each
change within a second or so, connect with a [Socket.IO](https://socket.io) client
(version 4) to the path `/v1/live`. It needs no key either.

```js
import { io } from 'socket.io-client';

const socket = io('https://api.example.com', { path: '/v1/live', transports: ['websocket'] });

socket.on('connect', () => {
  const fixtureIds = ['cmxzv137i0023ksbzkd6b4baj'];
  socket.emit('watch', { slug: 'msasa-valley', fixtureIds }, (answer) => {
    if (answer.error) console.log(answer.error);
  });
});
socket.on('match', ({ slug, fixture, lineups, timeline }) => {
  // Show this in place of what you had.
});
```

**Only websockets.** Long polling, which Socket.IO clients try first, is off: set
`transports` as above.

**What you send.** Both answer `{ "ok": true }` or `{ "error": "<key>" }`.

| Message   | Body                   | Effect                                                                           |
| --------- | ---------------------- | -------------------------------------------------------------------------------- |
| `watch`   | `{ slug, fixtureIds }` | Sends each match at once, and again on every change. Adds to what you had before |
| `unwatch` | `{ fixtureIds }`       | Stops that                                                                       |

**What you get.** `match` is `{ slug, fixture, lineups, timeline }`: `fixture` as
in the lists, `lineups` and `timeline` as for one match. It is always the whole
match, so a message you missed does no harm. Changes that follow each other
quickly arrive as one message.

**Errors.** `sites.notFound`, `fixtures.invalidWatch` (the message has another
shape), `fixtures.tooManyWatched`, `rate.limited`, and `errors.unknown`, after
which you can try again. An id that is not a public match of that site is left
out without an error. When a match or its site is no longer public, its messages
just stop.

**Reconnecting.** The client reconnects by itself, but we then no longer know what
it watched. Send `watch` on every `connect`, as above.

**Limits.** A connection over a limit gets a `connect_error` with the message
`rate.limited`, or is simply closed; a `watch` over one answers `rate.limited`.

| Limit                                  | Each connection | Each address (as under Basics) | Each phone of the Sports Score app |
| -------------------------------------- | --------------- | ------------------------------ | ---------------------------------- |
| Connections                            |                 | 500                            | 3                                  |
| Connections that have not finished yet |                 | 1000                           |                                    |
| Matches watched                        | 50              |                                |                                    |
| `watch` messages a minute              | 60              | 3000                           | 300                                |

Phones of the app do not count towards those of their address: they have 5000
connections and 30,000 `watch` messages a minute for each address together. When a
phone opens a fourth connection, its oldest one is ended.

A message to us can be 8 kB at most. Each connection has one Socket.IO session, in
the main namespace: open a new connection rather than joining again.

**Slow connections.** When you read more slowly than matches change, we keep back
what does not fit and send each of those matches as it is once there is room. You
may miss steps in between, never the latest state. A connection is closed
when it has not finished taking what we sent within 30 seconds, when it does not
answer a ping within 60 seconds (Socket.IO clients answer by themselves), or when
it keeps sending messages without reading the answers.

## Phones and `x-device`

This is how the Sports Score app tells us which phone is asking. It needs no account
and says nothing about a person. A website does not need it, and its pages cannot
register: the browser does not let them.

**Registering.** Send `POST /v1/devices` with
`{ "platform": "ios", "locale": "en" }`. `platform` is `ios` or `android`, `locale` is
`en`, `sn` or `nd`. The answer is `{ "deviceId": "...", "secret": "..." }`. Keep both:
the secret is given only once. One address can register 300 phones an hour, unless the
operator has chosen another number; more get `429`.

**Sending it.** The credential is the two with a dot between them, `<deviceId>.<secret>`:

- Requests send it as the header `x-device`.
- Sockets send it when they connect: add `auth: { 'x-device': credential }` to the
  options of `io` above.

The phone then has the limits of a phone, for requests and for live matches. A
credential we do not know is no error: the request or connection just counts for its
address.

The app's other routes under `/v1/devices`, for what a phone follows and its
notifications, are not part of this guide.

## Widgets

To show a table, fixtures or results on another website without writing code, use
a widget. An admin of the organisation copies the code under **Website**, then
**Get widgets**. It looks like this:

```html
<iframe
  data-sportsscore
  src="https://msasa-valley.example.com/embed/table"
  title="League table"
  width="100%"
  height="400"
  style="border:0"
  loading="lazy"
></iframe>
<script async src="https://msasa-valley.example.com/embed.js"></script>
```

The widgets are `table`, `fixtures`, `results`, `countdown` and `scoreboard`.
`?division=<id>` limits one to a division; `?team=<id>` to a team (not for a
table). The script only fits the frame's height to its content.
