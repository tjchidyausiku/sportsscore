import type {
  EventView,
  FixtureStatus,
  FixtureView,
  LineupEntryInput,
  LogEventInput,
} from './types';

export type SideKey = 'home' | 'away';

export const SIGN_OFF_ROLES = ['HOME_CAPTAIN', 'AWAY_CAPTAIN', 'REFEREE'] as const;
export type SignOffRole = (typeof SIGN_OFF_ROLES)[number];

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
  state: ScoringState;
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
  | { kind: 'finish' }
  /**
   * `name`: 1 to 80 characters. The score is the one that was signed: refused with
   * `scoring.otherScore` when it is not that of the official result.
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
   * reinstated. Once a clock change, a finish or a sign-off is held, send no later one of
   * these before it; once anything else but a lineup is held, nothing but lineups. Keep an operation
   * with any other outcome too.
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
  /** Why it was rejected or forbidden: an i18n key. */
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
  /** The id of the event that is wrong; null when one is `missing`. */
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
   * change the score above, but the result only when the match is finished again.
   */
  officialScore: { home: number; away: number } | null;
  /** Of the sides that somebody records, home first. */
  seats: Seat[];
  /** The phone that runs the clock, until the match is finished. */
  clockPhone: { deviceId: string; name: string } | null;
  /** Someone has recorded a side for its team, or covered for it. It stays true. */
  twoTeam: boolean;
  lineups: { home: LineupEntryInput[]; away: LineupEntryInput[] };
  /** Voided ones included, in seq order. */
  events: EventView[];
  signOffs: { role: SignOffRole; name: string; signedAt: string }[];
  /** Settled ones included, in the order in which they arrived. */
  flags: MatchFlag[];
}
