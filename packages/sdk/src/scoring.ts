import type {
  EventView,
  FixtureStatus,
  FixtureView,
  LineupEntryInput,
  LogEventInput,
} from './types';

export type SideKey = 'home' | 'away';

/** What an official does in a match, the referee first. */
export const OFFICIAL_ROLES = ['REFEREE', 'ASSISTANT_1', 'ASSISTANT_2', 'FOURTH'] as const;
export type OfficialRole = (typeof OFFICIAL_ROLES)[number];

/** Those whose names are typed on the one phone that recorded a match. */
export const SIGN_OFF_ROLES = ['HOME_CAPTAIN', 'AWAY_CAPTAIN', 'REFEREE'] as const;
export type SignOffRole = (typeof SIGN_OFF_ROLES)[number];

/**
 * How far a result is agreed to. `provisional`: of two teams, and not both have signed it, or of
 * one phone, and the referee who must sign has not.
 * `confirmed`: both signed the match as it is. `league`: an admin confirmed it, with a reason.
 * `onePhone`: names were typed on the phone that recorded it. Null: no result, one that an admin
 * typed, or one phone without a sign-off.
 */
export type Verification = 'provisional' | 'confirmed' | 'league' | 'onePhone';

/** Somebody's agreement to the match. Only those who may record it see these. */
export interface SignOff {
  role: SignOffRole | 'HOME_TEAM' | 'AWAY_TEAM' | 'LEAGUE';
  /** `typed`: a name on a phone. `account`: the team, by its account. `league`: an admin. */
  method: 'typed' | 'account' | 'league';
  /** As it was then. It may be empty. */
  name: string;
  /**
   * Of the referee in a match of two teams: on whose phone the name was typed. Null for a name
   * typed on the one phone of a match, and when the account is gone.
   */
  userId: string | null;
  /** Why an admin confirmed the result. */
  reason: string | null;
  /**
   * Of the referee: who was appointed at that time; null for nobody. `isStandIn` of `@ss/core`
   * says whether somebody else signed.
   */
  appointedName: string | null;
  /** Of the referee: the team on whose phone it was typed. Null for a league scorer's. */
  side: SideKey | null;
  signedAt: string;
}

/** `recordHash`: of the state that the person saw. */
export interface SignInput {
  side: SideKey;
  recordHash: string;
}

/** `name`: 1 to 120 characters, without control characters. */
export interface RefereeSignInput {
  name: string;
  recordHash: string;
}

/** `reason`: 1 to 200 characters, without control characters. */
export interface ConfirmInput {
  reason: string;
  recordHash: string;
}

/** A match whose result is provisional, and what it waits for. */
export interface WaitingMatch extends ScoringFixture {
  /** Disagreements that nobody has settled. */
  openFlags: number;
  /** The referee must sign, and has not. */
  refereeMissing: boolean;
  /** The sides that have not said that they entered everything. None in a match of one phone. */
  notDone: SideKey[];
  /** None in a match of one phone. */
  notSigned: SideKey[];
  /** Why the entries make no valid result: an i18n key. */
  resultProblem: string | null;
}

export interface WaitingMatches {
  /** The oldest first, at most 100. */
  items: WaitingMatch[];
  /** There are more than these. */
  more: boolean;
}

/** Days (YYYY-MM-DD) in the org's timezone, both included: today to 7 days on, at most 31 apart. */
export interface ScoringFixturesQuery {
  from?: string;
  to?: string;
}

/** `logoUrl` is `/media/<key>`; null for a team without a crest. */
export type ScoringTeam = FixtureView['home'] & { logoUrl: string | null };

export interface ScoringFixture extends FixtureView {
  home: ScoringTeam;
  away: ScoringTeam;
  competitionName: string;
  divisionName: string;
  seasonId: string;
}

export interface PackPlayer {
  playerId: string;
  name: string;
  shirtNumber: number | null;
  position: string | null;
}

/** All that is needed to score a match without a connection. */
export interface ScoringPack {
  fixture: ScoringFixture;
  timezone: string;
  /**
   * The squads, and anyone else the match already names for the team. Of a side that the user
   * may not record and does not cover, only those whom the match names.
   */
  squads: { home: PackPlayer[]; away: PackPlayer[] };
  /** The sides that the user may record without covering. */
  mySides: SideKey[];
  /** Those of a team that the user is linked to: it gets its side back from whoever covers. */
  teamSides: SideKey[];
  /** An admin or a neutral scorer, who may act for every team, and type the sign-offs. */
  everyTeam: boolean;
  /** The user got in with a match code, and has nothing else here: it ends when that does. */
  byCode: boolean;
  /** The organisation's name, for somebody who does not belong to it. */
  orgName: string;
  /** Who was appointed, the referee first. Names only. */
  officials: { role: OfficialRole; name: string }[];
  state: ScoringState;
}

/** The code that lets somebody record for one team in one match. Only this answer has it. */
export interface MatchCode {
  /** Eight characters: `formatMatchCode` of `@ss/core` puts a hyphen in the middle. */
  code: string;
  expiresAt: string;
}

/** The code of one team of a match, for those who may make it. */
export interface MatchCodeStatus {
  teamId: string;
  hasCode: boolean;
  /** How many people have joined for the team, with this code or an earlier one. */
  joined: number;
  /** When a code of this match stops working, and what it gave. It moves with the kickoff. */
  expiresAt: string;
}

/** What a code is for. */
export interface JoinResult {
  orgId: string;
  fixtureId: string;
  teamId: string;
}

/** A match that the user has joined with a code. */
export interface JoinedMatch {
  org: { id: string; name: string; timezone: string };
  teamId: string;
  fixture: ScoringFixture;
}

/** Exactly one: `eventOpId` for an event of a phone, `eventId` for one logged on the web. */
export interface EventRef {
  eventOpId?: string;
  eventId?: string;
}

/** An action that one team misses in what the other has recorded. */
export interface MissingEntry {
  type: string;
  period: number;
  clockMs: number;
}

/**
 * The team of `side` disagrees with the other one: an entry of it is wrong, or one is missing.
 * It changes nothing of the match. It needs the seat of `side`, in a match of two teams whose
 * sides are on two phones. `note`: 1 to 200 characters, without control characters.
 *
 * `flagOpId`: the `opId` of the flag, which its own side takes back.
 */
export type FlagOps =
  | { kind: 'flag'; side: SideKey; about: EventRef; missing?: undefined; note?: string }
  | { kind: 'flag'; side: SideKey; missing: MissingEntry; about?: undefined; note?: string }
  | { kind: 'withdrawFlag'; flagOpId: string };

/** `opId` is a UUID made on the phone; `at` is the phone's time in epoch milliseconds. */
export type ScoringOp = { opId: string; at: number } & (
  | { kind: 'lineup'; teamId: string; entries: LineupEntryInput[] }
  /** A clock that runs and a period that has ended exclude each other. */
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
      /**
       * For a correction: the event that this one is logged in place of, which the same phone
       * must have voided just before. Refused with `scoring.eventRemoved` when someone else
       * had voided it already.
       */
      replaces?: EventRef;
      /**
       * The id of the flag about something missing that this action settles. The action counts
       * whatever has become of the flag.
       */
      answers?: string;
    }
  | ({ kind: 'void' } & EventRef)
  | FlagOps
  /**
   * The team of `side` has entered everything. It needs the seat of the side, in a match of two
   * teams. It stays so until another phone takes the side or the result is cleared.
   */
  | { kind: 'done'; side: SideKey }
  | { kind: 'finish' }
  /**
   * `name`: 1 to 120 characters. The score is the one that was signed: refused with
   * `scoring.otherScore` when it is not that of the official result, and with
   * `scoring.signOnline` in a match of two teams: there each team signs with its account.
   */
  | { kind: 'signOff'; role: SignOffRole; name: string; homeScore: number; awayScore: number }
);

/** What one phone at a time has of a match. */
export type MatchPart = SideKey | 'clock';

export interface SyncInput {
  deviceId: string;
  /**
   * Taken from another phone, because the person said so. It works once, before the operations,
   * and also without any. What the person may not have is left out: see `state` in the answer.
   * Free sides of one's own and a free clock need no taking.
   */
  take?: MatchPart[];
  /**
   * Sides to record for a team that is not the person's, as far as nobody has them. It works
   * together with `take`, and never moves a side from another phone, not even from another one
   * of the same person. So it is safe to name a side with every request that has operations
   * for it. For a side that was not given, they are answered `forbidden` or `taken`.
   */
  cover?: SideKey[];
  /** The phone's time when it sent this, in epoch milliseconds. */
  sentAt: number;
  /** At most 100. */
  ops: ScoringOp[];
}

export interface SyncOpResult {
  opId: string;
  /**
   * `held`: an admin has postponed, cancelled or abandoned the match (`state.status`). Nothing
   * was stored: keep the operation, and send it again later. It is applied once the match is
   * reinstated. Once a clock change, a finish, a `done` or a sign-off is held, send no later one
   * of these before it; once anything else but a lineup is held, nothing but lineups. Keep an
   * operation with any other outcome too. A sign-off alone is also held when the user may not
   * give one now, whatever the match's status. Only then there is an `error`. Nothing else has
   * to wait for that, and sending it again helps only once the user has the right to it.
   *
   * `taken`: another phone has the `part` that the operation needs, and `holderName` is its
   * user. `forbidden`: the user may not act for the team of `part`, and does not cover for it
   * (any more). Nothing was stored for these either. Everything about an operation that was
   * not applied for such a reason (`eventOpId`, `flagOpId`) must be sent with it or after it, never before.
   */
  outcome: 'applied' | 'duplicate' | 'rejected' | 'held' | 'taken' | 'forbidden';
  /** Of `taken` and `forbidden`; the latter is always about a side. */
  part?: MatchPart;
  /** Of `taken`. It may be empty. */
  holderName?: string;
  /** Why it was rejected or forbidden, or held for want of a right: an i18n key. */
  error?: string;
}

export interface SyncResult {
  /** One for each operation, in the order they were sent. */
  results: SyncOpResult[];
  state: ScoringState;
}

/** The phone that records one side. A side keeps its seat when the match is over. */
export interface Seat {
  side: SideKey;
  deviceId: string;
  /** Of its user. It may be empty. */
  name: string;
  /** team: linked to it. neutral: admin or league scorer. covering: stands in for it. */
  kind: 'team' | 'neutral' | 'covering';
  doneAt: string | null;
}

/** Where one team disagrees with the other. */
export interface MatchFlag {
  id: string;
  /** The id that the phone gave it. */
  opId: string;
  /** The side that flags. It is about the other one. */
  bySide: SideKey;
  /**
   * The id of the event that is wrong. When one is `missing`: null, or that of the event that an
   * admin added for it.
   */
  about: string | null;
  missing: MissingEntry | null;
  note: string | null;
  /**
   * `corrected`: the other team removed or corrected the entry, or added it. `upheld` and
   * `dismissed`: an admin agreed, or let the match stand.
   */
  outcome: 'open' | 'corrected' | 'withdrawn' | 'upheld' | 'dismissed';
  /** The name of whoever ended it, if it is known. */
  decidedBy: string | null;
  decidedAt: string | null;
}

/** `event`: only to uphold a flag about something missing, and then required. */
export interface FlagDecisionInput {
  outcome: 'upheld' | 'dismissed';
  event?: LogEventInput;
}

export interface ScoringState {
  /** Rises with every change of the match, also when another phone takes a side or the clock. */
  revision: number;
  status: FixtureStatus;
  /** 0 until the match starts. */
  period: number;
  running: boolean;
  /** Tells a break between periods from a pause within one. */
  periodEnded: boolean;
  /** Time played in the period up to `anchorAt`; a running clock adds the time since then. */
  elapsedMs: number;
  serverNow: string;
  anchorAt: string;
  homeScore: number;
  awayScore: number;
  resultSource: 'MANUAL' | 'EVENTS' | null;
  /**
   * The score of the result; null while there is none. Actions that arrive after a finish
   * change the score above. The result follows by itself in a match of two teams, and otherwise
   * when the match is finished again.
   */
  officialScore: { home: number; away: number } | null;
  /**
   * The entries have changed since the result was made from them. In a match of one phone it is
   * said only while the result waits for the referee, and only when they make another one: then
   * the match has to be finished again.
   */
  resultStale: boolean;
  /** Why they make no valid result: an i18n key. The one before them stays. */
  resultProblem: string | null;
  /**
   * What the match is when both teams sign it: the teams, the result, the lineups and the entries
   * that count. Only the server works it out. Null while there is nothing to sign.
   */
  recordHash: string | null;
  verification: Verification | null;
  /**
   * The referee has to sign, before the teams do. As the competition says, until the match has
   * its result. A result that an admin typed needs nobody.
   */
  refereeMustSign: boolean;
  /** Of the sides that somebody records, home first. */
  seats: Seat[];
  /** The phone that runs the clock, until the match is finished. */
  clockPhone: { deviceId: string; name: string } | null;
  /** Someone has recorded a side for its team, or covered for it. It stays true. */
  twoTeam: boolean;
  lineups: { home: LineupEntryInput[]; away: LineupEntryInput[] };
  /** Voided ones included, in seq order. */
  events: EventView[];
  signOffs: SignOff[];
  /** Settled ones included, in the order in which they arrived. */
  flags: MatchFlag[];
}
