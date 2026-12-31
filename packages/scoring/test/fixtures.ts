import { readFileSync } from 'node:fs';
import type {
  EventRef,
  EventView,
  MatchFlag,
  ScoringOp,
  ScoringPack,
  ScoringState,
  SideKey,
  SideResult,
  SyncOpResult,
} from '@ss/sdk';
import { openStore, type NewOp, type RequestTimes, type ScoringStore } from '../src';
import { openDb, type TestDb } from './sqlite';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** The server's time when the tests' packs are made. */
export const SERVER_NOW = Date.UTC(2027, 3, 3, 13, 0, 0);
export const iso = (ms: number): string => new Date(ms).toISOString();

export function stateOf(fields: Partial<ScoringState> = {}): ScoringState {
  return {
    revision: 1,
    status: 'LIVE',
    period: 1,
    running: false,
    periodEnded: false,
    elapsedMs: 0,
    serverNow: iso(SERVER_NOW),
    anchorAt: iso(SERVER_NOW),
    homeScore: 0,
    awayScore: 0,
    resultSource: null,
    officialScore: null,
    resultStale: false,
    resultProblem: null,
    recordHash: null,
    verification: null,
    refereeMustSign: false,
    seats: [],
    clockPhone: null,
    twoTeam: false,
    lineups: {
      home: [
        { playerId: 'h1', starter: true, shirtNumber: 1, position: null },
        { playerId: 'h2', starter: true, shirtNumber: 2, position: null },
        { playerId: 'h3', starter: false, shirtNumber: 3, position: null },
      ],
      away: [{ playerId: 'a1', starter: true, shirtNumber: 1, position: null }],
    },
    events: [],
    signOffs: [],
    flags: [],
    ...fields,
  };
}

export function packOf(
  id = 'match',
  state: Partial<ScoringState> = {},
  fixture: Partial<ScoringPack['fixture']> = {},
): ScoringPack {
  return {
    fixture: {
      id,
      divisionId: 'division',
      round: 1,
      home: { id: 'home', name: 'Home', logoUrl: null },
      away: { id: 'away', name: 'Away', logoUrl: null },
      venue: null,
      kickoffAt: iso(SERVER_NOW),
      status: 'LIVE',
      homeResult: null,
      awayResult: null,
      resultSource: null,
      sport: 'football',
      competitionName: 'Cup',
      divisionName: 'First',
      seasonId: 'season',
      ...fixture,
    },
    timezone: 'Africa/Harare',
    squads: { home: [], away: [] },
    mySides: ['home', 'away'],
    teamSides: [],
    everyTeam: true,
    byCode: false,
    orgName: 'Harare League',
    officials: [],
    state: stateOf(state),
  };
}

export function eventOf(seq: number, fields: Partial<EventView> = {}): EventView {
  return {
    id: `event-${seq}`,
    fixtureId: 'match',
    seq,
    type: 'goal',
    teamId: 'home',
    playerId: 'h1',
    secondaryPlayerId: null,
    clockMs: seq * MINUTE,
    period: 1,
    position: null,
    clientId: null,
    voided: false,
    voidedAt: null,
    createdAt: iso(SERVER_NOW),
    ...fields,
  };
}

export const goal = (minute = 1, fields: object = {}): NewOp => ({
  kind: 'event',
  type: 'goal',
  teamId: 'home',
  playerId: 'h1',
  period: 1,
  clockMs: minute * MINUTE,
  ...fields,
});

/** The home team disagrees with an entry, or misses one. */
export const flag = (about: EventRef, fields: object = {}): NewOp => ({
  kind: 'flag',
  side: 'home',
  about,
  ...fields,
});
export const missing = (fields: object = {}): NewOp => ({
  kind: 'flag',
  side: 'home',
  missing: { type: 'goal', period: 1, clockMs: 5 * MINUTE },
  ...fields,
});

export function flagOf(n: number, fields: Partial<MatchFlag> = {}): MatchFlag {
  return {
    id: `flag-${n}`,
    opId: `flag-op-${n}`,
    bySide: 'home',
    about: null,
    missing: null,
    note: null,
    outcome: 'open',
    decidedBy: null,
    decidedAt: null,
    ...fields,
  };
}

export const clock = (fields: object = {}): NewOp => ({
  kind: 'clock',
  period: 1,
  running: true,
  periodEnded: false,
  elapsedMs: 0,
  ...fields,
});

/** A time that the test moves by hand. */
export function phoneClock(start: number) {
  const time = {
    at: start,
    now: () => time.at,
    /** Of a request that took no time and was answered just now. */
    quick: (): RequestTimes => ({ sentAt: time.at, receivedAt: time.at }),
  };
  return time;
}

let ids = 0;
export const newId = (): string => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

export async function newStore(
  time = phoneClock(SERVER_NOW),
  db: TestDb = openDb(),
): Promise<{ db: TestDb; store: ScoringStore; time: ReturnType<typeof phoneClock> }> {
  return { db, time, store: await openStore(db, { now: time.now, newId }) };
}

/** A match of the real server: see apps/api/test/scoring-recordings.e2e-spec.ts. */
export interface Recording {
  sport: string;
  phoneAheadMs: number;
  pack: ScoringPack;
  batches: {
    /** An admin typed this result on the web just before; `fixture` is how it was then. */
    typed?: { home: SideResult; away: SideResult };
    fixture?: ScoringPack['fixture'];
    sentAt: number;
    ops: ScoringOp[];
    results: SyncOpResult[];
    state: ScoringState;
  }[];
  result: RecordedResult;
}
interface RecordedResult {
  home: SideResult;
  away: SideResult;
  players: {
    playerId: string;
    position: string | null;
    minutesPlayed: number;
    stats: Record<string, number>;
  }[];
}

/** A match in which each team records its own side, as the server had it in two orders. */
export interface TwoPhoneRecording {
  sport: string;
  phoneAheadMs: Record<SideKey, number>;
  /** What each phone gets before the match. */
  packs: Record<SideKey, ScoringPack>;
  batches: { phone: SideKey; ops: ScoringOp[] }[];
  orders: {
    name: string;
    /** `batch` is an index of `batches`. */
    sent: { batch: number; sentAt: number; results: SyncOpResult[]; state: ScoringState }[];
    result: RecordedResult;
  }[];
}

const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./recordings/${name}.json`, import.meta.url), 'utf8'));
export const readRecording = (sport: string) => read(sport) as Recording;
export const readTwoPhones = (sport: string) => read(`${sport}-two-phones`) as TwoPhoneRecording;
