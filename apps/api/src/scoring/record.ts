import { createHash } from 'node:crypto';
import type { Fixture, LineupEntry, MatchEvent, MatchSignOff, MatchState } from '@ss/db';
import type { SideKey } from './seats';

/** One player of a lineup. */
export interface RecordLineupEntry {
  side: SideKey;
  playerId: string;
  starter: boolean;
  shirtNumber: number | null;
  position: string | null;
}

/** One entry that counts. Equal ones stay as often as they are there. */
export interface RecordEntry {
  side: SideKey;
  type: string;
  playerId: string | null;
  secondaryPlayerId: string | null;
  position: string | null;
  period: number | null;
  clockMs: number;
}

/**
 * What both teams sign. Not in it, as it changes nothing of the match: ids and the order of
 * arrival, who recorded it and is done, flags, the teams' signatures, the clock and names.
 */
export interface MatchRecord {
  teams: Record<SideKey, string>;
  /** As stored, with all that the sport counts for a side. */
  result: Record<SideKey, unknown>;
  lineups: readonly RecordLineupEntry[];
  entries: readonly RecordEntry[];
  /** How many were played: with extra time, the minutes are others. Null without a clock. */
  periods: number | null;
  /**
   * The referee's sign-off: the name as typed, who was appointed then, and the team on whose
   * phone it was typed. So the teams sign it too.
   */
  referee: { name: string; appointed: string | null; team: SideKey | null } | null;
}

/** Raise it when the form changes: an old signature then no longer fits. */
const VERSION = 1;

/** JSON with one spelling: the keys sorted, whatever order they were written in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value ?? null);
  const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`).join(',')}}`;
}

const sorted = (list: readonly object[]) =>
  list
    .map((item) => ({ item, text: canonical(item) }))
    .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    .map(({ item }) => item);

/**
 * The fingerprint of a record: SHA-256, in hex. It tells whether two people saw the same, and
 * is no secret. Only the server works it out.
 */
export function recordHash(record: MatchRecord): string {
  const { teams, result, lineups, entries, periods, referee } = record;
  const text = canonical({
    v: VERSION,
    teams,
    result,
    lineups: sorted(lineups),
    entries: sorted(entries),
    periods,
    referee,
  });
  return createHash('sha256').update(text).digest('hex');
}

interface Match {
  fixture: Pick<
    Fixture,
    'homeTeamId' | 'awayTeamId' | 'homeResult' | 'awayResult' | 'status' | 'resultSource'
  >;
  /** Whether the referee must sign: see `needsReferee`. */
  refereeMustSign: boolean;
  signOffs: readonly Pick<MatchSignOff, 'role' | 'name' | 'appointedName' | 'side'>[];
  state: Pick<MatchState, 'twoTeam' | 'period'> | null;
  /** The entries no longer make the result: see `ScoringState.resultStale`. */
  resultStale: boolean;
  lineups: readonly LineupEntry[];
  /** Voided ones included. */
  events: readonly MatchEvent[];
}

/**
 * The hash of a match as it is in the database. Null when there is nothing to agree to:
 * only a finished match has a record, of two teams or one that the referee must sign, and only
 * while `resultStale` does not say that its entries make another result.
 */
export function hashOfMatch(match: Match): string | null {
  const { fixture, refereeMustSign, signOffs, state, resultStale, lineups, events } = match;
  const { homeTeamId, awayTeamId, status, resultSource } = fixture;
  if (status !== 'COMPLETED' || resultSource !== 'EVENTS') return null;
  if (!(state?.twoTeam || refereeMustSign) || resultStale) return null;
  const referee = signOffs.find((s) => s.role === 'REFEREE');
  const sideOf = (teamId: string): SideKey => (teamId === homeTeamId ? 'home' : 'away');
  return recordHash({
    teams: { home: homeTeamId, away: awayTeamId },
    result: { home: fixture.homeResult, away: fixture.awayResult },
    lineups: lineups.map(({ teamId, playerId, starter, shirtNumber, position }) => ({
      side: sideOf(teamId),
      playerId,
      starter,
      shirtNumber,
      position,
    })),
    entries: events
      .filter((e) => e.voidedAt === null)
      .map(({ teamId, type, playerId, secondaryPlayerId, position, period, clockMs }) => ({
        side: sideOf(teamId),
        type,
        playerId,
        secondaryPlayerId,
        position,
        period,
        clockMs,
      })),
    periods: state && state.period > 0 ? state.period : null,
    referee: referee
      ? { name: referee.name, appointed: referee.appointedName, team: referee.side }
      : null,
  });
}
